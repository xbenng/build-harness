// Share from the iPhone (Ben, 2026-12-06: background upload in v1; docs/features/file-viewer.md "Share from iPhone"). The phone's
// share sheet starts a background URLSession with one upload task per file plus a manifest. The tasks finish in any order, hours
// apart, and may be retried, so build assembles the share itself and posts it exactly once, when the manifest and every file are in.
//
// DATA_DIR/uploads/share/<cid>/
//   state.json        { manifest, at, sent, error } (one writer: this class; temp file + rename)
//   <n>.bin           file n, complete, before the manifest named it
//   <n>-<name>        file n, complete, after the manifest named it (the message points at these)
//   .part-<n>-<rand>  a file still arriving (never counted, never renamed unless its size is right)
// Everything that changes a share's state runs in that share's lock (a promise chain per cid); only streaming a body to its
// temp file is outside it. A share not sent within 7 days is deleted by sweep(); a sent share's files stay (the message names them).
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomBytes } from 'node:crypto';

export const CID = /^[A-Za-z0-9-]{8,64}$/;
export const MAX_FILES = 20;
export const WEEK = 7 * 24 * 3600_000;
const IMG = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMG_MAX = 5 << 20, PDF_MAX = 30 << 20, IMG_N = 12, PDF_N = 8, INLINE_TOTAL = 40 << 20; // inlined bytes in all: base64 of them is held in memory until the message is out
const MAGIC = { 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8, 'image/png': (b) => b.toString('latin1', 1, 4) === 'PNG', 'image/gif': (b) => b.toString('latin1', 0, 3) === 'GIF', 'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', 'application/pdf': (b) => b.toString('latin1', 0, 5) === '%PDF-' };
const err = (status, message) => Object.assign(new Error(message), { status });

export const humanSize = (n) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / 2 ** 30).toFixed(1)} GB`);

/** Validate the manifest body. `cleanName` is the same sanitiser the desktop upload uses. Throws 400 with what is wrong. */
export function parseManifest(b, { max, cleanName }) {
	if (!['thought', 'new', 'chat'].includes(b.target)) throw err(400, 'target must be "thought", "new" or "chat"');
	const str = (v, what, limit) => { if (v == null) return ''; if (typeof v !== 'string') throw err(400, `${what} must be text`); if (v.length > limit) throw err(400, `${what} is too long (${limit} characters at most)`); return v; };
	const note = str(b.note, 'note', 200_000), url = str(b.url, 'url', 8000).trim(), cwd = str(b.cwd, 'cwd', 1024), chat = str(b.chat, 'chat', 64);
	if (b.files !== undefined && !Array.isArray(b.files)) throw err(400, 'files must be a list');
	const list = b.files || [];
	if (list.length > MAX_FILES) throw err(400, `at most ${MAX_FILES} files per share`);
	const files = list.map((f, i) => {
		if (!f || typeof f !== 'object') throw err(400, `files[${i}] must be { name, mediaType, bytes }`);
		if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) throw err(400, `files[${i}].bytes must be a whole number of bytes`);
		if (f.bytes > max) throw err(413, `files[${i}] is larger than the ${humanSize(max)} a share file may be`);
		return { name: cleanName(f.name), mediaType: (typeof f.mediaType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(f.mediaType) ? f.mediaType : 'application/octet-stream').slice(0, 100), bytes: f.bytes };
	});
	return { target: b.target, chat, cwd, note, url, files };
}

/**
 * What the share becomes as a message: the note, then the link on its own line; images and PDFs small enough go in as content,
 * everything else is named by its path so Claude can open it with its tools. `paths[i]` is file i on disk. `limit` cuts the text
 * (a thought is 4000 characters): the note gives way, never the list of paths.
 */
export async function buildMessage(manifest, paths, { limit = 0 } = {}) {
	const images = [], files = [], listed = [];
	let inlined = 0;
	for (const [i, f] of manifest.files.entries()) {
		const pdf = f.mediaType === 'application/pdf';
		const fits = (IMG.has(f.mediaType) && f.bytes <= IMG_MAX && images.length < IMG_N) || (pdf && f.bytes <= PDF_MAX && files.length < PDF_N);
		let buf = null;
		// the declared type is the phone's word: only a file that starts like one is inlined (the model API refuses the whole message otherwise)
		if (fits && inlined + f.bytes <= INLINE_TOTAL) { buf = await fsp.readFile(paths[i]); if (!MAGIC[f.mediaType]?.(buf)) buf = null; }
		if (!buf) { listed.push(`- ${paths[i]} (${humanSize(f.bytes)}, ${f.mediaType})`); continue; }
		inlined += buf.length;
		if (pdf) files.push({ name: f.name, mediaType: f.mediaType, data: buf.toString('base64') }); else images.push({ mediaType: f.mediaType, data: buf.toString('base64') });
	}
	const list = listed.length ? `Shared files on this machine:\n${listed.join('\n')}` : '';
	let head = [manifest.note.trim(), manifest.url].filter(Boolean).join('\n');
	if (limit) head = head.slice(0, Math.max(0, limit - list.length - (head && list ? 2 : 0)));
	let text = [head, list].filter(Boolean).join('\n\n');
	if (!text) text = '(shared from iPhone)';
	return { text, images, files };
}

export class ShareUploads {
	/**
	 * @param {object} o
	 * @param {string} o.dir          DATA_DIR/uploads/share
	 * @param {number} o.max          the biggest single file, bytes
	 * @param {(m: object) => Promise<void>} o.check   validates a manifest's target up front (throws a 4xx)
	 * @param {(manifest: object, paths: string[], retry: {memo: object, persist: () => Promise<void>}) => Promise<{to: string, id?: string}>} o.send   posts it; a 4xx error is final, anything else is retried later (`memo` survives a retry: what a failed attempt already made)
	 * @param {(raw: any) => string} o.cleanName
	 * @param {() => number} [o.now]
	 */
	constructor({ dir, max, check, send, cleanName, now = Date.now }) {
		Object.assign(this, { dir, max, checkFn: check, sendFn: send, cleanName, now });
		this.locks = new Map(); // cid -> tail of its promise chain, dropped when idle
		this.active = new Map(); // cid -> bodies still streaming (the sweep leaves those alone)
	}
	d(cid) { if (!CID.test(cid)) throw err(400, 'bad share id'); return path.join(this.dir, cid); }
	locked(cid, fn) {
		const prev = this.locks.get(cid) || Promise.resolve();
		const run = prev.then(fn, fn);
		const tail = run.catch(() => {}); this.locks.set(cid, tail);
		tail.then(() => { if (this.locks.get(cid) === tail) this.locks.delete(cid); });
		return run;
	}
	async load(cid) {
		try { return JSON.parse(await fsp.readFile(path.join(this.d(cid), 'state.json'), 'utf8')); } // state-ok: sets a bad state file aside itself and refuses on other errors
		catch (e) {
			if (e.code === 'ENOENT') return null;
			if (e instanceof SyntaxError) { await fsp.rename(path.join(this.d(cid), 'state.json'), path.join(this.d(cid), `state.json.corrupt-${this.now()}`)).catch(() => {}); return null; }
			throw e;
		}
	}
	async save(cid, st) {
		const f = path.join(this.d(cid), 'state.json'), tmp = `${f}.${randomBytes(4).toString('hex')}.tmp`;
		await fsp.writeFile(tmp, JSON.stringify(st)); await fsp.rename(tmp, f);
	}
	// final path of file n (a name once the manifest gives one), or null while it has not arrived complete
	finalPath(cid, st, n) { return path.join(this.d(cid), st?.manifest ? `${n}-${st.manifest.files[n].name}` : `${n}.bin`); }
	async has(p) { try { return (await fsp.stat(p)).isFile(); } catch { return false; } }
	async haveList(cid, st) {
		let names; try { names = await fsp.readdir(this.d(cid)); } catch { return []; }
		const have = new Set(names), out = [];
		const count = st?.manifest ? st.manifest.files.length : MAX_FILES;
		for (let n = 0; n < count; n++) if (have.has(st?.manifest ? `${n}-${st.manifest.files[n].name}` : `${n}.bin`)) out.push(n);
		return out;
	}
	async state(cid) {
		const st = await this.load(cid);
		const out = { manifest: Boolean(st?.manifest), have: await this.haveList(cid, st), sent: Boolean(st?.sent) };
		if (st?.sent) { out.to = st.sent.to; if (st.sent.id) out.id = st.sent.id; }
		if (st?.error) out.error = st.error;
		return out;
	}

	/** POST the manifest. The first one wins; a repeat only reports (and retries a send that failed with a 5xx). */
	async putManifest(cid, b) {
		const m = parseManifest(b, { max: this.max, cleanName: this.cleanName });
		return this.locked(cid, async () => {
			let st = await this.load(cid);
			if (!st?.manifest) {
				await this.checkFn(m);
				await fsp.mkdir(this.d(cid), { recursive: true });
				st = { ...(st || {}), manifest: m, at: this.now(), sent: null };
				await this.save(cid, st);
				// files that arrived first wait as <n>.bin: give them their names now, and drop any whose size is not the promised one
				for (const [n, f] of m.files.entries()) {
					const bin = path.join(this.d(cid), `${n}.bin`);
					let s; try { s = await fsp.stat(bin); } catch { continue; }
					if (s.size === f.bytes) await fsp.rename(bin, this.finalPath(cid, st, n)); else await fsp.rm(bin, { force: true });
				}
			}
			return this.settle(cid, st);
		});
	}

	/** GET: the state, after one more try at a send that failed with a 5xx (the phone asks after its tasks finish; nothing else would retry it). */
	async poll(cid) {
		const st = await this.load(cid);
		if (st?.manifest && !st.sent && !st.error) await this.locked(cid, async () => this.settle(cid, await this.load(cid))).catch(() => {});
		return this.state(cid);
	}

	/** PUT file n: stream `req` to a temp file, then (in the lock) put it in place; the request that completes the set sends. */
	async putFile(cid, n, req) {
		if (!Number.isInteger(n) || n < 0 || n >= MAX_FILES) throw err(400, `file index must be 0 to ${MAX_FILES - 1}`);
		const d = this.d(cid);
		const pre = await this.load(cid);
		if (pre?.manifest && n >= pre.manifest.files.length) throw err(400, `this share has ${pre.manifest.files.length} files`);
		const want = pre?.manifest?.files[n].bytes;
		if (pre?.manifest && await this.has(this.finalPath(cid, pre, n))) { req.resume(); return this.locked(cid, async () => this.settle(cid, await this.load(cid))); }
		const len = req.headers['content-length'] === undefined ? null : Number(req.headers['content-length']);
		if (len !== null && len > this.max) throw err(413, `a share file may be ${humanSize(this.max)} at most`);
		if (want !== undefined && len !== null && len !== want) throw err(400, `file ${n} should be ${want} bytes, not ${len}`);
		const part = path.join(d, `.part-${n}-${randomBytes(6).toString('hex')}`);
		let size = 0;
		const meter = new Transform({ transform: (c, _e, cb) => { size += c.length; cb(size > this.max ? err(413, `a share file may be ${humanSize(this.max)} at most`) : null, c); } });
		this.active.set(cid, (this.active.get(cid) || 0) + 1); // before the folder is touched: the sweep leaves a share with a body coming alone
		try {
			await fsp.mkdir(d, { recursive: true });
			const fh = await fsp.open(part, 'wx', 0o644);
			try { await pipeline(req, meter, fh.createWriteStream()); }
			catch (e) { throw e.status ? e : err(400, 'the upload broke off'); }
			finally { await fh.close().catch(() => {}); }
			return await this.locked(cid, async () => {
				const st = await this.load(cid);
				if (st?.manifest) {
					if (n >= st.manifest.files.length) throw err(400, `this share has ${st.manifest.files.length} files`);
					if (size !== st.manifest.files[n].bytes) throw err(400, `file ${n} should be ${st.manifest.files[n].bytes} bytes, got ${size}`);
				}
				const dest = this.finalPath(cid, st, n);
				if (!await this.has(dest)) await fsp.rename(part, dest); // a duplicate that lost the race is just dropped below
				return this.settle(cid, st);
			});
		} finally {
			await fsp.rm(part, { force: true }).catch(() => {});
			if (this.active.get(cid) === 1) this.active.delete(cid); else this.active.set(cid, this.active.get(cid) - 1);
		}
	}

	// in the lock: if the manifest and every file are in and nothing was sent or refused, send. Returns the state to answer with.
	async settle(cid, st) {
		if (st?.manifest && !st.sent && !st.error) {
			const have = await this.haveList(cid, st);
			if (have.length === st.manifest.files.length) {
				const paths = st.manifest.files.map((_f, n) => this.finalPath(cid, st, n));
				st.memo ||= {};
				try { st.sent = { ...(await this.sendFn(st.manifest, paths, { memo: st.memo, persist: () => this.save(cid, st) })), at: this.now() }; }
				catch (e) {
					if (!(e.status >= 400 && e.status < 500)) throw e; // a server fault: unsent, the next PUT or POST tries again
					st.error = e.message || 'refused'; console.error(`[share] ${cid}: not sent: ${st.error}`);
				}
				await this.save(cid, st);
				if (st.sent) console.log(`[share] ${cid}: sent to ${st.sent.to}${st.sent.id ? ' ' + st.sent.id : ''} (${st.manifest.files.length} files)`);
			}
		}
		return this.state(cid);
	}

	/** Delete the shares that were never sent and have been quiet for a week. Async, one listing of the share folder. */
	async sweep({ ttl = WEEK } = {}) {
		let names; try { names = await fsp.readdir(this.dir); } catch { return 0; }
		let gone = 0;
		for (const cid of names) {
			if (!CID.test(cid) || this.active.has(cid) || this.locks.has(cid)) continue;
			try {
				const st = await this.load(cid);
				if (st?.sent) continue;
				const mt = Math.max(...(await Promise.all([this.d(cid), ...(await fsp.readdir(this.d(cid))).map((f) => path.join(this.d(cid), f))].map((p) => fsp.stat(p).then((s) => s.mtimeMs, () => 0)))));
				if (this.now() - mt < ttl) continue;
				// the verdict above was made outside the lock: a manifest or a send that landed since keeps the share
				const cut = await this.locked(cid, async () => { const now = await this.load(cid); if (this.active.has(cid) || now?.sent || (now?.at && this.now() - now.at < ttl)) return false; await fsp.rm(this.d(cid), { recursive: true, force: true }); return true; });
				if (cut) gone++;
			} catch (e) { console.error(`[share] sweep ${cid}:`, e.message); }
		}
		return gone;
	}
}
