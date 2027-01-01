// Linked projects (issue #153): lib/project-links.mjs owns DATA_DIR/project-links.json; public/js/memory-links.js folds linked folders
// into one row of the Projects page and suggests links by a same folder name on another computer (a suggestion only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectLinks } from '../lib/project-links.mjs';
import { mergeLinked, suggestLinks, lastName } from '../public/js/memory-links.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'links-'));
const A = { account: 'personal', folder: '-ws-van' }, B = { account: 'm:pc1', folder: 'C--Users-u-Van' }, C = { account: 'm:pc2', folder: '-home-u-van' };
const members = (r) => r.links.map((l) => l.members.map((m) => `${m.account}|${m.folder}`).sort());

test('links folders, merges links they are already in, unlinks; written through a temp file renamed into place', async () => {
	const dir = await tmp(), file = path.join(dir, 'sub', 'project-links.json'), L = new ProjectLinks(file);
	assert.deepEqual(await L.list(), { links: [] });
	const r1 = await L.link([A, B]);
	assert.deepEqual(members(r1), [['m:pc1|C--Users-u-Van', 'personal|-ws-van']]);
	const id = r1.links[0].id;
	await L.link([C, { ...A }]); // A is already linked: C joins that project, which keeps its id
	const r2 = await L.list();
	assert.equal(r2.links.length, 1); assert.equal(r2.links[0].id, id); assert.equal(r2.links[0].members.length, 3);
	assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { links: r2.links });
	assert.deepEqual((await fs.readdir(path.dirname(file))).filter((f) => f.endsWith('.tmp')), []);
	assert.equal(((await fs.stat(file)).mode & 0o777), 0o600);
	await L.unlink(B); assert.equal((await L.list()).links[0].members.length, 2);
	await L.unlink(A); assert.deepEqual((await L.list()).links, [], 'a link left with one folder is gone');
	assert.deepEqual((await new ProjectLinks(file).list()).links, [], 'a fresh owner reads what was saved');
	await fs.rm(dir, { recursive: true, force: true });
});

test('refuses one folder, bad members; changes run one at a time', async () => {
	const dir = await tmp(), L = new ProjectLinks(path.join(dir, 'project-links.json'));
	await assert.rejects(L.link([A, { ...A }]), (e) => e.status === 400);
	await assert.rejects(L.link([A, { account: '', folder: 'x' }]), (e) => e.status === 400);
	await assert.rejects(L.link('nope'), (e) => e.status === 400);
	await assert.rejects(L.unlink({ account: 'personal' }), (e) => e.status === 400);
	await Promise.all([L.link([A, B]), L.link([B, C]), L.unlink({ account: 'x', folder: 'y' })]);
	assert.deepEqual(members(await L.list()), [['m:pc1|C--Users-u-Van', 'm:pc2|-home-u-van', 'personal|-ws-van']]);
	await fs.rm(dir, { recursive: true, force: true });
});

test('a hand-edited file: bad members dropped, a folder kept in one link only; an unreadable shape is set aside, not saved over', async () => {
	const dir = await tmp(), file = path.join(dir, 'project-links.json');
	await fs.writeFile(file, JSON.stringify({ links: [{ id: 'a', members: [A, B, { account: 1 }] }, { id: 'b', members: [B, C] }, { members: [C] }] }));
	assert.deepEqual(members(await new ProjectLinks(file).list()), [['m:pc1|C--Users-u-Van', 'personal|-ws-van']]);
	await fs.writeFile(file, '{"links": 3}');
	const L = new ProjectLinks(file);
	assert.deepEqual((await L.list()).links, []);
	assert.ok((await fs.readdir(dir)).some((f) => f.startsWith('project-links.json.corrupt-')), 'the bad file is kept aside');
	await fs.rm(dir, { recursive: true, force: true });
});

const row = (m, p, more = {}) => ({ ...m, path: p, name: lastName({ path: p }), notes: 1, chats: 2, problems: 0, indexLines: 3, lastWritten: 10, types: { project: 1 }, ...more });

test('the page: linked folders are one row (a folder on this computer leads), sums over them; a linked gap joins it', () => {
	const pc = row(B, 'C:\\Users\\u\\Dropbox\\Van', { notes: 4, chats: 11, lastWritten: 50, types: { project: 2, user: 1 } });
	const mine = row(A, '/ws/van'), other = row({ account: 'personal', folder: '-ws-x' }, '/ws/x');
	const gap = { ...C, path: '/home/u/van', name: 'van', chats: 5 };
	const links = [{ id: 'L1', members: [B, A, C] }];
	const out = mergeLinked({ folders: [pc, mine, other], gaps: [gap] }, links);
	assert.equal(out.folders.length, 2);
	const one = out.folders[0];
	assert.equal(one.account, 'personal'); assert.equal(one.path, '/ws/van'); assert.equal(one.link, 'L1');
	assert.deepEqual(one.members.map((m) => m.account), ['personal', 'm:pc1', 'm:pc2']);
	assert.equal(one.notes, 5); assert.equal(one.chats, 18); assert.equal(one.lastWritten, 50); assert.deepEqual(one.types, { project: 3, user: 1 });
	assert.deepEqual(out.gaps, []);
	assert.equal(out.folders[1], other);
	// nothing linked: the rows as they were
	const none = mergeLinked({ folders: [pc, mine], gaps: [gap] }, []);
	assert.deepEqual(none.folders, [pc, mine]); assert.deepEqual(none.gaps, [gap]);
	// a link with one folder listed (the other machine is not paired now): no merge
	assert.deepEqual(mergeLinked({ folders: [mine], gaps: [] }, links).folders, [mine]);
});

test('the page: suggests a same last name on another computer, never on one computer or once linked', () => {
	const pc = row(B, 'C:\\Users\\u\\Dropbox\\Van'), mine = row(A, '/ws/van');
	const s = suggestLinks({ folders: [pc, mine], gaps: [] }, []);
	assert.equal(s.length, 1); assert.deepEqual(s[0].rows.map((r) => r.account).sort(), ['m:pc1', 'personal']);
	assert.deepEqual(suggestLinks({ folders: [pc, mine], gaps: [] }, [{ id: 'x', members: [A, B] }]), [], 'already one project');
	const work = row({ account: 'work', folder: '-ws-van' }, '/ws/van');
	assert.deepEqual(suggestLinks({ folders: [mine, work], gaps: [] }, []), [], 'two profiles on this computer: not suggested');
	const twin = row({ account: 'personal', folder: '-ws-old-van' }, '/ws/old/van');
	assert.deepEqual(suggestLinks({ folders: [pc, mine, twin], gaps: [] }, []), [], 'two of that name in one profile: no guess');
	assert.equal(suggestLinks({ folders: [mine], gaps: [{ ...B, path: 'C:\\x\\VAN', name: 'VAN', chats: 3 }] }, []).length, 1, 'a machine folder with chats only, any case');
});
