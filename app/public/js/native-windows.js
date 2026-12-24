// Windows in the iPad app (Ben, 2026-12-24: "ipad multi tasking for chat windows and file windows", "similar to pop out in browser").
// Loaded by js/shell.js only inside the app, and only when the app says it can open windows (buildNative.windows: an iPad; workspace/
// ios-voice Sources/Windows.swift). Page → app: {t: 'window', path} opens a window (winOpen in js/shell.js), {t: 'closewindow'} closes
// this one, {t: 'grab', title} says what a finger just went down on (null: nothing that can have a window). App → page:
// buildNative.lights(px) for the window buttons (answers {t: 'windowready'}, and when they change), buildNative.grabbed() once a held chat or file is dragged sideways, buildNative.dropped() when it is let go at the window's edge
// (Sources/EdgeDrag.swift follows the finger and draws the edges).
// appWindows() in js/core.js is that flag: with it the pop-out buttons and menu items show on a touch screen too. winOpen returns
// `closed: true` in place of a window: there is no handle on it, and asked for the same chat again the app brings its window forward.
// A hold on a chat or file link in the transcript or the viewer shows this file's own menu: iOS's link menu knows nothing of the app's
// windows, and its drag would take the finger away from ours. Web links keep iOS's menu. A file named in a message bubble has this menu
// too, so the message's own long press leaves it alone (longPressMenu in js/sysmsg.js).
import { $, toast, trunc } from '/js/core.js';

const HOLD_MS = 500, SLOP = 10;

export function initNativeWindows({ S, POPOUT, popOut, popTarget, linkTarget, inlTarget, go, closeSheet, keyList }) {
	const post = (m) => { try { window.webkit.messageHandlers.build.postMessage(m); } catch {} };
	document.documentElement.classList.add('appwindows');
	const name = (p) => String(p || '').replace(/:\d+(-\d+)?$/, '').split(/[\\/]/).filter(Boolean).pop() || 'File';
	// what can have a window at this element: { chat } for popOut or { target } for popTarget, with its name
	function at(el) {
		const row = el?.closest?.('.srow');
		if (row) return row._s && !row._s.archivedRow && !el.closest('.row-pin, .row-archive') ? { chat: row._s.id, title: row._s.title } : null;
		if (!POPOUT && S.current && el?.closest?.('#titlebox')) return { chat: S.current, title: $('title').textContent };
		const head = el?.closest?.('.vpath');
		if (head) { const r = head.parentElement?.querySelector('.vtab')?.getAttribute('href')?.slice(1); return r ? { target: { route: r }, title: head.querySelector('b')?.textContent } : null; }
		const t = linkTarget(el) || inlTarget(el);
		if (!t || t.url) return null;
		const chat = t.route && /^#\/s\/([0-9a-f-]{36})/.exec(t.route)?.[1];
		if (chat) return { chat, target: t, title: S.sessions?.find((x) => x.id === chat)?.title || el.textContent.trim() };
		let fp = t.fp; if (!fp && t.route.startsWith('#/view?p=')) { try { fp = decodeURIComponent(t.route.slice(9)); } catch {} }
		return { target: t, fp, title: fp ? name(fp) : el.textContent.trim() };
	}
	const pop = (g) => (g.chat ? popOut(g.chat) : popTarget(g.target));

	let held = null, from = null, x = 0, y = 0, timer = 0, swallow = 0, pressed = null;
	const still = () => { clearTimeout(timer); timer = 0; pressed?.classList.remove('nwpress'); pressed = null; };
	function menu(g, link) {
		const copy = g.fp || new URL('/' + (g.target.route || '#/'), location.origin).href;
		keyList({ title: trunc(g.title || 'Link', 60), items: [
			{ name: 'Open', run: () => { if (g.fp) link.click(); else go(g.target.route); } },
			{ name: 'Open in a new window', run: () => pop(g) },
			{ name: g.fp ? 'Copy path' : 'Copy link', run: () => navigator.clipboard?.writeText(copy).then(() => toast('Copied'), () => toast(copy)) },
		], onPick: (it) => { closeSheet(); it.run(); } });
	}
	document.addEventListener('touchstart', (e) => {
		still(); swallow = 0; if (e.touches.length !== 1) { held = null; return; } // a new press is a press of its own
		from = e.target; held = at(from); x = e.touches[0].clientX; y = e.touches[0].clientY;
		post({ t: 'grab', title: held ? trunc(String(held.title || 'Build'), 80) : null });
		// the menu: links in the text only. Rows, the files pane, previews and the header have their own
		const link = held?.target && from.closest?.('#log, .view-body') && !from.closest('.vfiles, .inl, .shead, .gthumb') ? from.closest('a[href], [data-fp]') : null;
		if (!link) return;
		pressed = link; link.classList.add('nwpress'); // no text selection from this press (app.css)
		const g = held; timer = setTimeout(() => { still(); swallow = Date.now() + 5000; menu(g, link); }, HOLD_MS);
	}, { capture: true, passive: true });
	document.addEventListener('touchmove', (e) => { if (timer && Math.hypot(e.touches[0].clientX - x, e.touches[0].clientY - y) > SLOP) still(); }, { capture: true, passive: true });
	for (const t of ['touchend', 'touchcancel']) document.addEventListener(t, () => { still(); if (swallow) swallow = Date.now() + 80; }, { capture: true, passive: true });
	document.addEventListener('click', (e) => { if (Date.now() < swallow && e.isTrusted) { e.preventDefault(); e.stopPropagation(); } swallow = 0; }, true); // the press that opened the menu is not also a tap

	Object.assign(window.buildNative, {
		// how much of the top left corner iPadOS's window buttons cover (0: full screen, none); app.css makes room
		lights(px) { const r = document.documentElement; r.classList.toggle('win-lights', px > 0); r.style.setProperty('--win-lights', `${Math.max(0, Math.min(200, Math.round(px)))}px`); },
		// the finger goes sideways with a chat or file: the page's own hold ends (a row being moved slides back, a menu the hold opened closes)
		grabbed() {
			const el = from?.isConnected ? from : document.body;
			el.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, touches: [], targetTouches: [], changedTouches: [] }));
			swallow = Date.now() + 5000; // till the finger is up (touchend, above)
			if (!$('sheet').hidden) closeSheet();
		},
		dropped() { if (held) pop(held); held = null; },
	});
	post({ t: 'windowready' }); // the app answers with lights()
}
