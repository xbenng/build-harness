/* The words of one PDF page with their places, for the file viewer's text layer (js/zoom-doc.js). Ben, 2026-12-07: "why is docx
   viewer highlighting all offset?": the viewer shows a page as a picture (pdftoppm), so a double-click or a drag could only select
   the whole picture (the page went blue) and the browser's Find saw nothing. The page now carries see-through words laid exactly
   over the picture's, so selection, copy and Find highlights sit on the words at every zoom.
   One poppler run per page (`pdftotext -bbox-layout`, argv only, no shell, a timeout, a capped output) gives each word's box in PDF
   points; parseBboxLayout() turns that into { v, ar, lines: [[[x0, y0, x1, y1, text], ...], ...] } with x as a fraction of the
   page's width and y of its height (so the layer scales with the picture), ar = height / width, lines in reading order.
   Both pdftotext and pdftoppm use the media box by default, so the boxes and the picture agree. Cached once per file version and
   page in DATA/cache/pdftext/<key>-<page>.json (the same key as the page pictures). */
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';

const VERSION = 1; // bump to rebuild every cached page (a change to the answer's shape)
const OUT_MAX = 16 * 1024 * 1024; // pdftotext's XHTML for one page (a dense schematic page is a few MB)
const MAX_WORDS = 20000; // a page of more words than that (a scanned page's OCR noise, a drawing's labels) keeps the first ones

const cp = (n, m) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? cp(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)), m) : ENT[e.toLowerCase()] ?? m));
const r5 = (x) => Math.round(x * 1e5) / 1e5;

// pdftotext writes its attributes in a fixed order; one regex pass over the page's XHTML
const TOKENS = /<page width="([\d.]+)" height="([\d.]+)">|<line\b[^>]*>|<word xMin="(-?[\d.]+)" yMin="(-?[\d.]+)" xMax="(-?[\d.]+)" yMax="(-?[\d.]+)">([\s\S]*?)<\/word>/g;
export function parseBboxLayout(xhtml) {
	let W = 0, H = 0, line = null, n = 0;
	const lines = [];
	TOKENS.lastIndex = 0;
	for (let m; (m = TOKENS.exec(xhtml));) {
		if (m[1]) { if (W) break; W = Number(m[1]) || 0; H = Number(m[2]) || 0; continue; } // one page asked for: a second one is not ours
		if (!W || !H) continue;
		if (!m[3]) { line = []; lines.push(line); continue; }
		const text = unxml(m[7]); if (!text.trim() || n >= MAX_WORDS) continue;
		if (!line) { line = []; lines.push(line); }
		const x0 = Math.max(0, Number(m[3]) / W), y0 = Math.max(0, Number(m[4]) / H), x1 = Math.min(1, Number(m[5]) / W), y1 = Math.min(1, Number(m[6]) / H);
		if (!(x1 > x0) || !(y1 > y0)) continue;
		line.push([r5(x0), r5(y0), r5(x1), r5(y1), text]); n++;
	}
	return { v: VERSION, ar: W && H ? r5(H / W) : 1.2941, lines: lines.filter((l) => l.length) };
}

/* createPdfText({ dataDir, slot }): text(real, page, key) = the page's words (parseBboxLayout's answer), or null when poppler
   could not read it. key: the file version's cache key (routes/files.mjs pdfKey); slot(fn): the poppler queue to run in. */
export function createPdfText({ dataDir, slot = (fn) => fn(), bin = 'pdftotext', timeout = 20_000 }) {
	const dir = path.join(dataDir, 'cache', 'pdftext');
	const run = (args) => new Promise((resolve) => execFile(bin, args, { timeout, killSignal: 'SIGKILL', maxBuffer: OUT_MAX }, (err, stdout) => resolve(err ? null : String(stdout))));
	async function text(real, page, key) {
		const file = path.join(dir, `${key}-${page}.json`);
		try { const got = JSON.parse(await fs.readFile(file, 'utf8')); if (got?.v === VERSION) return got; } catch {} // state-ok: a cache
		const out = await slot(() => run(['-bbox-layout', '-enc', 'UTF-8', '-f', String(page), '-l', String(page), real, '-']));
		if (out == null) return null;
		const ans = parseBboxLayout(out);
		await fs.mkdir(dir, { recursive: true });
		const part = `${file}.part-${process.pid}-${Math.random().toString(36).slice(2)}`;
		await fs.writeFile(part, JSON.stringify(ans)); await fs.rename(part, file);
		return ans;
	}
	return { text };
}
