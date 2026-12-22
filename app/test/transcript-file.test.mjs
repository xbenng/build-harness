// Chats on paired machines read through build's copy of their transcript (issue #32, lib/transcript-file.mjs): get_chat_summary,
// /rename with no name, the automatic short title and ask_chat used to look only on build's own disk and found nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { transcriptFileOf } from '../lib/transcript-file.mjs';
import { askChat } from '../lib/askchat.mjs';
import { retitleOnce } from '../lib/shorttitle.mjs';
import { ChatManager } from '../lib/chat.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'tfile-test-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const copy = path.join(dir, 'copy.jsonl');
writeFileSync(copy, [{ type: 'user', message: { role: 'user', content: 'Plan the zebra migration' } }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'We chose route B because it is cheaper.' }] } }].map((l) => JSON.stringify(l)).join('\n') + '\n');
// a paired machine: online or not, its cache's pull() (the up-to-date copy) and the copy kept for search
const machine = ({ online = true, pulled = copy, kept = null, fails = false } = {}) => ({ online, pulls: 0, cache: { async pull() { this.owner.pulls++; if (fails) throw new Error('away'); return pulled ? { file: pulled } : null; } }, searchFile: async () => kept });
const world = (m) => { if (m?.cache) m.cache.owner = m; return { pathFor: (id) => (id === 'here' ? '/home/me/.claude/projects/p/here.jsonl' : null), machineOf: () => m }; };

test('a chat here: its own file, at once (not a promise); none: null', () => {
	assert.equal(transcriptFileOf(world(), { id: 'here', machine: 'local' }), '/home/me/.claude/projects/p/here.jsonl');
	assert.equal(transcriptFileOf(world(), { id: 'nope' }), null);
});

test('a machine chat: build\'s copy brought up to date while online; the kept copy when offline or the pull fails; else null', async () => {
	const on = machine(); assert.equal(await transcriptFileOf(world(on), { id: 'r', machine: 'm1' }), copy); assert.equal(on.pulls, 1);
	const off = machine({ online: false, kept: '/cache/r.jsonl' }); assert.equal(await transcriptFileOf(world(off), { id: 'r', machine: 'm1' }), '/cache/r.jsonl'); assert.equal(off.pulls, 0);
	assert.equal(await transcriptFileOf(world(machine({ fails: true, kept: '/cache/r.jsonl' })), { id: 'r', machine: 'm1' }), '/cache/r.jsonl');
	assert.equal(await transcriptFileOf(world(machine({ pulled: null })), { id: 'r', machine: 'm1' }), null);
	assert.equal(await transcriptFileOf(world({ online: false }), { id: 'r', machine: 'gone' }), null, 'a machine no longer paired (no cache)');
});

test('ask_chat on a machine chat answers from the copy with no tools, says so, and runs no fork', async () => {
	const m = machine(), mgr = { ...world(m), guard() {}, store: { session: () => ({ title: 'Zebra' }), upsertSession: () => { throw new Error('nothing is written'); } } };
	const asked = [];
	const r = await askChat(mgr, { id: 'r', machine: 'm1', cwd: 'C:\\Users\\lab\\proj', account: 'work' }, { question: 'Why B?', from: 'Asker' },
		{ query: () => { throw new Error('no fork for a machine chat'); }, env: {}, home: dir, ask: async (prompt, o) => { asked.push({ prompt, o }); return ' Because it is cheaper. '; } });
	assert.equal(r.answer, 'Because it is cheaper.'); assert.equal(r.via, 'transcript'); assert.equal(r.title, 'Zebra'); assert.equal(r.model, 'sonnet');
	assert.match(asked[0].prompt, /route B because it is cheaper/); assert.match(asked[0].prompt, /The question: Why B\?$/);
	assert.match(asked[0].o.system, /Asker/); assert.match(asked[0].o.system, /cannot read files/);
	const none = { ...mgr, machineOf: () => machine({ pulled: null }) };
	await assert.rejects(askChat(none, { id: 'r', machine: 'm1', cwd: '/x', account: 'work' }, { question: 'Why?' }, { ask: async () => 'x' }), (e) => e.status === 409);
});

test('get_chat_summary and /rename read a machine chat\'s copy', async () => {
	// both get past "nothing in this chat" to their next step, which reads the store: stopped there, so no model is asked
	const m = machine(), self = { ...world(m), guard() {}, store: { session: () => { throw new Error('STOP: past the transcript'); } } };
	const v = { id: 'r', machine: 'm1', cwd: '/home/lab/p', account: 'work', status: () => ({}) };
	const errs = await Promise.all([ChatManager.prototype.summarize.call({ ...self, summaries: new Map() }, v).catch((e) => e), ChatManager.prototype.autoName.call(self, v).catch((e) => e)]);
	assert.deepEqual(errs.map((e) => e.message), ['STOP: past the transcript', 'STOP: past the transcript']);
	assert.equal(m.pulls, 2);
	const empty = { ...self, machineOf: () => machine({ pulled: null }) };
	await assert.rejects(ChatManager.prototype.summarize.call(empty, v), /nothing in this chat to summarize/);
});

test('automatic naming waits for a machine chat\'s copy, then names it from that file', async () => {
	const meta = { r: { title: 'New chat' } }, named = [];
	const mgr = { store: { session: (id) => meta[id], upsertSession: (id, p) => { meta[id] = { ...meta[id], ...p }; } }, rename: async (v, t) => { meta[v.id].title = t; return true; } };
	const v = { id: 'r', machine: 'm1', cwd: '/home/lab/p', account: 'work', live: {}, status: () => ({ title: 'New chat' }) };
	const r = retitleOnce(mgr, v, { on: true, fileOf: async () => copy, name: async (file) => { named.push(file); return 'Zebra Migration'; } });
	assert.equal(typeof r?.then, 'function');
	assert.equal(await r, 'Zebra Migration'); assert.deepEqual(named, [copy]);
	assert.equal(await retitleOnce(mgr, { ...v, id: 'r2' }, { on: true, fileOf: async () => null, name: async () => 'never' }), null);
});
