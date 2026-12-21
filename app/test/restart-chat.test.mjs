// lib/restart-chat.mjs: a new claude process on the same conversation. Stand-in views and manager: no claude is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { restartChat, restartAfterTurn, restartAll, restartDue } from '../lib/restart-chat.mjs';

const busy = (l) => (!l ? null : l.working ? 'working' : l.bg ? 'background tasks' : null), nap = () => new Promise((r) => setTimeout(r, 10));
function view(live, o = {}) { const v = { id: 'abcdefgh', queued: [], log: [], pushStatus() {}, emit(e) { v.log.push(e.text); }, live: null, ...o }; const proc = (l) => ({ ...l, async sleep() { v.log.push('slept'); v.live = null; } }); if (live) v.live = proc(live); v.proc = proc; return v; }
const mgr = (...views) => { const m = { views: new Map(views.map((v, i) => [i, v])), drained: 0, answer: 'woke', drain() { m.drained++; }, async prewarm(v) { if (m.answer === 'woke') { v.live = v.proc({ fresh: true }); v.log.push('woke'); } return m.answer; } }; return m; };

test('an idle chat gets a new process at once and says so; an asleep one is just started', async () => {
	const v = view({}), m = mgr(v), r = await restartChat(m, v, { busy });
	assert.deepEqual(r, { ok: true, state: 'restarted' }); assert.deepEqual(v.log.slice(0, 2), ['slept', 'woke']); assert.match(v.log[2], /Claude restarted/); assert.ok(v.live.fresh);
	const a = view(null); assert.equal((await restartChat(mgr(a), a, { busy })).state, 'restarted'); assert.deepEqual(a.log, ['woke']);
});

test('a busy chat is never cut: it restarts when its turn and background work are over, then gets its waiting messages', async () => {
	const v = view({ working: true }), m = mgr(v);
	assert.deepEqual(await restartChat(m, v, { busy }), { ok: true, queued: true, why: 'working' }); assert.deepEqual(v.log, []); assert.equal(restartDue(v, busy), false);
	v.live.working = false; v.live.bg = true; assert.equal(restartAfterTurn(m, v, busy), false, 'background work goes on');
	v.live.bg = false; assert.equal(restartAfterTurn(m, v, busy), true); await nap();
	assert.deepEqual(v.log.slice(0, 2), ['slept', 'woke']); assert.equal(m.drained, 1); assert.equal(v.restartWanted, false);
	assert.equal(restartAfterTurn(m, v, busy), false, 'once');
});

test('messages waiting for a turn go first; one being started counts as busy', async () => {
	const v = view({}, { queued: [{ reason: 'after' }] }); assert.equal((await restartChat(mgr(v), v, { busy })).why, 'messages waiting');
	const s = view(null, { starting: true }); assert.equal((await restartChat(mgr(s), s, { busy })).why, 'starting');
	const h = view({}, { queued: [{ reason: 'held' }] }); assert.equal((await restartChat(mgr(h), h, { busy })).state, 'restarted');
});

test('while build waits to restart itself, the next message starts the new process; a refusal is an error', async () => {
	const v = view({}), m = mgr(v); m.answer = 'held'; assert.equal((await restartChat(m, v, { busy })).state, 'next message'); assert.deepEqual(v.log, ['slept']);
	const r = view({}), n = mgr(r); n.answer = 'refused'; await assert.rejects(restartChat(n, r, { busy }), { status: 403 });
});

test('all running chats of one profile or machine: idle ones wait asleep for their next message', async () => {
	const a = view({}, { k: 1 }), b = view({ working: true }, { k: 1 }), c = view({}, { k: 2 }), d = view(null, { k: 1 });
	assert.deepEqual(await restartAll(mgr(a, b, c, d), (v) => v.k === 1, { busy }), { restarted: 1, queued: 1 });
	assert.deepEqual([a.log, b.restartWanted, c.log, d.log], [['slept'], true, [], []]);
});
