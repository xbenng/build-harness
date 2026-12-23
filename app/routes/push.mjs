// Web push: the page's subscriptions (lib/push.mjs). Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';
import { replyFull } from '../lib/notify.mjs';

export function pushRoutes({ push, notifier, chat }) {
	const streams = push.stream;
	// a chat's notify tool (lib/waketools.mjs) reaches the same explicit path as POST /api/push/notify: Ben asked, so no presence check
	if (chat) chat.notifyNow = (sid, o) => notifier.explicit(sid, o);
	if (chat) notifier.lastReply = (sid) => replyFull(chat.views.get(sid)?.events || []); // explicit pushes show the chat's last message
	return [
		['GET', '/api/push/state', ({ res }) => json(res, 200, { key: push.publicKey, devices: push.list(), settings: notifier.settings, app: Boolean(push.apns || push.relay), apns: Boolean(push.apns), relay: push.relay?.url || null, android: Boolean(push.up), stream: true, pages: notifier.pagesNow(), log: notifier.log.slice(-30).reverse() })],
		// lib/notify.mjs: the default level for chats and quiet hours; what each page shows (presence), so a push never buzzes for what is on screen
		['POST', '/api/push/settings', async ({ req, res }) => { const b = await body(req); return json(res, 200, { settings: notifier.setSettings({ ...(b.level !== undefined ? { level: b.level } : {}), ...(b.quiet !== undefined ? { quiet: b.quiet } : {}) }) }); }],
		// a chat's notification was dismissed here (a toast's ✕, swipe or tap; a system notification swiped away, from sw.js): everywhere else too
		['POST', '/api/push/dismiss', async ({ req, res }) => { const b = await body(req); const sid = typeof b.sid === 'string' && /^[0-9a-f-]{36}$/i.test(b.sid) ? b.sid : null; if (!sid) throw new HttpError(400, 'sid is required'); return json(res, 200, { ok: true, sent: notifier.dismiss(sid, b.by === 'closed' ? 'closed' : 'dismissed') }); }],
		['POST', '/api/push/presence', async ({ req, res }) => { const b = await body(req); notifier.presence(b.tab, { visible: b.visible !== false, chat: b.chat || null, active: Boolean(b.active), device: typeof b.device === 'string' ? b.device : null }); return json(res, 200, { ok: true }); }],
		// the native app's push token, handed over by the page it shows (js/notices.js, buildNative.push): the iPhone app's APNs token (lib/apns.mjs),
		// or, with env 'unifiedpush', the Android app's UnifiedPush endpoint URL (lib/unifiedpush.mjs; 400 unless its host is in UNIFIEDPUSH_HOSTS)
		['POST', '/api/push/app', async ({ req, res, who }) => { const b = await body(req); const replaced = push.subscribeApp(b.token, b.env, b.device, { install: b.install, replaces: b.replaces, p256dh: b.p256dh, auth: b.auth, paired: who?.device?.id || null, caps: b.caps }); return json(res, 201, { devices: push.list(), replaced, sending: b.env === 'unifiedpush' ? Boolean(push.up) : b.env === 'stream' ? true : b.env === 'relay' ? Boolean(push.relay) : Boolean(push.apns) }); }],
		// the app signs out: drop its own entry by token (the iPhone's APNs token or the Android app's endpoint URL); 200 {removed: n}, 0 is fine
		['POST', '/api/push/app/remove', async ({ req, res }) => { const b = await body(req); const removed = push.unsubscribeApp(b.token); return json(res, 200, { removed, devices: push.list() }); }],
		['POST', '/api/push/remove', async ({ req, res }) => { const b = await body(req); push.removeId(String(b.id || '')); return json(res, 200, { devices: push.list() }); }],
		['POST', '/api/push/subscribe', async ({ req, res, who }) => { const b = await body(req); push.subscribe(b.subscription, b.device, who?.device?.id || null); return json(res, 201, { devices: push.list() }); }], // who.device: a paired remote device, whose removal drops this (lib/devices.mjs onRevoke)
		['POST', '/api/push/unsubscribe', async ({ req, res }) => { const b = await body(req); push.unsubscribe(String(b.endpoint)); return json(res, 200, { devices: push.list() }); }],
		// the Settings test (2026-12-14): explicit, so no presence check; answers what each device did (reached, refused, removed)
		['POST', '/api/push/test', async ({ req, res }) => { await body(req); const r = await notifier.explicit(null, { title: 'Build', body: 'Test notification from build. If you see this, notifications reach this device.', why: 'test' }); if (r.limited) throw new HttpError(429, 'Five tests in the last minute: wait a moment.'); return json(res, 200, { sent: r.sent, results: r.results, toast: r.toast, ...(r.error ? { error: r.error } : {}) }); }],
		// a chat's notify tool (lib/waketools.mjs) on the control socket or the page: explicit, to every device, for that chat
		['POST', '/api/push/notify', async ({ req, res }) => { const b = await body(req); const msg = String(b.message || '').trim(); if (!msg) throw new HttpError(400, 'message is required'); const sid = typeof b.chat === 'string' && /^[0-9a-f-]{36}$/i.test(b.chat) && chat?.store?.session(b.chat) ? b.chat : null; /* an unknown chat: no link to nowhere */ const r = await notifier.explicit(sid, { title: String(b.title || ''), body: msg, why: 'asked' }); return json(res, r.limited ? 429 : 200, { sent: r.sent, results: r.results, toast: r.toast, ...(r.limited ? { limited: true } : {}), ...(r.error ? { error: r.error } : {}) }); }],
		// the Windows app's open stream (lib/appstream.mjs; env 'stream' above): events hello, notify, widget, and a `: ping` comment every 25 s.
		// 404 {error:'not registered'} when no stream entry has this token (the app registers again); one stream per token, a newer one replaces the older
		// the token goes in the X-Build-Stream header (not the query: a URL lands in proxy access logs)
		['GET', '/api/push/stream', ({ req, res }) => {
			const token = String(req.headers['x-build-stream'] || '');
			if (!streams || !push.data.apps.some((a) => a.env === 'stream' && a.token === token)) return json(res, 404, { error: 'not registered' });
			const ok = streams.attach(token, req, res, { onOpen: () => push.touchApp(token) });
			if (!ok) json(res, 503, { error: 'too many open streams' });
		}, { ctl: 'never' }], // the app's own stream, never a chat's control socket
		// anything else under /api/push: not a POST is 405, an unknown POST reads its body and then is 404 (as the chain did)
		['*', '/api/push/**', async ({ req, M }) => { if (M !== 'POST') throw new HttpError(405, 'method not allowed'); await body(req); throw new HttpError(404, 'no such endpoint'); }],
	];
}
