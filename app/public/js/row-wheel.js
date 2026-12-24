// Swipe right to archive with a trackpad (Ben, 2026-12-04: "make swipe right archive on desktop as well"; the mouse drag is in
// sidebar.js's row gestures). A two-finger swipe to the right over a row arrives as horizontal wheel events (fingers to the right
// = deltaX below 0 with natural scrolling); it slides the row like a finger does, and the end of the stroke (no wheel event for
// 160 ms, momentum included) counts like a finger's release: past the line, the first swipe arms the row (ARM_MS) and the second
// archives it. The same classes and words as the touch swipe (.sw, .past, .armed, the .under text), the same S.armId / S.armAt.
// Known limit: with natural scrolling turned off (macOS), fingers to the right report deltaX above 0 and do not start a swipe.
import { wheelK, GAP_MS } from '/js/gesture.js';
const IDLE_MS = 160; // this swipe's own idle gap (swipe-away and swipeClose use gesture.js WHEEL_IDLE_MS, 140)
export function initRowWheel({ S, RG, ARM_MS, list, archive, toast, paintSessions }) {
	let W = null, quiet = 0;
	const isArmed = (s) => S.armId === s.id && Date.now() - (S.armAt || 0) < ARM_MS;
	const line = (w) => Math.max(70, Math.min(110, (w || 300) / 3)); // the touch swipe's own threshold (sidebar.js past())
	function draw() {
		const T = line(W.w), x = W.dx <= T ? Math.max(0, W.dx) : T + (W.dx - T) * 0.4; // a little give past the line
		W.row.style.transform = `translateX(${x}px)`;
		const on = W.dx >= T, armed = isArmed(W.s);
		W.wrap.classList.toggle('past', on);
		if (W.under) W.under.textContent = on ? (armed ? 'Release to archive' : 'Release, then swipe again') : armed ? 'Swipe to archive' : 'Swipe again to archive';
	}
	function done(tok) {
		if (tok !== RG.tok) return; // a touch or mouse gesture began since: the lock is its now (sidebar.js rgDone keeps the same rule)
		RG.on = null; RG.lock = false;
		if (RG.repaint) { RG.repaint = false; paintSessions(); }
	}
	function end() {
		const g = W; W = null; if (!g) return;
		const counted = g.dx >= line(g.w), armed = isArmed(g.s);
		window.__rwLast = { dx: Math.round(g.dx), counted, armed, id: g.s.id }; // read by the tests, like the touch swipe's __rgLast
		RG.swallow = Date.now() + 300; // a click straight after the stroke does not open the chat
		g.wrap.classList.remove('past');
		g.row.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
		if (counted && armed) { S.armId = null; g.row.style.transform = 'translateX(100%)'; setTimeout(() => { done(g.tok); archive(g.s); }, 170); return; }
		g.row.style.transform = '';
		if (counted) {
			S.armId = g.s.id; S.armAt = Date.now();
			for (const w of document.querySelectorAll('.srow-wrap.armed')) w.classList.remove('armed');
			g.wrap.classList.add('armed'); toast('Swipe right again to archive');
			setTimeout(() => { if (!isArmed(g.s)) g.wrap.classList.remove('armed'); }, ARM_MS + 100);
		}
		setTimeout(() => { g.row.style.transition = ''; if (!g.row.style.transform) g.wrap.classList.remove('sw'); }, 220);
		done(g.tok);
	}
	list.addEventListener('wheel', (e) => {
		if (e.shiftKey || e.ctrlKey) return; // shift + wheel (a mouse's sideways scroll) and pinch zoom are not swipes
		if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) { // up or down: the list scrolls, and a stroke under way ends; a few pixels of jitter in a swipe do not end it
			if (W && Math.abs(e.deltaY) <= 8) { e.preventDefault(); clearTimeout(quiet); quiet = setTimeout(end, IDLE_MS); return; }
			if (W) { clearTimeout(quiet); end(); }
			return;
		}
		const row = e.target.closest?.('.srow'), s = row?._s;
		if (!W) {
			const busy = RG.on && performance.now() - (RG.at || 0) < 15000; // another gesture under way (a stale RG.on does not count)
			if (!s || s.archivedRow || Date.now() - RG.side < GAP_MS || (busy && RG.on !== s.id) || e.deltaX >= 0) return; // only a swipe to the right starts one
			const wrap = row.parentElement;
			W = { s, row, wrap, under: wrap.querySelector('.under:not(.pin)'), dx: 0, w: row.getBoundingClientRect().width, tok: ++RG.tok };
			RG.on = s.id; RG.lock = true; wrap.classList.add('sw'); row.style.transition = 'none';
		}
		RG.at = performance.now(); // paintSessions holds repaints while a gesture is fresh (RG.at within 15 s): keep it fresh
		e.preventDefault(); // no page-back swipe, no sideways scroll
		const px = e.deltaX * wheelK(e); // lines (Firefox) to pixels
		W.dx = Math.max(0, W.dx - px); draw();
		clearTimeout(quiet); quiet = setTimeout(end, IDLE_MS);
	}, { passive: false });
	return { end };
}
