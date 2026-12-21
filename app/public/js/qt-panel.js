// The Mac app's Quick thought panel (apps/macos/Sources/QuickThought.swift; Ben's task board, 2026-12-18: "macos quick thought should look
// more like the in window quick thought with all the same functionality"). The native panel is a transparent window around a web view of
// THIS page, loaded at /?pop=1&panel=thought: the normal Quick thought sheet (js/chat-sheets.js thoughtSheet, js/quick-find.js) in a page
// that shows nothing else (html.qt-panel, app.css), so the look and every key are the page's own. What this module adds is the hand-off:
// - a route that would leave the sheet (a chat, a board, a file in the viewer) is not shown here: it is posted to the app, which opens it in
//   the main window and hides the panel (guard(), viewer());
// - the app is told when the panel can hide ("idle": sheet closed, no toast), when it should show without taking the keyboard ("open-sheet":
//   a failed send brings the sheet back) and when only a toast is left ("toast": the app shrinks the window to a strip under it);
// - window.buildQtPanel.show(text) is how the app opens or refocuses the sheet each time the key is pressed;
// - in the Windows app (apps/windows QuickThought.cs), which cannot be see-through, where the sheet and the toast are ("rect": the window is
//   clipped to them); in the Mac app the same report carries the title row and its ✕ ("g", "c": a press on the row drags the panel,
//   natively, at once), and a press on an empty part of the sheet asks for a drag ("drag"; Ben, 2026-12-21: "make the mac quick thought
//   pop-up draggable around screen").
// Everything is inside initQtPanel and does nothing unless the URL says panel=thought; in any other page the returned helpers pass through.
import { $ } from '/js/core.js';
const SAFE = new Set(['', '#', '#/', '#/quick-thought']);
export function initQtPanel(ctx) {
	const { thoughtSheet, closeSheet } = ctx;
	const PANEL = /(^|[?&])panel=thought(&|$)/.test(location.search.slice(1));
	const post = (m) => { try { window.webkit.messageHandlers.build.postMessage({ t: 'panel', ...m }); } catch {} };
	if (!PANEL) return { PANEL, guard: () => false, viewer: (open) => open };
	document.documentElement.classList.add('qt-panel');
	const handOff = (hash) => { post({ a: 'open', hash }); history.replaceState(null, '', '#/'); if (!$('sheet').hidden) closeSheet(); };
	const sheet = $('sheet'), toastEl = $('toast');
	let was = !sheet.hidden, timer = 0, rq = 0;
	const WIN = window.buildNative?.platform === 'windows', MAC = window.buildNative?.platform === 'mac';
	const box = (el) => { if (el.hidden) return null; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? [r.x, r.y, r.width, r.height] : null; };
	// the title row: the sheet's top edge down to the heading's bottom, the sheet's full width (the ✕ in it is reported to be left out)
	const grip = () => { const hd = sheet.hidden ? null : sheet.querySelector('.thoughtsheet > h2'); if (!hd) return null; const s = sheet.getBoundingClientRect(), b = hd.getBoundingClientRect(); return [s.x, s.y, s.width, b.bottom - s.y]; };
	const report = () => { rq = 0; post({ a: 'rect', s: box(sheet), toast: box(toastEl), ...(MAC ? { g: grip(), c: sheet.hidden ? null : box(sheet.querySelector('.sheet-close') || sheet) } : {}) }); };
	const soon = () => { if ((WIN || MAC) && !rq) rq = requestAnimationFrame(report); };
	if (MAC) {
		// empty parts of the sheet (never a field, button, result or preview): the app drags the panel while the button stays down
		const EMPTY = '#sheet, .thoughtsheet, .thoughtsheet > h2, .thoughtsheet > h2 .tacct, .qf-wrap, .qf-head, .qf-head > span, .qf-mode, .qf-grid'; // not .qf-list: its scrollbar
		sheet.addEventListener('mousedown', (e) => { if (e.button === 0 && e.target.matches?.(EMPTY)) { e.preventDefault(); post({ a: 'drag' }); } });
	}
	if (WIN || MAC) { const ro = new ResizeObserver(soon); ro.observe(sheet); ro.observe(toastEl); for (const el of [sheet, toastEl]) { el.addEventListener('transitionend', soon); el.addEventListener('animationend', soon); } addEventListener('resize', soon); }
	const sync = () => {
		soon();
		clearTimeout(timer);
		const open = !sheet.hidden;
		if (open && !was && sheet.querySelector('.thoughtsheet')) post({ a: 'open-sheet' });
		was = open;
		if (open) return;
		// a beat for a toast that follows the close (Send here: the sheet closes, then the Undo toast shows)
		timer = setTimeout(() => { if (!sheet.hidden) return; post({ a: toastEl.hidden ? 'idle' : 'toast' }); }, 120);
	};
	const mo = new MutationObserver(sync);
	mo.observe(sheet, { attributes: true, attributeFilter: ['hidden'] }); mo.observe(toastEl, { attributes: true, attributeFilter: ['hidden'] });
	window.buildQtPanel = {
		show(text) {
			const ta = sheet.hidden ? null : sheet.querySelector('.thoughtsheet textarea');
			if (ta) { if (text && !ta.value) { ta.value = text; ta.dispatchEvent(new Event('input')); } ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return true; }
			if (!sheet.hidden) closeSheet();
			thoughtSheet(null, text || ''); return true;
		},
	};
	return {
		PANEL,
		// called first in route(): true = this route belongs to the main window, it has been handed over and nothing more runs here
		guard() { if (SAFE.has(location.hash)) return false; handOff(location.hash); return true; },
		// a file picked from the results opens in the main window's viewer
		viewer: (open) => (p, ...rest) => (typeof p === 'string' ? handOff(`#/view?p=${encodeURIComponent(p)}`) : open(p, ...rest)),
	};
}
