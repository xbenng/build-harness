// The activity view asks git (and whether a file is still there) only about this computer's files (issue #45): a chat on a paired
// machine touched files on THAT computer, so an unrelated folder at the same path here must not lend it git marks, and a path
// that does not exist here is not "removed". node --test test/viz-machine-git.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { vizSnapshot } from '../lib/viz.mjs';

const line = (o) => JSON.stringify(o) + '\n';
const transcript = (id, cwd, files) => [
	line({ type: 'user', uuid: 'u1', sessionId: id, cwd, timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content: 'go' } }),
	...files.map((f, i) => line({ type: 'assistant', uuid: `a${i}`, sessionId: id, cwd, timestamp: new Date(Date.now() - 30_000 + i).toISOString(), message: { role: 'assistant', model: 'x', content: [{ type: 'tool_use', id: `toolu_${i}`, name: 'Edit', input: { file_path: f, old_string: 'a', new_string: 'b' } }] } }))
].join('');

test('a machine chat’s files get no git marks from this computer, and are not taken for removed', async () => {
	const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'viz-git-')));
	const repo = path.join(dir, 'repo'), file = path.join(repo, 'a.txt'), gone = path.join(repo, 'sub', 'only-there.txt');
	await fsp.mkdir(repo); execFileSync('git', ['init', '-q', repo]); await fsp.writeFile(file, 'new\n');
	const L = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222';
	await fsp.writeFile(path.join(dir, `${L}.jsonl`), transcript(L, repo, [file]));
	await fsp.writeFile(path.join(dir, `${M}.jsonl`), transcript(M, repo, [file, gone]));
	const rows = [{ id: L, cwd: repo, account: 'personal', last: Date.now() }, { id: M, cwd: repo, account: 'personal', last: Date.now(), machine: 'lab-pc-1a2b3c' }];
	const chat = { views: new Map(), list: async () => rows, pathFor: (id) => path.join(dir, `${id}.jsonl`) };
	try {
		await vizSnapshot(chat); await new Promise((r) => setTimeout(r, 800)); // git runs in the background; the next snapshot uses it
		const snap = await vizSnapshot(chat);
		const of = (id) => snap.agents.find((a) => a.id === id);
		assert.equal(of(L).touches.find((t) => t.path === file)?.git, '?', 'this computer’s chat: the untracked file is marked');
		assert.equal(of(M).machine, 'lab-pc-1a2b3c');
		assert.equal(of(M).touches.find((t) => t.path === file)?.git, undefined, 'the machine chat’s file at the same path: no mark from here');
		assert.ok(of(M).touches.some((t) => t.path === gone && !t.was), 'a path that is not on this computer stays as it is');
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});
