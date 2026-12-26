// The memory explorer's server side (lib/memory.mjs): frontmatter, the index and health, the list and its leftovers, the write guard,
// the stale-edit refusal, and delete / undo / move / fix / merge / drop keeping the index in step. All in a mkdtemp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Memory, parseNote, setFront, health, lineRefs, encodeFolder, validNote } from '../lib/memory.mjs';

const note = (name, desc, type, body = 'Body.\n') => `---\nname: ${name}\ndescription: ${desc}\nmetadata:\n  type: ${type}\n---\n\n${body}`;

async function fixture() {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'memtest-'));
	const home = path.join(T, 'home'), ws = path.join(T, 'ws'), data = path.join(T, 'data');
	const P = path.join(home, '.p'), W = path.join(home, '.w'), TMP = path.join(T, 'tmp'); // stand-in profiles (not ~/.claude*), so writable
	const proj = path.join(ws, 'proj'), wt = path.join(ws, 'proj', '.worktrees', 'x');
	const put = async (dir, files) => { await fs.mkdir(dir, { recursive: true }); for (const [f, t] of Object.entries(files)) await fs.writeFile(path.join(dir, f), t); };
	const mem = (acct, cwd) => path.join(acct, 'projects', encodeFolder(cwd), 'memory');
	await fs.mkdir(proj, { recursive: true }); await fs.mkdir(data, { recursive: true });
	await put(mem(P, proj), {
		'MEMORY.md': '- [One](one.md) — first\n- [Gone](gone.md) — missing file\n',
		'one.md': note('one', 'first note', 'feedback', 'See [[two]] and [[nobody]].\n'),
		'two.md': note('two', 'second note', 'project'),
	});
	await fs.writeFile(path.join(P, 'projects', encodeFolder(proj), 'a.jsonl'), '{}\n');
	await put(mem(P, home), { 'MEMORY.md': '- [H](h.md) — home\n', 'h.md': note('h', 'home note', 'user') });
	await put(mem(P, wt), { 'MEMORY.md': '- [Wt](wt.md) — wt\n', 'wt.md': note('wt', 'from a worktree', 'project') });
	await put(mem(P, path.join(TMP, 'xyz')), {});
	await put(mem(W, home), { 'MEMORY.md': '', 'w.md': note('w', 'work note', 'reference') });
	await fs.mkdir(path.join(P, 'projects', encodeFolder(path.join(ws, 'other'))), { recursive: true }); // chats, no memory
	await fs.mkdir(path.join(ws, 'other')); await fs.writeFile(path.join(P, 'projects', encodeFolder(path.join(ws, 'other')), 'b.jsonl'), '{}\n');
	const memlog = { recs: [], add(r) { this.recs.push(r); } };
	const m = new Memory({ accounts: [{ name: 'personal', dir: P }, { name: 'work', dir: W }], home, root: ws, dataDir: data, live: false, memlog, tmpRoots: [TMP],
		places: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }, { name: 'other', path: path.join(ws, 'other') }], cwds: async () => [wt] });
	return { T, TMP, home, ws, P, W, proj, wt, m, mem, memlog, F: encodeFolder(proj), H: encodeFolder(home), done: () => fs.rm(T, { recursive: true, force: true }) };
}

test('frontmatter: parse, quoted values, nested type, folded description', () => {
	const p = parseNote('---\nname: x\ndescription: "a: b"\nmetadata:\n  type: feedback\n---\nbody');
	assert.deepEqual(p.front, { name: 'x', description: 'a: b', type: 'feedback' }); assert.equal(p.body, 'body');
	assert.equal(parseNote('---\nname: y\ndescription: >\n  one\n  two\ntype: user\n---\n').front.description, 'one two');
	assert.equal(parseNote('---\nname: y\ntype: user\n---\n').front.type, 'user');
	assert.deepEqual(parseNote('no front').front, {});
});
test('setFront keeps other lines, replaces folded values, adds a missing block', () => {
	const t = setFront('---\nname: a\ndescription: >\n  long\n  text\nextra: keep\nmetadata:\n  type: user\n---\nB\n', { name: 'b', description: 'has: colon', type: 'project' });
	const p = parseNote(t);
	assert.deepEqual(p.front, { name: 'b', description: 'has: colon', type: 'project' }); assert.match(t, /extra: keep/); assert.doesNotMatch(t, /long/); assert.equal(p.body, 'B\n');
	const n = setFront('just text\n', { name: 'n', description: 'd', type: 'user' });
	assert.deepEqual(parseNote(n).front, { name: 'n', description: 'd', type: 'user' }); assert.match(n, /just text/);
});
test('index refs and health', () => {
	assert.deepEqual(lineRefs('- [A](a.md) and [B](./b.md) [C](sub/c.md) [D](https://x/d.md)'), ['a.md', 'b.md']);
	const hs = health([{ file: 'a.md', name: 'a', description: 'd', links: ['b', 'zz'] }, { file: 'b.md', name: 'a', description: '' }], '- [A](a.md)\n- [X](x.md)\n');
	const kinds = hs.map((x) => x.kind).sort();
	assert.deepEqual(kinds, ['dup', 'link', 'missing', 'nofront', 'unindexed']);
	assert.equal(hs.find((x) => x.kind === 'link').link, 'zz');
	assert.ok(health([], Array.from({ length: 201 }, (_, i) => `l${i}`).join('\n') + '\n').some((x) => x.kind === 'long'));
	assert.ok(!validNote('../x.md') && !validNote('MEMORY.md') && !validNote('.x.md') && validNote('a_b-c.md'));
});

test('list: folders, leftovers (worktree, tmp, empty), gaps, names', async () => {
	const f = await fixture();
	try {
		const L = await f.m.list();
		const names = L.folders.map((r) => `${r.account}:${r.name}`).sort();
		assert.deepEqual(names, ['personal:Home', 'personal:proj', 'work:Home']);
		const proj = L.folders.find((r) => r.name === 'proj');
		assert.equal(proj.notes, 2); assert.equal(proj.chats, 1); assert.equal(proj.problems, 2, 'a dead index line + an unindexed note (links are info only)'); assert.equal(proj.indexLines, 2);
		assert.equal(L.folders.find((r) => r.account === 'work').problems, 1, 'work note not in the empty index');
		const why = Object.fromEntries(L.leftovers.map((r) => [r.folder, r.why]));
		assert.equal(why[encodeFolder(f.wt)], 'worktree'); assert.equal(why[encodeFolder(path.join(f.TMP, 'xyz'))], 'tmp');
		assert.deepEqual(L.gaps.map((g) => g.name), ['other']);
		assert.ok(L.accounts.every((a) => a.writable), 'stand-in profiles are writable');
	} finally { await f.done(); }
});

test('folder detail and note', async () => {
	const f = await fixture();
	try {
		const d = await f.m.folder('personal', f.F);
		assert.equal(d.notes.length, 2); assert.equal(d.notes[0].indexLine, '- [One](one.md) — first'); assert.equal(d.notes[1].indexLine, null);
		assert.ok(d.health.some((x) => x.kind === 'missing' && x.file === 'gone.md'));
		assert.ok(d.health.some((x) => x.kind === 'unindexed' && x.file === 'two.md'));
		const n = await f.m.note('personal', f.F, 'one.md');
		assert.equal(n.name, 'one'); assert.equal(n.type, 'feedback'); assert.match(n.body, /\[\[two\]\]/);
		await assert.rejects(f.m.note('personal', f.F, '../x.md'), /bad note/);
		await assert.rejects(f.m.folder('personal', '../etc'), /bad folder/);
		await assert.rejects(f.m.folder('nobody', f.F), /unknown profile/);
	} finally { await f.done(); }
});

test('save: rewrites frontmatter + index line; a stale mtime is refused', async () => {
	const f = await fixture();
	try {
		const old = new Date(Date.now() - 60000); await fs.utimes(path.join(f.mem(f.P, f.proj), 'one.md'), old, old); /* else the save can land within the 1 ms mtime tolerance and the stale save below passes */
		const n = await f.m.note('personal', f.F, 'one.md');
		const r = await f.m.save({ account: 'personal', folder: f.F, file: 'one.md', mtime: n.mtime, name: 'one', description: 'better', type: 'project', body: '\nNew body.\n', indexLine: '- [One!](one.md) — better' });
		const t = await fs.readFile(path.join(f.mem(f.P, f.proj), 'one.md'), 'utf8');
		assert.deepEqual(parseNote(t).front, { name: 'one', description: 'better', type: 'project' }); assert.match(t, /New body/);
		assert.match(await fs.readFile(path.join(f.mem(f.P, f.proj), 'MEMORY.md'), 'utf8'), /^- \[One!\]\(one\.md\) — better$/m);
		await assert.rejects(f.m.save({ account: 'personal', folder: f.F, file: 'one.md', mtime: n.mtime, body: 'x' }), (e) => e.status === 409);
		assert.ok(r.mtime && f.memlog.recs.some((x) => x.chat === 'explorer' && x.kind === 'write'));
	} finally { await f.done(); }
});

test('delete goes to the trash with its index line; undo puts both back in place', async () => {
	const f = await fixture();
	try {
		const dir = f.mem(f.P, f.proj); const before = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8');
		const r = await f.m.remove({ account: 'personal', folder: f.F, file: 'one.md' });
		await assert.rejects(fs.access(path.join(dir, 'one.md')));
		assert.doesNotMatch(await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8'), /\(one\.md\)/);
		await f.m.undo({ id: r.undo });
		assert.equal(await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8'), before);
		assert.match(await fs.readFile(path.join(dir, 'one.md'), 'utf8'), /first note/);
		await assert.rejects(f.m.undo({ id: r.undo }), (e) => e.status === 410);
	} finally { await f.done(); }
});

test('move: to another folder (and profile) with its index line; clashes and unknown targets refused', async () => {
	const f = await fixture();
	try {
		await f.m.move({ account: 'personal', folder: f.F, file: 'one.md', toAccount: 'work', toFolder: f.H });
		const wdir = f.mem(f.W, f.home);
		assert.match(await fs.readFile(path.join(wdir, 'one.md'), 'utf8'), /first note/);
		assert.match(await fs.readFile(path.join(wdir, 'MEMORY.md'), 'utf8'), /- \[One\]\(one\.md\) — first/);
		assert.doesNotMatch(await fs.readFile(path.join(f.mem(f.P, f.proj), 'MEMORY.md'), 'utf8'), /\(one\.md\)/);
		await assert.rejects(f.m.move({ account: 'personal', folder: f.H, file: 'h.md', toAccount: 'personal', toFolder: encodeFolder(f.wt) }), /only move notes into/);
		// into a project with chats and no memory yet: the folder is made
		await f.m.move({ account: 'personal', folder: f.F, file: 'two.md', toAccount: 'personal', toFolder: encodeFolder(path.join(f.ws, 'other')) });
		assert.match(await fs.readFile(path.join(f.mem(f.P, path.join(f.ws, 'other')), 'MEMORY.md'), 'utf8'), /two\.md/);
		await fs.writeFile(path.join(f.mem(f.P, f.home), 'dup.md'), 'x'); await fs.writeFile(path.join(wdir, 'dup.md'), 'y');
		await assert.rejects(f.m.move({ account: 'personal', folder: f.H, file: 'dup.md', toAccount: 'work', toFolder: f.H }), (e) => e.status === 409);
	} finally { await f.done(); }
});

test('fix: drop a dead index line, add an unindexed note', async () => {
	const f = await fixture();
	try {
		await f.m.fix({ account: 'personal', folder: f.F, kind: 'missing', file: 'gone.md' });
		await f.m.fix({ account: 'personal', folder: f.F, kind: 'unindexed', file: 'two.md' });
		const idx = await fs.readFile(path.join(f.mem(f.P, f.proj), 'MEMORY.md'), 'utf8');
		assert.doesNotMatch(idx, /gone\.md/); assert.match(idx, /^- \[two\]\(two\.md\) — second note$/m);
		await assert.rejects(f.m.fix({ account: 'personal', folder: f.F, kind: 'missing', file: 'one.md' }), (e) => e.status === 409);
		assert.equal((await f.m.folder('personal', f.F)).health.filter((x) => !x.info).length, 0);
	} finally { await f.done(); }
});

test('leftovers: merge into the real project, drop with undo; real folders refused', async () => {
	const f = await fixture();
	try {
		const WT = encodeFolder(f.wt), TMP = encodeFolder(path.join(f.TMP, 'xyz'));
		await assert.rejects(f.m.drop({ account: 'personal', folder: f.F }), /Only a leftover/);
		const r = await f.m.merge({ account: 'personal', folder: WT, toAccount: 'personal', toFolder: f.F });
		assert.deepEqual(r.moved, ['wt.md']); assert.equal(r.undo, undefined, 'no Undo for a merge: it would not move the notes back');
		assert.match(await fs.readFile(path.join(f.mem(f.P, f.proj), 'MEMORY.md'), 'utf8'), /wt\.md/);
		await assert.rejects(fs.access(f.mem(f.P, f.wt)));
		const d = await f.m.drop({ account: 'personal', folder: TMP });
		await assert.rejects(fs.access(f.mem(f.P, path.join(f.TMP, 'xyz'))));
		await f.m.undo({ id: d.undo }); await fs.access(f.mem(f.P, path.join(f.TMP, 'xyz')));
		// transcripts next to a dropped memory folder are never touched
		await fs.access(path.join(f.P, 'projects', f.F, 'a.jsonl'));
	} finally { await f.done(); }
});

// A Windows machine (issue #149): the drive letter's case varies by the program that started the chat, so Claude Code's folder can be
// c--Users-... for a project build knows as C:\Users\...; the folders are on this disk under their Windows names, the paths are not looked at.
async function winFixture(opts = {}) {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'memtest-')); const cfg = path.join(T, 'cfg');
	const HOME = 'c--Users-me', PROJ = 'c--Users-me-projects-proj', RECENT = 'c--Users-me-Dropbox-Projects-boat', LOST = 'c--Users-me-projects-lost';
	for (const [folder, name] of [[HOME, 'h'], [PROJ, 'p'], [RECENT, 'r'], [LOST, 'l']]) {
		const dir = path.join(cfg, 'projects', folder, 'memory'); await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, `${name}.md`), note(name, 'd', 'project')); await fs.writeFile(path.join(dir, 'MEMORY.md'), `- [${name}](${name}.md) — d\n`);
	}
	const m = new Memory({ accounts: [{ name: 'machine', dir: cfg }], home: 'C:\\Users\\me', dataDir: path.join(T, 'data'), live: true, platform: 'win32', skip: async () => true,
		places: () => [{ name: 'Home', path: 'C:\\Users\\me' }, { name: 'proj', path: 'C:\\Users\\me\\projects\\proj' }], cwds: async () => ['c:\\Users\\me\\projects\\proj', 'C:\\Users\\me\\Dropbox\\Projects\\boat'], ...opts });
	return { m, HOME, PROJ, RECENT, LOST, dir: (f) => path.join(cfg, 'projects', f, 'memory'), done: () => fs.rm(T, { recursive: true, force: true }) };
}
test('Windows: a folder matches its project whatever the case of the drive letter', async () => {
	const f = await winFixture();
	try {
		const L = await f.m.list(); const by = Object.fromEntries(L.folders.map((r) => [r.folder, r]));
		assert.deepEqual(L.leftovers.map((r) => [r.folder, r.why]), [[f.LOST, 'unknown']], 'only the folder nothing matches');
		assert.equal(by[f.PROJ].name, 'proj', 'the project, not the chat that ran there as c:\\'); assert.equal(by[f.PROJ].path, 'C:\\Users\\me\\projects\\proj');
		assert.equal(by[f.HOME].name, 'Home'); assert.equal(by[f.RECENT].path, 'C:\\Users\\me\\Dropbox\\Projects\\boat', 'known from a chat only');
		assert.equal(L.accounts[0].home, f.HOME, 'Home by its name on disk, so the page does not offer it twice');
	} finally { await f.done(); }
});
test('Windows: open, merge and remove use the folder’s name on disk', async () => {
	const f = await winFixture();
	try {
		const d = await f.m.folder('machine', f.PROJ); assert.equal(d.name, 'proj'); assert.equal(d.path, 'C:\\Users\\me\\projects\\proj'); assert.equal(d.dir, f.dir(f.PROJ));
		await assert.rejects(f.m.drop({ account: 'machine', folder: f.PROJ }), /Only a leftover/, 'a real project cannot be removed as a leftover');
		await assert.rejects(f.m.move({ account: 'machine', folder: f.HOME, file: 'h.md', toAccount: 'machine', toFolder: 'C--Users-me' }), /the folder it is in/);
		const r = await f.m.merge({ account: 'machine', folder: f.LOST, toAccount: 'machine', toFolder: f.PROJ });
		assert.deepEqual(r.moved, ['l.md']); await fs.access(path.join(f.dir(f.PROJ), 'l.md')); await assert.rejects(fs.access(f.dir(f.LOST)));
	} finally { await f.done(); }
	const g = await winFixture();
	try {
		const x = await g.m.drop({ account: 'machine', folder: g.LOST }); await assert.rejects(fs.access(g.dir(g.LOST))); await fs.access(g.dir(g.PROJ));
		await g.m.undo({ id: x.undo }); await fs.access(path.join(g.dir(g.LOST), 'l.md'));
	} finally { await g.done(); }
});
test('Linux: folder names match exactly (macOS does not), so two that differ only in case stay two', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'memtest-'));
	try {
		for (const f of ['-srv-App', '-srv-app']) { const dir = path.join(T, 'projects', f, 'memory'); await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, 'a.md'), note('a', 'd', 'project')); }
		const mk = (platform) => new Memory({ accounts: [{ name: 'p', dir: T }], home: '/home/me', dataDir: path.join(T, 'd'), live: true, platform, places: () => [{ name: 'App', path: '/srv/App' }] });
		const L = await mk('linux').list(); assert.deepEqual(L.folders.map((r) => r.folder), ['-srv-App']); assert.deepEqual(L.leftovers.map((r) => [r.folder, r.why]), [['-srv-app', 'unknown']]);
		assert.equal((await mk('darwin').list()).leftovers.length, 0, 'macOS ignores case');
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('a test instance never writes the real ~/.claude profiles', async () => {
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'memtest-'));
	try {
		const home = path.join(T, 'h'); const real = path.join(home, '.claude-work'); await fs.mkdir(path.join(real, 'projects', '-x', 'memory'), { recursive: true });
		await fs.writeFile(path.join(real, 'projects', '-x', 'memory', 'a.md'), note('a', 'b', 'user'));
		const m = new Memory({ accounts: [{ name: 'personal', dir: null }, { name: 'work', dir: real }], home, dataDir: path.join(T, 'd'), live: false });
		assert.equal(await m.writable(m.acct('personal')), false); assert.equal(await m.writable(m.acct('work')), false);
		await assert.rejects(m.remove({ account: 'work', folder: '-x', file: 'a.md' }), (e) => e.status === 403);
		const live = new Memory({ accounts: [{ name: 'work', dir: real }], home, dataDir: path.join(T, 'd'), live: true });
		assert.equal(await live.writable(live.acct('work')), true);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('MemLog.addAsync: queued appends in order, rotation past the cap, no sync IO', async () => {
	const { MemLog } = await import('../lib/memlog.mjs');
	const T = await fs.mkdtemp(path.join(os.tmpdir(), 'memtest-'));
	try {
		const m = new MemLog(path.join(T, 'l.jsonl'));
		await Promise.all([1, 2, 3].map((n) => m.addAsync({ n })));
		assert.deepEqual((await fs.readFile(path.join(T, 'l.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l).n), [1, 2, 3]);
		const small = new MemLog(path.join(T, 's.jsonl'), { max: 10 }); await small.addAsync({ a: 1 }); await small.addAsync({ a: 2 });
		await fs.access(path.join(T, 's.jsonl.1'));
		assert.equal(JSON.parse(await fs.readFile(path.join(T, 's.jsonl'), 'utf8')).a, 2);
	} finally { await fs.rm(T, { recursive: true, force: true }); }
});

test('frontmatter: values continued on more lines parse whole and are replaced whole', () => {
	const t = '---\nname: x\ndescription: "first part\n  continued"\nother: plain\n  tail\nmetadata:\n  type: user\n---\nB\n';
	assert.equal(parseNote(t).front.description, 'first part continued');
	const out = setFront(t, { description: 'new' });
	assert.deepEqual(parseNote(out).front, { name: 'x', description: 'new', type: 'user' });
	assert.doesNotMatch(out, /continued/); assert.match(out, /other: plain\n  tail/);
	assert.equal(setFront('body only\n', {}), 'body only\n', 'nothing to set: no empty frontmatter added');
});

test('save rewrites only changed fields; lines linking several notes are left alone', async () => {
	const f = await fixture();
	try {
		const dir = f.mem(f.P, f.proj);
		await fs.writeFile(path.join(dir, 'q.md'), '---\nname: "q"\ndescription: \'kept: as is\'\nmetadata:\n  type: user\n---\nOld\n');
		const n = await f.m.note('personal', f.F, 'q.md');
		await f.m.save({ account: 'personal', folder: f.F, file: 'q.md', mtime: n.mtime, name: 'q', description: 'kept: as is', type: 'user', body: 'New\n' });
		assert.equal(await fs.readFile(path.join(dir, 'q.md'), 'utf8'), '---\nname: "q"\ndescription: \'kept: as is\'\nmetadata:\n  type: user\n---\nNew\n');
		await fs.appendFile(path.join(dir, 'MEMORY.md'), '- [Both](one.md) and [Two](two.md)\n');
		await f.m.remove({ account: 'personal', folder: f.F, file: 'one.md' });
		assert.match(await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8'), /\[Both\]\(one\.md\) and \[Two\]\(two\.md\)/);
	} finally { await f.done(); }
});

test('block values with blank lines are replaced whole; a dead link on a shared index line has no one-tap fix', async () => {
	const out = setFront('---\nname: x\ndescription: >\n  para one\n\n  para two\nmetadata:\n  type: user\n---\nB\n', { description: 'new' });
	assert.doesNotMatch(out, /para/); assert.deepEqual(parseNote(out).front, { name: 'x', description: 'new', type: 'user' });
	const hs = health([{ file: 'a.md', name: 'a', description: 'd' }], '- [A](a.md) and [Gone](gone.md)\n');
	const m = hs.find((x) => x.kind === 'missing'); assert.equal(m.fix, false); assert.equal(m.shared, true);
});

test('folder detail names the project the session list files its chats under', async () => {
	const f = await fixture();
	try {
		assert.equal((await f.m.folder('personal', f.F)).project, null, 'no projectName given: null');
		f.m.projectName = (p) => `name-of:${path.basename(p)}`;
		assert.equal((await f.m.folder('personal', f.F)).project, 'name-of:proj');
		assert.equal((await f.m.folder('personal', '-no-such-place')).project, null, 'a folder with no known path has none');
	} finally { await f.done(); }
});
