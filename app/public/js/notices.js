// Native notifications, the page side (Ben, 2026-11-29; the server's router is lib/notify.mjs, notes in docs/features/notifications.md).
// - presence: what this page shows and whether he is using it, so the server never pushes for what is on screen and sends an
//   in-app toast instead of a push while he is active;
// - the toast stack ({t:'notice'} on the global feed): one card per chat, "needs you" stays until tapped or closed;
// - the chat's bell (header button + sheet): Default / Everything / Only when it needs me / Off, and mute for a while;
// - signing this device up for Web Push (shared with App Settings), the one-time offer, closing a chat's notifications once it is
//   open, and the Home Screen app badge (chats waiting for him).
import { $, h, api, toast, fail, lsGet, lsSet, goHash } from '/js/core.js';
import { iconSvg, icon } from '/js/icons.js';
import { identColor } from '/js/marks.js';
import { swipeAway } from '/js/swipe-away.js';

export const LEVEL_NAMES = { all: 'Everything', asks: 'Only when it needs me', off: 'Off' };
export const LEVEL_DESC = { all: 'Needs you, stopped with an error, and finished (turns of 20 s or more).', asks: 'A question, approval or secret form waiting, or it stopped with an error.', off: 'No notifications. The toast in an open page and the list marks stay.' };
export const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const HOMESCREEN = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const NATIVE = Boolean(window.webkit?.messageHandlers?.build); // the native iPhone app (a WKWebView): no Web Push; its own APNs push (below)
// the Android app's shim (workspace/android-build) defines window.webkit.messageHandlers.build too and sets buildNative.platform; read when used, not at load
export const isAndroid = () => window.buildNative?.platform === 'android';
// the Mac app (apps/macos, 2026-12-17) has the iPhone bridge and APNs too, and sets buildNative.platform 'mac' before the page loads
export const isMacApp = () => window.buildNative?.platform === 'mac';
// the Windows app (apps/windows, 2026-12-18): a shim over WebView2's postMessage under the same bridge name; its push is a `stream` device the
// app holds open itself (docs/features/notifications.md "The native Windows app: stream push"), so it hands the page an already-working token
export const isWinApp = () => window.buildNative?.platform === 'windows';
const appName = () => (isAndroid() ? 'Android app' : isMacApp() ? 'Mac app' : isWinApp() ? 'Windows app' : 'iPhone app');
const appleOs = () => (isMacApp() ? 'macOS' : isWinApp() ? 'Windows' : 'iOS'), appleDevice = () => (isMacApp() ? 'Mac' : isWinApp() ? 'PC' : 'iPhone'), osSettings = () => (isMacApp() ? 'System Settings' : isWinApp() ? 'Windows Settings' : 'iOS Settings');
let swReg = null;
export const swReady = () => (swReg ||= canPush() ? Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 1500))]) : Promise.resolve(null));
export async function pushSub() { const reg = await swReady(); return reg ? reg.pushManager.getSubscription().catch(() => null) : null; }
// sign this device up (needs a tap: browsers only ask from a user gesture)
export async function enablePush(device) {
	if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for Build. Allow them in this browser’s (or the phone’s) settings, then try again.');
	const { key } = await api('GET', '/api/push/state');
	const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
	const reg = await navigator.serviceWorker.ready;
	const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
	await api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), device });
	return sub;
}

/* ----- the native iPhone app's own push (APNs; Ben, 2026-11-30: "make native app notifications"; server lib/apns.mjs) -----
   The app asks iOS for permission and registers with Apple; it hands the page {status, token, env} through window.buildNative.push
   (on 'ready', on {t:'push'} and whenever the token arrives), and the page registers the token with build (POST /api/push/app).
   status: 'notDetermined' | 'denied' | 'granted' (or 'provisional'/'ephemeral'). APP_SEND: build has an APNs key (GET /api/push/state). */
export const NP = { status: null, token: null, env: null, posted: null, waiters: [], replies: 0, error: null, postError: null };
let APP_SEND = null, APP_SEND_ANDROID = null;
const appPost = (m) => { try { window.webkit?.messageHandlers?.build?.postMessage(m); } catch {} };
async function nativePushIn(o = {}) {
	NP.replies++;
	Object.assign(NP, { install: typeof o.install === 'string' ? o.install : null, p256dh: typeof o.p256dh === 'string' ? o.p256dh : null, auth: typeof o.auth === 'string' ? o.auth : null, replaces: typeof o.replaces === 'string' ? o.replaces : null, caps: Array.isArray(o.caps) ? o.caps : null, status: o.status || null, token: o.token || null, env: o.env || null, error: o.error || null, tries: Number.isInteger(o.tries) ? o.tries : null });
	if (NP.token && NP.posted !== NP.token) { try { await api('POST', '/api/push/app', { token: NP.token, env: NP.env, device: appName(), install: NP.install || undefined, replaces: NP.replaces || undefined, p256dh: NP.p256dh || undefined, auth: NP.auth || undefined, caps: NP.caps || undefined } /* the Android app's install id and its previous endpoint; caps: what the app says it can do (['clear'], lib/notify.mjs dismiss). undefined: left out of the JSON, the iPhone body is unchanged */); NP.posted = NP.token; NP.postError = null; } catch (e) { NP.postError = e.message; } }
	// a tap waits for the outcome: the token registered, or iOS said no (the first report after "granted" has no token yet)
	if (NP.status === 'denied' || NP.status === 'nodistributor' || (NP.token && NP.posted === NP.token)) for (const w of NP.waiters.splice(0)) w(NP);
}
export function enableNativePush() { // a tap: iOS asks (only the first time), then the token comes back
	return new Promise((res) => { NP.waiters.push(res); appPost({ t: 'push', action: 'enable' }); setTimeout(() => { NP.waiters = NP.waiters.filter((w) => w !== res); res(NP); }, 20_000); });
}
// what the app last said, in words (2026-11-30: Ben saw no iOS prompt; this shows where the chain stops)
const IOS_SAID = { nodistributor: 'no UnifiedPush distributor installed (install the ntfy app)', notDetermined: 'not asked yet', granted: 'allowed', provisional: 'allowed quietly', ephemeral: 'allowed', denied: 'off' };
export function nativePushDiag() {
	if (!NP.replies) return 'The app has not answered the page about notifications (an app build without push support?).';
	if (isWinApp()) return `Windows: ${IOS_SAID[NP.status] || NP.status || 'unknown'} · stream device: ${NP.token ? 'yes' : 'no'}${NP.token ? ` · build: ${NP.posted === NP.token ? 'registered' : `not registered${NP.postError ? ` (${NP.postError})` : ''}`}` : ''}${NP.error ? ` · the app: ${NP.error}` : ''}`;
	if (isAndroid()) return `Android: ${IOS_SAID[NP.status] || NP.status || 'unknown'} · UnifiedPush endpoint: ${NP.token ? 'yes' : 'no'}${NP.token ? ` · build: ${NP.posted === NP.token ? 'registered' : `not registered${NP.postError ? ` (${NP.postError})` : ''}`}` : ''}${NP.error ? ` · error: ${NP.error}` : ''}`;
	return `${appleOs()}: ${IOS_SAID[NP.status] || NP.status || 'unknown'} · Apple token: ${NP.token ? 'yes' : 'no'}${NP.env ? ` (${NP.env})` : ''}${NP.token ? ` · build: ${NP.posted === NP.token ? 'registered' : `not registered${NP.postError ? ` (${NP.postError})` : ''}`}` : ''}${NP.error ? ` · error: ${NP.error}` : ''}${NP.tries != null ? ` · taps reached the app: ${NP.tries}` : ''}`;
}
// the line for Settings and the bell sheet in the app: on / turned off in iOS / a button
/* ----- Settings: test every device, and what build decided lately (2026-12-14: a test push that "never came" had no way to say why) ----- */
const WHY_WORDS = { toast: 'shown as a toast (a page was in use)', showing: 'not sent: that chat was on screen', seen: 'not sent: already seen', answered: 'not sent: already answered', 'moved on': 'not sent: the chat started again', gap: 'not sent: one finished per 5 min', covered: 'not sent: the board said it', capped: 'not sent: too many lately', 'toasted already': 'not sent: the toast was enough', push: 'sent', 'toast fallback': 'no device took it: shown as a toast', 'nothing reached': 'no device took it and no page was open', level: 'not sent: this chat\u2019s level', muted: 'not sent: muted', short: 'not sent: a short turn', board: 'left to the board', excluded: 'not sent: the Concierge', outranked: 'replaced by a more urgent one' };
export function pushTestBox() {
	const out = h('div', { class: 'sub mt-2' });
	const btn = h('button', { class: 'btn', type: 'button', onclick: async () => {
		btn.disabled = true; out.textContent = 'Sending…';
		try {
			const r = await api('POST', '/api/push/test', {});
			const rows = (r.results || []).map((x) => `${x.device || 'a device'}${x.env ? ` (${x.env})` : ''}: ${x.ok ? 'reached' : x.skipped ? `skipped, ${x.skipped}` : `not reached${x.status ? ` (${x.status}${x.reason ? ' ' + x.reason : ''})` : ''}${x.removed ? ', registration removed' : ''}`}`);
			out.replaceChildren(...[r.sent ? `Sent to ${r.sent} device${r.sent === 1 ? '' : 's'}. Apple and browsers accept it even when a phone has notifications off, so check it arrived.` : 'No device was reached.', ...rows, r.toast ? 'No device took it, so open pages got a toast.' : ''].filter(Boolean).map((t) => h('div', null, t)));
		} catch (e) { out.textContent = e.message; }
		btn.disabled = false;
	} }, 'Send a test to every device');
	return h('div', { class: 'mt-3' }, h('div', { class: 'row' }, btn), out);
}
export function pushLogBox(pu) {
	const log = Array.isArray(pu?.log) ? pu.log : [], pages = Array.isArray(pu?.pages) ? pu.pages : [];
	const when = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const line = (e) => `${when(e.at)} · ${e.kind === 'explicit' ? 'asked for' : e.kind} · ${WHY_WORDS[e.why] || e.why}${e.pages?.length ? ` (in use: ${e.pages.map((p) => `${p.device}, ${p.idleS}s`).join('; ')})` : ''}`;
	return h('details', { class: 'mt-3' }, h('summary', { class: 'sub' }, 'Recent decisions'),
		h('div', { class: 'sub mt-2' }, pages.length ? `Open pages now: ${pages.map((p) => `${p.device}${p.inUse ? ` (in use, ${p.idleS}s ago)` : ' (idle)'}`).join('; ')}` : 'No page open now.'),
		h('div', { class: 'sub mt-2' }, log.length ? log.slice(0, 20).map((e) => h('div', null, line(e))) : 'Nothing decided since build started.'));
}

export function nativePushBox(again) {
	const diag = h('div', { class: 'sub mt-2' }, nativePushDiag());
	return h('div', null, nativePushBoxMain(again), diag);
}
function nativePushBoxMain(again) {
	if (isWinApp()) {
		if (NP.status === 'denied') return h('div', { class: 'sub mt-3' }, 'Turned off for Build in Windows: Settings, System, Notifications, Build.');
		if (NP.token && NP.posted === NP.token) return h('div', { class: 'sub mt-3' }, 'On for this Windows app.');
		if (NP.postError) return h('div', { class: 'sub mt-3' }, NP.postError);
		return h('div', { class: 'row mt-3' }, h('button', { class: 'btn go', type: 'button', onclick: async (e) => {
			e.target.disabled = true; const r = await enableNativePush();
			toast(r.token && r.posted === r.token ? 'Notifications are on for the Windows app.' : `Not on yet. ${nativePushDiag()}`);
			again?.();
		} }, 'Turn on for this PC'));
	}
	if (isAndroid()) {
		if (APP_SEND_ANDROID === false) return h('div', { class: 'sub mt-3' }, 'Android push is off on this server (UNIFIEDPUSH_HOSTS is not set), so notifications do not reach the Android app.');
		if (NP.status === 'nodistributor') return h('div', { class: 'sub mt-3' }, 'No UnifiedPush distributor installed (install the ntfy app, point it at your ntfy server, then try again).');
		if (NP.status === 'denied') return h('div', { class: 'sub mt-3' }, 'Turned off for Build in Android Settings: Apps, Build, Notifications.');
		if (NP.token && NP.posted === NP.token) return h('div', { class: 'sub mt-3' }, 'On for this Android app.');
		if (NP.token && NP.postError) return h('div', { class: 'sub mt-3' }, NP.postError); // build refused the endpoint: the server's message says what to change (e.g. the ntfy default server)
		return h('div', { class: 'row mt-3' }, h('button', { class: 'btn go', type: 'button', onclick: async (e) => {
			e.target.disabled = true; const r = await enableNativePush();
			if (r.status === 'denied') toast('Notifications are off for Build in Android Settings.'); else if (r.status === 'nodistributor') toast('No UnifiedPush distributor installed: install the ntfy app.'); else if (r.token && r.posted === r.token) toast('Notifications are on for the Android app.'); else toast(`Not on yet. ${nativePushDiag()}`, { label: 'OK', ms: 15000, run: () => {} });
			again?.();
		} }, 'Turn on for this Android phone'));
	}
	if (APP_SEND === false) return h('div', { class: 'sub mt-3' }, `This server has no Apple push key, so notifications cannot reach the ${appName()} (the Web Push copy on a Home Screen install still works).`);
	if (NP.status === 'denied') return h('div', { class: 'sub mt-3' }, `Turned off for Build in ${isMacApp() ? 'macOS: System Settings' : 'iOS: Settings'}, Notifications, Build, Allow Notifications.`);
	if (NP.token && NP.posted === NP.token) return h('div', { class: 'sub mt-3' }, `On for this ${appName()}.`);
	return h('div', { class: 'row mt-3' }, h('button', { class: 'btn go', type: 'button', onclick: async (e) => {
		e.target.disabled = true; const r = await enableNativePush();
		if (r.status === 'denied') toast(`Notifications are off for Build in ${osSettings()}.`); else if (r.token && r.posted === r.token) toast(`Notifications are on for the ${appName()}.`); else toast(`Not on yet. ${nativePushDiag()}`, { label: 'OK', ms: 15000, run: () => {} });
		again?.();
	} }, `Turn on for this ${appleDevice()}`));
}

export function initNotices(ctx) {
const { S, TAB, go, openSheet, closeSheet, optBtn, deviceName, chatShown } = ctx;
let settings = null; // App Settings' default level and quiet hours (GET /api/push/state)
const loadSettings = async () => { try { const r = await api('GET', '/api/push/state'); settings = r.settings || null; APP_SEND = Boolean(r.app); APP_SEND_ANDROID = Boolean(r.android); } catch {} return settings; };
if (NATIVE) { window.buildNative ||= {}; window.buildNative.push = (o) => nativePushIn(o).then(() => offer()); appPost({ t: 'push', action: 'state' }); }
// a tapped notification shows its chat here (sw.js routeIn): go() replaces the history entry, where the worker's navigate() added
// one and reloaded the page (Safari keeps a full-window snapshot per entry for the tab's life: memory audit 2026-12-14)
navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.t !== 'route' || !/^#\/[\w/.:%?=&-]*$/.test(e.data.hash || '')) return; try { goHash(e.data.hash); } finally { e.ports?.[0]?.postMessage('ok'); } }); // goHash: hashchange runs, as the reload's did

/* ----- presence ----- */
let lastInput = 0, lastKey = '', lastSent = 0;
const panelMode = /(^|[?&])panel=thought(&|$)/.test(location.search.slice(1));
const chatNow = () => { try { return (chatShown() && S.current) || null; } catch { return null; } }; // app.js may still be starting (TDZ)
function report(force = false) {
	if (panelMode) return; // the Mac app's Quick thought panel is not a place he is reading (js/qt-panel.js)
	const visible = document.visibilityState === 'visible', active = visible && Date.now() - lastInput < 110_000, chat = visible ? chatNow() : null;
	const key = `${visible}|${chat}|${active}`;
	if (!force && key === lastKey && Date.now() - lastSent < 40_000) return;
	lastKey = key; lastSent = Date.now();
	// keepalive: a page being hidden or closed still gets its "not visible" out
	fetch('/api/push/presence', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tab: TAB, visible, chat, active, device: NATIVE ? appName() : deviceName() }) }).catch(() => {});
	if (chat) closeFor(chat);
}
const input = () => { const was = Date.now() - lastInput < 110_000; lastInput = Date.now(); if (!was) report(true); };
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel']) addEventListener(ev, input, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lastInput = Date.now(); report(true); });
addEventListener('pagehide', () => { lastKey = ''; fetch('/api/push/presence', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tab: TAB, visible: false }) }).catch(() => {}); });
addEventListener('hashchange', () => setTimeout(() => report(), 0));
setInterval(() => { if (document.visibilityState === 'visible') report(); }, 45_000);
lastInput = document.visibilityState === 'visible' ? Date.now() : 0;

/* ----- the chat's notifications on this device: closed once it is open ----- */
async function closeFor(sid) {
	try { const reg = await swReady(); if (!reg?.getNotifications) return; for (const n of await reg.getNotifications()) if (n.tag === sid || n.tag?.startsWith(sid + ':')) n.close(); } catch {} // <sid>:said: a chat's notify tool
}
// dismissed anywhere (lib/notify.mjs dismiss: Ben, 2026-12-21, "Dismissing a notification should dismiss it everywhere else"): this page's toast
// for the chat goes, and so do this device's system notifications for it
function gone(sid) {
	if (!sid) return;
	for (const el of stack.querySelectorAll('.notice')) if (el.dataset.sid === sid) el.remove();
	closeFor(sid);
}
// he dismissed a chat's toast here (✕, swipe, or tapped it open): tell build, which clears it everywhere else. A finished toast fading by
// itself, or one replaced by a newer card, is not a dismissal.
const dismissed = (sid) => { if (sid) api('POST', '/api/push/dismiss', { sid }).catch(() => {}); };
function badge() {
	if (!('setAppBadge' in navigator)) return;
	const n = S.sessions.filter((r) => !r.archived && (r.state === 'requires_action' || r.asks > 0)).length;
	(n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

/* ----- the toast stack ----- */
const stack = h('div', { id: 'notices', class: 'notices', role: 'region', 'aria-label': 'Notifications', 'aria-live': 'polite' });
document.body.append(stack);
const KIND_WORD = { ask: 'Needs you', failed: 'Stopped', done: 'Finished' };
function card(it) {
	const open = () => { el.remove(); dismissed(it.sid); if (it.url) { if (it.url.startsWith('/#')) go(it.url.slice(1)); else location.href = it.url; } };
	// the chat's own colour (Ben, 2026-12-04: "the notification toasts should be the color of the chat they come from"): its identicon's, as the open chat's accent
	const el = h('div', { class: `notice k-${it.kind || 'done'}${it.sid ? ' chat' : ''}`, 'data-sid': it.sid || '', 'data-mark-c': it.sid || null, 'data-mark-v': it.sid ? '--nc' : null, style: it.sid ? `--nc:${identColor(it.sid)}` : null },
		h('button', { class: 'nmain', type: 'button', onclick: open, title: 'Open' },
			h('span', { class: 'nkind' }, KIND_WORD[it.kind] || ''), h('b', null, it.title || 'Build'), it.body ? h('span', { class: 'nbody' }, it.body.replace(/^(Needs you|Stopped):\s*/, '')) : null), // the label already says it
		h('button', { class: 'nclose', type: 'button', 'aria-label': 'Dismiss', onclick: () => { el.remove(); dismissed(it.sid); } }, icon('close', 18)));
	swipeAway(el, () => { el.remove(); dismissed(it.sid); }); // swiped away: the same as the X
	return el;
}
function showNotices(items = []) {
	if (document.visibilityState !== 'visible') return;
	for (const it of items) {
		if (it.sid && it.sid === chatNow()) continue; // it is on screen already
		if (it.sid) for (const old of stack.querySelectorAll('.notice')) if (old.dataset.sid === it.sid) old.remove(); // one card per chat
		const el = card(it); stack.prepend(el);
		if (it.kind === 'done') { const drop = () => { if (el.isConnected && el.classList.contains('swiping')) setTimeout(drop, 1000); else el.remove(); }; setTimeout(drop, 6500); } // never pulled from under a finger
		if (it.kind === 'ask' || it.kind === 'failed') { shownAsk = true; offer(); } // a question or failure stays until dismissed (the fallback when no push reached him) and offers notifications once
	}
	for (const extra of [...stack.querySelectorAll('.notice')].slice(4)) extra.remove();
}

/* ----- the one-time offer, after something first needs him (never on load) ----- */
let offering = false, shownAsk = false;
async function offer() {
	if (offering || lsGet('notifyOffer')) return;
	if (NATIVE) return offerApp();
	const homeScreenOnly = IOS && !HOMESCREEN; // iPhone Safari: Web Push only works from the Home Screen app
	if (!homeScreenOnly && (!canPush() || Notification.permission !== 'default' || await pushSub())) return;
	offering = true;
	const done = (v) => { lsSet('notifyOffer', v); el.remove(); offering = false; };
	const el = h('div', { class: 'notice k-offer' },
		h('div', { class: 'nmain' }, h('b', null, homeScreenOnly ? 'Notifications on the iPhone' : 'Get a notification when a chat needs you?'),
			h('span', { class: 'nbody' }, homeScreenOnly ? 'Share, then Add to Home Screen, and open Build from there: then it can notify you when a chat needs you.' : 'Only questions, approvals and errors by default. You can change it per chat with the bell.'),
			h('span', { class: 'nacts' },
				homeScreenOnly ? null : h('button', { class: 'pill-btn go', type: 'button', onclick: async () => { try { await enablePush(deviceName()); toast('Notifications are on for this device.'); done('on'); } catch (e) { fail(e); done('no'); } } }, 'Turn on'),
				h('button', { class: 'pill-btn', type: 'button', onclick: () => done('no') }, homeScreenOnly ? 'OK' : 'Not now'))));
	swipeAway(el, () => el.remove()); // swiped away: gone for this page load, not remembered as Not now (a swipe is less deliberate than a tap)
	stack.prepend(el);
}

// in the app: once build can push to it and iOS has not been asked yet (never on load: after something first needs him)
async function offerApp() {
	if (!shownAsk || NP.status !== 'notDetermined') return;
	offering = true; // before the await: two calls at once must not show two cards
	if (APP_SEND === null) await loadSettings();
	if (!(isAndroid() ? APP_SEND_ANDROID : APP_SEND)) { offering = false; return; }
	const done = (v) => { lsSet('notifyOffer', v); el.remove(); offering = false; };
	const el = h('div', { class: 'notice k-offer' }, h('div', { class: 'nmain' }, h('b', null, 'Get a notification when a chat needs you?'),
		h('span', { class: 'nbody' }, 'Only questions, approvals and errors by default. You can change it per chat with the bell.'),
		h('span', { class: 'nacts' },
			h('button', { class: 'pill-btn go', type: 'button', onclick: async () => { const r = await enableNativePush(); toast(isAndroid() ? (r.status === 'denied' ? 'Notifications are off for Build in Android Settings.' : r.status === 'nodistributor' ? 'No UnifiedPush distributor installed: install the ntfy app.' : 'Notifications are on for the Android app.') : r.status === 'denied' ? `Notifications are off for Build in ${osSettings()}.` : `Notifications are on for the ${appName()}.`); done(r.status === 'denied' || r.status === 'nodistributor' ? 'no' : 'on'); } }, 'Turn on'),
			h('button', { class: 'pill-btn', type: 'button', onclick: () => done('no') }, 'Not now'))));
	swipeAway(el, () => el.remove()); // swiped away: gone for this page load, not remembered as Not now (a swipe is less deliberate than a tap)
	stack.prepend(el);
}

/* ----- the chat's bell ----- */
const bellSvg = (k) => iconSvg(k === 'off' ? 'bellOff' : 'bell', 18);
const levelOf = (st) => st?.notify || settings?.level || 'asks';
function paintBell(st) {
	const b = $('bell'); if (!b) return;
	if (!st?.id) { b.hidden = true; return; }
	b.hidden = false;
	const muted = (st.muteUntil || 0) > Date.now(), lvl = levelOf(st), off = lvl === 'off' || muted;
	b.innerHTML = bellSvg(off ? 'off' : 'on');
	b.classList.toggle('set', Boolean(st.notify) && st.notify !== 'off'); b.classList.toggle('dim', off);
	b.title = `Notifications: ${muted ? `muted until ${new Date(st.muteUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then ` : ''}${LEVEL_NAMES[lvl]}${st.notify ? '' : ' (the default)'}`;
	b.setAttribute('aria-label', b.title);
}
async function bellSheet() {
	const st = S.status; if (!st?.id) return toast('Open a chat first.');
	await loadSettings();
	const id = st.id, set = async (patch, msg) => { try { await api('PATCH', `/api/sessions/${id}`, patch); closeSheet(); toast(msg); } catch (e) { fail(e); } };
	const dflt = settings?.level || 'asks', muted = (st.muteUntil || 0) > Date.now();
	const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(8, 0, 0, 0);
	const sub = canPush() && !NATIVE ? await pushSub() : null;
	openSheet(h('div', null, h('h2', null, 'Notifications for this chat'),
		st.board && !st.notify ? h('div', { class: 'sub mb-2' }, 'A board card: the board tells you when it finishes or needs you. Pick a level to have this chat notify by itself as well.') : null,
		optBtn(!st.notify, `Default: ${LEVEL_NAMES[dflt]}`, 'What App Settings says for every chat.', () => set({ notify: 'default' }, 'This chat follows the default.')),
		['all', 'asks', 'off'].map((k) => optBtn(st.notify === k, LEVEL_NAMES[k], LEVEL_DESC[k], () => set({ notify: k }, `Notifications: ${LEVEL_NAMES[k]}.`))),
		h('h3', null, 'Mute'),
		muted ? optBtn(true, `Muted until ${new Date(st.muteUntil).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, 'Tap to unmute now.', () => set({ muteUntil: null }, 'Unmuted.'))
			: [optBtn(false, 'For 1 hour', 'Only "needs you" comes through meanwhile.', () => set({ muteUntil: Date.now() + 3600_000 }, 'Muted for an hour.')),
				optBtn(false, 'Until tomorrow morning', `Until ${tomorrow.toLocaleString([], { weekday: 'short', hour: 'numeric' })}; only "needs you" comes through.`, () => set({ muteUntil: tomorrow.getTime() }, 'Muted until tomorrow morning.'))],
		NATIVE ? nativePushBox(() => bellSheet())
			: !canPush() ? h('div', { class: 'sub mt-3' }, IOS && !HOMESCREEN ? 'This browser window cannot show notifications: on the iPhone, Add to Home Screen and open Build from there.' : 'This browser cannot show notifications; open pages still get a toast.')
				: !sub ? h('div', { class: 'row mt-3' }, h('button', { class: 'btn go', type: 'button', onclick: async (e) => { e.target.disabled = true; try { await enablePush(deviceName()); toast('Notifications are on for this device.'); bellSheet(); } catch (err) { fail(err); e.target.disabled = false; } } }, 'Turn on for this device')) : null));
}
$('bell')?.addEventListener('click', () => bellSheet().catch(fail));
loadSettings().then(() => paintBell(S.status));
setTimeout(() => report(true), 0); // after app.js has finished starting

return { showNotices, gone, paintBell, bellSheet, badge, report, loadSettings, get settings() { return settings; }, offer };
}
