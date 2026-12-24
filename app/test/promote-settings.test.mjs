// The memory explorer's Promote (a note into the shared notes, lib/shared-prompt.mjs addPromoted/removePromoted, Memory.promote and its
// undo) and Project settings (lib/projects-file.mjs: the projects file's one owner). All in mkdtemp folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addPromoted, removePromoted, PROMOTED_HEADING } from '../lib/shared-prompt.mjs';
import { ProjectsFile, validKey } from '../lib/projects-file.mjs';
import { Memory, encodeFolder } from '../lib/memory.mjs';

const BEGIN = '<!-- memory-dream-unify:begin. The section below is maintained nightly. -->', END = '<!-- memory-dream-unify:end -->';

test('addPromoted: under a "From memory" heading in Ben\'s part, never inside the nightly section; removePromoted undoes it', () => {
	const base = `# Notes\n\n## Rules\n- one\n\n${BEGIN}\n- unified\n${END}\n`;
	const a = addPromoted(base, '### A\nfact a');
	assert.ok(a.indexOf('fact a') < a.indexOf(BEGIN), 'above the markers');
	assert.equal(a.slice(a.indexOf(BEGIN)), base.slice(base.indexOf(BEGIN)), 'the nightly section is untouched');
	assert.ok(a.startsWith('# Notes\n\n## Rules\n- one\n'), 'Ben\'s lines unchanged');
	const b = addPromoted(a, '### B\nfact b');
	assert.equal(b.split(PROMOTED_HEADING).length, 2, 'one heading'); assert.ok(b.indexOf('fact a') < b.indexOf('fact b'));
	assert.equal(removePromoted(b, '### B\nfact b'), a);
	assert.equal(removePromoted(a, '### A\nfact a'), base, 'the emptied heading goes too');
	assert.equal(removePromoted(b, 'not there'), null);
	assert.equal(removePromoted(b.replace(BEGIN, `### A\nfact a\n\n${BEGIN}`), '### A\nfact a'), null, 'twice in Ben\'s part: not touched');
	assert.equal(addPromoted('', 'x'), `${PROMOTED_HEADING}\nx\n`);
	assert.throws(() => addPromoted(base, '  '), /Nothing to add/);
	const mid = `# N\n${PROMOTED_HEADING}\nold\n\n## Later\nz\n`;
	assert.equal(addPromoted(mid, 'new'), `# N\n${PROMOTED_HEADING}\nold\n\nnew\n\n## Later\nz\n`, 'into the end of an existing heading, before the next one');
});

test('projects file: put keeps other entries and fields, null removes, a changed entry is refused, bad values refused', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'projfile-'));
	try {
		const f = path.join(T, 'projects.json');
		await fs.writeFile(f, JSON.stringify({ _about: 'x', other: { about: 'keep' }, proj: { about: 'old', custom: 1, auto: true } }, null, 2));
		const P = new ProjectsFile(f);
		const { entry } = await P.entry('proj');
		const r = await P.put('proj', { about: 'new', aliases: ['p', ' q ', 'p'], auto: false, ship: 'my steps', hide: false }, entry, { accounts: ['personal', 'work'] });
		assert.deepEqual(r.entry, { about: 'new', custom: 1, auto: false, aliases: ['p', 'q'], ship: 'my steps' });
		const d = JSON.parse(await fs.readFile(f, 'utf8'));
		assert.equal(d._about, 'x'); assert.deepEqual(d.other, { about: 'keep' });
		await assert.rejects(P.put('proj', { about: 'again' }, entry), (e) => e.status === 409, 'stale before');
		await P.put('proj', { ship: false, aliases: [] }, r.entry);
		assert.deepEqual(JSON.parse(await fs.readFile(f, 'utf8')).proj, { about: 'new', custom: 1, auto: false });
		await assert.rejects(P.put('proj', { account: 'nobody' }, (await P.entry('proj')).entry, { accounts: ['personal'] }), /account/);
		await assert.rejects(P.put('proj', { bogus: 1 }, (await P.entry('proj')).entry), /unknown field/);
		await assert.rejects(P.put('proj', { auto: 'yes' }, (await P.entry('proj')).entry), /true or false/);
		const n = await P.put('newone', { about: 'fresh' }, {});
		assert.deepEqual(n.entry, { about: 'fresh' });
		assert.equal(P.info().newone.about, 'fresh', 'the dispatcher\'s read sees the write');
		for (const k of ['', '../x', '/abs', '_about', 'a//b', 'a/../b']) assert.equal(validKey(k), false, k);
		assert.ok(validKey('acme-workspace/project7') && validKey('Home'));
		await fs.writeFile(f, '{ not json');
		await assert.rejects(P.entry('proj'), (e) => e.status === 409);
		assert.equal(P.info().newone.about, 'fresh', 'an unreadable file keeps the last good copy for the dispatcher');
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('Memory.promote: lines into the shared notes, note to the trash; undo takes both back; refused while the nightly tidy runs', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'promote-'));
	try {
		const home = path.join(T, 'home'), P = path.join(home, '.p'), ws = path.join(T, 'ws'), proj = path.join(ws, 'proj');
		const dir = path.join(P, 'projects', encodeFolder(proj), 'memory'); await fs.mkdir(dir, { recursive: true }); await fs.mkdir(proj, { recursive: true });
		await fs.writeFile(path.join(dir, 'MEMORY.md'), '- [N](n.md) — a note\n');
		await fs.writeFile(path.join(dir, 'n.md'), '---\nname: n\ndescription: a note\nmetadata:\n  type: feedback\n---\n\nAlways do X.\n');
		let sharedText = `# Mine\n\n${BEGIN}\n${END}\n`, busy = false;
		const shared = { read: async () => ({ text: sharedText, path: '/x/shared.md' }), write: async (t) => { sharedText = t; }, editable: true, busy: async () => busy };
		const m = new Memory({ accounts: [{ name: 'personal', dir: P }], home, root: ws, dataDir: path.join(T, 'data'), shared, places: () => [{ name: 'proj', path: proj }] });
		const F = encodeFolder(proj);
		const d = await m.folder('personal', F);
		assert.equal(d.projectKey, 'proj'); assert.equal(d.sharedEditable, true);
		const n = await m.note('personal', F, 'n.md');
		busy = true; await assert.rejects(m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: n.mtime, text: '### n\nAlways do X.' }), (e) => e.status === 409 && /nightly tidy/.test(e.message)); busy = false;
		await assert.rejects(m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: n.mtime - 5000, text: 'x' }), (e) => e.status === 409);
		const r = await m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: n.mtime, text: '### n\nAlways do X.' });
		assert.match(sharedText, /## From memory \(promoted in build\)\n### n\nAlways do X\.\n\n<!-- memory-dream-unify:begin/);
		await assert.rejects(fs.access(path.join(dir, 'n.md')));
		assert.doesNotMatch(await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8'), /n\.md/);
		const u = await m.undo({ id: r.undo });
		assert.equal(sharedText, `# Mine\n\n${BEGIN}\n${END}\n`); assert.equal(u.note, undefined);
		assert.match(await fs.readFile(path.join(dir, 'n.md'), 'utf8'), /Always do X/); assert.match(await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8'), /\(n\.md\)/);
		// promoted lines edited by hand since: undo restores the note and leaves the shared lines, saying so
		const n2 = await m.note('personal', F, 'n.md');
		const r2 = await m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: n2.mtime, text: '### n\nAlways do X.' });
		sharedText = sharedText.replace('Always do X.', 'Always do X, mostly.');
		const u2 = await m.undo({ id: r2.undo });
		assert.match(u2.note, /stay/); assert.match(sharedText, /mostly/); await fs.access(path.join(dir, 'n.md'));
		shared.editable = false;
		await assert.rejects(m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: (await m.note('personal', F, 'n.md')).mtime, text: 'x' }), /does not manage the shared notes/);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('review cases: a block Ben extended is not undone; marker text refused; ## headings demoted; marker only at a line start', () => {
	const base = `# Notes\n\n${BEGIN}\n${END}\n`;
	const a = addPromoted(base, '### A\nalpha');
	assert.equal(removePromoted(a.replace('alpha', 'alpha and more'), '### A\nalpha'), null, 'a line Ben extended: left alone');
	assert.equal(removePromoted(a.replace('### A', '#### A'), '### A\nalpha'), null);
	assert.throws(() => addPromoted(base, 'see the `<!-- memory-dream-unify:begin` marker'), /markers/);
	const h = addPromoted(addPromoted(base, '### A\n\n## sub\nx'), '### B\ny');
	assert.match(h, /### sub\nx\n\n### B\ny\n\n<!-- memory-dream-unify:begin/, 'a ## inside a block is demoted, so the next block lands after it');
	const quoted = `# Notes\n- the marker is \`<!-- memory-dream-unify:begin\` in the file\n\n${BEGIN}\n${END}\n`;
	const q = addPromoted(quoted, '### C\nz');
	assert.ok(q.startsWith('# Notes\n- the marker is `<!-- memory-dream-unify:begin` in the file\n\n## From memory'), 'a mention mid-line is not the section');
	const two = addPromoted(addPromoted(addPromoted(base, '### A\na'), '### B\nb'), '### C\nc');
	assert.equal(removePromoted(two, '### A\na'), addPromoted(addPromoted(base, '### B\nb'), '### C\nc'), 'the first of several: no blank line left behind');
	const mid = `# N\n${PROMOTED_HEADING}\nonly\n\n## Later\nz\n`;
	assert.equal(removePromoted(mid, 'only'), '# N\n## Later\nz\n', 'an emptied heading that is not last goes too');
});

test('projects file: keeps the file mode and its one-entry-per-line layout; dispatcher limits; empty steps refused', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'projfile-'));
	try {
		const f = path.join(T, 'projects.json');
		await fs.writeFile(f, '{\n  "_about": "x",\n  "a": { "about": "A", "aliases": ["x", "y"] }\n}\n', { mode: 0o600 });
		const P = new ProjectsFile(f);
		await P.put('b', { about: 'B', auto: false }, {});
		assert.equal((await fs.stat(f)).mode & 0o777, 0o600);
		assert.equal(await fs.readFile(f, 'utf8'), '{\n  "_about": "x",\n  "a": { "about": "A", "aliases": ["x", "y"] },\n  "b": { "about": "B", "auto": false }\n}\n');
		await assert.rejects(P.put('b', { aliases: Array.from({ length: 13 }, (_, i) => `n${i}`) }, (await P.entry('b')).entry), /12/);
		await assert.rejects(P.put('b', { ship: '  ' }, (await P.entry('b')).entry), /write the steps/);
		await assert.rejects(P.put('b', { ship: 'x'.repeat(3001) }, (await P.entry('b')).entry), /3000/);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('Memory: Undo of a promote waits while the nightly tidy runs; a failed shared write leaves the note and no trash entry', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'promote-'));
	try {
		const home = path.join(T, 'home'), P = path.join(home, '.p'), ws = path.join(T, 'ws'), proj = path.join(ws, 'proj');
		const dir = path.join(P, 'projects', encodeFolder(proj), 'memory'); await fs.mkdir(dir, { recursive: true }); await fs.mkdir(path.join(ws, '.worktrees', 'x'), { recursive: true });
		await fs.writeFile(path.join(dir, 'n.md'), '---\nname: n\ndescription: d\n---\nX\n');
		let sharedText = '', busy = false, failWrite = false;
		const shared = { read: async () => ({ text: sharedText }), write: async (t) => { if (failWrite) throw new Error('disk full'); sharedText = t; }, editable: true, busy: async () => busy };
		const m = new Memory({ accounts: [{ name: 'personal', dir: P }], home, root: ws, dataDir: path.join(T, 'data'), shared, places: () => [{ name: 'proj', path: proj }] });
		const F = encodeFolder(proj);
		failWrite = true;
		await assert.rejects(m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: (await m.note('personal', F, 'n.md')).mtime, text: 'X' }), /disk full/);
		await fs.access(path.join(dir, 'n.md')); assert.deepEqual(await fs.readdir(path.join(T, 'data', 'memory-trash')).catch(() => []), []);
		failWrite = false;
		const r = await m.promote({ account: 'personal', folder: F, file: 'n.md', mtime: (await m.note('personal', F, 'n.md')).mtime, text: 'X' });
		busy = true; await assert.rejects(m.undo({ id: r.undo }), (e) => e.status === 409); busy = false;
		await m.undo({ id: r.undo }); assert.equal(sharedText, '');
		assert.equal(m.keyOf({ path: path.join(ws, '.worktrees', 'x') }), null, 'no projects-file key for a worktree');
		assert.equal(m.keyOf({ path: path.join(ws, 'a', 'b') }), 'a/b');
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});
