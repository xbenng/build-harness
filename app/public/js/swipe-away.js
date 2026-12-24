// Swipe a toast away (swipeAway) and a sheet or the viewer (swipeClose): the rules, from these comments, are in
// docs/features/sidebar-and-keyboard.md "js/swipe-away.js". No state at load: everything lives on the element it wires.
import { reduceMotion as reduce, selectionIn, along, wheelK, wheelStroke, WHEEL_IDLE_MS, followTouch } from './gesture.js'; // relative: core.js imports this in Node unit tests
const START = 10, FLICK = 0.5, RATIO = 1.2; // px before a drag counts; px/ms that dismisses at any distance past 30 px (20 down); axis ratio

export function swipeAway(el, onGone) {
	let p = null, ax = null, x = 0, y = 0, gone = false, swallow = false, wheelT = 0, w = 320, hh = 80, backT = 0, flingOff = null; // ax: 'x' or 'y', the axis this gesture took; flingOff: cancels a fling's pending onGone (the reset)
	const grab = (a) => { ax = a; w = el.offsetWidth || 320; hh = el.offsetHeight || 80; clearTimeout(backT); el.classList.remove('swipeback'); el.classList.add('swiping'); }; // sizes once per gesture; a re-grab mid spring-back follows at once
	const draw = (dx, dy) => {
		x = dx; y = dy;
		el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
		const k = ax === 'y' ? Math.max(dy, 0) / (hh * 2.5) : Math.abs(dx) / (w * 1.4);
		el.style.opacity = k ? String(Math.max(0.35, 1 - k)) : '';
	};
	const settle = (cls) => { el.classList.remove('swiping'); if (cls) el.classList.add(cls); };
	const downAt = () => Math.max(48, hh * 0.6); // how far down counts as away
	const away = (v) => (ax === 'y' ? y > downAt() || (y > 20 && v > FLICK) : Math.abs(x) > w * 0.35 || (Math.abs(x) > 30 && v * Math.sign(x) > FLICK)); // v signed along the axis
	function fling() {
		if (gone) return; gone = true;
		if (reduce()) { settle(); onGone(); return; } // Reduce Motion: it goes where the finger left it, no fly-off (app.css zeroes transitions there anyway)
		settle('swiped');
		const off = () => { clearTimeout(t); el.removeEventListener('transitionend', end); flingOff = null; };
		const end = (e) => { if (e?.target && e.target !== el) return; off(); onGone(); }; // a child's transition is not this one
		el.addEventListener('transitionend', end); const t = setTimeout(end, 320); flingOff = off; // transitionend never comes if nothing animates
		const top = ax === 'y' ? el.getBoundingClientRect().top - y : 0; // its resting top (the rect includes the drag) // the bottom toast goes all the way off the screen; a top notice drops and fades
		el.style.transform = ax === 'y' ? `translate(0px, ${Math.max(hh * 1.5 + 48, top > innerHeight / 2 ? innerHeight - top + 8 : 0)}px)` : `translate(${(x < 0 ? -1 : 1) * (w + 48)}px, 0px)`; el.style.opacity = '0'; // off the way it was going
	}
	function back() {
		settle(reduce() ? null : 'swipeback'); draw(0, 0);
		clearTimeout(backT); backT = setTimeout(() => el.classList.remove('swipeback'), 260);
	}

	el.addEventListener('pointerdown', (e) => {
		if (gone || p?.on || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return; // a new press replaces a non-swipe drag whose release landed off the card (it never came here)
		p = { id: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, sel: selectionIn(el), t: e.timeStamp, l: 0, v: 0 };
	});
	el.addEventListener('pointermove', (e) => {
		if (!p || e.pointerId !== p.id) return;
		const dx = e.clientX - p.x0, dy = e.clientY - p.y0;
		if (!p.on) {
			if (Math.abs(dx) < START && Math.abs(dy) < START) return;
			if (p.off) return;
			const a = Math.abs(dx) > Math.abs(dy) * RATIO ? 'x' : dy > Math.abs(dx) * RATIO ? 'y' : null; // sideways either way, or down
			if (p.sel || !a) { p.off = true; return; } // not a swipe: selecting, upward or diagonal (still no tap: see up)
			p.on = true; grab(a); p.l = a === 'x' ? dx : dy;
			try { el.setPointerCapture(p.id); } catch {}
			getSelection()?.removeAllRanges(); // a mouse drag over the card's text began a selection: the swipe replaces it
		}
		const pos = ax === 'x' ? dx : dy, dt = e.timeStamp - p.t;
		if (dt > 0) { p.v = (pos - p.l) / dt; p.t = e.timeStamp; p.l = pos; }
		if (ax === 'x') draw(dx, 0); else draw(0, dy > 0 ? dy : dy / 4); // down: a little give upward, no more
		e.preventDefault();
	});
	const up = (e) => {
		if (!p || e.pointerId !== p.id) return;
		const was = p; p = null;
		if (!was.on && !was.off) return; // a tap: its click opens the chat
		swallow = true; setTimeout(() => (swallow = false), 0); // the click a drag's release makes is not a tap
		if (!was.on) return;
		const v = e.timeStamp - was.t > 100 ? 0 : was.v; // held still before letting go: no flick
		if (e.type !== 'pointercancel' && away(v)) fling(); else back();
	};
	el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
	// a touch swipe that is the card's claims its touch moves too: pointermove's preventDefault does not, so the browser took the stroke for a
	// scroll with momentum and swallowed the next tap as the one that stops it (a tap on the next toast did nothing; 2026-12-07)
	el.addEventListener('touchmove', (e) => { if (p?.on && e.cancelable) e.preventDefault(); }, { passive: false });
	el.addEventListener('lostpointercapture', (e) => { if (e.target === el && p?.on && e.pointerId === p.id) up({ type: 'pointercancel', pointerId: e.pointerId, timeStamp: e.timeStamp }); }); // the card's own capture lost with no cancel: spring back, never stay mid-drag (a child losing its implicit touch capture to the card bubbles here too)
	el.addEventListener('click', (e) => { if (swallow || gone) { e.preventDefault(); e.stopPropagation(); } }, true);
	// a two-finger trackpad swipe. Once it starts on the card, the window hands it the rest of the gesture: the card slides out from under
	// the pointer, and later wheel events would land on whatever is behind it. Idle for 140 ms = the fingers lifted (and momentum ended).
	let wheeling = false; const ws = wheelStroke(200); // a pull down only from a wheel gesture that STARTS on the card (200 ms quiet first), as swipeClose:
	// a page scroll or its momentum that drifts onto the card is never taken for fingers going down
	const stray = (e) => { if (!el.contains(e.target)) wheel(e); };
	const wheelEnd = () => { wheeling = false; removeEventListener('wheel', stray, { capture: true }); };
	function wheel(e) {
		if (gone) { if (wheeling) e.preventDefault(); return; } // the gesture's momentum tail after a fling: still not the browser's back swipe
		if (p) return;
		const fresh = ws.fresh(e.timeStamp);
		if (!wheeling) {
			if (e.ctrlKey || e.metaKey) return; // a pinch
			const adx = Math.abs(e.deltaX), ady = Math.abs(e.deltaY);
			const a = adx > ady ? 'x' : fresh && e.deltaY < 0 && !e.deltaMode && ady < 40 ? 'y' : null; // down: fingers down on a trackpad, a fresh gesture, never a mouse wheel
			if (!a) return; // a scroll the other way is not ours
			e.preventDefault(); // and not the browser's swipe-to-go-back either
			wheeling = true; addEventListener('wheel', stray, { capture: true, passive: false }); grab(a);
		} else e.preventDefault();
		const k = wheelK(e);
		if (ax === 'x') draw(x - e.deltaX * k, 0); else { const dy = y - e.deltaY * k; draw(0, Math.max(dy, -16)); }
		clearTimeout(wheelT);
		if (ax === 'x' ? Math.abs(x) > w * 0.6 : y > downAt() * 2) { fling(); wheelT = setTimeout(wheelEnd, 500); return; } // keep swallowing the momentum for a moment
		wheelT = setTimeout(() => { wheelEnd(); if (away(0)) fling(); else back(); }, WHEEL_IDLE_MS);
	}
	el.addEventListener('wheel', wheel, { passive: false });
	// for an element shown again after it went (the bottom toast, js/core.js): back in place, swipeable again
	return () => { flingOff?.(); clearTimeout(backT); clearTimeout(wheelT); if (wheeling) wheelEnd(); gone = false; p = null; ax = null; x = 0; y = 0; el.classList.remove('swiping', 'swiped', 'swipeback'); el.style.transform = ''; el.style.opacity = ''; };
}

// swipeClose(el, o): swipe a sheet, dialog or the file viewer away; o's hooks and the rules: docs/features/sidebar-and-keyboard.md "js/swipe-away.js".
const within = (t, el, f) => { for (let n = t?.nodeType === 1 ? t : t?.parentElement; n; n = n.parentElement) { if (f(n)) return true; if (n === el) break; } return false; };
const SLIDER = '[role=slider], input[type=range]'; // controls that take a sideways drag
export const atTop = (t, el) => !within(t, el, (n) => n.scrollTop > 0);
const sideways = (t, el) => within(t, el, (n) => n.scrollLeft > 0);
export function swipeClose(el, o) {
	let mode = null, d = 0, v = 0, base = 0, lastP = 0, lastT = 0, animT = 0; // animT: the spring-back or slide-out under way (one at a time)
	const put = (px) => { d = Math.max(0, px); el.style.translate = mode === 'right' ? `${d}px 0` : `0 ${d}px`; };
	const grab = (m, from) => { clearTimeout(animT); mode = m; base = lastP = from; d = 0; v = 0; el.style.transition = 'none'; o.moving?.(true); };
	function finish(go) {
		const m = mode; mode = null; o.moving?.(false); if (!m) return;
		clearTimeout(animT);
		if (!go) { el.style.transition = reduce() ? 'none' : 'translate .18s ease-out'; el.style.translate = ''; animT = setTimeout(() => { el.style.transition = ''; }, 200); return; }
		const gen = o.gen?.();
		el.style.transition = reduce() ? 'none' : 'translate .18s ease-in, opacity .18s ease-in';
		el.style.translate = m === 'right' ? '110% 0' : '0 110%'; el.style.opacity = '0';
		animT = setTimeout(() => { if (o.gen?.() === gen) o.close(); clean(); }, reduce() ? 0 : 190);
	}
	function clean() { clearTimeout(animT); el.style.transition = 'none'; el.style.translate = ''; el.style.opacity = ''; requestAnimationFrame(() => { if (!mode) el.style.transition = ''; }); }
	// touch
	let tx = null, ty = 0, t0 = 0, lastY = 0, rightOk = false, side = false, quick = false, slide = false;
	el.addEventListener('touchstart', (e) => {
		if (mode) finish(false); // a second finger mid-swipe (a pinch): back into place
		tx = null;
		if (e.touches.length !== 1 || !o.on(e)) return;
		const t = e.touches[0]; tx = t.clientX; ty = lastY = t.clientY; t0 = lastT = e.timeStamp; side = false;
		rightOk = Boolean(o.right?.(e.target)) && !sideways(e.target, el); quick = Boolean(o.quick?.(e.target));
		slide = Boolean(e.target.closest?.(SLIDER)); // a slider (the model sheet's effort): its own rule in touchmove
		followTouch(e, tmove, end); lostWatch();
	}, { passive: true });
	// a lift never heard (iOS took the touch for a system gesture): the next touch elsewhere with no other finger down (a palm or the other
	// hand while the swiping finger is still on is not), the page hidden, or the window losing focus to another app (not to a frame inside
	// it: document.hasFocus() stays true) springs it back. Wired at the first touch, never at load
	let watching = false;
	const lostWatch = () => {
		if (watching) return; watching = true;
		const lost = (e) => { if (!mode || wheeling || tx == null) return; if (e.type === 'touchstart' && (el.contains(e.target) || e.touches.length > 1)) return; if (e.type === 'blur' && document.hasFocus()) return; if (e.type === 'visibilitychange' && !document.hidden) return; tx = null; finish(false); };
		document.addEventListener('touchstart', lost, { capture: true, passive: true }); addEventListener('blur', lost); addEventListener('pagehide', lost); document.addEventListener('visibilitychange', lost);
	};
	const tmove = (e) => {
		if (tx == null || side) return;
		const t = e.touches[0];
		if (!mode && slide) { // on a slider, the slider's own rule (js/chat-sheets.js, audit DPGE-1): after 8 px, mostly sideways is the slider's; vertical is a scroll, or a pull down once at the top
			const dx = t.clientX - tx, dy = t.clientY - ty;
			if (Math.hypot(dx, dy) < 8) { lastY = t.clientY; lastT = e.timeStamp; return; }
			if (Math.abs(dx) >= Math.abs(dy)) { side = true; return; } // sideways: the slider's
			if (!(t.clientY > lastY && o.down?.(e.target))) { lastY = t.clientY; lastT = e.timeStamp; return; } // a scroll: it may still turn into a pull at the top
			grab('down', lastY);
		}
		if (!mode) {
			const dx = t.clientX - tx, dy = t.clientY - ty;
			if (quick && e.timeStamp - t0 > 350) { tx = null; return; } // not started within 350 ms: a held press, iOS selecting text
			if (Math.abs(dy) > 12) rightOk = false; // a vertical scroll began: no swipe right in this touch
			if (rightOk && along(dx, dy, 14, 1.5)) grab('right', tx);
			else if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2 && !(rightOk && dx > 0)) { side = true; return; } // sideways: the browser's. Not a right sweep still
			// on its way to 14 px: iOS reports every pixel, and a finger's slow start used to land here at 11-14 px and never close (Ben, 12-23)
			else if (t.clientY > lastY && !(rightOk && dx > Math.abs(dy)) && o.down?.(e.target)) grab('down', lastY); // not a right sweep drifting down a pixel
			else { lastY = t.clientY; lastT = e.timeStamp; return; }
		}
		if (e.cancelable) e.preventDefault();
		const p = mode === 'right' ? t.clientX : t.clientY, dt = e.timeStamp - lastT;
		if (dt > 0) v = (p - lastP) / dt; lastP = p; lastT = e.timeStamp; // px/ms, latest movement only
		put(p - base);
	};
	el.addEventListener('touchmove', tmove, { passive: false });
	const end = (e) => {
		if (tx == null) return; tx = null;
		if (mode && !wheeling) finish(e.type === 'touchend' && (d > 90 || (v > 0.5 && d > 20 && e.timeStamp - lastT < 100)));
	};
	el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
	// a second finger, seen in the capture phase: a table's pinch inside (js/table-tools.js) stops its touches from bubbling here, and the
	// finger left down after it used to carry the old stroke on (a jump that closed the viewer)
	el.addEventListener('touchstart', (e) => { if (e.touches.length > 1) { tx = null; if (mode && !wheeling) finish(false); } }, { capture: true, passive: true });
	// mouse (design guide 2026-12-08, Ben: "gestures should also work in desktop"): a drag that starts in the top 56 px (the grabber and the
	// title; lower down a mouse drag selects text) pulls el down, or right where o.right allows; a finger's thresholds and flick decide.
	let mp = null, clickOff = false;
	el.addEventListener('pointerdown', (e) => {
		if (e.pointerType !== 'mouse' || e.button !== 0 || mode || !o.on(e) || e.target.closest?.('input, textarea, select, button, a, [contenteditable="true"], ' + SLIDER)) return;
		if (e.clientY - el.getBoundingClientRect().top > 56 || [...e.target.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return; // on text: a drag selects it
		mp = { id: e.pointerId, x0: e.clientX, y0: e.clientY, right: Boolean(o.right?.(e.target)) && !sideways(e.target, el), down: Boolean(o.down?.(e.target)) }; lastT = e.timeStamp;
	});
	el.addEventListener('pointermove', (e) => {
		if (!mp || e.pointerId !== mp.id) return;
		if (!e.buttons) { mp = null; return; } // released outside el: no drag with no button held
		if (!mode) {
			const dx = e.clientX - mp.x0, dy = e.clientY - mp.y0;
			if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
			if (mp.down && along(dy, dx, 0, 1.2)) grab('down', mp.y0);
			else if (mp.right && along(dx, dy, 0, 1.5)) grab('right', mp.x0);
			else { mp = null; return; }
			try { el.setPointerCapture(e.pointerId); } catch {}
			getSelection()?.removeAllRanges(); mp.drag = true;
		}
		const pos = mode === 'right' ? e.clientX : e.clientY, dt = e.timeStamp - lastT;
		if (dt > 0) v = (pos - lastP) / dt; lastP = pos; lastT = e.timeStamp;
		put(pos - base); e.preventDefault();
	});
	const mup = (e) => {
		if (!mp || e.pointerId !== mp.id) return;
		const was = mp; mp = null; if (!was.drag || !mode) return;
		clickOff = true; setTimeout(() => (clickOff = false), 0); // the click a drag's release makes is not a tap
		finish(e.type === 'pointerup' && (d > 90 || (v > 0.5 && d > 20 && e.timeStamp - lastT < 100)));
	};
	el.addEventListener('pointerup', mup); el.addEventListener('pointercancel', mup);
	el.addEventListener('click', (e) => { if (clickOff) { e.preventDefault(); e.stopPropagation(); } }, true);
	// trackpad
	const ws = wheelStroke(200); let wFresh = true, wheeling = false, wT = 0, tail = false;
	const swallow = (e) => { if (!tail && !wheeling) return; e.preventDefault(); if (tail) { clearTimeout(wT); wT = setTimeout(unswallow, 200); } }; // the tail lasts as long as its momentum
	const unswallow = () => { tail = false; removeEventListener('wheel', swallow, { capture: true }); };
	const idle = () => { clearTimeout(wT); wT = setTimeout(() => { wheeling = false; const go = d > 90; finish(go); if (go) { tail = true; wT = setTimeout(unswallow, 200); } else unswallow(); }, WHEEL_IDLE_MS); };
	el.addEventListener('wheel', (e) => {
		if (ws.fresh(e.timeStamp)) wFresh = true; // 200 ms with no wheel events: a new gesture
		if (wheeling) { e.preventDefault(); put(d + (mode === 'right' ? -e.deltaX : -e.deltaY)); if (d > 220) { clearTimeout(wT); wheeling = false; finish(true); tail = true; wT = setTimeout(unswallow, 200); } else idle(); return; }
		if (!wFresh || tx != null || mode) return;
		if (!e.deltaX && !e.deltaY) return; // no direction yet: the next event decides
		wFresh = false; // one decision per gesture
		const ax = Math.abs(e.deltaX), ay = Math.abs(e.deltaY);
		if (e.ctrlKey || e.metaKey || e.deltaMode || Math.max(ax, ay) >= 40 || !o.on(e)) return;
		let m = null;
		if (ax > ay && e.deltaX < 0 && o.right?.(e.target) && !sideways(e.target, el)) m = 'right'; // fingers to the right (natural scrolling)
		else if (ay > ax && e.deltaY < 0 && o.down?.(e.target)) m = 'down'; // scrolling up past the top
		if (!m) return;
		e.preventDefault(); wheeling = true; addEventListener('wheel', swallow, { capture: true, passive: false });
		grab(m, 0); put(m === 'right' ? -e.deltaX : -e.deltaY); idle();
	}, { passive: false });
	// for the caller's open: a slide-out still under way from the last close must not carry over into the new opening
	return () => { if (mode) { mode = null; o.moving?.(false); } clearTimeout(wT); wheeling = false; unswallow(); clean(); };
}
