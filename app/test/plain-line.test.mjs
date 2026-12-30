// The sidebar's preview line is plain text (public/js/inline-md.js), and tailText's cut keeps a link whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plainLine } from '../public/js/inline-md.js';
import { tailText, cutLine } from '../lib/transcripts.mjs';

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
test('no input makes it slow', () => {
	const t0 = performance.now();
	for (const s of ['[', '[a[', '[a](', '(', '`', '*', '_ ', ' *a', '~~a', '[a](b(', '![', '**a ']) { const long = s.repeat(Math.ceil(4220 / s.length)); plainLine(cutLine(long, 220)); plainLine(long); }
	assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`);
});
