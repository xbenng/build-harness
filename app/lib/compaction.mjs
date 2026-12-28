/* When a chat compacts its context (Ben's task board, 2026-12-13, after the native-tools and context audit,
   docs/research/2026-12-13-native-vs-build-tools-audit.md part 2): chats ran in a 1M window and compacted near 967k, only 12 times in
   two weeks; 62 % of all build input came from requests over 300k, the Concierge alone sent 620M input tokens at an average of 376k.
   So each chat gets an "Auto-compact at" point: its own pick, else the one default from App Settings, else the built-in 400k.
   (Defaults by kind of chat came first and went the same day: Ben, 2026-12-13, "just should have one default autocompact setting",
   "each chat then has its own".)

   How the CLI does it (Claude Code 2.1.325 in the Agent SDK 0.3.325, measured with getContextUsage, 2026-12-13):
   - the `autoCompactWindow` setting (flag layer: options.settings) is the window; compaction fires 33k below it (the summary reserve):
     window 1M → 967k, 200k → 167k, 100k → 67k. Valid windows are 100k to 1M (the CLI clamps anything outside).
   - it is read when the process starts: applyFlagSettings({autoCompactWindow}) on a running process changes nothing. So a new value
     reaches a running chat at its next message, which starts a fresh process on the same conversation (compactStale, like an edited
     system prompt). `autoCompactEnabled: false` does work live; the loop guard below uses only that.
   - CLAUDE_CODE_AUTO_COMPACT_WINDOW in the environment outranks the setting, so build drops it from a chat's env when it sets one.
   The value build stores is where compaction FIRES ("compact at 200k"); the window it passes is that plus the reserve.
   Values: a number of tokens (FLOOR..MAX_AT), 'off' (never automatically; /compact still works), 'auto' (Claude Code's own, ~967k).
   Pure apart from CompactLog (an async append) and the live calls in onBoundary/setCompact/compactNow; nothing runs at import. */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const RESERVE = 33_000; // the CLI's summary reserve below the window
export const SDK_MIN = 100_000, SDK_MAX = 1_000_000; // the CLI's valid autoCompactWindow range
export const FLOOR = 70_000; // the lowest "compact at": the SDK's smallest window (100k) fires at 67k; rounded up (60k cannot be had)
export const MAX_AT = SDK_MAX - RESERVE; // 967k: the same as 'auto' on a 1M model
export const COOLDOWN_MS = 10 * 60_000; // no second automatic compaction within this long of the last one (loop guard)
export const REFILL_COOLDOWN_MS = 60 * 60_000; // …and this long when a compaction left the chat at 75 % or more of its point (too low for it)
// the built-in default, for every chat and scheduled run with no pick of its own: the audit's recommendation for worker chats
export const DEFAULT = 400_000;
export const PRESETS = ['off', 100_000, 200_000, 400_000, 600_000, 800_000];

const k = (n) => `${Math.round(n / 1000)}k`;
export const label = (v) => (v === 'off' ? 'Off' : v === 'auto' ? "Claude Code's own (~967k)" : typeof v === 'number' ? k(v) : 'Default');

/* A value from a page, buildctl or prefs: 'default' (only where allowDefault) → null, 'off', 'auto', or tokens as a number or "200k" / "0.4M"
   / "200000". Throws a 400 for anything else, and for a number outside FLOOR..MAX_AT (so a very low point is refused, never clamped quietly). */
export function cleanAt(v, { allowDefault = true } = {}) {
	if (v === null || v === undefined || v === 'default') { if (allowDefault) return null; throw bad('a value is needed'); }
	if (v === 'off' || v === 'auto') return v;
	let n = v;
	if (typeof v === 'string') { const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(v); if (!m) throw bad(`"${v.slice(0, 20)}" is not a size: use e.g. 200k, off, auto${allowDefault ? ' or default' : ''}`); n = Number(m[1]) * (m[2].toLowerCase() === 'm' ? 1e6 : m[2].toLowerCase() === 'k' ? 1000 : 1); }
	if (typeof n !== 'number' || !Number.isFinite(n)) throw bad('not a size');
	n = Math.round(n / 1000) * 1000;
	if (n < FLOOR) throw bad(`At least ${k(FLOOR)}: Claude Code's smallest window compacts at 67k, and a lower point would compact again right away.`);
	if (n > MAX_AT) throw bad(`At most ${k(MAX_AT)} (a 1M window compacts there anyway): use auto for that.`);
	return n;
}
const bad = (m) => Object.assign(new Error(m), { status: 400 });

// the kind of chat a session is: only for the usage log (one default covers every kind)
export const kindOf = (meta = {}) => (meta.concierge ? 'concierge' : meta.convo ? 'convo' : meta.origin === 'job' ? 'job' : 'worker');
const valid = (v) => v === 'off' || v === 'auto' || (typeof v === 'number' && v >= FLOOR && v <= MAX_AT);
/* The one default: App Settings' pick (prefs.compact, checked when saved) over the built-in. prefs.compact from before 2026-12-13's
   change is an object by kind: its `worker` value ("every other chat") is the default it meant. */
export function defaultOf(pc) {
	const v = pc && typeof pc === 'object' ? pc.worker : pc;
	return valid(v) ? v : DEFAULT;
}
// where this chat compacts: its own pick, else the default → { value, source: 'chat' | 'default', kind }
export function resolve(meta = {}, prefs = null) {
	const kind = kindOf(meta), own = meta.compactAt;
	if (valid(own)) return { value: own, source: 'chat', kind };
	return { value: defaultOf(prefs), source: 'default', kind };
}
// what the CLI is given for a value (options.settings, merged with any other flag setting)
export function sdkSettings(value) {
	if (value === 'off') return { autoCompactEnabled: false };
	if (typeof value === 'number') return { autoCompactWindow: Math.min(SDK_MAX, Math.max(SDK_MIN, value + RESERVE)) };
	return {}; // 'auto': Claude Code's own window for the model
}
export const keyOf = (value) => String(value);

/* Live's start: resolve, set the flag settings and drop the env overrides that would outrank them. -> the record kept on the Live. */
export function startCompact(meta, prefs, env) {
	const r = resolve(meta, prefs), settings = sdkSettings(r.value);
	if (r.value !== 'auto') { delete env.CLAUDE_CODE_AUTO_COMPACT_WINDOW; delete env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE; delete env.DISABLE_AUTO_COMPACT; }
	return { ...r, key: keyOf(r.value), settings, lastAuto: 0, paused: null };
}
// an idle process started with another point than the chat has now: the next message starts a fresh one (ChatManager.start)
export function compactStale(mgr, v, busy) {
	const live = v.live;
	if (!live?.compact || live.local || busy || v.queued.length) return false;
	return keyOf(resolve(mgr.store.session(v.id) || {}, mgr.compactPrefs).value) !== live.compact.key;
}
// what status() carries for the page and buildctl
export function compactStatus(mgr, v) {
	const meta = mgr.store.session(v.id) || {}, r = resolve(meta, mgr.compactPrefs), live = v.live?.compact;
	return { at: r.source === 'chat' ? r.value : null, value: r.value, source: r.source, dflt: defaultOf(mgr.compactPrefs),
		...(live ? { running: live.value, pending: live.key !== keyOf(r.value) } : {}), ...(live?.paused ? { pausedUntil: live.paused.until } : {}), floor: FLOOR, max: MAX_AT,
		...(Array.isArray(meta.compacts) && meta.compacts.length ? { last: meta.compacts.at(-1) } : {}) }; // the last compaction { at, trigger, pre, post, point } (the context card, js/ctx-card.js)
}

/* The chat's pick (PATCH compactAt, buildctl set_compaction). Stored at once; a running process takes it at the next message (compactStale).
   -> { value, applies: 'now' | 'next-turn' } */
export function setCompact(mgr, v, raw) {
	const at = cleanAt(raw);
	const m0 = mgr.store.session(v.id) || {};
	mgr.store.upsertSession(v.id, { compactAt: at ?? undefined, origin: m0.origin || 'adopted', cwd: v.cwd });
	const r = resolve(mgr.store.session(v.id) || {}, mgr.compactPrefs);
	v.pushStatus();
	return { value: r.value, source: r.source, applies: !v.live || v.live.compact?.key === keyOf(r.value) ? 'now' : 'next-turn' };
}

/* Compact now (the chat menu, /compact and /compact-note, buildctl set_compaction now): `/compact` as a message that waits for the turn to end (never mid-tool-call).
   note: Compact and keep a summary note: the summary instructions ask for open tasks, pending decisions, and name what build itself tracks
   for this chat (its follows and wake-ups live in build, keyed by chat id, so they survive any compaction; the note keeps Claude aware of them). */
export function compactText(note, { follows = [], wakes = [], extra = '' } = {}) {
	extra = String(extra || '').replace(/\s+/g, ' ').trim().slice(0, 2000); // his own words after /compact: Claude Code's summary instructions
	if (!note) return extra ? `/compact ${extra}` : '/compact';
	const fl = follows.filter((f) => !f.ended).slice(0, 30).map((f) => `${f.target || f.card || f.id}${f.title ? ` (${String(f.title).slice(0, 60)})` : ''}${f.on ? '' : ' [off]'}`);
	const wk = wakes.slice(0, 20).map((w) => `${w.id}: ${String(w.label || '').slice(0, 80)}`);
	return ['/compact Keep a short handoff note at the top of the summary: open tasks and where each stands; decisions waiting on the user;',
		'chats this chat follows or polls, by chat id, and why;', 'wake-ups it set and what each is for; anything promised to the user.',
		fl.length ? `Build's records for this chat (they stay in build whatever the summary says): follows ${fl.join('; ')}.` : '',
		wk.length ? `Wake-ups waiting: ${wk.join('; ')}.` : '', extra].filter(Boolean).join(' ');
}
export async function compactNow(mgr, v, { note = false, extra = '' } = {}) {
	const text = compactText(note, { follows: mgr.follows ? mgr.follows.list(v.id) : [], wakes: mgr.wakes ? mgr.wakes.forChat(v.id) : [], extra });
	const r = await mgr.message(v, { text, when: 'after' });
	return { queued: Boolean(r?.queued), note: Boolean(note) };
}

/* The usage audits' record: one line per compaction in DATA_DIR/compactions.jsonl (async append, one at a time), plus the last 20 in the
   session's meta (`compacts`), which the transcript row reads its sizes from when the history comes back from disk (fillCompact). */
export class CompactLog {
	constructor(dataDir) { this.file = dataDir ? path.join(dataDir, 'compactions.jsonl') : null; this.chain = Promise.resolve(); }
	add(rec) {
		if (!this.file) return this.chain;
		this.chain = this.chain.then(() => fs.appendFile(this.file, JSON.stringify(rec) + '\n', { mode: 0o600 })).catch((e) => console.error('compaction log:', e.message));
		return this.chain;
	}
}

/* A compact_boundary from the running CLI: the row (with sizes), the log, and the loop guard. Automatic compaction is switched off for
   COOLDOWN_MS after an automatic one (live: applyFlagSettings({autoCompactEnabled:false}), then null to give the start setting back), and
   for REFILL_COOLDOWN_MS when the compaction left the chat at 75 % or more of its point, so a point too low for a chat (its memory files and
   tools alone near it) cannot compact over and over. The CLI's own rapid-refill breaker is behind this one. The pause belongs to the running process (null gives the start setting back: checked 2026-12-13, isAutoCompactEnabled true again);
   a fresh process (a new point, failover, a restart) starts without it. Returns the event emitted. */
export function onBoundary(live, md, { now = Date.now() } = {}) {
	const v = live.view, mgr = live.mgr, c = live.compact || {};
	const pre = Number(md?.pre_tokens) || null, post = Number(md?.post_tokens) || null, trigger = c.nextTrigger && md?.trigger !== 'auto' ? c.nextTrigger : md?.trigger || 'auto';
	c.nextTrigger = null; // build's own idle compaction (lib/idle-compact.mjs) names the /compact it sent: 'idle'
	const at = typeof c.value === 'number' ? c.value : null;
	const row = { t: 'compact', trigger, preTokens: pre, ...(post ? { postTokens: post } : {}), ...(at ? { point: at } : {}) }; // point, not at: View.emit stamps every event's `at`
	v.emit(row);
	const meta = mgr.store.session(v.id) || {};
	const rec = { at: now, trigger, pre, post, point: c.value ?? null };
	mgr.store.upsertSession(v.id, { compacts: [...(Array.isArray(meta.compacts) ? meta.compacts : []), rec].slice(-20),
		...(meta.context && post ? { context: { ...meta.context, used: post, percent: Math.round((100 * post) / (meta.context.max || 1)) } } : {}) });
	mgr.compactLog?.add({ ...rec, id: v.id, account: v.account, payer: live.payer || v.account, kind: c.kind || kindOf(meta), model: live.model || null, source: c.source || null });
	console.log(`[compact] ${v.id.slice(0, 8)} ${trigger} ${pre ?? '?'} -> ${post ?? '?'} tokens (point ${c.value ?? '?'})`);
	if (trigger === 'auto' && c.value !== 'off' && live.q?.applyFlagSettings) {
		const refill = at && post && post >= 0.75 * at;
		pause(live, refill ? REFILL_COOLDOWN_MS : COOLDOWN_MS, now, refill ? `the chat is still at ${k(post)} after compacting, close to its ${k(at)} point. Raise "Auto-compact at" in the chat's settings if this repeats.` : null);
	}
	c.lastAuto = trigger === 'auto' ? now : c.lastAuto;
	v.pushStatus();
	return row;
}
function pause(live, ms, now, why) {
	const c = live.compact; if (!c) return;
	clearTimeout(c.paused?.timer); // one pause at a time: the timer is set now, before the control call, so a second boundary replaces it
	const timer = setTimeout(() => { if (live.ended || live.compact !== c || c.paused?.timer !== timer) return; c.paused = null; live.q.applyFlagSettings({ autoCompactEnabled: null }).catch(() => {}); live.view.pushStatus(); }, ms);
	timer.unref?.(); c.paused = { until: now + ms, timer };
	live.q.applyFlagSettings({ autoCompactEnabled: false }).then(() => {
		if (why && c.paused?.timer === timer) live.view.emit({ t: 'note', text: `Automatic compaction is paused for ${Math.round(ms / 60_000)} minutes: ${why}` });
	}, (e) => console.error('compact pause:', e?.message || e));
}

// history from disk: a compaction is only its summary message there; its sizes come from the session's own record (onBoundary), the
// record nearest in time within 10 minutes
export function fillCompact(ev, compacts) {
	if (ev.preTokens || !ev.ts || !Array.isArray(compacts) || !compacts.length) return;
	let best = null; for (const r of compacts) { const d = Math.abs(r.at - ev.ts); if (d < 10 * 60_000 && (!best || d < best.d)) best = { r, d }; }
	if (!best) return;
	const r = best.r; ev.preTokens = r.pre; if (r.post) ev.postTokens = r.post; if (typeof r.point === 'number') ev.point = r.point; if (r.trigger) ev.trigger = r.trigger;
}

// App Settings' one default (PUT /api/prefs { compact: value | 'default' }): checked, kept as P.compact ('default' removes it: the built-in
// 400k). -> true when changed; ev.compact is what the page is told (the value in force)
export function prefsCompact(P, b, ev) {
	if (b.compact == null) return false;
	if (typeof b.compact === 'object') throw bad('compact is one value: tokens or "200k", off, auto or default');
	const v = cleanAt(b.compact);
	if (v == null) delete P.compact; else P.compact = v;
	ev.compact = defaultOf(P.compact);
	return true;
}

// a scheduled `claude -p` run (tools/build-job.mjs): the default from prefs.json, as `--settings` JSON, or null for none
export async function scheduledSettings(dataDir) {
	let prefs = null; try { prefs = JSON.parse(await fs.readFile(path.join(dataDir, 'prefs.json'), 'utf8')).compact || null; } catch {} // state-ok: prefs.json read only, from a job run; the server owns it
	const s = sdkSettings(defaultOf(prefs));
	return Object.keys(s).length ? JSON.stringify(s) : null;
}
