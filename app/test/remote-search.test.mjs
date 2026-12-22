// Searching a paired machine's chats (issue #31, lib/remote-search.mjs): build keeps full copies of the machine's transcripts in its
// cache, in the background and within a size limit, and word and meaning search read them (chat.searchRows gives search the copy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SearchCopies } from '../lib/remote-search.mjs';
import { machineSearchBytes as totalMax } from '../lib/config.mjs';
import { ChatManager } from '../lib/chat.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rsearch-'));
// a TranscriptCache stand-in: pull(id) writes the machine's transcript of that size into the cache folder
function fakeCache(root, machine, { fail = () => false } = {}) {
	const pulled = [];
	return { root, pulled, local: (rel) => path.join(root, 'projects', ...rel.split('/')),
		async pull(id) { if (fail(id)) throw new Error('machine away'); pulled.push(id); const f = machine.find((x) => x.id === id); const p = path.join(root, 'projects', ...f.rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'.repeat(f.size)); return { file: p }; } };
}
const files = (...sizes) => sizes.map((size, i) => ({ id: `s${i}`, rel: `-home-me-p${i % 2}/s${i}.jsonl`, size }));

test('copies the listed transcripts newest first, leaves out one too big, stops at the total, finds them by id', async () => {
	const root = tmp(), listed = files(10, 500, 20, 30, 40), cache = fakeCache(root, listed);
	const c = new SearchCopies(cache, { fileMax: 100, totalMax: 70 });
	await c.warm(listed);
	assert.deepEqual(cache.pulled, ['s0', 's2', 's3']); // s1 is over fileMax; s4 would pass the total
	assert.equal(await c.file('s2'), cache.local(listed[2].rel)); assert.equal(await c.file('s1'), null); assert.equal(await c.file('s4'), null);
	fs.rmSync(root, { recursive: true, force: true });
});

test('only what changed is fetched again, at most once a minute, one pass at a time', async () => {
	let t = 0; const root = tmp(), listed = files(10, 20), cache = fakeCache(root, listed);
	const c = new SearchCopies(cache, { now: () => t });
	const a = c.warm(listed), b = c.warm(listed); assert.equal(a, b); await a;
	assert.deepEqual(cache.pulled, ['s0', 's1']);
	t += 1000; await c.warm(listed); assert.equal(cache.pulled.length, 2, 'too soon: nothing asked');
	t += 61_000; listed[1].size = 25; await c.warm(listed);
	assert.deepEqual(cache.pulled, ['s0', 's1', 's1'], 'only the grown one');
	fs.rmSync(root, { recursive: true, force: true });
});

test('the machine going away stops the pass; the copies made stay, and a new instance (a restart, offline) still finds them', async () => {
	const root = tmp(), listed = files(10, 20, 30), cache = fakeCache(root, listed, { fail: (id) => id === 's1' });
	await new SearchCopies(cache).warm(listed);
	assert.deepEqual(cache.pulled, ['s0']);
	const again = new SearchCopies({ root, local: cache.local, pull: async () => { throw new Error('offline'); } });
	assert.ok(await again.file('s0')); assert.equal(await again.file('s2'), null);
	fs.rmSync(root, { recursive: true, force: true });
});

test('search rows: a machine chat gets its copy here, a local one its own file, a machine chat with no copy none', async () => {
	const copy = { 'r-1': '/cache/m1/projects/p/r-1.jsonl' };
	const self = { searchCache: null, pathFor: (id) => (id === 'l-1' ? '/home/me/.claude/projects/p/l-1.jsonl' : null),
		list: async () => [{ id: 'l-1' }, { id: 'r-1', machine: 'm1' }, { id: 'r-2', machine: 'm1' }, { id: 'r-3', machine: 'gone' }],
		paired: { get: (id) => (id === 'm1' ? { searchFile: (sid) => copy[sid] || null } : null) } };
	const rows = await ChatManager.prototype.searchRows.call(self, false);
	assert.deepEqual(rows.map((r) => r.file), ['/home/me/.claude/projects/p/l-1.jsonl', copy['r-1'], null, null]);
});

test('MACHINE_SEARCH_MB: 1 GB by default, a number of MB when set, 0 turns the copies off', async () => {
	assert.equal(totalMax({}), 1024 << 20); assert.equal(totalMax({ MACHINE_SEARCH_MB: '' }), 1024 << 20); assert.equal(totalMax({ MACHINE_SEARCH_MB: 'lots' }), 1024 << 20);
	assert.equal(totalMax({ MACHINE_SEARCH_MB: "2048" }), 2048 * 2 ** 20); assert.equal(totalMax({ MACHINE_SEARCH_MB: '0' }), 0);
	const root = tmp(), listed = files(10), cache = fakeCache(root, listed);
	await new SearchCopies(cache, { totalMax: 0 }).warm(listed); assert.deepEqual(cache.pulled, []);
	fs.rmSync(root, { recursive: true, force: true });
});
