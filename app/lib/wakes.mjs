// Wake hooks (Ben, 2026-11-26: "make a self wake hook framework"). A chat that has to come back later (after a deploy restarts
// build, when a unit or a file changes, at a time) sets a hook and ENDS its turn; build wakes it by posting a message into the chat.
// Before this, chats kept a background watcher loop running to stay alive, which kept the chat "busy" and made every queued
// deploy wait and give up after 45 min (2026-11-25). A waiting hook is only a record here: it is not in busy() or canSleep().
//
// State: DATA_DIR/wakes.json { wakes: [{ id, chat, by, created, message, when, deadline, state, firedAt, reason }] }.
//   when = { in_s?, at? (epoch ms), after_restart?, commit?, unit?, path?, mode? ('exists'|'gone'|'changed'), base?, boot }
// The hook fires on the FIRST trigger met, or at its deadline (default 24 h, or the time trigger plus 1 h when later; at most 7 days).
// Time triggers share one timer (the earliest due moment); unit and path triggers are polled every 15 s (each check under its own 3 s limit, every stat through nas.mjs's single-flight probe, independent of the time timer), one interval for
// all hooks, only while some hook waits for one. A fired or cancelled hook is kept 7 days, then dropped.
// A chat with a waiting hook keeps its board card in Doing (Board.sync() asks count(); an open question card still wins) and the card says what it waits for.
// A chat that cannot be reached is retried every 15 s, MAX_TRIES (20) times, then the hook fires as "could not reach the chat". Every stat goes through nas.mjs's probe.
// deploy.sh sets its hook on the deploy job's own build-deploy-* unit (ending = the job finished) plus after_restart with the commit; deadline 2 x DEPLOY_WAIT + 20 min.
// Delivery: the state is saved as fired BEFORE the message goes out, so no trigger fires it twice. The message is posted through
// ChatManager.message() with when 'after': after a running turn, never into the middle of it, and the restart hold and the
// working-at-once limit apply as for any message (a held message is in the chat's saved queue and goes out by itself).
// A post that throws is tried again DELIVER_TRIES times in all (redeliverAt, after 30 s, 2 min, 10 min), then given up
// (deliverFailed) with a "failed" notice to the user. A restart between firing and delivering (neither delivered nor deliverError)
// is delivered once at the next boot, if it fired in the last REDELIVER_MS and its text is not already in the chat's queue or
// transcript, marked as a possible repeat (redelivered: never twice). A retry's text carries the same mark.

import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadStateSync, writeJsonAtomic } from './store.mjs';
import { nasStat } from './nas.mjs';

export const MAX_DAYS_S = 7 * 86400;
export const MIN_IN_S = 10;
export const DEFAULT_DEADLINE_S = 86400;
export const MAX_PER_CHAT = 10, MAX_TOTAL = 200;
export const KEEP_MS = 7 * 86400_000;
export const POLL_MS = 15_000;
export const MAX_MESSAGE = 4000;
export const CHECK_MS = 3000, LOOKUP_MS = 5000; // one poll check, and one chat lookup, get this long
export const MAX_TRIES = 20, RETRY_MS = POLL_MS; // a chat that cannot be reached right now is tried again a few times before the hook gives up
export const DELIVER_TRIES = 4, DELIVER_BACKOFF_MS = [30_000, 120_000, 600_000]; // a post that threw: tried again after these, then given up
export const REDELIVER_MS = 3 * 3600_000; // a hook a restart cut off between firing and delivering is delivered at boot only if it fired this recently
export const REPEAT_NOTE = 'sent again after a restart or a failed delivery: this may repeat a wake-up you already got';
const UNIT_RE = /^[A-Za-z0-9@._:-]{1,200}$/;
const UNIT_GRACE_MS = 90_000; // see check()
const DEPLOY_UNIT_GRACE_MS = 600_000; // a deploy's job unit is named before it exists, and the outer run's checks can take minutes on a slow NAS
const LIVE_STATES = new Set(['active', 'activating', 'reloading', 'deactivating']);
export const WAKE_HEAD = /^\[Wake-up ([0-9a-f]{8}) from build: ([^\n]*)\]\n?/;

const withTimeout = (p, ms, what) => new Promise((resolve, reject) => {
	const t = setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms); t.unref?.();
	Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function dur(s) {
	s = Math.round(s);
	if (s < 90) return `${s} s`;
	if (s < 5400) return `${Math.round(s / 60)} min`;
	if (s < 2 * 86400) return `${+(s / 3600).toFixed(s % 3600 ? 1 : 0)} h`;
	return `${Math.round(s / 86400)} days`;
}
const clock = (ms, now) => {
	const d = new Date(ms);
	if (!Number.isFinite(d.getTime()) || !Number.isFinite(new Date(now).getTime())) return '?'; // an invalid date (a hand-edited wakes.json) must not throw
	const t = d.toTimeString().slice(0, 5);
	return d.toDateString() === new Date(now).toDateString() ? t : `${d.toISOString().slice(0, 10)} ${t}`;
};

// systemctl --user is-active: its stdout is the state; a non-zero exit is normal (inactive, failed, unknown unit)
export const defaultSh = (cmd, args, { timeout = 5000 } = {}) => new Promise((resolve) => {
	execFile(cmd, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL' }, (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || '').trim(), error: err && typeof err.code !== 'number' ? err.message : null }));
});
// { size, mtimeMs } | null (not there) | undefined (could not tell: slow or hung mount, or too many probes in flight).
// EVERY stat goes through nas.mjs's probe (one call in flight per path, a global cap, 3 s), NAS or not: onNas() does not know every
// network mount (sshfs, gvfs), and a bare fsp.stat on a hung one leaks a libuv thread per poll.
export async function defaultStat(p) {
	const r = await nasStat(p, { timeoutMs: 3000 });
	if (r.ok) return { size: r.value.size, mtimeMs: Math.floor(r.value.mtimeMs) };
	if (r.err && (r.err.code === 'ENOENT' || r.err.code === 'ENOTDIR')) return null;
	return undefined;
}

export class Wakes {
	constructor({ chat, dataDir, now = Date.now, sh = defaultSh, stat = defaultStat, deployInfo = () => ({}), file, timers = true, pollMs = POLL_MS, checkMs = CHECK_MS, lookupMs = LOOKUP_MS, home = os.homedir() } = {}) {
		this.chat = chat; this.now = now; this.sh = sh; this.stat = stat; this.deployInfo = deployInfo; this.home = home;
		this.file = file || path.join(dataDir, 'wakes.json');
		this.timers = timers; this.pollMs = pollMs; this.checkMs = checkMs; this.lookupMs = lookupMs;
		this.boot = randomBytes(4).toString('hex'); // this process: an after-restart hook made in it waits for the NEXT start
		this.delivering = new Map(); // hook id -> chat id, claimed but not yet handed to the chat
		this.started = false; this.timer = null; this.poller = null; this.pollRound = null;
		const r = loadStateSync(this.file, () => ({ wakes: [] }), { isOk: (v) => Boolean(v) && Array.isArray(v.wakes) }); this.data = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		this.dropInvalid();
		this.prune();
	}
	save() { if (this.readOnly) return false; try { writeJsonAtomic(this.file, this.data); return true; } catch (e) { console.error('[wakes] cannot save:', e.message); return false; } }
	// a hand-edited or damaged wakes.json: entries that could not be scheduled or described are dropped with a log line
	invalid(w) {
		const num = (x) => typeof x === 'number' && Number.isFinite(x);
		if (!w || typeof w !== 'object') return 'not an object';
		if (typeof w.id !== 'string' || !w.id) return 'no id';
		if (typeof w.chat !== 'string' || !w.chat) return 'no chat';
		if (!['waiting', 'fired', 'cancelled'].includes(w.state)) return `bad state ${JSON.stringify(w.state)}`;
		if (!w.when || typeof w.when !== 'object') return 'no trigger';
		if (!num(w.created)) return 'bad created time';
		if (w.state === 'waiting' && !num(w.deadline)) return 'bad deadline';
		if (w.when.at != null && !num(w.when.at)) return 'bad trigger time';
		if (typeof w.message !== 'string') return 'bad message';
		const t = w.when, str = (x) => typeof x === 'string' && x;
		if (t.in_s != null && !num(t.in_s)) return 'bad in_s';
		if (t.after_restart != null && typeof t.after_restart !== 'boolean') return 'bad after_restart';
		if (t.commit != null && !str(t.commit)) return 'bad commit';
		if (t.unit != null && !str(t.unit)) return 'bad unit';
		if (t.path != null && !str(t.path)) return 'bad path';
		if (t.mode != null && !['exists', 'gone', 'changed'].includes(t.mode)) return 'bad mode';
		if (w.retryAt != null && !num(w.retryAt)) return 'bad retryAt';
		if (w.redeliverAt != null && !num(w.redeliverAt)) return 'bad redeliverAt';
		for (const k of ['firedAt', 'endedAt', 'deadline']) if (w[k] != null && !num(w[k])) return `bad ${k}`;
		return null;
	}
	dropInvalid() {
		const keep = [];
		for (const w of this.data.wakes) { const why = this.invalid(w); if (why) console.error(`[wakes] dropping wake ${w?.id ?? '?'} from ${this.file}: ${why}`); else keep.push(w); }
		if (keep.length !== this.data.wakes.length) { this.data.wakes = keep; this.save(); }
	}
	prune() {
		const cut = this.now() - KEEP_MS, n = this.data.wakes.length;
		this.data.wakes = this.data.wakes.filter((w) => w.state === 'waiting' || (w.endedAt || w.firedAt || w.created || 0) > cut);
		if (this.data.wakes.length !== n) this.save();
	}
	waiting(chatId) { return this.data.wakes.filter((w) => w.state === 'waiting' && (!chatId || w.chat === chatId)); }
	// what the board asks: a hook counts as pending until its message has been handed to the chat (deliver() returned), so a card is not
	// judged in the window where the hook is no longer waiting but the woken turn is not yet visible as running
	count(chatId) { return this.waiting(chatId).length + this.owed(chatId).length + [...this.delivering.values()].filter((c) => !chatId || c === chatId).length; } // owed: a failed post still being retried
	all(chatId) { return this.data.wakes.filter((w) => w.chat === chatId); }
	get(id) { return this.data.wakes.find((w) => w.id === id) || null; }

	/* ----- making one ----- */
	expand(p) {
		if (typeof p !== 'string' || !p || p.includes('\0') || p.length > 1000) throw bad('path: an absolute path or one starting with ~/');
		const abs = p === '~' ? this.home : p.startsWith('~/') ? path.join(this.home, p.slice(2)) : p;
		if (!path.isAbsolute(abs)) throw bad('path: an absolute path or one starting with ~/');
		return path.normalize(abs);
	}
	// the time of `at`: epoch ms or an ISO string
	parseAt(at) {
		const ms = typeof at === 'number' ? at : typeof at === 'string' && at.trim() ? (/^\d{10,}$/.test(at.trim()) ? Number(at.trim()) : Date.parse(at)) : NaN;
		if (!Number.isFinite(ms)) throw bad('at: epoch milliseconds or an ISO time such as 2026-11-27T03:15:00');
		return ms;
	}
	async create(chatId, input = {}, { by = 'tool', boot = null } = {}) { // boot: internal only (lib/restart-wakes.mjs at boot): an after-restart hook owed by the server before this one, so this boot fires it
		const now = this.now(), i = input || {}, src = i.when && typeof i.when === 'object' ? i.when : i; // the HTTP body nests triggers under `when`
		const message = typeof i.message === 'string' ? i.message.trim() : '';
		if (!message) throw bad('message: what to tell the chat when it wakes');
		if (message.length > MAX_MESSAGE) throw bad(`message: at most ${MAX_MESSAGE} characters`);
		const when = {}, times = [];
		if (src.in_s != null) {
			const s = Number(src.in_s);
			if (!Number.isFinite(s) || s < MIN_IN_S || s > MAX_DAYS_S) throw bad(`in_s: ${MIN_IN_S} to ${MAX_DAYS_S} seconds (7 days)`);
			when.in_s = s; times.push(now + s * 1000);
		}
		if (src.at != null) {
			const ms = this.parseAt(src.at);
			if (ms < now - 5000) throw bad('at: that time has already passed');
			if (ms > now + MAX_DAYS_S * 1000) throw bad('at: more than 7 days ahead');
			times.push(Math.max(ms, now));
		}
		if (times.length) when.at = Math.min(...times);
		if (src.after_restart != null && typeof src.after_restart !== 'boolean') throw bad('after_restart: true or false');
		if (src.after_restart) when.after_restart = true;
		if (src.commit != null) {
			if (typeof src.commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(src.commit)) throw bad('commit: at least 7 hex characters');
			if (!src.after_restart) throw bad('commit goes with after_restart: true');
			when.commit = src.commit.toLowerCase();
		}
		if (src.unit != null) {
			if (typeof src.unit !== 'string' || !UNIT_RE.test(src.unit) || src.unit.startsWith('-')) throw bad('unit: a systemd user unit name (letters, digits and @ . _ : -), not starting with -');
			when.unit = src.unit;
		}
		if (src.path != null) {
			when.path = this.expand(src.path);
			if (src.exists != null && typeof src.exists !== 'boolean') throw bad('exists: true or false');
			if (src.changed != null && typeof src.changed !== 'boolean') throw bad('changed: true or false');
			when.mode = src.changed ? 'changed' : src.exists === false ? 'gone' : 'exists';
			if (when.mode === 'changed') { const b = await withTimeout(this.stat(when.path), this.checkMs, 'stat of the path').catch(() => undefined); if (b !== undefined) when.base = b; }
		} else if (src.exists != null || src.changed != null) throw bad('exists and changed go with path');
		if (!(when.at || when.after_restart || when.unit || when.path)) throw bad('say what to wake for: in_s, at, after_restart, unit or path');
		// the deadline is a backstop, so it must not undercut a time trigger: by default 24 h, or the trigger time plus 1 h when that is later (7 days at most)
		let dl = when.at != null ? Math.min(Math.max(DEFAULT_DEADLINE_S, Math.ceil((when.at - now) / 1000) + 3600), MAX_DAYS_S) : DEFAULT_DEADLINE_S;
		if (i.deadline_s != null) {
			dl = Number(i.deadline_s);
			if (!Number.isFinite(dl) || dl < MIN_IN_S || dl > MAX_DAYS_S) throw bad(`deadline_s: ${MIN_IN_S} to ${MAX_DAYS_S} seconds (7 days)`);
			if (when.at != null && now + dl * 1000 < when.at) throw bad(`deadline_s: ${dur(dl)} ends before the time trigger (${clock(when.at, now)}); make it later than the trigger, or leave it out`);
		}
		if (this.waiting(chatId).length >= MAX_PER_CHAT) throw bad(`This chat already has ${MAX_PER_CHAT} wake-ups waiting. Cancel one first.`, 409);
		if (this.waiting().length >= MAX_TOTAL) throw bad(`build already has ${MAX_TOTAL} wake-ups waiting.`, 409);
		when.boot = typeof boot === 'string' && boot ? boot : this.boot;
		let id; do id = randomBytes(4).toString('hex'); while (this.get(id));
		const w = { id, chat: chatId, by: ['tool', 'socket', 'cli', 'deploy', 'limit', 'restart'].includes(by) ? by : 'socket', created: now, message, when, deadline: now + dl * 1000, state: 'waiting' };
		this.data.wakes.push(w); this.save();
		this.rearm(); this.changed(w);
		if (when.unit || when.path) this.pollSoon();
		return { id, label: this.label(w), deadline: w.deadline, wake: w };
	}

	/* ----- what a hook says about itself ----- */
	label(w) {
		const t = w.when, now = this.now(), parts = [];
		if (t.after_restart) parts.push(t.commit ? `after the next restart (commit ${t.commit.slice(0, 9)})` : 'after the next restart');
		if (t.in_s != null && t.at === w.created + t.in_s * 1000) parts.push(`in ${dur(t.in_s)}`);
		else if (t.at != null) parts.push(`at ${clock(t.at, now)}`);
		if (t.unit) parts.push(`when ${t.unit} ends`);
		if (t.path) parts.push(t.mode === 'gone' ? `when ${t.path} is gone` : t.mode === 'changed' ? `when ${t.path} changes` : `when ${t.path} appears`);
		return parts.join(' or ') || `at ${clock(w.deadline, now)}`;
	}
	// the earliest time-based moment (a time trigger or the deadline)
	due(w) {
		// an after-restart hook that boot could not fire (the chat lookup failed) is owed its trigger at retryAt, not at its deadline
		if (w.when.after_restart && w.when.boot !== this.boot) return w.retryAt || this.now();
		return Math.max(w.when.at != null ? Math.min(w.when.at, w.deadline) : w.deadline, w.retryAt || 0); // retryAt: the chat could not be reached; not before then
	}
	forChat(chatId) { return this.waiting(chatId).map((w) => ({ id: w.id, label: this.label(w), due: this.due(w) })); }
	// what a sidebar row, the chat header and buildctl show of each waiting hook (task board, 2026-12-11: "sidebar should mark when a
	// wake is scheduled"), soonest first: its trigger kinds, the time trigger, the deadline backstop and the start of its message.
	// `next` is the moment it fires at the latest (the time trigger, else the deadline); past it, still waiting = overdue (the page
	// and buildctl decide that against their own clock: nothing here ticks). Waiting hooks only: one being handed over is no longer shown.
	brief(chatId) {
		return this.waiting(chatId).map((w) => {
			const t = w.when, next = t.at != null ? Math.min(t.at, w.deadline) : w.deadline;
			return { id: w.id, label: this.label(w), kinds: [t.at != null && 'time', t.after_restart && 'restart', t.unit && 'unit', t.path && 'path'].filter(Boolean),
				at: t.at ?? null, deadline: w.deadline, next, created: w.created, by: w.by, message: w.message.length > 240 ? w.message.slice(0, 239) + '…' : w.message };
		}).sort((a, b) => a.next - b.next);
	}
	// a sidebar row's part (ChatManager.list): the count, and the details only on the few rows that have any
	row(chatId) { const b = this.brief(chatId); return b.length ? { wakes: b.length, wakeList: b } : { wakes: 0 }; }
	info(w) { return { id: w.id, chat: w.chat, by: w.by, created: w.created, message: w.message, when: { ...w.when, boot: undefined, base: undefined }, label: this.label(w), deadline: w.deadline, due: this.due(w), state: w.state, ...(w.firedAt ? { firedAt: w.firedAt, reason: w.reason } : {}) }; }
	// the open chat's status (its header and activity panel) and the sidebar's feed: a chat with no view loaded still has a row
	changed(w) { try { const v = this.chat.views?.get?.(w.chat); if (v?.pushStatus) v.pushStatus(); else this.chat.pingFeed?.(); } catch {} }

	/* ----- firing ----- */
	// { v } the chat; { gone: true } it really is gone (archived, or no store entry and no transcript in any account);
	// { error } we could not tell (the session list failing or cold, a view that is not ready yet): the hook keeps waiting.
	async lookup(chatId) {
		let v = null;
		try { v = await withTimeout(this.chat.view(chatId), this.lookupMs, 'looking the chat up'); } catch (e) { return { error: String(e?.message || e) }; }
		if (v) return this.chat.store?.session?.(chatId)?.archived ? { gone: true } : { v };
		try {
			if (this.chat.store?.session?.(chatId)) return { error: 'the chat is known but its view is not ready' };
			if (this.chat.hasTranscript?.(chatId)) return { error: 'the chat has a transcript but its view is not ready' };
		} catch (e) { return { error: String(e?.message || e) }; }
		return { gone: true };
	}
	// Decide one hook: look the chat up, save the state (reason first), and hand back what is left to deliver. null when it was no
	// longer waiting, or the chat could not be reached this time (it waits and is tried again after RETRY_MS, MAX_TRIES times).
	async claim(w, reason, { by } = {}) {
		if (w.state !== 'waiting') return null;
		const r = await this.lookup(w.chat);
		if (w.state !== 'waiting') return null; // another trigger got here while the chat was looked up
		if (r.error) {
			w.tries = (w.tries || 0) + 1;
			if (w.tries < MAX_TRIES) { w.retryAt = this.now() + RETRY_MS; console.error(`[wakes] ${w.id}: cannot reach chat ${w.chat} (try ${w.tries}/${MAX_TRIES}): ${r.error}`); this.rearm(); return null; }
			console.error(`[wakes] ${w.id}: giving up on chat ${w.chat} after ${w.tries} tries: ${r.error}`);
		}
		const v = r.v || null;
		w.state = 'fired'; w.firedAt = this.now(); w.endedAt = w.firedAt; delete w.retryAt;
		w.reason = v ? String(reason).slice(0, 500) : r.error ? 'could not reach the chat' : 'chat gone';
		if (by) w.firedBy = by;
		this.save(); this.rearm(); this.changed(w); // the row's mark goes as it fires, not only once the message is delivered
		if (!v) { w.noChat = true; this.save(); console.log(`[wakes] ${w.id}: chat ${w.chat} is ${r.error ? 'unreachable' : 'gone'}; nothing delivered`); return { w, v: null }; }
		this.delivering.set(w.id, w.chat);
		return { w, v, text: this.text(w) };
	}
	text(w, repeat = false) { return `[Wake-up ${w.id} from build: ${w.reason.replace(/\n/g, ' ')}${repeat ? ` (${REPEAT_NOTE})` : ''}]\n${w.message}`; }
	// fired hooks whose message is still owed: a failed post waiting for its next try (not one being posted right now)
	owed(chatId) { return this.data.wakes.filter((w) => w.state === 'fired' && w.redeliverAt != null && !w.delivered && !w.deliverFailed && !this.delivering.has(w.id) && (!chatId || w.chat === chatId)); }
	// a hook a restart cut off after it was saved as fired and before its post returned: nothing says it was delivered or failed
	cutOff(w, now = this.now()) {
		return w.state === 'fired' && !w.delivered && !w.deliverError && !w.deliverFailed && !w.redelivered && !w.noChat && w.redeliverAt == null
			&& !['chat gone', 'could not reach the chat'].includes(w.reason) && w.firedAt > now - REDELIVER_MS && !this.delivering.has(w.id);
	}
	// its text already reached the chat: in the saved queue (a restart-held or after-turn message goes out by itself) or the transcript
	present(v, w) {
		const head = `[Wake-up ${w.id} from build:`, has = (x) => typeof x?.text === 'string' && x.text.startsWith(head);
		try { return (v.queued || []).some(has) || (v.events || []).some((e) => e?.t === 'user' && has(e)); } catch { return false; }
	}
	// deliver a fired hook again (a retry after a failed post, or once at boot after a restart cut it off), marked as a possible repeat
	async redeliver(w, { boot = false } = {}) {
		if (this.delivering.has(w.id) || w.delivered || w.deliverFailed) return;
		if (boot) { w.redelivered = this.now(); this.save(); } // at most once, even if this boot dies mid-post too
		const r = await this.lookup(w.chat);
		if (r.gone) { w.deliverFailed = true; delete w.redeliverAt; w.deliverError = 'chat gone'; this.save(); this.changed(w); return; }
		if (r.v && this.present(r.v, w)) { w.delivered = true; delete w.redeliverAt; this.save(); console.log(`[wakes] ${w.id}: already in chat ${w.chat}; not sent again`); return; }
		if (!r.v) { this.failed(w, new Error(r.error || 'could not reach the chat')); return; }
		this.delivering.set(w.id, w.chat);
		await this.deliver({ w, v: r.v, text: this.text(w, true) });
	}
	// a post that threw (or a chat that could not be reached for a retry): try again later, or give up and tell the user
	failed(w, e) {
		w.deliverError = String(e?.message || e).slice(0, 300); w.deliverTries = (w.deliverTries || 0) + 1;
		if (w.deliverTries < DELIVER_TRIES) {
			w.redeliverAt = this.now() + DELIVER_BACKOFF_MS[Math.min(w.deliverTries - 1, DELIVER_BACKOFF_MS.length - 1)];
			console.error(`[wakes] ${w.id}: could not post to ${w.chat} (try ${w.deliverTries}/${DELIVER_TRIES}): ${w.deliverError}`);
		} else {
			w.deliverFailed = true; delete w.redeliverAt;
			console.error(`[wakes] ${w.id}: giving up posting to ${w.chat} after ${w.deliverTries} tries: ${w.deliverError}`);
			try { this.chat.notice?.(w.chat, 'failed', { text: `A wake-up could not be delivered to this chat (${w.reason}): ${w.message.split('\n')[0].slice(0, 160)}` }); } catch {}
		}
		this.save(); this.rearm();
	}
	async deliver(job) {
		const { w, v, text } = job;
		if (!v) return;
		try { await this.chat.message(v, { text, when: 'after', system: true, src: 'wake' }); w.delivered = true; delete w.redeliverAt; this.save(); }
		catch (e) { this.failed(w, e); }
		finally { this.delivering.delete(w.id); if (w.redeliverAt != null) this.rearm(); } // owed() skipped it while it was being posted: arm its retry now
		this.changed(w);
	}
	// Fire one hook: reason first, saved, then the message. false when it was no longer waiting (or the chat could not be reached yet).
	async fire(w, reason, opts) {
		const job = await this.claim(w, reason, opts);
		if (!job) return false;
		await this.deliver(job);
		return true;
	}
	cancel(chatId, id) {
		const w = this.get(id);
		if (!w || w.chat !== chatId) throw bad('No such wake-up in this chat.', 404);
		if (w.state !== 'waiting') throw bad(`That wake-up already ${w.state === 'fired' ? 'fired' : 'ended'} (${w.state}).`, 409);
		w.state = 'cancelled'; w.endedAt = this.now(); this.save(); this.rearm(); this.changed(w);
		return w;
	}
	cancelAll(chatId) { const n = this.waiting(chatId).map((w) => this.cancel(chatId, w.id)); return n; }
	async fireNow(chatId, id, note = '') {
		const w = this.get(id);
		if (!w || w.chat !== chatId) throw bad('No such wake-up in this chat.', 404);
		if (w.state !== 'waiting') throw bad(`That wake-up already ${w.state === 'fired' ? 'fired' : 'ended'} (${w.state}).`, 409);
		if (!(await this.fire(w, typeof note === 'string' && note.trim() ? note.trim() : 'fired on request', { by: 'request' })) && w.state === 'waiting') throw bad('Could not reach the chat just now; it is still waiting. Try again in a moment.', 503);
		return w;
	}

	/* ----- the clock ----- */
	// what a restart did: which commit is live, and whether it is the one the hook waited for
	restartReason(w) {
		const live = String(this.deployInfo()?.commit || ''), want = w.when.commit;
		if (!live) return want ? `build restarted; the live commit is not known here (waited for ${want.slice(0, 9)})` : 'build restarted';
		if (!want) return `build restarted; live commit ${live.slice(0, 9)}`;
		const same = live.startsWith(want) || want.startsWith(live.slice(0, want.length)) || live.slice(0, want.length) === want;
		return same ? `build restarted; live commit ${live.slice(0, 9)} matches the ${want.slice(0, 9)} you waited for`
			: `build restarted, but the live commit is ${live.slice(0, 9)}, NOT the ${want.slice(0, 9)} you waited for (the deploy may have been rolled back, or another restart came first)`;
	}
	// at boot, once the chat manager and the board have resumed: after-restart hooks fire, anything that came due while down fires late
	async start() {
		this.started = true;
		try {
			const now = this.now();
			// one hook that cannot be fired (whatever is wrong with it) must not keep the others, or the timers below, from starting
			const go = async (w, reason) => { try { await this.fire(w, reason); } catch (e) { console.error(`[wakes] ${w?.id}: start:`, e?.message || e); } };
			for (const w of this.waiting()) {
				if (w.when.after_restart && w.when.boot !== this.boot) await go(w, this.restartReason(w));
			}
			for (const w of this.waiting()) {
				const late = ' (late: build was down)';
				if (w.when.at != null && w.when.at <= now) await go(w, `${this.timeReason(w, 'at')}${late}`);
				else if (w.deadline <= now) await go(w, `${this.timeReason(w, 'deadline')}${late}`);
			}
			// fired before the restart, never delivered: once, marked as a possible repeat (a retry still owed keeps its time: rearm() below)
			for (const w of this.data.wakes.filter((x) => this.cutOff(x, now))) { try { await this.redeliver(w, { boot: true }); } catch (e) { console.error(`[wakes] ${w.id}: redeliver:`, e?.message || e); } }
		} finally {
			this.rearm();
			if (this.timers) this.pollSoon();
		}
	}
	timeReason(w, kind) {
		if (kind === 'at') return w.when.in_s != null && w.when.at === w.created + w.when.in_s * 1000 ? `the ${dur(w.when.in_s)} you set have passed` : `the time you set (${clock(w.when.at, this.now())}) has come`;
		return `timed out after ${dur((w.deadline - w.created) / 1000)} (no other trigger fired)`;
	}
	// Two independent rounds, so a stuck poll never holds up a time trigger (and the other way round):
	//   tickTime(): time triggers and deadlines that are due. No lock: claim() is safe to run twice for a hook.
	//   tickPoll(): unit and path triggers, one round at a time, each check under its own timeout (a check that does not answer in
	//               checkMs counts as "not met this round").
	// Both decide (look the chat up, save the new state) first and deliver afterwards, so a slow chat.message() holds up neither.
	// tick() runs both: the timer and the poller call them separately, tests call tick().
	async tickTime() {
		const now = this.now(), jobs = [];
		await Promise.all(this.waiting().map(async (w) => {
			if (w.retryAt > now) return;
			// an after-restart hook whose boot-time lookup failed (retryAt set, now passed) is still owed its restart trigger
			const reason = w.when.after_restart && w.when.boot !== this.boot ? this.restartReason(w)
				: w.when.at != null && w.when.at <= now ? this.timeReason(w, 'at') : w.deadline <= now ? this.timeReason(w, 'deadline') : null;
			if (reason) jobs.push(await this.claim(w, reason));
		}));
		await this.deliverAll(jobs);
		await Promise.all(this.owed().filter((w) => w.redeliverAt <= now).map((w) => this.redeliver(w).catch((e) => console.error(`[wakes] ${w.id}: redeliver:`, e.message))));
	}
	async tickPoll() {
		if (this.pollRound) { await this.pollRound; return; }
		this.pollRound = this.pollWork().finally(() => { this.pollRound = null; });
		await this.deliverAll(await this.pollRound);
	}
	async pollWork() {
		const jobs = [], due = this.waiting().filter((w) => w.when.unit || w.when.path);
		const one = async (w) => {
			let reason = null;
			try { reason = await withTimeout(this.check(w), this.checkMs, `check of ${w.id}`); } catch (e) { console.error(`[wakes] ${w.id}:`, e.message); }
			if (reason) jobs.push(await this.claim(w, reason));
		};
		// path checks go through nas.mjs's probe, which refuses a call past 2 in flight: one at a time, so wake hooks never compete
		// with each other for its slots (a slow one costs checkMs, then counts as not met). Unit checks do not use it.
		await Promise.all([
			(async () => { for (const w of due.filter((x) => x.when.path)) await one(w); })(),
			...due.filter((w) => !w.when.path).map(one)]);
		return jobs;
	}
	async deliverAll(jobs) { await Promise.all(jobs.filter(Boolean).map((j) => this.deliver(j).catch((e) => console.error(`[wakes] ${j.w.id}:`, e.message)))); }
	tick() { return Promise.all([this.tickTime(), this.tickPoll()]).then(() => {}); }
	async unitState(unit) {
		const one = async (u) => { const r = await this.sh('systemctl', ['--user', 'is-active', u], { timeout: 5000 }); return r?.stdout ? String(r.stdout).split('\n')[0].trim() : null; };
		const s = await one(unit);
		if (s === null) return null; // systemctl did not answer: unknown, no decision
		if (LIVE_STATES.has(s)) return s;
		// a transient unit started by `systemd-run --on-active` is a timer first: its service is inactive until the timer fires
		if (!/\.(service|timer|scope|socket|target|path|mount|slice)$/.test(unit)) { const t = await one(`${unit}.timer`); if (t && LIVE_STATES.has(t)) return t; }
		return s;
	}
	// the reason this hook should fire now, or null (nothing met, or it could not be told). Decides only; the caller fires.
	async check(w) {
		if (w.state !== 'waiting' || w.retryAt > this.now()) return null;
		const t = w.when;
		if (t.after_restart && t.boot !== this.boot) return this.restartReason(w); // before the unit poll, so a deploy's hook keeps the commit check
		if (t.unit) {
			const s = await this.unitState(t.unit);
			if (s !== null && LIVE_STATES.has(s) && !t.seen) { t.seen = true; this.save(); }
			// a unit not seen live yet may simply not exist yet (a deploy hooks its job's unit before systemd-run creates it): ended only
			// once it was seen live, or after UNIT_GRACE_MS
			else if (s !== null && !LIVE_STATES.has(s) && (t.seen || this.now() - w.created >= (w.by === 'deploy' ? DEPLOY_UNIT_GRACE_MS : UNIT_GRACE_MS))) return `${t.unit} ended (${s})`;
		}
		if (t.path && w.state === 'waiting') {
			const st = await this.stat(t.path);
			if (st === undefined) return null; // could not tell (a slow NAS): ask again next time
			if (t.mode === 'exists' && st) return `${t.path} exists`;
			if (t.mode === 'gone' && !st) return `${t.path} is gone`;
			if (t.mode === 'changed') {
				if (!('base' in t)) { t.base = st; this.save(); return null; } // the first look: this is "before"
				const b = t.base;
				if (Boolean(b) !== Boolean(st) || (b && st && (b.size !== st.size || b.mtimeMs !== st.mtimeMs))) return st ? `${t.path} changed` : `${t.path} was removed`;
			}
		}
		return null;
	}
	rearm() {
		if (!this.timers || !this.started) return;
		clearTimeout(this.timer); this.timer = null;
		const ws = this.waiting(), owed = this.owed();
		if (ws.length || owed.length) {
			const next = Math.min(...ws.map((w) => this.due(w)), ...owed.map((w) => w.redeliverAt)), ms = Math.min(Math.max(next - this.now(), 0) + 20, 2 ** 31 - 1);
			this.timer = setTimeout(() => { this.timer = null; this.tickTime().catch((e) => console.error('[wakes]', e.message)).finally(() => this.rearm()); }, ms);
			this.timer.unref?.();
		}
		const polling = ws.some((w) => w.when.unit || w.when.path);
		if (polling && !this.poller) { this.poller = setInterval(() => this.tickPoll().catch((e) => console.error('[wakes]', e.message)), this.pollMs); this.poller.unref?.(); }
		else if (!polling && this.poller) { clearInterval(this.poller); this.poller = null; }
	}
	pollSoon() { if (!this.timers || !this.started) return; const t = setTimeout(() => { if (this.timers) this.tickPoll().catch(() => {}); }, 1000); t.unref?.(); }
	stop() { clearTimeout(this.timer); clearInterval(this.poller); this.timer = this.poller = null; this.timers = false; }
}
