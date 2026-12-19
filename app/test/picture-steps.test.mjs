// the pure parts of stepping through a chat's pictures (public/js/picture-steps.js): the list, the steps and the swipe's decision
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL('../public/js/' + f, import.meta.url), 'utf8');
globalThis.__ps = { kindOf: (p) => (/\.(png|jpe?g)$/i.test(p) ? 'picture' : /\.pdf$/.test(p) ? 'pdf' : null), along: (main, cross, min, ratio) => main > min && main > Math.abs(cross) * ratio };
const src = read('picture-steps.js').replace(/import (\{[^}]*\}) from '\/js\/[^']*';/g, 'const $1 = globalThis.__ps;');
const { bare, inOrder, isPicture, stepTo, findAt, swiped } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const link = (fp) => ({ dataset: { fp } }), inl = (p) => ({ _fp: p }), attached = (href) => ({ dataset: {}, matches: () => true, getAttribute: () => href });
test('the list: previews, links and attached pictures in the order shown, one entry per file, pictures only', () => {
	const els = [attached('/uploads/a.png'), link('/w/notes.md'), inl('/w/b.jpg'), link('/w/r.pdf'), link('/w/b.jpg:3'), link('/w/c.PNG'), { dataset: {} }];
	assert.deepEqual(inOrder(els, isPicture).map((x) => x.p), ['/uploads/a.png', '/w/b.jpg', '/w/c.PNG']); assert.deepEqual(inOrder([], isPicture), []);
});
test('the element clicked stands for its file, in the file\'s first place', () => {
	const first = link('/w/b.jpg'), again = link('/w/b.jpg'), l = inOrder([first, link('/w/c.png'), again], isPicture, again);
	assert.deepEqual(l.map((x) => x.p), ['/w/b.jpg', '/w/c.png']); assert.equal(l[0].el, again);
});
test('a step stops at both ends and goes nowhere from outside the list', () => {
	assert.deepEqual([stepTo(0, 1, 3), stepTo(1, 1, 3), stepTo(2, 1, 3), stepTo(0, -1, 3), stepTo(-1, 1, 3), stepTo(0, 1, 1)], [1, 2, -1, -1, -1, -1]);
});
test('a picture is found by the path in the chat, with a line or not, or by the full path the server gave it', () => {
	const items = [{ p: 'out/a.png', real: '/w/out/a.png' }, { p: '/w/b.png' }];
	assert.deepEqual([findAt(items, 'out/a.png'), findAt(items, '/w/out/a.png'), findAt(items, '/w/b.png:1'), findAt(items, '/w/z.png')], [0, 0, 1, -1]); assert.equal(bare('/w/b.png#L4'), '/w/b.png');
});
test('a swipe: left is next, right is previous; short, slow or slanted is none; a quick flick counts', () => {
	assert.deepEqual([swiped(-80, 5, 0), swiped(80, 5, 0), swiped(-40, 5, 0), swiped(-80, 70, 0), swiped(-40, 5, -0.8), swiped(-40, 5, 0.8)], [1, -1, 0, 0, 1, 0]);
});
