// The media overlay (Ben, 2026-12-10, task board: "clicking inline media link/preview on desktop should first open an overlay viewer where
// it would normally open the file explorer, with a button to open in file explorer pane"; then "this should only be for media photos and
// such", "make sure this is handled systematically and not a bunch of special cases", "maybe aspect ratio has something to do with it?").
// Not a second viewer: the file viewer itself (viewer.js V) shown as a lightbox over the chat instead of the pane beside it, so every kind
// it draws (pictures with zoom, PDF and Office pages, 3D, video) works the same, and "Open in file pane" only moves it: nothing is drawn
// again, so the scroll place and the zoom stay. One rule decides what opens here: a file whose KIND is in OVERLAY (media with a shape of
// its own; text that reflows to the pane's width keeps the pane). Loaded on the first such click (initOverlayHook in js/viewer-split.js
// decides desktop, a click in the chat and the Settings choice, then calls open()); nothing at load.
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';
import { bare, inChat } from '/js/picture-steps.js';
import { capturePlace, applyPlace, wantsOverlay } from '/js/viewer-split.js';
import { along, wheelStroke, wheelK, selectionIn } from '/js/gesture.js';

const FOCUSABLE = 'button:not([disabled]), a[href], input, select, textarea, video[controls], audio[controls], [tabindex]:not([tabindex="-1"])';
// the element focus goes back to: the link itself, or the preview's own button (a picture is not focusable)
const focusOf = (el) => (el?.matches?.(FOCUSABLE) ? el : el?.querySelector?.('.inlbar-t, .inlcap, summary, button, a[href]') || el);
// What is shown, as a size the overlay can take without empty bars around it (Ben, 2026-12-10, on the card: "we should try to minimize
// black shutter box"): a picture or video by its own pixels (the viewer never blows a picture up past them, so neither does the box), a
// PDF or Office page by its shape only (pages are drawn to the box's width). Read from the chat's preview when it has one, so the overlay
// opens at its final size, and again from the viewer's own picture, video or first page once loaded (a plain link has no preview).
function sizeOf(m) {
	m = m?.matches?.('img, video') ? m : m?.querySelector?.('img, video');
	let w = m?.naturalWidth || m?.videoWidth, hh = m?.naturalHeight || m?.videoHeight;
	if (!w || !hh) return null;
	// a picture in the chat shrunk to its box (lib/picsize.mjs): a tile's crop says nothing of the shape, a shrunk copy only its shape
	// (the file is bigger); the overlay takes the file's own size once the viewer's picture loads (loaded())
	if (m.tagName === 'IMG' && /[?&]fit=cover\b/.test(m.src)) return null;
	if (m.tagName === 'IMG' && /[?&]w=\d/.test(m.src)) { const q = new URL(m.src, location.href).searchParams, bw = Number(q.get('w')), bh = Number(q.get('h')); if (w >= bw || (bh && hh >= bh)) { w *= 4; hh *= 4; } } // filling its box: shrunk (a smaller one is the file itself)
	return m.matches('.inlpage, .zpg') ? { w: w / hh, h: 1, page: true } : { w, h: hh, pad: m.tagName === 'VIDEO' ? 28 : 0 }; // .vmedia pads a video by 14 px
}
const MIN_W = 480, MIN_H = 240, PAGE_W = 820; // the least box; pages (drawn to the box's width, scrolled) get a reading width and the full height

export function initMediaOverlay({ V, $app, wide, closeViewer, openViewer, H }) {
	const S = { items: [], i: -1 };
	const scrim = h('div', { class: 'voscrim', hidden: true, 'aria-hidden': 'true' });
	scrim.addEventListener('click', () => closeViewer());
	scrim.addEventListener('wheel', (e) => e.preventDefault(), { passive: false }); // the chat behind does not scroll
	V.el.before(scrim);
	let want = null; // the size of what is shown (sizeOf), null = the overlay's default box (3D, a file still loading)
	function fit(sz) {
		want = sz;
		if (!H.on || !sz) { V.el.style.width = V.el.style.height = ''; return; }
		const head = V.head.offsetHeight || 52, pad = sz.pad || 0, maxW = innerWidth * 0.94, maxH = innerHeight * 0.92;
		// at least as wide as the header needs: its buttons, and room for the file's name
		const need = [...V.head.children].reduce((a, c) => a + (c.matches('.vpath') ? 160 : c.offsetWidth + (c.offsetWidth ? 4 : 0)), 16);
		const k = Math.min((maxW - pad) / sz.w, (maxH - head - pad) / sz.h, sz.page ? Infinity : 1);
		let w = sz.w * k + pad, hh = sz.h * k + pad + head;
		if (sz.page) { w = Math.max(w, Math.min(maxW, PAGE_W)); hh = maxH; }
		V.el.style.width = Math.round(Math.min(maxW, Math.max(MIN_W, need, w))) + 'px';
		V.el.style.height = Math.round(Math.max(MIN_H, hh)) + 'px';
	}
	addEventListener('resize', () => { if (H.on) fit(want); });
	// the viewer's own picture, video or first page has loaded: the overlay takes its size (load events reach an ancestor's capture listener)
	const loaded = (e) => { const t = e.target; if (H.on && t.matches?.('.zpic img, .vmedia video, .zpg') && !(t.matches('.zpg') && t !== V.body.querySelector('.zpg'))) fit(sizeOf(t)); };
	V.body.addEventListener('load', loaded, true); V.body.addEventListener('loadedmetadata', loaded, true);
	function set(on) {
		H.on = on;
		V.el.classList.toggle('voverlay', on); $app.classList.toggle('voverlaid', on); scrim.hidden = !on;
		if (on) { V.el.setAttribute('role', 'dialog'); V.el.setAttribute('aria-modal', 'true'); V.el.setAttribute('aria-label', 'Media'); } else { V.el.setAttribute('role', 'complementary'); V.el.removeAttribute('aria-modal'); V.el.setAttribute('aria-label', 'File viewer'); V.el.style.width = V.el.style.height = ''; }
	}
	// the overlay-able files in this chat, in the order shown, one entry per file
	const collect = (src) => inChat(wantsOverlay, src);
	// open(p, src): called by the hook when the viewer is closed and a click in the chat opens p; true = shown here
	function open(p, src) {
		if (!wantsOverlay(p)) return false;
		S.items = collect(src); S.i = S.items.findIndex((it) => bare(it.p) === bare(p));
		if (S.i < 0) { S.items = [{ p, el: src }]; S.i = 0; }
		V.from = focusOf(src); set(true); fit(sizeOf(src));
		return true;
	}
	function step(d) {
		const n = S.items.length; if (n < 2) return;
		S.i = (S.i + d + n) % n; const it = S.items[S.i];
		V.from = focusOf(it.el); fit(sizeOf(it.el));
		openViewer(it.p);
	}
	// "Open in file pane": the same viewer becomes the pane; its place (scroll, page, zoom) is put back after the width changes
	function promote({ place = true } = {}) { // place: false when another file is about to be drawn (its own place is file-places')
		const pl = place && capturePlace(V.body, { pic: true });
		set(false); V.head.querySelectorAll('.vov').forEach((b) => b.remove());
		$app.classList.add('viewing');
		V.body.focus({ preventScroll: true });
		if (pl) requestAnimationFrame(() => requestAnimationFrame(() => { if (!H.on && !V.el.hidden) applyPlace(V.body, pl); })); // after the pages have laid themselves out at the pane's width
	}
	// the overlay's own header controls (class vov: gone when it becomes the pane)
	function head() {
		const n = S.items.length, out = [];
		// a live redraw replaces the header: a focused button there (Next) is gone, so focus comes back to the viewer, where ← → work
		queueMicrotask(() => { if (H.on && (!document.activeElement || document.activeElement === document.body)) V.body.focus({ preventScroll: true }); });
		if (n > 1) out.push(
			h('button', { class: 'vbtn vicon vov vprev', type: 'button', title: 'Previous (←)', 'aria-label': 'Previous', onclick: () => step(-1) }, icon('chevLeft', 18)),
			h('span', { class: 'vov vcount', 'aria-live': 'polite' }, `${S.i + 1} / ${n}`),
			h('button', { class: 'vbtn vicon vov vnext', type: 'button', title: 'Next (→)', 'aria-label': 'Next', onclick: () => step(1) }, icon('chevRight', 18)));
		out.push(h('button', { class: 'vbtn vicon vov vpane', type: 'button', title: 'Open in the file pane beside the chat', 'aria-label': 'Open in file pane', onclick: promote }, icon('columns', 18)));
		return out;
	}
	// the dialog's keys: Tab stays inside it; ← → step through the chat's media unless something under focus owns the arrows
	const ownsArrows = (t) => t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(t.tagName) || t.closest('[role=slider], .view-resize') || V.body.querySelector('.zpic.zoomed, .zdoc.zoomed') || (t.closest('.m3d') && !t.closest('.view-head'));
	V.el.addEventListener('keydown', (e) => {
		if (!H.on) return;
		if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
			const f = [...V.el.querySelectorAll(FOCUSABLE)].filter((x) => x.getClientRects().length && !x.closest('[hidden]'));
			if (!f.length) return;
			const a = document.activeElement, i = f.indexOf(a);
			if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); }
			return;
		}
		if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && S.items.length > 1 && !ownsArrows(e.target)) {
			e.preventDefault(); e.stopImmediatePropagation(); step(e.key === 'ArrowRight' ? 1 : -1);
		}
	}, true);
	// focus never wanders behind it, to the chat, the sidebar or the message bar (a click on the scrim closes; this catches the rest). A sheet,
	// dialog or toast opened over it keeps its focus.
	document.addEventListener('focusin', (e) => { if (H.on && !V.el.contains(e.target) && e.target !== document.body && !e.target.closest?.('#sheet, [role=dialog], [role=alertdialog], #notices, .toast')) V.body.focus({ preventScroll: true }); });
	// the window narrowed to a phone's layout: the same viewer, shown the narrow way
	wide.addEventListener('change', () => { if (H.on && !wide.matches) promote(); });
	// a swipe sideways steps too: a finger on a touch screen, or two on a trackpad; not over a zoomed picture or page, the 3D view, or
	// anything that scrolls sideways itself
	const sideways = (t) => { for (let el = t; el && el !== V.el; el = el.parentElement) { if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; } return false; };
	const blocked = (t) => !H.on || S.items.length < 2 || !t?.closest || t.closest('.zpic.zoomed, .zdoc.zoomed, .m3d, .view-head, input, textarea, [role=slider]') || sideways(t) || selectionIn(V.el);
	let tp = null;
	V.el.addEventListener('pointerdown', (e) => { tp = e.pointerType === 'touch' && e.isPrimary && !blocked(e.target) ? { x: e.clientX, y: e.clientY } : null; });
	V.el.addEventListener('pointerup', (e) => { if (!tp || e.pointerType !== 'touch') return; const dx = e.clientX - tp.x, dy = e.clientY - tp.y; tp = null; if (along(Math.abs(dx), dy, 60, 1.5)) step(dx < 0 ? 1 : -1); });
	V.el.addEventListener('pointercancel', () => { tp = null; });
	const ws = wheelStroke(); let fired = false;
	V.el.addEventListener('wheel', (e) => {
		if (e.ctrlKey || e.metaKey || blocked(e.target)) return;
		if (ws.fresh(e.timeStamp)) fired = false;
		ws.add(e, 1);
		if (fired || Math.abs(e.deltaX * wheelK(e)) < Math.abs(e.deltaY * wheelK(e))) return;
		if (along(Math.abs(ws.x), ws.y, 90, 1.5)) { fired = true; e.preventDefault(); step(ws.x > 0 ? 1 : -1); }
	}, { passive: false });
	// closeViewer() calls this: the overlay goes, and focus returns to what opened it (the chat is not scrolled to it)
	function leave(back) {
		if (!H.on) return false;
		set(false); S.items = []; S.i = -1;
		back?.focus?.({ preventScroll: true });
		return true;
	}
	return { open, head, leave, promote, step, state: () => ({ on: H.on, i: S.i, n: S.items.length, paths: S.items.map((it) => it.p) }) };
}
