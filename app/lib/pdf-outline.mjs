/* The outline of a PDF for the file viewer's Outline panel (Ben, 2026-12-04: "add an outline panel … for PDF previews and for Word
   documents … For PDFs use the document's bookmarks or outline if it has one, otherwise detect headings or fall back to a page list
   with thumbnails. For Word use the heading styles from the file"). Word and PowerPoint reach here as the PDF lib/office.mjs made:
   LibreOffice writes a document's heading styles (its outline levels) into that PDF as bookmarks, so "the heading styles from the
   file" are the PDF's bookmarks, already on the right pages.
   One poppler run (`pdftohtml -xml`, argv only, no shell, a timeout, a capped output) gives both the bookmarks (<outline>) and every
   line of text with its font size and place; parsePdfXml() turns that into
   { source: 'styles' | 'bookmarks' | 'headings' | 'pages', items: [{ t, lv, p, y }], titles: [string per page], pages, more }
   - styles: a .docx's own heading styles (lib/docx-headings.mjs), placed on the converted PDF's pages (placeStyles).
   - bookmarks: the PDF's own outline, nested (lv = depth). y (0..1 down the page) is where the bookmark's text sits on its page
     when it can be found there, else 0 (the page's top). Bookmarks that only say "Slide 1", "Slide 2" (Impress) count as none.
   - headings: no outline, so lines set larger than the body text (or a whole line of bold at body size) are taken as headings,
     levels by size; text repeated on many pages (running heads and feet) and bare numbers are left out.
   - pages: neither: the panel lists the pages with thumbnails; titles[i] is page i+1's most prominent line (a slide's title).
   createPdfOutline() runs it once per file version (path + size + mtime) into DATA/cache/pdfoutline/<key>.json. */
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const VERSION = 3; // bump to rebuild every cached outline (a change to the answer's shape or the heuristics)
const MAX_ITEMS = 3000; // a huge outline (a schematic's 15,000 component bookmarks) keeps its shallow levels whole
const MAX_PAGES = 200; // the viewer draws at most 200 pages (PDF_MAX in js/viewer.js)
const OUT_MAX = 48 * 1024 * 1024; // pdftohtml's XML for those pages
const KEEP = 500; // cached outlines kept

// a character reference out of Unicode's range (&#x110000;) stays as written instead of throwing
const cp = (n, m) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unxml = (s) => s.replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? cp(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)), m) : ENT[e.toLowerCase()] ?? m));
const clean = (s) => s.replace(/\s+/g, ' ').trim();
const norm = (s) => clean(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1] : null; };

// pages: [{ n, h, w, lines: [{ top, h, text, size, bold, left, runs }] }]. One pass of one regex over the XML (pdftohtml writes its
// attributes in a fixed order): a 2.6 MB schematic's XML parses in well under 100 ms
const TOKENS = /<page number="(\d+)"[^>]*?height="([\d.]+)" width="([\d.]+)"[^>]*>|<fontspec id="(\d+)" size="(-?[\d.]+)"[^>]*\/>|<text top="(-?[\d.]+)" left="(-?[\d.]+)" width="-?[\d.]+" height="(-?[\d.]+)" font="(\d+)"[^>]*>([\s\S]*?)<\/text>/g;
function readPages(xml) {
	const fonts = new Map(), pages = [];
	let page = null;
	TOKENS.lastIndex = 0;
	for (let m; (m = TOKENS.exec(xml));) {
		if (m[1]) { page = { n: Number(m[1]), h: Number(m[2]) || 1, w: Number(m[3]) || 1, runs: [] }; pages.push(page); continue; }
		if (m[4]) { fonts.set(m[4], Number(m[5]) || 0); continue; }
		if (!page) continue;
		const inner = m[10], text = inner.includes('<') || inner.includes('&') ? unxml(inner) : inner;
		if (!text.trim()) continue;
		const bold = inner.includes('<b>') && /^<b>[\s\S]*<\/b>$/.test(inner.replace(/<\/?(i|a)\b[^>]*>/g, '').trim());
		page.runs.push({ top: Number(m[6]), left: Number(m[7]), h: Number(m[8]), size: fonts.get(m[9]) || 0, bold, text });
	}
	for (const p of pages) { // runs on (nearly) the same baseline make a line, read left to right
		p.runs.sort((a, b) => a.top - b.top || a.left - b.left);
		p.lines = [];
		for (const r of p.runs) {
			const l = p.lines.at(-1);
			if (l && Math.abs(r.top - l.top) <= 3) { l.parts.push(r); continue; }
			p.lines.push({ top: r.top, parts: [r] });
		}
		for (const l of p.lines) {
			l.parts.sort((a, b) => a.left - b.left);
			l.text = clean(l.parts.map((r) => r.text).join(' '));
			const chars = new Map(); for (const r of l.parts) chars.set(r.size, (chars.get(r.size) || 0) + r.text.trim().length);
			l.size = [...chars].sort((a, b) => b[1] - a[1])[0][0];
			l.h = l.parts.reduce((a, r) => Math.max(a, r.h), 0); // not Math.max(...): a line of 100k runs would overflow the stack
			l.bold = l.parts.every((r) => r.bold);
			l.left = l.parts[0].left; l.runs = l.parts.length;
		}
		delete p.runs;
	}
	return pages;
}

// <outline><item page="N">title</item><outline>children of that item</outline>…</outline> -> [{ t, lv, p }] in reading order
function readOutline(xml) {
	const at = xml.indexOf('<outline>'); if (at < 0) return [];
	const items = []; let depth = 0;
	const re = /<outline>|<\/outline>|<item\b([^>]*)>([\s\S]*?)<\/item>/g; re.lastIndex = at;
	for (let m; (m = re.exec(xml));) {
		if (m[0] === '<outline>') depth++;
		else if (m[0] === '</outline>') { if (--depth <= 0) break; }
		else { const t = clean(unxml(m[2])); const p = Number(attr(m[0], 'page')) || 0; if (t) items.push({ t, lv: depth - 1, p }); }
	}
	return items;
}

// keep whole levels while they fit (a deep tree's top levels are what a reader steers by); { items, more }
function capLevels(items, max = MAX_ITEMS) {
	if (items.length <= max) return { items, more: 0 };
	const per = []; for (const it of items) per[it.lv] = (per[it.lv] || 0) + 1;
	let keep = -1, sum = 0;
	for (let d = 0; d < per.length; d++) { if (sum + (per[d] || 0) > max) break; sum += per[d] || 0; keep = d; }
	const kept = keep < 0 ? items.filter((it) => it.lv === 0).slice(0, max) : items.filter((it) => it.lv <= keep);
	return { items: kept, more: items.length - kept.length };
}

const REPEAT_MIN_PAGES = 3;
// text that recurs on many pages: running heads and feet. The same words on many pages anywhere; or, in the top or bottom tenth of the
// page and no larger than the body text (small: below `small`), the same once digits are folded ("Page 3 of 10"). Folding everywhere
// would drop "Chapter 1", "Chapter 2" or "Slide 1", "Slide 2". exact: true compares only the exact words (page titles).
function repeated(pages, exact = false, small = Infinity) {
	const seen = new Map(), folded = new Map();
	for (const p of pages) {
		for (const l of p.lines) { l.k = norm(l.text); l.f = l.k.replace(/\d+/g, '#'); l.edge = l.top / p.h < 0.1 || (l.top + l.h) / p.h > 0.9; }
		for (const k of new Set(p.lines.map((l) => l.k))) seen.set(k, (seen.get(k) || 0) + 1);
		for (const k of new Set(p.lines.filter((l) => l.edge).map((l) => l.f))) folded.set(k, (folded.get(k) || 0) + 1);
	}
	const min = Math.max(REPEAT_MIN_PAGES, Math.ceil(pages.length * 0.3));
	return (l) => pages.length >= REPEAT_MIN_PAGES && ((seen.get(l.k) || 0) >= min || (!exact && l.edge && l.size < small && (folded.get(l.f) || 0) >= min));
}
const wordy = (t) => /\p{L}/u.test(t) && t.length >= 2;

// the body text's size: the size most characters are set in
function bodySize(pages) {
	const chars = new Map();
	for (const p of pages) for (const l of p.lines) chars.set(l.size, (chars.get(l.size) || 0) + l.text.length);
	return [...chars].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
}

function detectHeadings(pages) {
	const body = bodySize(pages); if (!body) return [];
	const rep = repeated(pages, false, body * 1.12 + 0.5), found = [];
	for (const p of pages) {
		let prev = null;
		for (const l of p.lines) {
			const big = l.size >= body * 1.12 + 0.5, boldLine = l.bold && l.size >= body - 0.5 && l.runs === 1 && l.text.length <= 90 && !/[.:,;]$/.test(l.text) && /^[\p{Lu}\p{N}]/u.test(l.text); // a heading starts like one: not "disconnect)" from a bold table cell
			if ((!big && !boldLine) || !wordy(l.text) || l.text.length > 160 || rep(l)) { prev = null; continue; }
			const cls = `${l.size}|${l.bold ? 1 : 0}`;
			// a heading set over two lines: the same style, right below
			if (prev && prev.cls === cls && prev.p === p.n && l.top - prev.bottom < l.h * 0.8) { prev.t = clean(prev.t + ' ' + l.text); prev.bottom = l.top + l.h; continue; }
			prev = { t: l.text, p: p.n, y: l.top / p.h, cls, size: l.size, bold: l.bold, bottom: l.top + l.h };
			found.push(prev);
		}
	}
	// a cover page's own styles (a subtitle, "Prepared for …", the revision) would sit between the title and the real headings: in a
	// document of more than two pages, a style found only on page 1 is dropped, but for the largest one (the title, the root of the rest)
	if (pages.length > 2) {
		const on = new Map(); for (const f of found) { if (!on.has(f.cls)) on.set(f.cls, new Set()); on.get(f.cls).add(f.p); }
		const top = [...on.keys()].sort((a, b) => Number(b.split('|')[0]) - Number(a.split('|')[0]))[0];
		for (let i = found.length - 1; i >= 0; i--) { const ps = on.get(found[i].cls); if (found[i].cls !== top && ps.size === 1 && ps.has(1)) found.splice(i, 1); }
	}
	// levels by size, larger first, bold before regular at one size; the top four styles only
	const styles = [...new Set(found.map((f) => f.cls))].sort((a, b) => { const [sa, ba] = a.split('|').map(Number), [sb, bb] = b.split('|').map(Number); return sb - sa || bb - ba; }).slice(0, 4);
	const lvOf = new Map(styles.map((s, i) => [s, i]));
	// a bold line at body size that runs on over several lines is a bold paragraph (a form's question), not a heading
	const kept = found.filter((f) => lvOf.has(f.cls) && (f.size >= body * 1.12 + 0.5 || f.t.length <= 90));
	const out = kept.map((f) => ({ t: f.t.slice(0, 200), lv: lvOf.get(f.cls), p: f.p, y: round(f.y) }));
	// a style that holds most of the "headings" on a dense document is body text in a larger face, not headings
	if (out.length < 2 || out.length > pages.length * 25) return [];
	// levels in use, closed up (0, 2 -> 0, 1)
	const used = [...new Set(out.map((o) => o.lv))].sort((a, b) => a - b);
	return out.map((o) => ({ ...o, lv: used.indexOf(o.lv) }));
}
const round = (y) => Math.max(0, Math.min(1, Math.round(y * 1000) / 1000));

// where a bookmark's text is on its page (0..1 down), so a jump lands on the heading rather than the top of its page
function placeBookmarks(items, pages) {
	const byNum = new Map(pages.map((p) => [p.n, p])), used = new Set();
	// each page's lines by their first word, normalised once (a schematic page has thousands of lines and as many bookmarks)
	const index = (pg) => { if (pg.idx) return pg.idx; pg.idx = new Map(); for (const [i, l] of pg.lines.entries()) { l.n = norm(l.text); const w = l.n.split(' ')[0]; if (w) { if (!pg.idx.has(w)) pg.idx.set(w, []); pg.idx.get(w).push(i); } } return pg.idx; };
	for (const it of items) {
		it.y = 0;
		const pg = byNum.get(it.p); if (!pg) continue;
		const want = norm(it.t); if (!want) continue;
		const head = want.slice(0, 40);
		for (const i of index(pg).get(want.split(' ')[0]) || []) {
			const key = `${pg.n}:${i}`, l = pg.lines[i], got = l.n; if (used.has(key)) continue;
			if (got.startsWith(head) || (got.length >= 4 && want.startsWith(got))) { it.y = round(Math.max(0, l.top - 2) / pg.h); used.add(key); break; }
		}
	}
	return items;
}

/* a Word file's heading-style paragraphs (lib/docx-headings.mjs) on the converted PDF's pages: each is looked for after the last one
   found, so a heading that also appears earlier (in a table of contents, a running head) is not taken from there; a contents line
   ("Overview ....... 3") never equals a heading once its page number is left on. The label is the line as printed when it only adds
   numbering ("4.1 " from Word's list numbering). A heading not found keeps the place of the one before it. */
const NUMBERING = /^(?:\p{N}+\s+)+/u; // on normalised text (punctuation already gone): "4 1 " of "4.1 "; no roman numerals, which would eat "civil"
const LOOK = 4000; // lines searched ahead for a heading that is not found exactly (a miss never costs the whole document)
function placeStyles(heads, pages) {
	const lines = [], exact = new Map(); // normalised text (and with its numbering left off) -> line indexes, in order
	for (const p of pages) for (const l of p.lines) { const n = norm(l.text), bare = n.replace(NUMBERING, ''); lines.push({ p: p.n, y: Math.max(0, l.top - 2) / p.h, n, bare, text: l.text }); for (const k of new Set([n, bare])) { if (!exact.has(k)) exact.set(k, []); exact.get(k).push(lines.length - 1); } }
	let at = 0, last = { p: 1, y: 0 };
	const firstFrom = (list, from) => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < from) lo = m + 1; else hi = m; } return list[lo]; };
	return heads.map((hd) => {
		const want = norm(hd.t);
		const ex = want && exact.has(want) ? firstFrom(exact.get(want), at) : undefined;
		// a looser match (a wrapped heading's first line) before the exact one wins; either way at most LOOK lines are walked
		const end = Math.min(lines.length, at + LOOK, ex !== undefined ? ex + 1 : Infinity);
		const look = []; for (let i = at; want && i < end; i++) look.push(i);
		if (ex !== undefined && ex >= end) look.push(ex); // the exact one, further than LOOK
		for (const i of look) {
			const l = lines[i], bare = l.bare;
			const hit = l.n === want || bare === want || (want.length > 40 && (l.n.startsWith(want.slice(0, 40)) || bare.startsWith(want.slice(0, 40)))) || (bare.length >= 12 && want.startsWith(bare));
			if (!hit) continue;
			at = i + 1; last = { p: l.p, y: round(l.y) };
			const shown = bare === want && l.n !== want && clean(l.text).length < hd.t.length + 12 ? clean(l.text) : hd.t;
			return { t: shown, lv: hd.lv, p: l.p, y: last.y };
		}
		return { t: hd.t, lv: hd.lv, p: last.p, y: last.y };
	});
}

// page n's most prominent line: the largest text that is not a running head or a bare number (a slide's title)
function pageTitles(pages, count) {
	const rep = repeated(pages, true), titles = Array.from({ length: count }, () => '');
	for (const p of pages) {
		let best = null;
		for (const l of p.lines) if (wordy(l.text) && l.text.length <= 120 && !rep(l) && (!best || l.size > best.size)) best = l;
		if (best && p.n >= 1 && p.n <= count) titles[p.n - 1] = best.text.slice(0, 120);
	}
	return titles;
}

export function parsePdfXml(xml, { pages: count, styles } = {}) {
	const pages = readPages(xml);
	const n = count || pages.length;
	if (styles?.length) { const { items, more } = capLevels(placeStyles(styles, pages)); return { source: 'styles', items, more, pages: n }; } // a .docx's own heading styles
	let marks = readOutline(xml);
	if (marks.length && marks.every((m) => m.lv === 0 && /^(slide|page)\s*\d+$/i.test(m.t))) marks = []; // Impress's "Slide 1", "Slide 2": no real outline
	if (marks.length) { const { items, more } = capLevels(marks); return { source: 'bookmarks', items: placeBookmarks(items, pages), more, pages: n }; }
	const heads = detectHeadings(pages);
	if (heads.length) { const { items, more } = capLevels(heads); return { source: 'headings', items, more, pages: n }; }
	return { source: 'pages', items: [], titles: pageTitles(pages, Math.min(n, MAX_PAGES)), pages: n };
}

/* outline(real, st, pages) -> the answer above, cached per file version; null when poppler cannot read the PDF (the panel then lists
   pages). slot: the caller's queue for poppler runs (routes/files.mjs runs two at a time). */
/* parsePdfXml (and the docx's headings) off the event loop: up to 48 MB of XML takes a second or two to read, so it runs in a worker
   thread of its own, one per outline built (each file version is built once, then cached). null when it fails or takes over 20 s. */
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
	const { parsePdfXml } = await import(workerData.lib);
	const { readDocxHeadings } = await import(workerData.docxLib);
	const styles = workerData.docx ? await readDocxHeadings(workerData.docx) : null;
	parentPort.postMessage(parsePdfXml(workerData.xml, { pages: workerData.pages, styles }));
})().catch((e) => parentPort.postMessage({ error: String(e && e.message || e) }));
`;
function parseOff(xml, pages, docx) {
	return new Promise((resolve) => {
		let w, done = false;
		const end = (v) => { if (done) return; done = true; clearTimeout(t); w?.terminate().catch(() => {}); resolve(v && !v.error ? v : null); };
		const t = setTimeout(() => end(null), 20_000);
		try { w = new Worker(WORKER, { eval: true, workerData: { xml, pages, docx, lib: import.meta.url, docxLib: new URL('./docx-headings.mjs', import.meta.url).href }, resourceLimits: { maxOldGenerationSizeMb: 1024 } }); } catch { return end(null); }
		w.once('message', end); w.once('error', () => end(null)); w.once('exit', () => end(null));
	});
}

export function createPdfOutline({ dataDir, slot = (fn) => fn(), timeoutMs = 30_000 }) {
	const dir = path.join(dataDir, 'cache', 'pdfoutline');
	const inflight = new Map(), failed = new Map();
	const keyOf = (real, st, src) => createHash('sha1').update(`${VERSION}\0${real}\0${st.size}\0${Math.floor(st.mtimeMs)}\0${src ? `${src.path}\0${src.st.size}\0${Math.floor(src.st.mtimeMs)}` : ''}`).digest('hex').slice(0, 24);
	const run = (real) => new Promise((resolve) => execFile('pdftohtml', ['-xml', '-i', '-stdout', '-q', '-nodrm', '-f', '1', '-l', String(MAX_PAGES), real], { cwd: dir, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: OUT_MAX, encoding: 'utf8' }, (err, stdout) => resolve(err ? null : stdout)));
	let writes = 0;
	async function prune() {
		const names = (await fs.readdir(dir).catch(() => [])).filter((n) => /^[0-9a-f]{24}\.json$/.test(n));
		if (names.length <= KEEP) return;
		const st = await Promise.all(names.map(async (n) => [n, (await fs.stat(path.join(dir, n)).catch(() => null))?.mtimeMs || 0]));
		st.sort((a, b) => b[1] - a[1]);
		for (const [n] of st.slice(KEEP)) await fs.rm(path.join(dir, n), { force: true });
	}
	async function build(real, st, pages, file, src) {
		await fs.mkdir(dir, { recursive: true });
		const xml = await slot(() => run(real));
		if (xml == null) return null;
		const out = await parseOff(xml, pages, src && /\.docx$/i.test(src.path) ? src.path : null);
		if (!out) return null;
		const part = `${file}.${process.pid}.${Date.now()}.part`;
		await fs.writeFile(part, JSON.stringify(out)); await fs.rename(part, file);
		if (++writes % 20 === 1) prune().catch(() => {});
		return out;
	}
	// src: the Word file a converted PDF came from ({ path, st }), whose heading styles then make the outline
	async function outline(real, st, pages, src) {
		const k = keyOf(real, st, src), file = path.join(dir, `${k}.json`);
		try { const out = JSON.parse(await fs.readFile(file, 'utf8')); const now = new Date(); fs.utimes(file, now, now).catch(() => {}); return out; } catch {} // state-ok: a cache
		if ((failed.get(k) || 0) > Date.now()) return null;
		if (!inflight.has(k)) inflight.set(k, build(real, st, pages, file, src).catch(() => null).then((out) => { if (!out) { if (failed.size > 500) failed.clear(); failed.set(k, Date.now() + 10 * 60_000); } return out; }).finally(() => inflight.delete(k)));
		return inflight.get(k);
	}
	return { outline, dir };
}
