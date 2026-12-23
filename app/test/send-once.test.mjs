// lib/send-once.mjs (#114): a repeat of a message id is answered with the first result, never delivered again
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendOnce, SEND_ID, SEEN_MAX, SEEN_MS } from '../lib/send-once.mjs';

test('no id: every send is delivered', async () => {
	const once = sendOnce(); let n = 0;
	await once.run('a', null, () => ++n); await once.run('a', null, () => ++n);
	assert.equal(n, 2); assert.equal(once.seen.size, 0);
});

test('a repeat gets the first result, even while the first is still on its way', async () => {
	const once = sendOnce(); let n = 0, open;
	const slow = new Promise((r) => { open = r; });
	const first = once.run('a', 'abcdefgh1', async () => { n++; await slow; return { queued: false }; });
	const again = once.run('a', 'abcdefgh1', async () => { n++; return { queued: true }; });
	open();
	assert.deepEqual(await first, { queued: false });
	assert.deepEqual(await again, { queued: false, repeat: true });
	assert.equal(n, 1);
});

test('ids are per chat', async () => {
	const once = sendOnce(); let n = 0;
	await once.run('a', 'abcdefgh1', () => ({ n: ++n })); await once.run('b', 'abcdefgh1', () => ({ n: ++n }));
	assert.equal(n, 2);
});

test('a first send that failed is forgotten, so its retry goes through', async () => {
	const once = sendOnce(); let n = 0;
	await assert.rejects(once.run('a', 'abcdefgh1', () => { n++; throw new Error('no'); }), /no/);
	assert.deepEqual(await once.run('a', 'abcdefgh1', () => ({ n: ++n })), { n: 2 });
});

test('kept at most SEEN_MAX per chat, and for SEEN_MS', async (t) => {
	const once = sendOnce();
	for (let i = 0; i < SEEN_MAX + 5; i++) await once.run('a', `id-${String(i).padStart(6, '0')}`, () => ({}));
	assert.equal(once.seen.get('a').size, SEEN_MAX);
	assert.equal(once.seen.get('a').has('id-000000'), false);
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() + SEEN_MS + 61_000 });
	let n = 0; await once.run('b', 'abcdefgh1', () => ++n);
	assert.equal(once.seen.has('a'), false); // swept with the rest
	await once.run('b', 'abcdefgh1', () => ++n); assert.equal(n, 1);
});

test('id shape', () => {
	assert.ok(SEND_ID.test('0f8e3c2a9b7d4e6f8a1b2c3d4e5f6a7b'));
	for (const bad of ['short', 'x'.repeat(65), 'has space1', '../../etc1']) assert.equal(SEND_ID.test(bad), false);
});
