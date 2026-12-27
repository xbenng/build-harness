// Live (lib/chat.mjs) against a fake query (test/fake-query.mjs): the message pump, sleep, errors, cards and background work. No claude.
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { fakeQuery } from './fake-query.mjs';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
async function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'live-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery();
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup });
	const v = await mgr.create({ cwd: dir });
	const events = []; v.taps.add((e) => events.push(e));
	const live = await mgr.wake(v);
	return { mgr, v, live, fake, q: fake.last, events, done: () => { live.ended = true; live.wake?.(); fake.last.end(); rmSync(dir, { recursive: true, force: true }); } };
}
const result = (o = {}) => ({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, num_turns: 1, total_cost_usd: 0, ...o });
const bgChanged = (tasks) => ({ type: 'system', subtype: 'background_tasks_changed', tasks });
const started = (o) => ({ type: 'system', subtype: 'task_started', task_id: 't1', description: 'job', ...o });

test('Live is built from the injected query, not the SDK', async () => {
	const t = await setup();
	assert.equal(t.fake.queries.length, 1);
	assert.equal(t.q.options.cwd, t.v.cwd);
	t.done();
});

test('a result ends the turn: working goes false and a result event is emitted', async () => {
	const t = await setup();
	t.live.send('hi', 'u1'); assert.equal(t.live.working, true);
	await tick(); assert.equal(t.q.sent.length, 1);
	t.q.push(result());
	await tick(40);
	assert.equal(t.live.working, false);
	assert.ok(t.events.some((e) => e.t === 'result' && e.isError === false));
	t.done();
});

test('the process erroring mid-turn closes the chat with an error event and holds the queue', async () => {
	const t = await setup();
	t.live.send('hi', 'u1');
	t.v.queued.push({ id: 'q1', text: 'later', reason: 'after', images: [], files: [] });
	t.q.fail(new Error('claude exited with code 1'));
	await t.live.exited;
	assert.equal(t.live.working, false);
	assert.equal(t.v.live, null);
	assert.ok(t.events.some((e) => e.t === 'error' && /exited with code 1/.test(e.text)));
	assert.equal(t.v.queued[0].reason, 'held');
	t.done();
});

test('a wake-up message (system: true) is held ("Not sent") after Stop or an error like his own: nothing is re-sent behind Ben\'s back', async () => {
	const t = await setup();
	t.live.send('hi', 'u1');
	t.v.queued.push({ id: 'q1', text: 'his', reason: 'after', images: [], files: [] }, { id: 'q2', text: '[Wake-up 1 from build: x]', reason: 'after', system: true, images: [], files: [] });
	await t.live.interrupt();
	assert.deepEqual(t.v.queued.map((q) => q.reason), ['held', 'held']);
	assert.equal(t.mgr.store.session(t.v.id).queued.find((q) => q.id === 'q2').system, true, 'persisted');
	t.v.queued[0].reason = 'after'; t.v.queued[1].reason = 'slot';
	t.q.fail(new Error('claude exited with code 1'));
	await t.live.exited;
	assert.deepEqual(t.v.queued.map((q) => q.reason), ['held', 'held']);
	t.done();
});

test('a chat owned by a claude --bg session: a queued wake-up message starts ONE process and stays held', async () => {
	const t = await setup();
	t.live.send('hi', 'u1');
	t.v.queued.push({ id: 'q2', text: '[Wake-up 1 from build: x]', reason: 'after', system: true, images: [], files: [] });
	const n = t.fake.queries.length;
	t.q.fail(new Error('Session is running in the background (abc123)'));
	await t.live.exited; await tick(60);
	assert.equal(t.fake.queries.length, n, 'no new claude start');
	assert.equal(t.v.queued.find((q) => q.id === 'q2').reason, 'held');
	t.done();
});

test('at boot a saved wake-up message that a restart cut off (after/slot) is restored and sent by resumeAfterRestart; his own and a held one stay held', async () => {
	const t = await setup();
	const id = t.v.id; t.live.ended = true;
	t.mgr.store.upsertSession(id, { queued: [
		{ id: 'a', text: 'his', reason: 'after', images: [], files: [] },
		{ id: 'b', text: '[Wake-up 2 from build: y]', reason: 'slot', system: true, images: [], files: [] },
		{ id: 'c', text: '[Wake-up 3 from build: z]', reason: 'held', system: true, images: [], files: [] }] });
	t.mgr.views.delete(id);
	const sent = []; t.mgr.deliver = async (v, item) => { sent.push(item.id); };
	await t.mgr.resumeAfterRestart(); // the boot path: it loads the chat itself, nobody opens it
	await tick(60);
	const v2 = t.mgr.views.get(id);
	assert.deepEqual(v2.queued.map((q) => [q.id, q.reason]), [['a', 'held'], ['c', 'held']]); // b was restored as 'after' and has gone out
	assert.deepEqual(sent, ['b']);
	t.done();
});

test('sleep() ends the process quietly: no error, live cleared, stdin closed', async () => {
	const t = await setup();
	const p = t.live.sleep('idle');
	assert.equal(t.live.ended, true);
	assert.equal(t.v.live, null);
	t.q.end(); await p;
	assert.ok(!t.events.some((e) => e.t === 'error'));
	t.done();
});

test('an error after sleep() is not news (the CLI exits non-zero on the way out)', async () => {
	const t = await setup();
	const p = t.live.sleep('idle');
	t.q.fail(new Error('exited with code 143')); await p;
	assert.ok(!t.events.some((e) => e.t === 'error'));
	t.done();
});

test('sleep and close cancel pending cards', async () => {
	const t = await setup();
	let cancelled = 0;
	t.live.pending.set('r1', { cancel: () => cancelled++ }); t.live.pending.set('r2', { cancel: () => cancelled++ });
	const p = t.live.sleep('idle');
	assert.equal(cancelled, 4, 'sleep() and closed() each cancel what is still pending (cancel is idempotent in the real cards)');
	t.q.end(); await p;
	t.done();
});

test('a background task keeps the chat awake past the quiet time; a finished one does not', async () => {
	const t = await setup();
	const later = Date.now() + 10 * 3600_000;
	assert.equal(t.live.canSleep(later), true);
	t.q.push(bgChanged([{ task_id: 'b1', task_type: 'local_bash', description: 'sleep 999' }]));
	await tick();
	assert.equal(t.live.bgTasks.length, 1);
	assert.equal(t.live.canSleep(later), false);
	assert.equal(t.live.taskList().length, 1);
	t.q.push(bgChanged([]));
	await tick();
	assert.equal(t.live.canSleep(later), true);
	t.done();
});

test('ambient tasks are not activity: the chat may sleep', async () => {
	const t = await setup();
	t.q.push(bgChanged([{ task_id: 'w1', task_type: 'monitor_ws', description: 'watcher', ambient: true }]));
	await tick();
	assert.equal(t.live.canSleep(Date.now() + 10 * 3600_000), true);
	t.done();
});

test('a workflow (task_started, no is_backgrounded) keeps the chat awake and survives the turn result', async () => {
	const t = await setup();
	const later = Date.now() + 10 * 3600_000;
	t.live.send('run it', 'u1');
	// the CLI's list was empty when it started (the level signal may arrive before or after the edge): only task_started is seen
	t.q.push(started({ task_id: 'wf1', task_type: 'local_workflow', workflow_name: 'spec', description: '' }));
	await tick();
	assert.equal(t.live.bgTasks.length, 0);
	const row = t.live.taskList()[0];
	assert.equal(row.type, 'local_workflow'); assert.equal(row.background, true); assert.equal(row.description, 'spec');
	t.q.push(result()); await tick(40);
	assert.equal(t.live.taskList().length, 1, 'a workflow outlives the turn that started it');
	assert.equal(t.live.canSleep(later), false);
	assert.equal(t.mgr.movable(t.v), false);
	t.q.push({ type: 'system', subtype: 'task_notification', task_id: 'wf1', status: 'completed', summary: 'done' }); await tick();
	assert.equal(t.live.canSleep(later), true);
	t.done();
});

test('an empty background list does not drop a running workflow', async () => {
	const t = await setup();
	t.live.send('run it', 'u1');
	t.q.push(started({ task_id: 'wf1', task_type: 'local_workflow', workflow_name: 'spec', description: '' }));
	await tick();
	t.q.push(bgChanged([])); await tick();
	t.q.push(result()); await tick(40);
	assert.equal(t.live.taskList().length, 1);
	assert.equal(t.live.canSleep(Date.now() + 10 * 3600_000), false);
	t.q.push({ type: 'system', subtype: 'task_notification', task_id: 'wf1', status: 'completed', summary: 'done' }); await tick();
	assert.equal(t.live.canSleep(Date.now() + 10 * 3600_000), true);
	t.done();
});

test('a foreground subagent is dropped at the result', async () => {
	const t = await setup();
	t.q.push(started({ task_id: 'a1', task_type: 'local_agent', subagent_type: 'general-purpose', is_backgrounded: false }));
	await tick(); assert.equal(t.live.taskList().length, 1);
	t.q.push(result()); await tick(40);
	assert.equal(t.live.taskList().length, 0);
	t.done();
});

// #157: an idle chat stays awake past Claude Code's idle compaction (about 54 idle minutes), and sleeps at 90
test('an idle chat stays awake for an hour, so Claude Code can compact it while idle; it sleeps after 90 minutes', async () => {
	const t = await setup();
	const at = t.live.lastActivity, min = 60_000;
	assert.equal(t.live.canSleep(at + 30 * min), false, 'not at 30 minutes (the old time)');
	assert.equal(t.live.canSleep(at + 60 * min), false, 'not before idle compaction has had its chance');
	assert.equal(t.live.canSleep(at + 90 * min), true);
	t.done();
});
