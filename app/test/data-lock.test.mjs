// One server per DATA_DIR (lib/data-lock.mjs, public issue #116): a second lock on a held folder is refused and says who holds it;
// a lock left by a process that was SIGKILLed is replaced; two takers of one stale lock at once end with exactly one holder; a
// folder where no socket can be made runs unlocked (never blocks a start); and two real servers on one folder: the second exits
// 75 with a clear message, the first keeps answering, and after the first is SIGKILLed a new one starts on the same folder.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync, chmodSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockDataDir, lockPath, busyMessage, LOCK_NAME } from '../lib/data-lock.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (tag) => mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `build-test-lock-${tag}-`));
const dirs = [], procs = [];
after(async () => {
	for (const p of procs) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} try { p.kill('SIGKILL'); } catch {} }
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const quiet = () => {};

test('lockPath: socket in the folder, the temp folder when too long, a named pipe on Windows', () => {
	assert.equal(lockPath('/srv/data'), path.join('/srv/data', LOCK_NAME));
	const long = `/x/${'d'.repeat(120)}`, p = lockPath(long, { tmp: '/tmp' });
	assert.match(p, /^\/tmp\/build-data-[0-9a-f]{16}\.sock$/); assert.equal(lockPath(long, { tmp: '/tmp' }), p); // stable per folder
	assert.notEqual(lockPath(`${long}2`, { tmp: '/tmp' }), p);
	assert.match(lockPath('C:\\data', { platform: 'win32' }), /^\\\\\.\\pipe\\build-data-[0-9a-f]{16}$/);
});

test('a held folder is refused, with who holds it; another folder is fine', async () => {
	const D = tmp('held'); dirs.push(D);
	const a = await lockDataDir(path.join(D, 'data'), { info: { port: 1234 }, log: quiet });
	assert.equal(a.held, true);
	const b = await lockDataDir(path.join(D, 'data'), { log: quiet });
	assert.equal(b.held, false); assert.equal(b.busy, true);
	assert.equal(b.other.pid, process.pid); assert.equal(b.other.port, 1234); assert.ok(b.other.started);
	assert.match(busyMessage('/d', b.other), /already using the data folder \/d \(pid \d+, port 1234, started .*\)\..*DATA_DIR of its own/);
	assert.match(busyMessage('/d', null), /already using the data folder \/d\. /);
	const c = await lockDataDir(path.join(D, 'other'), { log: quiet });
	assert.equal(c.held, true);
	a.server.close(); c.server.close();
});

// a process that holds the socket and is then SIGKILLed: the file stays, nobody listens
async function staleLock(dir) {
	mkdirSync(dir, { recursive: true });
	const p = lockPath(dir);
	const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(p)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
	procs.push(child);
	await new Promise((r) => child.stdout.once('data', r));
	child.kill('SIGKILL'); await new Promise((r) => child.once('exit', r));
	assert.ok(existsSync(p), 'the dead process left its socket file');
	return p;
}

test('a lock left by a SIGKILLed process is replaced', async () => {
	const D = tmp('stale'); dirs.push(D);
	const p = await staleLock(path.join(D, 'data'));
	const logs = []; const r = await lockDataDir(path.join(D, 'data'), { log: (m) => logs.push(m) });
	assert.equal(r.held, true); assert.equal(r.path, p);
	assert.match(logs.join('\n'), /replaced a lock left by a server that is no longer running/);
	assert.equal(existsSync(`${p}.takeover`), false, 'the takeover mutex is released');
	r.server.close();
});

test('two takers of one stale lock at once: exactly one holds it', async () => {
	const D = tmp('race'); dirs.push(D);
	await staleLock(path.join(D, 'data'));
	const rs = await Promise.all([1, 2, 3].map(() => lockDataDir(path.join(D, 'data'), { log: quiet })));
	assert.equal(rs.filter((r) => r.held).length, 1, JSON.stringify(rs.map((r) => ({ held: r.held, busy: r.busy }))));
	assert.equal(rs.filter((r) => r.busy).length, 2);
	for (const r of rs) r.server?.close();
});

test('a takeover mutex left by a crash is moved aside after staleMs', async () => {
	const D = tmp('mutex'); dirs.push(D);
	const p = await staleLock(path.join(D, 'data'));
	mkdirSync(`${p}.takeover`); // a server died inside the mutex
	const t0 = Date.now(); const r = await lockDataDir(path.join(D, 'data'), { staleMs: 300, log: quiet });
	assert.equal(r.held, true); assert.ok(Date.now() - t0 < 5000);
	r.server.close();
});

test('a socket that cannot be checked (EACCES) is left alone: run unlocked, never remove it', { skip: process.getuid?.() === 0 && 'root ignores chmod 000' }, async () => {
	const D = tmp('eacces'); dirs.push(D);
	const p = await staleLock(path.join(D, 'data')); chmodSync(p, 0o000);
	const r = await lockDataDir(path.join(D, 'data'), { log: quiet });
	assert.equal(r.held, false); assert.equal(r.busy, undefined); assert.equal(r.error?.code, 'EACCES');
	assert.ok(existsSync(p), 'not removed');
});

test('no socket can be made: runs without the lock, never refuses', async () => {
	const D = tmp('nosock'); dirs.push(D);
	const long = path.join(D, 'd'.repeat(110)); // too long for a socket in the folder: its temp-folder spot is missing
	const logs = []; const r = await lockDataDir(long, { tmp: path.join(D, 'missing'), log: (m) => logs.push(m) });
	assert.equal(r.held, false); assert.equal(r.busy, undefined); assert.ok(r.error);
	assert.match(logs.join('\n'), /running WITHOUT the one-server-per-folder guard/);
});

// two real servers on one folder
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function serve(D, PORT) {
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'BUILD_LIVE', 'PROXY_GATE_SECRET', 'OWNER_EMAILS']) delete env[k];
	for (const k of Object.keys(env)) if (k.startsWith('CJOB_') || k.startsWith('JOBS_')) delete env[k];
	const srv = spawn(process.execPath, [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: '', ACCOUNTS: `personal:${D}/claude`, CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-lock-${PORT}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', SEARCH_WARM: '0', DESKTOPS: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	procs.push(srv);
	const o = { srv, log: '', code: undefined };
	srv.stdout.on('data', (c) => (o.log += c)); srv.stderr.on('data', (c) => (o.log += c));
	o.exited = new Promise((r) => srv.once('exit', (c) => r((o.code = c))));
	o.up = new Promise((r) => { const t = setTimeout(() => r(false), 20000); const f = () => { if (/build on /.test(o.log)) { clearTimeout(t); r(true); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); o.exited.then(() => { clearTimeout(t); r(false); }); });
	return o;
}
const status = (PORT) => new Promise((r) => { const q = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (res) => { res.resume(); r(res.statusCode); }); q.on('error', () => r(0)); });

test('two servers on one folder: the second exits 75; after the first is SIGKILLed a new one starts', { timeout: 60000 }, async () => {
	const D = tmp('srv'); dirs.push(D); for (const d of ['data', 'scratch', 'claude', 'jobs']) mkdirSync(`${D}/${d}`);
	const p1 = await freePort(), a = serve(D, p1);
	assert.ok(await a.up, `first server did not start:\n${a.log}`);
	const p2 = await freePort(), b = serve(D, p2);
	assert.equal(await b.exited, 75, b.log);
	assert.match(b.log, new RegExp(`already using the data folder .*\\(pid ${a.srv.pid}, port ${p1}`));
	assert.doesNotMatch(b.log, /build on /);
	assert.ok((await status(p1)) > 0, 'the first server still answers');
	process.kill(-a.srv.pid, 'SIGKILL'); await a.exited;
	const p3 = await freePort(), c = serve(D, p3);
	assert.ok(await c.up, `a new server after a SIGKILL did not start:\n${c.log}`);
	assert.match(c.log, /replaced a lock left by a server that is no longer running/);
	process.kill(-c.srv.pid, 'SIGKILL'); await c.exited;
});
