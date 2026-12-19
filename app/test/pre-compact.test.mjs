// node --test test/pre-compact.test.mjs — a chat's history from before its compactions (lib/pre-compact.mjs): the SDK returns only the
// chain since the last compact_boundary; earlierMessages reads the rest back from the transcript, across every boundary, with Claude
// Code's preserved segments shown once (after their summary) and lines split on "\n" only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { earlierMessages } from '../lib/pre-compact.mjs';

const S = 'sess-1';
let t = Date.parse('2026-12-18T10:00:00Z');
const at = () => new Date((t += 1000)).toISOString();
const user = (uuid, parentUuid, text, more = {}) => ({ type: 'user', uuid, parentUuid, sessionId: S, timestamp: at(), isSidechain: false, message: { role: 'user', content: text }, ...more });
const asst = (uuid, parentUuid, text, more = {}) => ({ type: 'assistant', uuid, parentUuid, sessionId: S, timestamp: at(), isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...more });
const sys = (uuid, parentUuid, subtype, more = {}) => ({ type: 'system', subtype, uuid, parentUuid, sessionId: S, timestamp: at(), ...more });
const boundary = (uuid, lp, seg) => sys(uuid, null, 'compact_boundary', { logicalParentUuid: lp, compactMetadata: { trigger: 'auto', preTokens: 1, ...(seg ? { preservedSegment: seg } : {}) } });
const summary = (uuid, parent) => user(uuid, parent, 'This session is being continued from a previous conversation that ran out of context.', { isCompactSummary: true });

async function write(lines) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'precompact-'));
	const file = path.join(dir, `${S}.jsonl`);
	await fs.writeFile(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
	return file;
}
const texts = (msgs) => msgs.map((m) => (m.isCompactSummary ? 'SUMMARY' : typeof m.message.content === 'string' ? m.message.content : m.message.content[0].text));

test('every segment before the last compaction comes back, oldest first, each with its summary', async () => {
	const file = await write([
		user('u1', null, 'first question'), asst('a1', 'u1', 'first answer'),
		{ type: 'last-prompt', sessionId: S }, // bookkeeping lines without a uuid are skipped
		user('side', 'a1', 'a subagent', { isSidechain: true }),
		boundary('b1', 'a1'), summary('s1', 'b1'),
		sys('x1', 's1', 'informational'), // a system line in the chain: walked through, not shown
		user('u2', 'x1', 'second question'), asst('a2', 'u2', 'second answer'),
		boundary('b2', 'a2'), summary('s2', 'b2'),
		user('u3', 's2', 'third question'), asst('a3', 'u3', 'third answer')
	]);
	// what the SDK returns starts at the newest summary
	const got = await earlierMessages(file, 's2');
	assert.deepEqual(texts(got), ['first question', 'first answer', 'SUMMARY', 'second question', 'second answer']);
	assert.deepEqual(Object.keys(got[0]).sort(), ['message', 'parent_agent_id', 'parent_tool_use_id', 'session_id', 'timestamp', 'type', 'uuid'], 'the SessionMessage shape');
	assert.equal(got[0].session_id, S); assert.equal(got[2].isCompactSummary, true);
	// a chain that starts at no compaction has nothing before it
	assert.deepEqual(await earlierMessages(file, 'u1'), []);
	// the limit keeps the newest
	assert.deepEqual(texts(await earlierMessages(file, 's2', { max: 2 })), ['second question', 'second answer']);
	// no file, no start, a missing file: nothing
	assert.deepEqual(await earlierMessages(null, 's2'), []); assert.deepEqual(await earlierMessages(file, null), []);
	assert.deepEqual(await earlierMessages(file + '.gone', 's2'), []);
});

test('a preserved segment shows once, after its summary, as the live chain has it', async () => {
	// compaction 1 keeps a1..a1b verbatim: on disk they stay in the old chain; the next message hangs off the tail (a1b)
	const file = await write([
		user('u0', null, 'opening'), asst('a0', 'u0', 'opening answer'),
		user('u1', 'a0', 'kept question'), asst('a1', 'u1', 'kept answer'),
		boundary('b1', 'a1', { headUuid: 'u1', anchorUuid: 's1', tailUuid: 'a1' }), summary('s1', 'b1'),
		user('u2', 'a1', 'after the first compaction'), asst('a2', 'u2', 'reply'),
		// compaction 2 keeps u2..a2: the SDK returns them after its summary, so they are not repeated here
		boundary('b2', 'a2', { headUuid: 'u2', anchorUuid: 's2', tailUuid: 'a2' }), summary('s2', 'b2'),
		user('u3', 'a2', 'now')
	]);
	assert.deepEqual(texts(await earlierMessages(file, 's2')), ['opening', 'opening answer', 'SUMMARY', 'kept question', 'kept answer']);
});

test('a line holding U+2028 is one line (readline would split it)', async () => {
	const odd = 'a\u2028b\u2029c';
	const file = await write([user('u1', null, 'q'), asst('a1', 'u1', odd), boundary('b1', 'a1'), summary('s1', 'b1')]);
	assert.deepEqual(texts(await earlierMessages(file, 's1')), ['q', odd]);
});

test('a broken line or a loop in the links does not hang or throw', async () => {
	const file = await write([user('u1', 'a1', 'q'), '{not json', asst('a1', 'u1', 'loops back'), boundary('b1', 'a1'), summary('s1', 'b1')]);
	const got = await earlierMessages(file, 's1');
	assert.deepEqual(texts(got), ['q', 'loops back']);
});
