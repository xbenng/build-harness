// lib/restart-wakes.mjs: at a deploy's restart, chats that are working get an after-restart wake; idle, asleep and already-hooked
// ones do not; no marker (not a deploy), a stale or already-used marker, or max 0 do nothing; the cap keeps the newest; the next
// boot delivers the wake through the real ChatManager.message() with the live commit in the reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { Wakes } = await import('../lib/wakes.mjs');
const { ChatManager } = await import('../lib/chat.mjs');
const { recordInterrupted, interruptedChats, recordAtBoot, keepWorkingSnapshot, MARKER, SNAPSHOT, FRESH_MS } = await import('../lib/restart-wakes.mjs');

const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12';
const live = (o = {}) => ({ working: false, pending: new Map(), bgTasks: [], tasks: new Map(), lastActivity: 0, ...o });
function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'restart-wakes-'));
	const mgr = Object.create(ChatManager.prototype);
	const metas = {}; mgr.store = { session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; } };
	mgr.pingFeed = () => {}; mgr.dataDir = dir; mgr.views = new Map(); mgr.restartHold = true;
	mgr.delivered = []; mgr.deliver = async (v, item) => { mgr.delivered.push({ ...item, chat: v.id }); };
	const add = (id, o = {}) => { const v = { id, live: null, starting: false, queued: [], emit() {}, pushStatus() {}, saveQueue() {}, heldAsks: () => [], status: () => ({ title: `chat ${id}` }), ...o }; mgr.views.set(id, v); return v; };
	const chat = { views: mgr.views, store: mgr.store, view: async (id) => mgr.views.get(id) || null, message: (v, o) => mgr.message(v, o) };
	const wakes = (opts = {}) => new Wakes({ chat, dataDir: dir, timers: false, deployInfo: () => ({ commit: COMMIT }), ...opts });
	const marker = (o = {}) => writeFileSync(path.join(dir, MARKER), JSON.stringify({ at: Date.now(), commit: COMMIT, from: 'deployer', by: '/x/app', max: 10, ...o }));
	const readMarker = () => JSON.parse(readFileSync(path.join(dir, MARKER), 'utf8'));
	return { dir, mgr, add, chat, wakes, marker, readMarker, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const quiet = () => {};

test('not a deploy restart: no marker, nothing recorded, no wakes', async () => {
	const R = rig();
	try {
		R.add('a', { live: live({ working: true }) });
		const w = R.wakes();
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null);
		assert.equal(w.waiting().length, 0);
		assert.equal(existsSync(path.join(R.dir, MARKER)), false);
	} finally { R.done(); }
});

test('a deploy with nothing working: no wakes, the marker only says it was read', async () => {
	const R = rig();
	try {
		R.add('idle', { live: live() }); R.add('asleep');
		R.marker(); const w = R.wakes();
		const out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats, []); assert.equal(out.skipped, undefined);
		assert.equal(w.waiting().length, 0);
		assert.ok(R.readMarker().recordedAt);
	} finally { R.done(); }
});

test('working chats get an after-restart wake on the commit; idle, asleep, restart-chip-only, build-queued-only, side chats and already-hooked ones do not', async () => {
	const R = rig();
	try {
		R.add('working', { live: live({ working: true, lastActivity: 5 }) });
		R.add('starting', { starting: true });
		R.add('asking', { live: live({ pending: new Map([['q', {}]]) }) });
		R.add('bg', { live: live({ bgTasks: [{ id: 't' }] }) });
		R.add('queued', { live: live(), queued: [{ id: 'm', text: 'next', reason: 'slot' }] });
		R.add('idle', { live: live() });
		R.add('asleep');
		R.add('chips', { live: live(), queued: [{ id: 'm', text: 'later', reason: 'restart' }, { id: 'n', text: 'not sent', reason: 'held' }] });
		R.add('deployer', { live: live({ working: true }) });
		R.add('wakequeued', { live: live(), queued: [{ id: 'w', text: '[Wake-up …]', reason: 'after', system: true }] });
		R.add('side', { live: live({ working: true }) }); R.mgr.store.upsertSession('side', { sideOf: 'working' });
		const w = R.wakes();
		await w.create('deployer', { message: 'your deploy', after_restart: true, commit: COMMIT }, { by: 'deploy' });
		R.marker();
		const out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		const got = out.chats.map((c) => c.id).sort();
		assert.deepEqual(got, ['asking', 'bg', 'queued', 'starting', 'working']);
		const mine = w.waiting().filter((x) => x.by === 'restart');
		assert.equal(mine.length, 5);
		for (const x of mine) { assert.equal(x.when.after_restart, true); assert.equal(x.when.commit, COMMIT); assert.match(x.message, /cut short: build restarted to install a deploy \(commit abcdef123\)/); }
		assert.match(w.waiting('asking')[0].message, /while this chat was waiting for an answer/);
		assert.match(w.waiting('queued')[0].message, /with a message queued/);
		assert.equal(w.waiting('deployer').length, 1, 'the deploying chat keeps only its own hook');
		const m = R.readMarker(); assert.ok(m.recordedAt); assert.equal(m.chats.length, 5); assert.equal(m.from, 'deployer');
		// a second SIGTERM (a rollback's restart) does nothing more
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null);
		assert.equal(w.waiting().filter((x) => x.by === 'restart').length, 5);
	} finally { R.done(); }
});

test('the cap keeps the most recently active; max 0 is off; a stale marker is ignored; a bad commit is left out', async () => {
	const R = rig();
	try {
		for (let i = 0; i < 4; i++) R.add(`c${i}`, { live: live({ working: true, lastActivity: i }) });
		let w = R.wakes(); R.marker({ max: 2 });
		let out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats.map((c) => c.id), ['c3', 'c2']); assert.deepEqual(out.skipped.map((c) => c.id), ['c1', 'c0']);
		rmSync(path.join(R.dir, 'wakes.json'));
		w = R.wakes(); R.marker({ max: 0 });
		out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats, []); assert.equal(w.waiting().length, 0);
		R.marker({ at: Date.now() - FRESH_MS - 1000 });
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null); assert.equal(w.waiting().length, 0);
		R.marker({ max: 999, commit: 'not-a-commit' });
		out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.equal(out.max, 50); assert.equal(out.chats.length, 4);
		for (const x of w.waiting()) { assert.equal(x.when.commit, undefined); assert.doesNotMatch(x.message, /\(commit/); }
	} finally { R.done(); }
});

test('the next boot wakes the chat with the live commit in the reason, through ChatManager.message()', async () => {
	const R = rig();
	try {
		const v = R.add('working', { live: live({ working: true }) });
		R.marker(); const w1 = R.wakes();
		await recordInterrupted({ chat: R.mgr, wakes: w1, dataDir: R.dir, log: quiet });
		// the restart: the process is gone, the chat is asleep in the new one
		v.live = null;
		const w2 = R.wakes(); await w2.start();
		assert.equal(R.mgr.delivered.length, 1);
		const d = R.mgr.delivered[0];
		assert.equal(d.chat, 'working'); assert.equal(d.system, true);
		assert.match(d.text, /^\[Wake-up [0-9a-f]{8} from build: build restarted; live commit abcdef123 matches the abcdef123 you waited for\]\nYour turn was cut short/);
		assert.match(d.text, /Pick up where you left off/);
		assert.equal(w2.waiting().length, 0);
		// a rollback: the live commit differs, and the reason says so
		const R2 = rig();
		try {
			R2.add('x', { live: live({ working: true }) }); R2.marker(); await recordInterrupted({ chat: R2.mgr, wakes: R2.wakes(), dataDir: R2.dir, log: quiet });
			R2.mgr.views.get('x').live = null;
			await R2.wakes({ deployInfo: () => ({ commit: '1111111222222' }) }).start();
			assert.match(R2.mgr.delivered[0].text, /NOT the abcdef123 you waited for/);
		} finally { R2.done(); }
	} finally { R.done(); }
});

test('interruptedChats: meeting hosts and views without an id are not chats', () => {
	const mgr = { views: new Map([['', { id: '' }], ['a', { id: 'a', live: live({ working: true }), queued: [] }]]) };
	assert.deepEqual(interruptedChats(mgr).map((c) => c.id), ['a']);
});

// DOPS-3 (2026-12-23): the self-heal watchdog restarts a HUNG server, which cannot run its SIGTERM handler. The server keeps a snapshot
// of the working chats; the next server reads it with the watchdog's marker at boot.
const snapFile = (R) => path.join(R.dir, SNAPSHOT);
const readSnap = (R) => (existsSync(snapFile(R)) ? JSON.parse(readFileSync(snapFile(R), 'utf8')) : null);

test('the working-chats snapshot follows the working list, is rewritten only when it changes, and goes at a clean stop', async () => {
	const R = rig();
	try {
		const v = R.add('chat-aaaa-1', { live: live({ working: true, lastActivity: 2 }) }); R.add('chat-idle-1', { live: live() });
		let t = 1000; const k = keepWorkingSnapshot({ chat: R.mgr, dataDir: R.dir, everyMs: 3_600_000, now: () => t });
		await k.tick();
		assert.deepEqual(readSnap(R).chats, [{ id: 'chat-aaaa-1', title: 'chat chat-aaaa-1', why: ['running a turn'] }]); assert.equal(readSnap(R).at, 1000);
		t = 2000; await k.tick(); assert.equal(readSnap(R).at, 1000, 'unchanged list: not rewritten');
		v.live.pending.set('q', {}); await k.tick(); assert.deepEqual(readSnap(R).chats[0].why, ['running a turn', 'waiting for an answer']); assert.equal(readSnap(R).at, 2000);
		v.live = live(); await k.tick(); assert.equal(readSnap(R), null, 'nothing working: no file');
		v.live = live({ working: true }); await k.tick(); assert.ok(readSnap(R));
		await k.clear(); assert.equal(readSnap(R), null); await k.tick(); assert.equal(readSnap(R), null, 'stopped: no more writes');
	} finally { R.done(); }
});

test('boot after a self-heal restart of a hung server: the snapshot chats wake on this boot, saying the watchdog restarted build', async () => {
	const R = rig();
	try {
		writeFileSync(snapFile(R), JSON.stringify({ at: Date.now() - 120_000, pid: 1, chats: [
			{ id: 'chat-work-1', title: 'Work one', why: ['running a turn'] }, { id: 'chat-bg-0001', title: null, why: ['running background tasks'] },
			{ id: '../bad', why: ['x'] }, { id: 'chat-hooked', why: ['running a turn'] }] }));
		R.marker({ commit: undefined, from: undefined, by: 'selfheal', why: 'no answer (curl exit 28: timed out after 15 s)', max: 10 });
		for (const id of ['chat-work-1', 'chat-bg-0001', 'chat-hooked']) R.add(id); // asleep in the new server
		const w = R.wakes();
		await w.create('chat-hooked', { message: 'mine', after_restart: true }, { boot: 'older' }); // a deploying chat's own hook: left alone
		const out = await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats.map((c) => c.id), ['chat-work-1', 'chat-bg-0001']); assert.equal(out.atBoot, true);
		assert.ok(R.readMarker().recordedAt); assert.equal(R.readMarker().by, 'selfheal');
		// a second read (a second boot) does nothing more
		assert.equal(await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet }), null);
		// this server's start() delivers them (they belong to the boot before)
		await w.start();
		const got = R.mgr.delivered.filter((d) => d.chat !== 'chat-hooked');
		assert.equal(got.length, 2);
		assert.match(got[0].text, /^\[Wake-up [0-9a-f]{8} from build: build restarted; live commit abcdef123\]\nYour turn was cut short: build stopped answering \(no answer \(curl exit 28: timed out after 15 s\)\) and its self-heal watchdog restarted it while this chat was running a turn\./);
		assert.match(got[1].text, /while this chat was running background tasks/);
	} finally { R.done(); }
});

test('boot: no marker, an already-recorded marker, a stale one, or no snapshot wake no one; the cap holds', async () => {
	const R = rig();
	try {
		const snap = (n) => writeFileSync(snapFile(R), JSON.stringify({ at: Date.now(), chats: Array.from({ length: n }, (_, i) => ({ id: `chat-${String(i).padStart(4, '0')}`, why: ['running a turn'] })) }));
		snap(3);
		const w = R.wakes();
		assert.equal(await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet }), null, 'no marker');
		R.marker({ by: 'selfheal', recordedAt: Date.now() }); assert.equal(await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet }), null, 'the old server recorded it');
		R.marker({ by: 'selfheal', at: Date.now() - FRESH_MS - 1000 }); assert.equal(await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet }), null, 'stale');
		assert.equal(w.waiting().length, 0);
		R.marker({ by: 'selfheal', max: 2 }); const out = await recordAtBoot({ wakes: w, dataDir: R.dir, log: quiet });
		assert.equal(out.chats.length, 2); assert.equal(out.skipped.length, 1);
		rmSync(snapFile(R)); R.marker({ by: 'selfheal' }); const none = await recordAtBoot({ wakes: R.wakes(), dataDir: R.dir, log: quiet });
		assert.deepEqual(none.chats, []); assert.ok(R.readMarker().recordedAt);
	} finally { R.done(); }
});

test('a self-heal restart the old server could still answer: recorded in the SIGTERM handler with the watchdog wording, no commit', async () => {
	const R = rig();
	try {
		R.add('chat-alive-1', { live: live({ working: true }) });
		R.marker({ commit: undefined, by: 'selfheal', why: 'HTTP 503' });
		const out = await recordInterrupted({ chat: R.mgr, wakes: R.wakes(), dataDir: R.dir, log: quiet });
		assert.equal(out.chats.length, 1);
		R.mgr.views.get('chat-alive-1').live = null; await R.wakes().start();
		assert.match(R.mgr.delivered[0].text, /build stopped answering \(HTTP 503\) and its self-heal watchdog restarted it/);
		assert.doesNotMatch(R.mgr.delivered[0].text, /install a deploy/);
	} finally { R.done(); }
});

// issue #127: a deploy does not wait for Claude Code's Monitor; the restart's wake-up says which monitor stopped
test('a monitor does not hold up a deploy; other background tasks still do', () => {
	const r = rig();
	try {
		r.add('mon', { live: live({ bgTasks: [{ id: 'm1', type: 'monitor', description: 'tail the build log' }] }) });
		r.add('mcp', { live: live({ tasks: new Map([['m2', { id: 'm2', type: 'monitor_mcp', background: true }]]) }) });
		r.add('bash', { live: live({ bgTasks: [{ id: 'b1', type: 'local_bash', description: 'npm test' }, { id: 'm3', type: 'monitor' }] }) });
		const busy = r.mgr.busy();
		assert.deepEqual(busy.map((b) => b.id), ['bash']);
		assert.equal(busy[0].why, '1 background task(s)', 'the monitor beside it is not counted');
	} finally { r.done(); }
});
test('a chat that was only watching with a monitor is woken to start it again', async () => {
	const { message } = await import('../lib/restart-wakes.mjs');
	const mgr = { views: new Map([['m', { id: 'm', live: live({ bgTasks: [{ id: 'm1', type: 'monitor', description: 'tail the build log' }] }), queued: [] }],
		['w', { id: 'w', live: live({ working: true, bgTasks: [{ id: 'm2', type: 'monitor', description: 'wait for CI' }] }), queued: [] }]]) };
	const got = Object.fromEntries(interruptedChats(mgr).map((c) => [c.id, c.why]));
	assert.deepEqual(got.m, ['watching with a monitor (tail the build log)']);
	assert.deepEqual(got.w, ['running a turn', 'watching with a monitor (wait for CI)']);
	const only = message({ why: got.m, commit: COMMIT });
	assert.match(only, /^Build restarted to install a deploy \(commit abcdef123\) and stopped this chat's monitor \(tail the build log\)\. Start it again/);
	assert.doesNotMatch(only, /cut short/);
	assert.match(message({ why: got.w, commit: COMMIT }), /^Your turn was cut short: build restarted.*a monitor stopped too/);
});
