// Files attached to a message (issue #169). Two ways in:
// - streamUpload: POST /api/sessions/:id/uploads sends the file as the raw request body. It is written to a temporary file under
//   uploads/.incoming as it arrives (never held in memory), counted against UPLOAD_MAX_BYTES, and renamed into uploads/<chat>/ when
//   complete; a request that breaks off or goes over the cap leaves nothing behind. The page sends it with XHR, for progress.
// - saveFile: what POST /messages carries in `files`. Either { upload: '<stored name>' } (a file streamUpload stored for this chat),
//   or the older { name, mediaType, data } with the bytes as base64 inside the JSON (small files: the share sheet, older pages).
// Stored names are <time base36>-<number>-<safeName>, which the transcript's attachment lines are parsed back from (lib/chat.mjs).
import { promises as fsp } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomInt } from 'node:crypto';
import path from 'node:path';

const execFileP = promisify(execFile);
const PDF_MAGIC = Buffer.from('%PDF-');
export const INLINE_MAX = 20 << 20; // a file sent as base64 inside the message's JSON
export const STORED = /^[a-z0-9]+-\d+-[\w][\w.-]*$/; // a name streamUpload (or saveFile) gives a file
const fail = (status, message) => Object.assign(new Error(message), { status });
const shown = (name, fallback) => String(name || fallback).replace(/[\p{Cc}]/gu, '').slice(0, 120) || fallback;
const mb = (n) => (n >= 1 << 30 ? `${+(n / 2 ** 30).toFixed(1)} GB` : `${Math.round(n / 2 ** 20)} MB`);

// poppler's pdfinfo, when the box has it: the chip says "12 pages" and Claude knows to read a few at a time
async function pagesOf(abs) {
	try { const r = await execFileP('pdfinfo', [abs], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }); const m = /^Pages:\s+(\d+)/m.exec(r.stdout || ''); return m ? Number(m[1]) : null; } catch { return null; }
}
async function startsPdf(abs) {
	const fh = await fsp.open(abs, 'r');
	try { const b = Buffer.alloc(5); const { bytesRead } = await fh.read(b, 0, 5, 0); return bytesRead === 5 && b.equals(PDF_MAGIC); } finally { await fh.close(); }
}
const storedName = (i, name, pdf, safeName) => `${Date.now().toString(36)}-${i}-${safeName(name, pdf)}`;

// The request body into uploads/<sessionId>/. Answers what the page keeps on the tile and sends back in /messages.
// safeName: lib/chat.mjs's (the name reduced to what /uploads serves)
export async function streamUpload(req, { dataDir, sessionId, name, mediaType, max, safeName }) {
	const len = Number(req.headers['content-length']);
	if (len > max) throw fail(413, `${shown(name, 'That file')} is over ${mb(max)}.`);
	const incoming = path.join(dataDir, 'uploads', '.incoming'), dir = path.join(dataDir, 'uploads', sessionId);
	await Promise.all([fsp.mkdir(incoming, { recursive: true }), fsp.mkdir(dir, { recursive: true })]);
	const tmp = path.join(incoming, `${sessionId}-${randomBytes(8).toString('hex')}`);
	let n = 0, head = Buffer.alloc(0);
	const count = new Transform({
		transform(chunk, _e, done) {
			n += chunk.length;
			if (head.length < 5) head = Buffer.concat([head, chunk.subarray(0, 5 - head.length)]);
			done(n > max ? fail(413, `${shown(name, 'That file')} is over ${mb(max)}.`) : null, chunk);
		},
	});
	try {
		await pipeline(req, count, (await fsp.open(tmp, 'wx', 0o600)).createWriteStream());
	} catch (e) {
		await fsp.rm(tmp, { force: true }).catch(() => {});
		throw e.status ? e : fail(400, 'the upload broke off');
	}
	try {
		if (Number.isFinite(len) && n !== len) throw fail(400, 'the upload broke off');
		const pdf = head.equals(PDF_MAGIC);
		if (mediaType === 'application/pdf' && !pdf) throw fail(415, `${shown(name, 'That file')} is not a PDF.`);
		const stored = storedName(randomInt(1e9), name, pdf, safeName);
		await fsp.rename(tmp, path.join(dir, stored));
		return { upload: stored, name: shown(name, pdf ? 'document.pdf' : 'file'), mediaType: pdf ? 'application/pdf' : String(mediaType || 'application/octet-stream').slice(0, 100), size: n, url: `/uploads/${sessionId}/${stored}` };
	} catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
}

// One entry of /messages' `files` stored for the chat: { name, mediaType, url, path, pages, size }
export async function saveFile(dataDir, sessionId, f, i, safeName) {
	const dir = path.join(dataDir, 'uploads', sessionId);
	if (f.upload !== undefined) {
		// only a file of this chat's own uploads folder, by the name streamUpload gave it
		if (typeof f.upload !== 'string' || !STORED.test(f.upload) || f.upload.includes('..')) throw fail(400, 'not an upload of this chat');
		const abs = path.join(dir, f.upload);
		const st = await fsp.stat(abs).catch(() => null);
		if (!st?.isFile()) throw fail(404, `${shown(f.name, 'That file')} is no longer on the server; attach it again.`);
		const pdf = await startsPdf(abs);
		return { name: shown(f.name, pdf ? 'document.pdf' : 'file'), mediaType: pdf ? 'application/pdf' : String(f.mediaType || 'application/octet-stream').slice(0, 100), url: `/uploads/${sessionId}/${f.upload}`, path: abs, pages: pdf ? await pagesOf(abs) : null, size: st.size };
	}
	const buf = Buffer.from(f.data, 'base64');
	// a PDF is whatever starts like one; anything else is stored as it came, under its own extension (never run, never parsed here)
	const pdf = buf.subarray(0, 5).equals(PDF_MAGIC);
	if (f.mediaType === 'application/pdf' && !pdf) throw fail(415, `${f.name || 'That file'} is not a PDF.`);
	if (buf.length > INLINE_MAX) throw fail(413, `${f.name || 'That file'} is over 20 MB.`);
	await fsp.mkdir(dir, { recursive: true });
	const name = storedName(i, f.name, pdf, safeName), abs = path.join(dir, name);
	await fsp.writeFile(abs, buf);
	if (!pdf) return { name: shown(f.name, 'file'), mediaType: String(f.mediaType || 'application/octet-stream').slice(0, 100), url: `/uploads/${sessionId}/${name}`, path: abs, pages: null, size: buf.length };
	return { name: shown(f.name, 'document.pdf'), mediaType: 'application/pdf', url: `/uploads/${sessionId}/${name}`, path: abs, pages: await pagesOf(abs) };
}
