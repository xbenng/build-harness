// A desktop with far more pixels than the screen (a Mac's displays side by side: 4222x3176), drawn at the size it is SHOWN at. Ben on his
// iPad, 2026-12-24: "The VNC page keeps reloading as I'm controlling the desktop", "it hangs and jitters". noVNC copies every small update
// (80 a second) to a visible canvas of the desktop's full size, so each one had the browser present 54 MB again, until iOS ended the page.
// Here noVNC's hidden canvas keeps every pixel; the visible one is only as big as the screen needs and is drawn at most once per frame. A
// zoomed view gets a second canvas over the screen with just the part in view, at full detail. noVNC maps the pointer by the canvas's CSS
// size and its own scale, both untouched. A view of up to BIG pixels (a smaller
// desktop, or Actual size in a window of that size) keeps noVNC's own drawing.
export const BIG = 3_500_000;
const TOUCH_MAX = 6_000_000; // no phone or tablet screen has more pixels
// the visible canvas for a w x h view shown at `scale` CSS px per desktop px
export function shownSize(w, h, scale, dpr, touch) {
	const k = Math.min(1, (scale > 0 ? scale : 1) * (dpr || 1), touch ? Math.sqrt(TOUCH_MAX / (w * h)) : 1);
	return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
/* where desktop rectangle r = {l,t,r,b} lands on a canvas of cw x ch px, at kx, ky canvas px per desktop px with desktop pixel (ox, oy) at its
   corner: `clip` in whole canvas pixels, and a slightly larger `src` -> `dst` to draw through it (scaling blends neighbours, so a tight one
   would leave a seam round every update). null = none of it shows. */
export function place(r, { kx, ky, ox, oy, cw, ch, sw, sh }) {
	const x0 = Math.max(0, Math.floor((r.l - ox) * kx) - 1), y0 = Math.max(0, Math.floor((r.t - oy) * ky) - 1);
	const x1 = Math.min(cw, Math.ceil((r.r - ox) * kx) + 1), y1 = Math.min(ch, Math.ceil((r.b - oy) * ky) + 1);
	if (!(x1 > x0 && y1 > y0)) return null;
	const l = Math.max(0, (x0 - 4) / kx + ox), t = Math.max(0, (y0 - 4) / ky + oy), rr = Math.min(sw, (x1 + 4) / kx + ox), b = Math.min(sh, (y1 + 4) / ky + oy);
	if (!(rr > l && b > t)) return null;
	return { clip: [x0, y0, x1 - x0, y1 - y0], src: [l, t, rr - l, b - t], dst: [(l - ox) * kx, (t - oy) * ky, (rr - l) * kx, (b - t) * ky] };
}
function paint(ctx, from, p, clear) {
	ctx.save(); ctx.beginPath(); ctx.rect(...p.clip); ctx.clip();
	if (clear) ctx.clearRect(...p.clip);
	ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
	ctx.drawImage(from, ...p.src, ...p.dst); ctx.restore();
}

export function initBigView({ screen, touch, zoomed }) {
	let cur = null; // the stream being shown: { view() }
	const dpr = () => window.devicePixelRatio || 1;
	function attach(rfb) {
		leave();
		const dp = rfb._display, flip = dp.flip, rescale = dp._rescale; // noVNC keeps these private; vendored, so they change only with it
		let raf = 0, off = false, detail = null, seen = '';
		// noVNC fits the picture to its container's on-screen box, which the zoom scales: a resize (a keyboard opening) or a reconnect while zoomed
		// made it bigger by the zoom once more. The unzoomed box instead, for every desktop
		const box = rfb._screenSize;
		rfb._screenSize = function () { const el = rfb._screen; return el.style.transform ? { w: el.offsetWidth, h: el.offsetHeight } : box.call(rfb); };
		const big = () => dp._viewportLoc.w * dp._viewportLoc.h > BIG;
		const later = () => { if (!raf && !off) raf = requestAnimationFrame(draw); };
		const detailOff = () => { if (!detail) return; detail.width = detail.height = 1; detail.remove(); detail = null; seen = ''; }; // 1x1: the memory goes now, not at the next collection
		dp.flip = function (fromQueue) {
			if (off) return;
			if (!big()) return flip.call(dp, fromQueue);
			if (dp._renderQ.length !== 0 && !fromQueue) return dp._renderQPush({ type: 'flip' });
			later(); // the damage adds up in dp._damageBounds meanwhile
		};
		dp._rescale = function (f) { rescale.call(dp, f); if (big() || detail) later(); };
		function draw() {
			raf = 0; if (off) return;
			if (!big()) { detailOff(); return flip.call(dp, true); }
			if (!(dp._scale > 0)) return; // no room on screen yet (a hidden frame): the damage waits for the next _rescale
			const vp = dp._viewportLoc, cv = dp._target, from = dp._backbuffer, d = dp._damageBounds;
			const want = shownSize(vp.w, vp.h, dp._scale, dpr(), touch);
			let r = { l: Math.max(d.left, vp.x), t: Math.max(d.top, vp.y), r: Math.min(d.right, vp.x + vp.w), b: Math.min(d.bottom, vp.y + vp.h) };
			d.left = d.top = 65535; d.right = d.bottom = 0;
			const all = { l: vp.x, t: vp.y, r: vp.x + vp.w, b: vp.y + vp.h };
			if (cv.width !== want.w || cv.height !== want.h) { cv.width = want.w; cv.height = want.h; r = all; }
			const some = r.r > r.l && r.b > r.t;
			if (some) { const p = place(r, { kx: cv.width / vp.w, ky: cv.height / vp.h, ox: vp.x, oy: vp.y, cw: cv.width, ch: cv.height, sw: from.width, sh: from.height }); if (p) paint(dp._targetCtx, from, p); }
			if (!zoomed() || cv.width >= vp.w) return detailOff();
			drawDetail(some ? r : null, all, vp, cv, from);
		}
		function drawDetail(r, all, vp, cv, from) {
			const s = screen.getBoundingClientRect(), b = cv.getBoundingClientRect(); if (!s.width || !s.height || !b.width) return;
			const k = Math.min(dpr(), touch ? Math.sqrt(TOUCH_MAX / (s.width * s.height)) : dpr());
			if (!detail) { detail = document.createElement('canvas'); detail.className = 'bigdetail'; detail.setAttribute('aria-hidden', 'true'); screen.append(detail); }
			const w = Math.round(s.width * k), hh = Math.round(s.height * k);
			if (detail.width !== w || detail.height !== hh) { detail.width = w; detail.height = hh; seen = ''; }
			const kx = (b.width / vp.w) * (w / s.width), ky = (b.height / vp.h) * (hh / s.height), at = [b.left - s.left, b.top - s.top, kx, ky].join();
			const ctx = detail.getContext('2d'), moved = at !== seen; seen = at;
			if (moved) ctx.clearRect(0, 0, w, hh); else if (!r) return;
			const p = place(moved ? all : r, { kx, ky, ox: vp.x - (b.left - s.left) * (w / s.width) / kx, oy: vp.y - (b.top - s.top) * (hh / s.height) / ky, cw: w, ch: hh, sw: from.width, sh: from.height });
			if (p) paint(ctx, from, p);
		}
		function end() { // the stream is over: its last picture stays in the visible canvas (desk.js may keep that up), the full-size one goes at once
			if (off) return;
			if (raf) { cancelAnimationFrame(raf); raf = 0; if (big()) draw(); }
			off = true; detailOff(); if (cur === me) cur = null;
			if (big()) dp._backbuffer.width = dp._backbuffer.height = 1;
		}
		const me = { view: () => { if (big() || detail) later(); }, end };
		cur = me; rfb.addEventListener('disconnect', end);
	}
	const leave = () => cur?.end();
	return { attach, leave, view: () => cur?.view() }; // view: the zoom or its place changed
}
