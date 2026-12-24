// The sidebar search over the conversations' own text (Ben, 2026-11-17: "make it work more fuzzy including more of the transcripts").
// Each transcript's words (his messages, Claude's replies, the commands and files of tool calls) are extracted once, kept per
// session with the byte offset they were read up to (a grown file is only read from there) and matched by word:
//   exact = the query word is part of a word of the title / project / first prompt / transcript;
//   fuzzy = only for a word that finds (almost) nothing: words one or two letters off (also as the start of a longer word).
// The index lives in a worker thread (search-worker.mjs), so reading 2 GB of transcripts never stalls the server.
import { openSync, readSync, closeSync, statSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { stripReminders } from './reminders.mjs';
import { injected, NOT_FROM, qtBody } from '../public/js/injected.js';
import { USER_NAME } from './site.mjs';
import { textRefs } from './refs.mjs';

const VERSION = 6;          // of what lineParts() extracts: raise it and every cached text is read again (2: + files touched, 2026-12-01; 4: build's own messages labelled, 2026-12-11; 5: a Quick thought's wrapper left out, 2026-12-13; 6: + links, paths and pictures written in chats, for the Quick thought search, 2026-12-15)
const CAP = 600_000;        // characters of text kept per conversation (the newest)
const LINE_MAX = 1_500_000; // a longer transcript line is a pasted picture or a tool result
const FILES_MAX = 300;      // files touched kept per conversation (the newest)
const REFS_MAX = 300;       // links, paths and pictures written in a conversation's messages (the newest)
const REF_TEXT_MAX = 100_000; // characters of one text block looked at for refs
const REF_HINT = /https?:\/\/|`|\]\(|~\/|\/(?:home|mnt|tmp|uploads|cache)\//; // text with none of these cannot hold a ref: skip the Markdown parse
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SKIP_USER = /^\s*<(command|local-command|system-reminder|task-notification)/;

export function tokens(s) {
	const out = []; for (const m of String(s || '').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) if (m[0].length <= 32) out.push(m[0]);
	return out;
}
// words worth remembering for typo matching: not numbers, ids or hashes
const wordy = (w) => w.length >= 3 && w.length <= 24 && !/\d.*\d.*\d/.test(w);

// a message build put into the chat itself (public/js/injected.js): every line of it carries its label, so a snippet from anywhere in
// it says "Build update" and never reads as the user's words (Ben, 2026-12-11); the first line adds "· not from Ben". His own text is unchanged.
function labelled(t) {
	const inj = injected(t); if (!inj) return qtBody(t); // a Quick thought: his words only, not its lead and hint (public/js/injected.js)
	// the first line says whose it is in full; the rest carry only the kind's label, so a search for the name or "from" does not hit every line
	const lines = [...new Set([inj.summary, ...inj.body.split('\n')].map((l) => l.trim()).filter(Boolean))];
	return lines.map((l, i) => (i ? `${inj.label}: ` : `${inj.label} · ${NOT_FROM} ${USER_NAME}: `) + l).join('\n');
}
// the searchable text of one transcript line ('' when it has none)
export const lineText = (line) => lineParts(line).text;
// its text, and the files its tool calls read or changed (⌃G's search, 2026-12-01): [{p, at, edit}]
const NONE = { text: '', files: null, refs: null };
// what a text block points at (lib/refs.mjs's rules, the files pane's): [{k: 'f' file | 'l' link | 'p' picture, r, t: link text, at}]
function collectRefs(text, at, refs) {
	if (!text || !REF_HINT.test(text)) return;
	if (text.length > REF_TEXT_MAX) text = text.slice(0, REF_TEXT_MAX); // a huge block (a pasted log): its first part only, the Markdown parse is the cost
	const put = (k, r, t) => { if (r) refs.push({ k, r: String(r), t: t ? String(t).slice(0, 200) : '', at }); };
	textRefs(text, { file: (p) => put('f', p), link: (href, t) => put('l', href, t), pic: (src, name) => put('p', src, name), mark: () => 0 });
}
export function lineParts(line) {
	if (line.length > LINE_MAX || !line.includes('"message"')) return NONE;
	let m; try { m = JSON.parse(line); } catch { return NONE; }
	if (m.isSidechain || m.isMeta || m.isCompactSummary) return NONE;
	const c = m.message?.content, out = [], at = Date.parse(m.timestamp) || 0; let files = null, refs = null;
	const ref = (t) => { const got = []; collectRefs(t, at, got); if (got.length) (refs ||= []).push(...got); };
	if (m.type === 'user') {
		if (typeof c === 'string') { const t = stripReminders(c); if (t && !SKIP_USER.test(t)) { out.push(labelled(t)); if (!injected(t)) ref(qtBody(t)); } }
		else if (Array.isArray(c)) for (const b of c) { const t = b.type === 'text' && b.text ? stripReminders(b.text) : ''; if (t && !SKIP_USER.test(t)) { out.push(labelled(t)); if (!injected(t)) ref(qtBody(t)); } }
	} else if (m.type === 'assistant' && Array.isArray(c)) {
		for (const b of c) {
			if (b.type === 'text' && b.text) { out.push(b.text); ref(b.text); }
			else if (b.type === 'tool_use' && b.input && typeof b.input === 'object') {
				for (const k of ['file_path', 'path', 'pattern', 'description', 'query', 'url', 'prompt']) /* not `command`: shell text matched everything (echo, head, grep) */ { const v = b.input[k]; if (typeof v === 'string' && v) out.push(v.slice(0, 300)); }
				const fp = b.input.file_path || b.input.notebook_path;
				if (typeof fp === 'string' && fp && fp.length <= 1024 && !/[\0\r\n]/.test(fp)) (files ||= []).push({ p: fp, at: Date.parse(m.timestamp) || 0, edit: EDIT_TOOLS.has(b.name) });
			}
		}
	}
	return { text: out.join('\n').trim(), files, refs };
}
// one conversation's refs, newest last: k+r -> {k, r, t, at, by}; the newest mention wins (its time and author), a link text once seen is kept
function addRefs(map, refs) {
	for (const x of refs) { const key = x.k + '\0' + x.r, o = map.get(key); map.delete(key); map.set(key, { ...x, t: x.t || o?.t || '', at: Math.max(x.at, o?.at || 0) }); }
	while (map.size > REFS_MAX) map.delete(map.keys().next().value);
}
// one conversation's files touched, newest last: path -> {at, edit}; a file once changed stays `edit`
function addFiles(map, files) {
	for (const f of files) { const o = map.get(f.p); map.delete(f.p); map.set(f.p, { at: Math.max(f.at, o?.at || 0), edit: f.edit || Boolean(o?.edit) }); }
	while (map.size > FILES_MAX) map.delete(map.keys().next().value);
}

// Bounded Damerau-Levenshtein: the distance, or max + 1 when it is larger
export function editDistance(a, b, max = 2) {
	const la = a.length, lb = b.length; if (Math.abs(la - lb) > max) return max + 1;
	let p2 = null, p1 = new Array(lb + 1), cur = new Array(lb + 1);
	for (let j = 0; j <= lb; j++) p1[j] = j;
	for (let i = 1; i <= la; i++) {
		cur[0] = i; let best = cur[0]; const ca = a.charCodeAt(i - 1);
		for (let j = 1; j <= lb; j++) {
			const cb = b.charCodeAt(j - 1), cost = ca === cb ? 0 : 1;
			let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + cost);
			if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) v = Math.min(v, p2[j - 2] + 1);
			cur[j] = v; if (v < best) best = v;
		}
		if (best > max) return max + 1;
		const t = p2 || new Array(lb + 1); p2 = p1; p1 = cur; cur = t;
	}
	return p1[lb];
}
// how far a typed word is from a known one: as the whole word, or (one letter off at most) as its beginning
export function fuzzyDistance(w, cand, loose = true) {
	const max = loose && w.length >= 9 && w[0] === cand[0] ? 2 : 1;
	let d = editDistance(w, cand, max);
	if (d > 1 && cand.length > w.length && (editDistance(w, cand.slice(0, w.length), 1) <= 1 || editDistance(w, cand.slice(0, w.length + 1), 1) <= 1)) d = Math.min(d, 1.5);
	return d <= 2 && (d <= max || d === 1.5) ? d : 99;
}

// does a text hold a word a typo away from w (w of 4+ letters; one letter off, or the start of a longer word)? For the file and
// meeting sections of ⌃G, which only try this when the plain pass finds (almost) nothing
export function fuzzyHas(w, text) {
	if (w.length < 4) return false;
	for (const t of tokens(text)) if (t !== w && wordy(t) && fuzzyDistance(w, t, false) < 99) return true;
	return false;
}

const vocabOf = (set) => ' ' + [...set].join(' ') + ' ';

export class Index {
	constructor(dir = null) { this.dir = dir; this.docs = new Map(); this.words = new Set(); this.queue = []; this.queued = new Set(); this.busy = false; this.statAt = 0; this.prep = new Map(); if (dir) mkdirSync(dir, { recursive: true }); }

	/* ----- building ----- */
	setText(id, d, text) {
		this.gen = (this.gen || 0) + 1; // files() rebuilds its merged map after any change
		if (text.length > CAP) { text = text.slice(-CAP); const nl = text.indexOf('\n'); if (nl >= 0 && nl < 2000) text = text.slice(nl + 1); }
		d.text = text; d.low = null;
		const set = new Set(tokens(text)); d.vocab = vocabOf(set);
		for (const w of set) if (wordy(w)) this.words.add(w);
		this.docs.set(id, d);
	}
	// read what is new in a transcript; false when nothing changed. Yields between chunks so queries are answered meanwhile.
	async update(id, file) {
		let st; try { st = statSync(file); } catch { return false; }
		let d = this.docs.get(id);
		if (!d && this.dir) { try { const j = JSON.parse(readFileSync(path.join(this.dir, id + '.json'), 'utf8')); if (j.v === VERSION && j.file === file && typeof j.text === 'string') { d = { file, off: j.off, size: j.size, mtime: j.mtime, files: new Map(Array.isArray(j.files) ? j.files.map((f) => [f.p, { at: f.at || 0, edit: Boolean(f.edit) }]) : []), refs: new Map(Array.isArray(j.refs) ? j.refs.map((x) => [x.k + '\0' + x.r, x]) : []) }; this.setText(id, d, j.text); } } catch {} } // state-ok: a cache
		if (d && d.file === file && d.size === st.size && d.mtime === st.mtimeMs) return false;
		let off = d && d.file === file && st.size >= d.off ? d.off : 0, text = off ? d.text : '';
		const files = off && d.files ? new Map(d.files) : new Map(), refs = off && d.refs ? new Map(d.refs) : new Map();
		const parts = text ? [text] : [], dec = new StringDecoder('utf8'), buf = Buffer.allocUnsafe(4 << 20);
		let fd; try { fd = openSync(file, 'r'); } catch { return false; }
		try {
			let rest = '', pos = off, kept = text.length, skipping = false;
			for (;;) {
				const n = readSync(fd, buf, 0, buf.length, pos); if (!n) break; pos += n;
				const lines = (rest + dec.write(buf.subarray(0, n))).split('\n'); rest = lines.pop();
				// a line still open after 4 MB is a pasted picture: drop it piece by piece instead of growing a string
				if (skipping) { if (lines.length) { lines.shift(); skipping = false; } else rest = ''; }
				if (rest.length > LINE_MAX) { rest = ''; skipping = true; }
				for (const l of lines) { const { text: t, files: fs, refs: rs } = lineParts(l); if (t) { parts.push(t); kept += t.length + 1; } if (fs) addFiles(files, fs); if (rs) addRefs(refs, rs); }
				if (kept > CAP * 3) { const all = parts.join('\n').slice(-CAP); parts.length = 0; parts.push(all); kept = all.length; }
				// only whole lines count as read: a line still being written is read again next time
				const nl = buf.lastIndexOf(10, n - 1); if (nl >= 0) off = pos - n + nl + 1;
				await new Promise((r) => setImmediate(r));
			}
		} finally { closeSync(fd); }
		d = { file, off, size: st.size, mtime: st.mtimeMs, files, refs }; this.setText(id, d, parts.join('\n'));
		if (this.dir) { try { const p = path.join(this.dir, id + '.json'); writeFileSync(p + '.tmp', JSON.stringify({ v: VERSION, file, off, size: d.size, mtime: d.mtime, text: d.text, files: [...files].map(([fp, f]) => ({ p: fp, at: f.at, edit: f.edit || undefined })), refs: [...refs.values()] })); renameSync(p + '.tmp', p); } catch {} }
		return true;
	}
	// queue the transcripts that are new or changed (in the order given: newest conversations first) and work through them
	sync(rows) {
		for (const r of rows) if (r.file && !this.queued.has(r.id)) {
			const d = this.docs.get(r.id);
			if (d && d.file === r.file) { try { const st = statSync(r.file); if (st.size === d.size && st.mtimeMs === d.mtime) continue; } catch { continue; } }
			this.queued.add(r.id); this.queue.push(r);
		}
		if (!this.busy && this.queue.length) this.drain();
	}
	async drain() {
		this.busy = true;
		try { while (this.queue.length) { const r = this.queue.shift(); try { await this.update(r.id, r.file); } catch {} this.queued.delete(r.id); } }
		finally { this.busy = false; }
	}
	idle() { return new Promise((res) => { const t = () => (this.busy || this.queue.length ? setTimeout(t, 20) : res()); t(); }); }

	/* ----- asking ----- */
	// rows: [{id, file, title, project, account, firstPrompt, last}]. Answers { hits: [{id, score, fuzzy, snip, why}], total, pending }
	// `why`: where its words were found, as bits: 1 title, 2 project/account, 4 what was said (or the first prompt), 8 a typo away.
	// Options for the Quick thought search (js/quick-find.js, 2026-12-10; the sidebar keeps the defaults):
	//   most  for 3+ words, a chat that has most of them (at least 2, or 40%) is kept instead of needing every word: a task typed as a
	//         sentence ("make the outline pane wider on iPhone") finds the chat that has "outline", "pane" and "iPhone"
	//   norm  words found only in what was said count less in a long chat (BM25-style length normalisation: x0.87 at 20k characters,
	//         x0.47 at 600k), so a chat holding nearly every word somewhere (the Concierge, a long job) no longer wins on that alone
	search(rows, q, { limit = 80, most = false, norm = false } = {}) {
		const words = [...new Set(tokens(q))].slice(0, 8);
		if (!words.length) return { hits: [], total: 0, pending: this.queue.length };
		const P = rows.map((r) => {
			const key = `${r.title}\x1f${r.project}\x1f${r.account}\x1f${r.firstPrompt}`; let p = this.prep.get(r.id);
			if (!p || p.key !== key) {
				const tt = tokens(r.title), pt = tokens(`${r.project || 'home'} ${r.account || ''}`), ft = tokens(r.firstPrompt);
				p = { key, title: vocabOf(new Set(tt)), proj: vocabOf(new Set(pt)), first: vocabOf(new Set(ft)) };
				for (const w of [...tt, ...pt, ...ft]) if (wordy(w)) this.words.add(w);
				this.prep.set(r.id, p);
			}
			return p;
		});
		const D = rows.map((r) => this.docs.get(r.id));
		const score = new Float64Array(rows.length), alive = new Uint8Array(rows.length).fill(1), fuzzy = new Uint8Array(rows.length), inText = rows.map(() => null), weak = new Uint8Array(rows.length);
		const why = new Uint8Array(rows.length), found = new Uint8Array(rows.length), loose = most && words.length > 2;
		const need = loose ? Math.max(2, Math.ceil(words.length * 0.4)) : words.length;
		const lenF = norm ? D.map((d) => 1 / (1 + Math.log10(1 + (d?.text?.length || 0) / 50000))) : null;
		const bit = (s) => (s === 8 ? 1 : s === 5 ? 2 : 4);
		// where a term is found in row i, as points: title 8, project/account 5, anything said in it 2 (so those stay newest first)
		const where = (i, term) => {
			if (P[i].title.includes(term)) return 8; if (P[i].proj.includes(term)) return 5;
			if (D[i]?.vocab.includes(term) || P[i].first.includes(term)) return 2; return 0;
		};
		for (const w of words) {
			const got = new Float64Array(rows.length); let n = 0;
			for (let i = 0; i < rows.length; i++) if (alive[i]) { const s = where(i, w); if (s) { got[i] = lenF && s === 2 ? s * lenF[i] : s; why[i] |= bit(s); n++; if (s === 2) weak[i] = 1; if (s === 2) inText[i] ||= w; } }
			if (n < (loose ? 1 : 3) && w.length >= 4) { // with "most" (a sentence), only for a word nothing has: a typo pass per rare word over every row is the costly part
				// almost nothing has this word: try the known words that are a typo away, nearest first (two letters off only when nothing has it)
				const cands = []; for (const c of this.words) { if (c === w || c.includes(w)) continue; const d = fuzzyDistance(w, c, n === 0); if (d < 99) cands.push([d, c]); }
				cands.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length);
				for (const [d, c] of cands.slice(0, loose ? 8 : 24)) for (let i = 0; i < rows.length; i++) if (alive[i] && !got[i]) {
					const s = where(i, ' ' + c + ' '); if (!s) continue;
					got[i] = (lenF && s === 2 ? s * lenF[i] : s) / (2 + d); fuzzy[i] = 1; why[i] |= bit(s) | 8; if (s === 2) weak[i] = 1; if (s === 2) inText[i] ||= c;
				}
			}
			// a word few chats have counts for more than one every chat has: x0.8 .. x1.4, small enough that the field tiers (8 / 5 / 2) keep their order
			let total = 0; for (let i = 0; i < rows.length; i++) if (got[i]) total++;
			const idf = total ? 0.8 + 0.6 * Math.log(1 + rows.length / total) / Math.log(1 + rows.length) : 1;
			for (let i = 0; i < rows.length; i++) if (alive[i]) { if (got[i]) { score[i] += got[i] * idf; found[i]++; } else if (!loose) alive[i] = 0; }
		}
		if (loose) for (let i = 0; i < rows.length; i++) if (alive[i] && found[i] < need) alive[i] = 0;
		// recent chats first among like matches: up to +25% for one touched now, halving every 30 days (under the gap between field tiers)
		const now = Date.now();
		for (let i = 0; i < rows.length; i++) if (alive[i] && rows[i].last > 1e11) score[i] *= 1 + 0.25 * Math.pow(0.5, Math.max(0, now - rows[i].last) / (30 * 86400_000));
		const idx = []; for (let i = 0; i < rows.length; i++) if (alive[i]) idx.push(i);
		idx.sort((a, b) => score[b] - score[a] || (rows[b].last || 0) - (rows[a].last || 0));
		const hits = idx.slice(0, limit).map((i) => ({ id: rows[i].id, score: Math.round(score[i] * 100) / 100, fuzzy: Boolean(fuzzy[i]), snip: weak[i] && inText[i] ? this.snippet(D[i], inText[i]) : null, why: why[i], ...(loose ? { found: found[i], of: words.length } : {}) }));
		return { hits, total: idx.length, pending: this.queue.length + (this.busy ? 1 : 0) };
	}
	// Files Claude read or changed in these conversations (⌃G, 2026-12-01): newest first, one row per path (its newest chat), each word of q
	// in the file name (scores more, more at its start) or anywhere in the path. -> { files: [{path, name, at, edit, id}], total, pending }
	files(rows, q, { limit = 30 } = {}) {
		const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
		// the merged list (one entry per path, newest first, names and lower-cased forms ready) is kept until a transcript or the rows change
		let hsh = 0; for (const r of rows) for (let k = 0; k < r.id.length; k++) hsh = (hsh * 31 + r.id.charCodeAt(k)) | 0; // which rows, cheaply
		const key = `${this.gen || 0}|${rows.length}|${hsh}`;
		if (this.filesKey !== key) {
			const best = new Map();
			for (const r of rows) {
				const d = this.docs.get(r.id); if (!d?.files) continue;
				for (const [p, f] of d.files) { const o = best.get(p); if (!o || f.at > o.at) best.set(p, { path: p, at: f.at, edit: f.edit || Boolean(o?.edit), id: r.id }); else if (f.edit) o.edit = true; }
			}
			this.filesAll = [...best.values()].sort((a, b) => b.at - a.at).map((x) => { const name = x.path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || x.path; return { ...x, name, nm: name.toLowerCase(), lp: x.path.toLowerCase() }; });
			this.filesKey = key;
		}
		const hits = [];
		for (const x of this.filesAll) {
			let score = 0, ok = true;
			for (const w of words) { if (x.nm.includes(w)) score += x.nm.startsWith(w) ? 3 : 2; else if (x.lp.includes(w)) score += 1; else { ok = false; break; } }
			if (ok) hits.push([score, x]);
		}
		// (almost) nothing: names a typo away count too, below any plain hit
		if (words.length && hits.length < 3) {
			const seen = new Set(hits.map(([, x]) => x.path));
			for (const x of this.filesAll) {
				if (seen.has(x.path)) continue;
				let score = 0, ok = true;
				for (const w of words) { if (x.nm.includes(w)) score += 2; else if (x.lp.includes(w)) score += 1; else if (fuzzyHas(w, x.nm)) score += 0.5; else { ok = false; break; } }
				if (ok && score) hits.push([score / 2, { ...x, fuzzy: true }]);
			}
		}
		if (words.length) hits.sort((a, b) => b[0] - a[0] || b[1].at - a[1].at); // else already newest first
		return { files: hits.slice(0, Math.max(1, Math.min(500, limit))).map(([, { nm, lp, ...x }]) => x), total: hits.length, pending: this.queue.length + (this.busy ? 1 : 0) };
	}
	// Links, paths and pictures written in these conversations' messages (the Quick thought search, 2026-12-15): one row per k+r (its newest chat),
	// every word of q in its name (a path's last part, a link's host and path) or its link text (score 2, 3 at the start of the name) or anywhere in the
	// path or link (1). -> { refs: [{k, r, t, at, by, id}], total, pending }, best first, then newest
	refs(rows, q, { limit = 200 } = {}) {
		const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
		const pending = this.queue.length + (this.busy ? 1 : 0);
		if (!words.length) return { refs: [], total: 0, pending };
		let hsh = 0; for (const r of rows) for (let k = 0; k < r.id.length; k++) hsh = (hsh * 31 + r.id.charCodeAt(k)) | 0;
		// the merged list is kept while the rows are the same and it is under 5 s old, even if a streaming chat moved `gen`: sorting every ref of every chat per query is the cost
		const rkey = `${rows.length}|${hsh}`, nowMs = Date.now();
		if (this.refsRows !== rkey || (this.refsGen !== (this.gen || 0) && nowMs - (this.refsBuilt || 0) >= 5000)) {
			const best = new Map();
			for (const r of rows) {
				const d = this.docs.get(r.id); if (!d?.refs) continue;
				for (const x of d.refs.values()) { const k = x.k + '\0' + x.r, o = best.get(k); if (!o || x.at > o.at) best.set(k, { ...x, t: x.t || o?.t || '', id: r.id }); else if (x.t && !o.t) o.t = x.t; }
			}
			this.refsAll = [...best.values()].sort((a, b) => b.at - a.at).map((x) => {
				let nm; if (x.k === 'l') { const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(x.r); nm = m ? m[1] + m[2] : x.r; } else nm = x.r.split(/[?#]/)[0].replace(/[/\\]+$/, '').split(/[/\\]/).pop() || x.r;
				return { ...x, nm: nm.toLowerCase(), tx: x.t.toLowerCase(), lp: x.r.toLowerCase() };
			});
			this.refsRows = rkey; this.refsGen = this.gen || 0; this.refsBuilt = nowMs;
		}
		const hits = [];
		for (const x of this.refsAll) {
			let score = 0, ok = true;
			for (const w of words) { if (x.nm.includes(w)) score += x.nm.startsWith(w) ? 3 : 2; else if (x.tx.includes(w)) score += 2; else if (x.lp.includes(w)) score += 1; else { ok = false; break; } }
			if (ok) hits.push([score, x]);
		}
		hits.sort((a, b) => b[0] - a[0] || b[1].at - a[1].at);
		return { refs: hits.slice(0, Math.max(1, Math.min(1000, limit))).map(([, { nm, tx, lp, ...x }]) => x), total: hits.length, pending };
	}
	// the newest place a term appears in a conversation: { text, at, len } with the term at text[at .. at+len]
	snippet(d, term) {
		if (!d?.text) return null;
		d.low ||= d.text.toLowerCase(); if (d.low.length !== d.text.length) return null; // a letter whose lower case is longer: offsets would be off
		// the newest occurrence, preferring one at the start of a word among the last few
		let at = -1; for (let from = d.low.length, tries = 0; tries < 20; tries++) {
			const k = d.low.lastIndexOf(term, from); if (k < 0) break; if (at < 0) at = k;
			if (k === 0 || !/[\p{L}\p{N}]/u.test(d.low[k - 1])) { at = k; break; }
			if (k === 0) break; from = k - 1;
		}
		if (at < 0) return null;
		let a = Math.max(0, at - 48), b = Math.min(d.text.length, at + term.length + 150);
		const nl = d.text.lastIndexOf('\n', at); if (nl >= a) a = nl + 1; else if (a > 0) { const sp = d.text.indexOf(' ', a); if (sp >= 0 && sp < at) a = sp + 1; }
		const pre = d.text.slice(a, at).replace(/\s+/g, ' ').trimStart(), post = d.text.slice(at + term.length, b).replace(/\s+/g, ' ');
		// cutA / cutB: the window starts or ends inside a word (the Quick thought search drops that half-word: a key cut in half no longer
		// looks like a key to the secret scanner, lib/find.mjs cleanSnip)
		const cutA = a > 0 && pre.length > 0 && !/\s/.test(d.text[a - 1]), cutB = b < d.text.length && !/\s/.test(d.text[b]);
		return { text: pre + d.text.slice(at, at + term.length) + post, at: pre.length, len: term.length, ...(cutA ? { cutA } : {}), ...(cutB ? { cutB } : {}) };
	}
}

/* ----- the server's side: one worker, asked by message ----- */
export class Search {
	constructor(dir) { this.dir = dir; this.n = 0; this.waiting = new Map(); this.worker = null; }
	start() {
		if (this.worker) return this.worker;
		const w = new Worker(new URL('./search-worker.mjs', import.meta.url), { workerData: { dir: this.dir } });
		w.unref();
		w.on('message', (m) => { const f = this.waiting.get(m.n); if (f) { this.waiting.delete(m.n); f(m); } });
		const gone = () => { if (this.worker === w) this.worker = null; for (const f of this.waiting.values()) f({ error: 'search stopped' }); this.waiting.clear(); };
		w.on('error', (e) => { console.error('[search]', e?.message || e); gone(); }); w.on('exit', gone);
		return (this.worker = w);
	}
	ask(msg, ms = 8000) {
		const w = this.start(), n = ++this.n;
		return new Promise((res) => {
			const t = setTimeout(() => { this.waiting.delete(n); res({ error: 'search timed out' }); }, ms);
			this.waiting.set(n, (m) => { clearTimeout(t); res(m); });
			w.postMessage({ ...msg, n });
		});
	}
	// rows as Index.search takes them
	query(rows, q, limit, opts) { return this.ask({ t: 'query', rows, q, limit, ...(opts ? { opts: { most: Boolean(opts.most), norm: Boolean(opts.norm) } } : {}) }); }
	files(rows, q, limit) { return this.ask({ t: 'files', rows, q, limit }); }
	refs(rows, q, limit) { return this.ask({ t: 'refs', rows, q, limit }); }
	warm(rows) { this.start().postMessage({ t: 'sync', rows }); }
}
