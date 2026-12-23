// One server per DATA_DIR (public issue #116). Two servers on one folder (say a test instance started from a chat shell that
// inherited the live DATA_DIR) would both run wakes, board resume and the outbox, and overwrite each other's meta.json,
// board.json and wakes.json from memory. server.mjs calls lockDataDir() at boot, before any state is read.
//
// The lock is a listening socket, not a file holding a pid: the kernel closes it the instant the process dies (crash, SIGKILL,
// OOM), so a lock left behind can never keep a server from starting, and pid reuse (a container's server is often the same small
// pid on every start) cannot fool it. The fd is close-on-exec (libuv), so chats and desktops the server started never hold it.
// - Linux, macOS: a Unix socket file in DATA_DIR (`server-lock.sock`; the state backup skips *.sock). A file nobody listens on
//   (ECONNREFUSED) was left by a dead server: it is removed under a takeover mutex (mkdir, atomic) so two servers starting at the
//   same moment cannot both remove and re-take it. A path too long for a socket goes to the temp folder, named by the folder's hash.
// - Windows: a named pipe named by the folder's hash (a pipe has no file to leave behind).
// The holder answers each connection with one JSON line ({ pid, port, host, started }) so the refusal can say who has it.
// Anything that keeps the socket from being made at all (a file system without sockets, permissions) only warns: the server
// then runs without the lock, as it did before, rather than not at all.
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const LOCK_NAME = 'server-lock.sock';
const MAX_SOCK = 100; // sun_path is 108 bytes on Linux, 104 on macOS

export function lockPath(dir, { platform = process.platform, tmp = os.tmpdir() } = {}) {
	const id = crypto.createHash('sha256').update(dir).digest('hex').slice(0, 16);
	if (platform === 'win32') return `\\\\.\\pipe\\build-data-${id}`;
	const p = path.join(dir, LOCK_NAME);
	return Buffer.byteLength(p) <= MAX_SOCK ? p : path.join(tmp, `build-data-${id}.sock`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Is somebody listening on p? live: true once a connection was made (even if it then said nothing: a holder whose event loop is busy).
// dead: true only when the kernel says nobody listens (ECONNREFUSED: a socket file with no listener; ENOENT: no file). Anything else
// (EAGAIN: a live holder's backlog is full; EACCES) is never a reason to remove the file.
export function probe(p, ms = 1500) {
	return new Promise((ok) => {
		const c = net.connect(p); let connected = false, buf = '', done = false;
		const end = (v) => { if (done) return; done = true; clearTimeout(t); c.destroy(); ok(v); };
		const t = setTimeout(() => end({ live: connected, info: null, code: connected ? null : 'ETIMEDOUT' }), ms);
		c.on('connect', () => { connected = true; });
		c.on('data', (d) => { buf += d; if (buf.length > 4096) end({ live: true, info: null }); });
		c.on('end', () => { let info = null; try { info = JSON.parse(buf); } catch {} end({ live: true, info }); });
		c.on('error', (e) => end({ live: connected, dead: !connected && (e.code === 'ECONNREFUSED' || e.code === 'ENOENT'), info: null, code: e.code }));
	});
}

function listen(p, info) {
	return new Promise((ok, bad) => {
		const s = net.createServer((c) => { c.on('error', () => {}); c.end(`${JSON.stringify(info())}\n`); });
		s.once('error', bad);
		s.listen(p, () => { s.removeListener('error', bad); s.on('error', (e) => console.warn(`[data lock] ${e.message}`)); s.unref(); ok(s); });
	});
}

// the takeover mutex: a folder made with mkdir (atomic). One left by a server that died inside it (a few ms) is moved aside after
// staleMs by rename, which only one contender can do, then removed.
async function withMutex(m, staleMs, fn) {
	for (let i = 0; ; i++) {
		try { await fs.mkdir(m); break; } catch (e) {
			if (e.code !== 'EEXIST') throw e;
			const st = await fs.stat(m).catch(() => null);
			if (st && Date.now() - st.mtimeMs > staleMs) {
				const aside = `${m}.old-${process.pid}-${i}`;
				if (await fs.rename(m, aside).then(() => true, () => false)) await fs.rm(aside, { recursive: true, force: true }).catch(() => {});
				continue;
			}
			if (i > 200) throw new Error(`${m} is held`);
			await sleep(50);
		}
	}
	try { return await fn(); } finally { await fs.rm(m, { recursive: true, force: true }).catch(() => {}); }
}

// → { held: true, path, server } | { held: false, busy: true, path, other } (another live server has it: refuse to start)
//   | { held: false, path, error } (no lock could be made: run without it)
export async function lockDataDir(dir, { info = {}, platform = process.platform, tmp = os.tmpdir(), staleMs = 10_000, probeMs = 1500, log = (m) => console.warn(m) } = {}) {
	const real = await fs.mkdir(dir, { recursive: true }).then(() => fs.realpath(dir)).catch(() => path.resolve(dir));
	const p = lockPath(real, { platform, tmp });
	const started = new Date().toISOString(), me = () => ({ pid: process.pid, started, ...info });
	const unlocked = (error) => { log(`[data lock] cannot lock ${real} (${error.code || error.message}): running WITHOUT the one-server-per-folder guard`); return { held: false, path: p, error }; };
	for (let i = 0; i < 20; i++) {
		try { return { held: true, path: p, server: await listen(p, me) }; } catch (e) { if (e.code !== 'EADDRINUSE') return unlocked(e); }
		const r = await probe(p, probeMs);
		if (r.live || r.code === 'EAGAIN' || r.code === 'ETIMEDOUT') return { held: false, busy: true, path: p, other: r.info }; // EAGAIN, a timeout: a holder is there, swamped
		if (!r.dead) return unlocked(Object.assign(new Error(`cannot check ${p}`), { code: r.code })); // EACCES and the like: cannot tell, so run (and touch nothing)
		if (platform === 'win32') { await sleep(100); continue; } // a pipe nobody answers on yet: its owner is between create and listen, or closing
		// a socket file nobody listens on: a dead server's. Remove it and take it, under the mutex, re-checking inside.
		let res;
		try {
			res = await withMutex(`${p}.takeover`, staleMs, async () => {
				if (!(await probe(p, probeMs)).dead) return null;  // somebody took it meanwhile (or it is no longer plainly dead): the next round sees
				await fs.unlink(p).catch((e) => { if (e.code !== 'ENOENT') throw e; });
				try { return { held: true, path: p, server: await listen(p, me) }; } catch (e) { if (e.code === 'EADDRINUSE') return null; throw e; }
			});
		} catch (e) { return unlocked(e); }
		if (res) { log(`[data lock] replaced a lock left by a server that is no longer running (${p})`); return res; }
	}
	return unlocked(new Error('still contended after 20 tries'));
}

export const busyMessage = (dir, other) => `Another build server is already using the data folder ${dir}${other?.pid ? ` (pid ${other.pid}${other.port ? `, port ${other.port}` : ''}${other.started ? `, started ${other.started}` : ''})` : ''}. ` +
	'Two servers on one folder overwrite each other\'s state, so this one is not starting. Stop the other one, or give this one a DATA_DIR of its own.';
