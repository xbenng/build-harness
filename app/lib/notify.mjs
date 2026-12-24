/* Native notifications (Ben, 2026-11-29: "make build harness notifications native, on both web and mobile"; plan in
   docs/research/2026-11-29-native-notifications-plan.md, notes in docs/features/notifications.md).

   One router for everything that tells Ben something happened in a chat. Events come in from the chat manager (a question or
   approval waiting, a turn finished, a failure) and, already worded and batched, from the board, voice and share links
   (`external`). Each event is held briefly, re-checked, and goes out on ONE channel:
     - nothing: a page is showing that chat;
     - an in-app toast ({t:'notice'} on the feed): a page is open and was used in the last ACTIVE_MS;
     - Web Push to every signed-up browser / Home Screen app (lib/push.mjs);
     - nothing reached by push (no device signed up, all refused): the same message as a toast to any open page, however idle.
   There is no other channel: ntfy was dropped from build on 2026-12-15 (Ben: "Remove ntfy from build").
   The native app (a WKWebView, no Web Push) gets Apple Push from build since 2026-11-30 (lib/apns.mjs via lib/push.mjs).
   Ben's pick (2026-11-29): new chats notify only when they need him or fail.

   Per chat (session meta): `notify` = 'all' (needs you, finished, failed) | 'asks' (needs you, failed) | 'off' | absent (the
   default level, settings.level, 'asks' out of the box); `muteUntil` = until then only "needs you" goes out.
   Spam rules: hold then re-check (seen since, answered, started again), one lock-screen entry per chat (tag = chat id), several
   due at once make one push, at most one "finished" per chat per DONE_GAP_MS, at most CAP pushes per CAP_MS (then one "more in
   build" push and quiet until a page is seen), optional quiet hours (only "needs you"), and a board card's push stands for its
   chat's own finish (COVER_MS). Tests inject `webpush` (a stub: no test sends a real push). */
import { writeFileSync, renameSync, chmodSync } from 'node:fs';
import { loadStateSync } from './store.mjs';

export const LEVELS = ['all', 'asks', 'off'];
// decisions too common for the journal (every turn of every chat at the default level), and the ones that say which pages counted
const QUIET_WHY = new Set(['level', 'short', 'board', 'excluded', 'muted', 'outranked']);
const PAGE_WHY = new Set(['toast', 'showing', 'toasted already']);
export const KINDS = { ask: 3, failed: 2, done: 1 }; // priority when two events for one chat are waiting
const LEVEL_KINDS = { all: ['ask', 'failed', 'done'], asks: ['ask', 'failed'], off: [] };
export const HOLD = { ask: 10_000, failed: 10_000, done: 30_000 };
export const DONE_MIN_MS = 20_000; // a turn shorter than this he was watching, or it does not matter
export const DONE_GAP_MS = 5 * 60_000;
export const CAP = 6, CAP_MS = 10 * 60_000;
export const COVER_MS = 120_000;
export const ACTIVE_MS = 120_000; // a page used this recently gets a toast instead of a push
export const EXPLICIT_MAX = 5, EXPLICIT_MS = 60_000; // explicit sends per chat per minute (the notify tool, the test)
export const PRESENCE_MS = 75_000; // a page that has not reported for this long is gone (it reports every 45 s while visible)
export const GONE_GAP_MS = 5_000; // a dismissal echo (the same chat dismissed again this soon, with nothing new shown) is not sent twice
export const OUT_MS = 24 * 3600_000; // a chat's notification older than this is not cleared by looking at the chat (it was likely swiped away unseen by build)
export const ESCALATE_MS = 180_000; // a "needs you" or failure shown only as a toast becomes a push if still unseen this much later
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// 'HH:MM'-'HH:MM' in local time; a window may wrap midnight (23:00-07:00)
export function inQuiet(quiet, now = Date.now()) {
	if (!quiet || !HHMM.test(quiet.from || '') || !HHMM.test(quiet.to || '') || quiet.from === quiet.to) return false;
	const d = new Date(now), m = d.getHours() * 60 + d.getMinutes(), at = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
	const a = at(quiet.from), b = at(quiet.to);
	return a < b ? m >= a && m < b : m >= a || m < b;
}

// notify-style argv (['-t', title, '--click', link, body]) as the board, voice and share links build it -> the same message as fields
export function parsePushArgs(args) {
	const out = { title: '', click: '', body: '' }; const rest = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '-t' || args[i] === '--title') out.title = String(args[++i] ?? '');
		else if (args[i] === '--click') out.click = String(args[++i] ?? '');
		else if (/^-/.test(args[i]) && i + 1 < args.length) i++; // -p, --tags: ignored
		else rest.push(String(args[i]));
	}
	out.body = rest.join(' ');
	return out;
}
// a click link (https://…/#/s/<id>, buildapp://s/<id>, buildapp://board) -> the page PATH a push opens. Never an origin: the service
// worker opens it against its own scope, so a link built from PUBLIC_ORIGIN (http://localhost:3009 in a Docker install) still opens
// the address the phone subscribed from; the iPhone app resolves it against its own server address.
export function pagePath(click) {
	const s = String(click || '');
	let m = /^buildapp:\/\/s\/([\w-]+)/.exec(s); if (m) return { url: `/#/s/${m[1]}`, sid: m[1] };
	m = /^buildapp:\/\/([\w/-]*)/.exec(s); if (m) return { url: m[1] ? `/#/${m[1]}` : '/', sid: null };
	try { const u = new URL(s); const sid = /^#\/s\/([\w-]+)/.exec(u.hash)?.[1] || null; return { url: `${u.pathname}${u.search}${u.hash}` || '/', sid }; } catch { return { url: '/', sid: null }; }
}

export class Notifier {
	/* store: the session store (session(id) -> meta); state(id) -> { state, asks } | null; title(id) -> { project, title };
	   webpush(msg, { skip }) -> number of devices reached (lib/push.mjs: Web Push, APNs, UnifiedPush);
	   feed.send(ev): the global feed (lib/feed.mjs); excluded(id) -> never notify for this chat (the concierge); askCount() -> chats waiting on him */
	constructor({ file, store, state, title, webpush, feed, appClear = null, appInUse = () => false, appFailed = () => false, excluded = () => false, askCount = () => 0, now = () => Date.now(), hold = HOLD } = {}) {
		Object.assign(this, { file, store, stateOf: state, titleOf: title, webpushSend: webpush, feed, appClear, appInUse, appFailed, excluded, askCount, now, hold });
		this.settings = { level: 'asks', quiet: null };
		if (file) { const r = loadStateSync(file, () => ({})); this.settings = cleanSettings({ ...this.settings, ...r.data }); this.readOnly = !r.writable; } // unreadable at start: left as it is, never saved over (lib/store.mjs)
		this.queue = new Map(); // sid -> waiting event
		this.timer = null;
		this.pages = new Map(); // tab -> { visible, chat, at, activeAt }
		this.lastDone = new Map(); // sid -> when its last "finished" went out
		this.sent = []; // when pushes went out (the CAP window)
		this.capped = false; // the "more in build" push went out; quiet until a page is seen
		this.covered = new Map(); // sid -> until when a board/external push stands for this chat's own events
		this.log = []; // the last few decisions, for /api/push/state and tests
		this.outstanding = new Map(); // sid -> { at, app } a toast or push went out for this chat and nobody has dismissed it yet (dismiss below)
		this.goneAt = new Map(); // sid -> when its last "notice-gone" went out (a second dismissal within GONE_GAP_MS is not sent again)
	}

	/* ----- settings ----- */
	setSettings(b = {}) {
		this.settings = cleanSettings({ ...this.settings, ...b });
		if (this.file && !this.readOnly) { const tmp = `${this.file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(this.settings, null, 1)); chmodSync(tmp, 0o600); renameSync(tmp, this.file); }
		return this.settings;
	}
	levelOf(meta = {}) { return LEVELS.includes(meta.notify) ? meta.notify : this.settings.level; }
	// sub: what kind of ask ('card' a non-blocking question card, 'secret', 'question' a blocking one, 'plan', 'approval');
	// danger: a danger-list approval, which always goes out (as Sean's build always pushed it), whatever the level, mute or board
	wants(sid, kind, { sub = null, danger = false } = {}) {
		const meta = this.store.session(sid) || {};
		if (this.excluded(sid)) return 'excluded';
		if (danger) return null;
		// a board-dispatched chat: the board's own push says it finished or that a question card / secret form waits (board.notifyAsk);
		// approvals, plans, blocking questions and failures still come from here. A bell he set himself overrides this.
		if (meta.board && !LEVELS.includes(meta.notify) && (kind === 'done' || (kind === 'ask' && (sub === 'card' || sub === 'secret')))) return 'board';
		const muted = (meta.muteUntil || 0) > this.now();
		if (muted && kind !== 'ask') return 'muted';
		return LEVEL_KINDS[this.levelOf(meta)].includes(kind) ? null : 'level';
	}

	/* ----- presence: every page reports what it shows ----- */
	presence(tab, { visible, chat, active, device } = {}) {
		tab = String(tab || '').slice(0, 40); if (!tab) return;
		const t = this.now(), was = this.pages.get(tab);
		this.pages.delete(tab); // re-inserted last, so the oldest-reporting tab is the one evicted
		if (visible === false) return;
		this.pages.set(tab, { visible: true, chat: typeof chat === 'string' && chat ? chat.slice(0, 80) : null, at: t, activeAt: active ? t : was?.activeAt || 0, device: String(device || was?.device || '').slice(0, 40) || null });
		if (active) this.capped = false; // he is using a page: the cap's silence ends (an idle window's keepalive does not count)
		if (active && this.pages.get(tab).chat) this.dismiss(this.pages.get(tab).chat, 'seen'); // he is using a page on that chat: its notifications elsewhere go
		if (this.pages.size > 50) this.pages.delete(this.pages.keys().next().value);
	}
	livePages() { const t = this.now(); for (const [k, p] of this.pages) if (t - p.at > PRESENCE_MS) this.pages.delete(k); return [...this.pages.values()]; }
	// on screen AND in use: a Mac window left open on a chat stays "visible" after he walks away, and must not swallow that chat's pushes
	showing(sid) { const t = this.now(); return this.livePages().some((p) => p.chat === sid && t - p.activeAt < ACTIVE_MS); }
	active() { const t = this.now(); return this.livePages().some((p) => t - p.activeAt < ACTIVE_MS); }
	// what each open page is doing now (the decision log and GET /api/push/state): device, chat, seconds since input, counts as in use
	pagesNow() { const t = this.now(); return this.livePages().map((p) => ({ device: p.device || 'a page', chat: p.chat, idleS: p.activeAt ? Math.round((t - p.activeAt) / 1000) : null, inUse: t - p.activeAt < ACTIVE_MS })); }

	/* ----- dismissed in one place, gone everywhere (Ben, 2026-12-21, task board: "Dismissing a notification should dismiss it everywhere
	   else"). A chat's toast or push is noted as out (shown); dismissing it anywhere (a toast's ✕, swipe or tap on any page: POST
	   /api/push/dismiss; a browser's system notification swiped away: sw.js notificationclose; using a page on that chat: presence) sends
	   {t:'notice-gone', sid} to every open page (its toast goes, and that device's system notifications for the chat close: js/notices.js)
	   and, when a push went out, a quiet background push to the native apps (appClear: { clear: { sid } }) so they can take theirs off the
	   lock screen. A dismissal by hand also cancels the toast's escalation to a push. Web Push cannot remove a notification on a device
	   with no page open (every push must show one), so a browser that is closed keeps its copy until it is opened. ----- */
	// hand: only a dismissal by hand clears it (an explicit push he asked for: a window open on that chat must not take it off his phone)
	shown(sid, app = false, { hand = false } = {}) {
		if (!sid) return;
		const o = this.outstanding.get(sid); this.outstanding.delete(sid); this.outstanding.set(sid, { at: this.now(), app: app || Boolean(o?.app), hand }); // the newest decides how it may be cleared
		if (this.outstanding.size > 300) this.outstanding.delete(this.outstanding.keys().next().value);
	}
	// by: 'dismissed' (✕, swipe, tap), 'closed' (a system notification swiped away), 'seen' (he is using a page on the chat). -> whether it was sent
	dismiss(sid, by = 'dismissed') {
		if (typeof sid !== 'string' || !sid) return false;
		const hand = by !== 'seen', t = this.now(), o0 = this.outstanding.get(sid), o = o0 && t - o0.at < OUT_MS ? o0 : null;
		if (hand) { const e = this.queue.get(sid); if (e?.toasted) { this.queue.delete(sid); this.schedule(); } } // he saw the toast: no push for it later
		if (o0 && !o) this.outstanding.delete(sid); // too old to say anything about
		if (!hand && (!o || o.hand)) return false; // nothing of this chat's is showing anywhere (presence reports this every 45 s), or only a push he asked for
		this.outstanding.delete(sid);
		if (!o && t - (this.goneAt.get(sid) || 0) < GONE_GAP_MS) return false; // the echo of one already sent (a page's own close firing again)
		this.goneAt.set(sid, t); if (this.goneAt.size > 300) this.goneAt.delete(this.goneAt.keys().next().value);
		if (this.feed) this.feed.send({ t: 'notice-gone', sid });
		if (o?.app && this.appClear) Promise.resolve().then(() => this.appClear(sid)).catch((e) => console.error('[notify] clear', e?.message || e));
		this.note(sid, '-', `cleared (${by})`, o?.app ? { apps: true } : {});
		return true;
	}

	/* ----- explicit: Ben asked for it (the Settings test, a chat's notify tool) ----- */
	// No hold, no presence check, no quiet hours or caps: he asked, so it goes to every device now, and says what each one did.
	// (2026-12-14: the Concierge's test push went through Claude Code's own PushNotification tool, whose "user present" rule and
	// missing transport meant it could never reach him; chats now use this, via mcp__build__notify.)
	// At most EXPLICIT_MAX per EXPLICIT_MS for each chat (and for the Settings test / route without one): a looping chat must not flood
	// the phone (review, 2026-12-14). Its own tag (<chat>:said), so it never replaces that chat's "needs you" on the lock screen.
	async explicit(sid, { title = '', body = '', why = 'explicit' } = {}) {
		const key = sid || '-', t = this.now(), recent = (this.explicitAt.get(key) || []).filter((x) => t - x < EXPLICIT_MS);
		if (recent.length >= EXPLICIT_MAX) { this.note(sid, 'explicit', `limited (${why})`); return { sent: 0, results: [], limited: true }; }
		recent.push(t); this.explicitAt.set(key, recent); if (this.explicitAt.size > 200) this.explicitAt.delete(this.explicitAt.keys().next().value);
		const { project, title: chat } = sid ? (this.titleOf?.(sid) || {}) : {};
		const msg = { title: clip(title || (sid ? `${project || 'Home'}: ${clip(chat || 'a chat', 70)}` : 'Build'), 120), body: clip(body || 'A notification from build.', 900), url: sid ? `/#/s/${sid}` : '/', tag: sid ? `${sid}:said` : 'build-test', renotify: true };
		// a chat's: the expanded view shows that chat's last message (and Reply messages it); the banner keeps what was said
		if (sid) msg.rich = { sid, kind: 'done', chat: clip(chat || 'a chat', 120), project: project || 'Home', text: this.lastReply?.(sid) || msg.body };
		let r = { sent: 0, results: [] };
		try { const out = await this.webpushSend({ ...msg, badge: this.askCount() }, { detail: true }); r = typeof out === 'number' ? { sent: out, results: [] } : { sent: out?.sent || 0, results: out?.results || [] }; }
		catch (e) { r.error = e.message; console.error('[notify] explicit', e.message); }
		const toast = (!r.sent || this.appBad()) && this.toastTo([{ ...msg, sid, kind: 'ask' }]); // he asked for it and nothing reached him: it stays on the page like a question
		if (sid && (r.sent || toast)) this.shown(sid, Boolean(r.sent), { hand: true });
		this.note(sid, 'explicit', r.sent ? `sent (${why})` : `nothing reached (${why})`, { devices: r.results.filter((x) => x.ok).map((x) => x.device), toast });
		return { ...r, toast };
	}
	// nothing reached by push: the same words as a toast on any open page (the feed reaches every one, idle or not). -> whether a page was told
	// items keep their own kind and chat (ask/failed toasts stay on the page until dismissed and offer "turn on notifications"; the page does that)
	toastTo(items) {
		if (!this.feed || !items.length) return false;
		this.feed.send({ t: 'notice', items: items.map((it) => ({ sid: it.sid || null, kind: it.kind || 'done', title: it.title, body: clip(it.body, 300), url: it.url })) });
		for (const it of items) this.shown(it.sid);
		return true;
	}
	// the iPhone app is the device he is using and Apple refused its push just now: another device (a Mac's Web Push) may still have counted as
	// "reached", so the phone would get nothing while the log says push. A toast on any open page covers it.
	appBad() { return Boolean(this.appInUse() && this.appFailed()); }
	explicitAt = new Map(); // key -> recent explicit sends (the limit above)

	/* ----- events from chats ----- */
	// kind: 'ask' (a question card, approval, plan or secret form), 'done' (a turn ended), 'failed' (an error result, the process died)
	// full: the longer text for the iPhone app's expanded view (the whole reply, the question); card: a question card's
	// {reqId, question, options, multi, count}, so the notification can answer it (2026-12-13, Ben: "expanded view and reply")
	// questions + reqId (a question card) and events (a finished turn) are the raw forms; full and card are derived from them here
	event(sid, kind, { text = '', durationMs = null, sub = null, danger = false, full = '', card = null, questions = null, reqId = null, events = null } = {}) {
		if (!KINDS[kind] || !sid) return false;
		// the expanded view shows the chat's last message (Ben, 2026-12-14: "long press should show the last message text", "while
		// replying"): a question after the message that led to it, a failure with the message before it. The last message is capped (1,200) so a
		// question still fits the push (apnsPayload keeps the start of the text).
		const last = events ? replyFull(events) : '', lead = last.length > 1200 ? last.slice(0, 1199).trimEnd() + '…' : last; // line breaks kept
		if (questions && reqId) { full ||= [lead, askText(questions)].filter(Boolean).join('\n\n'); card ||= cardOf(reqId, questions); }
		if (kind === 'done') full ||= last;
		if (kind === 'failed' && last) full ||= `${text}\n\nLast message:\n${lead}`;
		if (kind === 'done' && durationMs != null && durationMs < DONE_MIN_MS) return this.note(sid, kind, 'short');
		const why = this.wants(sid, kind, { sub, danger }); if (why) return this.note(sid, kind, why);
		const old = this.queue.get(sid);
		if (old && KINDS[old.kind] > KINDS[kind]) return this.note(sid, kind, 'outranked');
		this.queue.set(sid, { sid, kind, sub, text: clip(text, 300), full: String(full || '').slice(0, 3000), card: cleanCard(card), at: this.now(), due: this.now() + (this.hold[kind] ?? 10_000) });
		this.schedule();
		return true;
	}
	// every decision, newest last (GET /api/push/state shows them); the ones that are not routine also go to the journal with the pages
	// that counted, so "why did nothing buzz?" has an answer (2026-12-14)
	note(sid, kind, why, extra = {}) {
		const pages = PAGE_WHY.has(why) ? this.pagesNow().filter((p) => p.inUse) : undefined;
		const e = { sid, kind, why, at: this.now(), ...(pages ? { pages } : {}), ...extra };
		this.log.push(e); if (this.log.length > 60) this.log.shift();
		if (!QUIET_WHY.has(why)) console.log(`[notify] ${sid ? sid.slice(0, 8) : '-'} ${kind}: ${why}${pages ? ` (in use: ${pages.map((p) => `${p.device}${p.chat ? ' on ' + p.chat.slice(0, 8) : ''}, ${p.idleS}s`).join('; ') || 'none'})` : ''}${extra.devices ? ` → ${Array.isArray(extra.devices) ? extra.devices.join(', ') || 'no device' : extra.devices + ' device(s)'}` : ''}${extra.toast ? ' (toast sent instead)' : ''}`);
		return false;
	}
	schedule() {
		clearTimeout(this.timer); this.timer = null;
		if (!this.queue.size) return;
		const next = Math.min(...[...this.queue.values()].map((e) => e.due));
		this.timer = setTimeout(() => this.flush().catch((e) => console.error('[notify] flush', e.message)), Math.max(0, next - this.now()));
		this.timer.unref?.();
	}
	// is it still worth saying? (he looked, it was answered, the chat started again)
	stale(e) {
		const meta = this.store.session(e.sid) || {}, st = this.stateOf?.(e.sid) || {};
		if ((meta.seenAt || 0) >= e.at) return 'seen';
		if (this.showing(e.sid)) return 'showing';
		if ((this.covered.get(e.sid) || 0) > this.now()) return 'covered';
		if (e.kind === 'ask' && st.state !== 'requires_action' && !(st.asks > 0)) return 'answered';
		if (e.kind === 'done' && st.state === 'running') return 'moved on';
		if (e.kind === 'done' && this.now() - (this.lastDone.get(e.sid) || 0) < DONE_GAP_MS) return 'gap';
		return null;
	}
	async flush() {
		const t = this.now(), due = [];
		for (const [sid, e] of this.queue) if (e.due <= t) { this.queue.delete(sid); const why = this.stale(e); if (why) this.note(sid, e.kind, why); else due.push(e); }
		this.schedule();
		if (!due.length) return 0;
		const items = due.sort((a, b) => KINDS[b.kind] - KINDS[a.kind] || a.at - b.at).map((e) => ({ ...this.word(e), ev: e }));
		return this.out(items, { chat: true });
	}
	word(e) {
		const { project, title } = this.titleOf?.(e.sid) || {};
		const head = `${project || 'Home'}: ${clip(title || 'a chat', 70)}`;
		const body = e.kind === 'ask' ? `Needs you${e.text ? ': ' + e.text : ''}` : e.kind === 'failed' ? `Stopped${e.text ? ': ' + e.text : ''}` : (e.text || 'Finished.');
		// rich: what the iPhone app's expanded view and Reply need; approvals, plans and secret forms get none (tap to open: Face ID, forms)
		const replyable = e.kind !== 'ask' || e.sub === 'card' || e.sub === 'question';
		const rich = replyable ? { sid: e.sid, kind: e.kind, chat: clip(title || 'a chat', 120), project: project || 'Home', text: e.full || e.text || '', ...(e.kind === 'ask' && e.card ? { card: e.card } : {}) } : null;
		return { sid: e.sid, kind: e.kind, title: head, body: clip(body, 400), url: `/#/s/${e.sid}`, line: `${clip(title || 'a chat', 60)}: ${clip(body, 120)}`, rich };
	}

	/* ----- already-worded pushes from the board, voice and share links (notify-style argv) ----- */
	// why: the sender's name in the log; sw: its own off switch (BOARD_NOTIFY, VOICE_NOTIFY, ...), '0' turns it off
	// toast: false = always a push (voice answers: he has left the voice page; a Mac tab in use is not where he is)
	async external(args, { kind = 'done', why = 'push', sw = null, toast = true } = {}) {
		if (sw && process.env[sw] === '0') return 0; // the sender's own off switch covers Web Push and toasts too
		const m = parsePushArgs(args), { url, sid } = pagePath(m.click);
		if (sid) this.covered.set(sid, this.now() + COVER_MS);
		if (sid) { const e = this.queue.get(sid); if (e && KINDS[e.kind] <= KINDS.done) this.queue.delete(sid); } // the board's push says it better
		if (sid && this.showing(sid)) { this.note(sid, kind, 'showing'); return 0; }
		// a board card's chat that finished or failed: Reply messages it. Not its "needs you" (a question card or a SECRET FORM: a
		// typed reply would land in the transcript; review 2026-12-13), which only opens the chat
		const rich = sid && kind !== 'ask' ? { sid, kind, chat: m.title || 'Build', project: '', text: m.body.slice(0, 3000) } : null;
		return this.out([{ sid, kind, title: m.title || 'Build', body: m.body, url, line: m.body.split('\n')[0], why, rich }], { chat: false, toast });
	}

	/* ----- delivery: toast, Web Push / APNs, toast fallback ----- */
	async out(items, { chat, toast = true }) {
		const t = this.now();
		const delivered = (list) => { for (const it of list) if (it.kind === 'done' && it.sid) this.lastDone.set(it.sid, t); };
		if (toast && this.active()) {
			// an escalation that finds him active again: the toast was already shown, nothing more
			const fresh = items.filter((it) => !it.ev?.toasted);
			for (const it of items) if (it.ev?.toasted) this.note(it.sid, it.kind, 'toasted already');
			if (!fresh.length) return 0;
			if (this.feed) this.feed.send({ t: 'notice', items: fresh.map(({ sid, kind, title, body, url }) => ({ sid, kind, title, body: clip(body, 300), url })) });
			for (const it of fresh) { this.note(it.sid, it.kind, 'toast'); this.shown(it.sid); }
			delivered(fresh);
			// a toast he may not see (he walks away right after): "needs you" and failures come back as a push if still unseen and true
			for (const it of fresh) if (it.ev && (it.kind === 'ask' || it.kind === 'failed') && !this.queue.has(it.sid)) this.queue.set(it.sid, { ...it.ev, toasted: true, due: t + ESCALATE_MS });
			this.schedule();
			return fresh.length;
		}
		if (inQuiet(this.settings.quiet, t)) { items = items.filter((it) => it.kind === 'ask'); if (!items.length) return 0; }
		this.sent = this.sent.filter((x) => t - x < CAP_MS);
		const urgent = items.some((it) => it.kind === 'ask'); // only "needs you" passes the cap (N chats failing on one expired login stay capped)
		if (chat && this.sent.length >= CAP && !urgent) {
			if (this.capped) { for (const it of items) this.note(it.sid, it.kind, 'capped'); return 0; }
			this.capped = true;
			items = [{ sid: null, kind: 'done', title: 'Build', body: 'More updates are waiting in build. No more notifications until you open it.', url: '/', line: '' }];
		}
		let msg;
		if (items.length === 1) { const it = items[0]; msg = { title: it.title, body: it.body, url: it.url, tag: it.sid || it.url, renotify: it.kind === 'ask', sid: it.sid, rich: it.rich || null }; }
		else {
			const n = (k) => items.filter((it) => it.kind === k).length;
			const parts = [[n('ask'), 'need you'], [n('failed'), 'stopped'], [n('done'), 'finished']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
			msg = { title: `Build: ${items.length} chats, ${parts.join(', ')}`, body: items.map((it) => it.line).join('\n').slice(0, 1200), url: '/', tag: 'build-summary', renotify: urgent, sid: null };
		}
		this.sent.push(t);
		delivered(items);
		return this.deliver(msg, items);
	}
	async deliver(msg, items = []) {
		let reached = 0;
		// push.send leaves an iPhone's Web Push copy out when the native app was reached (one buzz per phone)
		try { reached = await this.webpushSend({ title: msg.title, body: msg.body.slice(0, 900), url: msg.url, tag: msg.tag, renotify: msg.renotify, badge: this.askCount(), ...(msg.rich ? { rich: msg.rich } : {}) }); }
		catch (e) { console.error('[notify] web push', e.message); }
		if (reached && msg.sid) this.shown(msg.sid, true); // one chat's push (a summary's tag is not one chat's: dismissing a chat leaves it)
		// nothing took it: a toast on whatever page is open (it may be idle; a push-less install has only that)
		const appBad = this.appBad(), toast = (!reached || appBad) && this.toastTo(items);
		for (const it of items) this.note(it.sid, it.kind, reached ? (appBad ? 'push, app failed' : 'push') : toast ? 'toast fallback' : 'nothing reached', { devices: reached, ...(appBad ? { appFailed: true, toast } : {}) });
		return reached ? 1 : 0; // callers (login expiry, recap) treat 0 as "not delivered" and retry or say so
	}
}

// from AskUserQuestion's questions: the card a notification can answer, and the text the expanded view shows
export function cardOf(reqId, questions = []) {
	const qs = Array.isArray(questions) ? questions : [], q = qs[0] || {};
	return cleanCard({ reqId, question: q.question || q.header || '', options: (q.options || []).map((o) => o?.label || o), multi: q.multiSelect, count: qs.length });
}
export function askText(questions = []) {
	return (Array.isArray(questions) ? questions : []).map((q) => [q.question || q.header || '', ...(q.options || []).map((o) => `• ${o?.label || o}${o?.description ? ` (${o.description})` : ''}`)].filter(Boolean).join('\n')).join('\n\n').slice(0, 3000);
}

// the turn's last reply in full (a view's events), for the iPhone app's expanded notification (apnsPayload cuts it to fit)
export function replyFull(events = []) {
	for (let i = events.length - 1; i >= 0 && i > events.length - 60; i--) {
		const e = events[i];
		if (e.t === 'assistant' && !e.parent) { const b = [...e.blocks].reverse().find((x) => x.type === 'text' && x.text?.trim()); if (b) return String(b.text).trim().slice(0, 3000); }
		if (e.t === 'user') return '';
	}
	return '';
}

// a question card as the notification needs it: one question's text and option labels (at most 6, each short); null if unusable
export function cleanCard(c) {
	if (!c || typeof c !== 'object' || !c.reqId) return null;
	// question and labels are sent back as the answer (keyed by the question's exact text): never cut them (review, 2026-12-13);
	// one that makes the push too big loses the card instead (apnsPayload)
	const options = (Array.isArray(c.options) ? c.options : []).map((o) => String(typeof o === 'string' ? o : o?.label || '').trim()).filter(Boolean).slice(0, 6);
	return { reqId: String(c.reqId).slice(0, 80), question: String(c.question || ''), options, multi: Boolean(c.multi), count: Math.max(1, Number(c.count) || 1) };
}

export function cleanSettings(s = {}) {
	const q = s.quiet && HHMM.test(s.quiet.from || '') && HHMM.test(s.quiet.to || '') && s.quiet.from !== s.quiet.to ? { from: s.quiet.from, to: s.quiet.to } : null;
	return { level: LEVELS.includes(s.level) ? s.level : 'asks', quiet: q };
}
