// Meaning search for ⌃G (Ben, 2026-12-03: "fuzzy plus semantic", then "Local small model"): chats whose words differ from the
// query but whose meaning is close ("login bug" finds "authentication fails after a password reset").
// Each of Ben's messages and each of Claude's text replies (the first ~1000 characters: the model reads 256 tokens) becomes one
// vector from a small local model (all-MiniLM-L6-v2, 8-bit ONNX, ~23 MB, run on the CPU by @huggingface/transformers): nothing
// leaves the box. Vectors are kept as Int8 (384 bytes each), per chat, newest PER_CHAT, with the byte offset read so far, so a
// grown transcript only embeds its new lines (the same scheme as lib/search.mjs). A query is embedded too and compared with every
// vector (a dot product: they are normalised); a chat scores its best message.
// The model and the index live in a worker thread (semantic-worker.mjs), so embedding never stalls the server.
import { promises as fsp, constants as fsc } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { stripReminders } from './reminders.mjs'; import { qtBody } from '../public/js/injected.js';
import { semanticConfig } from './config.mjs';

// bge-base-en-v1.5 (Ben, 2026-12-03: "the semantic search model isn't quite cutting it", then "Units + bge-small" and "also bigger
// model"): tuned for query -> passage search, 768 dims, ~106 MB at 8 bits; it separated related from unrelated far better than
// all-MiniLM-L6-v2 on build's own text (0.70 vs ~0.3 where MiniLM gave 0.72 vs ~0.45), at ~48 long texts a second on 2 threads
export const MODEL = 'Xenova/bge-base-en-v1.5';
// how a model wants to be used: bge models pool on [CLS] and want queries (not passages) prefixed; others (MiniLM) mean-pool
export const modelUse = (m) => (/bge/i.test(m) ? { pooling: 'cls', query: 'Represent this sentence for searching relevant passages: ' } : { pooling: 'mean', query: '' });
const VERSION = 2;          // of what chunksOf() extracts: raise it and every chat is embedded again (2: chat title + summary, pieces prefixed with the title, status replies skipped)
const PER_CHAT = 400;       // vectors kept per chat (the newest)
const MIN_CHARS = 12;       // shorter messages ("yes", "go ahead") say nothing about the topic
const CHUNK_CHARS = 1000;   // the model reads ~256 tokens; more is cut anyway
const SHOW_CHARS = 240;     // text kept per vector, for the row's snippet
const LINE_MAX = 1_500_000; // a longer transcript line is a pasted picture or a tool result
const BATCH = 16;           // texts per model call (bge-base's activations for 32 long texts pushed the server to ~1.7 GB)
const DOC_READ = 512 << 10; // a meeting's or file's text read per file (the start)
const DOC_MAX = 150;        // vectors per meeting
const FILE_MAX = 40;        // vectors per file (its first ~32 KB): long texts embed at ~90 a second on 2 threads, so files stay small
const PIECE = 800;          // characters per piece of a meeting or file
const SLOW_MS = 3000;       // a file stat or read slower than this (a stalled share) stops the sweep: the rest wait for the next one
const SKIP_USER = /^\s*(<(command|local-command|system-reminder|task-notification)|\[(Wake-up|Request interrupted)|Ben (answered|declined to answer) your question card|Ben (saved|cancelled) the secret form)/; // build's own notes posted as user messages say nothing about the chat's topic (a delegated task or a watcher card does: those stay)

// Claude's running commentary between tool calls ("Checking the logs.", "Deploy is scheduled: …"): about 70% of all replies and
// close to any query, so it crowded real matches out. Replies under 120 characters, and under 250 that open like a progress note, are skipped.
const STATUS = /^(let me|let's|i'll|i will|i'm (going|now|checking|looking|reading|running)|checking|looking|reading|running|starting|waiting|ok\b|okay|done\.|got it|on it|meanwhile|while (that|it|this)|deploy is scheduled)/i;
export const statusLine = (t) => { t = String(t || '').trim(); return t.length < 120 || (t.length < 250 && STATUS.test(t)); };
// the texts worth a vector in one transcript line: [{who: 'you' | 'claude', text}]
export function chunksOf(line) {
	if (line.length > LINE_MAX || !line.includes('"message"')) return [];
	let m; try { m = JSON.parse(line); } catch { return []; }
	if (m.isSidechain || m.isMeta || m.isCompactSummary) return [];
	const c = m.message?.content, out = [];
	const add = (who, t) => { t = String(t || '').replace(/\s+/g, ' ').trim(); if (t.length >= MIN_CHARS) out.push({ who, text: t.slice(0, CHUNK_CHARS) }); };
	if (m.type === 'user') {
		const parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b) => b.type === 'text' && b.text).map((b) => b.text) : [];
		for (const p of parts) { const t = qtBody(stripReminders(p)); if (t && !SKIP_USER.test(t)) add('you', t); } // a Quick thought: his words only
	} else if (m.type === 'assistant' && Array.isArray(c)) {
		for (const b of c) if (b.type === 'text' && b.text && !statusLine(b.text)) add('claude', b.text);
	}
	return out;
}

// a meeting's or file's text in pieces of about PIECE characters, cut at line ends where it can
export function pieces(text) {
	const out = []; let cur = '';
	const push = () => { const t = cur.replace(/\s+/g, ' ').trim(); if (t.length >= MIN_CHARS) out.push(t); cur = ''; };
	for (const line of String(text || '').split('\n')) {
		if (cur.length + line.length + 1 > PIECE && cur) push();
		if (line.length > PIECE) { for (let i = 0; i < line.length; i += PIECE) { cur = line.slice(i, i + PIECE); push(); } continue; }
		cur += (cur ? '\n' : '') + line;
	}
	push();
	return out;
}
// gives up waiting after `ms` (the call itself cannot be cancelled: on a hung share it still holds a libuv thread, so callers stop
// the whole sweep at the first one and wait a while before the next)
export const withTimeout = (p, what, ms = SLOW_MS) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error(`slow ${what}`), { slow: true })), ms).unref())]);
const slow = withTimeout;
// the start of a text file ('' for a missing, binary or unreadable one). A timed-out open or read never waits on close(): close()
// waits for the read still running on that handle, so the handle is closed when the read settles (review, 2026-12-03)
async function readStart(file) {
	const op = fsp.open(file, 'r');
	let fh; try { fh = await slow(op, 'open'); } catch (e) { if (e.slow) { op.then((h) => h.close(), () => {}).catch(() => {}); throw e; } return ''; }
	const buf = Buffer.allocUnsafe(DOC_READ), rp = fh.read(buf, 0, DOC_READ, 0);
	let got; try { got = await slow(rp, 'read'); } catch (e) { rp.then(() => {}, () => {}).finally(() => fh.close().catch(() => {})); if (e.slow) throw e; return ''; }
	await fh.close().catch(() => {});
	const b = buf.subarray(0, got.bytesRead);
	if (b.subarray(0, 8192).includes(0)) return ''; // binary
	return new StringDecoder('utf8').write(b);
}
// a file that is really gone or not ours to read (pruned); any other error (ESTALE, EIO while a share remounts) leaves it as it is
export const GONE = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']);
const PAUSE_MS = 30 * 60_000; // after a slow stat or read, meetings and files wait this long
const cacheName = (id) => (/^[\w-]+$/.test(id) ? id : 'h-' + createHash('sha1').update(id).digest('hex'));

// Ben's own words say what a chat is about more often than Claude's replies do
const WEIGHT = { you: 1, title: 1, text: 1, claude: 0.95 };
const headText = (title, summary) => [String(title || '').trim(), String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 800)].filter(Boolean).join('. ');
// a list row as the meaning search takes it (its title and summary go in too)
export const semRow = (r) => ({ id: r.id, file: r.file, title: r.title || '', summary: r.summary?.text || '', last: r.last });

const toI8 = (f) => { const v = new Int8Array(f.length); for (let i = 0; i < f.length; i++) v[i] = Math.max(-127, Math.min(127, Math.round(f[i] * 127))); return v; };
const b64 = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const unb64 = (s) => { const b = Buffer.from(s, 'base64'); return new Int8Array(b.buffer, b.byteOffset, b.byteLength); };

/* The index itself (in the worker; the tests drive it directly with a stand-in embed). embed(texts) -> [Float32Array, normalised]. */
export class SemanticIndex {
	// recheckMs: a chat stat-checked this recently is not looked at again (new messages show up in the meaning search within it)
	constructor({ dir = null, embed, model = MODEL, recheckMs = 30_000 } = {}) {
		Object.assign(this, { dir, embed, model, recheckMs });
		this.docs = new Map(); this.queue = []; this.queued = new Set(); this.busy = false; this.statAt = 0; this.ready = dir ? fsp.mkdir(dir, { recursive: true }).catch(() => {}) : Promise.resolve();
	}
	async cached(id, file) {
		if (!this.dir) return null;
		try {
			const j = JSON.parse(await fsp.readFile(path.join(this.dir, cacheName(id) + '.json'), 'utf8')); // state-ok: a cache
			if (j.v !== VERSION || j.model !== this.model || j.file !== file || !Array.isArray(j.items)) return null;
			return { file, off: j.off, size: j.size, mtime: j.mtime, title: j.title ?? '', head: j.head ?? '', summary: j.summary ?? '', items: j.items.map((x) => ({ who: x.w, t: x.t, v: unb64(x.v) })) };
		} catch { return null; }
	}
	// embed what is new in a transcript; false when nothing changed. Yields between model calls, so queries are answered meanwhile.
	// meta: {title, summary}. The chat's title and summary are one vector of their own (its best description); every piece is
	// embedded as "<title>: <text>", so a piece that only makes sense in context ("yes, do that for the meeting one") still has
	// its topic. A new title embeds the whole chat again; a new summary only that vector.
	async update(id, file, { title = '', summary = '' } = {}) {
		title = String(title || '').slice(0, 120); // only what the prefix uses: a longer title drifting at its end changes nothing
		let st; try { st = await fsp.stat(file); } catch { return false; }
		let d = this.docs.get(id);
		if (!d) { d = await this.cached(id, file); if (d) this.docs.set(id, d); }
		if (!summary && d?.title === title) summary = d.summary || ''; // summaries live in memory only (get_chat_summary): after a restart the last one is kept, not dropped
		const head = headText(title, summary);
		if (d && d.file === file && d.size === st.size && d.mtime === st.mtimeMs && d.title === title) {
			d.checked = Date.now();
			if ((d.head || '') === head) return false;
			const [hv] = head ? await this.vectors([{ who: 'title', text: head }]) : [];
			d.items = d.items.filter((x) => x.who !== 'title'); if (hv) d.items.unshift(hv); d.head = head; d.summary = summary;
			if (this.dir) { await this.ready; await this.save(id, { file, off: d.off, size: d.size, mtime: d.mtime, title, head, summary }, d.items); }
			return true;
		}
		const from = d && d.file === file && st.size >= d.off && d.title === title ? d.off : 0;
		const oldHead = from && d.head === head ? d.items.find((x) => x.who === 'title') : null; // a growing chat keeps its head vector
		const items = from ? d.items.filter((x) => x.who !== 'title') : [];
		const fresh = []; let off = from;
		let fh; try { fh = await fsp.open(file, 'r'); } catch { return false; }
		try {
			const buf = Buffer.allocUnsafe(4 << 20), dec = new StringDecoder('utf8');
			let rest = '', pos = from, skipping = false;
			for (;;) {
				const { bytesRead: n } = await fh.read(buf, 0, buf.length, pos); if (!n) break; pos += n;
				const lines = (rest + dec.write(buf.subarray(0, n))).split('\n'); rest = lines.pop();
				if (skipping) { if (lines.length) { lines.shift(); skipping = false; } else rest = ''; }
				if (rest.length > LINE_MAX) { rest = ''; skipping = true; }
				for (const l of lines) for (const c of chunksOf(l)) fresh.push(c);
				if (fresh.length > PER_CHAT * 2) fresh.splice(0, fresh.length - PER_CHAT); // only the newest are kept anyway
				const nl = buf.lastIndexOf(10, n - 1); if (nl >= 0) off = pos - n + nl + 1; // a line still being written is read again next time
			}
		} finally { await fh.close(); }
		const pre = title ? title.slice(0, 120) + ': ' : '';
		for (const it of await this.vectors(fresh.slice(-PER_CHAT).map((x) => ({ who: x.who, text: pre + x.text, show: x.text })))) items.push(it);
		if (items.length > PER_CHAT) items.splice(0, items.length - PER_CHAT);
		const [hv] = oldHead ? [oldHead] : head ? await this.vectors([{ who: 'title', text: head }]) : [];
		if (hv) items.unshift(hv);
		d = { file, off, size: st.size, mtime: st.mtimeMs, items, checked: Date.now(), title, head, summary }; this.docs.set(id, d);
		if (this.dir) {
			await this.ready;
			await this.save(id, { file, off, size: d.size, mtime: d.mtime, title, head, summary }, items);
		}
		return true;
	}
	// [{who, text}] -> [{who, t, v}] in the same order; batched by length (a batch pads to its longest text), yielding between batches
	async vectors(texts) {
		const order = texts.map((x, i) => i).sort((a, b) => texts[a].text.length - texts[b].text.length), out = new Array(texts.length);
		for (let i = 0; i < order.length; i += BATCH) {
			const part = order.slice(i, i + BATCH), vecs = await this.embed(part.map((k) => texts[k].text));
			part.forEach((k, j) => { out[k] = { who: texts[k].who, t: (texts[k].show ?? texts[k].text).slice(0, SHOW_CHARS), v: toI8(vecs[j]) }; });
			await new Promise((res) => setImmediate(res));
		}
		return out;
	}
	async save(id, head, items) {
		const p = path.join(this.dir, cacheName(id) + '.json');
		try { await fsp.writeFile(p + '.tmp', JSON.stringify({ v: VERSION, model: this.model, ...head, items: items.map((x) => ({ w: x.who, t: x.t, v: b64(x.v) })) })); await fsp.rename(p + '.tmp', p); } catch {}
	}
	// a meeting or a file (row {id, title, paths}): embedded whole again when its title or any file's size or time changed
	async updateDoc(r) {
		const sig = [r.title || ''];
		for (const p of r.paths) {
			let mark = '-';
			try { const st = await slow(fsp.stat(p), 'stat'); if (st.isFile()) { await slow(fsp.access(p, fsc.R_OK), 'stat'); mark = `${st.size}:${st.mtimeMs}`; } }
			catch (e) { if (e.slow) throw e; if (!GONE.has(e.code)) mark = '?'; }
			sig.push(mark);
		}
		if (sig.includes('?')) return false; // the share is having trouble: keep what we have, try next sweep
		const file = sig.join('|');
		// every file gone, unreadable or not a file any more (Ben, 2026-12-03: "not accessible files should be pruned"): forgotten, cache and all
		if (sig.slice(1).every((x) => x === '-')) { this.docs.delete(r.id); if (this.dir) await fsp.rm(path.join(this.dir, cacheName(r.id) + '.json'), { force: true }).catch(() => {}); return false; }
		let d = this.docs.get(r.id);
		if (!d) { d = await this.cached(r.id, file); if (d) this.docs.set(r.id, d); }
		if (d && d.file === file) return false;
		const texts = r.title ? [{ who: 'title', text: String(r.title).slice(0, CHUNK_CHARS) }] : [];
		const max = r.id.startsWith('f:') ? FILE_MAX : DOC_MAX;
		const pre = r.title ? String(r.title).slice(0, 120) + ': ' : ''; // each piece carries the meeting's or file's name, as chat pieces carry the chat's title
		for (const p of r.paths) for (const t of pieces(await readStart(p))) { if (texts.length >= max) break; texts.push({ who: 'text', text: pre + t, show: t }); }
		const items = await this.vectors(texts);
		if (this.docIds && !this.docIds.has(r.id)) return false; // left the list while it was being embedded: not saved again
		this.docs.set(r.id, { file, off: 0, size: 0, mtime: 0, items });
		if (this.dir) { await this.ready; await this.save(r.id, { file, off: 0, size: 0, mtime: 0 }, items); }
		return true;
	}
	// the meetings and files to keep embedded (replaces the last list; ones gone from it are pruned, memory and cache)
	setDocs(rows) {
		const keep = new Set(rows.map((r) => r.id));
		for (const r of this.docRows || []) if (!keep.has(r.id)) { this.docs.delete(r.id); if (this.dir) fsp.rm(path.join(this.dir, cacheName(r.id) + '.json'), { force: true }).catch(() => {}); }
		// the first list after a start also prunes cached meetings and files that left it while the server was down
		if (!this.docRows && this.dir) { const names = new Set([...keep].map((id) => cacheName(id) + '.json')); fsp.readdir(this.dir).then((ls) => Promise.all(ls.filter((n) => n.startsWith('h-') && n.endsWith('.json') && !names.has(n)).map((n) => fsp.rm(path.join(this.dir, n), { force: true })))).catch(() => {}); }
		this.docRows = rows; this.docIds = keep;
		if (Date.now() < (this.pausedUntil || 0)) return; // a recent stall: the list is kept, the files wait
		this.sync(rows);
	}
	// queue the transcripts that may be new or changed (newest conversations first) and work through them; update() skips unchanged ones
	sync(rows) {
		for (const r of rows) if (r.paths && !this.queued.has(r.id)) { this.queued.add(r.id); this.queue.push(r); }
		else if (r.file && !this.queued.has(r.id)) {
			const d = this.docs.get(r.id);
			if (d && d.file === r.file && d.title === String(r.title || '').slice(0, 120) && (!r.summary || (d.head || '') === headText(d.title, r.summary)) && Date.now() - (d.checked || 0) < this.recheckMs) continue; /* stat-checked lately: queries come every few seconds while typing */
			this.queued.add(r.id); this.queue.push(r);
		}
		if (!this.busy && this.queue.length) this.drain();
	}
	async drain() {
		this.busy = true;
		try {
			while (this.queue.length) {
				const r = this.queue.shift();
				try { if (r.paths) await this.updateDoc(r); else await this.update(r.id, r.file, { title: r.title || '', summary: r.summary || '' }); }
				catch (e) {
					this.lastError = String(e?.message || e);
					// a stalled share: drop the other meetings and files of this sweep and pause them for a while (each stuck call holds a
					// thread of the pool the whole server shares), keep the chats
					if (e.slow) this.pausedUntil = Date.now() + PAUSE_MS;
					if (e.slow) for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i].paths) { this.queued.delete(this.queue[i].id); this.queue.splice(i, 1); }
				}
				this.queued.delete(r.id);
			}
		}
		finally { this.busy = false; }
	}
	idle() { return new Promise((res) => { const t = () => (this.busy || this.queue.length ? setTimeout(t, 20) : res()); t(); }); }
	pending() { return this.queue.length + (this.busy ? 1 : 0); }

	// rows: [{id}]; qv: the query's vector (floats, normalised). -> { hits: [{id, score, who, snip}], total, pending }: each chat's best message, closest first
	// min: bge-base on build's own text (2026-12-03): real matches 0.6-0.75, queries with no real match topped out at ~0.49
	match(rows, qv, { limit = 20, min = 0.55 } = {}) {
		const q = Float32Array.from(qv, (x) => x / 127), dim = q.length, hits = [];
		for (const r of rows) {
			const d = this.docs.get(r.id); if (!d?.items.length) continue;
			let best = -1, bi = null;
			for (const it of d.items) { const v = it.v; if (v.length !== dim) continue; let s = 0; for (let i = 0; i < dim; i++) s += q[i] * v[i]; s *= WEIGHT[it.who] ?? 1; if (s > best) { best = s; bi = it; } }
			if (best >= min) hits.push({ id: r.id, score: Math.round(best * 1000) / 1000, who: bi.who, snip: bi.t });
		}
		hits.sort((a, b) => b.score - a.score);
		return { hits: hits.slice(0, limit), total: hits.length, pending: this.pending() };
	}
}

/* ----- the server's side: one worker, asked by message (as lib/search.mjs's Search) ----- */
export class Semantic {
	constructor({ dir, models, model = MODEL, threads = 2, download = true, idleMs }) { Object.assign(this, { dir, models, model, threads, download, idleMs }); this.n = 0; this.waiting = new Map(); this.worker = null; }
	start() {
		if (this.worker) return this.worker;
		const w = new Worker(new URL('./semantic-worker.mjs', import.meta.url), { workerData: { dir: this.dir, models: this.models, model: this.model, threads: this.threads, download: this.download, idleMs: this.idleMs } });
		w.unref();
		w.on('message', (m) => { const f = this.waiting.get(m.n); if (f) { this.waiting.delete(m.n); f(m); } });
		const gone = () => { if (this.worker === w) this.worker = null; for (const f of this.waiting.values()) f({ error: 'semantic search stopped' }); this.waiting.clear(); };
		w.on('error', (e) => { console.error('[semantic]', e?.message || e); gone(); }); w.on('exit', gone);
		return (this.worker = w);
	}
	// the first query loads the model (a few seconds; the first ever downloads it): a longer wait than the word search's
	ask(msg, ms = 20_000) {
		const w = this.start(), n = ++this.n;
		return new Promise((res) => {
			const t = setTimeout(() => { this.waiting.delete(n); res({ error: 'semantic search timed out' }); }, ms);
			this.waiting.set(n, (m) => { clearTimeout(t); res(m); });
			w.postMessage({ ...msg, n });
		});
	}
	query(rows, q, limit) { return this.ask({ t: 'query', rows, q, limit }); }
	warm(rows) { this.start().postMessage({ t: 'sync', rows }); }
	docs(rows) { this.start().postMessage({ t: 'docs', rows }); }
}

// the server's one meaning search, or null when it is off (SEMANTIC=0, tests): a worker with the model, cache in DATA_DIR/cache/semantic,
// model files in DATA_DIR/cache/models; it starts embedding the chats 20 s after boot (as the word index does)
export function semanticFor(dataDir, { chat, searchRow }, cfg = semanticConfig()) {
	if (!cfg.on) return null;
	const s = new Semantic({ dir: path.join(dataDir, 'cache', 'semantic'), models: path.join(dataDir, 'cache', 'models'), model: cfg.model, threads: cfg.threads, idleMs: cfg.idleMs });
	if (cfg.warm) setTimeout(() => chat.searchRows(true).then((rows) => s.warm(rows.map(semRow))).catch(() => {}), 20_000).unref();
	return s;
}
