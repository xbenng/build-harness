// The big-desktop drawing (public/desktop/big-view.js): the size of the visible canvas and where an update lands on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BIG, shownSize, place } from '../public/desktop/big-view.js';

test('the visible canvas is the size the screen shows, never more than the desktop, capped on touch', () => {
	const w = 4222, h = 3176; assert.ok(w * h > BIG);
	const ipad = shownSize(w, h, 834 / w, 2, true);
	assert.deepEqual(ipad, { w: 1668, h: 1255 }); // 2 MP instead of 13.4
	assert.deepEqual(shownSize(w, h, 1, 2, false), { w, h }, 'a computer showing it 1:1 keeps every pixel');
	const cap = shownSize(w, h, 1, 2, true); assert.ok(cap.w * cap.h <= 6_010_000);
	assert.deepEqual(shownSize(w, h, 0, 2, false), { w, h }, 'no scale yet');
});

test('an update lands where it belongs, with its neighbours around it', () => {
	const v = { kx: 0.5, ky: 0.5, ox: 0, oy: 0, cw: 2111, ch: 1588, sw: 4222, sh: 3176 };
	const p = place({ l: 100, t: 200, r: 110, b: 220 }, v);
	assert.deepEqual(p.clip, [49, 99, 7, 12]);
	assert.deepEqual(p.dst, [p.src[0] / 2, p.src[1] / 2, p.src[2] / 2, p.src[3] / 2]);
	assert.ok(p.src[0] < 98 && p.src[0] + p.src[2] > 112, 'drawn from a little more than it covers');
	const all = place({ l: 0, t: 0, r: 4222, b: 3176 }, v);
	assert.deepEqual(all, { clip: [0, 0, 2111, 1588], src: [0, 0, 4222, 3176], dst: [0, 0, 2111, 1588] });
});

test('a zoomed view takes only the part in view; an update outside it draws nothing', () => {
	const v = { kx: 2, ky: 2, ox: 1000, oy: 500, cw: 1600, ch: 1200, sw: 4222, sh: 3176 };
	assert.equal(place({ l: 0, t: 0, r: 900, b: 400 }, v), null);
	assert.equal(place({ l: 1900, t: 500, r: 1950, b: 600 }, v), null);
	const p = place({ l: 0, t: 0, r: 4222, b: 3176 }, v);
	assert.deepEqual(p.clip, [0, 0, 1600, 1200]);
	assert.deepEqual(p.src, [998, 498, 804, 604]);
	assert.deepEqual(p.dst, [-4, -4, 1608, 1208]);
});
