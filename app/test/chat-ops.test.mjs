// Chat operations (pin, archive, conversation mode) characterised (2026-11-26, roadmap stage 4), so that moving them into
// ChatManager changes nothing:
// 1) the spoken commands (pin this / unpin this / archive this + yes) through a real Voice over a real ChatManager with a stub store
// 2) PATCH /api/sessions/:id {pinned|archived|convo} on a throwaway server: the meta written, pin order, the 409 on a busy chat
import { archive as archiveByVoice } from '../lib/voice-commands.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatManager } from '../lib/chat.mjs';
import { Voice } from '../lib/voice.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

function setup(live = null) {
	const dir = mkdtempSync(path.join(tmpdir(), 'chatops-'));
	const sessions = { other: { pinned: true, pinOrder: 4 } };
	const writes = [];
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id], upsertSession(id, p) { writes.push([id, { ...p }]); sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	let pings = 0; mgr.pingFeed = () => { pings++; };
	const v = { id: 'cur', cwd: '/work/x', account: 'personal', queued: [], speakers: new Set(), saidLog: [], events: [], live, pushes: 0, pushStatus() { this.pushes++; }, status: () => ({}) };
	const neighbour = { id: 'nb', title: 'Neighbour', project: 'Home' };
	mgr.views.set(v.id, v);
	mgr.list = async () => [{ id: 'cur', title: 'Current', project: 'Home' }, neighbour];
	const voice = new Voice({ chat: mgr, store, file: path.join(dir, 'voice.json'), account: 'personal', projects: () => [] });
	voice.nluLog = () => {};
	// done waits for what Voice writes in the background: Decisions' mkdir of voice/ and VoiceAudio's usage read (from the constructor),
	// then the decision log's queued seq and month-file writes (each hear() queues them and does not wait). Removing the folder while one
	// is in flight recreates a file or voice/ mid-rm, and rmSync fails with ENOTEMPTY (GitHub's runners, PR #5, 2026-12-19)
	return { mgr, v, voice, sessions, writes, pings: () => pings, done: async () => { await voice.decisions.ready; await voice.audio.use; await voice.decisions.idle(); rmSync(dir, { recursive: true, force: true }); } };
}

test('voice: pin this writes pinned, origin, cwd, a pin order below the others, and pings the feed; unpin drops the order', async () => {
	const t = setup();
	await t.voice.hear(t.v, 'pin this'); const r = await t.voice.hear(t.v, 'pin it'); // asks first, its own word confirms (stage 3)
	assert.equal(r.said, 'Pinned.');
	assert.deepEqual(t.writes, [['cur', { pinned: true, origin: 'adopted', cwd: '/work/x' }]]);
	assert.equal(t.sessions.cur.pinOrder, 5);
	assert.equal(t.pings(), 1);
	await t.voice.hear(t.v, 'pin this'); await t.voice.hear(t.v, 'pin it'); // already pinned: written again, order kept, still pings
	assert.equal(t.sessions.cur.pinOrder, 5); assert.equal(t.pings(), 2);
	await t.voice.hear(t.v, 'unpin this'); const u = await t.voice.hear(t.v, 'unpin it');
	assert.equal(u.said, 'Unpinned.');
	assert.equal(t.sessions.cur.pinned, false); assert.ok(!('pinOrder' in t.sessions.cur));
	assert.equal(t.pings(), 3);
	await t.done();
});

test('voice: an existing origin is kept', async () => {
	const t = setup(); t.sessions.cur = { origin: 'build' };
	await t.voice.hear(t.v, 'pin this'); await t.voice.hear(t.v, 'pin it');
	assert.equal(t.writes[0][1].origin, 'build');
	await t.done();
});

test('voice: archive asks first, says no to a busy chat, and on its own word ("archive it", never a bare yes) archives, sleeps the process, pings and opens the neighbour', async () => {
	const slept = [];
	const t = setup({ working: false, pending: new Map(), bgTasks: [], sleep: async (w) => { slept.push(w); } });
	const ask = await t.voice.hear(t.v, 'archive this');
	assert.equal(ask.said, 'Archive this chat? Say archive it, or no.');
	assert.equal(t.writes.length, 0);
	const no = await t.voice.hear(t.v, 'no');
	assert.equal(no.said, 'Okay, not archiving.'); assert.equal(t.writes.length, 0);
	await t.voice.hear(t.v, 'archive this');
	const yes = await t.voice.hear(t.v, 'archive it');
	assert.deepEqual(t.writes, [['cur', { archived: true, origin: 'adopted', cwd: '/work/x' }]]);
	assert.deepEqual(slept, ['idle']);
	assert.equal(t.pings(), 1);
	assert.match(yes.said, /^Archived\. Switching to Neighbour\./);
	assert.equal(yes.command, 'open'); assert.equal(yes.id, 'nb');
	// busy: refused at the first ask, nothing written
	for (const busy of [{ working: true }, { pending: new Map([['a', 1]]) }, { bgTasks: [{ id: 'b' }] }]) {
		const b = setup({ working: false, pending: new Map(), bgTasks: [], sleep: async () => {}, ...busy });
		const r = await b.voice.hear(b.v, 'archive this');
		assert.equal(r.said, 'Claude is still busy in this chat, so I did not archive it. Say stop first.');
		assert.equal(b.v.cmdPending, null); assert.equal(b.writes.length, 0);
		await b.done();
	}
	// it became busy between the question and the yes
	const c = setup({ working: false, pending: new Map(), bgTasks: [], sleep: async () => {} });
	await c.voice.hear(c.v, 'archive this'); c.v.live.working = true;
	const r = await c.voice.hear(c.v, 'archive it');
	assert.equal(r.said, 'Claude is busy in this chat now, so I did not archive it.'); assert.equal(c.writes.length, 0);
	await c.done(); await t.done();
});

/* ---------- PATCH over HTTP ---------- */
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('PATCH /api/sessions/:id pinned / archived / convo on a throwaway server', async () => {
	const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-chatops-'); for (const d of ['data', 'scratch', 'claude']) mkdirSync(`${D}/${d}`, { recursive: true });
	const PORT = await freePort(), BASE = `http://127.0.0.1:${PORT}`;
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_CTL_SOCKET', 'BUILD_LIVE', 'BUILD_PROGRESS']) delete env[k];
	env.ACCOUNTS = `personal:${D}/claude`;
	const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', BOARD_TRIAGE: 'rules', SEARCH_WARM: '0', BUILD_TEST_INSTANCE: D }, stdio: ['ignore', 'ignore', 'ignore'], detached: true });
	const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
	const call = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
	try {
		for (let i = 0; i < 480; i++) { if (await fetch(`${BASE}/healthz`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 25)); }
		const mk = async () => (await call('POST', '/api/sessions', { cwd: `${D}/scratch` })).body.id;
		const [a, b] = [await mk(), await mk()];
		const rows = async (scope = 'main') => (await call('GET', `/api/sessions?scope=${scope}&limit=50`)).body.sessions;
		const row = async (id, scope) => (await rows(scope)).find((r) => r.id === id);
		// pin: a fresh pin goes below the others; the same pin again keeps its place; unpin clears it
		assert.equal((await call('PATCH', `/api/sessions/${a}`, { pinned: true })).status, 200);
		assert.equal((await call('PATCH', `/api/sessions/${b}`, { pinned: true })).status, 200);
		let [ra, rb] = [await row(a), await row(b)];
		assert.equal(ra.pinned, true); assert.equal(rb.pinned, true);
		assert.ok(rb.pinOrder > ra.pinOrder, `second pin below the first: ${ra.pinOrder} ${rb.pinOrder}`);
		const first = ra.pinOrder;
		await call('PATCH', `/api/sessions/${a}`, { pinned: true });
		assert.equal((await row(a)).pinOrder, first);
		await call('PATCH', `/api/sessions/${a}`, { pinned: false });
		ra = await row(a); assert.equal(ra.pinned, false); assert.ok(ra.pinOrder == null);
		// convo: on and off show in the status and the row
		const on = await call('PATCH', `/api/sessions/${a}`, { convo: true });
		assert.equal(on.body.status.convo, true); assert.equal((await row(a)).convo, true);
		assert.equal((await call('PATCH', `/api/sessions/${a}`, { convo: true })).body.status.convo, true); // same again: no change
		assert.equal((await call('PATCH', `/api/sessions/${a}`, { convo: false })).body.status.convo, false);
		// archive: leaves the main list, shows in the archive
		assert.equal((await call('PATCH', `/api/sessions/${a}`, { archived: true })).status, 200);
		assert.equal(await row(a), undefined);
		assert.ok((await rows('archived')).some((r) => r.id === a));
		await call('PATCH', `/api/sessions/${a}`, { archived: false });
		assert.ok(await row(a));
		// two fields in one PATCH
		const both = await call('PATCH', `/api/sessions/${b}`, { pinned: false, convo: true });
		assert.equal(both.status, 200); assert.equal((await row(b)).pinned, false); assert.equal((await row(b)).convo, true);
	} finally {
		if (srv.exitCode === null && srv.signalCode === null) { let t; await new Promise((r) => { srv.once('exit', r); group('SIGTERM'); t = setTimeout(r, 3000); }); clearTimeout(t); }
		group('SIGKILL'); await new Promise((r) => setTimeout(r, 50));
		rmSync(D, { recursive: true, force: true });
	}
});

test('ChatManager.archive refuses a busy chat with 409 and writes nothing; pin/setConvo/busyWhy', async () => {
	const { busyWhy } = await import('../lib/chat.mjs');
	for (const [busy, why] of [[{ working: true }, 'working'], [{ pending: new Map([['a', 1]]) }, 'waiting for an answer'], [{ bgTasks: [{ id: 'b' }] }, 'background tasks']]) {
		const t = setup({ working: false, pending: new Map(), bgTasks: [], sleep: async () => {}, ...busy });
		assert.equal(busyWhy(t.v.live), why);
		await assert.rejects(t.mgr.archive(t.v, true, { by: 'page' }), (e) => e.status === 409 && /still busy/.test(e.message));
		assert.equal(t.writes.length, 0);
		await t.mgr.archive(t.v, false); // un-archiving is never refused
		assert.equal(t.writes.length, 1);
		await t.done();
	}
	// a background task known only from task events: not busy by the plain test, busy when deep (what archive and sleep use)
	const l = { working: false, pending: new Map(), bgTasks: [], tasks: new Map([['x', { background: true }]]) };
	assert.equal(busyWhy(l), null); assert.equal(busyWhy(l, { deep: true }), 'background tasks'); assert.equal(busyWhy(null), null);
	const t = setup(); // by id, and setConvo: brief 'on' / back to null / 'off', no change when unchanged
	t.v.live = {};
	assert.equal(t.mgr.setConvo('cur', true), true); assert.equal(t.v.convoBrief, 'on');
	assert.deepEqual(t.writes, [['cur', { convo: true, origin: 'adopted', cwd: '/work/x' }]]); assert.equal(t.v.pushes, 1);
	assert.equal(t.mgr.setConvo('cur', true), false); assert.equal(t.v.pushes, 1); assert.equal(t.writes.length, 1);
	t.mgr.setConvo('cur', false); assert.equal(t.v.convoBrief, null);
	t.v.convoBrief = null; t.mgr.setConvo('cur', true); t.v.convoBrief = 'sent'; t.mgr.setConvo('cur', false); assert.equal(t.v.convoBrief, 'off');
	t.v.live = null; t.v.convoBrief = 'stale'; t.mgr.setConvo('cur', true); assert.equal(t.v.convoBrief, null); // no process: nothing to tell
	t.v.convoBrief = 'stale'; t.mgr.setConvo('cur', false); assert.equal(t.v.convoBrief, null);
	assert.throws(() => t.mgr.pin('nope', true), (e) => e.status === 404);
	await t.done();
});

test('voice archive: a chat that starts working while the list is read is not archived, and he is told', async () => {
	const t = setup({ working: false, pending: new Map(), bgTasks: [], sleep: async () => {} });
	const rows = t.mgr.list; t.mgr.list = async (o) => { t.v.live.working = true; return rows(o); };
	const r = await archiveByVoice(t.voice, t.v);
	assert.match(r.say, /busy in this chat now/); assert.equal(t.writes.length, 0);
	await t.done();
});

// a chat whose only work is a workflow (a local_workflow task known from task events, not in the CLI's bgTasks): archiving, sleeping and
// the voice archive must treat it as busy (they used the plain busy test, which killed the workflow)
const wfLive = (slept) => ({ working: false, pending: new Map(), bgTasks: [], tasks: new Map([['wf', { background: true, type: 'local_workflow' }]]), sleep: async (w) => { slept.push(w); } });

test('archive, sleepIdle and voice archive refuse a chat whose only work is a workflow task (409), and go through when it is idle', async () => {
	const slept = [];
	const t = setup(wfLive(slept));
	await assert.rejects(t.mgr.archive(t.v, true, { by: 'page' }), (e) => e.status === 409 && /still busy/.test(e.message));
	await assert.rejects(t.mgr.sleepIdle(t.v), (e) => e.status === 409 && /still busy/.test(e.message));
	assert.equal(t.writes.length, 0); assert.deepEqual(slept, []);
	const ask = await t.voice.hear(t.v, 'archive this'); // first check, at the ask
	assert.match(ask.said, /still busy/); assert.equal(t.v.cmdPending, null);
	const c = setup({ working: false, pending: new Map(), bgTasks: [], tasks: new Map(), sleep: async (w) => { slept.push(w); } }); // second check: busy between ask and yes
	await c.voice.hear(c.v, 'archive this'); c.v.live.tasks.set('wf', { background: true });
	assert.equal((await c.voice.hear(c.v, 'archive it')).said, 'Claude is busy in this chat now, so I did not archive it.'); assert.equal(c.writes.length, 0);
	// a finished (not background) task and an idle chat: sleep works
	t.v.live.tasks.clear();
	await t.mgr.sleepIdle(t.v); assert.deepEqual(slept, ['idle']);
	await assert.rejects(t.mgr.sleepIdle('nope'), (e) => e.status === 404);
	const idle = setup(); await t.mgr.sleepIdle(idle.v); await idle.done(); // no process: nothing to do
	await t.done(); await c.done();
});

test('shutdown: a process put to sleep does not hand its queued message to a new process (drain and releaseSlots are off)', async () => {
	const t = setup({ working: false, pending: new Map(), bgTasks: [], q: { close() {} }, sleep: async () => { t.mgr.releaseSlots(); t.mgr.drain(t.v); } });
	t.v.subs = new Set(); t.v.saveQueue = () => { t.saved = (t.saved || 0) + 1; };
	t.v.queued.push({ id: 'q1', text: 'hello', reason: 'after', images: [], files: [] });
	t.mgr.store.flush = () => {};
	const sent = []; t.mgr.deliver = async (v, item) => { sent.push(item.id); };
	t.mgr.drain(t.v); assert.deepEqual(sent, ['q1'], 'before shutdown a drain delivers'); // control: the stub does deliver
	t.v.queued.push({ id: 'q2', text: 'later', reason: 'after', images: [], files: [] });
	await t.mgr.shutdown();
	assert.deepEqual(sent, ['q1'], 'nothing handed over while stopping');
	assert.deepEqual(t.v.queued.map((q) => q.id), ['q2'], 'the queued message stays in the saved queue');
	await t.done();
});

test('restIdle puts idle chats to sleep, but not one whose only work is a workflow task, nor one with a queued message', async () => {
	const slept = [];
	const live = (tasks) => ({ working: false, pending: new Map(), bgTasks: [], tasks: new Map(tasks), sleep: (w) => { slept.push(w); } });
	const t = setup(live([['wf', { background: true, type: 'local_workflow' }]]));
	t.mgr.restIdle(); assert.deepEqual(slept, []);
	t.v.live.tasks.clear(); t.v.queued.push({ id: 'q' }); t.mgr.restIdle(); assert.deepEqual(slept, []);
	t.v.queued.length = 0; t.mgr.restIdle(); assert.deepEqual(slept, ['idle']);
	await t.done();
});
