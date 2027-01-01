// The page's shell: the pop-out windows (a chat in a window of its own, the whole app in one), self-update (the version check, the
// reload that waits until nothing would be lost, the update pill), the Face ID lock screen, and the restart pill with "Restart now".
// Moved verbatim out of app.js (the app.js split, wave 3, 2026-11-27): the top level only declares and imports. initShell() sets up the
// pop-out classes, the self-update listeners and its 5 s interval at the same point of boot as before (nothing registers in between);
// initRestart() runs where the restart pill was, so its 800 ms boot timer is armed at the same point of boot (that is why there are two
// inits). test/boot-stub.mjs checks that order. `stale` and `stuck` are `let`s that app.js owns, read and written through `app`. What
// later inits return (meetDrop, meetBusy, saveDraft, connect) arrives as a wrapper; app.js's own function declarations (go, loadSessions,
// feed) are hoisted, so they come by value.
import { $, h, api, toast, fail, lsGet, appWindows } from '/js/core.js'; import { letter, layoutChar } from '/js/keys.js';
import { askConfirm } from '/js/confirm.js';
export function initShell(ctx) {
const { app, S, $input, go, meetDrop, meetBusy, saveDraft, loadSessions, connect, feed, chatShown, beforePop, syncViewSel } = ctx; // beforePop(chat id?): the viewer hands its file and place to the window about to open
/* pop a conversation out (Ben, 2026-11-17: "control click on a conversation and pop it out into a discrete tabless browser
   window", then "don't need ^ click"): ⌘-click, middle-click or a double-click (js/row-double.js) on a sidebar row (⌃/⌘Enter on a list-focused row) opens /?pop=1#/s/<id> as a
   popup window (no tab strip). That window is the full app with the sidebar gone (html.popout) and the chat's title as the
   window title. One window per chat (named build-pop-<id>): popping the same chat again focuses it. */
const POPOUT = /(^|[?&])pop=1(&|$)/.test(location.search.slice(1));
if (POPOUT) document.documentElement.classList.add('popout');
const POPS = new Map();
/* the whole app in a window of its own (Ben, 2026-11-17): App Settings' "Pop out the whole app" (#popapp) opens /?win=1#<this route>, an
   ordinary main window without tabs; a second press focuses it and moves it to this route. The top bar's ↗ (#popwin) is popOut's, below. */
const APPWIN = /(^|[?&])win=1(&|$)/.test(location.search.slice(1));
if (APPWIN) document.documentElement.classList.add('appwin');
let appWin = null;
// window.open, or in the iPad app a message: the app opens the window (js/native-windows.js)
const winOpen = (url, name, features) => { if (!appWindows()) return window.open(url, name, features); window.webkit.messageHandlers.build.postMessage({ t: 'window', path: url }); return { closed: true, focus() {} }; };
function popWindow() {
	const route = location.hash || '#/';
	const sid = /^#\/s\/([^/?]+)/.exec(route)?.[1];
	const handoff = () => { if (sid && sid === S.current && (S.status?.convo || S.status?.meeting)) go('#/'); if (sid) meetDrop(sid); }; // one voice bar / meeting panel, in the new window (only once it opened); a meeting kept in the background here moves too
	if (appWin && !appWin.closed) { try { if (appWin.location.hash !== route) appWin.location.replace(route); } catch {} appWin.focus(); handoff(); return; }
	const aw = (screen.availWidth || 1440), ah = (screen.availHeight || 900);
	const w = Math.min(1440, Math.max(960, aw - 80)), hh = Math.min(1200, Math.max(600, ah - 60));
	const left = Math.max(0, Math.round((window.screenX || 0) + ((window.outerWidth || w) - w) / 2)), top = Math.max(0, Math.round((window.screenY || 0) + 20));
	const win = winOpen('/?win=1' + route, 'build-app', `popup=yes,width=${w},height=${hh},left=${left},top=${top}`);
	if (!win) { toast('The browser blocked the window: allow pop-ups for this site'); return; }
	handoff(); appWin = win; try { win.focus(); } catch {}
}
function popOut(id) {
	if (!id) return; beforePop?.(id);
	const handoff = () => { if (id === S.current && (S.status?.convo || S.status?.meeting)) go('#/'); meetDrop(id); }; // its voice bar / meeting panel moves to the new window, not one in each (only once it opened)
	const old = POPS.get(id); if (old && !old.closed) { try { if (old.location.hash !== `#/s/${id}`) old.location.replace(`#/s/${id}`); } catch {} old.focus(); handoff(); return; }
	const w = Math.min(980, Math.max(480, (screen.availWidth || 1200) - 80)), hh = Math.min(1100, Math.max(400, (screen.availHeight || 900) - 80));
	const left = Math.max(0, Math.round((window.screenX || 0) + ((window.outerWidth || w) - w) / 2 + 40)), top = Math.max(0, Math.round((window.screenY || 0) + 40));
	if (appWindows()) { winOpen(`/?pop=1#/s/${id}`); handoff(); return; }
	// by name with no URL first: a popup of this chat that another window opened (POPS is per window) is found, not reloaded
	outOfEvent(() => {
		const win = window.open('', `build-pop-${id}`, `popup=yes,width=${w},height=${hh},left=${left},top=${top}`);
		if (!win) { toast('The browser blocked the window: allow pop-ups for this site'); return; }
		let fresh = true; try { fresh = win.location.href === 'about:blank'; } catch {}
		if (fresh) win.location.href = `/?pop=1#/s/${id}`; else { try { if (win.location.hash !== `#/s/${id}`) win.location.replace(`#/s/${id}`); } catch {} }
		handoff();
		POPS.set(id, win); try { win.focus(); } catch {}
	});
}
/* a new window on the home screen (Ben, 2026-12-17: "control-shift-n should pop out a new build chat window showing empty default pane"):
   the tabless popup popOut uses (?pop=1, no sidebar), at #/: "Build", what needs you, the New chat button. A new window each time
   (its own name); a chat started or picked there opens in it. ⌃⇧N / ⌥⇧N (app.js) and the shortcut sheet's "New window". */
let newN = 0;
function popNew() {
	const w = Math.min(980, Math.max(480, (screen.availWidth || 1200) - 80)), hh = Math.min(1100, Math.max(400, (screen.availHeight || 900) - 80));
	const k = ++newN % 6, left = Math.max(0, Math.round((window.screenX || 0) + ((window.outerWidth || w) - w) / 2 + 40 + k * 24)), top = Math.max(0, Math.round((window.screenY || 0) + 40 + k * 24)); // cascade, so a second one is not hidden under the first
	outOfEvent(() => {
		const win = winOpen('/?pop=1#/', `build-new-${Date.now().toString(36)}`, `popup=yes,width=${w},height=${hh},left=${left},top=${top}`);
		if (!win) { toast('The browser blocked the window: allow pop-ups for this site'); return; }
		try { win.focus(); } catch {}
	});
}
// window.open just after the click or key, not inside it: Chrome and Firefox read a ⌘/⌃ still held in the current event as "open a
// tab", whatever the features ask (seen in Firefox 2026-12-03: ⌃Enter popped a chat out into a tab); the user activation covers the timer
function outOfEvent(fn) { setTimeout(fn, 0); }
/* Open in a new window (Ben's task board, 2026-12-03: "cmd-enter on selected links or chats should open in new window. as well as cmd-click").
   ⌘-click on a link, or ⌃/⌘Enter on a focused one, opens its target in a popup window of its own (no tab strip, like popOut) instead of
   here or a tab: a chat link (#/s/<id>: chat chips, follow rows, the Files pane's chats) pops that chat out with popOut; another build
   route (board, jobs, a meeting) opens the whole app there (/?win=1#…); a file link (a path in a reply, a Files pane row) opens the viewer
   alone (/#/view?p=…); a web link opens the page (noopener). Plain clicks and Enter are untouched, and so are ⌘ with ⇧/⌥/⌃ (⌃-click is a
   right-click on a Mac). One capture listener on the window, so it runs before the document's data-route / data-fp handlers and the
   question card's ⌃Enter. The sidebar's rows and search results call popTarget themselves (js/sidebar.js, js/search-all.js). */
function winBox(wMax) {
	const w = Math.min(wMax, Math.max(480, (screen.availWidth || 1200) - 80)), hh = Math.min(1100, Math.max(400, (screen.availHeight || 900) - 80));
	const left = Math.max(0, Math.round((window.screenX || 0) + ((window.outerWidth || w) - w) / 2 + 40)), top = Math.max(0, Math.round((window.screenY || 0) + 40));
	return `popup=yes,width=${w},height=${hh},left=${left},top=${top}`;
}
// t: { route: '#/…' } | { fp: '/path' } | { url: 'https://…' }
function popTarget(t) {
	const chat = t?.route && /^#\/s\/([0-9a-f-]{36})/.exec(t.route)?.[1];
	if (chat) return popOut(chat);
	if (t?.fp || t?.route?.startsWith('#/view?p=')) { let fp = t.fp; try { fp ??= decodeURIComponent(t.route.slice(9)); } catch {} beforePop?.(null, fp || ''); } // a file: if it is the one shown, the window opens at its place
	if (t?.url) { const f = winBox(1280) + ',noopener,noreferrer'; outOfEvent(() => window.open(t.url, '_blank', f)); return; } // noopener: always null back, so no blocked toast
	const url = t?.fp ? '/#/view?p=' + encodeURIComponent(t.fp) : t?.route?.startsWith('#/view?p=') ? '/' + t.route : t?.route != null ? '/?win=1' + (t.route || '#/') : null;
	if (!url) return; const f = winBox(t.fp || t.route.startsWith('#/view') ? 980 : 1440);
	outOfEvent(() => { if (!winOpen(url, '_blank', f)) toast('The browser blocked the window: allow pop-ups for this site'); });
}
// what a link opens, or null: not a link, or a control inside one (the Files pane's pin / copy / hide), or a link that is not a web page
function linkTarget(el) {
	const a = el?.closest?.('a[href], [data-fp]'); if (!a) return null;
	const ctl = el.closest('button, input, select, textarea, [role="button"]'); if (ctl && ctl !== a && a.contains(ctl)) return null;
	if (a.dataset.fp) return { fp: a.dataset.fp };
	if (a.dataset.route != null) return { route: a.dataset.route || '#/' };
	const raw = (a.getAttribute('href') || '').trim();
	if (a.hasAttribute('download') || !raw || (raw[0] === '#' && !raw.startsWith('#/'))) return null; // href="#" with its own onclick (Jobs, Memory file links), an in-page anchor
	let u; try { u = new URL(raw, location.href); } catch { return null; }
	if (!/^https?:$/.test(u.protocol)) return null; // mailto:, javascript:, blob: … stay the browser's
	if (u.origin === location.origin && u.pathname === '/' && u.hash.startsWith('#/')) return { route: u.hash };
	return { url: u.href };
}
/* An inline file preview opens the same way (Ben, 2026-12-09), and a tool step's thumbnail: ⌘-click on a Mac, ⌃-click elsewhere, or a middle
   click. inlineFiles() in js/viewer.js keeps the file on the holder as `_fp`. A link inside a preview stays that link's. docs/features/file-viewer.md */
function inlTarget(el) {
	if (el?.closest?.('a[href], [data-fp]:not(.gthumb)')) return null;
	const box = el?.closest?.('.inl'), fp = box?._fp || el?.closest?.('.gthumb[data-fp]')?.dataset.fp;
	return fp ? { fp } : null;
}
addEventListener('click', (e) => {
	if (e.button || e.altKey || e.shiftKey || e.defaultPrevented) return;
	const t = e.metaKey && !e.ctrlKey ? linkTarget(e.target) || inlTarget(e.target) : e.ctrlKey && !e.metaKey && !MAC ? inlTarget(e.target) : null; if (!t) return;
	e.preventDefault(); e.stopPropagation(); popTarget(t);
}, true);
addEventListener('auxclick', (e) => { if (e.button !== 1 || e.defaultPrevented) return; const t = inlTarget(e.target); if (!t) return; e.preventDefault(); e.stopPropagation(); popTarget(t); }, true);
addEventListener('mousedown', (e) => { if (e.button === 1 && inlTarget(e.target)) e.preventDefault(); }, true); // no autoscroll on a preview
addEventListener('keydown', (e) => {
	if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented) return;
	const el = e.target; if (!el?.matches?.('a[href], [data-fp]')) return; // the focused link itself (a list row's own key is its list's)
	const t = linkTarget(el); if (!t) return;
	e.preventDefault(); e.stopPropagation(); if (!e.repeat) popTarget(t);
}, true);
/* ⌃O (Mac) or ⌥O pops the open chat out, like the top bar's ↗ (Ben, 2026-12-02; why these keys: docs/features/sidebar-and-keyboard.md). On
   e.code: ⌥O types ø on a Mac. Not with a sheet open, in the terminal or another view than chats, or in a popped-out window. */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
if (matchMedia('(pointer: fine)').matches && !POPOUT) {
	$('popwin').title = `Pop out this chat (${MAC ? '⌃' : 'Alt+'}O)`;
	addEventListener('keydown', (e) => {
		if (!letter(e, 'O') || layoutChar(e) || e.metaKey || e.shiftKey || e.isComposing || (e.altKey ? e.ctrlKey : !(e.ctrlKey && MAC)) || !$('sheet').hidden) return;
		if (!chatShown() || e.target?.closest?.('#term, .xterm')) return; // the terminal, board, jobs…: the key is theirs (⌃O and Meta-O are shell keys)
		e.preventDefault(); if (e.repeat) return;
		if (S.current) popOut(S.current); else toast('Open a chat to pop it out.');
	});
}
if (appWindows()) import('/js/native-windows.js').then((m) => m.initNativeWindows({ S, POPOUT, popOut, popTarget, linkTarget, inlTarget, go, closeSheet: ctx.closeSheet, keyList: ctx.keyList }), fail);
/* ---------- self-update ----------
   This page stays open on the phone for days. Streams announce the current build; if it is
   not ours, reload as soon as nothing unsent would be lost. */
// a send still in flight, a Quick thought being typed, a hands-free conversation: the update pill shows and the reload waits (architecture review, 2026-11-25)
function otherTyping() { const a = document.activeElement; return Boolean(a && a !== $input && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.value?.trim()); }
function convoLive() { try { const p = $('convo').querySelector('iframe')?.contentWindow?.voicePhase?.(); return Boolean(p) && p !== 'off'; } catch { return false; } }
const CARD_IN = '.card .qopt.on, .card input:not(:placeholder-shown), .card textarea:not(:placeholder-shown)';
/* What's new (js/whats-new.js, loaded on first use): a beat or {t:'notes'} event carries the newest note id worth a toast; a number
   compare here, the module only when it is newer than this device's wn-told. The same guards as the reload below. */
let wnP = null; const wn = () => (wnP ||= import('/js/whats-new.js').then((m) => m.initWhatsNew({ S, $app: $('app'), go, syncViewSel, loadSessions, canToast: () => $('sheet').hidden && $('toast').hidden && !document.querySelector(CARD_IN) && !meetBusy() && !convoLive() && document.visibilityState === 'visible' }), (e) => { wnP = null; throw e; }));
const wnBeat = (n) => { if (Number(n) > (Number(lsGet('wn-told')) || 0)) wn().then((w) => w.beat(Number(n)), () => {}); };
const wnBack = () => wn().then((w) => w.back());
const wnSettings = (o) => wn().then((w) => w.settings(o), () => {});
// app.js's route(): #/whats-new shows the page (the others go through `hide`); anything else hides it. True when it is ours.
function routeWn(hash, hide) {
	if (hash !== '#/whats-new') { wnP?.then((w) => w.show(false), () => {}); return false; }
	for (const f of hide) f(false);
	wn().then((w) => w.show(true), (e) => fail(e)); return true;
}
function checkVersion(v, notes) {
	if (v && window.BUILD_VERSION && !window.BUILD_VERSION.startsWith('__') && v !== window.BUILD_VERSION) app.stale = true;
	if (notes && !app.stale) wnBeat(notes);
	if (!app.stale) return;
	// never reload over something Sean would lose: a draft, an attachment, an open sheet, a half-answered
	// card, or his place in a conversation he has scrolled up to read
	const cardInProgress = document.querySelector(CARD_IN);
	if (!$input.value.trim() && !S.files.length && $('sheet').hidden && !cardInProgress && app.stuck && document.visibilityState === 'visible' && !meetBusy() && !S.sending && !otherTyping() && !convoLive()) { saveDraft(); location.reload(); return; } // never over a meeting that is listening or watching a screen
	showUpdatePill();
}
// Ben, 2026-11-06 (iterating on build from the home-screen app, which has no reload button): when a new version
// is waiting but the auto-reload above is holding off, say so with a tap-to-reload pill; the draft is kept.
function reloadApp() { saveDraft(); location.reload(); }
function showUpdatePill() {
	if (document.getElementById('update-pill')) return;
	document.body.append(h('button', { id: 'update-pill', type: 'button', onclick: reloadApp }, 'New version · Reload'));
}
// Coming back to the app (home-screen apps resume a frozen page): ask for the version right away instead of
// waiting for the next live-update heartbeat.
async function checkNow() { try { const r = await fetch('/healthz', { cache: 'no-store' }); if (r.ok) checkVersion((await r.json()).version); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNow(); });
addEventListener('pageshow', (e) => { if (e.persisted) checkNow(); });
setInterval(() => { if (app.stale) checkVersion(); }, 5000);

/* ---------- Face ID lock ----------
   Off until a passkey is registered in Settings. Then: one check a week per device, plus a
   fresh one for every danger-list approval. */
const WA = window.SimpleWebAuthnBrowser;
function showLock(msg) { if ($('lock').hidden) { $('lock').hidden = false; S.es?.close(); S.es = null; } $('lock-msg').textContent = msg || 'Locked'; }
async function unlock() {
	$('unlock').disabled = true;
	try {
		const opts = await api('POST', '/api/auth/login/options', { purpose: 'unlock' });
		const response = await WA.startAuthentication({ optionsJSON: opts });
		await api('POST', '/api/auth/login/verify', { response });
		$('lock').hidden = true;
		await loadSessions(); if (S.current) connect(); feed();
	} catch (e) { $('lock-msg').textContent = e.name === 'NotAllowedError' ? 'Cancelled. Tap to try again.' : e.message; }
	$('unlock').disabled = false;
}
// EventSource hides HTTP status codes, so when a stream dies ask whether the lock is why.
async function lockedOut() { try { const st = await api('GET', '/api/auth/state'); S.hasPasskeys = st.hasPasskeys; if (st.hasPasskeys && !st.unlocked) { showLock(); return true; } } catch {} return false; }
const deviceName = () => (/iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows PC' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'A device');
return { POPOUT, APPWIN, popWindow, popOut, popNew, popTarget, checkVersion, reloadApp, WA, showLock, unlock, lockedOut, deviceName, routeWn, wnBack, wnSettings };
}

export function initRestart(ctx) {
const { closeSheet } = ctx;
/* A deploy waiting to restart build, and "Halt everything and restart now" (Ben, 2026-11-18). While deploy.sh waits for the running
   work (restart-pending.json), a bar above the chat says so, with Restart now; App Settings has the same button at any time. The server
   tells the waiting deploy to stop waiting, or restarts build itself (restartNow() in lib/chat.mjs). Every running turn is cut short. */
const RS = { info: null };
async function restartLoad() { try { RS.info = await api('GET', '/api/restart'); } catch { return; } paintRestart(); }
const busyLine = (b) => `${b.title || b.id.slice(0, 8)}: ${b.why}`;
// drawn twice: above the chat, and at the foot of the sidebar for phones (where the sidebar covers the chat; hidden there from 900 px)
function paintRestart() {
	const r = RS.info, waits = (r?.busy || []).filter((b) => b.id !== r.from), n = waits.length; // deploy.sh does not wait for the chat that asked for it
	for (const bar of [$('rsbar'), $('rsbar-side')]) {
		if (!r?.pending) { bar.hidden = true; bar.replaceChildren(); continue; }
		bar.replaceChildren(h('span', { class: 'rs-t' }, r.going || r.now ? 'Build is restarting now. This page reconnects by itself.'
			: `Update waiting${r.by ? ` (${r.by})` : ''}: build restarts when ${n === 1 ? '1 chat finishes' : n ? `${n} chats finish` : 'the running work finishes'}.${r.hold === false ? '' : ' New messages wait for it.'}`),
		r.going || r.now ? null : h('button', { class: 'pill-btn rs-go', type: 'button', title: 'Halt everything and restart now', onclick: () => restartNowAsk() }, 'Restart now'));
		bar.title = n ? waits.map(busyLine).join('\n') : '';
		bar.hidden = false;
	}
}
async function restartNowAsk() {
	let r; try { r = await api('GET', '/api/restart'); } catch (e) { return fail(e); }
	if (r.going) { RS.info = r; paintRestart(); return toast('Build is already restarting.'); }
	const what = r.busy?.length ? `\n\nThis stops, mid-way:\n${r.busy.map((b) => '• ' + busyLine(b)).join('\n')}` : '\n\nNothing is running right now.';
	if (!(await askConfirm({ title: 'Halt everything and restart build now?', body: `${r.pending ? 'The waiting update installs first.' : ''}${what}`.trim(), ok: 'Restart', danger: true }))) return;
	try {
		const x = await api('POST', '/api/restart-now', {});
		toast(x.how === 'going' ? 'Build is already restarting.' : x.how === 'deploy' ? 'Restarting now: the waiting update installs, then build comes back.' : 'Build restarts in a few seconds. This page reconnects by itself.');
		RS.info = { ...r, pending: true, going: true }; paintRestart(); closeSheet();
	} catch (e) { fail(e); }
}
setTimeout(restartLoad, 800);
return { RS, restartLoad, restartNowAsk };
}
