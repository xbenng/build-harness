// node --test test/idle-compact.test.mjs — build's own idle compaction (lib/idle-compact.mjs, issue #159): when it is due, what it
// sends, that it runs once per idle stretch, the "while idle" label on the row, the record and the page, and its settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idleDue, idleCompact } from '../lib/idle-compact.mjs';
import { startCompact, onBoundary } from '../lib/compaction.mjs';
import { idleCompactConfig } from '../lib/config.mjs';
import fs from 'node:fs/promises';

const MIN = 60_000, CFG = { on: true, minMs: 54 * MIN, minTokens: 200_000 };
const T0 = 1_000_000_000;
const pick = ({ kind, label, body }) => ({ kind, label, body });

function rig({ used = 300_000, compactAt, idleMin = 55 } = {}) {
	const sessions = { s1: { context: { used, max: 1_000_000, percent: Math.round(used / 10_000) }, ...(compactAt ? { compactAt } : {}) } }, sent = [], emitted = [];
	const mgr = { compactPrefs: null, store: { session: (id) => sessions[id], upsertSession: (id, p) => { sessions[id] = { ...sessions[id], ...p }; } },
		message: async (v, m) => { sent.push(m); v.live.lastActivity = T0 + idleMin * MIN; return { queued: false }; }, follows: null, wakes: null };
	const v = { id: 's1', cwd: '/tmp', account: 'personal', queued: [], emit: (e) => emitted.push(e), pushStatus: () => {} };
	v.live = { view: v, mgr, ended: false, working: false, pending: new Map(), bgTasks: [], tasks: new Map(), lastActivity: T0, q: { applyFlagSettings: async () => {} } };
	v.live.compact = startCompact(sessions.s1, null, {});
	return { mgr, v, sessions, sent, emitted, now: T0 + idleMin * MIN };
}

test('due after 54 idle minutes at 200k tokens or more, with nothing running or waiting', () => {
	const r = rig(), meta = r.sessions.s1;
	assert.equal(idleDue(r.v.live, meta, r.now, CFG), true);
	assert.equal(idleDue(r.v.live, meta, T0 + 53 * MIN, CFG), false, 'not before 54 minutes');
	assert.equal(idleDue(r.v.live, { context: { used: 199_000 } }, r.now, CFG), false, 'a small conversation is left alone');
	assert.equal(idleDue(r.v.live, {}, r.now, CFG), false, 'no context figure yet: left alone');
	assert.equal(idleDue(r.v.live, meta, r.now, { ...CFG, on: false }), false, 'IDLE_COMPACT=0');
	for (const [why, set, unset] of [
		['working', (l) => { l.working = true; }, (l) => { l.working = false; }],
		['a question card waiting', (l) => l.pending.set('q', {}), (l) => l.pending.clear()],
		['background work', (l) => l.bgTasks.push({ id: 'b1', type: 'local_bash' }), (l) => { l.bgTasks.length = 0; }],
		['a queued message', (l) => l.view.queued.push({}), (l) => { l.view.queued.length = 0; }],
		['a local model', (l) => { l.local = true; }, (l) => { l.local = false; }],
		['an ended process', (l) => { l.ended = true; }, (l) => { l.ended = false; }],
	]) { set(r.v.live); assert.equal(idleDue(r.v.live, meta, r.now, CFG), false, why); unset(r.v.live); }
	r.v.live.bgTasks.push({ id: 'm1', type: 'monitor' });
	assert.equal(idleDue(r.v.live, meta, r.now, CFG), true, 'a Monitor only waits: it does not hold compaction back');
	const off = rig({ compactAt: 'off' });
	assert.equal(idleDue(off.v.live, off.sessions.s1, off.now, CFG), false, 'auto-compact off means never by itself');
});

test('sends Compact and keep a note after the turn, once per idle stretch, and the row says "while idle"', async () => {
	const r = rig();
	await idleCompact(r.mgr, r.v, r.now, CFG);
	assert.equal(r.sent.length, 1); assert.match(r.sent[0].text, /^\/compact Keep a short handoff note/); assert.equal(r.sent[0].when, 'after');
	assert.equal(idleCompact(r.mgr, r.v, r.now + MIN, CFG), null, 'not twice in a row');
	// the CLI reports the /compact build sent as a manual one: build names it
	const row = onBoundary(r.v.live, { trigger: 'manual', pre_tokens: 300_000, post_tokens: 20_000 }, { now: r.now + MIN });
	assert.equal(row.trigger, 'idle'); assert.equal(r.sessions.s1.compacts.at(-1).trigger, 'idle'); assert.equal(r.sessions.s1.context.used, 20_000);
	const page = await fs.readFile(new URL('../public/js/sysmsg.js', import.meta.url), 'utf8'); // the row's line is pure: lift it out of the page module
	const compactLine = new Function(`${page.slice(page.indexOf('const kt ='), page.indexOf('export function compactRow')).replace(/export /g, '')}; return compactLine;`)();
	assert.equal(compactLine({ done: true, pre: 300_000, post: 20_000, trigger: 'idle' }), 'While idle · 300k → 20k tokens');
	assert.equal(compactLine({ done: true, pre: 140_000, trigger: 'manual' }), 'Asked for · at 140k tokens');
	assert.equal(compactLine({}), 'writing the summary…', 'only the /compact message so far');
	// build's /compact message is the compaction's row, not a bubble on his side; his own words are never taken for one
	const { injected } = await import('../public/js/injected.js');
	assert.deepEqual(pick(injected(r.sent[0].text)), { kind: 'compact', label: 'Context compacted', body: r.sent[0].text.replace(/^\/compact /, '') });
	assert.equal(injected('/compact').kind, 'compact'); assert.equal(injected('/compact keep the plan').body, 'keep the plan');
	for (const his of ['/compacted it?', 'please /compact', 'Run /compact later']) assert.equal(injected(his), null, his);
	assert.match(await fs.readFile(new URL('../public/js/ctx-card.js', import.meta.url), 'utf8'), /'idle' \? 'while idle'/, 'the context card names it too');
	assert.equal(onBoundary(r.v.live, { trigger: 'manual', pre_tokens: 25_000, post_tokens: 9_000 }, { now: r.now + 2 * MIN }).trigger, 'manual', 'only the one it sent');
	// a big conversation again, still the same stretch (its own turn's activity): nothing; a new message later starts a new stretch
	r.sessions.s1.context.used = 300_000;
	assert.equal(idleCompact(r.mgr, r.v, r.now + 60 * MIN, CFG), null);
	r.v.live.lastActivity = r.now + 30 * MIN;
	assert.equal(idleDue(r.v.live, r.sessions.s1, r.now + 30 * MIN + 54 * MIN, CFG), true);
});

test('an automatic compaction is still automatic while an idle one is pending, and keeps its loop guard', () => {
	const r = rig(); r.v.live.compact.nextTrigger = 'idle';
	assert.equal(onBoundary(r.v.live, { trigger: 'auto', pre_tokens: 400_000, post_tokens: 30_000 }, { now: r.now }).trigger, 'auto');
	assert.equal(r.v.live.compact.nextTrigger, null);
	assert.ok(r.v.live.compact.paused, 'the automatic pause still applies');
	clearTimeout(r.v.live.compact.paused.timer);
});

test('settings: on by default at 54 minutes and 200k; IDLE_COMPACT=0 turns it off', () => {
	assert.deepEqual(idleCompactConfig({}), { on: true, minMs: 54 * MIN, minTokens: 200_000 });
	assert.deepEqual(idleCompactConfig({ IDLE_COMPACT: '0', IDLE_COMPACT_MIN: '30', IDLE_COMPACT_MIN_TOKENS: '150000' }), { on: false, minMs: 30 * MIN, minTokens: 150_000 });
	assert.equal(idleCompactConfig({ IDLE_COMPACT_MIN_TOKENS: 'lots' }).minTokens, 200_000);
	assert.equal(idleCompactConfig({ IDLE_COMPACT_MIN_TOKENS: '0' }).minTokens, 0);
});
