// A paired machine whose link closes or times out in the middle of a call (issue #64): a 503 that names the machine, not "Something
// broke on the server" (a route answers an error without a status as a server bug). Other errors pass through as they were.
// And what caused it: a long chat's fork sent to the machine in one frame, over the 16 MiB a frame may be; now in pieces of whole lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { RemoteMachine, TranscriptCache, PIECE } from '../lib/remote-machine.mjs';

const machine = (err) => {
	const m = new RemoteMachine({ id: 'm1', machines: { online: new Set(['m1']), get: () => ({ name: 'Work laptop' }) }, cacheRoot: os.tmpdir(), inAccount: (a, fn) => fn() });
	m.mux = async () => ({ call: async () => { throw err; } });
	return m;
};
const err = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

test('a link lost mid-call is a 503 naming the machine, with its code kept', async () => {
	for (const code of ['EMESHCLOSED', 'ETIMEDOUT']) {
		await assert.rejects(machine(err('the machine stopped answering', code)).call('session.find', {}),
			(e) => e.status === 503 && e.code === code && /^Work laptop stopped answering \(the machine stopped answering\)\. Try again once it is back\.$/.test(e.message));
	}
});

test('anything else passes through unchanged', async () => {
	const own = err('no method upload.part', 'ENOMETHOD'); await assert.rejects(machine(own).call('upload.part', {}), (e) => e === own);
	const told = err('not found', 'ETIMEDOUT', { status: 404 }); await assert.rejects(machine(told).call('x', {}), (e) => e === told, 'a status of its own is kept');
});

test('a fork bigger than a frame goes to the machine in pieces of whole lines: created, then appended; a small one in one call', async () => {
	const calls = [], cache = new TranscriptCache(async (method, p, o) => { calls.push({ method, data: Buffer.from(p.data, 'base64'), rel: p.rel, timeoutMs: o?.timeoutMs }); return {}; }, os.tmpdir());
	const line = (i) => JSON.stringify({ type: 'user', i, pad: 'x'.repeat(1000 + (i % 7) * 300) }) + '\n';
	let text = ''; for (let i = 0; text.length < 2.5 * PIECE; i++) text += line(i);
	const buf = Buffer.from(text);
	await cache.send('-home-me/fork.jsonl', buf, true);
	assert.deepEqual(calls.map((c) => c.method), ['session.create', 'session.append', 'session.append']);
	assert.ok(calls.every((c) => c.data.length <= PIECE && c.data[c.data.length - 1] === 10 && c.rel === '-home-me/fork.jsonl' && c.timeoutMs === 120_000), 'each piece whole lines, within a piece');
	assert.ok(Buffer.concat(calls.map((c) => c.data)).equals(buf), 'all of it, in order');
	calls.length = 0; await cache.send('p/a.jsonl', Buffer.from('{"a":1}\n'), true); assert.deepEqual(calls.map((c) => c.method), ['session.create']);
	calls.length = 0; await cache.send('p/a.jsonl', Buffer.alloc(0), true); assert.deepEqual(calls.map((c) => [c.method, c.data.length]), [['session.create', 0]], 'an empty new transcript is still created');
	calls.length = 0; await cache.send('p/a.jsonl', Buffer.from('{"b":2}\n'), false); assert.deepEqual(calls.map((c) => c.method), ['session.append'], 'a rename\'s new line');
});
