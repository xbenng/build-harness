// Font size of the file viewer's rendered Markdown (Ben, 2026-12-03, task board: "make Cmd+plus and Cmd+minus (and Cmd+0 to reset)
// and pinch change only that preview's font size, not the whole page or other panes. Remember the size per window or per file, on
// desktop and phone"; then "i'd like pretty granular control"), and of its code view (Ben, same day: "let's do the same for code
// previews"): code and text files, and the Source view of Markdown and HTML. Only the preview's text grows (`--mdz` on `.vmd` /
// `.vcz`, app.css): Markdown re-wraps to the pane, code keeps its lines (font, line height and the highlighted lines scale
// together); the page, the chat and the other panes stay as they are.
// - ⌘/⌃ + − 0 (and the numpad's): 5% a press, 0 back to 100%, from 50% to 300%; the top of the pane stays put, as with the browser's
//   zoom. They go to the preview only while the pointer is over the viewer (or off the page with the focus in the viewer), or the
//   viewer fills the window (a phone, a viewer tab of its own); with the pointer anywhere else, or no rendered Markdown showing, the
//   browser zooms the page as usual.
// - Pinch: two fingers on a phone (touch-action pan-x pan-y, a two-finger move cancelled, as zoomDoc does), Safari's trackpad pinch
//   (gesture events), Chrome and Firefox's (⌃+wheel); continuous, rounded to whole percents. The spot between the fingers stays put.
// - A % pill at the top right while it is not 100%; tapping it goes back to 100%.
// - Remembered per file (the path, "host:path" for another machine; the code view as "src:" + path, apart from the rendered
//   Markdown) in this browser's localStorage `md-zoom`, the newest 300 files.
// - Full pane width (Ben, same day: "allow for toggling full window width", then picked "Text uses full pane"): rendered Markdown
//   keeps its reading column (824 px x size) unless the header's "Full width" button is on (`.vmd.wide`); "Column" goes back. One
//   setting for this browser (localStorage `md-wide`), the top of the pane kept in place; hidden below 900 px, where the pane is
//   narrower than the column anyway.
// Nothing runs at load: viewer.js makes its zoom() with initViewZoom() and calls it for each preview; the first call adds the key listener.
import { h } from '/js/core.js';
import { setIcon } from '/js/icons.js';
import { tableUnder } from '/js/table-tools.js';

const KEY = 'md-zoom', MIN = 0.5, MAX = 3, STEP = 0.05, CAP = 300;
const live = new Map(); // sizes set in this page, ahead of the debounced write
const load = () => { try { const m = JSON.parse(localStorage.getItem(KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
const WIDE = 'md-wide';
const isWide = () => { try { return localStorage.getItem(WIDE) === '1'; } catch { return false; } };
const clamp = (s) => Math.min(MAX, Math.max(MIN, Math.round(s * 1280) / 1280)); // continuous (a pinch), but 20 px × size lands on layout's 1/64 px, so the code view's highlight stays on its line deep in a file; the pill and the keys work in whole percents
export function mdZoomGet(id) {
	const v = live.has(id) ? live.get(id) : Number(load()[id]);
	return Number.isFinite(v) && v >= MIN && v <= MAX ? v : 1;
}
let saveT = 0;
function flush() {
	clearTimeout(saveT); saveT = 0; if (!live.size) return;
	const m = load();
	for (const [id, s] of live) { delete m[id]; if (Math.abs(s - 1) > 0.004) m[id] = Math.round(s * 1000) / 1000; } // re-added last: the newest files are kept
	const ks = Object.keys(m); for (const k of ks.slice(0, Math.max(0, ks.length - CAP))) delete m[k];
	try { localStorage.setItem(KEY, JSON.stringify(m)); live.clear(); } catch {} // a failed write keeps the sizes for this page
}
const save = () => { clearTimeout(saveT); saveT = setTimeout(flush, 250); }; // a tab hidden or closed sooner writes at once (pagehide, below)

// the viewer's Markdown body: `prose` (md()'s box) in a `.vmd` that sizes its text; scroller() is the element that scrolls it;
// active() says whether ⌘+ ⌘− ⌘0 are this preview's now (else the browser zooms the page)
let shown = null, keysOn = false;
// viewer.js's zoom(content, id, cls): the preview's keys are its own while the viewer fills the window (a phone, not split with
// the chat; a viewer tab of its own), the pointer is over it, or the pointer is off the page and the focus is in the viewer
export function initViewZoom({ V, SP, STANDALONE, wide }) {
	const active = () => !V.el.hidden && (STANDALONE || (!wide.matches && !SP.on()) || V.el.matches(':hover') || (!document.documentElement.matches(':hover') && V.el.contains(document.activeElement)));
	const zoom = (content, id, cls = 'vmd') => mdZoom(content, { id, scroller: () => V.body, active, cls });
	zoom.wideBtn = () => mdWideBtn(() => V.body.querySelector(':scope > .vmd'));
	zoom.active = active; // a preview with keys of its own asks it too (js/sheet-view.js: ⌥PageUp / ⌥PageDown)
	return zoom;
}
const sig = (t) => { let a = 0x811c9dc5, b = 5381; for (let i = 0; i < t.length; i++) { const k = t.charCodeAt(i); a = Math.imul(a ^ k, 16777619); b = (Math.imul(b, 33) + k) | 0; } return `${t.length}:${a >>> 0}:${b >>> 0}`; }; // a short signature of a block's HTML (two hashes and the length), not a second copy of the text
export function mdZoom(prose, { id, scroller, active, cls = 'vmd' }) {
	let s = mdZoomGet(id);
	if (prose.classList.contains('prose')) for (const c of prose.children) c._sig ??= sig(c.outerHTML); // each block's HTML as built, before any layout touches it: a live redraw keeps the blocks that did not change (calmSwap, js/viewer-split.js)
	if (!keysOn) { // the first rendered Markdown file, not at load
		keysOn = true; addEventListener('keydown', onKey, true);
		addEventListener('pagehide', flush); document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
	}
	const pill = h('button', { class: 'mdzpill', type: 'button', title: 'Back to 100% (⌘0)', hidden: true });
	const el = h('div', { class: cls + (cls === 'vmd' && isWide() ? ' wide' : '') }, h('div', { class: 'mdzbar' }, pill), prose); // a sticky bar of no height: the pill floats over the text
	const draw = () => { el.style.setProperty('--mdz', String(s)); pill.hidden = Math.round(s * 100) === 100; pill.textContent = Math.round(s * 100) + '%'; };
	// change(): a change of layout that keeps the same part of the text at the height y in the scroller (px from its top)
	const keep = (y, change) => {
		const sc = scroller(), r = sc.getBoundingClientRect(), at = y ?? sc.clientHeight / 2;
		const top = el.getBoundingClientRect().top - r.top + sc.scrollTop, f = (sc.scrollTop + at - top) / (el.offsetHeight || 1);
		change();
		sc.scrollTop = top + f * el.offsetHeight - at;
	};
	const set = (ns, y) => {
		ns = clamp(ns); if (Math.abs(ns - s) < 1e-4 || !el.isConnected) return; // redrawn meanwhile (the file changed): scroller() is the new one's
		keep(y, () => { s = ns; draw(); });
		live.set(id, s); save(); el.dispatchEvent(new Event('mdzoom')); // a preview that lays itself out (the CSV table, js/csv-view.js) follows
	};
	el._wide = (on) => { if (el.isConnected) { keep(0, () => el.classList.toggle('wide', on)); el.dispatchEvent(new Event('mdlayout', { bubbles: true })); } }; // from mdWideBtn; mdlayout: wide tables measure again (js/md-tables.js)
	const yAt = (cy) => cy - scroller().getBoundingClientRect().top;
	pill.addEventListener('click', () => set(1));
	// ⌃+wheel: Chrome and Firefox's trackpad pinch (and ⌃+mouse wheel)
	let g = null, gAt = 0, pinch = null, raf = 0;
	el.addEventListener('wheel', (e) => {
		if (!e.ctrlKey) return;
		e.preventDefault(); if (g || Date.now() - gAt < 300) return;
		const y = yAt(e.clientY);
		if (e.deltaMode || Math.abs(e.deltaY) >= 50) set(Math.round((s - Math.sign(e.deltaY) * STEP) * 100) / 100, y); // a mouse wheel's notch: one 5% step
		else set(s * Math.exp(-e.deltaY * 0.01), y); // a trackpad pinch: small deltas, continuous
	}, { passive: false });
	// Safari's trackpad pinch (macOS); on iOS the same events come with two touches, handled below
	el.addEventListener('gesturestart', (e) => { e.preventDefault(); if (pinch) return; g = { s, y: Number.isFinite(e.clientY) ? yAt(e.clientY) : undefined }; gAt = Date.now(); }, { passive: false });
	el.addEventListener('gesturechange', (e) => { e.preventDefault(); if (!g || pinch) return; gAt = Date.now(); set(g.s * e.scale, g.y); }, { passive: false });
	el.addEventListener('gestureend', (e) => { e.preventDefault(); g = null; gAt = Date.now(); }, { passive: false });
	// two fingers on a touch screen; one finger is the browser's own scrolling
	const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
	const midY = (t) => yAt((t[0].clientY + t[1].clientY) / 2);
	el.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches), s }; }, { passive: true });
	el.addEventListener('touchmove', (e) => {
		if (!pinch || e.touches.length < 2) return;
		if (e.cancelable) e.preventDefault();
		const t = [...e.touches], p = pinch;
		cancelAnimationFrame(raf);
		raf = requestAnimationFrame(() => set((p.s * dist(t)) / p.d, midY(t)));
	}, { passive: false });
	const tend = (e) => { if (pinch && e.touches.length < 2) pinch = null; };
	el.addEventListener('touchend', tend); el.addEventListener('touchcancel', tend);
	el._step = (d) => set(d ? Math.round((s + d * STEP) * 100) / 100 : 1, 0); // ⌘+ ⌘− ⌘0, from mdZoomKeys
	el._size = () => s; // viewer.js: scrolling to a :line
	el._state = () => ({ s, id, top: scroller().scrollTop }); // read by the tests
	draw();
	shown = { el, active };
	return el;
}

// the viewer header's Full width / Column button for rendered Markdown; target(): the shown `.vmd`
export function mdWideBtn(target) {
	const b = h('button', { class: 'vbtn vicon vwidebtn', type: 'button' });
	const paint = () => { const on = isWide(); setIcon(b, on ? 'narrow' : 'widen', 18); b.setAttribute('aria-label', on ? 'Column' : 'Full width'); b.title = on ? 'Column: back to a reading column' : "Full width: use the pane's whole width"; b.setAttribute('aria-pressed', String(on)); };
	b.addEventListener('click', () => { const on = !isWide(); try { if (on) localStorage.setItem(WIDE, '1'); else localStorage.removeItem(WIDE); } catch {} target()?._wide?.(on); paint(); });
	paint();
	return b;
}

// ⌘/⌃ + − 0 go to the shown preview while it is active() (capture phase, so nothing else sees them first); otherwise they are left
// alone and the browser zooms the page
function onKey(e) {
	if (!(e.metaKey || e.ctrlKey) || e.altKey || !shown?.el.isConnected || !shown.active()) return;
	const k = e.key, c = e.code;
	const d = k === '+' || k === '=' || c === 'NumpadAdd' ? 1 : k === '-' || k === '_' || c === 'NumpadSubtract' ? -1 : k === '0' || c === 'Numpad0' ? 0 : null;
	if (d == null || tableUnder()) return; // a table under the pointer or with the focus sizes its own text (js/table-tools.js)
	e.preventDefault(); e.stopPropagation(); shown.el._step(d);
}
