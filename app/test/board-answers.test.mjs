// The board's clarifying questions (now asked by the chat itself): an answer must be able to move the account, and it stops asking after MAX_ASKS rounds
// (2026-11-17: a card looped through Needs you six times, each answer naming the work account, stuck on the personal account).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');

function board(answers) {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-'));
	const sent = [];
	const chat = { list: async () => [], views: new Map(), working: () => 0, usage: async () => null, store: { session: () => null, upsertSession: () => {} },
		create: async ({ cwd, account }) => ({ id: '00000009-0000-4000-8000-000000000000', cwd, account, queued: [], status: () => ({}) }), message: async (v, m) => { sent.push(m.text); } };
	const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: dir }] });
	b.calls = []; b.sent = sent; b.chat = chat;
	b.triage = async (text, hint, asked, cands, o) => { if (o?.rules) return { kind: 'task', account: 'personal', project: null, target: 'new', brief: text, title: 't', by: 'rules', projectName: 'Home', auto: true }; b.calls.push({ text, hint, asked }); return { ...answers(b.calls.length, text, hint), target: 'new', brief: text, title: 't', by: 'model', projectName: 'x', auto: true, merge: true }; };
	return b;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

// every thought of his starts a conversation (Ben, 2026-11-17): an unclear one starts a chat that asks him first and waits (2026-11-18)
test('an unclear thought starts a chat, whose first job is to ask him the question', async () => {
	const b = board(() => ({ kind: 'unclear', account: 'personal', project: null, question: 'Which account?' }));
	const c = await b.add({ text: 'add the standing desk quote to the list' }); await settle();
	assert.equal(b.card(c.id).col, 'doing'); assert.match(b.sent[0], /question card[^:]*: Which account\? Then wait/);
});

// old cards that were already waiting in Needs you with a question still work
const oldCard = (b, text, extra = {}) => { const c = { id: 'old' + Math.random().toString(16).slice(2, 7), text, title: 't', source: 'thought', col: 'need', state: 'proposed', kind: 'unclear', account: 'personal', updated: 0, ask: { type: 'text', q: 'Which account?' }, ...extra }; b.data.cards.push(c); return c; };
test("an old Needs-you card: the dispatcher's own account guess is not pinned; his answer can change it, and it starts", async () => {
	const b = board((n, text) => ({ kind: 'task', account: /acme/.test(text) ? 'work' : 'personal', project: '/p' }));
	await b.load(); const c = oldCard(b, 'add the standing desk quote to the list');
	await b.act(c.id, 'answer', { answer: 'acme' }); await settle();
	assert.equal(b.calls[0].hint, null, 'no "he already said personal" hint');
	assert.deepEqual(b.calls[0].asked, [{ q: 'Which account?', a: 'acme' }]);
	assert.equal(b.card(c.id).account, 'work'); assert.equal(b.card(c.id).col, 'doing');
});

test('an account he picked stays pinned', async () => {
	const b = board(() => ({ kind: 'unclear', account: 'personal', project: null, question: 'q?' }));
	await b.load(); const c = oldCard(b, 'do the thing for work please', { account: 'work', acctSet: true });
	await b.act(c.id, 'answer', { answer: 'more' }); await settle();
	assert.equal(b.calls[0].hint, 'work'); assert.equal(b.card(c.id).account, 'work');
});

test('after two answers its chat is not told to ask again', async () => {
	const b = board(() => ({ kind: 'unclear', account: 'personal', project: null, question: 'Which project?' }));
	await b.load(); const c = oldCard(b, 'update the supplies list page', { asked: [{ q: 'a', a: 'acme' }] });
	await b.act(c.id, 'answer', { answer: 'acme planning' }); await settle();
	const k = b.card(c.id);
	assert.equal(k.col, 'doing'); assert.equal(k.kind, undefined); assert.doesNotMatch(b.sent[0], /question card: Which project/);
	assert.equal(b.calls[0].asked.length, 2);
});

test('a sort that throws is sorted again by the rules and still starts', async () => {
	let n = 0;
	const b = board(() => { if (++n === 1) throw new Error('boom'); return { kind: 'task', account: 'personal', project: null }; });
	const c = await b.add({ text: 'tidy the notes folder please' }); await settle();
	assert.equal(n, 1, 'the second sort used the rules'); assert.equal(b.card(c.id).col, 'doing');
});

test('a start that fails still lands in Needs you with Go ahead', async () => {
	const b = board(() => ({ kind: 'task', account: 'personal', project: null }));
	b.chat.create = async () => { throw new Error('nope'); };
	const c = await b.add({ text: 'tidy the notes folder please' }); await settle();
	assert.equal(b.card(c.id).col, 'need'); assert.match(b.card(c.id).ask.q, /could not be started/);
});
