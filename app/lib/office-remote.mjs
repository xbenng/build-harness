/* The server's side of the office converter service (lib/office-worker.mjs): one file in over its unix socket, the converted one back.
   The service handles hostile files, so it may be in their hands: what comes back is capped and checked by lib/office.mjs like LibreOffice's
   own output, every answer (or none) settles within the time limit, and the socket is opened without following a link it could have
   put there (the app would otherwise hand the next file to whatever the link names in the app's own container). */
import { promises as fs, constants as FS } from 'node:fs';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';

export const NOT_RUNNING = 'The Office converter is not running (OFFICE_ON=0 in .env turns it off)';
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const ERR_MAX = 4096, GRACE_MS = 15_000; // the service stops LibreOffice itself at timeoutMs; this is for a service that no longer answers
const RESTART_MS = 8000, ABSENT_MS = 1000; // it starts over after use (office/worker.mjs): a refused connection is tried again this long, a socket that was never there only briefly
const DOWN_MS = 30_000; // after that wait, other files are told at once
const O_PATH = 0o10000000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a handle on the socket itself, never on what a link points to; null when it is not a socket (or not there)
async function hold(socket) {
	if (process.platform !== 'linux') return (await fs.lstat(socket).catch(() => null))?.isSocket() ? { path: socket, close: async () => {} } : null;
	const fh = await fs.open(socket, O_PATH | FS.O_NOFOLLOW).catch(() => null); if (!fh) return null;
	if (!(await fh.stat().catch(() => null))?.isSocket()) { await fh.close(); return null; }
	return { path: `/proc/self/fd/${fh.fd}`, close: () => fh.close() };
}

// fh is this try's own: the stream closes it
function once({ socketPath, fh, size, ext, as, timeoutMs, max }) {
	return new Promise((resolve, reject) => {
		let done = false, answered = false; const t0 = Date.now(), src = size ? fh.createReadStream({ start: 0, end: size - 1 }) : null;
		const end = (fn, v) => { if (done) return; done = true; clearTimeout(timer); src?.destroy(); req.destroy(); fn(v); };
		const broke = (e) => end(reject, e?.status || e?.refused ? e : fail(500, 'The Office converter stopped while it worked on this file (out of memory?)', { transient: true }));
		const req = http.request({ socketPath, method: 'POST', path: `/convert?ext=${encodeURIComponent(ext)}&as=${as}&timeout=${timeoutMs}`, headers: { 'content-type': 'application/octet-stream', 'content-length': size }, agent: false });
		const timer = setTimeout(() => end(reject, fail(504, 'The Office converter did not answer in time', { transient: true })), timeoutMs + GRACE_MS);
		// not there, not ready yet, or ending just as this arrived: worth another try
		req.on('error', (e) => broke(['ENOENT', 'ECONNREFUSED', 'EACCES'].includes(e.code) || (['ECONNRESET', 'EPIPE'].includes(e.code) && !answered && Date.now() - t0 < 500) ? Object.assign(e, { refused: true }) : e));
		req.on('close', () => broke()); // whatever else ended it (an answer Node does not hand over, like a protocol switch)
		req.on('upgrade', (_res, sock) => { sock.destroy(); broke(); });
		req.on('response', (res) => {
			answered = true; const good = res.statusCode === 200, cap = good ? max : ERR_MAX, parts = []; let n = 0;
			res.on('error', broke);
			res.on('data', (b) => { if (done) return; n += b.length; if (n > cap) return end(reject, good ? fail(413, 'this file is too big to preview') : fail(500, 'The Office converter could not convert it')); parts.push(b); });
			res.on('end', () => {
				if (!res.complete) return broke();
				const body = Buffer.concat(parts);
				if (good) return end(resolve, body);
				let j = null; try { j = JSON.parse(body.toString('utf8')); } catch {}
				const status = [413, 415, 500, 504].includes(res.statusCode) ? res.statusCode : 500;
				end(reject, fail(status, typeof j?.error === 'string' && j.error ? j.error.slice(0, 300) : 'The Office converter could not convert it', { transient: j?.transient === true }));
			});
		});
		if (!src) return req.end();
		pipeline(src, req).catch((e) => { if (!done && src.bytesRead < size && !src.destroyed) broke(e); });
		src.on('end', () => { if (src.bytesRead < size) end(reject, fail(409, 'the file changed; asking again shows the new version', { transient: true })); });
	});
}

// one file at a time per socket, whoever asks (the viewer and shared links each have their own createOffice): the clock starts when its turn comes
const turns = new Map();
export function convertRemote(o) {
	const p = (turns.get(o.socket) || Promise.resolve()).then(() => send(o)), tail = p.catch(() => {});
	turns.set(o.socket, tail); tail.then(() => { if (turns.get(o.socket) === tail) turns.delete(o.socket); });
	return p;
}
const down = new Map(); // socket -> until when it counts as not running
async function send({ socket, file, ...o }) {
	if (down.get(socket) > Date.now()) throw fail(415, NOT_RUNNING, { transient: true });
	const t0 = Date.now(); let limit = ABSENT_MS;
	for (;;) {
		const at = await hold(socket);
		if (at) {
			let fh = null;
			try {
				fh = await fs.open(file, 'r');
				const r = await once({ socketPath: at.path, fh, size: (await fh.stat()).size, ...o });
				down.delete(socket); return r;
			} catch (e) { if (!e.refused) throw e; limit = RESTART_MS; } finally { await fh?.close().catch(() => {}); await at.close().catch(() => {}); }
		}
		if (Date.now() - t0 > limit) { down.set(socket, Date.now() + DOWN_MS); throw fail(415, NOT_RUNNING, { transient: true }); }
		await sleep(200);
	}
}
