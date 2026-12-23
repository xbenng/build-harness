// A paired machine's copies on this server stay bounded (issue #47): opened transcripts' copies under MACHINE_CACHE_MB, least recently
// opened first out; the list's copies of transcript ends go once a chat is no longer listed; the list size is a setting.
// node --test test/machine-cache-trim.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { TranscriptCache, RemoteMachine } from '../lib/remote-machine.mjs';
import { machineListMax, machineCacheBytes } from '../lib/config.mjs';

const ID = (n) => `3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e${String(n).padStart(2, '0')}`;

test('settings: list size and cache size, with sane floors', () => {
	assert.equal(machineListMax({}), 1000); assert.equal(machineListMax({ MACHINE_LIST_MAX: '5' }), 50); assert.equal(machineListMax({ MACHINE_LIST_MAX: '4000' }), 4000);
	assert.equal(machineCacheBytes({}), 512 << 20); assert.equal(machineCacheBytes({ MACHINE_CACHE_MB: '1' }), 16 << 20);
});

test('the transcript cache drops the least recently opened copies past its size, never one being fetched or kept', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mtrim-'));
	try {
		const c = new TranscriptCache(async () => null, root, { maxBytes: 2500 });
		const dir = path.join(root, 'projects', '-w'); await fsp.mkdir(dir, { recursive: true });
		for (let i = 1; i <= 5; i++) { const f = path.join(dir, `${ID(i)}.jsonl`); await fsp.writeFile(f, 'x'.repeat(1000)); const t = new Date(Date.now() - (10 - i) * 60_000); await fsp.utimes(f, t, t); }
		await fsp.mkdir(path.join(dir, ID(2)), { recursive: true }); // a subagents folder goes with its transcript
		c.pulls.set(ID(1), Promise.resolve()); // being fetched right now
		const gone = await c.trim(ID(3));
		assert.deepEqual(gone, [ID(2), ID(4), ID(5)], 'oldest first, skipping the one being fetched (1) and the kept one (3), until it fits');
		const left = (await fsp.readdir(dir)).sort();
		assert.deepEqual(left, [`${ID(1)}.jsonl`, `${ID(3)}.jsonl`]);
	} finally { await fsp.rm(root, { recursive: true, force: true }); }
});

test('the list’s copies of transcript ends go when a chat is no longer listed', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mprune-'));
	try {
		const dir = path.join(root, 'projects', '-w'); await fsp.mkdir(dir, { recursive: true });
		const keep = path.join(dir, `${ID(1)}.jsonl`), old = path.join(dir, `${ID(2)}.jsonl`);
		await fsp.writeFile(keep, 'a'); await fsp.writeFile(old, 'b');
		const me = { listRoot: root };
		await RemoteMachine.prototype.pruneEnds.call(me, [{ file: keep }]);
		assert.deepEqual(await fsp.readdir(dir), [`${ID(1)}.jsonl`]);
		await fsp.writeFile(old, 'b'); await RemoteMachine.prototype.pruneEnds.call(me, [{ file: keep }]);
		assert.ok(await fsp.stat(old), 'at most every 10 minutes');
	} finally { await fsp.rm(root, { recursive: true, force: true }); }
});

test('the default cap leaves room for search copies in the same folder (MACHINE_CACHE_MB + MACHINE_SEARCH_MB)', async () => {
	const { machineCacheBytes, machineSearchBytes } = await import('../lib/config.mjs');
	const c = new TranscriptCache(async () => null, '/nonexistent');
	assert.equal(c.maxBytes, machineCacheBytes() + machineSearchBytes());
	assert.ok(c.maxBytes >= machineSearchBytes(), 'never below what search keeps');
});
