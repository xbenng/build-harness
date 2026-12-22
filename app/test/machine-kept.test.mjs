// What build last knew about a paired machine survives a restart while the machine is offline (issue #34, lib/machine-kept.mjs):
// its chat list rows (lib/remote-machine.mjs rows.json) and its projects (lib/machine-projects.mjs projects.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Kept } from '../lib/machine-kept.mjs';
import { RemoteMachine } from '../lib/remote-machine.mjs';
import { MachineProjects } from '../lib/machine-projects.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kept-'));

test('Kept: loads what was saved, writes only on a change, in order, through a temporary file', async () => {
	const dir = tmp(), file = path.join(dir, 'm1', 'rows.json'), k = new Kept(file);
	assert.equal(await k.load(), null, 'nothing yet');
	await k.save([{ a: 1 }]); const t1 = fs.statSync(file).mtimeMs;
	await new Promise((r) => setTimeout(r, 20)); await k.save([{ a: 1 }]);
	assert.equal(fs.statSync(file).mtimeMs, t1, 'unchanged: not written');
	k.save([{ a: 2 }]); await k.save([{ a: 3 }]);
	assert.deepEqual(await new Kept(file).load(), [{ a: 3 }], 'the last one wins');
	assert.deepEqual(fs.readdirSync(path.dirname(file)), ['rows.json'], 'no temporary file left');
	fs.writeFileSync(file, '{broken'); assert.equal(await new Kept(file).load(), null, 'a broken file is ignored');
	fs.rmSync(dir, { recursive: true, force: true });
});

test('a machine\'s chats are listed (offline) after a restart while it is offline', async () => {
	const dir = tmp(), rows = [{ sessionId: 's1', cwd: '/home/lab/p', machine: 'm1', account: 'personal', summary: 'Zebra', lastModified: 5 }];
	fs.mkdirSync(path.join(dir, 'm1'), { recursive: true }); fs.writeFileSync(path.join(dir, 'm1', 'rows.json'), JSON.stringify(rows));
	const machines = { online: new Set(), get: () => ({ name: 'Lab PC' }) };
	const m = new RemoteMachine({ id: 'm1', machines, cacheRoot: dir, inAccount: (a, fn) => fn() });
	assert.deepEqual(await m.rows('personal'), [{ ...rows[0], offline: true }]);
	const none = new RemoteMachine({ id: 'm2', machines, cacheRoot: dir, inAccount: (a, fn) => fn() });
	assert.deepEqual(await none.rows('personal'), [], 'never listed: none');
	fs.rmSync(dir, { recursive: true, force: true });
});

test('a machine\'s projects are listed (offline) after a restart, and kept again when it answers', async () => {
	const dir = tmp(); fs.mkdirSync(path.join(dir, 'm1'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'm1', 'projects.json'), JSON.stringify({ home: '/home/lab', roots: ['/home/lab/src'], dirs: [{ name: 'zebra', path: '/home/lab/src/zebra' }] }));
	let online = false; const answer = { home: '/home/lab', roots: ['/home/lab/src'], dirs: [{ name: 'okapi', path: '/home/lab/src/okapi' }] };
	const remote = { get online() { return online; }, lastRows: [], call: async (method) => (method === 'projects.list' ? answer : null) };
	const p = new MachineProjects({ dir, remotes: () => ({ get: (id) => (id === 'm1' ? remote : null) }), machines: () => ({ list: () => [{ id: 'm1', name: 'Lab PC', online }] }) });
	assert.deepEqual(p.list(), [], 'before the kept list is read');
	await p.loadKept();
	assert.deepEqual(p.list().map((r) => [r.name, r.path, r.offline]), [['Home', '/home/lab', true], ['zebra', '/home/lab/src/zebra', true]]);
	online = true; p.list(); await p.cache.get('m1').flight; await new Promise((r) => setTimeout(r, 20));
	assert.deepEqual(p.list().map((r) => r.name), ['Home', 'okapi'], 'asked at once when online, and the answer replaces it');
	const kept = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'm1', 'projects.json'), 'utf8')).dirs; } catch { return null; } };
	for (let i = 0; i < 100 && JSON.stringify(kept()) !== JSON.stringify(answer.dirs); i++) await new Promise((r) => setTimeout(r, 20)); // the save is in the background: a slow runner needs more than 20 ms
	assert.deepEqual(kept(), answer.dirs, 'and is kept');
	fs.rmSync(dir, { recursive: true, force: true });
});
