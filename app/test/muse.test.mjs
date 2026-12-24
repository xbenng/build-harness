// lib/muse.mjs: the empty Quick thought sheet's haiku and suggested chat (no model call: the ask is a stub)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Muse, brief, parseAnswer, sigOf } from '../lib/muse.mjs';

const T0 = 1_800_000_000_000, MIN = 60_000;
const row = (id, over = {}) => ({ id, title: 'Chat ' + id, project: 'build', account: 'personal', state: 'idle', last: T0 - 10 * MIN, ...over });
const KEY = 'ghp_' + 'Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0FeDcBa98';
const HAIKU = (pick = 'c1') => JSON.stringify({ haiku: ['One card waits for you', 'the others hum at their work', 'tap it, then breathe out'], pick, why: 'Its question card has waited.' });

test('brief: titles and states, newest first; archived, concierge and quiet jobs left out; a secret in a title masked', () => {
	const b = brief([row('a', { last: T0 - 5 * MIN, state: 'requires_action' }), row('b', { state: 'running', last: T0 - MIN }), row('c', { archivedRow: true }), row('d', { concierge: true }), row('e', { job: 'nightly' }), row('f', { job: 'x', unread: true, last: T0 - 3 * 86400_000 }), row('g', { title: `token ${KEY}`, unread: true })], T0);
	assert.deepEqual([...b.ids.values()], ['b', 'a', 'g', 'f']);
	assert.match(b.text, /c1: "Chat b" \(folder build; working now; last active 1 min ago\)/);
	assert.match(b.text, /c2: "Chat a" \(folder build; WAITING on \w+; last active 5 min ago\)/);
	assert.match(b.text, /finished, reply not read yet/);
	assert.match(b.text, /3 days ago/);
	assert.ok(!b.text.includes(KEY.slice(4, 14)) && b.text.includes('[redacted]'));
});

test('sigOf: the clock does not change it, a state does', () => {
	const a = [row('a'), row('b', { state: 'running' })];
	assert.equal(sigOf(a), sigOf(a.map((r) => ({ ...r, last: r.last - 7 * MIN }))));
	assert.notEqual(sigOf(a), sigOf([row('a', { state: 'requires_action' }), row('b', { state: 'running' })]));
	assert.equal(sigOf(a), sigOf([row('b', { state: 'running', last: T0 }), row('a', { last: T0 - 99 * MIN })])); // a reorder is no change
});

test('parseAnswer: three lines (an array or slashes), the pick mapped back to its id, the full stop dropped; anything else is null', () => {
	const ids = new Map([['c1', 'id-1'], ['c2', 'id-2']]);
	assert.deepEqual(parseAnswer('```json\n' + HAIKU('c2') + '\n```', ids), { haiku: ['One card waits for you', 'the others hum at their work', 'tap it, then breathe out'], pick: 'id-2', why: 'Its question card has waited' });
	assert.deepEqual(parseAnswer(JSON.stringify({ haiku: 'a / b / c', pick: 'c9', why: 'x' }), ids), { haiku: ['a', 'b', 'c'], pick: null, why: null });
	assert.equal(parseAnswer(JSON.stringify({ haiku: ['only', 'two'], pick: 'c1' }), ids), null);
	assert.equal(parseAnswer('no json here', ids), null);
});

test('Muse: one call per state, kept; a changed state asks again after the gap; a failure serves the last answer as stale', async () => {
	let now = T0, calls = 0, fail = false;
	const m = new Muse({ on: true, now: () => now, ask: async (prompt) => { calls++; if (fail) throw new Error('boom'); assert.match(prompt, /The JSON:$/); return HAIKU(); } });
	const rows = [row('a', { state: 'requires_action' })];
	const r1 = await m.get(rows, 'personal');
	assert.equal(r1.pick, 'a'); assert.equal(r1.stale, false); assert.equal(calls, 1);
	const rows2 = [row('a'), row('b', { state: 'running' })];
	now += 5_000; const r2 = await m.get(rows2, 'personal'); assert.equal(calls, 1); assert.equal(r2.stale, true); // too soon after the last call
	now += 5 * MIN; assert.equal((await m.get(rows, 'personal')).stale, false); assert.equal(calls, 1); // the first state again: kept
	now -= 5 * MIN;
	now += 30_000; fail = true; const r3 = await m.get(rows2, 'personal'); assert.equal(calls, 2); assert.equal(r3.stale, true); assert.equal(r3.pick, 'a');
	now += 30_000; await m.get(rows2, 'personal'); assert.equal(calls, 2); // a minute's rest after a failure
	now += 60_000; fail = false; const r4 = await m.get(rows2, 'personal'); assert.equal(calls, 3); assert.equal(r4.stale, false);
	assert.deepEqual(await m.get([], 'personal'), { none: true });
});

test('Muse: two sheets at once share one call; off returns off', async () => {
	let calls = 0, release;
	const m = new Muse({ on: true, now: () => T0, ask: () => { calls++; return new Promise((r) => { release = () => r(HAIKU()); }); } });
	const rows = [row('a', { state: 'requires_action' })];
	const p1 = m.get(rows, 'personal'), p2 = m.get(rows, 'personal');
	await new Promise((r) => setImmediate(r)); release();
	assert.equal((await p1).pick, 'a'); assert.equal((await p2).pick, 'a'); assert.equal(calls, 1);
	assert.deepEqual(await new Muse({ on: false }).get(rows, 'personal'), { off: true });
});

test('brief: the newest chats carry what they are doing and their last line, clipped, paths and secrets masked; older ones do not', () => {
	const rows = Array.from({ length: 10 }, (_, i) => row('r' + i, { last: T0 - (i + 1) * MIN, summary: { text: `**Badge spacing** fix ${i} in /srv/projects/x/app.css ` + 'x'.repeat(400), upTo: 'u' + i }, preview: `Done with ${KEY}` }));
	const b = brief(rows, T0), lines = b.text.split('\n');
	assert.equal(lines.filter((l) => l.startsWith('    doing: ')).length, 8);
	assert.equal(lines.filter((l) => l.startsWith('    last: ')).length, 8);
	assert.match(b.text, /c1: "Chat r0" \([^)]*\)\n    doing: Badge spacing fix 0 in … x+…\n    last: Done with \[redacted\]/);
	assert.ok(!b.text.includes('/srv/projects') && !b.text.includes(KEY.slice(4, 14)) && !b.text.includes('**'));
	assert.ok(lines.find((l) => l.startsWith('    doing: ')).length <= 4 + 'doing: '.length + 180);
	assert.ok(!/c9: [^\n]*\n    /.test(b.text)); // the 9th and 10th: title and state only
});

test('sigOf: a summary rewritten (work moved on) changes it; a new last line (a busy chat streaming) does not', () => {
	const a = [row('a', { summary: { text: 'one', upTo: 'u1' }, preview: 'p1' })];
	assert.equal(sigOf(a), sigOf([{ ...a[0], preview: 'p2' }]));
	assert.notEqual(sigOf(a), sigOf([{ ...a[0], summary: { text: 'two', upTo: 'u2' } }]));
	assert.notEqual(sigOf([row('a', { summary: { text: 'one', upTo: null } })]), sigOf([row('a', { summary: { text: 'two', upTo: null } })])); // no mark: its text counts
});

test('brief: a date is not taken for a path', () => {
	assert.match(brief([row('a', { summary: { text: 'Due 12/16/2026, see ~/x/y.md' } })], T0).text, /Due 12\/16\/2026, see …/);
});
