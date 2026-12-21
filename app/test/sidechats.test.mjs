// lib/sidechats.mjs with a fake ChatManager: start forks with the side meta and sends the question; what the panel reads (info, startSeq);
// the list under a chat; open() makes it an ordinary chat. The real thing end to end: e2e-sidechat.mjs and e2e-sidechat-ui.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SideChats, SIDE_NOTE, SIDE_MAX } from '../lib/sidechats.mjs';

function fakeMgr() {
	const sessions = {}, views = new Map(), sent = [], forks = [];
	const store = { data: { sessions }, session: (id) => sessions[id], upsertSession: (id, p) => Object.assign((sessions[id] ||= {}), p) };
	const mgr = {
		store, views, sent, forks, pinged: 0, listCache: 1, listing: 1,
		pingFeed() { this.pinged++; },
		async fork(v, opts) { forks.push(opts); const id = 'side-' + forks.length; store.upsertSession(id, { origin: 'build', createdAt: Date.now(), title: opts.title, ...opts.meta }); views.set(id, { id, events: [{ t: 'user', seq: 1 }, { t: 'assistant', seq: 2 }, { t: 'user', seq: 3 }], pushStatus() {} }); return { id }; },
		async view(id) { return views.get(id) || null; },
		async message(v, item) { sent.push([v.id, item.text]); v.events.push({ t: 'user', seq: 9, text: item.text }); },
	};
	return mgr;
}

test('start: a fork with the side meta, the chat\'s live mode and the note, then the question', async () => {
	const mgr = fakeMgr(); const sides = new SideChats(mgr);
	mgr.store.upsertSession('p', { origin: 'build', mode: 'bypassPermissions', systemPrompt: 'Be terse.' });
	const r = await sides.start({ id: 'p', live: { mode: 'default' } }, { question: '  what changed?  ' });
	assert.equal(r.id, 'side-1'); assert.equal(r.sideAt, 2);
	assert.equal(mgr.forks[0].kind, 'side');
	const m = mgr.store.session('side-1');
	assert.equal(m.sideOf, 'p'); assert.equal(m.sideQ, 'what changed?'); assert.equal(m.mode, 'default');
	assert.ok(m.systemPrompt.startsWith('Be terse.') && m.systemPrompt.includes(SIDE_NOTE));
	assert.deepEqual(mgr.sent, [['side-1', 'what changed?']]);
	assert.equal(sides.startSeq(mgr.views.get('side-1')), 9);
	const info = await sides.info(mgr.views.get('side-1'));
	assert.equal(info.parentId, 'p'); assert.equal(info.state, 'asleep');
});

test('start refuses empty, too long, a side chat of a side chat, a moving chat', async () => {
	const mgr = fakeMgr(); const sides = new SideChats(mgr);
	mgr.store.upsertSession('p', { origin: 'build' }); mgr.store.upsertSession('s', { origin: 'build', sideOf: 'p' });
	await assert.rejects(sides.start({ id: 'p' }, { question: ' ' }), (e) => e.status === 400);
	await assert.rejects(sides.start({ id: 'p' }, { question: 'x'.repeat(SIDE_MAX + 1) }), (e) => e.status === 413);
	await assert.rejects(sides.start({ id: 's' }, { question: 'hi' }), (e) => e.status === 400);
	await assert.rejects(sides.start({ id: 'p', moving: true }, { question: 'hi' }), (e) => e.status === 409);
	assert.equal(mgr.forks.length, 0);
});

test('list: only this chat\'s side chats, newest activity first; info on a chat that is not one is 404', async () => {
	const mgr = fakeMgr(); const sides = new SideChats(mgr);
	mgr.store.upsertSession('a', { sideOf: 'p', sideQ: 'old', createdAt: 1, lastResultAt: 5 });
	mgr.store.upsertSession('b', { sideOf: 'p', sideQ: 'new', createdAt: 2, lastResultAt: 9, preview: '<system-reminder>x</system-reminder> the answer' });
	mgr.store.upsertSession('c', { sideOf: 'q', sideQ: 'other', createdAt: 3 });
	mgr.store.upsertSession('p', { origin: 'build' });
	const l = sides.list('p');
	assert.deepEqual(l.map((x) => x.id), ['b', 'a']);
	assert.equal(l[0].preview, 'the answer');
	await assert.rejects(sides.info({ id: 'p', events: [] }), (e) => e.status === 404);
});

test('open: a fresh chat in the same folder with the side Q&A as its first message; the side chat stays', async () => {
	const mgr = fakeMgr(); const sides = new SideChats(mgr);
	mgr.store.upsertSession('p', { origin: 'build', title: 'Main work' });
	mgr.store.upsertSession('s', { origin: 'build', sideOf: 'p', sideAt: 1, sideQ: 'q?', model: 'm1', effort: 'high', mode: 'default' });
	const created = []; mgr.create = async (o) => { created.push(o); const v = { id: 'new1', events: [] }; mgr.store.upsertSession('new1', { origin: 'build', ...o.meta }); return v; };
	const sv = { id: 's', cwd: '/w', account: 'personal', events: [{ t: 'user', seq: 1, text: 'copied' }, { t: 'user', seq: 5, text: '<system-reminder>x</system-reminder>What is X?' }, { t: 'assistant', seq: 6, blocks: [{ type: 'tool_use' }, { type: 'text', text: 'X is 1.' }] }, { t: 'assistant', seq: 7, parent: 'tu', blocks: [{ type: 'text', text: 'inner' }] }, { t: 'user', seq: 8, text: 'And Y?' }, { t: 'assistant', seq: 9, blocks: [{ type: 'text', text: 'Y is 2.' }] }, { t: 'user', seq: 10, text: 'unanswered' }] };
	const r = await sides.open(sv);
	assert.deepEqual(r, { id: 'new1' });
	assert.equal(created[0].cwd, '/w'); assert.equal(created[0].account, 'personal');
	assert.equal(created[0].machine, undefined, 'a chat here stays here');
	await sides.open({ ...sv, machine: 'lab-pc' }); assert.equal(created[1].machine, 'lab-pc', 'a side chat of a chat on a paired machine opens there (#29)');
	assert.equal(created[0].meta.model, 'm1'); assert.equal(created[0].meta.mode, 'default'); assert.equal(created[0].meta.sideFrom, 's');
	const [[to, text]] = mgr.sent;
	assert.equal(to, 'new1');
	assert.match(text, /side chat \(\/btw\) of the chat "Main work"/);
	assert.match(text, /Side question: What is X\?\nSide answer: X is 1\./); assert.match(text, /Side question: And Y\?\nSide answer: Y is 2\./);
	assert.ok(!/copied|inner|unanswered|system-reminder/.test(text));
	assert.equal(mgr.store.session('s').sideOf, 'p', 'the side chat stays a side chat');
	await assert.rejects(sides.open({ id: 'p', events: [] }), (e) => e.status === 404);
	mgr.store.upsertSession('e', { sideOf: 'p', sideAt: 0 });
	await assert.rejects(sides.open({ id: 'e', events: [{ t: 'user', seq: 1, text: 'q' }] }), (e) => e.status === 409);
});
