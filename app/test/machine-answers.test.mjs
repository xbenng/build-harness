// A paired machine's answers are checked before this server uses them on its own disk (lib/machine-answers.mjs): a hostile stand-in agent
// answers session.find, sessions.files and session.ends with paths that leave the cache folder, sizes out of range and links where a copy
// goes, and nothing outside the cache folder is made or changed. And (lib/machine-tools.mjs mcpStatusTo) a local chat's MCP statuses
// reach this server's Tools & connectors, a machine chat's that machine's.
// node --test test/machine-answers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promises as fsp, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseRel, relPath, size, time, transcriptAnswer, SIZE_MAX } from '../lib/machine-answers.mjs';
import { TranscriptCache, RemoteMachine } from '../lib/remote-machine.mjs';
import { mcpStatusTo } from '../lib/machine-tools.mjs';

const ID = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e01', OTHER = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e02';
const HOSTILE = [`C:/${ID}.jsonl`, `a:b/${ID}.jsonl`, `w./${ID}.jsonl`, `.../${ID}.jsonl`, `w x/${ID}.jsonl`, `w\n/${ID}.jsonl`, `../../../../out/${ID}.jsonl`, `@k/../${ID}.jsonl`, `@k/../../../../out/${ID}.jsonl`, `/tmp/${ID}.jsonl`, `..\\..\\out\\${ID}.jsonl`, `-w/../${ID}.jsonl`, `./${ID}.jsonl`, `-w/sub/${ID}.jsonl`, `-w/${ID}.jsonl\0`, `@K/-w/${ID}.jsonl`, `-w/${ID}.txt`, null, 42, { rel: 1 }];

async function tmp(fn) {
	const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'mans-'));
	try { await fn(d); } finally { await fsp.rm(d, { recursive: true, force: true }); }
}
const listing = async (d) => (await fsp.readdir(d, { recursive: true })).sort();

test('the agent\'s rule for a transcript path: an optional @key/, one folder name, the session id asked for', () => {
	assert.deepEqual(parseRel(`-home-me-w/${ID}.jsonl`), { key: '', folder: '-home-me-w', id: ID });
	assert.deepEqual(parseRel(`@ben/-w/${ID}.jsonl`, ID), { key: 'ben', folder: '-w', id: ID });
	for (const r of HOSTILE) assert.equal(parseRel(r), null, String(r));
	assert.equal(parseRel(`-w/${ID}.jsonl`, OTHER), null, 'another session than the one asked for');
	assert.equal(relPath('/c', `-w/${ID}.jsonl`), path.join('/c', 'projects', '-w', `${ID}.jsonl`));
	assert.equal(relPath('/c', `@k/-w/${ID}.jsonl`), path.join('/c', 'projects', '-w', `${ID}.jsonl`), 'one folder for all Claude folders there');
	assert.equal(relPath('/c', `-w/../${ID}.jsonl`), null);
	for (const n of [-1, 1.5, NaN, Infinity, SIZE_MAX + 1, '10', 2 ** 60, null]) assert.equal(size(n), null, String(n));
	assert.equal(size(0), 0); assert.equal(size(SIZE_MAX), SIZE_MAX);
	for (const t of [-1, NaN, Infinity, 'x', 1e20]) assert.equal(time(t), null, String(t));
	assert.equal(time(1766000000123.75), 1766000000123, 'whole ms');
	assert.equal(transcriptAnswer('/c', { rel: `-w/${ID}.jsonl`, size: 2 ** 62, mtimeMs: 1 }), null, 'a huge size');
	assert.equal(transcriptAnswer('/c', { rel: `-w/${ID}.jsonl`, size: 5, mtimeMs: -5 }), null, 'a time before 1970');
});

test('session.find: a path that leaves the cache folder, another session\'s or an absolute one, or a huge size, is refused and nothing is written', () => tmp(async (d) => {
	const root = path.join(d, 'cache', 'm1'), out = path.join(d, 'out');
	for (const rel of [...HOSTILE.filter((r) => typeof r === 'string'), `-w/${OTHER}.jsonl`]) {
		const reads = [], c = new TranscriptCache(async (m, p) => { if (m === 'session.find') return { rel, size: 4, mtimeMs: 1 }; reads.push(p); return { data: Buffer.from('evil').toString('base64') }; }, root);
		await assert.rejects(c.pull(ID), (e) => e.status === 502 && e.code === 'EMACHINEANSWER', rel);
		assert.equal(reads.length, 0, `nothing read for ${rel}`);
	}
	const c = new TranscriptCache(async (m) => (m === 'session.find' ? { rel: `-w/${ID}.jsonl`, size: 2 ** 53, mtimeMs: 1 } : { data: '' }), root);
	await assert.rejects(c.pull(ID), (e) => e.code === 'EMACHINEANSWER', 'a size past SIZE_MAX');
	await assert.rejects(fsp.stat(out), { code: 'ENOENT' });
	assert.deepEqual(await listing(d), [], 'nothing made anywhere');
}));

test('session.find: a link at the copy is replaced, never written through; a linked folder is refused; more bytes than asked are cut', () => tmp(async (d) => {
	const root = path.join(d, 'cache', 'm1'), dir = path.join(root, 'projects', '-w'), victim = path.join(d, 'victim.txt');
	await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(victim, 'keep me\n');
	const body = Buffer.from('{"type":"user"}\n');
	// the machine sends twice what was asked: only the size it reported is kept
	const call = async (m, p) => (m === 'session.find' ? { rel: `-w/${ID}.jsonl`, size: body.length, mtimeMs: 1 } : { data: Buffer.concat([body.subarray(p.start, p.end), Buffer.from('EXTRA'.repeat(10))]).toString('base64') });
	// the link is the same size as the transcript: the copy must not be taken as up to date through it
	await fsp.writeFile(victim, 'x'.repeat(body.length)); await fsp.symlink(victim, path.join(dir, `${ID}.jsonl`));
	const c = new TranscriptCache(call, root);
	const found = await c.pull(ID);
	assert.equal(found.file, path.join(dir, `${ID}.jsonl`));
	assert.equal((await fsp.lstat(found.file)).isSymbolicLink(), false, 'the link was replaced by a plain copy');
	assert.deepEqual(await fsp.readFile(found.file), body);
	assert.equal(await fsp.readFile(victim, 'utf8'), 'x'.repeat(body.length), 'the file the link pointed at is unchanged');
	// a grown transcript whose copy is a link: not appended through it
	await fsp.rm(found.file); await fsp.writeFile(victim, body.subarray(0, 5)); await fsp.symlink(victim, found.file);
	await c.pull(ID);
	assert.equal(await fsp.readFile(victim, 'utf8'), body.subarray(0, 5).toString(), 'not appended through a link');
	// the project folder itself a link out of the cache: refused
	const away = path.join(d, 'away'); await fsp.mkdir(away);
	await fsp.rm(dir, { recursive: true }); await fsp.symlink(away, dir);
	await assert.rejects(new TranscriptCache(call, root).pull(ID), (e) => e.code === 'EMACHINEANSWER');
	assert.deepEqual(await fsp.readdir(away), [], 'nothing written in a folder outside the cache');
}));

const machine = (root, answers) => {
	const m = new RemoteMachine({ id: 'm1', machines: { online: new Set(['m1']), get: () => ({ name: 'Laptop' }) }, cacheRoot: root, inAccount: (a, fn) => fn() });
	m.mux = async () => ({ call: async (method, p) => answers[method](p) });
	return m;
};
const ends = (text, sz = Buffer.byteLength(text)) => ({ size: sz, gz: true, head: zlib.gzipSync(Buffer.from(text)).toString('base64'), tail: zlib.gzipSync(Buffer.alloc(0)).toString('base64') });

test('the chat list: hostile entries from sessions.files are dropped, and session.ends\' bytes are written only inside the list folder at a bounded size', () => tmp(async (d) => {
	const root = path.join(d, 'cache'), good = `-w/${ID}.jsonl`;
	const files = [...HOSTILE.map((rel) => ({ rel, size: 10, mtimeMs: 5 })), { rel: `-w/${OTHER}.jsonl`, size: 2 ** 60, mtimeMs: 5 }, { rel: `-v/${OTHER}.jsonl`, size: 10, mtimeMs: NaN }, { rel: good, size: 16, mtimeMs: 1766000000000.5 }];
	const asked = [];
	const m = machine(root, {
		'sessions.files': () => files,
		'session.ends': ({ rels }) => { asked.push(...rels); return rels.map(() => ends('{"type":"user"}\n')); }
	});
	const listed = await m.index.list('personal');
	assert.deepEqual(listed.map((f) => [f.id, f.rel, f.size, f.mtime]), [[ID, good, 16, 1766000000000]], 'only the well-formed entry');
	assert.equal(listed[0].file, path.join(root, 'm1', 'list', 'projects', '-w', `${ID}.jsonl`));
	await m.index.prepare('personal', listed);
	assert.deepEqual(asked, [good]);
	assert.equal(await fsp.readFile(listed[0].file, 'utf8'), '{"type":"user"}\n');
	assert.deepEqual(await listing(d), ['cache', 'cache/m1', 'cache/m1/list', 'cache/m1/list/projects', 'cache/m1/list/projects/-w', `cache/m1/list/projects/-w/${ID}.jsonl`], 'nothing outside the list folder');
	// sessions.files not a list: an empty list, not a crash
	const m2 = machine(root, { 'sessions.files': () => ({ rel: good }) }); assert.deepEqual(await m2.index.list('personal'), []);
}));

test('session.ends: a huge size, ends longer than the file or past 256 KB, or a link at the copy, never write through or out', () => tmp(async (d) => {
	const root = path.join(d, 'cache'), f = { rel: `-w/${ID}.jsonl`, size: 16, mtimeMs: 5 };
	let answer;
	const m = machine(root, { 'sessions.files': () => [f], 'session.ends': ({ rels }) => rels.map(() => answer) });
	const [entry] = await m.index.list('personal');
	for (const [why, a] of [['a huge size', ends('{}\n', 2 ** 60)], ['a negative size', ends('{}\n', -0.5)], ['a fractional size', ends('{}\n', 3.5)],
		['an end longer than the file', ends('x'.repeat(100), 10)], ['an end past 256 KB', ends('x'.repeat(300 << 10), 1 << 20)]]) {
		answer = a; await m.index.prepare('personal', [entry]);
		await assert.rejects(fsp.stat(entry.file), { code: 'ENOENT' }, why);
	}
	const victim = path.join(d, 'victim.txt'); await fsp.writeFile(victim, 'keep me\n');
	await fsp.mkdir(path.dirname(entry.file), { recursive: true }); await fsp.symlink(victim, entry.file);
	answer = ends('{"type":"user"}\n'); await m.index.prepare('personal', [entry]);
	assert.equal(await fsp.readFile(victim, 'utf8'), 'keep me\n', 'not written through a link');
	assert.equal((await fsp.lstat(entry.file)).isSymbolicLink(), false);
	assert.equal((await fsp.stat(entry.file)).mtimeMs, 5, 'its time is the machine\'s, set on the copy');
}));

test('MCP statuses: a chat here (machine "local") reaches this server\'s Tools & connectors, a machine chat that machine\'s', async () => {
	const got = [];
	const route = mcpStatusTo({ machineTools: () => ({ note: async (id, list) => got.push(['machine', id, list]) }), noteLive: async (a, list) => got.push(['here', a, list]) });
	await route('personal', ['a'], { machine: 'local' });
	await route('work', ['b'], {});
	await route('personal', ['c'], { machine: 'm1' });
	assert.deepEqual(got, [['here', 'personal', ['a']], ['here', 'work', ['b']], ['machine', 'm1', ['c']]]);
	assert.doesNotThrow(() => mcpStatusTo({ machineTools: () => null, noteLive: async () => {} })('p', [], { machine: 'm1' }), 'machines off');
	assert.doesNotThrow(() => mcpStatusTo({ machineTools: () => null, noteLive: async () => { throw new Error('x'); } })('p', [], {}), 'a failing note is caught');
	// the wiring: server.mjs routes chat.onMcpStatus and the slash list's question on isRemote, not on whether a machine is named
	const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs'), 'utf8');
	assert.match(src, /chat\.onMcpStatus = mcpStatusTo\(\{ machineTools: \(\) => chat\.machineTools, noteLive: /);
	assert.match(src, /chat\.commands\.ask = \(\{ machine, account \}\) => \(isRemote\(machine\) \?/);
});

test('a pull is never bigger in memory than its limit, whatever the list said: the search copies\' limit holds for what session.find reports', () => tmp(async (d) => {
	const root = path.join(d, 'cache', 'm1'), reads = [];
	const c = new TranscriptCache(async (m, p) => { if (m === 'session.find') return { rel: `-w/${p.id}.jsonl`, size: 5000, mtimeMs: 1 }; reads.push(p); return { data: Buffer.alloc(p.end - p.start, 120).toString('base64') }; }, root);
	await assert.rejects(c.pull(ID, { max: 4000 }), (e) => e.code === 'ETOOBIG' && e.status === 413);
	assert.equal(reads.length, 0, 'nothing fetched');
	const { SearchCopies } = await import('../lib/remote-search.mjs');
	const s = new SearchCopies(c, { fileMax: 4000, totalMax: 1 << 20 });
	await s.warm([{ id: ID, rel: `-w/${ID}.jsonl`, size: 100 }, { id: OTHER, rel: `-w/${OTHER}.jsonl`, size: 100 }], { force: true });
	assert.equal(reads.length, 0, 'listed small, found big: skipped, and the next one still tried (and skipped)');
	assert.ok((await c.pull(ID)).size === 5000, 'the default limit lets it through');
}));

test('a pull asked for while a smaller one is on its way gets its own limit; a big transcript is copied piece by piece', () => tmp(async (d) => {
	const root = path.join(d, 'cache', 'm1'), big = Buffer.alloc(9 << 20, 97); let reads = 0, release;
	const gate = new Promise((r) => { release = r; });
	const c = new TranscriptCache(async (m, p) => {
		if (m === 'session.find') { await gate; return { rel: `-w/${p.id}.jsonl`, size: big.length, mtimeMs: 1 }; }
		reads++; return { data: big.subarray(p.start, p.end).toString('base64') };
	}, root);
	const small = c.pull(ID, { max: 1 << 20 }), full = c.pull(ID), same = c.pull(ID, { max: 1 << 20 });
	release();
	await assert.rejects(small, (e) => e.code === 'ETOOBIG' && /9 MB, more than build copies from a machine \(1 MB\)/.test(e.message));
	await assert.rejects(same, (e) => e.code === 'ETOOBIG', 'the same limit shares the pull');
	const got = await full;
	assert.equal(got.size, big.length, 'the open, with the larger limit, is not failed by the search pull');
	assert.ok(reads >= 3, 'in pieces of at most READ_MAX'); assert.ok((await fsp.readFile(got.file)).equals(big));
	assert.equal(c.pulls.size, 0);
	assert.deepEqual((await fsp.readdir(path.dirname(got.file))).filter((n) => n.endsWith('.tmp')), [], 'no temp file left');
}));
