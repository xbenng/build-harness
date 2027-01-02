#!/usr/bin/env python3
"""The vault's hands in the build container: runs as root, dials the vault, and for each job starts vault_exec.py as the
build user with the value on a pipe. Root so that no chat can read its memory or pose as it (the vault asks for uid 0).
It reads nothing a chat can write: its settings come from the environment the entry script gives it."""
import base64, json, os, signal, socket, subprocess, sys, threading, time

SOCKET = os.environ.get('VAULT_SOCKET', '/run/vault/vault.sock')
UID = int(os.environ.get('BUILD_UID') or 1000)
GID = int(os.environ.get('BUILD_GID') or 1000)
EXEC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vault_exec.py')
RUNTIME = os.environ.get('VAULT_RUNTIME_DIR', '/run/build')
CAP = 1024 * 1024
ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'VAULT_RUNTIME_DIR': RUNTIME, 'LANG': 'C.UTF-8'}


def drain(pipe, out):
    while True:
        b = pipe.read1(65536)
        if not b:
            return
        room = CAP - len(out['data'])
        out['data'] += b[:room]
        if len(b) > room:
            out['cut'] = True


def run(job):
    """One job: {op, value, timeout_s, ...}. The child drops to the build user before anything of the job runs."""
    timeout = job.pop('timeout_s', 120)
    drop = {'user': UID, 'group': GID, 'extra_groups': []} if os.getuid() == 0 else {}
    child = subprocess.Popen([sys.executable, '-I', EXEC], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             env=ENV, cwd='/', start_new_session=True, **drop)
    out = [{'data': bytearray(), 'cut': False}, {'data': bytearray(), 'cut': False}]
    readers = [threading.Thread(target=drain, args=(pipe, o), daemon=True) for pipe, o in zip((child.stdout, child.stderr), out)]
    for t in readers:
        t.start()

    def feed():
        try:
            child.stdin.write(json.dumps(job).encode())
            child.stdin.close()
        except OSError:
            pass
    threading.Thread(target=feed, daemon=True).start()
    timed_out = False
    try:
        child.wait(timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        child.send_signal(signal.SIGTERM)  # vault_exec ends the command's group
        try:
            child.wait(5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
    for t in readers:
        t.join(2)  # something the command left behind may still hold the pipe
    return {'ok': True, 'code': None if timed_out else child.returncode, 'timed_out': timed_out,
            'stdout': base64.b64encode(bytes(out[0]['data'])).decode(), 'stderr': base64.b64encode(bytes(out[1]['data'])).decode(),
            'cut_stdout': out[0]['cut'], 'cut_stderr': out[1]['cut']}


def wait_for_job():
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(SOCKET)
    s.sendall(b'{"op":"helper"}\n')
    f = s.makefile('rb')
    line = f.readline(8 * 1024 * 1024)
    if not line.endswith(b'\n'):
        s.close()
        return None, None
    msg = json.loads(line)
    if 'op' not in msg:  # a refusal, not a job
        s.close()
        raise OSError(str(msg.get('error'))[:200])
    return s, msg


def work(s, job):
    try:
        res = run(job)
    except Exception as e:  # never the job itself: it holds the value
        res = {'ok': False, 'error': 'the helper could not run it (%s)' % type(e).__name__}
    try:
        s.sendall((json.dumps(res) + '\n').encode())
    except OSError:
        pass
    s.close()


def main():
    said = False
    while True:
        try:
            s, job = wait_for_job()
        except (OSError, ValueError) as e:
            if not said:
                print('[vault-helper] waiting for the vault: %s' % e, file=sys.stderr, flush=True)
                said = True
            time.sleep(2)
            continue
        said = False
        if job is None:
            time.sleep(1)
            continue
        threading.Thread(target=work, args=(s, job), daemon=True).start()  # and straight back to waiting


if __name__ == '__main__':
    main()
