/* The office converter as a service of its own (Docker installs, compose.yaml "office"). Docker's default limits do not let the
   server build bubblewrap's namespaces, so there the container is the sandbox: no network, no capabilities, a read-only file system, a
   memory limit, and nothing mounted but the folder of the unix socket it answers on. It sees no project, no login and no setting.
   POST /convert?ext=xlsx&as=html|pdf|fods&timeout=ms, the file as the body -> the converted file, or {error, transient} with a status.
   One conversion at a time, in a folder that is removed afterwards; `after` runs before the answer is sent (office/worker.mjs: nothing
   a file started is still running when the next one comes in). The conversion itself is lib/office.mjs without bwrap: the same prlimit,
   timeout and checks of the output. A process the file started can outlive that (there is no process namespace to take it along) and hold the
   run open, so the run is also given up on here after the time limit, and `after` ends what is left. `idle`: nothing is running or waiting.
   `stuck`: one file's whole turn went far over its time, whatever it hangs on. The client is lib/office-remote.mjs. */
import { promises as fs, createWriteStream } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createOffice } from './office.mjs';
import { OFFICE } from './files.mjs';

const BODY_MAX = 256 << 20, TIMEOUT_MAX = 10 * 60_000;

export function createOfficeWorker({ dir, cfg, after = async () => {}, idle = () => {}, stuck = () => {}, giveUpMs = 3000 }) {
	let last = Promise.resolve(), pending = 0;
	const inTurn = (fn) => { pending++; const p = last.then(fn); last = p.catch(() => {}).then(() => { if (!--pending) idle(); }); return p; };
	const answer = (res, status, body) => { if (res.headersSent || res.destroyed) return; const s = JSON.stringify(body); res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s), connection: 'close' }); res.end(s); };
	async function convert(req, res, url) {
		const ext = url.searchParams.get('ext') || '', as = url.searchParams.get('as') || '', base = Object.hasOwn(OFFICE, ext) ? OFFICE[ext] : null;
		if (!base || (as !== base && !(as === 'fods' && base === 'html'))) { req.resume(); return answer(res, 415, { error: 'not an office file' }); }
		const timeoutMs = Math.min(TIMEOUT_MAX, Math.max(1000, Number(url.searchParams.get('timeout')) || cfg.timeoutMs));
		const whole = setTimeout(stuck, timeoutMs + giveUpMs + 20_000);
		try { await turn(req, res, { ext, as, timeoutMs }); } finally { clearTimeout(whole); }
	}
	async function turn(req, res, { ext, as, timeoutMs }) {
		const work = await fs.mkdtemp(path.join(dir, 'office-'));
		let body = null, err = null, timer = null;
		try {
			const file = path.join(work, `in.${ext}`); let n = 0;
			const cap = new Transform({ transform(b, _e, cb) { n += b.length; cb(n > BODY_MAX ? Object.assign(new Error('too big to preview'), { status: 413 }) : null, b); } });
			await pipeline(req, cap, createWriteStream(file, { flags: 'wx' }));
			const one = createOffice({ dataDir: path.join(work, 'data'), cfg: { ...cfg, off: false, sandbox: false, socket: '', maxBytes: BODY_MAX, timeoutMs } });
			const run = one.convert(file, await fs.stat(file), as === 'fods' ? 'fods' : undefined); run.catch(() => {});
			const made = await Promise.race([run, new Promise((_r, no) => { timer = setTimeout(() => no(Object.assign(new Error(`LibreOffice took longer than ${Math.round(timeoutMs / 1000)} s`), { status: 504, transient: true })), timeoutMs + giveUpMs); })]);
			body = await fs.readFile(made.file);
		} catch (e) { err = e; } finally {
			clearTimeout(timer);
			await after(); // first: what still runs could write into the folder while it is removed
			await fs.rm(work, { recursive: true, force: true }).catch(() => {});
		}
		if (err) return answer(res, err.status || 500, { error: String(err.message || err).slice(0, 300), transient: Boolean(err.transient) });
		if (res.destroyed) return; // the app hung up meanwhile
		res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, connection: 'close' });
		await new Promise((r) => { res.on('close', r); res.end(body); }); // the turn lasts until the answer is out (or the app gave up on it)
	}
	return http.createServer({ requestTimeout: 0 }, (req, res) => {
		const url = new URL(req.url, 'http://office');
		req.on('error', () => {}); res.on('error', () => {});
		if (req.method === 'GET' && url.pathname === '/health') return answer(res, 200, { ok: true });
		if (req.method !== 'POST' || url.pathname !== '/convert') return answer(res, 404, { error: 'not found' });
		inTurn(() => (req.destroyed ? null : convert(req, res, url))).catch((e) => answer(res, 500, { error: String(e.message || e).slice(0, 300), transient: true }));
	});
}
