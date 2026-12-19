// A model's own cap vs the whole login, and when an API key may pay (lib/spares.mjs, ChatManager.failover; 2026-12-10, Ben: "why is work
// profile using api, we only ran out of fable not overall credits"). Simulated refusals: Fable's weekly cap only (rateLimitType
// seven_day_overage_included, Claude Code's "Fable limit"), the whole login (five_hour), and a plain 429 with a retry-after.
// No Claude, no network, no pushes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Spares, limitScope, family, scopedKey, retryAfterOf } from '../lib/spares.mjs';
import { ChatManager } from '../lib/chat.mjs';

const TOK = (c) => `sk-ant-oat01-${c.repeat(40)}`;
const KEY = (c) => `sk-ant-api03-${c.repeat(40)}`;
const tmp = () => mkdtempSync(path.join(tmpdir(), 'spares-scoped-'));
const FABLE = 'claude-fable-5-2', OPUS = 'claude-opus-5-5';
// the refusal work got on 2026-12-10 at 14:54 ("You've hit your Fable limit · resets Dec 13, 6am")
const fableCap = (now) => ({ status: 'rejected', rateLimitType: 'seven_day_overage_included', resetsAt: Math.round(now / 1000) + 2.6 * 86400 });
const quiet = (s) => { s.alertFn = () => {}; s.probeFn = async () => null; s.fetchFn = async () => { throw new Error('no network in tests'); }; return s; };

test('limitScope: Fable, Opus and Sonnet caps stop one model; 5-hour, weekly, overage and none stop the login', () => {
	assert.equal(limitScope({ rateLimitType: 'seven_day_overage_included' }, FABLE), 'fable');
	assert.equal(limitScope({ rateLimitType: 'seven_day_overage_included' }, null), null, 'no model known yet: the whole login (spares, then policy), never a silent stop');
	assert.equal(limitScope({ errorCode: 'credits_required' }, FABLE), 'fable', '"Fable 5.2 requires usage credits"');
	assert.equal(limitScope({ rateLimitType: 'seven_day_opus' }, FABLE), 'opus', 'the type names its model, whatever asked');
	assert.equal(limitScope({ rateLimitType: 'seven_day_sonnet' }), 'sonnet');
	for (const t of ['five_hour', 'seven_day', 'overage', undefined]) assert.equal(limitScope({ rateLimitType: t }, FABLE), null, String(t));
	assert.equal(family('opus'), 'opus'); assert.equal(family('claude-haiku-5-5'), 'haiku'); assert.equal(family(null), null); assert.equal(family('qwen-local'), null);
});

test('Fable-only cap: Opus, Sonnet and unknown-model chats stay on the subscription; Fable chats get no API key unless allowed', () => {
	const d = tmp(); const now = Date.parse('2026-12-10T22:54:21Z');
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	s.add('api', KEY('k'), 'api');
	s.note('work', fableCap(now), FABLE);
	assert.equal(s.limitedUntil('work'), 0, 'the work login itself is not limited');
	assert.ok(s.limitedUntil(scopedKey('work', 'fable')));
	for (const m of [OPUS, 'sonnet', 'claude-haiku-5-5', null]) assert.deepEqual(s.choose('work', undefined, { model: m }), { login: 'work' }, String(m));
	assert.deepEqual(s.choose('work', undefined, { model: FABLE }), { login: 'work', none: true, scoped: 'fable' }, 'Allow API fallback off (the default): no key');
	assert.deepEqual(s.apiInfo(['personal', 'work']).mode, [], 'not API usage mode');
	s.setPolicy('work', { apiAll: true });
	assert.equal(s.choose('work', undefined, { model: FABLE }).none, true, 'apiAll is for the whole login running out, not one model');
	s.setPolicy('work', { apiModel: true });
	assert.equal(s.choose('work', undefined, { model: FABLE }).login, 'spare:api', 'allowed for a model cap: the key pays for Fable only');
	assert.equal(s.choose('work', undefined, { model: OPUS }).login, 'work');
	assert.match(s.reason('work', FABLE), /^Fable weekly cap until /); assert.equal(s.reason('work', OPUS), '');
	assert.equal(s.view(['work']).limits['work@fable'].model, 'fable');
	rmSync(d, { recursive: true, force: true });
});

test('a spare login with room keeps a Fable chat on Fable before anything else', () => {
	const d = tmp(); const now = Date.now();
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	s.add('max2', TOK('a'));
	s.note('work', fableCap(now), FABLE);
	assert.equal(s.choose('work', undefined, { model: FABLE }).login, 'spare:max2');
	s.note('spare:max2', fableCap(now), FABLE);
	assert.equal(s.choose('work', undefined, { model: FABLE }).none, true, 'its own Fable cap too');
	assert.equal(s.choose('work', undefined, { model: OPUS }).login, 'work');
	rmSync(d, { recursive: true, force: true });
});

test('the live state of 2026-12-10 (work marked limited for the Fable limit) is moved to Fable alone when build starts', () => {
	const d = tmp(); const now = Date.parse('2026-12-10T23:10:00Z');
	writeFileSync(path.join(d, 'spares.json'), JSON.stringify({ on: true, spares: [{ name: 'api', token: KEY('k'), kind: 'api' }],
		limits: { work: { until: 1797170400000, type: 'seven_day_overage_included', at: 1796943261461 }, 'spare:x': { until: 1797170400000, type: 'seven_day_overage_included' }, personal: { until: 1797170400000, type: 'five_hour' } }, seen: {} }));
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	assert.deepEqual(Object.keys(s.d.limits).sort(), ['personal', 'spare:x', 'work@fable']);
	assert.equal(s.d.limits['work@fable'].until, 1797170400000);
	assert.deepEqual(s.choose('work', undefined, { model: OPUS }), { login: 'work' }, 'Opus chats are back on the work login');
	assert.equal(s.choose('personal', undefined, { model: OPUS }).none, true, 'a real 5-hour limit still stops personal (no API: policy off)');
	rmSync(d, { recursive: true, force: true });
});

test('an allowed call clears the whole-login limit, but a Fable cap only when its own window shows room', () => {
	const d = tmp(); const now = Date.now();
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	s.note('work', fableCap(now), FABLE);
	s.note('work', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.35, resetsAt: now / 1000 + 3600 } } }, OPUS);
	assert.ok(s.limitedUntil('work@fable'), 'an Opus call going through says nothing about Fable');
	s.note('work', { status: 'allowed', unifiedWindows: { seven_day_overage_included: { utilization: 1.01, resetsAt: now / 1000 + 9e4 } } }, OPUS);
	assert.ok(s.limitedUntil('work@fable'), 'still over 100%');
	s.note('work', { status: 'allowed', unifiedWindows: { seven_day_overage_included: { utilization: 0.1, resetsAt: now / 1000 + 6e5 } } }, FABLE);
	assert.equal(s.limitedUntil('work@fable'), 0, 'reset (or early reset): gone');
	s.note('work', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: now / 1000 + 3600 }, OPUS);
	assert.ok(s.limitedUntil('work')); assert.equal(s.choose('work', undefined, { model: OPUS }).none, true);
	s.note('work', { status: 'allowed' }, OPUS); assert.equal(s.limitedUntil('work'), 0);
	rmSync(d, { recursive: true, force: true });
});

test('recheck of a Fable cap reads the plan\'s Fable row, never the haiku probe', async () => {
	const d = tmp(); let now = Date.now(); let probed = 0;
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	s.probeFn = async () => { probed++; return { status: 'allowed' }; };
	s.note('work', fableCap(now), FABLE); now += 6 * 60_000;
	assert.equal(await s.recheck('work@fable', async () => ({ rows: [] })), false); assert.equal(probed, 0);
	s.checkedAt = {};
	assert.equal(await s.recheck('work@fable', async () => ({ rows: [{ label: 'Current week (all models)', percent: 80 }, { label: 'Current week (Fable)', percent: 100 }] })), false);
	s.checkedAt = {};
	assert.equal(await s.recheck('work@fable', async () => ({ rows: [{ label: 'Current week (all models)', percent: 80 }, { label: 'Current week (Fable)', percent: 12 }] })), true);
	assert.equal(s.limitedUntil('work@fable'), 0);
	rmSync(d, { recursive: true, force: true });
});

test('429 with retry-after: the wait comes from the text or the event, and an own login is not marked limited by a bare 429', () => {
	const d = tmp(); const now = Date.now();
	const s = quiet(new Spares({ dataDir: d, now: () => now }));
	const msg = (text) => ({ error: 'rate_limit', message: { content: [{ type: 'text', text }] } });
	assert.equal(retryAfterOf(msg('API Error: 429 {"type":"rate_limit_error"} retry-after: 30')), 30_000);
	assert.equal(retryAfterOf(msg('Rate limited. Please retry after 2 minutes.')), 120_000);
	assert.equal(retryAfterOf(msg('Too many requests, try again in 45 seconds')), 45_000);
	assert.equal(retryAfterOf(msg("You've hit your 5-hour limit · resets 6:50pm")), 0);
	s.note('spare:api', { status: 'rejected', retryAfter: 30 });
	assert.equal(s.limitedUntil('spare:api'), now + 30_000, 'no reset time: the retry-after');
	s.note('spare:k2', { status: 'rejected' }); assert.equal(s.limitedUntil('spare:k2'), now + 15 * 60_000, 'neither: 15 minutes');
	// a 429 on the own login comes with no rejected rate_limit_event: nothing is recorded, so the turn ends with its error and no failover
	assert.equal(s.limitedFor('work', OPUS), 0);
	rmSync(d, { recursive: true, force: true });
});

test('spend pushes: one each time the keys spend another $10 (Ben, 2026-12-10), across days and restarts; not for what was spent before; 0 = never', () => {
	const d = tmp(); let now = new Date('2026-12-10T10:00:00').getTime(); const pushes = [];
	writeFileSync(path.join(d, 'spares.json'), JSON.stringify({ spares: [{ name: 'api', token: KEY('k'), kind: 'api' }], seen: { 'spare:api': { at: 1, windows: {}, spent: { total: 741.88, day: '2026-12-10', today: 29.62 } } } }));
	const s = quiet(new Spares({ dataDir: d, now: () => now })); s.alertFn = (argv) => pushes.push(argv.at(-1));
	s.add('max2', TOK('a'));
	s.spend('spare:api', 1); assert.equal(pushes.length, 0, '$741.88 spent before this was built: no push for it');
	s.spend('spare:max2', 50); assert.equal(pushes.length, 0, 'a login spare costs nothing');
	s.spend('spare:api', 4); assert.equal(pushes.length, 0, '$746.88');
	s.spend('spare:api', 4); assert.equal(pushes.length, 1, '$750.88 crosses $750'); assert.match(pushes[0], /spent another \$10\.00: \$38\.62 today, \$38\.62 this month, \$750\.88 in all/);
	s.spend('spare:api', 5); assert.equal(pushes.length, 1, '$755.88');
	const again = quiet(new Spares({ dataDir: d, now: () => now })); again.alertFn = (argv) => pushes.push(argv.at(-1));
	now += 86400_000; again.spend('spare:api', 5); assert.equal(pushes.length, 2, 'remembered across a restart and a new day: $760.88');
	again.spend('spare:api', 25); assert.equal(pushes.length, 3, 'one push for a big turn that crosses two lines');
	again.setAlerts({ every: 0 }); again.spend('spare:api', 50); assert.equal(pushes.length, 3, '0 = never');
	again.setAlerts({ every: 20 }); again.spend('spare:api', 2); assert.equal(pushes.length, 3, 'a new step: nothing for the spend before it ($837.88)');
	again.spend('spare:api', 3); assert.equal(pushes.length, 4, 'the next multiple of $20 ($840)');
	rmSync(d, { recursive: true, force: true });
});

test('policy: defaults (no API, Opus fallback), validation, and the view', () => {
	const d = tmp(); const s = quiet(new Spares({ dataDir: d }));
	assert.deepEqual(s.policyOf('work'), { apiAll: false, apiModel: false, modelFallback: 'opus' });
	s.setPolicy('work', { apiAll: true, modelFallback: null });
	assert.deepEqual(s.policyOf('work'), { apiAll: true, apiModel: false, modelFallback: null });
	assert.throws(() => s.setPolicy('work', { apiAll: 'yes' }), /true or false/);
	assert.throws(() => s.setPolicy('work', { modelFallback: 'gpt' }), /modelFallback/);
	assert.throws(() => s.setAlerts({ every: -1 }), /dollar/);
	assert.deepEqual(s.view(['personal', 'work']).policy, { personal: { apiAll: false, apiModel: false, modelFallback: 'opus' }, work: { apiAll: true, apiModel: false, modelFallback: null } });
	assert.deepEqual(s.view([]).alerts, { every: 10 });
	rmSync(d, { recursive: true, force: true });
});

// ChatManager.failover with a stand-in process (as in spares.test.mjs), plus a store that keeps the chat's model
function setup({ model = FABLE, key = true, spares = [] } = {}) {
	const dir = tmp(); const meta = { model };
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => meta, upsertSession(_id, m) { Object.assign(meta, m); }, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	mgr.usage = async () => ({ rows: [] }); quiet(mgr.spares);
	if (key) mgr.spares.add('api', KEY('k'), 'api');
	for (const n of spares) mgr.spares.add(n, TOK('a'));
	const notes = [], sent = [];
	const v = { id: 'bbbbbbbb-1111-4222-8333-444444444444', cwd: dir, account: 'work', queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit(e) { if (e.t === 'note' || e.t === 'error') notes.push(e.text); } };
	const proc = (payer) => ({ payer, model: meta.model, working: false, pending: new Map(), bgTasks: [], switching: true, slept: false, after: 0,
		sleep() { this.slept = true; if (v.live === this) v.live = null; return Promise.resolve(); }, afterTurn() { this.after++; } });
	v.live = proc('work'); mgr.views.set(v.id, v);
	mgr.deliver = async (_v, item) => { if (!v.live) { mgr.choosePayer(v); v.live = proc(v.pay?.login || v.account); } sent.push(item); v.live.working = true; };
	return { mgr, v, meta, notes, sent, proc, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('failover on the Fable cap: the chat moves to Opus on the same login, never the API key', async () => {
	const t = setup();
	const old = t.v.live;
	t.mgr.spares.note('work', fableCap(Date.now()), old.model);
	await t.mgr.failover(t.v, old);
	assert.equal(old.slept, true); assert.equal(t.meta.model, 'opus', 'stored like a pick from the model menu');
	assert.equal(t.v.live.payer, 'work'); assert.equal(t.v.live.model, 'opus'); assert.equal(t.v.pay, null);
	assert.equal(t.sent.length, 1); assert.equal(t.sent[0].hidden, true); assert.match(t.sent[0].text, /model \(Fable\) hit its own weekly usage cap.*now runs on Opus, on the same login/);
	assert.equal(t.notes.length, 1); assert.match(t.notes[0], /Fable's own weekly cap on the work login is used up \(Fable weekly cap until .*\)\. This chat now runs on Opus on the same login, not an API key/);
	assert.equal(t.v.tried, null);
	t.done();
});

test('Fable cap, model fallback off, API fallback off: stays put and says so; with apiModel on: the API key, with the reason', async () => {
	const t = setup();
	t.mgr.spares.setPolicy('work', { modelFallback: null });
	t.mgr.spares.note('work', fableCap(Date.now()), FABLE);
	const live = t.v.live;
	await t.mgr.failover(t.v, live);
	assert.equal(live.slept, false); assert.equal(live.after, 1); assert.equal(t.sent.length, 0);
	assert.match(t.notes.at(-1), /Fable's own weekly cap on the work login is used up .*Pick another model.*The API key is not used for Fable in work chats/);
	t.mgr.spares.setPolicy('work', { apiModel: true });
	await t.mgr.failover(t.v, live);
	assert.equal(t.v.live.payer, 'spare:api');
	assert.match(t.notes.at(-1), /work login is out of Fable .*Carrying on with the API key "api" .*billed per token, because API fallback is on for Fable in work chats/);
	t.done();
});

test('whole-login limit with an API key but Allow API fallback off: no API; the note and a wake say so', async () => {
	const t = setup({ model: OPUS });
	t.mgr.spares.note('work', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.now() / 1000 + 3600 }, OPUS);
	const live = t.v.live;
	await t.mgr.failover(t.v, live);
	assert.equal(live.slept, false); assert.equal(t.sent.length, 0);
	assert.match(t.notes.at(-1), /No other spare has room left\. The API key is not used for work chats \(Settings, Spare logins: Allow API fallback\)/);
	t.done();
});

test('payerStale: an idle chat billed to an API key goes back to its own login once the policy no longer lets the key pay', async () => {
	const t = setup({ model: OPUS });
	t.mgr.spares.setPolicy('work', { apiAll: true });
	t.mgr.spares.note('work', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.now() / 1000 + 3600 }, OPUS);
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:api');
	t.v.live.working = false; t.v.tried = null;
	assert.equal(t.mgr.payerStale(t.v), false, 'allowed and still limited: the key stays');
	t.mgr.spares.setPolicy('work', { apiAll: false });
	assert.equal(t.mgr.payerStale(t.v), true, 'not allowed any more: the next message starts on the work login (and stops there if still limited)');
	t.done();
});

test('the 2026-12-10 case end to end: an Opus chat paid by the API key after a Fable-only cap goes back to the subscription at its next message', async () => {
	const t = setup({ model: OPUS });
	t.v.live = t.proc('spare:api'); t.v.live.model = OPUS; // started on the key while work was wrongly marked limited
	t.mgr.spares.note('work', fableCap(Date.now()), FABLE); // what is known now: only Fable's cap
	assert.equal(t.mgr.payerStale(t.v), true);
	await t.v.live.sleep(); t.mgr.choosePayer(t.v); assert.equal(t.v.pay, null, 'the next process is paid by the work login');
	t.done();
});

test('review fixes: the stored pick outranks the process being replaced; a Fable cap is rechecked against the profile\'s own usage', async () => {
	const t = setup({ model: FABLE });
	t.meta.model = 'opus'; // modelFallback (or the model menu) stored a pick; v.live is still the old Fable process
	assert.equal(t.mgr.chatModel(t.v), 'opus');
	t.done();
	const d = tmp(); let now = Date.now(); const asked = [];
	const s = quiet(new Spares({ dataDir: d, now: () => now, usage: async (a) => { asked.push(a); return { rows: [{ label: 'Current week (Fable)', percent: 5 }] }; } }));
	s.note('work', fableCap(now), FABLE); now += 6 * 60_000;
	assert.equal(await s.recheck('work@fable'), true); assert.deepEqual(asked, ['work'], 'asked as work, not "work@fable"');
	rmSync(d, { recursive: true, force: true });
});

/* ---------- a chat on another machine (docs/dev/remote-machines.md, "Usage limits and accounts") ---------- */
// A machine signed in to a profile's account runs that profile's chats: limits, spares and fallback are the profile's, shared with every
// computer on the account. Only a machine on an account no profile uses is tracked on its own (view.payKey "account:<email>").
function remoteSetup(opts, { payKey = null } = {}) {
	const t = setup(opts);
	t.v.machine = 'lab-pc-1a2b3c'; t.v.payKey = payKey;
	t.mgr.remotes = new Map([['lab-pc-1a2b3c', { id: 'lab-pc-1a2b3c', label: 'Lab PC', online: true }]]);
	t.v.live = t.proc(payKey || 'work');
	const wakes = []; t.mgr.wakes = { waiting: () => [], cancel() {}, create: async (_id, w) => { wakes.push(w); return w; } };
	return { ...t, wakes };
}

test('remote chat on the work account: its limit is the work profile\'s, and a spare login carries it on as it would here', async () => {
	const t = remoteSetup({ spares: ['max2'], key: false });
	const old = t.v.live, now = Date.now();
	t.mgr.spares.note(old.payer, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.round(now / 1000) + 3600 }, old.model);
	assert.ok(t.mgr.spares.limitedFor('work', FABLE) > 0, 'the work account is out, for every computer on it');
	await t.mgr.failover(t.v, old);
	assert.equal(old.slept, true);
	assert.equal(t.v.pay?.login, 'spare:max2'); assert.equal(t.v.live.payer, 'spare:max2');
	assert.match(t.notes[0], /The work login hit its usage limit\. Carrying on with the spare login "max2"/);
	t.done();
});

test('remote chat on an account no profile uses: no spare; another model, or a note and a wake at the reset', async () => {
	const t = remoteSetup({ spares: ['max2'] }, { payKey: 'account:lab@example.com' });
	const old = t.v.live, now = Date.now();
	t.mgr.spares.note(old.payer, fableCap(now), old.model);
	await t.mgr.failover(t.v, old);
	assert.equal(t.meta.model, 'opus', 'a one-model cap: the fallback model on the same login');
	assert.match(t.notes[0], /Fable's own weekly cap on the Claude login lab@example\.com on Lab PC is used up/);
	const u = remoteSetup({ spares: ['max2'] }, { payKey: 'account:lab@example.com' }), o2 = u.v.live;
	u.mgr.spares.note(o2.payer, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.round(now / 1000) + 3600 }, o2.model);
	await u.mgr.failover(u.v, o2);
	assert.equal(o2.slept, false); assert.equal(u.sent.length, 0); assert.equal(u.v.pay, undefined);
	assert.match(u.notes[0], /The Claude login lab@example\.com on Lab PC is out .*not one of build's profiles, so no spare login is used for it.*build wakes this chat when it resets/);
	assert.equal(u.wakes.length, 1);
	assert.equal(u.mgr.spares.limitedFor('work', FABLE), 0, 'the work profile is untouched');
	assert.equal(u.mgr.payerStale(u.v), false);
	t.done(); u.done();
});
