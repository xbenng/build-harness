// Word/Excel/PowerPoint in the file viewer and in replies (Ben, 2026-12-02). The server converts them (lib/office.mjs): documents and
// decks become a PDF that js/viewer.js shows like any PDF (page pictures), spreadsheets an HTML page of tables shown here in a sandboxed
// frame with no script (in a reply) or as tabs of sheets (the viewer, js/sheet-view.js). Pure helpers: viewer.js hands in what they need; nothing runs at load.
import { h } from '/js/core.js';

// extensions the viewer treats as office files (lib/files.mjs OFFICE is the server's list)
export const OFFICE_KINDS = Object.fromEntries('docx doc odt pptx ppt odp xlsx xls ods'.split(' ').map((e) => [e, 'office']));
const SHEET_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';
const deck = (ext) => /^(pptx?|odp)$/.test(ext);
// what a PDF-like preview counts: a deck has slides
export const pageUnit = (d, ext) => (d.kind === 'office' && deck(ext) ? 'slide' : 'page');

// the viewer's body for an office answer ({kind: 'office', as, pages} or {kind: 'office', error}); zoomDoc draws the pages
export function officeBody(d, { fileUrl, zoomDoc, full, zoom }) {
	if (d.error) return h('div', { class: 'vmsg' }, h('b', null, 'No preview for this file'), h('div', { class: 'sub' }, d.error), h('div', { class: 'sub' }, 'Use Download in the header.'));
	full();
	if (d.as === 'html') return sheetBody(d, { fileUrl, zoom });
	return zoomDoc(d);
}
// a spreadsheet: its sheets behind tabs, zoomed like the viewer's other previews (js/sheet-view.js, loaded now); the framed HTML when
// the sheet view cannot show it (too big for it, an old server, an error). The box answers the viewer's place at once, before the cells come.
function sheetBody(d, { fileUrl, zoom }) {
	const frame = () => h('iframe', { class: 'vpdf vhtml vsheet', sandbox: SHEET_SANDBOX, src: fileUrl(d.path, { v: d.mtime }) + '&render=1', title: d.name });
	if (!zoom) return frame();
	const wrap = h('div', { class: 'sheetwrap' });
	wrap._want = null; wrap._place = () => wrap._want; wrap._restore = (p) => { wrap._want = p || null; return wrap; };
	const box = zoom(wrap, 'sheet:' + (d.host ? `${d.host}:${d.path}` : d.path), 'vsheetz');
	import('/js/sheet-view.js').then((m) => m.mountSheet(wrap, d, { fileUrl, active: zoom.active, fallback: () => { box.classList.add('framed'); wrap.replaceChildren(frame()); } }),
		() => wrap.replaceChildren(frame()));
	return box;
}

// a spreadsheet in a reply: its tables in a frame of fixed height (scrolls inside), folded state kept like a PDF's (pdf-folded:<path>);
// a file the server could not convert says why, next to its name (which opens the viewer)
export function officeInline(holder, d, { name, ext, cap, bare, fileUrl, fold }) {
	if (d.error || d.as !== 'html') { cap.querySelector('.inlfold')?.remove(); holder.append(h('div', { class: 'inlwait' }, h('span', { class: 'fi pdf' }, ext.toUpperCase()), cap, h('span', { class: 'inlnote' }, d.error || 'no preview'))); return; }
	const key = 'pdf-folded:' + bare; let folded = false; try { folded = localStorage.getItem(key) === '1'; } catch {}
	const frame = () => h('iframe', { class: 'inlsheet', sandbox: SHEET_SANDBOX, src: fileUrl(bare, { v: d.mtime }) + '&render=1', title: name, loading: 'lazy' });
	const foot = h('div', { class: 'inlfoot' }, cap);
	const det = h('details', { class: 'inlpdfbox', open: folded ? null : '' }, h('summary', null, h('span', { class: 'fi pdf' }, ext.toUpperCase()), h('span', { class: 'fn' }, name), h('span', { class: 'sub' }, 'spreadsheet')), folded ? null : frame(), foot);
	det.addEventListener('toggle', () => {
		if (det._quiet) return;
		try { localStorage.setItem(key, det.open ? '0' : '1'); } catch {}
		if (det.open && !det.querySelector('.inlsheet')) foot.before(frame());
	});
	let kept = null; try { kept = localStorage.getItem(key); } catch {}
	fold?.details(det, null, kept == null); // after the handler above: clears its quiet flag
	holder.append(det);
}
