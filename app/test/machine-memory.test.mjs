// The memory explorer on paired machines (issue #39): agent/memory.mjs runs lib/memory.mjs over a machine's Claude folder, and
// lib/machine-memory.mjs joins its folders to this server's list as the profile `m:<id>`, sends each call to the machine, keeps the
// machine's last list while it is offline, and keeps notes on one computer. node --test test/machine-memory.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Memory } from '../lib/memory.mjs';
import { MemoryHub, machineOf } from '../lib/machine-memory.mjs';
import { machineMemory } from '../../agent/memory.mjs';

const note = (name, type = 'project') => `---\nname: ${name}\ndescription: about ${name}\nmetadata:\n  type: ${type}\n---\n\n${name} body\n`;
async function claudeDir(root, folder, files) {
	const cfg = path.join(root, 'cfg'), mem = path.join(cfg, 'projects', folder, 'memory'); await fsp.mkdir(mem, { recursive: true });
	for (const [f, t] of Object.entries(files)) await fsp.writeFile(path.join(mem, f), t);
	return cfg;
}
const all = (l) => [...l.folders, ...l.leftovers];

test('the agent lists, reads, edits, deletes and restores its own notes; errors keep their status', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mm-agent-'));
	const cfg = await claudeDir(root, '-srv-lab-proj', { 'a.md': note('alpha'), 'MEMORY.md': '- [alpha](a.md) — about alpha\n' });
	const api = machineMemory(path.join(root, 'agent'), { CLAUDE_CONFIG_DIR: cfg });
	const l = await api.list({ places: [{ name: 'proj', path: '/srv/lab/proj' }], cwds: [] });
	const row = all(l).find((r) => r.folder === '-srv-lab-proj');
	assert.ok(row, JSON.stringify(l)); assert.equal(row.account, 'machine'); assert.equal(row.name, 'proj'); assert.equal(row.notes, 1);
	const f = await api.folder({ args: { folder: '-srv-lab-proj' } });
	assert.equal(f.notes[0].name, 'alpha'); assert.equal(f.projectKey ?? null, null, 'a machine folder has no project key');
	const n = await api.note({ args: { folder: '-srv-lab-proj', file: 'a.md' } });
	await api.save({ args: { account: 'whatever', folder: '-srv-lab-proj', file: 'a.md', mtime: n.mtime, name: 'alpha', description: 'changed', type: 'project', body: n.body + 'more\n' } });
	assert.match(await fsp.readFile(path.join(cfg, 'projects/-srv-lab-proj/memory/a.md'), 'utf8'), /description: changed[\s\S]*more/);
	const del = await api.remove({ args: { folder: '-srv-lab-proj', file: 'a.md' } });
	await assert.rejects(fsp.access(path.join(cfg, 'projects/-srv-lab-proj/memory/a.md')));
	assert.match(del.undo, /^[a-z0-9]+-[0-9a-f]{6}$/);
	await api.undo({ args: { id: del.undo } });
	await fsp.access(path.join(cfg, 'projects/-srv-lab-proj/memory/a.md'));
	await assert.rejects(api.note({ args: { folder: '-srv-lab-proj', file: 'nope.md' } }), (e) => /^HTTP4\d\d$/.test(e.code));
	await fsp.rm(root, { recursive: true, force: true });
});

test('the hub joins a machine as a profile, routes its calls, marks its Undo, and keeps notes on one computer', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mm-hub-'));
	const here = await claudeDir(path.join(root, 'here'), '-home-me-site', { 'h.md': note('here-note'), 'MEMORY.md': '- [here-note](h.md) — x\n' });
	const there = await claudeDir(path.join(root, 'there'), '-srv-lab-proj', { 'a.md': note('alpha'), 'MEMORY.md': '- [alpha](a.md) — about alpha\n' });
	const local = new Memory({ accounts: [{ name: 'personal', dir: here }], home: path.join(root, 'home'), dataDir: path.join(root, 'data'), live: true });
	const agent = machineMemory(path.join(root, 'agent2'), { CLAUDE_CONFIG_DIR: there });
	let online = true, old = false; const asked = [];
	const lab = { label: 'Lab PC', get online() { return online; }, call: async (method, params) => { asked.push([method, params]); if (old) throw Object.assign(new Error('no such method'), { code: 'ENOMETHOD' }); if (!online) throw Object.assign(new Error('offline'), { status: 503 }); return agent[method.replace('memory.', '')](params); } };
	const hub = new MemoryHub({ local, remotes: () => ({ get: (id) => (id === 'lab' ? lab : null) }), machines: () => [{ id: 'lab', name: 'Lab PC', online }],
		namesOf: () => ({ places: [{ name: 'proj', path: '/srv/lab/proj' }], cwds: ['/srv/lab/other'] }) });

	const l = await hub.list();
	assert.deepEqual(l.accounts.map((a) => a.name), ['personal', 'm:lab']);
	const ma = l.accounts.find((a) => a.machine === 'lab'); assert.equal(ma.label, 'Lab PC'); assert.equal(ma.offline, false); assert.equal(ma.writable, true);
	const row = all(l).find((r) => r.folder === '-srv-lab-proj'); assert.equal(row.account, 'm:lab'); assert.equal(row.machineName, 'Lab PC');
	assert.ok(all(l).some((r) => r.account === 'personal' && r.folder === '-home-me-site'));
	assert.deepEqual(asked[0][1].places, [{ name: 'proj', path: '/srv/lab/proj' }], 'the names this server knows go with the call');

	const f = await hub.folder('m:lab', '-srv-lab-proj'); assert.equal(f.account, 'm:lab', 'the machine’s own profile name is ours again');
	const del = await hub.remove({ account: 'm:lab', folder: '-srv-lab-proj', file: 'a.md' });
	assert.match(del.undo, /^m:lab:[a-z0-9]+-[0-9a-f]{6}$/);
	await assert.rejects(fsp.access(path.join(there, 'projects/-srv-lab-proj/memory/a.md')));
	await hub.undo({ id: del.undo }); await fsp.access(path.join(there, 'projects/-srv-lab-proj/memory/a.md'));
	await assert.rejects(hub.move({ account: 'm:lab', folder: '-srv-lab-proj', file: 'a.md', toAccount: 'personal', toFolder: '-home-me-site' }), (e) => e.status === 400);
	await assert.rejects(hub.promote({ account: 'm:lab', folder: '-srv-lab-proj', file: 'a.md' }), (e) => e.status === 400);
	await assert.rejects(hub.note('m:lab', '-srv-lab-proj', 'nope.md'), (e) => e.status >= 400 && e.status < 500, 'a machine’s 404 stays a 404');
	await assert.rejects(hub.note('m:gone', 'x', 'y.md'), (e) => e.status === 404);

	online = false; // offline: its last list, read-only
	const l2 = await hub.list(); const ma2 = l2.accounts.find((a) => a.machine === 'lab');
	assert.equal(ma2.offline, true); assert.equal(ma2.writable, false); assert.ok(all(l2).some((r) => r.account === 'm:lab'));
	online = true; old = true; // an agent from before this change
	await assert.rejects(hub.folder('m:lab', '-srv-lab-proj'), (e) => e.status === 409 && /older build agent/.test(e.message));
	assert.equal(machineOf('m:lab'), 'lab'); assert.equal(machineOf('personal'), null);
	await fsp.rm(root, { recursive: true, force: true });
});
