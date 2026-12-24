// Windows build's own framed pages ask for, in the Mac and Windows apps (docs/features/macos-app.md, windows-app.md "Links").
// The apps' link rule (apps/*/LinkPolicy) gives a window, or any address that is not a clicked web link, only to build's page in a
// top frame. The Desktop, terminal, meeting and Agents views run in same-origin frames inside it and open windows themselves (the
// Desktop pop-out, a URL clicked in the terminal, a meeting source, a site node), which the apps refuse from a frame. So in the apps
// those pages post {t: 'frame-open', url, name, features} here (their one-line nativeOpen()), and build's page opens the window as
// its own. Only from a frame of this page on this origin (the sandboxed file preview's origin is opaque, so its messages never pass),
// and only http(s) addresses. Started by js/mac-chrome.js and js/win-chrome.js, so it never runs in a browser: there the frames open
// their windows themselves, from the click (Safari blocks a window opened from a message).
// a window's own name (build-desk-<id>; a tunnel desktop's id may hold dots); of the special names only _blank (never _top, _self, _parent)
const NAME = /^(?:_blank|[A-Za-z0-9][\w.-]{0,79})$/;
let on = false;

export function initFrameOpen() {
	if (on) return;
	on = true;
	addEventListener('message', (e) => {
		const m = e.data;
		if (m?.t !== 'frame-open' || e.origin !== location.origin || !e.source || e.source === window) return;
		if (![...document.querySelectorAll('iframe')].some((f) => f.contentWindow === e.source)) return; // a frame of this page, not another window
		let u; try { u = new URL(String(m.url), location.href); } catch { return; }
		if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
		const name = typeof m.name === 'string' && NAME.test(m.name) ? m.name : '_blank';
		// noopener/noreferrer dropped: WebKit hands a noopener window to the Mac app with no source frame, so its link rule took it for
		// a window from nowhere and refused it (a terminal link, a meeting source, a site node opened nothing; checked on the Mac
		// 2026-12-23). Build's page keeps no handle on the window here, and an outside address never gets one in the apps anyway.
		const features = typeof m.features === 'string' && m.features.length < 300 ? m.features.split(',').filter((f) => !/^\s*no(opener|referrer)\s*$/i.test(f)).join(',') : '';
		window.open(u.href, name, features);
	});
}
