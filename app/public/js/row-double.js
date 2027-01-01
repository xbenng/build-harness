// A double-click or double-tap on a chat in the sidebar opens it in a window of its own, as ⌘-click and the row menu's "Open in a new
// window" do (popOut in js/shell.js): a popup window in a browser, a window of the app on an iPad (js/native-windows.js). Where there are
// no such windows (a phone, a tablet's browser) a second tap stays a plain tap.
// The first click opens the chat here at once, as always: waiting to see whether a second one comes would slow every click. The second
// pops the chat out and puts this window back on the view it had, so the two are side by side.
// The second click is known by its time and place, not by what it lands on, and `dblclick` is not used: the first click repaints the list
// (rows may be rebuilt or in a new order), and in the narrow layout it slides the sidebar away, so the second lands on the chat under it.
// For a finger it is judged at touchend, since a browser may make no click for a tap on plain text.
// Times are the events' own: opening a long chat can hold the page up between the two. Nothing runs at load: initRowDouble(ctx) adds the listeners
// (js/sidebar.js imports this file when the pointer first comes to the list, so a phone never fetches it).
const GAP = 450, HELD = 350, MOUSE = 10, FINGER = 30; // ms from the first click to the second; a second tap held longer is a hold (the row's menu, sidebar.js HOLD_MS); how far apart they may be, px

export function initRowDouble({ list, S, RG, can, popOut, go }) {
	let first = null, tap = null, done = null; // the click that opened a row { id, from, chat, x, y, at }; the finger that may be the second tap; the double just handled
	const same = (a, p, at, r, ms = GAP) => Boolean(a) && at - a.at <= ms && Math.hypot(p.clientX - a.x, p.clientY - a.y) <= r;
	const plain = (e) => !e.button && e.detail > 0 && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey; // detail 0: a key, or a script's click()
	function fire(p, at) {
		const { id, from, chat } = first, back = chat ? `#/s/${chat}` : '#/'; first = tap = null; done = { x: p.clientX, y: p.clientY, at };
		popOut(id);
		if (from === `#/s/${id}`) return; // it was open here already: it stays
		if (back !== from) go(back, { replace: true }); // from the board, jobs…: the chat behind that page too
		go(from, { replace: true }); // replace: the chat was only passed through, ⌘← does not stop at it
	}
	addEventListener('click', (e) => {
		if (!e.detail) return;
		if (same(done, e, e.timeStamp, FINGER)) { e.preventDefault(); e.stopImmediatePropagation(); return; } // a third click, or the click of the tap handled at touchend
		if (plain(e) && same(first, e, e.timeStamp, MOUSE)) { e.preventDefault(); e.stopImmediatePropagation(); fire(e, e.timeStamp); return; }
		first = null;
	}, true);
	// narrow layout: the second press is on the transcript or the viewer, which would select a word or take the double-click as its own
	addEventListener('mousedown', (e) => { if (plain(e) && same(first, e, e.timeStamp, MOUSE)) e.preventDefault(); }, true);
	addEventListener('dblclick', (e) => { if (same(done, e, e.timeStamp, FINGER)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
	// capture, before the row's own click changes the route
	list.addEventListener('click', (e) => {
		const s = e.target.closest?.('.srow')?._s;
		if (!s || s.archivedRow || !plain(e) || Date.now() < RG.swallow || !can()) return;
		first = { id: s.id, from: location.hash || '#/', chat: S.current, x: e.clientX, y: e.clientY, at: e.timeStamp };
	}, true);
	document.addEventListener('touchstart', (e) => { const t = e.touches[0]; tap = e.touches.length === 1 && same(first, t, e.timeStamp, FINGER) ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null; }, { capture: true, passive: true });
	document.addEventListener('touchend', (e) => {
		const t = e.changedTouches[0], ok = tap && first && !e.touches.length && same(tap, t, e.timeStamp, MOUSE, HELD); tap = null;
		if (!ok) return;
		if (e.cancelable) e.preventDefault(); // no click from this tap
		fire(t, e.timeStamp);
	}, { capture: true, passive: false });
	document.addEventListener('touchcancel', () => { tap = null; }, { capture: true, passive: true });
}
