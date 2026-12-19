// guessRel(): where a relative file reference lives when it is not under the session's folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guessRel, mentions, tailStats, guessOnMachine, relName, under } from '../lib/fileguess.mjs';

const R = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fguess-')));
const w = (p, t = 'x') => { const f = path.join(R, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };
test.after(() => fs.rmSync(R, { recursive: true, force: true }));
const proj = path.join(R, 'ws', 'proj'), opts = (o = {}) => ({ cwd: proj, transcript: null, roots: [path.join(R, 'ws'), path.join(R, 'home')], projects: path.join(R, 'ws'), home: path.join(R, 'home'), ...o });

test('mentions: absolute paths ending in the reference, latest first, and cwds', () => {
	const t = `{"cwd":"/a/b"} read /a/b/app/lib/x.mjs then "/c/wt/app/lib/x.mjs" and /a/lib/x.mjs.bak-old ~/p/lib/x.mjs, {"cwd":"/c/wt"}`;
	const m = mentions(t, 'lib/x.mjs', '/h');
	assert.deepEqual(m.paths, ['/h/p/lib/x.mjs', '/c/wt/app/lib/x.mjs', '/a/b/app/lib/x.mjs']);
	assert.deepEqual(m.cwds, ['/c/wt', '/a/b']);
	assert.deepEqual(mentions('see /a/../etc/lib/x.mjs', 'lib/x.mjs').paths, []);
});

test('one folder down, in a worktree, a parent, a sibling checkout, the workspace', async () => {
	const a = w('ws/proj/app/lib/board.mjs');
	assert.deepEqual(await guessRel('lib/board.mjs', opts()), [a]);
	assert.deepEqual(await guessRel('./lib/board.mjs', opts()), [a]);
	const wt = w('ws/proj/.claude/worktrees/feat/app/test/new.test.mjs');
	assert.deepEqual(await guessRel('app/test/new.test.mjs', opts()), [wt]);
	const up = w('ws/proj/docs/A.md');
	assert.deepEqual(await guessRel('docs/A.md', opts({ cwd: path.join(proj, 'app', 'gone') })), [up]); // a folder that no longer exists
	const sib = w('ws/proj-wt/app/only.mjs');
	assert.deepEqual(await guessRel('app/only.mjs', opts()), [sib]);
	const other = w('ws/maple/docs/HOTKEYS.md');
	assert.deepEqual(await guessRel('docs/HOTKEYS.md', opts({ cwd: path.join(R, 'home') })), [other]);
});

test('the chat\'s own mention wins over a newer file elsewhere; newest first within a tier', async () => {
	const old = w('ws/proj/.claude/worktrees/one/app/z.mjs'), neu = w('ws/proj/.claude/worktrees/two/app/z.mjs');
	fs.utimesSync(old, new Date(Date.now() - 86400e3), new Date(Date.now() - 86400e3));
	assert.deepEqual(await guessRel('app/z.mjs', opts()), [neu, old]);
	const tr = w('home/t.jsonl', JSON.stringify({ cwd: proj, text: `edited ${old}` }) + '\n');
	assert.equal((await guessRel('app/z.mjs', opts({ transcript: tr })))[0], old);
	const far = w('ws/far/deep/er/q.mjs'), tr2 = w('home/t2.jsonl', JSON.stringify({ cwd: path.join(R, 'ws/far/deep') }) + '\n');
	assert.deepEqual(await guessRel('er/q.mjs', opts({ transcript: tr2 })), [far]); // a folder the chat worked in
});

test('nothing outside the roots, no .., no absolute, nothing when it does not exist', async () => {
	const out = w('outside/sec/f.txt'), tr = w('home/t3.jsonl', `read ${out}\n{"cwd":"${path.join(R, 'outside')}"}`);
	assert.deepEqual(await guessRel('sec/f.txt', opts({ transcript: tr })), []);
	assert.deepEqual(await guessRel('../proj/docs/A.md', opts()), []);
	assert.deepEqual(await guessRel('/etc/passwd', opts()), []);
	assert.deepEqual(await guessRel('no/such.md', opts()), []);
});

test('the transcript tail is read once for concurrent and repeated calls, and again when the file changes', async () => {
	const tr = w('home/shared.jsonl', JSON.stringify({ cwd: proj }) + '\n');
	const before = tailStats.reads;
	await Promise.all([1, 2, 3, 4, 5].map((i) => guessRel(`nope/${i}.mjs`, opts({ transcript: tr }))));
	await guessRel('nope/6.mjs', opts({ transcript: tr }));
	assert.equal(tailStats.reads - before, 1);
	fs.appendFileSync(tr, '{"x":1}\n');
	await guessRel('nope/7.mjs', opts({ transcript: tr }));
	assert.equal(tailStats.reads - before, 2);
});

// a chat on a paired machine: candidates only, from build's copy of its transcript
const tool = (file_path, more = {}) => JSON.stringify({ ...more, message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path } }] } }), said = (text, more = {}) => JSON.stringify({ ...more, message: { content: [{ type: 'text', text }] } });
test('on a Windows machine: what its tools touched, with spaces and either slash, in any case; then its text; then folders it worked in', () => {
	const cwd = 'C:\\Users\\Lab User\\Van', t = [tool('C:\\Users\\Lab User\\Van\\old\\wet-area.md', { cwd }), tool('c:/users/lab user/van/docs/Wet-Area.md', { cwd }), tool('C:\\Users\\Lab User\\Van\\docs\\not-wet-area.md'),
		said('saved to C:\\Other Place\\x\\wet-area.md, and notes/wet-area.md too'), said('hi', { cwd: 'C:\\Users\\Lab User\\Van\\plans' }), 'not json wet-area.md'].join('\n');
	assert.deepEqual(guessOnMachine(t, 'wet-area.md', cwd), ['c:/users/lab user/van/docs/Wet-Area.md', 'C:\\Users\\Lab User\\Van\\old\\wet-area.md', 'C:\\Other Place\\x\\wet-area.md', 'C:\\Users\\Lab User\\Van\\plans\\wet-area.md', 'C:\\Users\\Lab User\\Van\\notes\\wet-area.md']);
	assert.equal(guessOnMachine(t, 'docs/wet-area.md', 'D:\\else')[0], 'c:/users/lab user/van/docs/Wet-Area.md', 'a relative path too');
});
test('on a Linux or macOS machine: the same, where case counts', () => {
	const cwd = '/Users/lab/My Van', t = [tool('/Users/lab/My Van/docs/a.md', { cwd }), tool('/Users/lab/My Van/docs/A.md'), said('see /srv/x/a.md and /srv/x/a.md.bak', { cwd: '/srv/y' })].join('\n');
	assert.deepEqual(guessOnMachine(t, 'a.md', cwd), ['/Users/lab/My Van/docs/a.md', '/srv/x/a.md', '/srv/y/a.md']);
});
test('nothing for an absolute path, one with .., or a file only in the chat\'s own folder; names join in the machine\'s way', () => {
	for (const p of ['/etc/a.md', 'C:\\a.md', '~/a.md', '../a.md', 'x/../../a.md', '']) assert.equal(relName(p), null, p);
	assert.deepEqual(guessOnMachine(tool('C:\\v\\a.md'), 'a.md', 'C:\\v'), []); assert.deepEqual(guessOnMachine('', 'a.md', '/v'), []);
	assert.deepEqual([under('C:\\v\\', 'x/a.md'), under('/v/', 'x/a.md'), relName('.\\x\\a.md')], ['C:\\v\\x\\a.md', '/v/x/a.md', 'x/a.md']);
});
test('the page joins a name to a Windows chat\'s folder, and knows a Windows path is absolute (the files pane\'s rows)', async () => {
	const src = fs.readFileSync(new URL('../public/js/viewer.js', import.meta.url), 'utf8'), from = src.indexOf('const REMOTE_HEAD'), to = src.indexOf('const isRootPath');
	assert.ok(from > 0 && to > from); const { joinPath, dirOf } = await import('data:text/javascript,' + encodeURIComponent(src.slice(from, to) + '\nexport { joinPath, dirOf };'));
	assert.equal(joinPath('C:\\Users\\Lab User\\Van', 'docs/a.md'), 'C:\\Users\\Lab User\\Van\\docs\\a.md'); assert.equal(joinPath('C:\\v\\x', '../a.md'), 'C:\\v\\a.md');
	assert.equal(joinPath('/v/x', '../a.md'), '/v/a.md'); assert.equal(joinPath('m1:C:\\v', 'a.md'), 'm1:C:\\v\\a.md'); assert.equal(dirOf('C:\\v\\a.md'), 'C:\\v'); assert.equal(dirOf('C:\\a.md'), 'C:\\');
	assert.equal(src.match(/WIN_PATH\.test\(p\) && !splitRemote\(p\) && cwd\) p = joinPath/g)?.length, 2, 'both lists of the files pane');
});
