/* Floating desktop (picture in picture; Ben, 2026-12-07: "The desktop view should be a "floating" pip, so that we can get rid of black
   bars. Give it a handle to move around. It should be able to snap to a corner."). The chat's docked desktop (js/desk-host.js) can float
   over the chat instead of taking the top or a side column: a small window with a handle bar (drag it anywhere; on release it snaps to
   the nearest corner), a resize grip on its inner end, and buttons to dock it again, open the full view, or disconnect. The window takes
   the desktop's own shape (the frame's height follows its width by the screen's aspect, which the desktop page reports as 'fbsize'),
   so the picture fills it with no black bars. Corner and width are kept per device (localStorage `desk-pip`); a phone gets a smaller
   window. Nothing runs at load: initPip() is called from initDesk. */
const BAR = 26, GAP = 8, EDGE = 2; // the handle bar's height; the gap kept to the chat's edges, its header and the message box; the window's border, both sides
const KEY = 'desk-pip';
export function initPip({ $, onDock, onExpand, onPop, onClose, onCtl, onShare, onTools }) {
	// ar = height / width of the desktop (16:10 until it says); tools = More controls open (the desktop page's bar and key row inside the
	// window, their height in chrome, which the page reports); big = a sheet is open in it: the window takes the chat's whole space meanwhile
	const P = { ar: 0.625, on: false, c: 'br', w: 0, tools: false, chrome: 0, big: false };
	try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && /^[tb][lr]$/.test(s.c)) P.c = s.c; if (s && s.w > 0) P.w = s.w; if (s?.t) P.tools = true; } catch { /* a bad value: defaults */ }
	const dock = $('deskdock'), chat = $('chat'), bar = $('pipbar'), grip = $('pipsize');
	const phone = () => innerWidth < 600;
	const save = () => localStorage.setItem(KEY, JSON.stringify({ c: P.c, w: Math.round(P.w), t: P.tools ? 1 : 0 }));
	// where it may go, in the chat's own coordinates: under the header, above the message box
	function bounds() {
		const r = chat.getBoundingClientRect(), top = $('top').getBoundingClientRect(), comp = $('composer')?.getBoundingClientRect();
		const t = Math.max(0, top.bottom - r.top) + GAP, b = (comp && comp.height ? comp.top - r.top : r.height) - GAP;
		return { l: GAP, t, r: r.width - GAP, b: Math.max(t + BAR + 60, b) };
	}
	const minW = () => (phone() ? 160 : 200); // a phone window still leaves room to grab beside its four buttons
	function size(B, w) { // a width that fits the space at the desktop's shape (never less than a usable minimum, never more than the space)
		const max = Math.max(80, Math.min(B.r - B.l, (B.b - B.t - BAR - EDGE) / P.ar + EDGE));
		return Math.round(Math.min(max, Math.max(Math.min(minW(), max), w)));
	}
	const pic = (w) => Math.round((w - EDGE) * P.ar); // the picture's height for a window w wide
	function geo(B = bounds()) {
		// More controls add their height under the picture; the width never follows them (a narrower window wraps the bar taller: a loop), so a
		// window already as tall as the space gives the controls some of the picture's height instead
		const w = size(B, P.w || (phone() ? (B.r - B.l) * 0.5 : 360)), hgt = Math.min(BAR + EDGE + pic(w) + P.chrome, B.b - B.t);
		return { w, hgt, x: P.c[1] === 'l' ? B.l : B.r - w, y: P.c[0] === 't' ? B.t : B.b - hgt };
	}
	function put(x, y, w, hgt) {
		dock.style.left = `${Math.round(x)}px`; dock.style.top = `${Math.round(y)}px`; dock.style.width = `${w}px`; dock.style.height = `${hgt}px`;
		dock.style.setProperty('--piph', `${hgt - BAR - EDGE}px`); // the frame: the picture (exactly the desktop's shape inside the border) plus any controls
		dock.dataset.c = P.c;
	}
	function place() {
		if (!P.on) return;
		const B = bounds();
		if (P.big) return put(B.l, B.t, B.r - B.l, B.b - B.t); // a sheet open inside: room to use it, back to its corner when it closes
		const g = geo(B); put(g.x, g.y, g.w, g.hgt);
	}
	function paint(on) {
		P.on = on; dock.classList.toggle('pip', on); paintTools();
		if (!on) P.big = false; // a sheet left open in a window that went away
		if (on) place(); else { for (const k of ['left', 'top', 'width', 'height']) dock.style[k] = ''; dock.style.removeProperty('--piph'); delete dock.dataset.c; }
	}
	// the desktop page says the screen's size: the window takes its shape (a desktop resized later reshapes it)
	function setAspect(w, hgt) { const ar = hgt / w; if (!(ar > 0.1 && ar < 10) || Math.abs(ar - P.ar) < 0.001) return; P.ar = ar; place(); }
	// the handle: drag anywhere inside the chat, snap to the nearest corner on release
	bar.addEventListener('pointerdown', (e) => {
		if (e.button || e.target.closest('button') || e.target === grip) return;
		e.preventDefault();
		const B = bounds(), r = dock.getBoundingClientRect(), cr = chat.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, x0 = e.clientX, y0 = e.clientY;
		let moved = false;
		bar.setPointerCapture(e.pointerId); chat.classList.add('dock-drag'); dock.classList.add('pip-moving');
		const move = (ev) => {
			if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; moved = true;
			const x = Math.max(B.l, Math.min(B.r - r.width, ev.clientX - cr.left - dx)), y = Math.max(B.t, Math.min(B.b - r.height, ev.clientY - cr.top - dy));
			dock.style.left = `${x}px`; dock.style.top = `${y}px`;
		};
		const up = () => {
			bar.removeEventListener('pointermove', move); chat.classList.remove('dock-drag'); dock.classList.remove('pip-moving');
			if (!moved) return;
			const q = dock.getBoundingClientRect(), cx = q.left - cr.left + q.width / 2, cy = q.top - cr.top + q.height / 2;
			P.c = (cy < (B.t + B.b) / 2 ? 't' : 'b') + (cx < (B.l + B.r) / 2 ? 'l' : 'r');
			save(); place(); // the transition on left/top glides it into the corner
		};
		bar.addEventListener('pointermove', move); bar.addEventListener('lostpointercapture', up, { once: true }); // after pointerup or pointercancel, or a capture lost any other way: never stuck moving
	});
	// the resize grip (the bar's inner end): the corner it is snapped to stays put, the width follows the finger (or the height, by the shape)
	grip.addEventListener('pointerdown', (e) => {
		if (e.button) return;
		e.preventDefault(); e.stopPropagation();
		const B = bounds(), g = geo(B), cr = chat.getBoundingClientRect();
		const ax = cr.left + (P.c[1] === 'r' ? g.x + g.w : g.x), ay = cr.top + (P.c[0] === 'b' ? g.y + g.hgt : g.y);
		grip.setPointerCapture(e.pointerId); chat.classList.add('dock-drag'); dock.classList.add('pip-moving');
		const move = (ev) => { P.w = size(B, Math.max(Math.abs(ev.clientX - ax), (Math.abs(ev.clientY - ay) - BAR) / P.ar)); place(); };
		const up = () => { grip.removeEventListener('pointermove', move); chat.classList.remove('dock-drag'); dock.classList.remove('pip-moving'); save(); };
		grip.addEventListener('pointermove', move); grip.addEventListener('lostpointercapture', up, { once: true });
	});
	$('pipdock').addEventListener('click', onDock);
	$('pipctl').addEventListener('click', onCtl);
	// sharing my actions with the chat (the desktop page says, desk.js 'sharestate'): one toggle: lit while on (hollow centre while view only); tap: on or off
	$('pipshare').addEventListener('click', onShare);
	function setShare(st) { const b = $('pipshare'); b.hidden = !st?.show; b.classList.toggle('on', Boolean(st?.on)); b.classList.toggle('idle', Boolean(st?.on && st.idle)); b.setAttribute('aria-pressed', String(Boolean(st?.on))); b.title = st?.title || 'Share my actions with the chat'; }
	// view only or in control (the desktop page says, desk.js 'ctlstate'): the pointer button is lit while in control
	function setCtl(on) { const b = $('pipctl'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? 'Back to view only' : 'Take control'); b.title = on ? 'Controlling: your taps and keys go to the desktop. Tap to go back to view only.' : 'View only: your taps do nothing. Tap to take control.'; }
	$('pipexp').addEventListener('click', onExpand);
	// More controls (Ben, 2026-12-19: every control of the docked bar reachable from the floating window too): one toggle shows the desktop
	// page's own bar and key row inside the window (sound, size, follow, clipboard, settings, keyboard and keys…), kept per device
	function paintTools() { const b = $('piptools'); b.classList.toggle('on', P.tools); b.setAttribute('aria-expanded', String(P.tools)); b.title = P.tools ? 'Fewer controls' : 'More controls: sound, size, clipboard, keys, settings'; b.setAttribute('aria-label', P.tools ? 'Fewer controls' : 'More controls'); }
	$('piptools').addEventListener('click', () => { P.tools = !P.tools; save(); paintTools(); onTools?.(); });
	const setChrome = (hgt) => { hgt = Math.max(0, Math.min(400, Math.round(Number(hgt) || 0))); if (hgt === P.chrome) return; P.chrome = hgt; place(); };
	const setBig = (on) => { if (on === P.big) return; P.big = on; place(); };
	// the handle from the keyboard: arrow keys move it to the corner that way (the grip's drag has no keys; the size is kept)
	$('pipmove')?.addEventListener('keydown', (e) => {
		const ring = ['tl', 'tr', 'br', 'bl'], k = { ArrowUp: [0, 't'], ArrowDown: [0, 'b'], ArrowLeft: [1, 'l'], ArrowRight: [1, 'r'] }[e.key];
		let n = P.c;
		if (k) { const c = P.c.split(''); c[k[0]] = k[1]; n = c.join(''); } else if (e.key === 'Enter' || e.key === ' ') n = ring[(ring.indexOf(P.c) + 1) % 4]; // Enter or Space: the next corner, clockwise
		else return;
		e.preventDefault(); if (n !== P.c) { P.c = n; save(); place(); }
	});
	if (matchMedia('(pointer: coarse)').matches) $('pippop').remove(); // a computer's thing: phones have no windows to pop into
	else $('pippop').hidden = false;
	$('pippop')?.addEventListener('click', onPop);
	$('pipclose').addEventListener('click', onClose);
	// the chat or the message box changing size (sidebar, keyboard, a long draft) keeps it in its corner, inside the space
	const ro = new ResizeObserver(() => { if (P.on && !dock.classList.contains('pip-moving')) place(); });
	ro.observe(chat); if ($('composer')) ro.observe($('composer'));
	paintTools();
	return { paint, place, setAspect, setCtl, setShare, setChrome, setBig, tools: () => P.tools };
}
