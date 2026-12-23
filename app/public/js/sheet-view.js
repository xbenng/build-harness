// A spreadsheet in the file viewer (Ben, 2026-12-23, task board: "Excel file view should allow all sheets to be selectable, and also
// allow zooming"): every sheet behind a tab strip, the grid zoomed like the viewer's other previews, column letters and row
// numbers that stay in view. js/office-view.js makes the box (`.sheetwrap` inside the viewer's zoom box `.vsheetz`) and loads this
// module when a spreadsheet opens; nothing runs at load.
// - The cells come from LibreOffice's flat XML (`/api/file?render=1&grid=1`, lib/office.mjs gridXml), parsed here with DOMParser
//   (inert: nothing in it runs or loads). Only text (textContent) and checked values (#rrggbb colours, numbers, a few keywords) reach
//   the page: cell looks become classes in one generated <style>, never markup from the file.
// - Hidden sheets are left out of the strip; a "N hidden" chip at its end shows them, marked. Hidden rows and columns are left out,
//   and the labels keep their real letters and numbers (a gap mark where some are missing).
// - Zoom: js/md-zoom.js owns pinch, Safari's gesture, ⌃+wheel, ⌘/⌃ + − 0 and the size kept per file (`sheet:` + path); the toolbar's
//   − % + buttons step it. While the size moves the grid is only scaled (a transform); it is laid out once 140 ms after the last change.
// - Charts: the flat XML's are metafiles no browser draws, so a sheet with one takes its pictures from LibreOffice's HTML (`render=1`).
// - The sheet shown is kept per file (localStorage `sheet-tab`); the viewer's place (a pop-out, a live redraw) carries sheet and scroll.
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';

const NS = {
	office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0', table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
	sty: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0', fo: 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0',
	text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0', draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
};
const MAX_COLS = 702, MERGE_REACH = 64, FIRST_CELLS = 3000, CHUNK_CELLS = 3000, STYLED_RUN = 64, SETTLE_MS = 140, TAB_KEY = 'sheet-tab', TAB_CAP = 200;
const SHEET_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';
const BASE_PX = 13, BASE_PT = 10; // the grid's text at 100%, and the point size that is 100% (LibreOffice's default)

const att = (el, ns, n) => el.getAttributeNS(NS[ns], n);
const kids = function* (el) { for (let c = el.firstElementChild; c; c = c.nextElementSibling) yield c; };
const isEl = (c, ns, n) => c.localName === n && c.namespaceURI === NS[ns];
export const colName = (i) => { let s = ''; for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const HEX = /^#[0-9a-f]{6}$/i;
// "0.889in", "2.258cm", "64pt" -> CSS px; null when it is not a length
export function lengthPx(v) {
	const m = /^(-?[\d.]+)(in|cm|mm|pt|pc|px)$/.exec(String(v || '').trim()); if (!m) return null;
	const n = Number(m[1]) * { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 4 / 3, pc: 16, px: 1 }[m[2]];
	return Number.isFinite(n) ? n : null;
}
// "0.74pt solid #000000" -> CSS border, or '' (none, or something not understood)
function border(v) {
	const m = /^([\d.]+)(pt|in|cm|mm|px)\s+(solid|dashed|dotted|double|hidden|none)(?:\s+(#[0-9a-f]{6}))?/i.exec(String(v || '').trim());
	if (!m || /none|hidden/i.test(m[3])) return '';
	const pt = (lengthPx(m[1] + m[2]) || 1) * 0.75, st = m[3].toLowerCase();
	const w = st === 'double' ? 3 : pt <= 1.2 ? 1 : pt <= 2.6 ? 2 : 3;
	return `${w}px ${st} ${m[4] && HEX.test(m[4]) ? m[4] : '#000000'}`;
}

/* The styles a cell, column, row or sheet can name: office:styles (named, with parents), office:automatic-styles, and the
   default cell style. resolve(name) -> merged properties, each value checked. */
function readStyles(doc) {
	const raw = new Map(); let def = null;
	const props = (s) => {
		const p = {};
		for (const c of kids(s)) {
			if (c.namespaceURI !== NS.sty) continue;
			for (const a of c.attributes) p[a.localName + (a.namespaceURI === NS.fo ? '' : '@' + a.prefix)] = a.value;
		}
		return p;
	};
	for (const s of doc.getElementsByTagNameNS(NS.sty, 'style')) raw.set(att(s, 'sty', 'family') + ':' + att(s, 'sty', 'name'), { parent: att(s, 'sty', 'parent-style-name'), p: props(s) });
	for (const s of doc.getElementsByTagNameNS(NS.sty, 'default-style')) if (att(s, 'sty', 'family') === 'table-cell') def = props(s);
	const done = new Map();
	const resolve = (family, name, depth = 0) => {
		const k = family + ':' + name; if (done.has(k)) return done.get(k);
		const r = raw.get(k); if (!r || depth > 20) return family === 'table-cell' ? def || {} : {};
		const out = { ...(r.parent ? resolve(family, r.parent, depth + 1) : family === 'table-cell' ? def || {} : {}), ...r.p };
		done.set(k, out); return out;
	};
	return resolve;
}
// cell properties -> CSS (checked values only) plus what layout needs: { css, al, wrap, bg }
function cellLook(p) {
	const css = [];
	const bg = p['background-color']; if (HEX.test(bg || '')) css.push(`background-color:${bg}`);
	const fg = p.color; if (HEX.test(fg || '')) css.push(`color:${fg}`);
	const fw = p['font-weight']; if (fw === 'bold' || Number(fw) >= 600) css.push('font-weight:700');
	if (/^(italic|oblique)$/.test(p['font-style'] || '')) css.push('font-style:italic');
	const deco = [];
	if (p['text-underline-style@style'] && p['text-underline-style@style'] !== 'none') deco.push('underline');
	if (p['text-line-through-style@style'] && p['text-line-through-style@style'] !== 'none') deco.push('line-through');
	if (deco.length) css.push(`text-decoration:${deco.join(' ')}`);
	const fs = /^([\d.]+)pt$/.exec(p['font-size'] || ''); if (fs) { const pt = Math.min(72, Math.max(4, Number(fs[1]))); if (Math.abs(pt - BASE_PT) > 0.01) css.push(`font-size:${Math.round((pt / BASE_PT) * 1000) / 1000}em`); }
	const auto = p['text-align-source@style'] === 'value-type';
	const ta = auto ? '' : ({ start: 'left', left: 'left', end: 'right', right: 'right', center: 'center', justify: 'left' })[p['text-align'] || ''] || '';
	if (ta) css.push(`text-align:${ta}`);
	const va = ({ top: 'top', middle: 'middle', bottom: 'bottom' })[p['vertical-align@style'] || '']; if (va && va !== 'bottom') css.push(`vertical-align:${va}`);
	const wrap = p['wrap-option'] === 'wrap'; if (wrap) css.push('white-space:pre-wrap');
	const all = border(p.border);
	for (const side of ['top', 'right', 'bottom', 'left']) { const b = border(p['border-' + side]) || all; if (b) css.push(`border-${side}:${b}`); }
	return { css: css.join(';'), al: ta, wrap, bg: css.some((c) => c.startsWith('background') || c.startsWith('border')) };
}
// a cell's shown text: its paragraphs, line by line; <text:s c="3"/> are spaces, tabs and line breaks kept
function cellText(cell) {
	const lines = [];
	const walk = (el, out) => {
		for (let n = el.firstChild; n; n = n.nextSibling) {
			if (n.nodeType === 3) out.push(n.nodeValue);
			else if (n.nodeType === 1 && n.namespaceURI === NS.text) {
				if (n.localName === 's') out.push(' '.repeat(Math.min(1000, Number(att(n, 'text', 'c')) || 1)));
				else if (n.localName === 'tab') out.push('\t');
				else if (n.localName === 'line-break') out.push('\n');
				else if (n.localName !== 'note') walk(n, out);
			}
		}
	};
	for (const c of kids(cell)) if (isEl(c, 'text', 'p')) { const out = []; walk(c, out); lines.push(out.join('')); }
	return lines.join('\n');
}

/* The workbook: [{ name, hidden, cols: runs, rows: runs, maxR, maxC, shapes, idx }] plus the CSS of the looks its cells use.
   Rows and columns repeated to the sheet's end (LibreOffice writes "1,048,576 more empty rows" as one) are runs, never expanded;
   a sheet ends at its last cell with text or a merge (a styled cell counts only when it is not one of those runs). */
export function parseWorkbook(xml) {
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	if (doc.getElementsByTagName('parsererror').length) throw new Error('the spreadsheet data could not be read');
	const resolve = readStyles(doc), looks = new Map(), css = [];
	const lookOf = (name) => {
		const key = name || '';
		if (looks.has(key)) return looks.get(key);
		const l = cellLook(resolve('table-cell', name || 'Default'));
		let cls = ''; if (l.css) { const i = css.findIndex((c) => c === l.css); cls = 'k' + (i < 0 ? css.push(l.css) - 1 : i); }
		const v = { cls, al: l.al, wrap: l.wrap, bg: l.bg }; looks.set(key, v); return v;
	};
	const body = doc.getElementsByTagNameNS(NS.office, 'spreadsheet')[0];
	const sheets = [];
	if (!body) return { sheets, css };
	let idx = 0;
	for (const t of kids(body)) {
		if (!isEl(t, 'table', 'table')) continue;
		const ts = resolve('table', att(t, 'table', 'style-name'));
		const sh = { name: att(t, 'table', 'name') || `Sheet ${idx + 1}`, hidden: ts['display@table'] === 'false', idx: idx++, cols: [], rows: [], maxR: 0, maxC: 0, shapes: 0 };
		let c0 = 0, r0 = 0;
		const colRun = (el) => {
			const n = Math.max(1, Math.min(1 << 14, Number(att(el, 'table', 'number-columns-repeated')) || 1));
			const w = lengthPx(resolve('table-column', att(el, 'table', 'style-name'))['column-width@style']);
			sh.cols.push({ c: c0, n, w: w ? Math.min(2000, Math.max(2, w)) : 64, hidden: /collapse|filter/.test(att(el, 'table', 'visibility') || ''), def: att(el, 'table', 'default-cell-style-name') });
			c0 += n;
		};
		const rowRun = (el) => {
			const n = Math.max(1, Math.min(1 << 20, Number(att(el, 'table', 'number-rows-repeated')) || 1));
			const rp = resolve('table-row', att(el, 'table', 'style-name')), hgt = lengthPx(rp['row-height@style']);
			const row = { r: r0, n, h: hgt ? Math.min(1000, Math.max(4, hgt)) : 17, hidden: /collapse|filter/.test(att(el, 'table', 'visibility') || ''), cells: [] };
			const rowDef = att(el, 'table', 'default-cell-style-name');
			let c = 0, last = -1;
			for (const ce of kids(el)) {
				const cover = isEl(ce, 'table', 'covered-table-cell');
				if (!cover && !isEl(ce, 'table', 'table-cell')) continue;
				const k = Math.max(1, Math.min(1 << 14, Number(att(ce, 'table', 'number-columns-repeated')) || 1));
				if (!cover && c < MAX_COLS) {
					const t = cellText(ce), cs = Number(att(ce, 'table', 'number-columns-spanned')) || 1, rs = Number(att(ce, 'table', 'number-rows-spanned')) || 1;
					const sn = att(ce, 'table', 'style-name') || rowDef || colDef(c);
					const look = lookOf(sn), vt = att(ce, 'office', 'value-type') || '';
					if (t || cs > 1 || rs > 1 || look.cls) {
						row.cells.push({ c, n: Math.min(k, MAX_COLS - c), t, cs: Math.min(cs, MAX_COLS), rs: Math.min(rs, 1 << 20), look, num: /^(float|percentage|currency|date|time)$/.test(vt), bool: vt === 'boolean' });
						if (t || cs > 1 || rs > 1) { last = Math.max(last, c + (t ? k : 1) + Math.min(cs, MERGE_REACH) - 2); if (rs > 1) sh.maxR = Math.max(sh.maxR, r0 + Math.min(rs, MERGE_REACH)); } // a merge down to row 1,048,576 does not make the sheet that long
						else if (look.bg && k <= STYLED_RUN) last = Math.max(last, c + k - 1);
					}
				}
				if (ce.firstElementChild) for (const s of kids(ce)) if (isEl(s, 'draw', 'frame')) sh.shapes++; // a picture or chart anchored to this cell
				c += k;
			}
			if (last >= 0 || (row.cells.length && n <= STYLED_RUN)) { sh.maxC = Math.max(sh.maxC, last + 1); sh.maxR = Math.max(sh.maxR, r0 + (last >= 0 ? n : Math.min(n, STYLED_RUN))); }
			if (row.cells.length || row.hidden || Math.abs(row.h - 17) > 0.5) sh.rows.push(row);
			r0 += n;
		};
		const colDef = (c) => { for (const r of sh.cols) if (c >= r.c && c < r.c + r.n) return r.def; return null; };
		const walk = (el) => {
			for (const c of kids(el)) {
				if (c.namespaceURI === NS.table) {
					if (c.localName === 'table-column') colRun(c);
					else if (c.localName === 'table-row') rowRun(c);
					else if (/^table-(columns|header-columns|column-group|rows|header-rows|row-group)$/.test(c.localName)) walk(c);
					else if (c.localName === 'shapes') for (const s of kids(c)) if (isEl(s, 'draw', 'frame')) sh.shapes++;
				}
			}
		};
		walk(t);
		sh.maxC = Math.min(MAX_COLS, Math.max(sh.maxC, 1)); sh.maxR = Math.max(sh.maxR, 1);
		sheets.push(sh);
	}
	return { sheets, css };
}

// the tab kept per file in this browser
const tabs = () => { try { const m = JSON.parse(localStorage.getItem(TAB_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
function keepTab(id, name) {
	const m = tabs(); delete m[id]; m[id] = name;
	const ks = Object.keys(m); for (const k of ks.slice(0, Math.max(0, ks.length - TAB_CAP))) delete m[k];
	try { localStorage.setItem(TAB_KEY, JSON.stringify(m)); } catch {}
}

const views = new Set(); let keysOn = false, scopeN = 0;
// ⌥PageUp / ⌥PageDown: the sheet before / after, while the viewer is active (not ⌃: browsers keep ⌃PageUp/Down for their own tabs)
function onKey(e) {
	if ((e.key !== 'PageUp' && e.key !== 'PageDown') || !e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return;
	for (const v of views) {
		if (!v.wrap.isConnected) { views.delete(v); continue; }
		if (!v.active()) continue;
		e.preventDefault(); e.stopPropagation(); v.step(e.key === 'PageDown' ? 1 : -1); return;
	}
}

/* Fills `wrap` (made by js/office-view.js, inside the zoom box) with the sheet view of the answer d. fileUrl: the viewer's;
   active(): whether the viewer's keys are its own now; fallback(): the old framed HTML, for a workbook the sheet view cannot show. */
export async function mountSheet(wrap, d, { fileUrl, active = () => true, fallback }) {
	const id = d.host ? `${d.host}:${d.path}` : d.path;
	const msg = h('div', { class: 'vmsg' }, h('b', null, 'Loading the sheets…'));
	wrap.replaceChildren(msg);
	let wb;
	try {
		const r = await fetch(fileUrl(d.path, { v: d.mtime }) + '&render=1&grid=1');
		if (!r.ok) throw new Error((await r.text().catch(() => '')).slice(0, 200) || `HTTP ${r.status}`);
		const xml = await r.text();
		if (!wrap.isConnected) return;
		wb = parseWorkbook(xml);
	} catch { if (wrap.isConnected) fallback(); return; }
	if (!wb.sheets.length) { fallback(); return; }

	const scope = 'sv' + ++scopeN;
	const styleEl = h('style', null, wb.css.map((c, i) => `.${scope} .k${i}{${c}}`).join('\n'));
	const sc = h('div', { class: 'sheetgrid', tabindex: '-1', role: 'tabpanel' });
	const strip = h('div', { class: 'sheettabs', role: 'tablist', 'aria-label': 'Sheets' });
	const hidN = wb.sheets.filter((s) => s.hidden).length;
	const hidBtn = hidN ? h('button', { class: 'sheethid', type: 'button', 'aria-pressed': 'false', title: 'Show the hidden sheets' }, icon('eyeoff', 16), h('span', null, `${hidN} hidden`)) : null;
	const minus = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out (⌘− / Ctrl+−)' }, icon('minus', 18));
	const plus = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in (⌘+ / Ctrl+=)' }, icon('plus', 18));
	const pct = h('button', { class: 'sheetpct', type: 'button', title: 'Back to 100% (⌘0 / Ctrl+0)' }, '100%');
	const zoomBox = h('div', { class: 'sheetzoom', role: 'group', 'aria-label': 'Zoom' }, minus, pct, plus);
	const cellRef = h('b', { class: 'sheetref' }), cellVal = h('span', { class: 'sheetval' });
	const cellBar = h('div', { class: 'sheetcell', hidden: true }, cellRef, cellVal);
	const foot = h('div', { class: 'sheetfoot' }, h('div', { class: 'sheetstrip' }, strip, hidBtn), zoomBox);
	wrap.classList.add(scope);
	wrap.replaceChildren(styleEl, sc, cellBar, foot);

	let cur = -1, showHidden = false, sel = null, Z = 1, liveZ = null, zT = 0, zhost = null;
	const kept = tabs()[id];
	const shown = () => wb.sheets.filter((s) => showHidden || !s.hidden || s.idx === cur);
	const paintTabs = () => {
		const list = shown();
		strip.replaceChildren(...list.map((s) => {
			const b = h('button', { class: 'sheettab' + (s.hidden ? ' hid' : ''), type: 'button', role: 'tab', 'aria-selected': String(s.idx === cur), tabindex: s.idx === cur ? '0' : '-1', title: s.hidden ? `${s.name} (hidden sheet)` : s.name }, s.hidden ? icon('eyeoff', 14) : null, h('span', null, s.name));
			b._idx = s.idx; return b;
		}));
		if (hidBtn) { hidBtn.setAttribute('aria-pressed', String(showHidden)); hidBtn.title = showHidden ? 'Leave the hidden sheets out' : 'Show the hidden sheets'; hidBtn.lastChild.textContent = showHidden ? 'Hide hidden' : `${hidN} hidden`; }
		strip.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
	};
	strip.addEventListener('click', (e) => { const b = e.target.closest('.sheettab'); if (b) show(b._idx); });
	strip.addEventListener('keydown', (e) => {
		const list = [...strip.querySelectorAll('.sheettab')], i = list.indexOf(document.activeElement); if (i < 0) return;
		const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
		if (j == null || !list[j]) return;
		e.preventDefault(); show(list[j]._idx); strip.querySelector('[aria-selected="true"]')?.focus();
	});
	hidBtn?.addEventListener('click', () => { showHidden = !showHidden; paintTabs(); });

	// --- one sheet as a table: a sticky row of column letters, a sticky column of row numbers. A browser lays out a cell in ~13 µs
	// (more on a tablet), so the rows come in steps: FIRST_CELLS at once, CHUNK_CELLS more whenever the view nears the end of
	// those, everything with "Show all" (the sheet view's data is capped on the server, so "all" is bounded).
	let grid = null; // { sh, add(budget), done(), more }
	function build(sh) {
		const vis = []; // shown column indexes
		const runOf = (c) => sh.cols.find((r) => c >= r.c && c < r.c + r.n);
		for (let c = 0; c < sh.maxC; c++) if (!runOf(c)?.hidden) vis.push(c);
		const pos = new Int32Array(sh.maxC).fill(-1); vis.forEach((c, i) => { pos[c] = i; });
		const digits = String(sh.maxR).length, rnW = 12 + 8 * Math.max(2, digits); // the row numbers' column, px at 100%
		let tw = rnW; const rnCol = h('col'); rnCol.style.width = `calc(${rnW}px * var(--sz))`;
		const colg = h('colgroup', null, rnCol, ...vis.map((c) => { const el = h('col'), w = Math.round(runOf(c)?.w ?? 64); tw += w; el.style.width = `calc(${w}px * var(--sz))`; return el; }));
		const head = h('tr', null, h('th', { class: 'corner', scope: 'col', 'aria-label': sh.name }));
		vis.forEach((c, i) => head.append(h('th', { class: 'cl' + ((i ? vis[i - 1] !== c - 1 : c > 0) ? ' gap' : ''), scope: 'col' }, colName(c))));
		const tb = h('tbody');
		const runs = sh.rows; // in row order; a run covers r..r+n-1
		const below = new Int32Array(sh.maxC).fill(-1); // a merged cell from a row above covers this column through that row
		// rows a..b-1 that are shown (hidden runs subtracted; one walk over the runs from the current one)
		const shownRows = (a, b) => { let n = b - a; for (let j = ri; j < runs.length && runs[j].r < b; j++) if (runs[j].hidden) n -= Math.max(0, Math.min(b, runs[j].r + runs[j].n) - Math.max(a, runs[j].r)); return n; };
		let ri = 0, lastShown = -1, r = 0;
		const info = h('span'), allBtn = h('button', { class: 'btn-chip', type: 'button' }, 'Show all');
		const more = h('div', { class: 'sheetmore', hidden: true }, info, allBtn);
		// every row drawn: nothing left but hidden rows
		const done = () => { for (let k = r, j = ri; k < sh.maxR; k++) { while (j < runs.length && runs[j].r + runs[j].n <= k) j++; if (!(j < runs.length && runs[j].r <= k && runs[j].hidden)) return false; k = runs[j].r + runs[j].n - 1; } return true; };
		const paintMore = () => { const end = done(); more.hidden = end; if (!end) info.textContent = `Rows 1 to ${(lastShown + 1).toLocaleString()} of ${sh.maxR.toLocaleString()}; more come as you scroll`; };
		function add(budget) {
			const frag = document.createDocumentFragment(); let cells = 0;
			for (; r < sh.maxR && cells < budget; r++) {
				while (ri < runs.length && runs[ri].r + runs[ri].n <= r) ri++;
				const run = ri < runs.length && runs[ri].r <= r ? runs[ri] : null;
				if (run?.hidden) { r = run.r + run.n - 1; continue; } // a run of hidden rows (often thousands) at once
				const tr = h('tr'); tr._r = r;
				if (run && Math.abs(run.h - 17) > 0.5) tr.style.height = `calc(${Math.round(run.h)}px * var(--sz))`;
				tr.append(h('th', { class: 'rnum' + (r !== lastShown + 1 ? ' gap' : ''), scope: 'row' }, String(r + 1)));
				lastShown = r;
				const at = new Map(); if (run) for (const ce of run.cells) for (let k = 0; k < ce.n; k++) at.set(ce.c + k, ce);
				for (let i = 0; i < vis.length; i++) {
					const c = vis[i];
					if (below[c] >= r) continue;
					const ce = at.get(c), td = document.createElement('td'); td._c = c;
					if (ce) {
						if (ce.look.cls) td.className = ce.look.cls;
						if (ce.t) { td.textContent = ce.look.wrap ? ce.t : ce.t.replace(/\n/g, ' '); if (!ce.look.wrap && ce.t.includes('\n')) td._t = ce.t; } // the cell bar shows its lines
						if (!ce.look.al && (ce.num || ce.bool)) td.classList.add(ce.num ? 'num' : 'mid');
						if (ce.cs > 1 || ce.rs > 1) {
							let vc = 0; for (let k = c; k < c + ce.cs && k < sh.maxC; k++) if (pos[k] >= 0) vc++;
							const span = Math.max(1, vc); if (span > 1) td.colSpan = span;
							if (ce.rs > 1) {
								const vr = shownRows(r, Math.min(r + ce.rs, sh.maxR));
								if (vr > 1) td.rowSpan = vr;
								for (let k = c; k < c + ce.cs && k < sh.maxC; k++) below[k] = r + ce.rs - 1;
							}
							i += span - 1;
						} else if (ce.t && !ce.look.wrap && !ce.num && (!ce.look.al || ce.look.al === 'left')) {
							const nx = vis[i + 1], nce = nx != null && below[nx] < r ? at.get(nx) : null;
							if (nx != null && (!nce || (!nce.t && !nce.look.bg))) td.classList.add('sp'); // text runs on over the empty cell beside it, as in a spreadsheet
						}
					}
					tr.append(td); cells++;
				}
				frag.append(tr); cells++;
			}
			tb.append(frag); paintMore();
		}
		allBtn.addEventListener('click', () => { add(Infinity); });
		const table = h('table', { class: 'xg', 'aria-label': sh.name }, colg, h('thead', null, head), tb);
		table.style.width = `calc(${tw}px * var(--sz))`; // a set width: max-content made the fixed layout measure every cell
		const nodes = [table, more];
		if (sh.maxC >= MAX_COLS) nodes.push(h('div', { class: 'sheetmore' }, h('span', null, `Columns A to ${colName(MAX_COLS - 1)} only: use Download for the rest`)));
		if (sh.shapes) { const pics = h('div', { class: 'sheetpics' }); nodes.push(pics); picsFor(sh).then((list) => { if (pics.isConnected) pics.replaceChildren(...list); }); }
		add(FIRST_CELLS);
		return { sh, nodes, add, done };
	}
	// near the end of the rows drawn so far: the next step (one a frame)
	let moreRaf = 0;
	const nearEnd = () => grid && !grid.done() && sc.scrollTop + sc.clientHeight * 3 > sc.scrollHeight;
	sc.addEventListener('scroll', () => { if (!moreRaf && nearEnd()) moreRaf = requestAnimationFrame(() => { moreRaf = 0; if (nearEnd()) grid.add(CHUNK_CELLS); }); }, { passive: true });
	// rows down to y (a kept place) before scrolling there
	const fill = (y) => { for (let i = 0; i < 200 && grid && !grid.done() && sc.scrollHeight < y + sc.clientHeight * 2; i++) grid.add(CHUNK_CELLS); };
	function paint(sh) { sel = null; cellBar.hidden = true; grid = build(sh); sc.replaceChildren(...grid.nodes); }

	// --- charts and pictures: LibreOffice's HTML has them as pictures, each under its sheet's anchor (table<N>, N = the sheet's place, hidden sheets counted)
	// fetched once a mount, only when a sheet has a frame; what is kept is each sheet's picture list (src, width), not the parsed page
	let picsP = null;
	function picsFor(sh) {
		picsP ??= fetch(fileUrl(d.path, { v: d.mtime }) + '&render=1').then((r) => (r.ok ? r.text() : '')).then((t) => {
			const doc = new DOMParser().parseFromString(t, 'text/html'), by = new Map(); let at = -1;
			const walk = (el) => {
				for (const c of el.children) {
					const nm = c.tagName === 'A' && /^table(\d+)$/i.exec(c.getAttribute('name') || ''); if (nm) at = Number(nm[1]);
					if (c.tagName === 'IMG') {
						const src = c.getAttribute('src') || '', w = Number(c.getAttribute('width'));
						if (at >= 0 && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/.test(src)) { if (!by.has(at)) by.set(at, []); by.get(at).push({ src, w: w > 0 && w < 5000 ? w : 0 }); }
					} else if (!nm) walk(c);
				}
			};
			walk(doc.body || doc.documentElement);
			return by;
		}, () => new Map());
		return picsP.then((by) => (by.get(sh.idx) || []).map(({ src, w }) => {
			const img = h('img', { src, alt: `Chart or picture on ${sh.name}`, loading: 'lazy', decoding: 'async' });
			if (w) img.style.width = `calc(${w}px * var(--sz))`;
			return img;
		}));
	}

	function show(idx, place) {
		const sh = wb.sheets.find((s) => s.idx === idx) || wb.sheets.find((s) => !s.hidden) || wb.sheets[0];
		const same = sh.idx === cur; cur = sh.idx;
		paintTabs(); sc.setAttribute('aria-label', sh.name);
		if (!same || !grid) { paint(sh); sc.scrollTop = 0; sc.scrollLeft = 0; }
		if (place) { fill(place.top || 0); sc.scrollTop = place.top || 0; sc.scrollLeft = place.left || 0; }
		if (!place && tabs()[id] !== sh.name) keepTab(id, sh.name);
	}
	const step = (dir) => { const list = shown(); const i = list.findIndex((s) => s.idx === cur); const n = list[i + dir]; if (n) { show(n.idx); strip.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }); } };

	// --- a cell: tap or click shows its reference and whole text under the grid
	sc.addEventListener('click', (e) => {
		const td = e.target.closest('td'); if (!td || !sc.contains(td)) return;
		sel?.classList.remove('sel'); sc.querySelectorAll('th.on').forEach((t) => t.classList.remove('on'));
		if (sel === td) { sel = null; cellBar.hidden = true; return; }
		sel = td; td.classList.add('sel');
		const tr = td.parentElement, r = tr._r, c = td._c;
		tr.firstElementChild?.classList.add('on');
		const head = sc.querySelector('thead tr'); const vis = [...head.children].slice(1);
		vis.find((th) => th.textContent === colName(c))?.classList.add('on');
		cellRef.textContent = colName(c) + (r + 1); cellVal.textContent = td._t || td.textContent || '(empty)'; cellBar.hidden = false;
	});
	wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sel) { e.stopPropagation(); sel.classList.remove('sel'); sel = null; cellBar.hidden = true; } });

	// --- zoom: md-zoom's box is the parent (.vsheetz) and says each change with an `mdzoom` event
	const label = () => { pct.textContent = Math.round((liveZ ?? Z) * 100) + '%'; };
	function setZoom(z) {
		if (Math.abs(z - Z) < 1e-4) return;
		const x = sc.scrollLeft / Z, y = sc.scrollTop / Z; // the top-left of the view, at 100%
		Z = z; wrap.style.setProperty('--sz', String(Z));
		sc.scrollLeft = x * Z; sc.scrollTop = y * Z; label();
	}
	function liveZoom(z) {
		if (liveZ == null && Math.abs(z - Z) < 1e-4) return;
		const t = sc.querySelector('.xg'); if (!t) { setZoom(z); return; }
		if (liveZ == null) t.style.transformOrigin = `${sc.scrollLeft}px ${sc.scrollTop}px`;
		liveZ = z; t.style.transform = `scale(${z / Z})`; t.style.willChange = 'transform'; label();
		clearTimeout(zT); zT = setTimeout(() => {
			const zz = liveZ; liveZ = null; t.style.transform = t.style.transformOrigin = t.style.willChange = '';
			if (wrap.isConnected) setZoom(zz);
		}, SETTLE_MS);
	}
	zhost = wrap.closest('.vsheetz');
	if (zhost) {
		Z = zhost._size?.() || 1; wrap.style.setProperty('--sz', String(Z));
		zhost.addEventListener('mdzoom', () => liveZoom(zhost._size?.() || 1));
		minus.addEventListener('click', () => zhost._step?.(-1)); plus.addEventListener('click', () => zhost._step?.(1)); pct.addEventListener('click', () => zhost._step?.(0));
	} else zoomBox.hidden = true;
	label();

	// --- the place (js/viewer-split.js capturePlace/applyPlace): the sheet and the scroll
	wrap._place = () => ({ sheet: wb.sheets.find((s) => s.idx === cur)?.name, top: Math.round(sc.scrollTop), left: Math.round(sc.scrollLeft) });
	wrap._restore = (p) => { const s = p?.sheet != null && wb.sheets.find((x) => x.name === p.sheet); if (s) show(s.idx, p); else if (p) { fill(p.top || 0); sc.scrollTop = p.top || 0; sc.scrollLeft = p.left || 0; } return wrap; };
	wrap._sheets = () => ({ names: wb.sheets.map((s) => s.name), hidden: wb.sheets.filter((s) => s.hidden).map((s) => s.name), cur: wb.sheets.find((s) => s.idx === cur)?.name, zoom: Z }); // read by the tests

	const want = wrap._want; wrap._want = null;
	const first = (want?.sheet != null && wb.sheets.find((s) => s.name === want.sheet)) || (kept != null && wb.sheets.find((s) => s.name === kept)) || wb.sheets.find((s) => !s.hidden) || wb.sheets[0];
	show(first.idx, want || undefined);
	for (const v of views) if (!v.wrap.isConnected) views.delete(v); // closed ones go (a closed workbook's grid is not kept alive)
	views.add({ wrap, active, step });
	if (!keysOn) { keysOn = true; addEventListener('keydown', onKey, true); }
}
export const sheetSandbox = SHEET_SANDBOX;
