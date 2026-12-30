// The HTTP helpers server.mjs and the route files share (architecture review, stage 3): the error type, JSON and file answers, the
// request body readers, the SSE opener, and the route table. Moved out of server.mjs verbatim; the table is new.
import { promises as fs } from 'node:fs';
import { constants as zc, brotliCompressSync, gzipSync } from 'node:zlib';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const MAX_BODY = 48 << 20; // a handful of phone screenshots as base64
const STREAM_FROM = 16 << 20; // file(): bigger files are streamed, not read whole
// the page's build id, for the beat every event stream sends; server.mjs sets it once it can compute it
let pageVersion = () => '';
export const setPageVersion = (fn) => { pageVersion = fn; };
// more for the beat (lib/release-notes.mjs: the newest What's new entry, so a page opened later shows its toast)
let beatExtra = () => null;
export const setBeatExtra = (fn) => { beatExtra = fn; };

export const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', mjs: 'text/javascript; charset=utf-8', wasm: 'application/wasm', webmanifest: 'application/manifest+json', ico: 'image/x-icon', woff2: 'font/woff2', ttf: 'font/ttf' };

export { pageHtml, versionedPath, keepVersion, keptFile } from './page-html.mjs'; // index.html with versioned module URLs

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

/* ---------- helpers ---------- */
export const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// the voice page compiles the speech detector's WebAssembly, which the app's own policy does not allow
// media-src blob: the conversation bar's silent loop (public/voice/headset.js), made in the page, keeps the AirPods press coming to it
export const CSP_VOICE = CSP.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; media-src 'self' blob:;");
export const SECURE = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
export function json(res, status, value) {
	const body = JSON.stringify(value);
	// over 2 KB and the client allows it: brotli (quality 4) or gzip (level 1), as the static files are. A client that sends no
	// Accept-Encoding (the control socket) keeps plain JSON. (architecture review, 2026-11-25: the 294 KB session list went out raw)
	const ae = String(res.req?.headers?.['accept-encoding'] || ''), n = Buffer.byteLength(body);
	if (n > 2048 && /\b(br|gzip)\b/.test(ae)) {
		const br = /\bbr\b/.test(ae), z = br ? brotliCompressSync(body, { params: { [zc.BROTLI_PARAM_QUALITY]: 4, [zc.BROTLI_PARAM_SIZE_HINT]: n } }) : gzipSync(body, { level: 1 });
		res.writeHead(status, { 'content-type': MIME.json, 'content-encoding': br ? 'br' : 'gzip', vary: 'Accept-Encoding', 'content-length': z.length, 'cache-control': 'no-store' });
		return res.end(z);
	}
	res.writeHead(status, { 'content-type': MIME.json, 'content-length': n, 'cache-control': 'no-store', ...(n > 2048 ? { vary: 'Accept-Encoding' } : {}) });
	res.end(body);
}
// max: a smaller cap for an endpoint anyone may call (the remote listener's pairing call: 2 KB, routes/devices.mjs)
export async function body(req, max = MAX_BODY) {
	if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON only');
	if (max < MAX_BODY && Number(req.headers['content-length']) > max) throw new HttpError(413, 'Too large.'); // a small cap says so before reading
	const chunks = []; let size = 0;
	for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, max < MAX_BODY ? 'Too large.' : 'Too large. Attach fewer or smaller files.'); chunks.push(c); }
	let parsed;
	try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'bad JSON'); }
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'expected a JSON object');
	// the control socket's TCP door (lib/ctl-tokens.mjs): a token belongs to one chat, which may not speak as another (`from` names who acts)
	if (req.ctlChat && parsed.from !== undefined && parsed.from !== req.ctlChat) throw new HttpError(403, 'this token belongs to another chat');
	return parsed;
}
// Static files: an ETag (size + mtime) so a reload answers 304 instead of resending app.css/fonts (they were "no-cache"
// with no validator, i.e. downloaded in full on every load), and text types are brotli/gzip-compressed once per version of the file.
// The 304 comes from one fstat, before anything is read; a compressed copy already made for this ETag is sent without reading the
// file either (2026-12-23, public issue #115: the file used to be read in full before the ETag compare). One open handle for the stat
// and the read, so the ETag always describes the bytes sent (a deploy swaps files by rename).
const ZIPPED = new Map(); // abs -> { tag, br, gz }
const ZIPPABLE = new Set(['js', 'mjs', 'css', 'html', 'svg', 'json', 'webmanifest', 'ttf']);
const zipOf = (data) => ({ br: brotliCompressSync(data, { params: { [zc.BROTLI_PARAM_QUALITY]: 9 } }), gz: gzipSync(data, { level: 9 }) });
const zipWanted = (ext, size, ae) => ZIPPABLE.has(ext) && size > 1024 && size <= STREAM_FROM && /\b(br|gzip)\b/.test(ae);
function sendZipped(res, base, z, ae) {
	const useBr = /\bbr\b/.test(ae), body = useBr ? z.br : z.gz;
	res.writeHead(200, { ...base, vary: 'Accept-Encoding', 'content-encoding': useBr ? 'br' : 'gzip', 'content-length': body.length }); res.end(body);
}
export async function file(res, abs, headers = {}) {
	let fh = null, st = null; try { fh = await fs.open(abs, 'r'); st = await fh.stat(); } catch {} // a folder opens too: refused below
	if (!st?.isFile()) { await fh?.close().catch(() => {}); throw new HttpError(404, 'not found'); }
	try {
		const ext = path.extname(abs).slice(1).toLowerCase(), tag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, req = res.req;
		const base = { 'content-type': MIME[ext] || 'application/octet-stream', ...SECURE, 'cache-control': 'no-cache', etag: tag, ...headers };
		if (req?.headers['if-none-match'] === tag) { res.writeHead(304, base); return res.end(); }
		const ae = String(req?.headers['accept-encoding'] || '');
		if (zipWanted(ext, st.size, ae)) {
			let z = ZIPPED.get(abs); if (!z || z.tag !== tag) { z = { tag, ...zipOf(await fh.readFile()) }; ZIPPED.set(abs, z); }
			return sendZipped(res, base, z, ae);
		}
		// a big file (an upload can be gigabytes, issue #169) is streamed from the handle instead of read whole into memory
		if (st.size > STREAM_FROM) { res.writeHead(200, { ...base, 'content-length': st.size }); if (req?.method === 'HEAD') return res.end(); return await pipeline(fh.createReadStream({ autoClose: false }), res).catch(() => {}); }
		const data = await fh.readFile();
		res.writeHead(200, { ...base, 'content-length': data.length }); res.end(data);
	} finally { await fh.close().catch(() => {}); }
}
// A page module of a kept version (lib/page-html.mjs keepVersion): /v/<version>/… only ever carries these bytes, so a browser keeps it
// for good and a warm reload asks for none of them (it made ~120 conditional requests). Private: build sits behind a sign-in.
const KEPTZIP = new WeakMap(); // Buffer -> { br, gz }: versions share the Buffer of a file they did not change, so its zip too
export function sendKept(res, data, rel) {
	const ext = path.extname(rel).slice(1).toLowerCase(), ae = String(res.req?.headers['accept-encoding'] || '');
	// no ETag: an immutable answer is not revalidated, and the header's bytes on ~125 modules put a cold load's script bytes over budget;
	// no X-Frame-Options either: it only governs a document being framed, and these are only ever scripts (the longer cache-control cost
	// ~5 bytes a module, which this gives back; perf watch 2026-12-23, master OVER by 0.6 KB)
	const { 'x-frame-options': _xfo, ...SEC } = SECURE;
	const base = { 'content-type': MIME[ext] || 'application/octet-stream', ...SEC, 'cache-control': 'private, max-age=31536000, immutable', vary: 'Accept-Encoding' };
	if (zipWanted(ext, data.length, ae)) { let z = KEPTZIP.get(data); if (!z) KEPTZIP.set(data, (z = zipOf(data))); return sendZipped(res, base, z, ae); }
	res.writeHead(200, { ...base, 'content-length': data.length }); res.end(data);
}
export function sse(req, res) {
	res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
	res.on('error', () => {}); // a late write to a closed stream must not crash the server (sseWrite() in lib/feed.mjs avoids most)
	res.write(': hi\n\n');
	// the beat doubles as the "which build is current" announcement for pages open for days
	const beat = setInterval(() => res.write(`data: ${JSON.stringify({ t: 'beat', version: pageVersion(), ...beatExtra() })}\n\n`), 15000);
	req.on('close', () => clearInterval(beat));
}
// a recording from the voice page: the bytes as they are, whatever container the phone's recorder used
export async function raw(req, max) {
	const chunks = []; let size = 0;
	for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, 'That recording is too long.'); chunks.push(c); }
	return Buffer.concat(chunks);
}

/* ---------- the route table ---------- */
// Rows of [method, pattern, handler(ctx), flags]. The matcher sees the DECODED path segments (what the old if-chain called `seg`),
// so a rule written on a row cannot be dodged by %-escapes or a trailing slash.
//   method   'GET', ['GET', 'HEAD'] or '*'
//   pattern  '/api/jobs/:name' (segment by segment; `:name` takes any one segment, checked by flags.where.name when given),
//            a trailing '/**' (this path and anything below it), or a RegExp tested on '/' + the decoded segments joined
//   flags    ctl: 'never' | 'ok' (default) - 'never' refuses a caller on the control socket (403) before the handler runs
//            open: true   reachable while the passkey lock is on        } declared here for the reader; handle() in server.mjs
//            bearer: true the Shortcut's bearer token stands in for      } still enforces them (OPEN_WHILE_LOCKED, shortcutGate)
//            where: { name: RegExp } a param must match, else the row does not apply (the request falls through)
// handler(ctx) gets { req, res, who, url, p, M, seg, params } and returns what route() should return.
const parts = (s) => s.split('/').filter(Boolean);
export class Routes {
	constructor(rows = []) { this.rows = []; this.add(rows); }
	add(rows) {
		for (const [method, pattern, handler, flags = {}] of rows) {
			const row = { method: method === '*' ? null : [].concat(method), pattern, handler, flags, regexp: pattern instanceof RegExp ? pattern : null, segs: null, wild: false };
			if (!row.regexp) { const ps = parts(pattern); if (ps.at(-1) === '**') { ps.pop(); row.wild = true; } row.segs = ps; }
			this.rows.push(row);
		}
		return this;
	}
	// the first row that applies to this method and these decoded segments, as { row, params }, or null (the old chain goes on)
	find(method, seg) {
		for (const row of this.rows) {
			if (row.method && !row.method.includes(method)) continue;
			let params = {};
			if (row.regexp) { const m = row.regexp.exec('/' + seg.join('/')); if (!m) continue; params = { ...m.groups }; }
			else {
				if (row.wild ? seg.length < row.segs.length : seg.length !== row.segs.length) continue;
				let ok = true;
				for (let i = 0; i < row.segs.length && ok; i++) {
					const want = row.segs[i];
					if (want[0] !== ':') ok = want === seg[i];
					else { const name = want.slice(1), re = row.flags.where?.[name]; ok = !re || re.test(seg[i]); if (ok) params[name] = seg[i]; }
				}
				if (!ok) continue;
			}
			return { row, params };
		}
		return null;
	}
	// enforce the row's own flags, then run it
	async run(hit, ctx) {
		if (hit.row.flags.ctl === 'never' && ctx.who.ctl) throw new HttpError(403, 'not available on the control socket');
		return hit.row.handler({ ...ctx, params: hit.params });
	}
}
