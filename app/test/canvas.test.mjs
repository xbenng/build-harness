// node --test test/canvas.test.mjs — the Markdown canvas's write rules and save (lib/canvas.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Canvas, notWritable, hashOf, textProblem, CANVAS_MAX } from '../lib/canvas.mjs';
import { merge3 } from '../public/js/merge3.js';
import { marked } from 'marked';
import { roots } from '../lib/files.mjs';

test('which real paths the page may write', () => {
	const home = '/home/user', projects = '/srv/projects', rules = { home, roots: roots({ home, projects, tmp: '/tmp' }) };
	const ok = (p) => notWritable(p, { projects, rules });
	assert.equal(ok('/srv/projects/plans/notes.md'), null);
	assert.equal(ok('/srv/projects/a/b/c/README.markdown'), null);
	assert.equal(ok('/srv/projects/x/NOTES.MD'), null);
	assert.match(ok('/home/user/notes.md'), /workspace/); // home is readable, not writable
	assert.match(ok('/tmp/x.md'), /workspace/);
	assert.match(ok('/srv/projectsfoo/a.md'), /workspace/);
	assert.match(ok('/srv/projects'), /workspace/);
	assert.match(ok('/srv/projects/a/script.js'), /Markdown/);
	assert.match(ok('/srv/projects/a/notes.txt'), /Markdown/);
	assert.match(ok('/srv/projects/repo/.git/description.md'), /\.git/);
	assert.match(ok('/srv/projects/app/node_modules/x/README.md'), /node_modules/);
	assert.match(ok('/srv/projects/p/secrets.md'), /hidden/);
	assert.match(ok('/srv/projects/p/.env/x.md'), /hidden/);
	assert.match(ok('relative/x.md'), /absolute/);
	assert.match(notWritable('/srv/projects/a.md', { projects: '', rules }), /workspace/);
});

async function setup() {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'canvas-test-'));
	const ws = path.join(T, 'ws'), data = path.join(T, 'data');
	await fs.mkdir(path.join(ws, 'p'), { recursive: true }); await fs.mkdir(data);
	const real = await fs.realpath(ws);
	let clock = 1_000_000;
	const cv = new Canvas({ projects: real, rules: { home: '/nonexistent-home', roots: [real] }, dataDir: data, now: () => clock, keep: 3, every: 60_000 });
	return { T, ws: real, data, cv, tick: (ms) => { clock += ms; } };
}
const backups = async (data) => { const d = path.join(data, 'canvas', 'backups'); const [h] = await fs.readdir(d).catch(() => []); return h ? (await fs.readdir(path.join(d, h))).filter((f) => f.endsWith('.md')).sort() : []; };

test('save: compare-and-swap on the hash, mode kept, backup coalesced and pruned', async () => {
	const { T, ws, data, cv, tick } = await setup();
	try {
		const f = path.join(ws, 'p', 'notes.md');
		await fs.writeFile(f, '# One\n\ntext\n'); await fs.chmod(f, 0o640);
		const m = cv.meta(f, '# One\n\ntext\n'); assert.equal(m.writable, true); assert.equal(m.hash, hashOf('# One\n\ntext\n'));
		let r = await cv.save({ path: f, text: '# One\n\nmore\n', base: m.hash });
		assert.equal(r.ok, true); assert.equal(r.hash, hashOf('# One\n\nmore\n'));
		assert.equal(await fs.readFile(f, 'utf8'), '# One\n\nmore\n');
		assert.equal((await fs.stat(f)).mode & 0o777, 0o640);
		assert.equal((await backups(data)).length, 1, 'the first save backs up the old text');
		// a second save within the coalescing window: no new backup
		r = await cv.save({ path: f, text: 'x\n', base: r.hash }); assert.equal(r.ok, true);
		assert.equal((await backups(data)).length, 1);
		// a stale base: refused, the file untouched, the disk text answered
		await fs.writeFile(f, 'claude wrote this\n');
		r = await cv.save({ path: f, text: 'ben\n', base: hashOf('x\n') });
		assert.equal(r.conflict, true); assert.equal(r.text, 'claude wrote this\n'); assert.equal(r.hash, hashOf('claude wrote this\n'));
		assert.equal(await fs.readFile(f, 'utf8'), 'claude wrote this\n');
		// the same text: nothing written
		r = await cv.save({ path: f, text: 'claude wrote this\n', base: r.hash }); assert.equal(r.same, true);
		// later saves back up again, and only the newest `keep` are kept; forced backups (before an outside change) always write
		for (let i = 0; i < 4; i++) { tick(61_000); const cur = await fs.readFile(f, 'utf8'); r = await cv.save({ path: f, text: `v${i}\n`, base: hashOf(cur) }); assert.equal(r.ok, true); }
		assert.equal((await backups(data)).length, 3);
		for (let i = 0; i < 5; i++) { tick(1000); await cv.backupText({ path: f, text: `before claude ${i}\n` }); } // a burst of outside changes
		const b = await backups(data);
		assert.equal(b.filter((n) => /before-change/.test(n)).length, 3); assert.equal(b.filter((n) => /before-ben/.test(n)).length, 3, "outside-change backups never push Ben's out");
		// no temp file left beside the file
		assert.deepEqual((await fs.readdir(path.join(ws, 'p'))).filter((n) => n.includes('.tmp')), []);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('save: refuses what it may not write', async () => {
	const { T, ws, cv } = await setup();
	try {
		const out = path.join(T, 'outside.md'); await fs.writeFile(out, 'x');
		const link = path.join(ws, 'p', 'link.md'); await fs.symlink(out, link);
		await assert.rejects(cv.save({ path: link, text: 'y', base: hashOf('x') }), (e) => e.status === 403); // a symlink out of the workspace
		assert.equal(await fs.readFile(out, 'utf8'), 'x');
		await assert.rejects(cv.save({ path: path.join(ws, 'p', 'missing.md'), text: 'y', base: '' }), (e) => e.status === 404); // never creates
		const js = path.join(ws, 'p', 'a.js'); await fs.writeFile(js, 'x');
		await assert.rejects(cv.save({ path: js, text: 'y', base: hashOf('x') }), (e) => e.status === 403);
		const big = path.join(ws, 'p', 'big.md'); await fs.writeFile(big, 'x');
		await assert.rejects(cv.save({ path: big, text: 'a'.repeat(CANVAS_MAX + 1), base: hashOf('x') }), (e) => e.status === 413);
		await assert.rejects(cv.save({ path: 'p/big.md', text: 'y', base: '' }), (e) => e.status === 400);
		await assert.rejects(cv.save({ path: big, base: hashOf('x') }), (e) => e.status === 400);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('saves of one file run in order', async () => {
	const { T, ws, cv } = await setup();
	try {
		const f = path.join(ws, 'p', 'n.md'); await fs.writeFile(f, 'a\n');
		const [r1, r2] = await Promise.all([cv.save({ path: f, text: 'b\n', base: hashOf('a\n') }), cv.save({ path: f, text: 'c\n', base: hashOf('b\n') })]);
		assert.equal(r1.ok, true); assert.equal(r2.ok, true);
		assert.equal(await fs.readFile(f, 'utf8'), 'c\n');
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('text the page can write back unchanged', async () => {
	assert.equal(textProblem(Buffer.from('a\nb\n')), null);
	assert.equal(textProblem(Buffer.from('a\r\nb\r\n')), null); // all \r\n: the page keeps them
	assert.equal(textProblem(Buffer.from('﻿# BOM\n')), null);
	assert.match(textProblem(Buffer.from([0x68, 0xe9, 0x0a])), /UTF-8/); // Latin-1
	assert.match(textProblem(Buffer.from('a\r\nb\n')), /mixed/);
	const { T, ws, cv } = await setup();
	try {
		const f = path.join(ws, 'p', 'latin.md'); await fs.writeFile(f, Buffer.from([0x68, 0xe9, 0x0a]));
		assert.equal(cv.meta(f, 'h�\n', Buffer.from([0x68, 0xe9, 0x0a])).writable, false);
		await assert.rejects(cv.save({ path: f, text: 'x\n', base: hashOf('h�\n') }), (e) => e.status === 415);
		assert.deepEqual(await fs.readFile(f), Buffer.from([0x68, 0xe9, 0x0a]));
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('three-way merge by blocks (canvas live merge)', () => {
	const B = (t) => marked.lexer(t).reduce((o, x) => { if (x.type === 'space' && o.length) o[o.length - 1] += x.raw; else o.push(x.raw); return o; }, []);
	const m = (a, b, c) => merge3(B(a), B(b), B(c));
	const base = '# T\n\none\n\ntwo\n\nthree\n\nfour\n';
	// Ben changed "one", Claude changed "four": both land, nothing doubled
	let r = m(base, base.replace('one', 'ONE (Ben)'), base.replace('four', 'FOUR (Claude)'));
	assert.equal(r.text, '# T\n\nONE (Ben)\n\ntwo\n\nthree\n\nFOUR (Claude)\n'); assert.equal(r.conflict, false);
	// only Claude changed: his text exactly; only Ben: his
	assert.equal(m(base, base, base.replace('two', '2')).text, base.replace('two', '2'));
	assert.equal(m(base, base.replace('two', '2'), base).text, base.replace('two', '2'));
	// both changed the same block: both kept, Ben's first
	r = m(base, base.replace('three', 'three (Ben)'), base.replace('three', 'three (Claude)'));
	assert.equal(r.conflict, true); assert.match(r.text, /three \(Ben\)\n\nthree \(Claude\)\n/);
	// Claude inserted a block, Ben edited elsewhere; tight neighbours keep their single newline
	const t2 = '# Head\ntext under it\n\n- a\n- b\n';
	r = m(t2, t2.replace('text under it', 'text (Ben)'), t2 + '\nadded by Claude\n');
	assert.equal(r.text, '# Head\ntext (Ben)\n\n- a\n- b\n\nadded by Claude\n');
	// a block at the end of a file without a final newline gets one when something follows it
	r = m('a\n\nb', 'a\n\nb', 'a\n\nb\n\nc'); assert.equal(r.text, 'a\n\nb\n\nc');
	r = m('a\n\nb', 'a\n\nb (Ben)', 'a2\n\nb'); assert.equal(r.text, 'a2\n\nb (Ben)');
	// second review: neighbours edited on each side and a block inserted: nothing doubled
	r = m('a\n\nb\n\nc\n', 'a2\n\nb\n\nc\n', 'a\n\nb2\n\nb3\n\nc\n'); assert.equal(r.text, 'a2\n\nb2\n\nb3\n\nc\n'); assert.equal(r.conflict, false);
	// both append at the end: both kept, apart (not glued into one paragraph)
	r = m('a\n', 'a\n\nb\n', 'a\n\nc\n'); assert.equal(r.text, 'a\n\nb\n\nc\n'); assert.equal(r.conflict, true);
	// Ben deletes a block Claude edited: kept, flagged; Claude deletes one Ben edited: kept
	r = m(base, base.replace('two\n\n', ''), base.replace('two', 'two (Claude)')); assert.match(r.text, /two \(Claude\)/); assert.equal(r.conflict, true);
	r = m(base, base.replace('two', 'two (Ben)'), base.replace('two\n\n', '')); assert.match(r.text, /two \(Ben\)/);
	// a long file, edits far apart and an insert: no duplicate, no growth beyond the edits
	const big = Array.from({ length: 2000 }, (_, i) => `p${i}\n\n`).join('');
	const mine = big.replace('p500\n', 'p500 Ben\n'), theirs = big.replace('p1500\n\n', 'p1500 Claude\n\nnew block\n\n');
	r = m(big, mine, theirs); assert.equal(r.conflict, false);
	assert.equal(r.text, big.replace('p500\n', 'p500 Ben\n').replace('p1500\n\n', 'p1500 Claude\n\nnew block\n\n'));
	// third review: one side drops the tail, the other appends: still apart
	assert.equal(merge3(['a\n\n', 'b\n'], ['a\n'], ['a\n\n', 'b\n\n', 'c\n']).text, 'a\n\nc\n');
	// an insert right before a block the other side edited: both land, no conflict, no stale copy
	r = merge3(['a\n\n', 'b\n'], ['a\n\n', 'X\n\n', 'b\n'], ['a\n\n', 'b2\n']); assert.equal(r.text, 'a\n\nX\n\nb2\n'); assert.equal(r.conflict, false);
	r = merge3(['a\n\n', 'b\n'], ['a\n\n', 'b2\n'], ['a\n\n', 'X\n\n', 'b\n']); assert.equal(r.text, 'a\n\nX\n\nb2\n'); assert.equal(r.conflict, false);
	// two inserts at the same spot still collide (both kept)
	r = merge3(['a\n\n', 'b\n'], ['a\n\n', 'X\n\n', 'b\n'], ['a\n\n', 'Y\n\n', 'b\n']); assert.equal(r.conflict, true); assert.equal(r.text, 'a\n\nX\n\nY\n\nb\n');
	// too big to compare: null (the page keeps Ben's text and backs up the other)
	const huge = Array.from({ length: 5000 }, (_, i) => `h${i}\n\n`).join('');
	assert.equal(merge3(B(huge), B('x\n\n' + huge.replace('h2500', 'H')), B(huge.replace('h2499', 'HH') + 'y\n')), null);
});
