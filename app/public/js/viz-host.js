// Agent visualizer host of the page: #/viz (the Agents button, /viz/?embed=1 framed in the page), the live map behind chats
// (/viz/?bg=1, VB) with its shade slider, and the pop-up on the Agents button. The map itself is the separate page /viz/. Moved
// verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-26); app.js keeps the cross-view glue (route(), chatShown()).
import { h, $ } from '/js/core.js';
export function initViz(ctx) {
const { $app, S, focusBox, loadSessions, wide, go, syncViewSel } = ctx;
/* ---------- agent visualizer (Ben, 2026-11-19, task board: "Integrate the agent visualizer into build. Give it a dedicated
   page, and make it the background of chats with an opacity slider for the chat shade. Turn it off entirely when it isn't
   visible or is switched off. Put its entry down by board, jobs and terminal.") ----------
   #/viz replaces the chat pane like the terminal, with /viz/?embed=1 framed in it (the Agents button in the sidebar foot).
   Behind the chat: /viz/?bg=1 (the map alone) under a shade of the page colour, which App Settings → Chat background switches
   and sets (this browser, localStorage `vizBg` = {on, shade}). Either frame is sent {t:'viz', a:'pause'} the moment it is out
   of sight (another view, the phone's file viewer over the chat, the tab hidden), which stops its frames and polling, and is
   removed altogether after VB_DROP_MS out of sight, or at once when switched off. */
const VZ = { on: false, last: null, frame: null, drop: 0 };
const VB_DROP_MS = 3 * 60_000;
function vbPrefs() { let v = null; try { v = JSON.parse(localStorage.getItem('vizBg') || 'null'); } catch {} const sh = Number(v?.shade); return { on: v?.on !== false, shade: sh >= 0 && sh <= 1 ? sh : 0.82 }; }
const VB = { ...vbPrefs(), frame: null, drop: 0, ready: false }; // ready: after the first route(), so loading straight into #/board or #/viz starts no background
const vizPost = (fr, a) => fr?.contentWindow?.postMessage({ t: 'viz', a }, location.origin);
function vbSet(k, v) { VB[k] = v; try { localStorage.setItem('vizBg', JSON.stringify({ on: VB.on, shade: VB.shade })); } catch {} vbSync(); }
// The frame's size in pixels, set from its box: with only width/height 100%, Safari (Thomas, 2026-12-18) kept the frame at the pane's
// earlier size after the pane grew while the background was hidden, so the map ended in a hard edge partway across the chat.
let vbRO = null;
const vbSize = (r) => { const f = VB.frame; if (!f || !r?.width || !r?.height) return; f.style.width = `${Math.round(r.width)}px`; f.style.height = `${Math.round(r.height)}px`; };
function vbFit(bg) {
	if (typeof ResizeObserver !== 'function') return;
	if (!vbRO) { vbRO = new ResizeObserver(([e]) => vbSize(e?.contentRect)); vbRO.observe(bg); }
	vbSize(bg.getBoundingClientRect()); // a new frame: the box's size now (the observer only reports changes)
}
function vbSync() {
	if (!VB.ready) return;
	const chat = $('chat'), bg = $('chatbg');
	chat.style.setProperty('--viz-shade', String(VB.shade));
	const seen = VB.on && !document.hidden && (chat.checkVisibility ? chat.checkVisibility() : chat.getClientRects().length > 0) && !($app.classList.contains('viewing') && !$app.classList.contains('vsplit') && !wide.matches);
	chat.classList.toggle('vizbg', seen);
	if (seen) {
		clearTimeout(VB.drop); VB.drop = 0;
		if (!VB.frame) { VB.frame = h('iframe', { src: '/viz/?bg=1', title: 'Agents', tabindex: '-1', 'aria-hidden': 'true' }); VB.frame.addEventListener('load', () => vbSync()); /* a pause sent before its script ran is lost: say it again */ bg.prepend(VB.frame); vbFit(bg); }
		else vizPost(VB.frame, 'resume');
		bg.hidden = false;
	} else {
		bg.hidden = true;
		if (!VB.frame) return;
		vizPost(VB.frame, 'pause');
		const drop = () => { VB.frame?.remove(); VB.frame = null; VB.drop = 0; chat.classList.remove('vizbg'); };
		if (!VB.on) { clearTimeout(VB.drop); drop(); } else if (!VB.drop) VB.drop = setTimeout(drop, VB_DROP_MS);
	}
}
function showViz(on) {
	if (on === VZ.on) { if (on) VZ.frame?.focus(); return; }
	VZ.on = on;
	$('vizview').hidden = !on; $app.classList.toggle('vizing', on); $('open-viz').classList.toggle('on', on); syncViewSel();
	if (on) {
		clearTimeout(VZ.drop); VZ.drop = 0;
		VZ.last = S.current || VZ.last; $app.classList.remove('drawer-open');
		if (!VZ.frame) { VZ.frame = h('iframe', { src: '/viz/?embed=1', title: 'Agents' }); VZ.frame.addEventListener('load', () => { if (!VZ.on || document.hidden) vizPost(VZ.frame, 'pause'); }); $('vizview').append(VZ.frame); }
		else vizPost(VZ.frame, 'resume');
		setTimeout(() => VZ.frame?.focus(), 30);
	} else if (VZ.frame) {
		vizPost(VZ.frame, 'pause');
		VZ.drop = setTimeout(() => { VZ.frame?.remove(); VZ.frame = null; VZ.drop = 0; }, VB_DROP_MS);
		focusBox();
	}
}
const vizBack = () => go(VZ.last ? `#/s/${VZ.last}` : '#/');
$('open-viz').addEventListener('click', () => (VZ.on ? vizBack() : go('#/viz')));
addEventListener('message', (e) => {
	if (e.origin !== location.origin || !VZ.frame || e.source !== VZ.frame.contentWindow || e.data?.t !== 'viz') return;
	if (e.data.a === 'close') vizBack();
	if (e.data.a === 'menu') { $app.classList.add('drawer-open'); loadSessions(); }
	if (e.data.a === 'go' && typeof e.data.hash === 'string' && e.data.hash.startsWith('#/')) go(e.data.hash);
});
document.addEventListener('visibilitychange', () => { vbSync(); if (VZ.frame) vizPost(VZ.frame, !document.hidden && VZ.on ? 'resume' : 'pause'); });
let vbF = 0; new MutationObserver(() => { if (!vbF) vbF = requestAnimationFrame(() => { vbF = 0; vbSync(); }); }).observe($app, { attributes: true, attributeFilter: ['class'] });
wide.addEventListener?.('change', () => vbSync());
// the first vbSync() comes from the first route()
// App Settings → Chat background
function vizBgBox(pop = false) {
	const pct = h('span', { class: 'sub range-val' }, `${Math.round(VB.shade * 100)}%`);
	const slider = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(Math.round(VB.shade * 100)), 'aria-label': 'Chat shade', class: 'range-in', disabled: !VB.on, oninput: (e) => { pct.textContent = `${e.target.value}%`; vbSet('shade', Number(e.target.value) / 100); } });
	return h('div', { class: 'vizbgbox' },
		h('label', { class: 'row gap-2 ai-s mt-2 mb-2' }, h('input', { type: 'checkbox', id: pop ? null : 'vizbg-on', checked: VB.on, onchange: (e) => { vbSet('on', e.target.checked); slider.disabled = !e.target.checked; } }),
			h('span', null, h('b', { class: 'fw-6' }, 'Agent visualizer behind chats'), pop ? null : h('div', { class: 'sub' }, 'The map of what every chat is working on, under the chat. It stops entirely while out of sight or switched off. The full view is the Agents button by Board, Jobs and Terminal (hover it, or long-press it on a phone, for these two controls).'))),
		h('label', { class: 'row gap-3 ai-c mt-1 mb-1' }, h('span', null, 'Chat shade'), slider, pct),
		pop ? null : h('div', { class: 'sub' }, 'How much of the page colour lies over it: 100% hides it, lower shows more of it.'));
}
/* The same two controls from the Agents button (Ben, 2026-11-19: "hovering over the [Agents] button should reveal the chat shade
   slider"; on a phone a long-press): a small pop-up above the button. Mouse: opens after a short hover, stays while the pointer is on
   the button or the pop-up, closes a moment after it leaves both. Touch: a 450 ms press opens it and the tap that ends the press
   does not open #/viz; a tap elsewhere or Esc closes it. */
const VP = { el: null, open: 0, close: 0, press: 0, swallow: false, drag: false, x: 0, y: 0 };
function vpShow() {
	clearTimeout(VP.close); VP.close = 0; if (VP.el) return;
	const b = $('open-viz').getBoundingClientRect();
	VP.el = h('div', { class: 'vizpop', role: 'dialog', 'aria-label': 'Chat background' }, vizBgBox(true));
	VP.el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { clearTimeout(VP.close); VP.close = 0; } });
	VP.el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') vpLater(); });
	// dragging the slider out of the pop-up does not close it mid-drag; letting go outside does, a moment later
	VP.el.addEventListener('pointerdown', () => {
		if (VP.drag) return; VP.drag = true;
		const end = (e) => { removeEventListener('pointerup', end); removeEventListener('pointercancel', end); VP.drag = false; if (e.pointerType === 'mouse' && VP.el && !VP.el.matches(':hover') && !$('open-viz').matches(':hover')) vpLater(); };
		addEventListener('pointerup', end); addEventListener('pointercancel', end);
	});
	document.body.append(VP.el);
	const w = VP.el.offsetWidth;
	VP.el.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, b.left + b.width / 2 - w / 2)))}px`;
	VP.el.style.bottom = `${Math.round(innerHeight - b.top + 8)}px`;
}
function vpHide() { clearTimeout(VP.open); clearTimeout(VP.close); VP.open = VP.close = 0; VP.drag = false; VP.el?.remove(); VP.el = null; }
function vpLater() { clearTimeout(VP.open); VP.open = 0; if (VP.el && !VP.close && !VP.drag) VP.close = setTimeout(vpHide, 350); }
{
	const b = $('open-viz');
	b.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'mouse') return; clearTimeout(VP.close); VP.close = 0; if (!VP.el && !VP.open) VP.open = setTimeout(() => { VP.open = 0; vpShow(); }, 220); });
	b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') vpLater(); });
	b.addEventListener('pointerdown', (e) => {
		VP.swallow = false; if (e.pointerType === 'mouse') return;
		VP.x = e.clientX; VP.y = e.clientY; clearTimeout(VP.press);
		VP.press = setTimeout(() => { VP.press = 0; VP.swallow = true; vpShow(); navigator.vibrate?.(10); }, 450);
	});
	const cancel = () => { clearTimeout(VP.press); VP.press = 0; };
	b.addEventListener('pointermove', (e) => { if (VP.press && Math.hypot(e.clientX - VP.x, e.clientY - VP.y) > 10) cancel(); });
	// the tap that ends a long-press is swallowed; if none comes (finger slid off, touch cancelled) the flag must not eat a later one
	b.addEventListener('pointerup', () => { cancel(); if (VP.swallow) setTimeout(() => { VP.swallow = false; }, 700); });
	b.addEventListener('pointercancel', () => { cancel(); VP.swallow = false; });
	b.addEventListener('keydown', () => { VP.swallow = false; });
	b.addEventListener('contextmenu', (e) => e.preventDefault()); // no callout from the long-press
	b.addEventListener('click', (e) => { if (VP.swallow) { VP.swallow = false; e.stopImmediatePropagation(); e.preventDefault(); } else vpHide(); }, true);
	document.addEventListener('pointerdown', (e) => { if (VP.el && !VP.el.contains(e.target) && !b.contains(e.target)) vpHide(); }, true);
	addEventListener('keydown', (e) => { if (e.key === 'Escape' && VP.el) { vpHide(); e.stopPropagation(); } }, true);
	addEventListener('blur', () => { if (VP.el && !VP.el.matches(':hover')) vpHide(); });
	// placed once: anything that moves the button or the view closes it
	let vpW = innerWidth; addEventListener('resize', () => { if (innerWidth !== vpW) { vpW = innerWidth; vpHide(); } }); /* width only: the iOS address bar and keyboard change the height */ addEventListener('hashchange', () => vpHide());
	new MutationObserver(() => { if (VP.el && !$('open-viz').getClientRects().length) vpHide(); }).observe($app, { attributes: true, attributeFilter: ['class'] });
}
return { VZ, VB, vbSync, showViz, vizBack, vizBgBox };
}
