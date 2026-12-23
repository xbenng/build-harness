// Screen readers (public/js/sr-say.js say + firstSentence, loaded by core.js announce; design guide §12): a finished reply is said as "Claude replied: <its first
// sentence>", as plain words. These check the sentence: Markdown marks, code and link targets are dropped, and a long one is cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstSentence, say } from '../public/js/sr-say.js';
import { announce } from '../public/js/core.js';

test('the first sentence only', () => {
	assert.equal(firstSentence('Done. The tests pass.\n\nMore here.'), 'Done.');
	assert.equal(firstSentence('Is it live? Yes.'), 'Is it live?');
	assert.equal(firstSentence('Version 3.5 is out. Next.'), 'Version 3.5 is out.');
	assert.equal(firstSentence('No full stop at all'), 'No full stop at all');
});
test('Markdown marks, code and link targets are dropped', () => {
	assert.equal(firstSentence('**Answer first:** it works. Rest.'), 'Answer first: it works.');
	assert.equal(firstSentence('## Result\n\nThe `deploy.sh` run passed.'), 'Result The deploy.sh run passed.');
	assert.equal(firstSentence('- **Fixed** the [viewer](https://example.com/x) bug. Then more.'), 'Fixed the viewer bug.');
	assert.equal(firstSentence('```js\nconst a = 1.\n```\nAfter the code. More.'), 'After the code.');
	assert.equal(firstSentence('my_file_name.md is kept. Next.'), 'my_file_name.md is kept.');
});
test('a comparison is prose, not a tag; a huge one-line reply is quick', () => {
	assert.equal(firstSentence('x < 5 and y > 3. ok'), 'x < 5 and y > 3.');
	assert.equal(firstSentence('A <b>bold</b> start. Next.'), 'A bold start.');
	for (const unit of ['< a ', '__a ', '[a ', '`a ', '**a ']) { const t0 = performance.now(); firstSentence(unit.repeat(30000)); assert.ok(performance.now() - t0 < 200, unit); }
});
test('a long sentence is cut to 160 characters', () => {
	const s = firstSentence('word '.repeat(80));
	assert.equal(s.length, 158);
	assert.ok(s.endsWith('…'));
});
test('empty or missing text says nothing, and announce() / say() without the page are no-ops', () => {
	assert.equal(firstSentence(''), '');
	assert.equal(firstSentence(null), '');
	assert.doesNotThrow(() => announce(''));
	assert.doesNotThrow(() => say({ reply: 'Done.' }));
});
