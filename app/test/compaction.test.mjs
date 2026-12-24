// node --test test/compaction.test.mjs — where a chat auto-compacts (lib/compaction.mjs): values, the one default, what the CLI is given,
// the restart-at-next-message rule, the loop guard, the log, history sizes, App Settings' prefs, Compact now's text, and the page's copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanAt, kindOf, defaultOf, resolve, sdkSettings, startCompact, compactStale, compactStatus, setCompact, compactText, compactNow, onBoundary, fillCompact, prefsCompact, scheduledSettings, CompactLog,
	DEFAULT, FLOOR, MAX_AT, RESERVE, COOLDOWN_MS, REFILL_COOLDOWN_MS } from '../lib/compaction.mjs';

test('values: sizes, words, the floor and the ceiling', () => {
	assert.equal(cleanAt(200000), 200000); assert.equal(cleanAt('200k'), 200000); assert.equal(cleanAt('0.4M'), 400000); assert.equal(cleanAt(' 250K '), 250000);
	assert.equal(cleanAt(123456), 123000, 'rounded to a thousand');
	assert.equal(cleanAt('off'), 'off'); assert.equal(cleanAt('auto'), 'auto'); assert.equal(cleanAt('default'), null); assert.equal(cleanAt(null), null);
	assert.throws(() => cleanAt('default', { allowDefault: false }), /needed/);
	for (const low of [0, 1, 50_000, 60_000, 69_000, '60k']) assert.throws(() => cleanAt(low), (e) => e.status === 400 && /At least 70k/.test(e.message), String(low));
	assert.equal(cleanAt(FLOOR), FLOOR); assert.equal(cleanAt(MAX_AT), MAX_AT);
	assert.throws(() => cleanAt(968_000), /At most 967k/); assert.throws(() => cleanAt('2M'), /At most/);
	for (const junk of ['lots', '200 tokens', '-5k', {}, [], NaN, Infinity]) assert.throws(() => cleanAt(junk), (e) => e.status === 400, String(junk));
});

test('one default for every chat (400k; App Settings changes it); a chat\'s own pick wins', () => {
	assert.equal(DEFAULT, 400_000);
	assert.equal(kindOf({ concierge: true, convo: true }), 'concierge'); assert.equal(kindOf({ convo: true }), 'convo'); assert.equal(kindOf({ origin: 'job' }), 'job'); assert.equal(kindOf({}), 'worker');
	for (const meta of [{}, { concierge: true }, { convo: true }, { origin: 'job' }]) assert.equal(resolve(meta).value, 400_000, JSON.stringify(meta));
	assert.deepEqual(resolve({ concierge: true }), { value: 400_000, source: 'default', kind: 'concierge' });
	assert.equal(resolve({}, 300_000).value, 300_000); assert.equal(resolve({ concierge: true }, 'off').value, 'off'); assert.equal(resolve({}, 'auto').value, 'auto');
	assert.equal(defaultOf(10), 400_000, 'below the floor (a hand edit): the built-in'); assert.equal(defaultOf(null), 400_000);
	// the by-kind form saved before the change: its worker value ("every other chat") is the default it meant
	assert.equal(defaultOf({ concierge: 400_000, worker: 'auto', convo: 'auto' }), 'auto'); assert.equal(defaultOf({ concierge: 200_000 }), 400_000);
	assert.deepEqual(resolve({ compactAt: 'auto' }, 300_000), { value: 'auto', source: 'chat', kind: 'worker' });
	assert.deepEqual(resolve({ concierge: true, compactAt: 120_000 }, 300_000), { value: 120_000, source: 'chat', kind: 'concierge' });
	assert.equal(resolve({ compactAt: 5 }, 300_000).source, 'default', 'a bad stored value falls back to the default');
});

test('what the CLI gets: the window is the point plus the reserve, clamped to 100k..1M; off is autoCompactEnabled false; auto is nothing', () => {
	assert.equal(RESERVE, 33_000);
	assert.deepEqual(sdkSettings(200_000), { autoCompactWindow: 233_000 });
	assert.deepEqual(sdkSettings(FLOOR), { autoCompactWindow: 103_000 });
	assert.deepEqual(sdkSettings(MAX_AT), { autoCompactWindow: 1_000_000 });
	assert.deepEqual(sdkSettings('off'), { autoCompactEnabled: false });
	assert.deepEqual(sdkSettings('auto'), {});
	// the env overrides that outrank the setting go, unless the chat is on Claude Code's own
	const env = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '900000', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50', DISABLE_AUTO_COMPACT: '1', KEEP: 'x' };
	const c = startCompact({ concierge: true, compactAt: 200_000 }, null, env);
	assert.deepEqual(env, { KEEP: 'x' }); assert.deepEqual(c.settings, { autoCompactWindow: 233_000 }); assert.equal(c.key, '200000'); assert.equal(c.kind, 'concierge');
	const env2 = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '900000' }; startCompact({ compactAt: 'auto' }, null, env2);
	assert.equal(env2.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '900000', 'auto leaves his own env alone');
});

// a stand-in chat manager and view: the store, status pushes, emitted events, a live process whose control calls are recorded
function rig({ meta = {}, prefs = null, live = true } = {}) {
	const sessions = { s1: { ...meta } }, emitted = [], flags = [], logged = [], sent = [];
	const mgr = { compactPrefs: prefs, store: { session: (id) => sessions[id], upsertSession: (id, p) => { sessions[id] = { ...(sessions[id] || {}), ...p }; for (const [k, v] of Object.entries(p)) if (v === undefined) delete sessions[id][k]; } },
		compactLog: { add: (r) => logged.push(r) }, message: async (v, m) => { sent.push(m); return { queued: m.when === 'after' && v.busy }; },
		follows: { list: () => [{ id: 'f1', target: 'aaaa1111-0000-4000-8000-000000000000', title: 'Deploy the thing', on: true }, { id: 'f2', target: 'x', ended: true }] }, wakes: { forChat: () => [{ id: 'w9', label: 'at 9:00, check the build' }] } };
	const v = { id: 's1', cwd: '/tmp', account: 'personal', queued: [], busy: false, emit: (e) => emitted.push(e), pushStatus: () => {} };
	if (live) { v.live = { view: v, mgr, model: 'opus', payer: 'personal', ended: false, q: { applyFlagSettings: async (s) => { flags.push(s); } } }; v.live.compact = startCompact(sessions.s1, prefs, {}); }
	return { mgr, v, sessions, emitted, flags, logged, sent };
}
const tick = () => new Promise((r) => setImmediate(r));

test('a change reaches a running chat at its next message (compactStale), never while it is busy or has queued messages', () => {
	const r = rig();
	assert.equal(compactStale(r.mgr, r.v, null), false, 'unchanged');
	const out = setCompact(r.mgr, r.v, '200k');
	assert.deepEqual(out, { value: 200_000, source: 'chat', applies: 'next-turn' });
	assert.equal(r.sessions.s1.compactAt, 200_000);
	assert.equal(compactStale(r.mgr, r.v, null), true);
	assert.equal(compactStale(r.mgr, r.v, 'working'), false, 'not in the middle of a turn');
	r.v.queued.push({}); assert.equal(compactStale(r.mgr, r.v, null), false, 'not with messages queued'); r.v.queued.length = 0;
	const st = compactStatus(r.mgr, r.v);
	assert.equal(st.at, 200_000); assert.equal(st.running, 400_000); assert.equal(st.pending, true); assert.equal(st.dflt, 400_000); assert.equal('kind' in st, false); assert.equal(st.floor, FLOOR);
	setCompact(r.mgr, r.v, 'default'); assert.equal('compactAt' in r.sessions.s1, false); assert.equal(compactStale(r.mgr, r.v, null), false, 'back to what it runs on');
	// the default changed in App Settings reaches running chats on it the same way
	r.mgr.compactPrefs = 600_000; assert.equal(compactStale(r.mgr, r.v, null), true);
	assert.throws(() => setCompact(r.mgr, r.v, '10k'), /At least/);
	const asleep = rig({ live: false }); assert.equal(setCompact(asleep.mgr, asleep.v, 'off').applies, 'now'); assert.equal(compactStale(asleep.mgr, asleep.v, null), false);
	const local = rig(); local.v.live.local = true; setCompact(local.mgr, local.v, '200k'); assert.equal(compactStale(local.mgr, local.v, null), false, 'a local model keeps its own server');
});

test('a compaction: the row with its sizes, the session record, the log line, the context figure', () => {
	const r = rig({ meta: { concierge: true, compactAt: 200_000, context: { used: 210_000, max: 233_000, percent: 90 } } });
	const row = onBoundary(r.v.live, { trigger: 'manual', pre_tokens: 210_000, post_tokens: 15_000 }, { now: 1000 });
	assert.deepEqual(row, { t: 'compact', trigger: 'manual', preTokens: 210_000, postTokens: 15_000, point: 200_000 });
	assert.deepEqual(r.emitted, [row]);
	assert.deepEqual(r.sessions.s1.compacts, [{ at: 1000, trigger: 'manual', pre: 210_000, post: 15_000, point: 200_000 }]);
	assert.equal(r.sessions.s1.context.used, 15_000);
	assert.equal(r.logged.length, 1); assert.deepEqual({ ...r.logged[0] }, { at: 1000, trigger: 'manual', pre: 210_000, post: 15_000, point: 200_000, id: 's1', account: 'personal', payer: 'personal', kind: 'concierge', model: 'opus', source: 'chat' });
	assert.deepEqual(r.flags, [], 'a compaction he asked for does not pause anything');
	for (let i = 0; i < 25; i++) onBoundary(r.v.live, { trigger: 'manual', pre_tokens: 1, post_tokens: 1 }, { now: 2000 + i });
	assert.equal(r.sessions.s1.compacts.length, 20, 'the last 20 are kept');
});

test('loop guard: an automatic compaction pauses automatic ones for the cooldown, longer when the chat is still near its point', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const r = rig({ meta: { concierge: true, compactAt: 200_000 } });
	onBoundary(r.v.live, { trigger: 'auto', pre_tokens: 168_000, post_tokens: 20_000 }, { now: 5000 });
	await tick();
	assert.deepEqual(r.flags, [{ autoCompactEnabled: false }]);
	assert.equal(r.v.live.compact.paused.until, 5000 + COOLDOWN_MS);
	assert.equal(r.emitted.filter((e) => e.t === 'note').length, 0, 'an ordinary pause says nothing');
	t.mock.timers.tick(COOLDOWN_MS);
	assert.deepEqual(r.flags.at(-1), { autoCompactEnabled: null }, 'given back after the cooldown'); assert.equal(r.v.live.compact.paused, null);
	// left at 75 % or more of its point: an hour, and a note saying the point is too low for this chat
	onBoundary(r.v.live, { trigger: 'auto', pre_tokens: 168_000, post_tokens: 160_000 }, { now: 9000 });
	await tick();
	assert.equal(r.v.live.compact.paused.until, 9000 + REFILL_COOLDOWN_MS);
	assert.match(r.emitted.at(-1).text, /paused for 60 minutes: the chat is still at 160k after compacting, close to its 200k point/);
	t.mock.timers.tick(COOLDOWN_MS); assert.deepEqual(r.flags.at(-1), { autoCompactEnabled: false }, 'still paused after 10 minutes');
	t.mock.timers.tick(REFILL_COOLDOWN_MS); assert.deepEqual(r.flags.at(-1), { autoCompactEnabled: null });
	// a process that ended meanwhile is left alone
	onBoundary(r.v.live, { trigger: 'auto', pre_tokens: 1, post_tokens: 1 }, { now: 1 }); await tick(); const n = r.flags.length; r.v.live.ended = true; t.mock.timers.tick(COOLDOWN_MS); assert.equal(r.flags.length, n);
	// a chat set to off never gets a pause call (it has nothing to pause)
	const off = rig({ meta: { compactAt: 'off' } }); onBoundary(off.v.live, { trigger: 'auto', pre_tokens: 900_000, post_tokens: 1 }); await tick(); assert.deepEqual(off.flags, []);
});

test('history from disk: the summary event gets its sizes from the nearest record within 10 minutes', () => {
	const compacts = [{ at: 1_000_000, trigger: 'auto', pre: 170_000, post: 14_000, point: 200_000 }, { at: 1_300_000, trigger: 'manual', pre: 90_000, post: 9_000, point: 200_000 }];
	const a = { t: 'compact', trigger: 'summary', text: 'x', ts: 1_290_000 }; fillCompact(a, compacts);
	assert.deepEqual(a, { t: 'compact', trigger: 'manual', text: 'x', ts: 1_290_000, preTokens: 90_000, postTokens: 9_000, point: 200_000 });
	const far = { t: 'compact', ts: 1_000_000 + 11 * 60_000 + 300_000 }; fillCompact(far, [compacts[0]]); assert.equal(far.preTokens, undefined);
	const live = { t: 'compact', preTokens: 5, ts: 1_000_000 }; fillCompact(live, compacts); assert.equal(live.preTokens, 5, 'a live event keeps its own');
	fillCompact({ t: 'compact', ts: 1 }, undefined); // no record: nothing to do, no throw
});

test('App Settings: prefs.compact is one checked value, and "default" removes it', () => {
	const P = { compact: { concierge: 400_000, worker: 'auto' } }, ev = {}; // the older by-kind form is replaced by the first save
	assert.equal(prefsCompact(P, {}, ev), false);
	assert.equal(prefsCompact(P, { compact: '180k' }, ev), true);
	assert.equal(P.compact, 180_000); assert.equal(ev.compact, 180_000);
	prefsCompact(P, { compact: 'off' }, ev); assert.equal(P.compact, 'off');
	assert.throws(() => prefsCompact(P, { compact: { worker: '200k' } }, {}), /one value/);
	assert.throws(() => prefsCompact(P, { compact: '20k' }, {}), /At least/);
	assert.throws(() => prefsCompact(P, { compact: 'x' }, {}), /not a size/);
	assert.equal(P.compact, 'off', 'a refused change leaves the saved one alone');
	const e2 = {}; prefsCompact(P, { compact: 'default' }, e2); assert.equal('compact' in P, false); assert.equal(e2.compact, 400_000, 'the page is told the value in force');
});

test('scheduled runs read the default from prefs.json (and fall back to 400k)', async () => {
	const d = await fs.mkdtemp(path.join(os.tmpdir(), 'compact-'));
	try {
		assert.equal(await scheduledSettings(d), '{"autoCompactWindow":433000}');
		await fs.writeFile(path.join(d, 'prefs.json'), JSON.stringify({ compact: 'off' }));
		assert.equal(await scheduledSettings(d), '{"autoCompactEnabled":false}');
		await fs.writeFile(path.join(d, 'prefs.json'), JSON.stringify({ compact: 'auto' }));
		assert.equal(await scheduledSettings(d), null);
		const log = new CompactLog(d); log.add({ a: 1 }); await log.add({ b: 2 });
		assert.deepEqual((await fs.readFile(path.join(d, 'compactions.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l)), [{ a: 1 }, { b: 2 }]);
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('Compact now: /compact after the turn; the note names open work, the follows and wake-ups build keeps for the chat', async () => {
	assert.equal(compactText(false), '/compact'); assert.equal(compactText(false, { extra: '  keep  the plan ' }), '/compact keep the plan');
	const r = rig({ meta: { concierge: true } });
	assert.deepEqual(await compactNow(r.mgr, r.v), { queued: false, note: false });
	assert.deepEqual(r.sent, [{ text: '/compact', when: 'after' }]);
	r.v.busy = true; assert.deepEqual(await compactNow(r.mgr, r.v, { note: true }), { queued: true, note: true });
	const t = r.sent[1].text;
	assert.match(t, /^\/compact Keep a short handoff note/); assert.equal(r.sent[1].when, 'after', 'never into a running turn');
	assert.match(t, /aaaa1111-0000-4000-8000-000000000000 \(Deploy the thing\)/); assert.doesNotMatch(t, /\bx\b \(|f2/, 'an ended follow is left out');
	assert.match(t, /Wake-ups waiting: w9: at 9:00, check the build/);
});

test('the page keeps the same numbers (js/compaction.js), and the meter colours by the share of the point (js/activity.js ctxGauge)', async () => {
	const page = await fs.readFile(new URL('../public/js/compaction.js', import.meta.url), 'utf8');
	assert.equal(Number(/export const DEFAULT = ([\d_]+)/.exec(page)[1].replace(/_/g, '')), DEFAULT);
	assert.match(page, new RegExp(`FLOOR = ${FLOOR.toLocaleString('en-US').replace(/,/g, '_')}, MAX_AT = ${MAX_AT.toLocaleString('en-US').replace(/,/g, '_')}`));
	// the gauge is pure: lift it out of the page module and run it
	const act = await fs.readFile(new URL('../public/js/activity.js', import.meta.url), 'utf8');
	const src = act.slice(act.indexOf('export const ctxTok'), act.indexOf('export function initActivity')).replace(/export /g, '');
	const { ctxGauge, ctxFor } = new Function(`${src}; return { ctxGauge, ctxTok, ctxFor };`)();
	// the figures follow the chat's setting when the last measurement was under another one (Ben, 2026-12-14: the ring said 600k for a chat set to Auto)
	const old = { used: 541_000, max: 633_000, threshold: 600_000, auto: true, percent: 85, for: '600000' };
	assert.equal(ctxFor(old, { value: 600_000 }), old, 'measured on the same setting: the CLI\'s own figures');
	{ // the row's Auto label follows the chat's window (a contributor's report, 2026-12-18)
		const cm = await fs.readFile(new URL('../public/js/compaction.js', import.meta.url), 'utf8');
		const { name } = new Function(`${cm.slice(cm.indexOf('export const FLOOR'), cm.indexOf('const LOSS')).replace(/export /g, '')}; return { name };`)();
		assert.equal(ctxFor({ used: 1, max: 433_000, for: '400000' }, { value: 'auto' }).max, 1_000_000, 'measured under a number: Auto is the 1M window');
		assert.equal(ctxFor({ used: 1, max: 400_000, threshold: 367_000, for: 'auto' }, { value: 'auto' }).max, 400_000, 'measured under Auto: the model window');
		assert.equal(name('auto', 400_000), 'Auto (~367k)'); assert.equal(name('auto'), 'Auto (~967k)'); assert.equal(name('auto', 1_000_000), 'Auto (~967k)'); assert.equal(name(200_000, 400_000), '200k');
	}
	assert.deepEqual(ctxFor(old, { value: 'auto' }), { ...old, max: 1_000_000, threshold: 967_000, auto: true, percent: 54 });
	assert.equal(ctxGauge(ctxFor(old, { value: 'auto' })).words, '541k of 967k before auto-compact (56%)');
	assert.deepEqual(ctxFor(old, { value: 200_000 }), { ...old, max: 233_000, threshold: 200_000, auto: true, percent: 232 });
	assert.equal(ctxGauge(ctxFor(old, { value: 'off' })).words, '541k of 1000k context (54%), auto-compact off');
	const legacy = { used: 300_000, max: 633_000, threshold: 600_000, auto: true, percent: 47 }; // measured before `for` existed: the setting decides
	assert.equal(ctxFor(legacy, { value: 400_000 }).threshold, 400_000);
	const haiku = { used: 100_000, max: 200_000, threshold: 167_000, auto: true, percent: 50, for: '400000' }; // asked 433k, the model gave 200k
	assert.deepEqual([ctxFor(haiku, { value: 'auto' }).threshold, ctxFor(haiku, { value: 150_000 }).threshold], [167_000, 150_000], 'the model\'s smaller window caps it');
	assert.equal(ctxFor(null, { value: 'auto' }), null); assert.equal(ctxFor(old, null), old);
	assert.equal(ctxGauge(null), null);
	const g = (used, extra = {}) => ctxGauge({ used, max: 233_000, threshold: 200_000, auto: true, ...extra });
	assert.deepEqual([g(50_000).pct, g(50_000).level, g(50_000).color], [25, 'calm', null]);
	assert.equal(g(50_000).words, '50k of 200k before auto-compact (25%)');
	assert.equal(g(130_000).level, 'amber'); assert.match(g(130_000).color, /var\(--warn\)/);
	assert.equal(g(160_000).level, 'orange'); assert.equal(g(190_000).level, 'red'); assert.equal(g(210_000).color, 'var(--bad)');
	const off = ctxGauge({ used: 300_000, max: 1_000_000, threshold: null, auto: false, percent: 30 });
	assert.equal(off.pct, 30); assert.equal(off.point, null); assert.match(off.words, /300k of 1000k context \(30%\), auto-compact off/);
});
