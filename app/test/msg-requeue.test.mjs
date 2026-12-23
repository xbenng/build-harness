// Issue #120: a message sent into a running turn that the process never read goes back into the chat's queue and out again once,
// unless the transcript shows it was read after all. ChatManager with a stand-in query (test/fake-query.mjs); no claude.
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { fakeQuery } from './fake-query.mjs';

const settle = async (until, ms = 3000) => { const t = Date.now(); while (!until()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
const texts = (q) => q.sent.map((m) => (Array.isArray(m.message?.content) ? m.message.content.map((b) => b.text).join(' ') : m.message?.content));

async function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'requeue-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery();
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup });
	const transcript = path.join(dir, 'transcript.jsonl'); mgr.pathFor = () => transcript; // never the real account folder
	const v = await mgr.create({ cwd: dir });
	const events = []; v.taps.add((e) => events.push(e));
	const item = (text) => ({ id: text.slice(0, 8), text, images: [], files: [], reason: null, at: Date.now() });
	// a turn running, and a second message sent into it
	await mgr.deliver(v, item('first'));
	await settle(() => fake.queries[0]?.sent.length === 1);
	v.live.working = true;
	await mgr.deliver(v, item('second'));
	await settle(() => fake.queries[0].sent.length === 2);
	const mid = events.filter((e) => e.t === 'user').at(-1);
	return { dir, mgr, v, fake, store, events, mid, transcript, done: () => { for (const q of fake.queries) { try { q.end(); } catch {} } if (v.live) { v.live.ended = true; v.live.wake?.(); } rmSync(dir, { recursive: true, force: true }); } };
}

test('the process ends before reading it: it goes out again as the next turn, once', async () => {
	const t = await setup();
	try {
		assert.equal(t.mid.delivery, 'waiting');
		assert.deepEqual(t.store.session(t.v.id).inflight.map((x) => [x.uuid, x.text]), [[t.mid.uuid, 'second']], 'kept in the meta while in flight');
		t.fake.queries[0].end(); // the process is gone (a crash, a restart of it)
		await settle(() => t.fake.queries.length === 2 && t.fake.queries[1].sent.length === 1);
		assert.deepEqual(texts(t.fake.queries[1]), ['second']);
		assert.equal(t.mid.delivery, 'lost', 'the old row says it was not read');
		const users = t.events.filter((e) => e.t === 'user');
		assert.deepEqual(users.map((e) => e.text), ['first', 'second', 'second'], 'sent again as a new message');
		assert.notEqual(users[2].uuid, t.mid.uuid);
		assert.equal(t.v.queued.length, 0);
		assert.equal(t.store.session(t.v.id).inflight, undefined, 'the meta no longer keeps it');
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(t.fake.queries.length, 2); assert.equal(t.fake.queries[1].sent.length, 1, 'not twice');
	} finally { t.done(); }
});

test('the transcript shows the CLI read it after all: not sent again, the old row reads seen', async () => {
	const t = await setup();
	try {
		writeFileSync(t.transcript, JSON.stringify({ type: 'attachment', uuid: 'x', attachment: { type: 'queued_command', source_uuid: t.mid.uuid } }) + '\n');
		t.fake.queries[0].end();
		await settle(() => t.mid.delivery === 'seen');
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(t.v.queued.length, 0);
		assert.ok(t.fake.queries.slice(1).every((q) => q.sent.length === 0), 'nothing sent to the new process');
		assert.deepEqual(t.events.filter((e) => e.t === 'user').map((e) => e.text), ['first', 'second']);
	} finally { t.done(); }
});

test('after Stop: back as a held chip, not sent by itself', async () => {
	const t = await setup();
	try {
		await t.v.live.interrupt();
		t.fake.queries[0].end();
		await settle(() => t.v.queued.length === 1);
		await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(t.v.queued.map((q) => [q.text, q.reason, q.again]), [['second', 'held', t.mid.uuid]]);
		assert.equal(t.fake.queries.length, 1, 'no new process');
		assert.deepEqual(t.store.session(t.v.id).queued.map((q) => [q.text, q.again]), [['second', t.mid.uuid]], 'saved with its uuid');
	} finally { t.done(); }
});

test('the server stops (no restart wake): a held chip that survives it', async () => {
	const t = await setup();
	try {
		await t.mgr.shutdown();
		assert.deepEqual(t.v.queued.map((q) => [q.text, q.reason]), [['second', 'held']]);
		assert.deepEqual(t.store.session(t.v.id).queued.map((q) => [q.text, q.reason, q.again]), [['second', 'held', t.mid.uuid]]);
		assert.equal(t.store.session(t.v.id).inflight, undefined);
	} finally { t.done(); }
});

test('the server stops and a restart wake will resume the chat: it goes out by itself after the boot', async () => {
	const t = await setup();
	try {
		t.mgr.wakes = new Proxy({ waiting: (id) => (id === t.v.id ? [{ when: { after_restart: true } }] : []) }, { get: (o, k) => o[k] || (() => null) }); // an after-restart wake waits for this chat
		await t.mgr.shutdown();
		assert.deepEqual(t.store.session(t.v.id).queued.map((q) => [q.text, q.reason, q.again]), [['second', 'after', t.mid.uuid]]);
		// the next server: the chat's view is built from the meta and sends it
		const fake2 = fakeQuery(), mgr2 = new ChatManager({ store: t.store, dataDir: t.dir, query: fake2.query, startup: fake2.startup });
		mgr2.pathFor = () => t.transcript; mgr2.sessions = async () => []; mgr2.sdk = async () => [];
		const v2 = await mgr2.view(t.v.id);
		await settle(() => fake2.queries[0]?.sent.length === 1);
		assert.deepEqual(texts(fake2.queries[0]), ['second']);
		assert.equal(v2.queued.length, 0);
		for (const q of fake2.queries) q.end();
	} finally { t.done(); }
});

test('the server died with it in flight (closed() never ran): a held chip at the next boot, none when the log has it', async () => {
	for (const read of [false, 'list', 'attachment']) {
		const t = await setup();
		try {
			const kept = structuredClone(t.store.session(t.v.id).inflight);
			assert.equal(kept.length, 1);
			const fake2 = fakeQuery(), mgr2 = new ChatManager({ store: t.store, dataDir: t.dir, query: fake2.query, startup: fake2.startup });
			mgr2.pathFor = () => t.transcript; mgr2.sessions = async () => []; mgr2.sdk = async () => (read === 'list' ? [{ type: 'user', uuid: t.mid.uuid, message: { role: 'user', content: 'second' } }] : []);
			if (read === 'attachment') writeFileSync(t.transcript, JSON.stringify({ type: 'attachment', uuid: 'x', attachment: { type: 'queued_command', source_uuid: t.mid.uuid } }) + '\n');
			const v2 = await mgr2.view(t.v.id);
			await new Promise((r) => setTimeout(r, 50));
			assert.deepEqual(v2.queued.map((q) => [q.text, q.reason, q.again]), read ? [] : [['second', 'held', t.mid.uuid]], `read: ${read}`);
			assert.equal(t.store.session(t.v.id).inflight, undefined);
			assert.equal(fake2.queries.length, 0, 'nothing sent by itself');
		} finally { t.done(); }
	}
});

test('a chat on a paired machine: back as a chip even when its process just ended (its transcript copy may be behind)', async () => {
	const t = await setup();
	try {
		t.v.machine = 'pc1'; // isRemote: a machine name other than local
		t.fake.queries[0].end();
		await settle(() => t.v.queued.length === 1);
		assert.deepEqual(t.v.queued.map((q) => q.reason), ['held']);
	} finally { t.done(); }
});
