// The sidebar's preview line is plain text (public/js/inline-md.js), and tailText's cut keeps a link whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plainLine } from '../public/js/inline-md.js';
import { tailText, cutLine, hasWords } from '../lib/transcripts.mjs';

test('plainLine: links and pictures become their label', () => {
	for (const [src, want] of [
		['[Outage report](</srv/files/outage report (final)/index.html>)', 'Outage report'],
		['See [the notes](/srv/my notes/a.md) and [site](https://example.com/a_(b)?x=1 "Title").', 'See the notes and site.'],
		['![chart](/tmp/a.png) attached', 'chart attached'],
		['![](/tmp/a.png)', 'image'], // no label: still not an empty line
		['[`run.sh`](/srv/run.sh) is **ready**', 'run.sh is ready'],
		['**[Report](https://example.com)**: done', 'Report: done'],
		['[Report [v2]](https://example.com)', 'Report [v2]'],
		['[Report](</srv/a very long path that was cut', 'Report'], // stored before the server dropped targets first
		['[Report](https://example.com/cut', 'Report'],
	]) assert.equal(plainLine(src), want, src);
});
test('plainLine: bold, italic, strikethrough and code lose their markers', () => {
	assert.equal(plainLine('Uploaded as **build 26**, *next* is ***both***, __b__ and _i_'), 'Uploaded as build 26, next is both, b and i');
	assert.equal(plainLine('**bold with *italic* inside** and ~~old~~ new'), 'bold with italic inside and old new');
	assert.equal(plainLine('**Merged:** `my-branch` into **`main`**'), 'Merged: my-branch into main');
	assert.equal(plainLine('saved in `daily/2026'), 'saved in daily/2026'); // a code span the length cut in half
});
test('plainLine: what only looks like Markdown stays', () => {
	for (const s of ['snake_case_name in *.js and *.ts', 'Checked 2 * 3 * 4 in /srv/my_dir/__init__.py', 'https://example.com/a_b_c/_d_', 'rev "A1 [B2_C3 (X)]"', 'list[0](x) and handlers[name](req, res)', 'text [see](then more words', 'see [1] (page 3)', 'run <dir> then <name>', '~5 to ~10 ms', '']) assert.equal(plainLine(s), s);
	assert.equal(plainLine('`__init__` and `[x](y)` and `*.js`'), '__init__ and [x](y) and *.js'); // inside code nothing is a marker
	assert.equal(plainLine('I typed ` and [a link](/x) then `code`').replace(/\s+/g, ' '), 'I typed and [a link](/x) then code'); // a stray backtick loses no word and glues none
	assert.equal(plainLine(null), '');
});
test('tailText: a link stays whole and only its label counts, so a long target neither is cut nor hides the words after it', () => {
	const target = '/srv/' + 'long-folder/'.repeat(40) + 'index.html', link = `[Outage report](<${target}>)`;
	const got = tailText(`Intro\n\n${link} is ready: the line was down 3 h`);
	assert.equal(got, `${link} is ready: the line was down 3 h`); // the board's result card and a job's summary still have the link
	assert.equal(plainLine(got), 'Outage report is ready: the line was down 3 h');
	assert.equal(tailText('Use `[x](y)` and **this**'), 'Use `[x](y)` and **this**');
	assert.equal(plainLine(cutLine(`${link} ${'x'.repeat(300)}`, 220)).length, 220);
	assert.equal(cutLine(`ab [${'c'.repeat(300)}](/x)`, 10), 'ab ccccccc'); // the cut falls in the label: no half link
	assert.equal(cutLine(`[big](/${'y'.repeat(2000)}) after`, 20), 'big after');
	assert.equal(cutLine(`[big](/${'y'.repeat(5000)}) after`, 20), 'big');
	assert.equal(cutLine('x'.repeat(30) + ' [a](/b)', 10), 'x'.repeat(10));
});
test('plainLine: HTML tags go, placeholders and code keep theirs', () => {
	for (const [src, want] of [
		['<details><summary>Where it stands</summary>', 'Where it stands'],
		['<b>Done</b>: H<sub>2</sub>O is <a href="https://example.com">here</a>.', 'Done: H2O is here.'],
		['one<br>two<br/>three', 'one two three'],
		['ready<!-- a note --> now', 'ready  now'],
		['tags like `</details>` go', 'tags like </details> go'],
		['run it with <dir> and <port>, Vec<String>, a < b > c', 'run it with <dir> and <port>, Vec<String>, a < b > c'],
		['Map<i, V> or Box<S>, write to <a@example.com>', 'Map<i, V> or Box<S>, write to <a@example.com>'],
		['</details>', ''],
	]) assert.equal(plainLine(src), want, src);
});
test('tailText: a closing fold and lines of only tags are not the last line', () => {
	const fold = '<details><summary>Sources</summary>\n\n- [One](https://example.com/1)\n- [Two](https://example.com/2)\n\n</details>';
	assert.equal(tailText(`Intro\n\n**Automatic or by hand?** By hand is free.\n\n${fold}`), '**Automatic or by hand?** By hand is free.');
	assert.equal(tailText(`Merged: a into b\n\n${fold}\n\n${fold}\n</div>\n<br>\n`), 'Merged: a into b'); // two folds and loose tags
	assert.equal(tailText(`Top\n<details>\n${fold}\nmore\n</details>`), 'Top'); // a fold in a fold
	assert.equal(tailText(`${fold}\n\nDone: all of it`), 'Done: all of it'); // words after the fold win
	assert.equal(plainLine(tailText(fold)), 'Two'); // nothing but the fold: its last line
	assert.equal(tailText('Before\nAll 12 pass. <details><summary>log</summary>ok</details>'), 'All 12 pass.'); // words on the fold's own line
	assert.equal(tailText('Intro\nWrap it in `<details>`.\nThe point.\n<details>\nThe `</details>` closes it\n</details>'), 'The point.'); // tags in code do not count
	assert.equal(tailText('The end\n- <br>\n> </div>'), 'The end');
	assert.equal(tailText('The end\n</details>'), 'The end'); // closes nothing
	assert.equal(tailText('Ends with `</details>`'), 'Ends with `</details>`');
	assert.equal(tailText('<b>Done</b>: 3 files'), '<b>Done</b>: 3 files'); // the board draws the same text: its tags are the page's to drop
	assert.deepEqual(['</details>', '---', '', undefined, 'x', '<b>x</b>', '<dir> is missing'].map(hasWords), [false, false, false, false, true, true, true]);
});
test('no input makes it slow', () => {
	const t0 = performance.now();
	for (const s of ['[', '[a[', '[a](', '(', '`', '*', '_ ', ' *a', '~~a', '[a](b(', '![', '**a ', '<!--', '<a ', '</details>', '<details', '<']) { const long = s.repeat(Math.ceil(4220 / s.length)); plainLine(cutLine(long, 220)); plainLine(long); tailText(long); tailText(`${s}\n`.repeat(5000)); }
	assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`);
});
