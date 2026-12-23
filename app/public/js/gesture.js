// Shared gesture primitives (2026-12-10, design audit #25: "gesture code lives in several copies with their own numbers"). Pure helpers:
// nothing here registers a listener or touches the page at load; every gesture keeps its own listeners, thresholds and look, and passes
// its own numbers in. Where two copies use the same idea they share the NAME here; where one deliberately differs (Ben's "less throw" for
// swipe-to-send, the sidebar row's own flick rule) it keeps its number as an explicit option or stays out. Docs: docs/features/sidebar-and-keyboard.md.
export const GAP_MS = 250;        // trackpad: events further apart than this start a new gesture (the edge/files swipe in app.js; swipeClose uses 200, passed in)
export const WHEEL_IDLE_MS = 140; // trackpad: no wheel event for this long = fingers lifted, momentum over (swipe-away, swipeClose; the row swipe passes 160)
export const FLICK_WINDOW_MS = 100; // a flick is the speed over the last 100 ms of a stroke

/* Places whose touches are theirs, never the sidebar's swipe (Ben, 2026-12-07, task board: "the edge swipe that opens the sidebar fires
   when I tap or swipe away a notification toast, or drag the floating or moved Desktop window"): the toasts, top and bottom (swipe right, left or down to dismiss; #toast since 2026-12-18),
   the chat's desktop (its bar drags, its grips resize, its picture is the remote screen), the file viewer (its own swipe right closes
   it), any dialog, and controls that take a drag or text (fields, editors, sliders, resize grips). Toasts and the desktop's bar move on
   pointer events, which never stop the document's touch events, so the sidebar has to ask. data-own-swipe opts anything else out. */
export const OWN_SWIPE = '#notices, #toast, #deskdock, .viewer, [role=dialog], [role=alertdialog], input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=slider], [role=separator], [data-own-swipe]';
export const ownsSwipe = (t) => Boolean((t?.nodeType === 1 ? t : t?.parentElement)?.closest?.(OWN_SWIPE));

// Reduce Motion: a gesture still tracks the finger, but goes or springs back at once
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// the text-selection guard: is there a selection (not just a caret) inside el? A drag over one is the user selecting, never a swipe
export const selectionIn = (el) => { const s = getSelection(); return Boolean(s && !s.isCollapsed && s.rangeCount && el.contains(s.getRangeAt(0).commonAncestorContainer)); };
// is something under the finger (el or a parent) a thing a leftward swipe would scroll: a field, a slider, a chip row, or a wide code block or
// table not yet at its end (the sidebar's swipe and the files pane's in app.js, the wide layout's files swipe in js/viewer-split.js)
export const leftScrollable = (el) => { for (; el && el !== document.body; el = el.parentElement) { if (el.matches?.('input, textarea, input[type=range], .thumbs, .chips, .tasks')) return true; if (el.scrollWidth > el.clientWidth + 1 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; } return false; };
// is `main` clearly the stroke's direction: past `min` px and `ratio` times the other axis (strict, as every copy wrote it). main is signed toward the wanted way.
export const along = (main, cross, min, ratio) => main > min && main > Math.abs(cross) * ratio;

/* The last ~100 ms of a stroke, for a flick: push(v, t, x) with v the position along the stroke's axis (px), t the event's own timeStamp, x an
   optional cross-axis offset the caller reads back from last. speed(tRelease) is px/ms over the window, timed to the release so a finger that
   stopped before lifting is no flick. */
export class Trail {
	constructor(v, t, x = 0) { this.p = [{ v, t, x }]; }
	push(v, t, x = 0) { const p = this.p; p.push({ v, t, x }); while (p.length > 2 && t - p[0].t > FLICK_WINDOW_MS) p.shift(); }
	restart(t) { this.p[0].t = t; } // a flick's time may start when the finger starts moving, not when it landed
	get moved() { return this.p.length > 1; }
	get last() { return this.p[this.p.length - 1]; }
	speed(tRelease) { const a = this.p[0], z = this.last; return (z.v - a.v) / Math.max(Math.max(tRelease, z.t) - a.t, 1); }
}

/* A swipe-up-to-send stroke (the message bar in app.js, the quick-thought boxes in core.js swipeUpSend: the same rule, Ben 2026-11-28 / 11-30).
   The caller decides whether a stroke may start (focus, text, selection) and calls begin(e); then move(e) per touchmove, release(e) per touchend,
   cancel() otherwise, and paints from what they return. Options (each caller's own numbers, the chat bar's "less throw" tuning today):
   line px for armed, slop px before it decides, restMs (a finger resting this long first is a long-press), flick px and flickV px/ms. */
export function upStroke({ line, slop, restMs, flick, flickV }) {
	let g = null;
	return {
		get active() { return g !== null; },
		begin(e) { const t = e.touches[0]; g = { x0: t.clientX, y0: t.clientY, t0: e.timeStamp, on: false, armed: false, trail: new Trail(0, e.timeStamp) }; }, // times are the events' own (a busy page does not slow a flick down)
		cancel() { g = null; },
		// -> undefined (nothing to paint), { end: true } (a second finger: give up), or { up, armed } (ours: paint the lift)
		move(e) {
			if (!g) return;
			if (e.touches.length !== 1) { g = null; return { end: true }; }
			const t = e.touches[0], up = g.y0 - t.clientY, dx = Math.abs(t.clientX - g.x0);
			if (!g.on) {
				if (Math.max(Math.abs(up), dx) < slop) return; // still within a tap's wobble
				if (e.timeStamp - g.t0 > restMs || up < slop || up < dx * 2) { g = null; return; } // a long-press, or not an upward stroke: not ours
				g.on = true;
			}
			if (e.cancelable) e.preventDefault(); // ours now: no page scroll, no selection under it
			g.armed = up >= line && up >= dx * 2;
			g.trail.push(up, e.timeStamp, dx);
			return { up, armed: g.armed };
		},
		// -> null (no stroke), or { on, go }: go = past the line, or a quick flick (flick px up and still moving up at flickV px/ms when it lifts)
		release(e) {
			const s = g; g = null; if (!s) return null;
			const z = s.trail.last, quick = s.on && s.trail.moved && z.v >= flick && z.v >= z.x * 2 && s.trail.speed(e.timeStamp) >= flickV;
			return { on: s.on, go: s.on && (s.armed || quick) };
		},
	};
}

/* A trackpad gesture's running sums: events less than `gap` ms apart are one gesture (momentum included). fresh(now) says a new one began and
   zeroes the sums; add(e, page) sums deltaX and |deltaY| in pixels (lines are 16 px, pages `page` px, as the browsers report deltaMode). The caller
   ignores ctrl (pinch) and meta itself, and owns what a gesture means. `now` is Date.now() unless the caller passes an event's timeStamp. */
export function wheelStroke(gap = GAP_MS) {
	let t = -1e9;
	const w = {
		x: 0, y: 0,
		fresh(now = Date.now()) { const f = now - t > gap; if (f) { w.x = 0; w.y = 0; } t = now; return f; },
		add(e, page = 1) { const k = wheelK(e, page); w.x += e.deltaX * k; w.y += Math.abs(e.deltaY * k); },
	};
	return w;
}
// pixels per wheel unit: lines (Firefox) are 16 px; a page is `page` px where a caller cares (app.js), else 1 as the other copies had it
export const wheelK = (e, page = 1) => (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? page : 1);

// ↓ mid-coast (2026-12-23): WebKit and Android Chrome drop the click of a tap that stops a flick's coast, so a still touch runs `run` on
// touchend (its click deduped); stopCoast() halts the coast with one frame of .coast-stop. Why and tests: docs/features/transcript-and-motion.md.
const COAST_SLOP_PX = 10, COAST_DEDUPE_MS = 800;

export function initCoastTap({ el, run, slop = COAST_SLOP_PX }) {
	let t0 = null, ranAt = -1e9; const P = { passive: true };
	el.addEventListener('touchstart', (e) => { const t = e.touches.length === 1 ? e.touches[0] : null; t0 = t ? { x: t.clientX, y: t.clientY } : null; }, P);
	el.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (t0 && t && Math.hypot(t.clientX - t0.x, t.clientY - t0.y) > slop) t0 = null; }, P);
	el.addEventListener('touchcancel', () => { t0 = null; }, P);
	el.addEventListener('touchend', (e) => {
		const tap = t0 && !e.touches.length; t0 = null;
		if (!tap || el.disabled || el.hidden) return;
		if (e.cancelable) e.preventDefault();
		ranAt = performance.now(); run({ touch: true });
	}, { passive: false });
	el.addEventListener('click', () => { if (performance.now() - ranAt < COAST_DEDUPE_MS) return; run({ touch: false }); });
}

export function stopCoast(sc, then) {
	sc.classList.add('coast-stop');
	requestAnimationFrame(() => { sc.classList.remove('coast-stop'); then?.(); });
}
