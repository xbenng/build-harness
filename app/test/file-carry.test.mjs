// lib/file-carry.mjs: file names in text one chat gets from another
import test from 'node:test';
import assert from 'node:assert/strict';
import { FileCarry, mentions, pathLike, FAR } from '../lib/file-carry.mjs';
import { updateNote } from '../lib/concierge.mjs';
import { replyNote } from '../lib/bgreply.mjs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as FV from '../lib/files.mjs';
import { filesRoutes } from '../routes/files.mjs';

const LAP = '11111111-1111-4111-8111-111111111111', CON = '22222222-2222-4222-8222-222222222222', SRV = '33333333-3333-4333-8333-333333333333', LAP2 = '44444444-4444-4444-8444-444444444444';
const VIEWS = { [LAP]: { cwd: '/Users/me/app', machine: 'laptop-ab12' }, [LAP2]: { cwd: '/Users/me', machine: 'laptop-ab12' }, [CON]: { cwd: '/srv/scratch' }, [SRV]: { cwd: '/srv/app' } };
const REAL = new Set(['/Users/me/app/docs/audit.md', '/Users/me/app/my notes (v2).md', '/srv/app/docs/audit.md', '/srv/app/a.mjs']);
const carry = (o = {}) => new FileCarry({ view: async (id) => VIEWS[id] || null, ref: async (p, v) => { const abs = p.startsWith('/') ? p : `${v.cwd}/${p}`; return REAL.has(abs) ? abs : null; }, ...o });

test('to a chat on another computer: the machine and the full path; same computer: the full path; what is not there stays', async () => {
	const c = carry(), t = 'Written to `docs/audit.md`, see [it](docs/audit.md:12) and `docs/gone.md`, `npm run/x`, `and/or`.\n```\n`docs/audit.md`\n```\n';
	assert.equal(await c.text(t, LAP, CON), 'Written to `laptop-ab12:/Users/me/app/docs/audit.md`, see [it](<laptop-ab12:/Users/me/app/docs/audit.md:12>) and `docs/gone.md`, `npm run/x`, `and/or`.\n```\n`docs/audit.md`\n```\n');
	assert.equal(await c.text('`docs/audit.md`', LAP, LAP2), '`/Users/me/app/docs/audit.md`');
	assert.equal(await c.text('`docs/audit.md:3`', SRV, CON), '[docs/audit.md:3](</srv/app/docs/audit.md:3>)', 'a path the page does not link in backticks becomes a link');
	assert.equal(await c.text('`a.mjs`', SRV, LAP), '`local:/srv/app/a.mjs`');
	assert.equal(await c.text('`my notes (v2).md` [n](my%20notes%20(v2).md)', LAP, CON), '`my notes (v2).md` [n](my%20notes%20(v2).md)', 'no guessing about names with spaces');
	assert.equal(await c.text('[n](</Users/me/app/my notes (v2).md>)', LAP, CON), '[n](<laptop-ab12:/Users/me/app/my notes (v2).md>)');
	assert.equal(await c.text('`laptop-ab12:/Users/me/app/docs/audit.md`', CON, SRV), '`laptop-ab12:/Users/me/app/docs/audit.md`', 'carried on again: as it stands');
});

test('only things that can be files are looked for', () => {
	for (const s of ['docs/a.md', './a.md', 'a.md', '/srv/x', '~/x/y', 'C:\\a\\b.txt', 'src/a.ts:12-14']) assert.ok(pathLike(s), s);
	for (const s of ['/help', 'npm test', 'and/or', 'https://example.com/a.html', 'example.com/a.html', 'x', '', 'a|b.md', 'host:/x/y.md']) assert.ok(!pathLike(s), s);
	assert.deepEqual(mentions('a `x.md` ``y.md`` ~~~\n~~~\n`z.md`\n~~~\n`w.md`').map((m) => m.path), ['x.md', 'w.md']);
});

test('the receiving Claude is told what such a path is, in a line the page does not show', async () => {
	const c = carry();
	const sent = await c.message(`[Message sent from another build chat ${LAP} via build tools]\nRead \`docs/audit.md\``, CON);
	assert.ok(sent.startsWith(`[Message sent from another build chat ${LAP} via build tools ${FAR}]\nRead \`laptop-ab12:/Users/`));
	assert.equal(await c.message('Read `docs/audit.md`', CON), 'Read `docs/audit.md`', 'typed by the person: untouched');
	const [row] = await c.rows([{ chat: LAP, title: 'Audit', state: 'finished', answer: 'In `docs/audit.md`.' }], CON), note = updateNote([row]);
	assert.match(note, /`laptop-ab12:\/Users\/me\/app\/docs\/audit\.md`/); assert.ok(note.endsWith(`${FAR}]`));
	assert.ok(!updateNote(await c.rows([{ chat: SRV, title: 'x', state: 'finished', answer: '`a.mjs`' }], CON)).includes(FAR), 'same computer: nothing to explain');
	const st = await c.state({ status: 'replied', final: 'In `docs/audit.md`.', narration: 'Looking at `docs/audit.md`', reply: 'x' }, LAP, CON), r = replyNote({ target: LAP, ask: 'abc', from: CON }, st);
	assert.equal(Number(/\((\d+) characters\)/.exec(r)[1]), st.narration.length); assert.ok(r.split('\n')[0].endsWith(`${FAR}]`));
	assert.equal((await c.state({ status: 'working', reply: '`docs/audit.md`' }, LAP, CON)).reply, '`docs/audit.md`');
});

test('a machine that does not answer holds nothing up', async () => {
	const c = carry({ waitMs: 20, ref: (p) => (p === 'a.md' ? new Promise(() => {}) : Promise.resolve('/x/b.md')) });
	assert.equal(await c.text('`a.md` `b.md`', LAP, CON), '`a.md` `laptop-ab12:/x/b.md`');
	assert.equal(await carry({ view: async () => { throw new Error('no'); } }).text('`a.md`', LAP, CON), '`a.md`');
});

test('a name the receiver\'s own folder also has stays as written (the sender may mean that one)', async () => {
	const c = carry({ ref: async (p, v) => { const abs = p.startsWith('/') ? p : `${v.cwd}/${p}`; return new Set(['/srv/scratch/README.md', '/srv/app/README.md', '/srv/scratch/notes.md']).has(abs) ? abs : null; } });
	assert.equal(await c.text('Update `README.md`, see `notes.md`', CON, SRV), 'Update `README.md`, see [notes.md](</srv/scratch/notes.md>)');
	assert.equal(await c.text('`/srv/scratch/README.md`', CON, SRV), '[/srv/scratch/README.md](</srv/scratch/README.md>)', 'absolute: the sender\'s file, whatever the receiver has');
	assert.equal(await c.text('`README.md`', CON), '[README.md](</srv/scratch/README.md>)', 'no receiving chat: the sender\'s file');
});

// chat.fileRef as server.mjs wires it (routes/files.mjs): the viewer's guesser must never reach another chat's text
test('the sender\'s folder lacks the file and a sibling project has it: the text is not changed; a file that is there is written out', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'carry-')), a = path.join(root, 'a'), b = path.join(root, 'b'), home = os.homedir();
	try {
		await fsp.mkdir(path.join(b, 'docs'), { recursive: true }); await fsp.mkdir(path.join(a, 'docs'), { recursive: true });
		for (const f of [path.join(b, 'README.md'), path.join(b, 'docs', 'plan.md'), path.join(a, 'docs', 'here.md'), path.join(b, 'docs', 'here.md')]) await fsp.writeFile(f, 'x\n');
		const views = { [CON]: { id: CON, cwd: a, account: 'personal' }, [SRV]: { id: SRV, cwd: path.join(root, 'c'), account: 'personal' } }, roots = FV.roots({ home, projects: root, tmp: '' });
		const chat = { pathFor: () => null, paired: new Map(), machineOf: () => null, view: async (id) => views[id] };
		const routes = filesRoutes({ chat, DATA: path.join(root, 'data'), HOME: home, PROJECTS: root, DEFAULT_ACCOUNT: 'personal', UUID: /^[0-9a-f-]{36}$/, REAL: (p) => p, FILE_ROOTS: roots, FILE_RULES: { home, roots }, HIDDEN: () => null });
		assert.ok(routes.length);
		const c = new FileCarry({ ref: (p, v) => chat.fileRef(p, v), view: async (id) => views[id] || null });
		assert.equal(await c.text('Update `README.md` and [the plan](docs/plan.md)', CON, SRV), 'Update `README.md` and [the plan](docs/plan.md)', 'nowhere in the sender\'s folder: as written, never the sibling\'s copy');
		assert.equal(await c.text('See `docs/here.md`', CON, SRV), `See \`${path.join(a, 'docs', 'here.md')}\``, 'in the sender\'s folder: written out in full');
		assert.equal(await c.text('At `docs/here.md:12`, not `docs/plan.md:3`', CON, SRV), `At \`${path.join(a, 'docs', 'here.md')}:12\`, not \`docs/plan.md:3\``, 'with a line: the same rule');
		assert.equal(await chat.fileRef('README.md', views[CON]), null);
	} finally { await fsp.rm(root, { recursive: true, force: true }); }
});
