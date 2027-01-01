// Host mode: runner/build-runner (the host side) and lib/runner.mjs (the client the server uses), against a fake claude.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { runnerSpawn, runnerExec, runnerSpawner } from '../lib/runner.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'runner', 'build-runner');
const D = mkdtempSync(path.join(tmpdir(), 'build-runner-test-'));
const SOCK = path.join(D, 'run', 'sock');
const FAKE = path.join(D, 'claude');
let runner, runnerLog = '';

// The fake claude: what it does is its first argument.
writeFileSync(FAKE, `#!/usr/bin/env python3
import json, os, signal, sys, time
a = sys.argv[1:]
cmd = a[0] if a else 'info'
if cmd == 'info':
    print(json.dumps({'args': a, 'cwd': os.getcwd(), 'env': dict(os.environ)}))
elif cmd == 'echo':
    for line in sys.stdin:
        sys.stdout.write('echo:' + line); sys.stdout.flush()
    sys.exit(int(a[1]) if len(a) > 1 else 0)
elif cmd == 'big':
    n = int(a[1]); chunk = b'x' * 65536
    while n > 0:
        k = min(n, len(chunk)); sys.stdout.buffer.write(chunk[:k]); n -= k
    sys.stdout.flush()
elif cmd == 'stderr':
    sys.stderr.write('to stderr\\n'); sys.stdout.write('to stdout\\n'); sys.exit(3)
elif cmd == 'exit':
    sys.exit(int(a[1]))
elif cmd == 'wait':  # until a signal; with a marker file, SIGTERM writes it and exits 7; 'stubborn' ignores SIGTERM
    marker = a[1] if len(a) > 1 else None
    def term(*_):
        if marker: open(marker, 'w').write('term')
        sys.exit(7)
    signal.signal(signal.SIGTERM, signal.SIG_IGN if 'stubborn' in a else term)
    print('ready', flush=True)
    while True: time.sleep(0.05)
elif cmd == 'cgroup':
    print(open('/proc/self/cgroup').read())
elif cmd == 'tty':
    print(json.dumps({'tty': os.isatty(0) and os.isatty(1), 'size': list(os.get_terminal_size(1))}), flush=True)
`);
chmodSync(FAKE, 0o755);

const collect = (p) => new Promise((resolve) => {
	const out = [], err = [];
	p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
	let error = null; p.on('error', (e) => { error = e; });
	p.on('exit', (code, signal) => resolve({ code, signal, error, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
});
const firstLine = (p) => new Promise((resolve) => { let s = ''; p.stdout.on('data', (d) => { s += d; if (s.includes('\n')) resolve(s); }); });
// true once the process is gone (the runner reaps it), false if it is still there after 150 looks (3 s or more)
const ended = async (pid) => {
	for (let i = 0; i < 150; i++) {
		try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return true; throw e; }
		await new Promise((r) => setTimeout(r, 20));
	}
	return false;
};
const opts = { socket: SOCK };

before(async () => {
	runner = spawn('python3', [RUNNER, '--socket', SOCK, '--claude-bin', FAKE, '--kill-grace', '1'], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, RUNNER_OWN: 'kept' } });
	runner.stderr.on('data', (d) => { runnerLog += d; });
	for (let i = 0; i < 200 && !runnerLog.includes('listening on'); i++) await new Promise((r) => setTimeout(r, 25));
	assert.match(runnerLog, /listening on/);
});
after(async () => {
	runner.kill('SIGTERM');
	await new Promise((r) => runner.once('exit', r));
	rmSync(D, { recursive: true, force: true });
});

test('socket 0600 in a 0700 dir', () => {
	assert.equal(statSync(SOCK).mode & 0o777, 0o600);
	assert.equal(statSync(path.dirname(SOCK)).mode & 0o777, 0o700);
});

test('stdin goes in, stdout comes out, exit code comes back', async () => {
	const p = runnerSpawn(['echo', '5'], opts);
	const r = collect(p);
	p.stdin.write('one\n'); p.stdin.write('two\n'); p.stdin.end();
	const x = await r;
	assert.equal(x.stdout, 'echo:one\necho:two\n');
	assert.equal(x.code, 5); assert.equal(x.signal, null); assert.equal(p.exitCode, 5);
	assert.ok(p.pid > 0);
});

test('large output arrives whole', async () => {
	const n = 20 * 1024 * 1024 + 123;
	const x = await collect(runnerSpawn(['big', String(n)], opts));
	assert.equal(x.code, 0); assert.equal(x.stdout.length, n);
});

test('stderr is its own stream', async () => {
	const x = await collect(runnerSpawn(['stderr'], opts));
	assert.equal(x.stdout, 'to stdout\n'); assert.equal(x.stderr, 'to stderr\n'); assert.equal(x.code, 3);
});

test('args are passed as-is (no shell), cwd is used', async () => {
	const x = await collect(runnerSpawn(['info', '$(touch /tmp/nope)', 'a b', ';', ''], { ...opts, cwd: D }));
	const i = JSON.parse(x.stdout);
	assert.deepEqual(i.args, ['info', '$(touch /tmp/nope)', 'a b', ';', '']);
	assert.equal(i.cwd, D);
});

test('env: the client overlays the runner env, minus the denylist', async () => {
	const x = await collect(runnerSpawn(['info'], { ...opts, env: { FOO: 'bar', CLAUDE_CONFIG_DIR: '/x/.claude-work', PATH: '/container/bin', HOME: '/container', LD_PRELOAD: '/evil.so', NODE_OPTIONS: '--inspect', PYTHONPATH: '/c', LC_ALL: 'C', XDG_RUNTIME_DIR: '/c/run', HOSTNAME: 'ctr', RUNNER_OWN: 'client' } }));
	const { env } = JSON.parse(x.stdout);
	assert.equal(env.FOO, 'bar'); assert.equal(env.CLAUDE_CONFIG_DIR, '/x/.claude-work');
	assert.equal(env.RUNNER_OWN, 'client'); // a non-denied var the client sets wins
	assert.equal(env.PATH, process.env.PATH); assert.equal(env.HOME, process.env.HOME);
	for (const k of ['LD_PRELOAD', 'NODE_OPTIONS', 'PYTHONPATH']) assert.equal(env[k], process.env[k], k);
	assert.notEqual(env.LC_ALL, 'C'); assert.notEqual(env.XDG_RUNTIME_DIR, '/c/run'); assert.notEqual(env.HOSTNAME, 'ctr');
});

test('a missing cwd is refused cleanly', async () => {
	const x = await collect(runnerSpawn(['info'], { ...opts, cwd: path.join(D, 'not-here') }));
	assert.match(x.error?.message || '', /does not exist on the host/);
	assert.equal(x.code, 1);
	// the runner answers the client first and logs after: under load the line can trail the answer
	for (let i = 0; i < 40 && !/refused: cwd/.test(runnerLog); i++) await new Promise((r) => setTimeout(r, 50));
	assert.match(runnerLog, /refused: cwd/);
});

test('runnerExec: spawnSync-shaped result', async () => {
	const r = await runnerExec(['stderr'], opts);
	assert.equal(r.status, 3); assert.equal(r.stdout, 'to stdout\n'); assert.equal(r.stderr, 'to stderr\n'); assert.equal(r.error, null);
	const t = await runnerExec(['wait'], { ...opts, timeout: 300 });
	assert.equal(t.error?.code, 'ETIMEDOUT');
	const none = await runnerExec(['info'], { socket: path.join(D, 'nope.sock') });
	assert.equal(none.status, null); assert.ok(none.error);
});

test('kill() signals the process', async () => {
	const marker = path.join(D, 'killed');
	const p = runnerSpawn(['wait', marker], opts);
	const r = collect(p);
	await firstLine(p);
	assert.equal(p.kill('SIGTERM'), true); assert.equal(p.killed, true);
	const x = await r;
	assert.equal(x.code, 7); assert.ok(existsSync(marker));
	const q = runnerSpawn(['wait', 'stubborn'], opts); const rq = collect(q);
	await firstLine(q); q.kill('SIGKILL');
	const y = await rq;
	assert.equal(y.code, null); assert.equal(y.signal, 'SIGKILL'); assert.equal(q.signalCode, 'SIGKILL');
});

test('an AbortSignal kills it (the SDK forwards one)', async () => {
	const ac = new AbortController();
	const p = runnerSpawn(['wait'], { ...opts, signal: ac.signal });
	const r = collect(p); await firstLine(p); ac.abort();
	assert.equal((await r).code, 7);
});

test('the SDK-style spawner strips node + cli.js and sends claude args only', async () => {
	const was = process.env.CLAUDE_RUNNER; delete process.env.CLAUDE_RUNNER;
	assert.equal(runnerSpawner({ slice: 'x.slice', unit: 'u' }), undefined); // off without CLAUDE_RUNNER
	process.env.CLAUDE_RUNNER = SOCK;
	try {
		const sp = runnerSpawner({ slice: 'x.slice', unit: 'u' });
		assert.equal(typeof sp, 'function');
		const x = await collect(runnerSpawner()({ command: '/usr/bin/node', args: ['--no-warnings', '/app/cli.js', 'info', '--flag'], cwd: D, env: {} }));
		assert.deepEqual(JSON.parse(x.stdout).args, ['info', '--flag']);
		const y = await collect(runnerSpawner()({ command: '/app/node_modules/x/claude', args: ['info', '--z'], env: {} }));
		assert.deepEqual(JSON.parse(y.stdout).args, ['info', '--z']);
	} finally { if (was === undefined) delete process.env.CLAUDE_RUNNER; else process.env.CLAUDE_RUNNER = was; }
});

test('a pty when asked', async () => {
	const x = await collect(runnerSpawn(['tty'], { ...opts, pty: { cols: 300, rows: 40 } }));
	const t = JSON.parse(x.stdout.trim());
	assert.equal(t.tty, true); assert.deepEqual(t.size, [300, 40]);
});

test('many at once', async () => {
	const all = await Promise.all(Array.from({ length: 40 }, (_, i) => {
		const p = runnerSpawn(['echo', String(i % 7)], opts); const r = collect(p);
		p.stdin.end(`n${i}\n`); return r.then((x) => ({ i, ...x }));
	}));
	for (const x of all) { assert.equal(x.stdout, `echo:n${x.i}\n`); assert.equal(x.code, x.i % 7); }
});

test('a client hanging up kills its claude (SIGTERM, then SIGKILL)', async () => {
	const marker = path.join(D, 'gone');
	const p = runnerSpawn(['wait', marker], opts); p.on('error', () => {});
	await firstLine(p);
	p._sock.destroy();
	// read the marker only once its writer is gone: the file exists, empty, a moment before the text is in it
	assert.equal(await ended(p.pid), true);
	assert.equal(readFileSync(marker, 'utf8'), 'term');
	// one that ignores SIGTERM is SIGKILLed after --kill-grace (1 s here)
	const q = runnerSpawn(['wait', 'stubborn'], opts); q.on('error', () => {});
	await firstLine(q); q._sock.destroy();
	assert.equal(await ended(q.pid), true);
	assert.match(runnerLog, /client gone/);
});

test('a bad header gets an F frame, not a crash', async () => {
	const got = await new Promise((resolve) => {
		const s = net.connect(SOCK, () => s.write('not json\n')); const bufs = [];
		s.on('data', (d) => bufs.push(d)); s.on('close', () => resolve(Buffer.concat(bufs)));
	});
	assert.equal(String.fromCharCode(got[0]), 'F'); assert.match(got.subarray(5).toString(), /bad header/);
	const x = await collect(runnerSpawn(['exit', '0'], opts)); assert.equal(x.code, 0); // still serving
});

test('scope: runs inside the given systemd scope when systemd-run --user works', async (t) => {
	if (spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'true'], { stdio: 'ignore' }).status !== 0) return t.skip('no systemd --user here');
	const unit = `build-runner-test-${process.pid}-${Date.now().toString(36)}`;
	const x = await collect(runnerSpawn(['cgroup'], { ...opts, scope: { slice: 'build-runner-test.slice', unit } }));
	assert.equal(x.code, 0, x.stderr);
	assert.match(x.stdout, new RegExp(`build-runner-test\\.slice/${unit}\\.scope`));
	const bad = await collect(runnerSpawn(['cgroup'], { ...opts, scope: { slice: 'x; rm', unit } }));
	assert.match(bad.error?.message || '', /scope needs/);
});
