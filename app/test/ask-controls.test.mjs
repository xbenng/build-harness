// Question cards Claude can wait on (wait_for_answer: a timer or until answered), withdraw (cancel_question), and that Ben can
// decline (Ben, 2026-11-19). The ChatManager card logic and the two tools, with a fake store and view: `node --test app/test/ask-controls.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
const { ChatManager, ASK_ANSWER, askDoneEv } = await import('../lib/chat.mjs');
const { askTools } = await import('../lib/asktools.mjs');

function setup() {
	const metas = {};
	const mgr = Object.create(ChatManager.prototype);
	mgr.store = { session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; } };
	mgr.pingFeed = () => {};
	const told = [];
	mgr.deliver = async (v, item) => { told.push(item); }; mgr.start = async (v, item) => { told.push(item); };
	const evs = [];
	const live = { working: false };
	const v = { id: 's1', live, queued: [], emit: (e) => evs.push(e), pushStatus() {}, saveQueue() {} };
	v.heldAsks = () => [...(v.askWaits || new Map())].filter(([, w]) => w.live === v.live && v.live);
	live.view = v; live.mgr = mgr;
	const tools = Object.fromEntries(askTools(live).map((t) => [t.name, t]));
	const call = (name, args = {}, extra = {}) => tools[name].handler(args, extra);
	const Q = [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }];
	return { mgr, v, live, evs, told, metas, call, Q };
}
const textOf = (r) => r.content.map((c) => c.text).join('');

test('a wait with a timer: the card stays open after it runs out, and the answer then goes as a message', async () => {
	const { mgr, v, call, Q, told } = setup();
	mgr.openAsk(v, 'toolu_a', Q);
	const p = call('wait_for_answer', { timeout_s: 0.05 });
	assert.equal(v.heldAsks().length, 1, 'held while waiting');
	assert.ok(v.heldAsks()[0][1].until > Date.now() - 1, 'with a deadline');
	const r = await p;
	assert.match(textOf(r), /still open/);
	assert.equal(v.heldAsks().length, 0);
	assert.equal(mgr.openAsks('s1'), 1);
	await mgr.answerAsk(v, 'toolu_a', { answers: { 'Which colour?': 'Blue' } });
	assert.equal(told.length, 1); assert.match(told[0].text, ASK_ANSWER);
});

test('a wait with no timer gets the answer as its result, and no message is sent', async () => {
	const { mgr, v, call, Q, told, evs } = setup();
	mgr.openAsk(v, 'toolu_b', Q);
	const p = call('wait_for_answer', {});
	assert.equal(v.heldAsks()[0][1].until, null, 'no deadline');
	await new Promise((r) => setTimeout(r, 30));
	assert.ok(await mgr.answerAsk(v, 'toolu_b', { answers: { 'Which colour?': 'Red' }, note: 'quickly' }));
	const r = await p;
	assert.match(textOf(r), /"Which colour\?"="Red"/); assert.match(textOf(r), /quickly/);
	assert.equal(told.length, 0, 'no hidden message');
	assert.equal(mgr.asksOf('s1').toolu_b.state, 'answered');
	assert.ok(evs.some((e) => e.t === 'resolved' && e.reqId === 'toolu_b' && e.answers['Which colour?'] === 'Red'));
});

test('declining: a waiting Claude is told in the tool result; otherwise by a hidden message', async () => {
	const { mgr, v, call, Q, told, evs } = setup();
	mgr.openAsk(v, 'toolu_c', Q);
	const p = call('wait_for_answer', { card_id: 'toolu_c' });
	await mgr.answerAsk(v, 'toolu_c', { decline: true, note: 'not my call' });
	assert.match(textOf(await p), /declined to answer.*not my call/);
	assert.equal(told.length, 0);
	assert.deepEqual(evs.find((e) => e.t === 'resolved').declined, true);
	mgr.openAsk(v, 'toolu_d', Q);
	await mgr.answerAsk(v, 'toolu_d', { decline: true });
	assert.equal(told.length, 1); assert.match(told[0].text, /^Ben declined to answer your question card \[toolu_d\]/); assert.match(told[0].text, ASK_ANSWER);
	assert.equal(mgr.asksOf('s1').toolu_d.state, 'declined');
	assert.deepEqual(askDoneEv(mgr.asksOf('s1').toolu_c), { cancelled: true, declined: true, note: 'not my call' });
});

test('dismiss still closes silently', async () => {
	const { mgr, v, Q, told } = setup();
	mgr.openAsk(v, 'toolu_e', Q);
	await mgr.answerAsk(v, 'toolu_e', { dismiss: true });
	assert.equal(told.length, 0); assert.equal(mgr.asksOf('s1').toolu_e.state, 'dismissed');
});

test('cancel_question withdraws the newest open card (or all), ends a wait on it, and refuses a settled one', async () => {
	const { mgr, v, call, Q, evs } = setup();
	mgr.openAsk(v, 'toolu_f', Q); await new Promise((r) => setTimeout(r, 5)); mgr.openAsk(v, 'toolu_g', Q);
	const w = call('wait_for_answer', { card_id: 'toolu_g' });
	const r = await call('cancel_question', { reason: 'found it myself' });
	assert.match(textOf(r), /Withdrew card \[toolu_g\]/);
	assert.match(textOf(await w), /withdrawn/);
	assert.deepEqual(evs.find((e) => e.t === 'resolved' && e.reqId === 'toolu_g'), { t: 'resolved', reqId: 'toolu_g', cancelled: true, withdrawn: true, reason: 'found it myself' });
	assert.equal(mgr.openAsks('s1'), 1);
	assert.equal(await mgr.answerAsk(v, 'toolu_g', { answers: {} }), false, 'a withdrawn card cannot be answered');
	const again = await call('cancel_question', { card_id: 'toolu_g' });
	assert.equal(again.isError, true); assert.match(textOf(again), /no longer open \(withdrawn\)/);
	mgr.openAsk(v, 'toolu_h', Q);
	assert.match(textOf(await call('cancel_question', { all: true })), /Withdrew 2 cards/);
	assert.equal(mgr.openAsks('s1'), 0);
	assert.equal((await call('cancel_question', {})).isError, true);
});

test('a wait on an unknown or settled card returns at once; a stopped call ends the wait and leaves the card open', async () => {
	const { mgr, v, call, Q } = setup();
	assert.equal((await call('wait_for_answer', {})).isError, true, 'nothing open');
	assert.match(textOf(await call('wait_for_answer', { card_id: 'nope' })), /no question card nope/);
	mgr.openAsk(v, 'toolu_i', Q);
	await mgr.answerAsk(v, 'toolu_i', { answers: { 'Which colour?': 'Blue' } });
	assert.match(textOf(await call('wait_for_answer', { card_id: 'toolu_i' })), /Blue/);
	mgr.openAsk(v, 'toolu_j', Q);
	const ac = new AbortController();
	const p = call('wait_for_answer', {}, { signal: ac.signal });
	ac.abort();
	assert.match(textOf(await p), /Stopped waiting/);
	assert.equal(mgr.openAsks('s1'), 1); assert.equal(v.heldAsks().length, 0);
});

test('a wait left behind by a process that has gone does not swallow the answer', async () => {
	const { mgr, v, call, Q, told } = setup();
	mgr.openAsk(v, 'toolu_k', Q);
	const p = call('wait_for_answer', {});
	v.live = { working: false }; // the process that waited was replaced
	await mgr.answerAsk(v, 'toolu_k', { answers: { 'Which colour?': 'Red' } });
	assert.match(textOf(await p), /Stopped waiting/);
	assert.equal(told.length, 1, 'sent as a message instead');
});

test('a message from Ben ends a wait (the card stays open), so it is never stuck behind the card', async () => {
	const { mgr, v, call, Q } = setup();
	mgr.openAsk(v, 'toolu_m', Q);
	const p = call('wait_for_answer', {});
	mgr.guard = () => {}; mgr.saveUpload = () => null; mgr.saveFile = () => null;
	v.live.working = true; v.saveQueue = () => {};
	await mgr.message(v, { text: 'actually, do something else' });
	assert.match(textOf(await p), /sent you a message instead/);
	assert.equal(mgr.openAsks('s1'), 1); assert.equal(v.heldAsks().length, 0);
});

// cancel_secret (Ben, 2026-11-30: "build agent should be able to cancel waiting for secret prompt")
test('cancel_secret withdraws the newest open form (or all), ends a request_secret call waiting on it, and Ben can no longer fill it in', async () => {
	const { mkdtempSync, existsSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const path = await import('node:path');
	const { requestSecret, SECRET_NOTE } = await import('../lib/secrets.mjs');
	const root = mkdtempSync(path.join(tmpdir(), 'cancel-secret-'));
	const old = process.env.SECRET_ROOTS; process.env.SECRET_ROOTS = root;
	try {
		const { mgr, v, live, call, evs, told } = setup();
		v.cwd = root; mgr.dataDir = path.join(root, 'data');
		assert.equal(Object.hasOwn(Object.fromEntries(askTools(live).map((t) => [t.name, t])), 'cancel_secret'), true);
		const none = await call('cancel_secret', {});
		assert.equal(none.isError, true); assert.match(textOf(none), /No open secret form/);
		// a call that waits (wait_s) returns as soon as the form is withdrawn
		const waiting = requestSecret(live, { path: path.join(root, 'k', 'a'), label: 'Key A', wait_s: 60 }, { _meta: { 'claudecode/toolUseId': 'toolu_sa' } });
		for (const until = Date.now() + 10_000; mgr.openSecrets('s1') < 1 && Date.now() < until;) await new Promise((r) => setTimeout(r, 2)); // A is posted first (a fixed 5 ms flaked on a busy runner)
		const posted = await requestSecret(live, { path: path.join(root, 'k', 'b'), label: 'Key B' }, { _meta: { 'claudecode/toolUseId': 'toolu_sb' } });
		assert.match(textOf(posted), /cancel_secret/, 'the posted note says how to withdraw it');
		assert.equal(mgr.openSecrets('s1'), 2);
		const r1 = await call('cancel_secret', { reason: 'wrong path' });
		assert.match(textOf(r1), /Withdrew secret form \[toolu_sb\]/, 'the newest by default');
		assert.deepEqual(evs.find((e) => e.t === 'resolved' && e.reqId === 'toolu_sb'), { t: 'resolved', reqId: 'toolu_sb', secret: 'withdrawn', cancelled: true, withdrawn: true, reason: 'wrong path' });
		assert.equal(mgr.secretsOf('s1').toolu_sb.state, 'withdrawn'); assert.equal(mgr.secretsOf('s1').toolu_sb.reason, 'wrong path');
		await assert.rejects(mgr.saveSecret(v, 'toolu_sb', 'x'), { status: 410 }); assert.equal(existsSync(path.join(root, 'k', 'b')), false);
		assert.equal(await mgr.cancelSecret(v, 'toolu_sb'), false, 'Ben cannot cancel it again');
		const again = await call('cancel_secret', { form_id: '[toolu_sb]' });
		assert.equal(again.isError, true); assert.match(textOf(again), /no longer open \(withdrawn\)/);
		// the form being saved right now is not withdrawn
		mgr.secretBusy = new Set(['toolu_sa']);
		const busy = await call('cancel_secret', { form_id: 'toolu_sa' });
		assert.equal(busy.isError, true); assert.match(textOf(busy), /saving/); mgr.secretBusy.clear();
		// all: the waiting one too
		const r2 = await call('cancel_secret', { all: true });
		assert.match(textOf(r2), /Withdrew secret form \[toolu_sa\]/);
		assert.match(textOf(await waiting), /withdrawn \(cancel_secret\); nothing was saved/);
		assert.equal(mgr.openSecrets('s1'), 0);
		assert.equal(told.filter((t) => SECRET_NOTE.test(t.text || t)).length, 0, 'Claude is not sent a note about its own withdrawal');
		const unknown = await call('cancel_secret', { form_id: 'nope' });
		assert.equal(unknown.isError, true); assert.match(textOf(unknown), /no secret form nope/);
	} finally { if (old === undefined) delete process.env.SECRET_ROOTS; else process.env.SECRET_ROOTS = old; }
});

// Two forms (or cards) posted in the same millisecond carry the same `at`: the one posted last is still the newest (2026-12-25)
test('with equal times, the form or card posted last is the newest', async (t) => {
	t.mock.method(Date, 'now', () => 1_800_000_000_000);
	const { mgr, v, call, Q } = setup();
	for (const id of ['toolu_s1', 'toolu_s2', 'toolu_s3']) mgr.openSecret(v, id, { label: id, path: `/tmp/${id}` });
	assert.equal(new Set(Object.values(mgr.secretsOf('s1')).map((f) => f.at)).size, 1, 'one shared time');
	for (const id of ['toolu_s3', 'toolu_s2', 'toolu_s1']) assert.match(textOf(await call('cancel_secret', {})), new RegExp(`Withdrew secret form \\[${id}\\]`));
	for (const id of ['toolu_q1', 'toolu_q2', 'toolu_q3']) mgr.openAsk(v, id, Q);
	assert.equal(new Set(Object.values(mgr.asksOf('s1')).map((a) => a.at)).size, 1, 'one shared time');
	for (const id of ['toolu_q3', 'toolu_q2', 'toolu_q1']) assert.match(textOf(await call('cancel_question', {})), new RegExp(`Withdrew card \\[${id}\\]`));
});

test('cancel_secret is not offered when the secret tool is off', async () => {
	const old = process.env.SECRET_TOOL; process.env.SECRET_TOOL = '0';
	try { const { live } = setup(); assert.equal(askTools(live).some((t) => t.name === 'cancel_secret'), false); }
	finally { if (old === undefined) delete process.env.SECRET_TOOL; else process.env.SECRET_TOOL = old; }
});
