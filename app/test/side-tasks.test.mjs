// suggest_task / dismiss_task (lib/sidetasks.mjs): stored at once and kept over a restart, started only through the board, closed once
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { Store } from '../lib/store.mjs';
import { turnTools, TURN_TOOLS } from '../lib/turntools.mjs';
import { start, close, sideTasksOf, OPEN_MAX, PROMPT_MAX } from '../lib/sidetasks.mjs';

const CHAT = '00000000-0000-4000-8000-000000000007';
async function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'side-tasks-')), file = path.join(dir, 'meta.json');
	const boot = () => { const store = new Store(file); return new ChatManager({ store, dataDir: path.join(dir, 'data'), warmCwd: dir, query: () => { throw new Error('no claude here'); } }); };
	const mgr = boot(), v = await mgr.create({ cwd: dir }), sent = [];
	mgr.board = { submit: async (o) => { sent.push(o); return { outcome: 'started', card: 'c1', chat: CHAT }; } };
	const tools = Object.fromEntries(turnTools({ view: v, mgr }).map((t) => [t.name, t.handler]));
	const add = async (o = {}) => { const r = await tools.suggest_task({ title: 'Fix the gate', why: 'It sticks.', prompt: 'In ~/garden, oil the gate.', ...o }); return { r, id: /<sidetask>([0-9a-f]{8})</.exec(r.content[0].text)?.[1] }; };
	return { dir, boot, mgr, v, sent, tools, add, state: (id) => sideTasksOf(mgr, v.id).find((t) => t.id === id), done: () => { clearTimeout(mgr.store.timer); rmSync(dir, { recursive: true, force: true }); } };
}

test('a suggestion is stored and answered at once; nothing runs; it is there after a restart', async () => {
	const r = await rig();
	try {
		assert.ok(TURN_TOOLS.includes('mcp__build__suggest_task') && TURN_TOOLS.includes('mcp__build__dismiss_task'));
		const { r: out, id } = await r.add(); assert.ok(id); assert.match(out.content[0].text, /Carry on with your current task/); assert.equal(r.sent.length, 0);
		const [t] = r.v.status().sideTasks; assert.deepEqual([t.id, t.title, t.state], [id, 'Fix the gate', 'open']); assert.ok(!('prompt' in t), 'the status stays small');
		assert.ok(r.mgr.store.flush()); const again = r.boot(), v2 = await again.view(r.v.id);
		assert.equal(v2.status().sideTasks[0].state, 'open'); assert.equal(again.store.session(r.v.id).sideTasks[0].prompt, 'In ~/garden, oil the gate.');
	} finally { r.done(); }
});
test('Start goes through the board with the hints, once, and links the chat; a failure leaves it open with the reason', async () => {
	const r = await rig();
	try {
		const { id } = await r.add({ project: 'garden', account: 'personal' });
		const both = await Promise.allSettled([start(r.mgr, r.v, id), start(r.mgr, r.v, id)]); assert.deepEqual(both.map((x) => x.status), ['fulfilled', 'rejected'], 'a double tap');
		assert.deepEqual(r.sent, [{ text: 'Fix the gate\n\nIn ~/garden, oil the gate.', hint: 'garden', machine: undefined, account: 'personal', from: r.v.id }]);
		assert.deepEqual([r.state(id).state, r.state(id).chat], ['started', CHAT]); await assert.rejects(start(r.mgr, r.v, id), (e) => e.status === 409);
		const b = await r.add(); r.mgr.board.submit = async () => ({ outcome: 'failed', note: 'no room' });
		await assert.rejects(start(r.mgr, r.v, b.id), /no room/); assert.equal(r.state(b.id).state, 'open'); assert.match(r.state(b.id).note, /no room/);
		r.mgr.board.submit = async () => ({ outcome: 'waiting', card: 'c2', note: 'Waiting for a free chat slot.' }); r.mgr.board.data = { cards: [] };
		await start(r.mgr, r.v, b.id); assert.deepEqual([r.state(b.id).chat, r.state(b.id).note], [null, 'On the task board, waiting for a free chat slot.']);
		r.mgr.board.data.cards.push({ id: 'c2', session: CHAT }); assert.equal(r.state(b.id).chat, CHAT, 'linked once the board has started it');
	} finally { r.done(); }
});
test('Dismiss and dismiss_task close it for good', async () => {
	const r = await rig();
	try {
		const a = await r.add(), b = await r.add();
		close(r.mgr, r.v, a.id, 'dismissed'); assert.equal(r.state(a.id).state, 'dismissed');
		assert.match((await r.tools.dismiss_task({ id: b.id })).content[0].text, /Withdrew "Fix the gate"/); assert.equal(r.state(b.id).state, 'withdrawn');
		assert.equal((await r.tools.dismiss_task({ id: a.id })).isError, true); await assert.rejects(start(r.mgr, r.v, a.id), /already dismissed/); assert.equal(r.sent.length, 0);
		assert.equal((await r.tools.dismiss_task({ id: 'ffffffff' })).isError, true);
	} finally { r.done(); }
});
test('limits: every part is needed, a prompt the board would cut is refused, and so is one suggestion too many', async () => {
	const r = await rig();
	try {
		assert.equal((await r.add({ why: ' ' })).r.isError, true); assert.equal((await r.add({ prompt: 'x'.repeat(PROMPT_MAX + 1) })).r.isError, true);
		assert.match((await r.add({ machine: 'Moon' })).r.content[0].text, /unknown machine "Moon"/);
		for (let i = 0; i < OPEN_MAX; i++) assert.ok((await r.add()).id);
		assert.match((await r.add()).r.content[0].text, /waiting in this chat already/); assert.equal(r.v.status().sideTasks.length, OPEN_MAX);
	} finally { r.done(); }
});
test('the page repaints the cards on every status, by a name nothing else in the chat page shadows', () => {
	const src = readFileSync(new URL('../public/js/session.js', import.meta.url), 'utf8');
	assert.match(src, /function setStatus\(st\) \{[^}]*?S\.status = st; paintSideTasks\(st\);/); assert.equal(src.match(/\bpaintSideTasks\b/g).length, 2, 'the import and the call: not also taken from ctx (paintTasks was)');
});
