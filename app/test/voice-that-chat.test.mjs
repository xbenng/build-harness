// The 2026-12-08 incident (Concierge chat c1060f35): Ben said "Let's switch to that chat." and "Okay, let's switch to that chat." right after
// build's status update about a chat the Concierge had handed work to; the words reached the Concierge, which answered "I can't switch your
// screen from here". Now: the phrasing is a command, "that chat" resolves from the hand-off (its tool result) or the status update (it
// quotes the chat's title), even when the chat is below the newest 60; unresolved, the words go to Claude (never "could not find"); show_chat
// is always loaded for every chat and the Concierge's prompt says it can move the screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Voice } from '../lib/voice.mjs';
import { CONCIERGE_NOTE } from '../lib/concierge.mjs';

const CON = 'c1060f35-2a01-463c-8a2c-c878464e7fc7', LOCK = '2bb85ec8-15dd-49f5-b651-82558286d745';
function setup(events, { deep = false } = {}) {
	const filler = Array.from({ length: deep ? 70 : 3 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, title: `Other chat ${i}` }));
	const rows = [{ id: CON, title: 'Concierge', pinned: true }, ...filler, { id: LOCK, title: 'Northwind System A vs B comparison brief', project: 'acme-workspace' }];
	const sent = [];
	const chat = { list: async () => rows, view: async () => null, message: async (v, x) => { sent.push(x.text); return {}; }, pingFeed() {} };
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: path.join(mkdtempSync(path.join(tmpdir(), 'vthat-')), 'voice.json'), account: 'personal', projects: () => [] });
	const calls = []; voice.interpret = async (u, rs) => { calls.push(rs.map((r) => r.id)); return { cmd: null }; }; voice.nluLog = () => {};
	const v = { id: CON, speakers: new Set(), saidLog: [], events, live: null };
	return { voice, v, sent, calls };
}
const handOff = [
	{ t: 'user', text: 'Give me a brief on what the difference is between Northwind System A and System B.' },
	{ t: 'assistant', blocks: [{ type: 'tool_use', name: 'mcp__buildctl__dispatch', input: { text: 'Give me a brief on ...' } }] },
	{ t: 'tool_result', text: `{"chat":"${LOCK}","title":"Northwind System A vs B comparison brief","started":true}` },
	{ t: 'assistant', blocks: [{ type: 'text', text: 'I sent that to the same Northwind chat.' }] }
];
const status = { t: 'user', text: '[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Northwind System A vs B comparison brief" (acme-workspace): done. Its final answer: ...' };
const reply = { t: 'assistant', blocks: [{ type: 'text', text: 'The September SOW makes System A the base and System B Option 1.' }] };

for (const said of ["Let's switch to that chat.", "Okay, let's switch to that chat.", 'Can we switch to that chat?', 'Show me that chat.', 'Pull up the new chat.', 'Take me to that chat.']) {
	test(`"${said}" after a status update opens the chat the Concierge handed work to`, async () => {
		const t = setup([...handOff, status, reply]);
		const r = await t.voice.hear(t.v, said, { audio: true, src: 'spoken' });
		assert.equal(r.command, 'open'); assert.equal(r.id, LOCK); assert.deepEqual(t.sent, []);
	});
}

test('the status update alone (title quoted, no id anywhere) is enough', async () => {
	const t = setup([{ t: 'user', text: 'hi' }, status, reply]);
	const r = await t.voice.hear(t.v, "Okay, let's switch to that chat.", { audio: true, src: 'spoken' });
	assert.equal(r.id, LOCK);
});

test('a linked chat below the newest 60 is still offered to the model', async () => {
	const t = setup([{ t: 'user', text: 'hi' }, status, reply], { deep: true });
	await t.voice.hear(t.v, 'take me over to the northwind one', { audio: true, src: 'spoken' }).catch(() => {});
	assert.ok(t.calls.length && t.calls[0].includes(LOCK), 'the Northwind chat is in the list the model sees');
});

test('nothing to point at: the words go to Claude, never "could not find"', async () => {
	const t = setup([{ t: 'user', text: 'hi' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Hello.' }] }]);
	const r = await t.voice.hear(t.v, "Let's switch to that chat.", { audio: true, src: 'spoken' });
	assert.equal(r.command, undefined); assert.deepEqual(t.sent, ["Let's switch to that chat."]);
});

test('not commands: "let\'s switch to postgres", "let\'s archive this", "show me that one" go to Claude', async () => {
	for (const said of ["Let's switch to postgres.", "Let's archive this.", "Let's go back.", 'Show me that one.', "Let's read that again."]) {
		const t = setup([...handOff, status, reply]);
		const r = await t.voice.hear(t.v, said, { audio: true, src: 'spoken' });
		assert.equal(r.command, undefined, said); assert.deepEqual(t.sent, [said]);
	}
});

test('a chat listing two turns back is not "that chat"; a quote inside a final answer is not the reported chat; a mid-turn update counts', async () => {
	const listing = { t: 'tool_result', text: JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }))) };
	let t = setup([{ t: 'user', text: 'list my chats' }, { t: 'assistant', blocks: [{ type: 'tool_use', name: 'list_chats', input: {} }] }, listing, { t: 'user', text: 'weather?' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Sunny.' }] }]);
	let r = await t.voice.hear(t.v, 'switch to that chat', { audio: true, src: 'spoken' });
	assert.equal(r.command, undefined, 'nothing pointed at: words for Claude');
	const many = Array.from({ length: 6 }, (_, i) => `[c${i}](#/s/00000000-0000-4000-8000-${String(i).padStart(12, '0')})`).join(' ');
	t = setup([{ t: 'user', text: 'what chats' }, { t: 'assistant', blocks: [{ type: 'text', text: many }] }, { t: 'user', text: 'weather?' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Sunny.' }] }]);
	r = await t.voice.hear(t.v, 'switch to that chat', { audio: true, src: 'spoken' }); assert.equal(r.command, undefined, 'an older reply listing many chats is not a pointer');
	t = setup([{ t: 'user', text: 'hi' }, { t: 'user', text: '[Status update from build, not from Ben.]\n- "Northwind System A vs B comparison brief" (acme-workspace): done. Its answer:\n    - "Other chat 1" renamed.' }, reply]);
	r = await t.voice.hear(t.v, 'switch to that chat', { audio: true, src: 'spoken' }); assert.equal(r.id, LOCK);
	t = setup([{ t: 'user', text: 'hi' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Working on it.' }] }, { ...status, midTurn: true }, reply]);
	r = await t.voice.hear(t.v, "Let's switch to that chat.", { audio: true, src: 'spoken' }); assert.equal(r.id, LOCK);
});

test('show_chat is always loaded (never behind tool search) and the Concierge is told it can move the screen', () => {
	const mcp = readFileSync(path.join(import.meta.dirname, '../tools/build-mcp.mjs'), 'utf8');
	assert.match(mcp, /name: 'show_chat', alwaysLoad: true/); assert.match(mcp, /'anthropic\/alwaysLoad': true/);
	assert.match(CONCIERGE_NOTE, /show_chat/); assert.match(CONCIERGE_NOTE, /never say you can't/);
});
