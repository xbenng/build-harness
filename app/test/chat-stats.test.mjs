import test from 'node:test';
import assert from 'node:assert/strict';
import { noteTurn, statsOf } from '../lib/chat-stats.mjs';

test('noteTurn counts finished turns and working time; statsOf adds the saved cost', () => {
	const meta = {}, store = { session: () => meta, upsertSession: (_id, p) => Object.assign(meta, p) };
	assert.equal(statsOf(meta), null);
	noteTurn(store, 'a', 1500); noteTurn(store, 'a', undefined);
	meta.costTotal = 1.25;
	assert.deepEqual(statsOf(meta), { turns: 2, workMs: 1500, cost: 1.25 });
});
