// lib/plugins.mjs (claude plugin ... for a profile or a machine), agent/tools.mjs and lib/machine-tools.mjs (a paired machine's servers,
// plugins and connectors), with a stand-in for claude and for the channel. No real ~/.claude is read or written.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Plugins, profilePlugins, resultOf } from '../lib/plugins.mjs';
import { MachineTools, slim } from '../lib/machine-tools.mjs';
import { machineTools, asksFirst } from '../../agent/tools.mjs';

const SHA = 'a'.repeat(64), ok = (o) => ({ code: 0, stdout: `${JSON.stringify({ outcome: 'ok', message: 'Done', ...o })}\n`, stderr: '' });
const LIST = { installed: [{ id: 'mine@mk', scope: 'user' }, { id: 'docs@synced', scope: 'synced', enabled: true, version: 'unknown' }],
	available: [['git-helper', 'commits', 5], ['review', 'reads a diff', 1], ['pr-review', 'reviews', 900]].map(([name, description, installCount]) => ({ pluginId: `${name}@mk`, name, description, marketplaceName: 'mk', installCount })) };
function fake(answer) {
	const calls = [], ran = [];
	const run = async (args) => { calls.push(args.join(' ')); if (args.includes('--available')) return { code: 0, stdout: JSON.stringify(LIST) }; if (args[1] === 'list') return { code: 0, stdout: JSON.stringify(LIST.installed) };
		if (args[2] === 'list') return { code: 0, stdout: JSON.stringify([{ name: 'mk', source: 'git', url: 'https://user:pw@git.example.com/x' }]) }; return answer?.(args) || ok({}); };
	return { calls, ran, p: new Plugins({ target: (key) => ({ name: key, run }), onChange: (n) => ran.push(n) }) };
}

test('the search finds by name first, marks what is installed and never shows a marketplace\'s password', async () => {
	const { p, calls } = fake();
	assert.deepEqual((await p.search('a', 'review')).plugins.map((x) => x.name), ['review', 'pr-review']);
	const all = await p.search('a');
	assert.deepEqual(all.plugins.map((x) => [x.name, x.installed]), [['pr-review', false], ['git-helper', false], ['review', false], ['mine', true]], 'an installed one Claude Code no longer offers is still listed');
	assert.deepEqual(all.markets, [{ name: 'mk', from: 'https://git.example.com/x' }]);
	assert.equal(calls.length, 2, 'the catalog is read once');
	assert.deepEqual(await p.synced('a'), [{ id: 'docs@synced', on: true, version: null }]);
});

test('install runs Claude Code\'s own command; one that wants to run something is shown first and approved by its hash', async () => {
	const { p, calls, ran } = fake((a) => (a.includes('hook@mk') && !a.includes('--accept-command') ? { code: 1, stdout: `Fetching\n${JSON.stringify({ outcome: 'failed', shownCommand: { sha256: SHA, command: 'make install' } })}` } : null));
	assert.equal((await p.act('a', { action: 'install', id: 'review@mk' })).ok, true); assert.equal(calls[0], 'plugin install review@mk -s user --json'); assert.deepEqual(ran, ['a']);
	assert.deepEqual(await p.act('a', { action: 'install', id: 'hook@mk' }), { confirm: { sha256: SHA, command: 'make install' } }); assert.deepEqual(ran, ['a'], 'nothing changed yet');
	assert.equal((await p.act('a', { action: 'install', id: 'hook@mk', accept: SHA })).ok, true); assert.equal(calls.at(-1), `plugin install hook@mk -s user --json --accept-command ${SHA}`);
});

test('nothing that is not a plugin, a marketplace or a source reaches the command line, and a failure says why', async () => {
	const { p, calls } = fake(() => ({ code: 1, stdout: '{"outcome":"failed","message":"Plugin \\"x\\" not found"}' }));
	for (const b of [{ action: 'install', id: '--config=x@mk' }, { action: 'install', id: 'x' }, { action: 'market-add', source: '--sparse' }, { action: 'market-add', source: '/etc' }, { action: 'market-add', source: 'file:///etc' }, { action: 'market-remove', name: '-y' }, { action: 'constructor' }, { action: 'install', id: 'x@mk', accept: 'yes' }]) await assert.rejects(p.act('a', b), { status: 400 });
	assert.deepEqual(calls, []);
	await assert.rejects(p.act('a', { action: 'uninstall', id: 'x@mk' }), /Plugin "x" not found/);
	for (const source of ['owner/repo', 'https://git.example.com/a/b.git', 'git@git.example.com:a/b.git']) await assert.rejects(p.act('a', { action: 'market-add', source }), { status: 409 });
	assert.equal(resultOf('text\n[1]\nnull'), null);
});

test('a profile this instance may not write to is never installed into', async () => {
	const target = profilePlugins({ tools: { writable: () => { throw Object.assign(new Error('not here'), { status: 409 }); }, acct: () => {} }, run: () => assert.fail('ran'), env: () => ({}) });
	await assert.rejects(new Plugins({ target }).act('a', { action: 'install', id: 'x@mk' }), /not here/);
});

// a machine whose agent is agent/tools.mjs over a temp Claude folder; the channel turns every answer into JSON, as the real one does
async function machine() {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mtools-')), cfg = path.join(root, 'claude'); await fsp.mkdir(cfg);
	await fsp.writeFile(path.join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { files: { command: 'files', env: { KEY: 'S3CRET' } } } }));
	const api = machineTools(root, { CLAUDE_CONFIG_DIR: cfg }), sent = [];
	const m = { id: 'lab-pc', label: 'Lab PC', online: true, old: false, call: async (method, params) => { sent.push([method, JSON.stringify(params)]); if (method === 'info') return { home: root }; if (m.old) throw Object.assign(new Error(`no method ${method}`), { code: 'ENOMETHOD' }); return JSON.parse(JSON.stringify(await api[method.slice(6)](params))); } };
	const seen = [], mt = new MachineTools({ remotes: () => new Map([[m.id, m]]), ids: () => [m.id], onChange: (n) => seen.push(n), probe: async (_m, cwd) => ({ servers: [{ name: 'files', status: 'connected', tools: [{ name: 'read' }] }], plugins: [], pluginErrors: 0, cwd, usage: null }) });
	mt.plugins.synced = async () => [{ id: 'docs@synced', on: true, version: null }];
	return { root, cfg, m, mt, sent, seen, done: () => fsp.rm(root, { recursive: true, force: true }) };
}

test('a machine\'s page: its own servers and synced plugins, a check, a switch in its own settings, no secret', async () => {
	const w = await machine();
	try {
		const v = await w.mt.view('lab-pc');
		assert.equal(v.name, 'machine:lab-pc'); assert.equal(v.label, 'Lab PC'); assert.deepEqual(v.servers.map((s) => [s.id, s.on, s.status]), [['files', true, null]]); assert.ok(!JSON.stringify(v).includes('S3CRET'));
		const c = await w.mt.check('lab-pc');
		assert.equal(c.checkError, null); assert.equal(c.checking, false); assert.equal(c.servers[0].status, 'connected'); assert.deepEqual(c.plugins.map((p) => [p.id, p.synced, p.on]), [['docs@synced', true, true]]);
		assert.deepEqual((await w.mt.toolsOf('lab-pc', 'files')).tools.map((t) => t.n), ['read']);
		const r = await w.mt.set('lab-pc', { kind: 'server', id: 'files', enabled: false });
		assert.equal(r.account.servers[0].on, false); assert.deepEqual(JSON.parse(await fsp.readFile(path.join(w.cfg, 'settings.json'), 'utf8')).deniedMcpServers, [{ serverName: 'files' }]);
		assert.ok(w.seen.every((n) => n === 'machine:lab-pc') && w.seen.length >= 3);
	} finally { await w.done(); }
});

test('offline: what it last had, and no changes; an agent from before this says so', async () => {
	const w = await machine();
	try {
		await w.mt.view('lab-pc'); w.m.online = false;
		const v = await w.mt.view('lab-pc'); assert.equal(v.offline, true); assert.equal(v.servers.length, 1);
		await assert.rejects(w.mt.set('lab-pc', { kind: 'server', id: 'files', enabled: false }), /Lab PC is offline/); await w.mt.note('lab-pc', []);
		await assert.rejects(w.mt.plugins.act('lab-pc', { action: 'install', id: 'x@mk' }), /offline/);
		w.m.online = w.m.old = true; await assert.rejects(w.mt.view('lab-pc'), /not up to date yet/);
		await assert.rejects(w.mt.view('nope'), { status: 404 });
	} finally { await w.done(); }
});

test('what a chat reported goes to its machine without server configs', async () => {
	const w = await machine();
	try {
		await w.mt.note('lab-pc', [{ name: 'files', status: 'failed', error: 'no', config: { type: 'stdio', env: { KEY: 'S3CRET' } } }], { from: 'chat', cwd: '/x', machine: 'lab-pc' });
		assert.ok(!JSON.stringify(w.sent).includes('S3CRET')); assert.equal((await w.mt.view('lab-pc')).servers[0].status, 'failed');
		assert.deepEqual(slim(null), []);
	} finally { await w.done(); }
});

test('on a Mac, folders macOS would ask about are left alone, also behind a link', async () => {
	const home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'mhome-'))), o = { platform: 'darwin', home };
	try {
		await fsp.mkdir(path.join(home, 'Documents', 'app'), { recursive: true }); await fsp.mkdir(path.join(home, 'projects')); await fsp.symlink(path.join(home, 'Documents', 'app'), path.join(home, 'app'));
		for (const [p, want] of [['Documents/app', true], ['app', true], ['projects', false], ['Documents-old', false]]) assert.equal(await asksFirst(path.join(home, p), o), want, p);
		assert.equal(await asksFirst('/Volumes/nas/x', o), true); assert.equal(await asksFirst(path.join(home, 'Documents'), { platform: 'linux', home }), false);
	} finally { await fsp.rm(home, { recursive: true, force: true }); }
});
