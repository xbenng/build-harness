/* Public links to ONE reply or ONE file (Ben, 2026-12-10: "should also allow for sharing just a reply or a file publicly"; his picks on
   the card: a frozen copy of the file and a frozen copy of the reply's text, the one Public links switch closes these too, expiry Never
   unless he picks 1, 7 or 30 days). Served by the public listener (lib/share.mjs shareHandler, `items`) at <SHARE_ORIGIN>/s/<token>,
   the same address space as chat links; a token is 128 random bits and names exactly one record.

   What is shared is decided once, when the link is made, and never read from the chat or the disk again:
     reply   the text of that one text block of Claude's message, as it was (DATA/share-items/<token>.json)
     file    a copy of the bytes (DATA/share-items/<token>.bin, at most 50 MB), read through ONE file handle opened with O_NOFOLLOW after the
             viewer's path rules (roots, and the secret deny list ALWAYS, whatever FILE_HIDE says for the private viewer) passed on the path
             as written and on its realpath; /proc/self/fd confirms the handle is that realpath. A PDF, or a Word/PowerPoint/OpenDocument
             file converted to PDF (lib/office.mjs), also gets its first 40 pages as pictures (<token>.p<N>.png) so the public page never
             runs poppler or LibreOffice.
   Making one is two steps (routes/share-items.mjs): check() reads and scans the content (lib/secret-scan.mjs) into a draft held in memory
   for 5 minutes, and answers the findings; create() makes the link from THAT draft, refusing without `confirm` when anything was found or
   the content cannot be checked (pictures, audio, video, 3D models, other binaries). A reply or a text file may be shared with the
   findings replaced by [redacted] instead.

   State: DATA/share-items.json (0600) { items: { <token>: record } }, the payloads in DATA/share-items/ (0700 folder, 0600 files; not in
   the hourly Pi sync, deploy/state-sync), and the audit DATA/share-audit.jsonl (0600, one JSON line per link made, revoked, expired or
   viewed; a view at most once per 10 minutes per address and link; rotated at 5 MB). Only async I/O. */
import { randomBytes, createHash } from 'node:crypto';
import { promises as fs, constants as FSC } from 'node:fs';
import { loadState } from './store.mjs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import * as FV from './files.mjs';
import { scanText, redactText } from './secret-scan.mjs';
import { createOffice } from './office.mjs';

export const ITEM_TOKEN = /^[0-9a-f]{32}$/;
export const EXPIRY_DAYS = [0, 1, 7, 30];
export const LIMITS = { file: 50 << 20, total: 2 * 1024 ** 3, reply: 200_000, pages: 40, title: 120, drafts: 8, draftMs: 5 * 60_000, pageWidth: 1200 };
const err = (status, message) => Object.assign(new Error(message), { status });
const VIEW = {
	markdown: ['md', 'markdown'], csv: ['csv', 'tsv'], image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg'],
	audio: ['mp3', 'm4a', 'wav', 'ogg', 'flac', 'opus'], video: ['mp4', 'm4v', 'webm', 'mov'], pdf: ['pdf'],
	office: ['docx', 'doc', 'odt', 'pptx', 'ppt', 'odp'], model: ['stl', 'obj', 'glb', '3mf'],
};
const BY_EXT = new Map(Object.entries(VIEW).flatMap(([v, exts]) => exts.map((e) => [e, v])));
// how the public page shows a file (public/share/share-file.js)
export function viewOf(name, head = Buffer.alloc(0)) {
	const ext = FV.extOf(name), v = BY_EXT.get(ext);
	if (v) return v;
	if (ext === 'html' || ext === 'htm' || FV.isTextExt(name) || (head.length && FV.sniffText(head) && !/^(zip|gz|tgz|xz|7z|rar|bz2|tar|exe|dll|so|dylib|bin|iso|dmg|sqlite|db|xlsx|xls|ods|step|stp|iges|igs)$/.test(ext))) return 'text';
	return 'download';
}
const TEXTY = new Set(['markdown', 'text', 'csv']);
export const MIME = { ...Object.fromEntries(Object.entries(FV.MEDIA).map(([k, v]) => [k, v[0]])), md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', tsv: 'text/plain; charset=utf-8' };

/* the file the rules allow, read through one handle. real: the realpath the caller checked. -> { buf, size, mtime } */
export async function readExact(real, max = LIMITS.file) {
	const fh = await fs.open(real, FSC.O_RDONLY | FSC.O_NOFOLLOW | (FSC.O_NONBLOCK || 0)).catch((e) => { throw err(e.code === 'ENOENT' ? 404 : e.code === 'ELOOP' ? 403 : 403, e.code === 'ELOOP' ? 'a link, not a file' : 'cannot open it'); });
	try {
		const st = await fh.stat();
		if (!st.isFile()) throw err(400, 'not a regular file');
		if (st.size > max) throw err(413, `too big to share publicly (${Math.round(st.size / 1048576)} MB; the limit is ${Math.round(max / 1048576)} MB)`);
		// the handle is what the rules allowed: /proc names the file it really holds (a path swapped between the check and the open differs)
		let via = null; try { via = await fs.readlink(`/proc/self/fd/${fh.fd}`); } catch {}
		if (via != null && via !== real) throw err(409, 'the file moved while it was being read; try again');
		const buf = Buffer.alloc(st.size); let off = 0;
		while (off < st.size) { const { bytesRead } = await fh.read(buf, off, st.size - off, off); if (!bytesRead) break; off += bytesRead; }
		return { buf: buf.subarray(0, off), size: off, mtime: st.mtimeMs };
	} finally { await fh.close().catch(() => {}); }
}

/* the scan, off the event loop when the text is big (review, 2026-12-10: 48 MB of text held every chat for a quarter of a second, and a
   pathological one for seconds): a worker thread for anything over 256 KB, at most 60 s, else "could not be checked" (null) */
export function scanOff(text, { redact = false, inline = 32 << 10 } = {}) {
	if (text.length <= inline) { const t = redact ? redactText(text) : text; return Promise.resolve({ text: redact ? t : undefined, findings: scanText(t) }); }
	return new Promise((resolve) => {
		const w = new Worker(new URL('./secret-scan-worker.mjs', import.meta.url), { workerData: { text, redact } });
		const t = setTimeout(() => { w.terminate(); resolve(null); }, 60_000);
		w.once('message', (m) => { clearTimeout(t); w.terminate(); resolve(m); });
		w.once('error', () => { clearTimeout(t); resolve(null); });
	});
}
// a text file's characters: UTF-8, or UTF-16 by its byte-order mark; null when it does not read as text (NUL bytes, many U+FFFD), so it is
// treated as not checked rather than scanned as garbage (review, 2026-12-10: a UTF-16 file showed 0 findings)
export function decodeText(buf) {
	let s;
	if (buf[0] === 0xff && buf[1] === 0xfe) s = buf.subarray(2).toString('utf16le');
	else if (buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1))); b.swap16(); s = b.toString('utf16le'); }
	else s = buf.toString('utf8');
	if (s.includes('\0')) return null;
	const limit = Math.max(8, s.length / 1000); let bad = 0; for (let i = s.indexOf('\ufffd'); i >= 0 && bad <= limit; i = s.indexOf('\ufffd', i + 1)) bad++;
	return bad > limit ? null : s;
}
const run = (cmd, args, { timeout = 30_000, max = 32 << 20 } = {}) => new Promise((resolve) => execFile(cmd, args, { timeout, killSignal: 'SIGKILL', maxBuffer: max, encoding: 'utf8' }, (e, out) => resolve(e ? null : String(out))));

/* the audit log: link made / revoked / expired / viewed, one JSON line each */
export class Audit {
	constructor({ file, max = 5 << 20 }) { this.file = file; this.max = max; this.q = Promise.resolve(); this.recent = new Map(); }
	note(ev) {
		const line = JSON.stringify({ at: new Date().toISOString(), ...ev }) + '\n';
		this.q = this.q.then(async () => {
			try { const st = await fs.stat(this.file).catch(() => null); if (st && st.size > this.max) await fs.rename(this.file, this.file + '.1'); } catch {}
			await fs.appendFile(this.file, line, { mode: 0o600 });
		}).catch((e) => console.error('[share] audit', e.message));
		return this.q;
	}
	// a view: once per 10 minutes per address and link (a reader's polls and reloads are one view)
	view(ev, who) {
		const k = `${ev.link}|${who}`, now = Date.now();
		if (now - (this.recent.get(k) || 0) < 10 * 60_000) return false;
		this.recent.set(k, now); if (this.recent.size > 5000) for (const [kk, t] of this.recent) if (now - t > 10 * 60_000) this.recent.delete(kk);
		this.note({ ...ev, ev: 'view', from: who }); return true;
	}
}

export class ShareItems {
	// isOn(): the Public links switch (lib/share.mjs Shares.enabled); office: lib/office.mjs createOffice() (made on first use from dataDir
	// when not given; tests hand in a fake); now: the clock (tests). Expired links are removed every 10 minutes and whenever one is asked for.
	constructor({ file, dir, audit, dataDir = null, office = null, isOn = () => true, now = () => Date.now(), log = console, limits = {} }) {
		Object.assign(this, { file, dir, audit, dataDir, office, isOn, now, log });
		this.L = { ...LIMITS, ...limits };
		this.items = new Map(); this.drafts = new Map(); this.dirty = false; this.saving = Promise.resolve();
		this.ready = this.load();
		this.timer = setInterval(() => this.sweep().catch((e) => log.error('[share] sweep', e.message)), 10 * 60_000); this.timer.unref?.();
	}
	close() { clearInterval(this.timer); }
	async load() {
		const st = await loadState(this.file, () => ({})), s = st.data; this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		for (const [t, r] of Object.entries(s.items || {})) if (ITEM_TOKEN.test(t) && r && (r.kind === 'reply' || r.kind === 'file')) this.items.set(t, { ...r, token: t });
		await fs.mkdir(this.dir, { recursive: true, mode: 0o700 }); await fs.chmod(this.dir, 0o700).catch(() => {});
		// drafts' leftovers from before a restart
		for (const n of await fs.readdir(this.dir).catch(() => [])) if (n.startsWith('draft-')) await fs.rm(path.join(this.dir, n), { force: true, recursive: true });
	}
	save() {
		if (this.readOnly) return this.saving;
		this.saving = this.saving.then(async () => {
			const tmp = this.file + '.tmp';
			await fs.writeFile(tmp, JSON.stringify({ items: Object.fromEntries([...this.items].map(([t, r]) => [t, { ...r, token: undefined }])) }, null, 1), { mode: 0o600 });
			await fs.rename(tmp, this.file);
		}).catch((e) => this.log.error('[share] items save', e.message));
		return this.saving;
	}
	pathOf(token, part) { if (!ITEM_TOKEN.test(token) || !/^(json|bin|p\d{1,3}\.png)$/.test(part)) throw err(400, 'bad part'); return path.join(this.dir, `${token}.${part}`); }

	// ---- the public side
	// the record a token opens right now: null while the switch is off, after it expired, or for anything else
	open(token) {
		if (!this.isOn() || !ITEM_TOKEN.test(token || '')) return null;
		const r = this.items.get(token); if (!r) return null;
		if (r.expires && this.now() >= r.expires) { this.revoke(token, 'expired').catch(() => {}); return null; }
		return r;
	}
	async replyText(r) { return JSON.parse(await fs.readFile(this.pathOf(r.token, 'json'), 'utf8')).text; } // state-ok: a shared reply's text, read only
	viewed(r, who) {
		if (this.audit?.view({ link: r.token.slice(0, 8), kind: r.kind, title: r.title }, who)) { r.views = (r.views || 0) + 1; r.lastView = this.now(); this.saveSoon(); }
	}
	saveSoon() { if (this.dirty) return; this.dirty = true; setTimeout(() => { this.dirty = false; this.save(); }, 20_000).unref?.(); }

	// ---- making one: check (read + scan into a draft), then create from that draft
	sweepDrafts() { const old = this.now() - this.L.draftMs; for (const [id, d] of this.drafts) if (d.at < old) this.dropDraft(id); }
	dropDraft(id) { const d = this.drafts.get(id); if (!d) return; this.drafts.delete(id); for (const f of d.tmp || []) fs.rm(f, { force: true }).catch(() => {}); }
	addDraft(d) {
		this.sweepDrafts();
		while (this.drafts.size >= this.L.drafts) this.dropDraft(this.drafts.keys().next().value);
		const id = randomBytes(12).toString('hex'); this.drafts.set(id, { ...d, id, at: this.now() });
		return id;
	}
	answer(id) {
		const d = this.drafts.get(id);
		return { draft: id, kind: d.kind, session: d.session, title: d.title, name: d.name || null, size: d.size, view: d.view || 'reply', findings: d.findings, checked: d.checked, partial: Boolean(d.partial), canRedact: d.findings.length > 0 && (d.kind === 'reply' || TEXTY.has(d.view)), on: this.isOn(), preview: d.kind === 'reply' ? d.text.slice(0, 600) : undefined };
	}
	// a reply: its text as the chat shows it (the caller finds it in the chat's events). title: the chat's
	async checkReply({ session, ref, text, title }) {
		await this.ready;
		text = String(text ?? '');
		if (!text.trim()) throw err(404, 'that reply has no text');
		if (text.length > this.L.reply) throw err(413, 'that reply is too long to share on its own');
		const r = await scanOff(text);
		return this.answer(this.addDraft({ kind: 'reply', session, ref, text, size: Buffer.byteLength(text), title: `Reply · ${String(title || 'Untitled chat')}`.slice(0, this.L.title), findings: r ? r.findings : [], checked: Boolean(r) }));
	}
	// a file: real = its realpath, already checked against the rules by the caller (routes/share-items.mjs)
	async checkFile({ session, real }) {
		await this.ready;
		const name = path.basename(real); let { buf, size } = await readExact(real, this.L.file);
		const view = viewOf(name, buf.subarray(0, 8192)), ext = FV.extOf(name), tmp = [];
		let findings = [], checked = false, partial = false, pdf = null, served = name;
		try {
			// text is kept as the UTF-8 it was read as (a UTF-16 file too), so the copy served is the very text that was scanned
			if (TEXTY.has(view) || ext === 'svg') { const s = decodeText(buf); const r = s == null ? null : await scanOff(s); if (r) { findings = r.findings; checked = true; buf = Buffer.from(s); size = buf.length; } }
			else if (view === 'pdf' || view === 'office') {
				const id = randomBytes(8).toString('hex');
				const src = path.join(this.dir, `draft-${id}.${ext}`); await fs.writeFile(src, buf, { mode: 0o600 }); tmp.push(src);
				if (view === 'office') {
					// a Word or PowerPoint file is shared AS the PDF its pages come from: what was scanned is what is served (comments, speaker
					// notes and hidden text in the original never leave; review, 2026-12-10)
					this.office ??= this.dataDir ? createOffice({ dataDir: this.dataDir }) : null;
					if (!this.office) throw err(415, 'Word and PowerPoint previews are not available here');
					const st = await fs.stat(src), conv = await this.office.convert(src, st).catch((e) => { throw err(e.status || 500, `could not convert it: ${e.message}`); });
					if (conv.as !== 'pdf') throw err(415, 'only documents and slides can be shared as pages');
					pdf = path.join(this.dir, `draft-${id}.conv.pdf`); tmp.push(pdf); await fs.copyFile(conv.file, pdf); await fs.chmod(pdf, 0o600);
					buf = await fs.readFile(pdf); size = buf.length; served = name.replace(/\.[^.]+$/, '') + '.pdf'; partial = true; // its pictures and metadata are not checked
				} else { pdf = src; partial = true; } // a PDF can also carry attachments, form data and earlier versions the page text does not show
				const words = await run('pdftotext', ['-q', pdf, '-']);
				const r = words == null ? null : await scanOff(words);
				if (r) { findings = r.findings; checked = true; }
			}
		} catch (e) { for (const f of tmp) fs.rm(f, { force: true }).catch(() => {}); throw e; }
		return this.answer(this.addDraft({ kind: 'file', session, name, served, ext: view === 'office' ? 'pdf' : ext, view, size, buf, pdf, tmp, title: name.slice(0, this.L.title), findings, checked, partial }));
	}
	async used() { let n = 0; for (const e of await fs.readdir(this.dir).catch(() => [])) { if (e.startsWith('draft-')) continue; n += (await fs.stat(path.join(this.dir, e)).catch(() => ({ size: 0 }))).size; } return n; }
	/* the link, from a draft. days: 0 (never), 1, 7 or 30. confirm: he saw the findings (or that it could not be checked). redact: [redacted] instead */
	async create(draftId, { title, days = 0, confirm = false, redact = false, who = '' } = {}) {
		await this.ready; this.sweepDrafts();
		const d = this.drafts.get(draftId); if (!d || d.taken) throw err(410, 'That check is too old. Check it again.');
		if (!EXPIRY_DAYS.includes(Number(days))) throw err(400, 'expiry: 0, 1, 7 or 30 days');
		redact = Boolean(redact) && (d.kind === 'reply' || TEXTY.has(d.view));
		if (!redact && (d.findings.length || !d.checked || d.partial) && confirm !== true) throw err(409, d.findings.length ? 'It looks like it holds secrets: confirm to share it anyway.' : 'This file cannot be fully checked for secrets: confirm to share it anyway.');
		d.taken = true; // one link per check, even when two taps arrive together (review, 2026-12-10)
		let text = d.kind === 'reply' ? d.text : null, buf = d.buf, left = d.findings;
		if (redact) {
			const src = text ?? decodeText(buf); const r = src == null ? null : await scanOff(src, { redact: true });
			if (!r) { d.taken = false; throw err(422, 'Could not remove them. Share it as it is (with the tick) or not at all.'); }
			if (text != null) text = r.text; else buf = Buffer.from(r.text);
			left = r.findings;
			if (left.length && confirm !== true) { d.taken = false; throw err(409, `${left.length} could not be removed: confirm to share it anyway.`); }
		}
		title = String(title ?? d.title).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, this.L.title) || d.title;
		const size = text != null ? Buffer.byteLength(text) : buf.length;
		if (await this.used() + size > this.L.total) { d.taken = false; throw err(507, 'Public files already take 2 GB. Revoke some first.'); }
		const token = randomBytes(16).toString('hex'), wrote = [];
		const put = async (part, data) => { const f = this.pathOf(token, part); await fs.writeFile(f, data, { mode: 0o600, flag: 'wx' }); wrote.push(f); };
		const rec = { kind: d.kind, session: d.session, title, at: this.now(), expires: Number(days) ? this.now() + Number(days) * 86400_000 : 0, size, views: 0, findings: left.length, checked: d.checked, redacted: redact || undefined, sha256: createHash('sha256').update(text ?? buf).digest('hex') };
		try {
			if (d.kind === 'reply') { await put('json', JSON.stringify({ text })); rec.ref = d.ref; }
			else {
				Object.assign(rec, { name: d.served || d.name, ext: d.ext, view: d.view, partial: d.partial || undefined }); await put('bin', buf); // one copy: a PDF (or a document's PDF) is what the pages come from
				if (d.pdf) rec.pages = await this.renderPages(token, this.pathOf(token, 'bin'), wrote);
			}
		} catch (e) { for (const f of wrote) await fs.rm(f, { force: true }); d.taken = false; throw e; }
		this.dropDraft(draftId);
		this.items.set(token, { ...rec, token }); await this.save();
		this.audit?.note({ ev: 'create', link: token.slice(0, 8), kind: rec.kind, session: rec.session, title, name: rec.name, size, expires: rec.expires ? new Date(rec.expires).toISOString() : 'never', findings: rec.findings, checked: rec.checked, redacted: rec.redacted, by: who });
		this.log.log(`[share] ${rec.kind} link ${token.slice(0, 6)} made (${rec.session.slice(0, 8)}${rec.name ? `, ${rec.name}` : ''})`);
		return this.items.get(token);
	}
	// the first pages of a PDF as pictures, once, when the link is made: { pages: shown, total } (poppler, argv only, 30 s a page)
	async renderPages(token, pdf, wrote) {
		const info = await run('pdfinfo', [pdf]); const total = Number(/^Pages:\s+(\d+)/m.exec(info || '')?.[1]) || 0;
		const n = Math.min(total, this.L.pages);
		for (let p = 1; p <= n; p++) {
			const stem = path.join(this.dir, `${token}.p${p}`);
			const ok = await run('pdftoppm', ['-png', '-singlefile', '-f', String(p), '-l', String(p), '-scale-to-x', String(this.L.pageWidth), '-scale-to-y', '-1', pdf, stem]);
			if (ok == null) return { shown: p - 1, total };
			await fs.chmod(stem + '.png', 0o600); wrote.push(stem + '.png');
		}
		return { shown: n, total };
	}
	async revoke(token, why = 'revoked', who = '') {
		await this.ready;
		const r = this.items.get(token); if (!r) return false;
		this.items.delete(token);
		for (const n of await fs.readdir(this.dir).catch(() => [])) if (n.startsWith(token + '.')) await fs.rm(path.join(this.dir, n), { force: true });
		await this.save();
		this.audit?.note({ ev: why, link: token.slice(0, 8), kind: r.kind, session: r.session, title: r.title, views: r.views || 0, by: who || undefined });
		this.log.log(`[share] ${r.kind} link ${token.slice(0, 6)} ${why}`);
		return true;
	}
	async sweep() { for (const [t, r] of this.items) if (r.expires && this.now() >= r.expires) await this.revoke(t, 'expired'); this.sweepDrafts(); }
	list({ session = null } = {}) {
		return [...this.items.values()].filter((r) => !session || r.session === session).sort((a, b) => b.at - a.at)
			.map((r) => ({ token: r.token, kind: r.kind, session: r.session, title: r.title, name: r.name || null, view: r.view || 'reply', size: r.size, at: r.at, expires: r.expires || 0, views: r.views || 0, lastView: r.lastView || 0, findings: r.findings || 0, checked: r.checked !== false, redacted: Boolean(r.redacted), ref: r.ref || null }));
	}
}
