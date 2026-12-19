// From one picture of the chat to the next in the full-screen viewer (phones, touch screens) and the file pane (Thomas, 2026-12-19: "I can
// click on one. I then try to swipe to the next, but nothing happens"). The media overlay (js/media-overlay.js) has its own steps through
// all the chat's media; here it is pictures only: a swipe sideways at fit size (a finger, or two on a trackpad), ← →, the ‹ › buttons at
// the sides (a mouse's hover, or focus) and "3 of 7" in the header. The list is what the chat shows when a picture is opened from it, in
// its order, one entry per file. No wrapping: at either end the picture gives a little and comes back. Each step opens the file as a link
// in the viewer does, so Back goes to the picture before, at fit size. Zoomed in, a drag pans and ← → do nothing here, as before.
// While there is a picture to step to, a swipe right is the step, not the viewer's swipe away (down still closes it on a phone).
import { h } from '/js/core.js'; import { icon } from '/js/icons.js'; import { kindOf } from '/js/viewer-split.js';
import { along, wheelStroke, wheelK, reduceMotion } from '/js/gesture.js';

export const bare = (p) => String(p || '').replace(/(?::\d+(?:-\d+)?|#L\d+)$/, '');
// the path an element in the chat stands for: an inline preview (inlineFiles keeps it as _fp), a file link or path, an attached picture
export const pathOf = (el) => el._fp || el.dataset?.fp || (el.matches?.('a[data-pic]') ? el.getAttribute('href') : null);
// [{ p, el }] in the order shown, one per file, of those want(p) takes; src: the element that was clicked, kept for its file
export function inOrder(els, want, src = null) {
	const seen = new Map();
	for (const el of els) {
		const p = pathOf(el); if (!p || !want(p)) continue;
		const k = bare(p), had = seen.get(k); if (!had || el === src) seen.set(k, { p, el });
	}
	return [...seen.values()];
}
// the chat's files; a link inside a preview's caption is that preview's, not another
export const inChat = (want, src) => inOrder([...document.querySelectorAll('#log .inl, #log [data-fp], #log a[data-pic]')].filter((el) => !(el.matches('[data-fp], a[data-pic]') && el.closest('.inl'))), want, src);
export const isPicture = (p) => kindOf(p) === 'picture';
export const stepTo = (i, d, n) => (i >= 0 && i + d >= 0 && i + d < n ? i + d : -1); // -1: nothing that way
export const findAt = (items, p) => items.findIndex((x) => bare(x.p) === bare(p) || (x.real && x.real === p));
export const swiped = (dx, dy, v) => (along(Math.abs(dx), dy, 60, 1.5) || (along(Math.abs(dx), dy, 24, 1.5) && v * Math.sign(dx) > 0.5) ? (dx < 0 ? 1 : -1) : 0); // px, px, px/ms

export function initPictureSteps({ V, openViewer }) {
	let items = [], i = -1;
	const over = () => V.el?.classList.contains('voverlay'), on = () => !over() && i >= 0 && items.length > 1;
	const pic = () => V.body.querySelector('.zpic'), free = () => on() && pic() && !pic().matches('.zoomed');
	// viewer.js is opening p, from src in the chat or from somewhere else. The server's full path of the one shown so far is kept: Back names it
	function opened(p, src) {
		if (i >= 0 && V.cur) items[i].real = V.cur;
		if (src?.closest?.('#log')) items = isPicture(p) ? inChat(isPicture, src) : [];
		i = findAt(items, p);
	}
	const settle = (box, x = 0) => { if (!box) return; box.style.transition = reduceMotion() ? 'none' : 'translate .16s ease-out'; box.style.translate = x ? `${x}px 0` : ''; };
	function step(d) {
		const j = stepTo(i, d, items.length), box = pic();
		if (j >= 0) return openViewer(items[j].p, { keep: true });
		if (!reduceMotion()) { settle(box, -18 * d); setTimeout(() => settle(box), 160); } else settle(box);
	}
	const side = (d) => h('button', { class: `pstep ${d < 0 ? 'pprev' : 'pnext'}`, type: 'button', hidden: stepTo(i, d, items.length) < 0, title: d < 0 ? 'Previous picture (←)' : 'Next picture (→)', 'aria-label': d < 0 ? 'Previous picture' : 'Next picture',
		onpointerdown: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); step(d); } }, icon(d < 0 ? 'chevLeft' : 'chevRight', 22));
	const many = () => i >= 0 && items.length > 1; // drawn under the overlay too (app.css hides them there): they show once it becomes the pane
	function wire() {
		V.el.addEventListener('keydown', (e) => {
			if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented || !free() || e.target.closest('.view-resize, input, textarea, [role=slider]')) return;
			e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1);
		});
		// a finger: the picture follows it once the stroke is clearly sideways (half as far where there is nothing that way)
		let t = null;
		const drop = () => { if (t?.go) settle(t.box); t = null; };
		V.body.addEventListener('pointerdown', (e) => {
			if (e.pointerType !== 'touch') return;
			if (!e.isPrimary) return drop(); // a second finger: a pinch
			t = free() && e.target.closest('.zpic') ? { id: e.pointerId, box: pic(), x: e.clientX, y: e.clientY, lx: e.clientX, lt: e.timeStamp, v: 0, go: false } : null;
		});
		V.body.addEventListener('pointermove', (e) => {
			if (!t || e.pointerId !== t.id) return;
			const dx = e.clientX - t.x, dy = e.clientY - t.y, dt = e.timeStamp - t.lt;
			if (!t.go) { if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { t = null; return; } if (!along(Math.abs(dx), dy, 10, 1.2)) return; t.go = true; t.box.style.transition = 'none'; }
			if (dt > 0) { t.v = (e.clientX - t.lx) / dt; t.lx = e.clientX; t.lt = e.timeStamp; }
			t.box.style.translate = `${stepTo(i, dx < 0 ? 1 : -1, items.length) < 0 ? dx / 4 : dx}px 0`;
		});
		V.body.addEventListener('pointerup', (e) => {
			if (!t || e.pointerId !== t.id) return;
			const was = t; t = null; if (!was.go) return;
			const d = swiped(e.clientX - was.x, e.clientY - was.y, e.timeStamp - was.lt > 100 ? 0 : was.v);
			if (d && stepTo(i, d, items.length) >= 0) step(d); else settle(was.box);
		});
		V.body.addEventListener('pointercancel', drop);
		// two fingers on a trackpad: one step per stroke
		const ws = wheelStroke(); let fired = false;
		V.body.addEventListener('wheel', (e) => {
			if (e.ctrlKey || e.metaKey || !free()) return;
			if (ws.fresh(e.timeStamp)) fired = false; ws.add(e, 1);
			if (Math.abs(e.deltaX * wheelK(e)) < Math.abs(e.deltaY * wheelK(e))) return;
			e.preventDefault(); if (!fired && along(Math.abs(ws.x), ws.y, 90, 1.5)) { fired = true; step(ws.x > 0 ? 1 : -1); }
		}, { passive: false });
	}
	return { opened, wire, on, step, closed: () => { items = []; i = -1; },
		head: () => (many() ? [h('span', { class: 'pcount', 'aria-live': 'polite' }, `${i + 1} of ${items.length}`)] : []),
		dress: (box) => { if (many()) box.append(side(-1), side(1)); return box; } };
}
