// The default folder per profile for new chats (lib/default-folder.mjs; Ben, 2026-12-03): what a save stores, where a new chat goes,
// the fallback to Home when the folder is gone or the disk does not answer, and the dispatcher's use of it (lib/board.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0';
const { DefaultFolders, cleanNewFolder, projectFor, folderName } = await import('../lib/default-folder.mjs');
const { Board } = await import('../lib/board.mjs');

function dirs() {
	const d = mkdtempSync(path.join(tmpdir(), 'default-folder-'));
	const home = path.join(d, 'home'), projects = path.join(d, 'ws'), proj = path.join(projects, 'proj'), sub = path.join(proj, 'app');
	for (const x of [home, projects, proj, sub]) mkdirSync(x, { recursive: true });
	writeFileSync(path.join(projects, 'afile'), 'x');
	return { d, home, projects, proj, sub };
}

test('cleanNewFolder: empty, ~ or the home folder clear it; a name is a workspace folder; paths must be existing folders', async () => {
	const { home, projects, proj, sub } = dirs(), roots = { home, projects, scratch: null };
	assert.equal(await cleanNewFolder('', roots), '');
	assert.equal(await cleanNewFolder('  ~ ', roots), '');
	assert.equal(await cleanNewFolder(home, roots), '');
	assert.equal(await cleanNewFolder('proj', roots), proj);
	assert.equal(await cleanNewFolder('proj/app', roots), sub);
	assert.equal(await cleanNewFolder(sub + '/', roots), sub);
	await assert.rejects(cleanNewFolder('nope', roots), (e) => e.status === 400 && /no folder/.test(e.message));
	await assert.rejects(cleanNewFolder('afile', roots), (e) => e.status === 400 && /is a file/.test(e.message));
	await assert.rejects(cleanNewFolder('../x', roots), (e) => e.status === 400);
	await assert.rejects(cleanNewFolder(5, roots), (e) => e.status === 400);
});

test('resolve: Home without a setting, the folder when it exists, Home (missing) when it is gone', async () => {
	const { home, projects, proj, d } = dirs(); const P = { newFolders: {} };
	const f = new DefaultFolders({ prefs: () => P.newFolders, home, projects, accounts: () => ['personal', 'work'], ttl: 0 });
	assert.deepEqual(await f.resolve('personal'), { cwd: home, set: null, missing: false });
	await f.put(P, { newFolder: 'proj', account: 'personal' }, {});
	assert.deepEqual(P.newFolders, { personal: proj });
	assert.deepEqual(await f.resolve('personal'), { cwd: proj, set: proj, missing: false });
	assert.deepEqual(await f.resolve('work'), { cwd: home, set: null, missing: false }, 'per profile');
	assert.deepEqual(await f.status(), { personal: { path: proj, hint: proj, missing: false } });
	rmSync(proj, { recursive: true });
	assert.deepEqual(await f.resolve('personal'), { cwd: home, set: proj, missing: true, why: 'missing' });
	assert.equal(f.peek('personal'), home, 'peek follows the last check');
	assert.equal((await f.status()).personal.missing, true);
	const ev = {}; await f.put(P, { newFolder: '', account: 'personal' }, ev);
	assert.deepEqual(P.newFolders, {}); assert.deepEqual(ev.newFolders, {});
	await assert.rejects(f.put(P, { newFolder: 'proj', account: 'nobody' }, {}), (e) => e.status === 400 && /unknown account/.test(e.message));
	rmSync(d, { recursive: true });
});

test('a disk that does not answer counts as missing (Home), and the check is cached', async () => {
	let calls = 0; const never = () => { calls++; return new Promise(() => {}); };
	const f = new DefaultFolders({ prefs: () => ({ personal: '/nas/x' }), home: '/h', stat: never, wait: 20, ttl: 60_000 });
	const t = Date.now(); const r = await f.resolve('personal');
	assert.deepEqual(r, { cwd: '/h', set: '/nas/x', missing: true, why: 'slow' }); assert.ok(Date.now() - t < 1000);
	await f.resolve('personal'); assert.equal(calls, 1, 'cached for ttl');
	// two at once share one stat
	let n = 0; const g = new DefaultFolders({ prefs: () => ({ personal: '/y' }), home: '/h', stat: async () => { n++; await new Promise((res) => setTimeout(res, 10)); return { isDirectory: () => true }; } });
	const [a, b] = await Promise.all([g.resolve('personal'), g.resolve('personal')]);
	assert.equal(n, 1); assert.equal(a.cwd, '/y'); assert.equal(b.cwd, '/y');
	assert.equal(g.peek('personal'), '/y');
});

test('projectFor / folderName name the folder as a card does', () => {
	const cat = [{ name: 'Home', path: '/h' }, { name: 'proj', path: '/w/proj' }, { name: 'deep', path: '/w/proj/deep' }];
	assert.equal(projectFor('/w/proj', cat).name, 'proj');
	assert.equal(projectFor('/w/proj/deep/x', cat).name, 'deep', 'the deepest project it sits inside');
	assert.equal(projectFor('/elsewhere', cat), undefined);
	assert.equal(projectFor('/h/sub', cat), undefined, 'never Home');
	assert.equal(folderName('/h', cat, '/h'), 'Home'); assert.equal(folderName('/w/proj', cat, '/h'), 'proj'); assert.equal(folderName('/w/proj/app', cat, '/h'), 'app');
});

test('the dispatcher starts a no-project thought in the profile\'s default folder; Home when it is gone', async () => {
	const { d, home, projects, proj, sub } = dirs(); const P = { newFolders: {} };
	const defaults = new DefaultFolders({ prefs: () => P.newFolders, home, projects, accounts: () => ['personal', 'work'], ttl: 0 });
	const created = [], sent = [];
	const chat = { views: new Map(), working: () => 0, usage: async () => null, list: async () => [],
		store: { session: () => ({ origin: 'build' }), upsertSession: () => {} }, view: async () => null,
		message: async (v, m) => { sent.push({ id: v.id, ...m }); },
		create: async ({ cwd, account }) => { const v = { id: `0000000${created.length}-0000-4000-8000-000000000000`, cwd, account, queued: [], status: () => ({ title: 'new' }) }; created.push(v); return v; } };
	const b = new Board({ chat, dataDir: d, defaults, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }] });
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: null, projectName: 'Home', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
	const go = async (text) => { const c = await b.add({ text }); await new Promise((r) => setTimeout(r, 30)); return b.card(c.id); };
	let k = await go('no default yet');
	assert.equal(created.at(-1).cwd, home); assert.equal(k.proposal.projectName, 'Home'); assert.match(k.proposal.where, /^New chat in Home · personal/);
	await defaults.put(P, { newFolder: 'proj/app', account: 'personal' }, {});
	await defaults.resolve('personal'); // warm the check the card text reads
	k = await go('with a default');
	assert.equal(created.at(-1).cwd, sub, 'the default folder'); assert.equal(k.proposal.projectName, 'app'); assert.match(k.proposal.where, /^New chat in app · personal/);
	rmSync(sub, { recursive: true });
	k = await go('default is gone');
	assert.equal(created.at(-1).cwd, home, 'gone: Home'); assert.equal(k.proposal.projectName, 'Home');
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'work', project: null, projectName: 'Home', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
	mkdirSync(sub); k = await go('other profile');
	assert.equal(created.at(-1).cwd, home, 'work has no default'); assert.equal(created.at(-1).account, 'work');
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
	k = await go('names a project');
	assert.equal(created.at(-1).cwd, proj, 'a named project wins over the default');
	// a default that was never checked and is gone: the card says Home from the start, not the stale folder (review finding)
	const gone = path.join(d, 'gone'); P.newFolders = { personal: gone }; defaults.seen.clear();
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: null, projectName: 'Home', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
	b.full = () => true; // hold it in the Inbox so the card text before dispatch can be read
	const c = await b.add({ text: 'unchecked default' }); for (let i = 0; i < 200 && !b.card(c.id)?.proposal; i++) await new Promise((r) => setTimeout(r, 10)); // until triage has answered: 30 ms was not always enough on a busy runner
	assert.equal(b.card(c.id).proposal.projectName, 'Home'); assert.match(b.card(c.id).proposal.where, /^New chat in Home · personal/);
	rmSync(d, { recursive: true });
});
