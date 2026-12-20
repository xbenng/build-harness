// Live plan usage (2026-12-19, Ben: "why does sometimes session usage not update? i've noticed that it doesn't update when the limit is hit"):
// lib/usage-live.mjs (overlay, pushUsage, refreshUsage), Spares.limitsOf/onLimit, the feed event from a chat's rate_limit_event and
// limit-hit stop (Live against test/fake-query.mjs), and reset times in the viewer's zone (lib/local-times.mjs, js/core.js localTimes).
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { overlay, liveUsage, pushUsage, refreshUsage, PUSH_EVERY_MS } from '../lib/usage-live.mjs';
import { fmtAt, noteWithTimes } from '../lib/local-times.mjs';
import { localTimes, fmtAt as pageFmtAt } from '../public/js/core.js';
import { Spares } from '../lib/spares.mjs';
import { ChatManager } from '../lib/chat.mjs';
import { fakeQuery } from './fake-query.mjs';

const NOW = Date.parse('2026-12-17T18:00:00Z'), H = 3600_000;
const plan = () => [
	{ label: 'Current session', percent: 51, resetsAt: NOW + 2.5 * H, windowMs: 5 * H },
	{ label: 'Current week (all models)', percent: 57, resetsAt: NOW + 40 * H, windowMs: 7 * 24 * H },
	{ label: 'Current week (Fable)', percent: 20, resetsAt: NOW + 40 * H, windowMs: 7 * 24 * H },
];
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

test('overlay: a limit in force shows its row full with the limit\'s reset time; the plan\'s other rows stay', () => {
	const rows = plan(), out = overlay({ rows, at: NOW - 60_000, limits: [{ type: 'five_hour', until: NOW + 2.5 * H }], now: NOW });
	assert.deepEqual(out.map((r) => [r.label, r.percent]), [['Current session', 100], ['Current week (all models)', 57], ['Current week (Fable)', 20]]);
	assert.equal(out[0].resetsAt, NOW + 2.5 * H); assert.equal(out[0].live, true);
	assert.equal(rows[0].percent, 51, 'the plan\'s own rows are not changed (Spares.recheck reads them)');
	assert.equal(overlay({ rows, limits: [{ type: 'five_hour', until: NOW - 1 }], now: NOW })[0].percent, 51, 'a limit whose time has passed adds nothing');
});

test('overlay: the last rate_limit_event\'s windows win when newer than the plan\'s answer, capped at 100; older ones and rolled windows do not', () => {
	const seen = { at: NOW, windows: { five_hour: { percent: 103, resetsAt: NOW + 2 * H }, seven_day: { percent: 61, resetsAt: NOW + 40 * H }, seven_day_overage_included: { percent: 26, resetsAt: NOW + 40 * H } } };
	const out = overlay({ rows: plan(), at: NOW - 5 * 60_000, seen, now: NOW });
	assert.deepEqual(out.slice(0, 2).map((r) => [r.percent, r.resetsAt]), [[100, NOW + 2 * H], [61, NOW + 40 * H]]);
	assert.equal(out.length, 3, 'windows without a row of their own (overage) add none');
	assert.equal(overlay({ rows: plan(), at: NOW + 1, seen, now: NOW })[0].percent, 51, 'a plan answer newer than the event stands');
	const rolled = { at: NOW, windows: { five_hour: { percent: 100, resetsAt: NOW - 1 } } };
	assert.equal(overlay({ rows: plan(), at: 0, seen: rolled, now: NOW })[0].percent, 51);
	// no plan answer at all (the usage call failed or never ran): the event alone draws the bar, session first
	const only = overlay({ rows: [], seen: { at: NOW, windows: { seven_day: { percent: 40, resetsAt: NOW + H }, five_hour: { percent: 12, resetsAt: NOW + H } } }, now: NOW });
	assert.deepEqual(only.map((r) => [r.label, r.percent, r.windowMs]), [['Current session', 12, 5 * H], ['Current week (all models)', 40, 7 * 24 * H]]);
});

test('overlay: a model\'s own weekly cap fills that model\'s row only', () => {
	const out = overlay({ rows: plan(), limits: [{ type: 'seven_day_opus', until: NOW + 30 * H, model: 'fable' }], now: NOW });
	assert.deepEqual(out.map((r) => r.percent), [51, 57, 100]); assert.equal(out[2].resetsAt, NOW + 30 * H);
});

test('Spares.limitsOf lists the own login\'s records and its models\' caps; onLimit fires when one is set or cleared', () => {
	const d = mkdtempSync(path.join(tmpdir(), 'usage-live-')); let now = NOW; const fired = [];
	try {
		const s = new Spares({ dataDir: d, now: () => now }); s.probeFn = async () => null; s.alertFn = () => {}; s.onLimit = (l) => fired.push(l);
		s.note('work', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: (NOW + H) / 1000 });
		s.note('work', { status: 'rejected', rateLimitType: 'seven_day_overage_included', resetsAt: (NOW + 30 * H) / 1000 }, 'claude-fable-5-2'); // Fable's own weekly cap
		s.note('personal', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: (NOW + H) / 1000 } } });
		assert.deepEqual(s.limitsOf('work').map((l) => [l.type, l.until, l.model || null]).sort(), [['five_hour', NOW + H, null], ['seven_day_overage_included', NOW + 30 * H, 'fable']]);
		assert.deepEqual(s.limitsOf('personal'), []);
		assert.deepEqual(fired, ['work', 'work'], 'an allowed event that changes nothing fires nothing');
		s.note('work', { status: 'allowed' }); assert.deepEqual(fired, ['work', 'work', 'work'], 'cleared');
		now = NOW + 31 * H; assert.deepEqual(s.limitsOf('work'), [], 'past their time');
	} finally { rmSync(d, { recursive: true, force: true }); }
});

function fakeMgr({ rows = plan(), seen = null, limits = [] } = {}) {
	const sent = [];
	return { sent, feed: { send: (e) => sent.push(e) }, usageKeptBy: { personal: { rows, at: Date.now() - 60_000 } }, spares: { d: { seen: { personal: seen } }, limitsOf: () => limits }, usage: async () => ({ rows }) };
}
const ACC = [{ name: 'personal' }, { name: 'work' }];

test('pushUsage: profiles only; at once when forced, else at most once a minute with one trailing push; nothing when unchanged', async () => {
	const m = fakeMgr({ limits: [{ type: 'five_hour', until: Date.now() + H }] });
	assert.equal(pushUsage(m, 'spare:max2', { accounts: ACC }), false, 'a spare login is no profile\'s bar');
	assert.equal(pushUsage(m, 'account:x@y.z', { accounts: ACC }), false, 'nor another machine\'s login');
	assert.equal(pushUsage(m, 'personal', { accounts: ACC }), true);
	assert.deepEqual([m.sent[0].t, m.sent[0].account, m.sent[0].rows[0].percent], ['usage', 'personal', 100]);
	assert.equal(pushUsage(m, 'personal', { force: true, accounts: ACC }), false, 'the same numbers again: no push');
	m.spares.d.seen.personal = { at: Date.now(), windows: { seven_day: { percent: 58, resetsAt: Date.now() + 40 * H } } };
	assert.equal(pushUsage(m, 'personal', { accounts: ACC }), false, 'moved within the minute: held');
	assert.ok(m.usagePush.personal.timer, 'one trailing push is due');
	clearTimeout(m.usagePush.personal.timer); m.usagePush.personal.timer = null;
	assert.equal(pushUsage(m, 'personal', { force: true, accounts: ACC }), true, 'a limit change does not wait');
	assert.equal(m.sent.at(-1).rows[1].percent, 58);
	m.usagePush.personal.at = Date.now() - PUSH_EVERY_MS - 1; m.spares.d.seen.personal.windows.seven_day.percent = 59; m.spares.d.seen.personal.at = Date.now();
	assert.equal(pushUsage(m, 'personal', { accounts: ACC }), true, 'a minute on: pushed');
});

test('refreshUsage asks the plan afresh, then pushes; once per 2 minutes per profile; liveUsage answers from the event when the plan has nothing', async () => {
	const m = fakeMgr(); const asked = []; m.usage = async (a, o) => { asked.push([a, o]); m.usageKeptBy[a] = { rows: [{ ...plan()[0], percent: 100 }], at: Date.now() }; return m.usageKeptBy[a]; };
	assert.equal(refreshUsage(m, 'personal', { accounts: ACC, delay: 0 }), true);
	assert.equal(refreshUsage(m, 'personal', { accounts: ACC, delay: 0 }), false, 'again within 2 minutes');
	assert.equal(refreshUsage(m, 'spare:x', { accounts: ACC, delay: 0 }), false);
	await tick(20);
	assert.deepEqual(asked, [['personal', { fresh: true }]]);
	assert.equal(m.sent.at(-1).rows[0].percent, 100);
	const e = { usageKeptBy: {}, spares: { d: { seen: { work: { at: 5, windows: { five_hour: { percent: 40, resetsAt: Date.now() + H } } } } }, limitsOf: () => [] } };
	assert.deepEqual(liveUsage(e, 'work', { rows: [], why: 'Could not ask Claude Code (timed out).' }).rows.map((r) => r.percent), [40]);
	assert.match(liveUsage(e, 'personal', { rows: [], why: 'x' }).why, /x/, 'nothing known: the plan\'s own answer');
});

test('reset times: the server writes them in its zone and marks them; the page writes them in its own', () => {
	const ms = Date.parse('2026-12-18T04:30:00Z'); // 8:30 PM on the 17th in Los Angeles, 4:30 AM in UTC
	assert.equal(fmtAt(ms, 'near', { timeZone: 'UTC', now: ms }), '4:30 AM');
	assert.equal(fmtAt(ms, 'near', { timeZone: 'America/Los_Angeles', now: ms }), '8:30 PM');
	assert.equal(fmtAt(ms, 'near', { timeZone: 'America/Los_Angeles', now: ms + 12 * H }), 'Thu, Dec 17, 8:30 PM', 'not today in that zone: the date too');
	assert.equal(fmtAt(ms, 'full', { timeZone: 'UTC' }), 'Fri, Dec 18, 4:30 AM');
	assert.equal(fmtAt(ms, 'wday', { timeZone: 'UTC' }), 'Fri 4:30 AM');
	const s = fmtAt(ms, 'near'), ev = noteWithTimes(`Usage limit reached for the 5-hour window, resets ${s}.`, [[ms, 'near'], [0, 'full'], [ms + H, 'wday']], { bad: true });
	assert.deepEqual([ev.t, ev.bad, ev.times], ['note', true, [{ ms, style: 'near', s }]], 'only the times that are in the text');
	assert.equal(noteWithTimes('No time here.', [[ms, 'near']]).times, undefined);
	// the page: each marked piece becomes its own format of the same instant (this process's zone stands in for the browser's)
	assert.equal(localTimes({ text: 'resets XX (Fri 4:31 AM).', times: [{ ms, style: 'wday', s: 'XX' }] }), `resets ${pageFmtAt(ms, 'wday')} (Fri 4:31 AM).`);
	assert.equal(localTimes({ text: 'resets Fri, Dec 18, 4:30 AM or 4:30 AM', times: [{ ms, style: 'near', s: '4:30 AM' }, { ms, style: 'full', s: 'Fri, Dec 18, 4:30 AM' }] }), `resets ${pageFmtAt(ms, 'full')} or ${pageFmtAt(ms, 'near')}`, 'the longer piece first: the clock time inside it is not swapped twice');
	assert.equal(localTimes({ text: 'plain' }), 'plain'); assert.equal(localTimes({ text: 'a', times: [{ s: '', ms }] }), 'a');
	assert.equal(pageFmtAt(ms, 'near', ms), new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
});

async function liveSetup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'usage-live-chat-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery(), sent = [];
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup, feed: { send: (e) => sent.push(e), ping() {}, onPing() { return this; } } });
	mgr.spares.probeFn = async () => null; mgr.spares.alertFn = () => {}; mgr.spares.setOn(false);
	mgr.usageKeptBy = { personal: { rows: plan().map((r) => ({ ...r, resetsAt: Date.now() + (r.resetsAt - NOW) })), at: Date.now() - 120_000 } };
	const v = await mgr.create({ cwd: dir });
	const events = []; v.taps.add((e) => events.push(e));
	const live = await mgr.wake(v);
	return { mgr, v, live, q: fake.last, sent, events, done: () => { live.ended = true; live.wake?.(); fake.last.end(); rmSync(dir, { recursive: true, force: true }); } };
}

test('a chat hitting the limit pushes the profile\'s bar at 100 % with the reset time, and the note carries the time for the page', async () => {
	const t = await liveSetup();
	try {
		assert.equal(t.v.account, 'personal');
		const reset = Math.floor((Date.now() + 2.5 * H) / 1000);
		t.live.send('hi', 'u1'); await tick();
		t.q.push({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.97, resetsAt: reset } } } });
		await tick(30);
		const first = t.sent.filter((e) => e.t === 'usage');
		assert.equal(first.length, 1, 'the first event pushes at once'); assert.equal(first[0].rows[0].percent, 97);
		t.q.push({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset, unifiedWindows: { five_hour: { utilization: 1.01, resetsAt: reset } } } });
		await tick(30);
		const pushed = t.sent.filter((e) => e.t === 'usage');
		assert.equal(pushed.length, 2, 'the refusal does not wait out the minute');
		assert.deepEqual([pushed[1].account, pushed[1].rows[0].label, pushed[1].rows[0].percent, pushed[1].rows[0].resetsAt], ['personal', 'Current session', 100, reset * 1000]);
		const note = t.events.find((e) => e.t === 'note' && /Usage limit reached/.test(e.text));
		assert.ok(note?.times?.[0]?.ms === reset * 1000 && note.text.includes(note.times[0].s), 'the reset time is marked for the page');
		assert.ok(t.mgr.usageRefresh?.personal, 'the plan is asked again afresh');
		const api = await t.mgr.usageLive('personal'); // what /api/usage answers now (the kept plan answer says 51 %)
		assert.equal(api.rows[0].percent, 100);
		// the turn stops on the limit (spares off: no failover) with the bar still full
		t.q.push({ type: 'assistant', error: 'rate_limit', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: "You've hit your limit" }] }, parent_tool_use_id: null, uuid: 'a1' });
		t.q.push({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit", duration_ms: 5, num_turns: 1, total_cost_usd: 0 });
		await tick(40);
		assert.equal(t.live.working, false);
		assert.equal((await t.mgr.usageLive('personal')).rows[0].percent, 100);
	} finally { t.done(); }
});
