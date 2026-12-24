// lib/nested-projects.mjs: the Move sheet's nested suggestions (one level inside each workspace project, parts of a project left out).
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NestedProjects, nestedName } from '../lib/nested-projects.mjs';

test('nestedName leaves out the parts of a project, hidden and underscore folders, Xcode bundles', () => {
	for (const n of ['project7', 'notify', 'voice-svc', 'BuildVoice']) assert.equal(nestedName(n), true, n);
	for (const n of ['src', 'node_modules', 'Tests', 'docs', '.git', '_old', 'BuildVoice.xcodeproj', 'Sources']) assert.equal(nestedName(n), false, n);
});

test('list() is empty until a pass, then lists parent/child folders sorted, never deeper, only from the given tops, not inside pages', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nested-'));
	try {
		for (const d of ['a/one', 'a/src', 'a/one/deeper', 'b/two', 'b/.hidden', 'c/three', 'pages/some-page']) await fs.mkdir(path.join(root, d), { recursive: true });
		await fs.writeFile(path.join(root, 'a', 'file.txt'), 'x');
		const n = new NestedProjects({ root, tops: () => ['b', 'a', 'missing', 'pages'], ttl: 60_000 });
		assert.deepEqual(n.list(), []); // the first call starts the pass and answers from the (empty) cache
		await n.flight;
		assert.deepEqual(n.list().map((x) => x.name), ['a/one', 'b/two']);
		assert.equal(n.list()[0].path, path.join(root, 'a', 'one'));
		assert.equal(n.list()[0].parent, 'a');
		const again = n.refresh(); assert.equal(n.refresh(), again, 'a pass in flight is not started twice'); await again;
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('no pass while the top-level list is empty (slow boot) or while an earlier readdir is still stuck', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nested-'));
	try {
		await fs.mkdir(path.join(root, 'a', 'one'), { recursive: true });
		let tops = [];
		const n = new NestedProjects({ root, tops: () => tops, ttl: 60_000 });
		await n.refresh(); assert.equal(n.at, 0, 'an empty top list leaves the pass to the next list()');
		tops = ['a']; n.list(); await n.flight; assert.deepEqual(n.list().map((x) => x.name), ['a/one']);
		n.pending.add('/stuck'); n.at = 0; await n.refresh(); assert.equal(n.flight, null, 'nothing started while a readdir is stuck'); assert.deepEqual(n.list().map((x) => x.name), ['a/one']);
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});
