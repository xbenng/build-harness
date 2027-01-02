#!/usr/bin/env python3
"""One use of a secret, as the build user (started by helper.py). Reads ONE JSON object on stdin: {op: run|type|file, ...};
the value arrives on that pipe only and is never put on a command line.
  run   {argv, cwd, env, inject: {how: env|stdin|file, var}, value} -> runs argv, output passed through, exits with its code
  type  {display, xauthority, delay_ms, value} -> xdotool type --file - into that X display
  file  {expires_at, name, value} -> writes <runtime>/build-vault-files/<expires_at>-<rand>/<name> (0600), prints the path,
        and leaves a small process behind that removes it at expiry"""
import json, os, re, secrets, shutil, signal, subprocess, sys, tempfile, time

RUNTIME = os.environ.get('VAULT_RUNTIME_DIR', '/run/build')


def wipe(folder):
    """Overwrite then remove. Everything here is on a RAM-backed folder."""
    try:
        for name in os.listdir(folder):
            fp = os.path.join(folder, name)
            n = os.path.getsize(fp)
            with open(fp, 'r+b') as f:
                f.write(b'\0' * n)
    except OSError:
        pass
    shutil.rmtree(folder, ignore_errors=True)


def private(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(text)


def run(req):
    env = dict(req.get('env') or {})
    inj = req.get('inject') or {}
    value = req['value']
    tmpdir = None
    stdin = subprocess.DEVNULL
    if inj.get('how') == 'env':
        env[inj['var']] = value
    elif inj.get('how') == 'file':
        base = os.path.join(RUNTIME, 'build-vault-tmp')
        os.makedirs(base, mode=0o700, exist_ok=True)
        tmpdir = tempfile.mkdtemp(dir=base)
        fp = os.path.join(tmpdir, 'secret')
        private(fp, value)
        env[inj['var']] = fp
    else:
        stdin = subprocess.PIPE
    child = None

    def stop(*_):
        if child and child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except OSError:
                pass
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    try:
        try:
            child = subprocess.Popen(req['argv'], cwd=req.get('cwd') or None, env=env, stdin=stdin, start_new_session=True)
        except (OSError, ValueError) as e:
            print('vault: cannot run %s: %s' % (req['argv'][0], e.strerror if isinstance(e, OSError) else e), file=sys.stderr)
            return 127
        if stdin == subprocess.PIPE:
            try:
                child.stdin.write(value.encode())
                child.stdin.close()
            except BrokenPipeError:
                pass
        code = child.wait()
    finally:
        if tmpdir:
            wipe(tmpdir)
    return code if code >= 0 else 128 - code


def type_it(req):
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'DISPLAY': req['display'], 'XAUTHORITY': req['xauthority']}
    r = subprocess.run(['xdotool', 'type', '--delay', str(int(req.get('delay_ms', 60))), '--file', '-'], input=req['value'].encode(), env=env, capture_output=True)
    sys.stderr.write(r.stderr.decode('utf-8', 'replace')[:500])
    return r.returncode


def hand_over(req):
    base = os.path.join(RUNTIME, 'build-vault-files')
    os.makedirs(base, mode=0o700, exist_ok=True)
    now = int(time.time() * 1000)
    for n in os.listdir(base):  # anything past its time (a restart kills the little remover below)
        m = re.fullmatch(r'(\d+)-[0-9a-f]{8}', n)
        if m and int(m.group(1)) <= now:
            wipe(os.path.join(base, n))
    name = re.sub(r'[^\w.-]', '_', req.get('name') or 'secret').lstrip('.') or 'secret'
    sub = os.path.join(base, '%d-%s' % (int(req['expires_at']), secrets.token_hex(4)))
    os.mkdir(sub, 0o700)
    private(os.path.join(sub, name), req['value'])
    print(os.path.join(sub, name), flush=True)
    if os.fork() == 0:
        os.setsid()
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        req.clear()  # the value is not kept in this one
        time.sleep(max(0, (int(sub.rsplit('/', 1)[1].split('-')[0]) - int(time.time() * 1000)) / 1000))
        wipe(sub)
        os._exit(0)
    return 0


def main():
    req = json.loads(sys.stdin.buffer.read((1 << 20) + 1))
    op = req.get('op')
    handler = {'run': run, 'type': type_it, 'file': hand_over}.get(op)
    sys.exit(handler(req) if handler else 2)


if __name__ == '__main__':
    main()
