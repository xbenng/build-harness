// lib/refs.mjs: what a stretch of a chat's log points at, for the files pane (2026-11-19)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logRefs, localRef } from '../lib/refs.mjs';
import { PUBLIC_ORIGIN } from '../lib/site.mjs';

const asst = (seq, text, tools = []) => ({ t: 'assistant', seq, blocks: [{ type: 'text', text }, ...tools] });
const tool = (name, input) => ({ type: 'tool_use', id: 'x' + Math.random(), name, input });

test('files from tool steps, links in code and Markdown links; newest last', () => {
	const r = logRefs([
		asst(1, 'Edited `app/lib/x.mjs:12` and see [the notes](/home/user/notes.md).', [tool('Read', { file_path: '/tmp/a.png' }), tool('Edit', { file_path: '/tmp/b.js', old_string: 'a', new_string: 'b' })]),
		asst(2, 'Again /tmp/a.png is not code, but `/tmp/a.png` is.'),
	]);
	assert.deepEqual(r.files.map((f) => [f.path, f.how.join(','), f.seq]), [
		['app/lib/x.mjs:12', 'linked', 1], ['/home/user/notes.md', 'linked', 1], ['/tmp/b.js', 'edited', 1], ['/tmp/a.png', 'read,linked', 2]]);
});

test('web links: autolinks, Markdown links with their text; code blocks and build links are not counted', () => {
	const r = logRefs([asst(3, 'See https://example.com/a?b=1. and [docs](https://docs.example.org/x)\n\n```\nhttps://in.code/block\n```\n[open](' + PUBLIC_ORIGIN + '/#/board) `https://in.code/span`')]);
	assert.deepEqual(r.links.map((l) => [l.href, l.text]), [['https://example.com/a?b=1', ''], ['https://docs.example.org/x', 'docs']]);
});

test('pictures: a local one is a file, a remote one a link, an attached one a picture', () => {
	const r = logRefs([
		asst(4, '![shot](/tmp/shot.png) ![logo](https://ex.com/logo.png "t")'),
		{ t: 'user', seq: 5, text: 'look', images: ['/cache/abc%20d.png', 'https://not-ours/x.png'] },
	]);
	assert.deepEqual(r.files.map((f) => f.path), ['/tmp/shot.png']);
	assert.deepEqual(r.links.map((l) => [l.href, l.text]), [['https://ex.com/logo.png', 'logo']]);
	assert.deepEqual(r.pics, [{ src: '/cache/abc%20d.png', name: 'abc d.png', seq: 5 }]);
});

test('a link whose href DOMPurify would drop uses its text, as the page does', () => {
	const r = logRefs([asst(6, '[app/x.mjs:3](x.mjs:3) and [readme](README.md)')]);
	assert.deepEqual(r.files.map((f) => f.path), ['app/x.mjs:3', 'README.md']);
});

test('subagent steps, login and stand-in replies are left out', () => {
	const r = logRefs([
		{ t: 'assistant', seq: 7, parent: 'p1', blocks: [tool('Read', { file_path: '/tmp/sub.txt' })] },
		{ t: 'assistant', seq: 8, synthetic: true, blocks: [{ type: 'text', text: '`/tmp/synthetic.txt`' }] },
		{ t: 'plan', seq: 9, plan: 'Change `/home/user/plan.md`' },
	]);
	assert.deepEqual(r.files.map((f) => f.path), ['/home/user/plan.md']);
});

test('localRef matches the page on the usual shapes', () => {
	assert.equal(localRef('/home/user/x.py', { code: true }), '/home/user/x.py');
	assert.equal(localRef('example.com/page.html', { code: true }), null);
	assert.equal(localRef('pi-1:/etc/caddy/Caddyfile', { code: true }), 'pi-1:/etc/caddy/Caddyfile');
	assert.equal(localRef('https://x.y/z.html'), null);
	assert.equal(localRef('/srv/x.png'), null);
});

test('the same event objects are parsed once (cached per event)', () => {
	const evs = [asst(10, '`/tmp/one.txt`')];
	const a = logRefs(evs), b = logRefs(evs);
	assert.deepEqual(a, b);
});

test('review cases (2026-11-19): code inside a web link, a link around a remote picture, our own pictures, encoded hrefs, link text', () => {
	const r = logRefs([asst(11, 'See [`app/lib/x.mjs`](https://github.com/o/r/blob/main/app/lib/x.mjs) and [![p](https://r.example/p.png)](https://outer.example/l)\n\n![up](/uploads/s1/shot%201.png) [a &amp; b\n  c](https://x.example/café d)')]);
	assert.deepEqual(r.files.map((f) => f.path), []); // code inside a link is not a file mark on the page
	assert.deepEqual(r.links.map((l) => [l.href, l.text]), [
		['https://github.com/o/r/blob/main/app/lib/x.mjs', 'app/lib/x.mjs'], ['https://outer.example/l', 'p'], ['https://r.example/p.png', 'p'], ['https://x.example/caf%C3%A9', 'https://x.example/café']]); // as on the page: the shown text differs from the encoded href
	assert.deepEqual(r.pics.map((m) => [m.src, m.name]), [['/uploads/s1/shot%201.png', 'shot 1.png']]);
	const t = logRefs([asst(12, '[a &amp; b\n  c](https://x.example/q?a=1)')]);
	assert.deepEqual(t.links, [{ href: 'https://x.example/q?a=1', text: 'a & b c', seq: 12 }]);
});

test('a local picture inside a web link: the link is not listed, the picture is a file', () => {
	const r = logRefs([asst(13, '[![shot](/tmp/s.png)](https://example.com/page)')]);
	assert.deepEqual(r.files.map((f) => f.path), ['/tmp/s.png']);
	assert.deepEqual(r.links, []);
});

test('warmRefs parses ahead in slices and gives the same answer', async () => {
	const { warmRefs } = await import('../lib/refs.mjs');
	const evs = Array.from({ length: 400 }, (_, i) => asst(100 + i, `\`/tmp/f${i % 50}.txt\` https://e.example/${i}`));
	await warmRefs(evs, 50);
	const r = logRefs(evs);
	assert.equal(r.files.length, 50); assert.equal(r.links.length, 400);
});

test('second review: a data: picture inside a link hides the link; an /uploads/ picture with a space is keyed as marked writes it', () => {
	const r = logRefs([asst(14, '[![d](data:image/png;base64,AAAA)](https://example.com/x) ![u](</uploads/s1/a b.png>)')]);
	assert.deepEqual(r.links, []);
	assert.deepEqual(r.pics.map((m) => [m.src, m.name]), [['/uploads/s1/a%20b.png', 'a b.png']]);
});

test('paths with spaces (2026-12-09): in code, raw in a link or picture, %20 and <…>; command lines and prose stay text', () => {
	const files = (text) => logRefs([asst(Math.random(), text)]).files.map((f) => f.path);
	assert.deepEqual(files('`/mnt/x/Widget 12V Unit Review Phase 1 Report - Rev A0.pdf` `~/My Docs/a b.md:12` `/mnt/My Folder/` `/tmp/café.pdf`'),
		['/mnt/x/Widget 12V Unit Review Phase 1 Report - Rev A0.pdf', '~/My Docs/a b.md:12', '/mnt/My Folder/', '/tmp/café.pdf']);
	assert.deepEqual(files('[r](/mnt/a b/Widget Report (1).pdf) ![p](/tmp/a b.png) [p](/mnt/a%20b/x.pdf) [q](</mnt/c d/y.pdf>) [w](https://x.y/a b.pdf)'),
		['/mnt/a b/Widget Report (1).pdf', '/tmp/a b.png', '/mnt/a b/x.pdf', '/mnt/c d/y.pdf']);
	assert.deepEqual(files('[r](/mnt/a b/x.md#L3) **[s](/mnt/c d.pdf)** [t](/mnt/plain.pdf)'), ['/mnt/a b/x.md#L3', '/mnt/c d.pdf', '/mnt/plain.pdf']);
	assert.deepEqual(files('`/tmp/x.sh --flag out.txt` `/home/user/a.py arg.txt` `/tmp/a b /tmp/c.txt` `/tmp/foo bar` `/tmp/a | b.txt` `/tmp/a b.txt > /tmp/c` plain /mnt/a b.pdf prose [x](/srv/a b.pdf)'), []);
	assert.equal(localRef('/mnt/a b/x.pdf', { code: true }), '/mnt/a b/x.pdf');
	assert.equal(localRef('/mnt/a%20b/x.pdf'), '/mnt/a b/x.pdf');
});

test('the copies of the page patterns for paths with spaces match public/js/markdown.js', async () => {
	const { readFileSync } = await import('node:fs');
	const page = readFileSync(new URL('../public/js/markdown.js', import.meta.url), 'utf8'), ours = readFileSync(new URL('../lib/refs.mjs', import.meta.url), 'utf8');
	const lines = page.split('\n').filter((l) => /^export const (ABS_CODE_SP|SP_LINK) =|^\t(start|tokenizer)\(src\) \{.*SP_LINK/.test(l)).map((l) => l.replace(/^export /, ''));
	assert.equal(lines.length, 3);
	for (const l of lines) assert.ok(ours.includes(l), `lib/refs.mjs differs from the page: ${l.slice(0, 60)}`);
});

test('a Windows path written with a slash before the drive letter is that path', () => {
	assert.equal(localRef('/C:/Users/you/Documents/a%20b.md'), 'C:/Users/you/Documents/a b.md');
	assert.equal(localRef('/C:\\Users\\you\\x.txt'), 'C:\\Users\\you\\x.txt');
	assert.equal(localRef('/C:/Users/you/x.mjs:3', { code: true }), 'C:/Users/you/x.mjs:3');
	const r = logRefs([asst(9, 'See the [guide](</C:/Users/you/Documents/guide.md>).')]);
	assert.deepEqual(r.files.map((f) => f.path), ['C:/Users/you/Documents/guide.md']);
});
