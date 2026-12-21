// Service worker: notifications only (sent by lib/notify.mjs through lib/push.mjs). It deliberately caches nothing, so it can never
// serve a stale copy of the app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
	let data = {};
	try { data = e.data.json(); } catch {}
	// lib/notify.mjs: tag = the chat, so a newer one replaces the older on the lock screen; only "needs you" alerts again (renotify).
	// Every push must show a notification (iOS revokes a subscription that stays silent), so nothing is suppressed here: the server decides.
	const show = self.registration.showNotification(data.title || 'Build', { body: data.body || '', tag: data.tag, renotify: Boolean(data.renotify && data.tag), data: { url: data.url || '/' }, icon: '/icon-192.png', badge: '/icon-192.png' });
	const badge = Number.isInteger(data.badge) && self.navigator?.setAppBadge ? (data.badge ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge()).catch(() => {}) : null;
	e.waitUntil(Promise.all([show, badge]));
});

// he swiped a chat's notification away on this device: build clears it everywhere else too (lib/notify.mjs dismiss; Ben, 2026-12-21:
// "Dismissing a notification should dismiss it everywhere else"). Tags: <chat id>, <chat id>:said; a summary or a page link is no one chat's.
// A notification the page closes itself (js/notices.js closeFor) is not the user's; where a browser fires this for it anyway, the server drops
// the echo (GONE_GAP_MS).
self.addEventListener('notificationclose', (e) => {
	const sid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(e.notification.tag || '')?.[0];
	if (sid) e.waitUntil(fetch('/api/push/dismiss', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sid, by: 'closed' }) }).catch(() => {}));
});

// the app window keeps ?win=1; the push's own query (e.g. ?recap=<week>) and hash go with it
const winUrl = (url) => { try { const u = new URL(url, self.location.origin); u.searchParams.set('win', '1'); return u.pathname + u.search + u.hash; } catch { return '/?win=1'; } };
/* A chat's notification asks the open page to show it (js/notices.js answers on the port) instead of navigating it: navigate() added a
   history entry and reloaded the page, and Safari keeps a full-window snapshot of every history entry for as long as the tab lives
   (memory audit 2026-12-14: a tab open three days held 55 of them, ~40 MB each, in a 5.66 GB process). A page that does not answer
   within a second (one from before this change) is navigated as before; a push with its own query (?recap=…) always is. */
const ROUTE = /^#\/[\w/.:%?=&-]*$/; // the routes the page accepts (js/notices.js has the same test): any other goes the old way at once
const inPage = (url) => { try { const u = new URL(url, self.location.origin); return u.origin === self.location.origin && u.pathname === '/' && !u.search && ROUTE.test(u.hash); } catch { return false; } };
function routeIn(c, hash) {
	return new Promise((resolve) => {
		const ch = new MessageChannel(), t = setTimeout(() => resolve(false), 1000);
		ch.port1.onmessage = () => { clearTimeout(t); resolve(true); };
		try { c.postMessage({ t: 'route', hash }, [ch.port2]); } catch { clearTimeout(t); resolve(false); }
	});
}
self.addEventListener('notificationclick', (e) => {
	e.notification.close();
	const url = e.notification.data?.url || '/';
	e.waitUntil((async () => {
		const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
		// a chat popped out into its own window (?pop=1) is shown there; otherwise the main window, never a popout (that would turn it into the full app)
		const hash = (() => { try { return new URL(url, self.location.origin).hash; } catch { return ''; } })();
		const pop = (c) => /[?&]pop=1(&|#|$)/.test(c.url);
		const own = hash && all.find((c) => pop(c) && new URL(c.url).hash === hash && 'focus' in c);
		if (own) { await own.focus(); return; }
		for (const c of all) { if (pop(c) || !('focus' in c)) continue; await c.focus(); if (inPage(url) && await routeIn(c, hash)) return; if ('navigate' in c) await c.navigate(/[?&]win=1(&|#|$)/.test(c.url) && hash ? winUrl(url) : url).catch(() => {}); return; } // the app window (?win=1) stays one
		await self.clients.openWindow(url);
	})());
});
