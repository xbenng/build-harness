// node --test test/speech-split.test.mjs: conversation mode's spoken and shown parts (public/js/speech-split.js), the words they become
// (lib/speech-text.mjs), the record of what was spoken (lib/voice-spoken.mjs) and the heard notes built on it (lib/voice-heard.mjs).
// The corpus (test/fixtures/speech-corpus.json, 72 real-style replies, one per failure mode found in two weeks of conversation-mode
// transcripts on 2026-12-13) holds each reply's expected spoken sentences, shown-only text and how the split was found. To change an
// expectation on purpose, edit the fixture by hand and say why in the commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitReply, SpeechSplit, questions } from '../public/js/speech-split.js';
import { forSpeech, asSentence, lexicon, parseLexicon, cardinal, ordinal, fileName, detailsForSpeech, setLexicon } from '../lib/speech-text.mjs';
import { SpokenLog } from '../lib/voice-spoken.mjs';
import { heardSaid, heardReport, heardRef, heardMissed, markHeard, takeHeardNote } from '../lib/voice-heard.mjs';
import { matchCommand } from '../lib/voice-grammar.mjs';
import { Sentences } from '../lib/voice.mjs';

const corpus = JSON.parse(fs.readFileSync(new URL('./fixtures/speech-corpus.json', import.meta.url), 'utf8'));
const words = (r) => [...r.spoken, ...r.rescue].map((x) => asSentence(forSpeech(x))).filter((x) => /[\p{L}\p{N}]/u.test(x));
const shown = (r) => r.segs.filter((x) => x.kind === 'aside').map((x) => x.text.trim()).filter(Boolean).join('\n\n');
// a small seeded random, so a failing chunking can be reproduced
const rand = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

test('the corpus has at least 60 replies, every failure mode named', () => {
	assert.ok(corpus.length >= 60, `${corpus.length} cases`);
	for (const k of ['divider', 'fallback', 'tags', 'plain']) assert.ok(corpus.some((c) => c.how === k), k);
});

for (const c of corpus) {
	test(`corpus: ${c.name}`, () => {
		const r = splitReply(c.text);
		assert.equal(r.how, c.how, 'how the split was found');
		assert.deepEqual(words(r), c.spoken, 'spoken');
		assert.equal(shown(r), c.shown, 'shown only');
		// streamed in random pieces (1 to 9 characters, five ways), the same sentences come out and the same parts are shown
		for (let seed = 1; seed <= 5; seed++) {
			const next = rand(seed * 7919), said = [];
			const s = new SpeechSplit((md) => said.push(asSentence(forSpeech(md)))); s.first = false;
			for (let i = 0; i < c.text.length;) { const n = seed === 1 ? 1 : 1 + Math.floor(next() * 9); s.push(c.text.slice(i, i + n)); i += n; }
			const e = s.end();
			assert.deepEqual(said.filter((x) => /[\p{L}\p{N}]/u.test(x)), c.spoken, `streamed (seed ${seed})`);
			assert.equal(shown(e), c.shown, `streamed shown (seed ${seed})`);
		}
	});
}

test('nothing shown only is ever spoken, and no path or link reaches the ear', () => {
	for (const c of corpus) for (const s of c.spoken) {
		assert.doesNotMatch(s, /https?:|\/mnt\/|~\/|`|\*\*|\|/, `${c.name}: ${s}`);
		assert.doesNotMatch(s, /\d/, `${c.name}: digits left for the synthesizer: ${s}`);
	}
});

test('lib/voice.mjs Sentences: the live path gives the same words, and a block reports its split', () => {
	const c = corpus.find((x) => x.name === 'divider-list-after'), out = [];
	const s = new Sentences((t, info) => out.push([t, info.rescue])); s.first = false;
	for (const ch of c.text) s.push(ch);
	const r = s.flush();
	assert.deepEqual(out.map((x) => x[0]), c.spoken);
	assert.equal(r.how, 'divider');
	// the fallback's own words are marked as build's
	const f = [], s2 = new Sentences((t, info) => f.push(info.rescue)); s2.push(corpus.find((x) => x.name === 'fallback-long-list').text); s2.flush();
	assert.deepEqual(f, [false, true, true]);
});

test('numbers, dates, money and ids in words', () => {
	assert.equal(cardinal('1050000'), 'one million fifty thousand');
	assert.equal(cardinal('0'), 'zero');
	assert.equal(ordinal('22'), 'twenty-second');
	assert.equal(ordinal('11'), 'eleventh');
	assert.equal(forSpeech('From 12/30–1/2.'), 'From December thirtieth to January second.');
	assert.equal(forSpeech('It costs $1.'), 'It costs one dollar.');
	assert.equal(forSpeech('1 V and 2 V'), 'one volt and two volts');
	assert.equal(forSpeech('Half is 1/2 and 3/4 of it'), 'Half is a half and three quarters of it');
	assert.equal(forSpeech('In 1905 and in 2000'), 'In nineteen oh five and in two thousand');
	assert.equal(forSpeech('The 7-cell coupon'), 'The seven cell coupon');
	assert.equal(forSpeech('-5 °C'), 'minus five degrees Celsius');
	assert.equal(forSpeech('IP 10.1.0.142'), 'I P ten point one point zero point one hundred forty-two');
});

test('file names, not paths', () => {
	assert.equal(fileName('/mnt/x/Q3 Report.pdf'), 'Q3 Report');
	assert.equal(fileName('pages/build-guide/index.html'), 'build guide');
	assert.equal(fileName('~/'), 'your home folder');
	assert.equal(fileName('app/lib/voice.mjs:120'), 'voice');
	assert.equal(fileName('CANAPE-API-NOTES.md'), 'canape API notes');
});

test('the lexicon: his words win, the text form parses, and its words are not read again', () => {
	const lex = lexicon(parseLexicon('Acme = Akmee\n# a note\nbad line\nzorvex = Zor-vex\nCat6A = Cat six A'));
	assert.equal(forSpeech('Acme and Zorvex use Cat6A.', lex), 'Akmee and Zor-vex use Cat six A.');
	assert.equal(forSpeech('acme', lex), 'acme', 'a capitalised word matches exactly');
	assert.equal(forSpeech('Use Cat6A.', lexicon()), 'Use Cat six A.', 'built in: no "six amps"');
	assert.deepEqual(parseLexicon('a = b\n = x\nk=v'), { a: 'b', k: 'v' });
	setLexicon({ Quillon: 'Quill-on' }); try { assert.equal(forSpeech('Quillon'), 'Quill-on'); } finally { setLexicon({}); }
});

test('questions left in a part that is not spoken are still asked', () => {
	assert.deepEqual(questions('Some notes.\n\nShould I send it at $39.99? Or wait?'), ['Should I send it at $39.99?', 'Or wait?']);
	assert.deepEqual(questions('- is the LED lit?\n- is it 5 V?'), ['There are 2 questions for you in the chat.']);
	assert.deepEqual(questions('Open https://x.y/a?b=1 for it.'), []);
});

test('details read on request: lists item by item, a table row by row, code named', () => {
	const t = detailsForSpeech('| Name | Cost |\n|---|---|\n| Pack | $1,200 |\n\n- `/mnt/a/report.md`\n\n```\nls\n```');
	assert.equal(t, 'Pack, Cost: one thousand two hundred dollars. report. There is a code block here.');
});

test('the spoken record: first record per block wins, the latest cut, unknown chats empty', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoken-')), log = new SpokenLog({ dir }), id = '00000000-0000-4000-8000-000000000001';
	try {
		await log.add(id, { uuid: 'u1', block: 0, s: [{ n: 1, text: 'One.' }, { n: 2, text: 'The rest is in the chat.', rescue: true }], how: 'fallback' });
		await log.add(id, { uuid: 'u1', block: 0, s: [{ n: 9, text: 'Other listener.' }], how: 'plain' });
		await log.cut(id, { uuid: 'u1', block: 0, i: 1, k: 2, why: 'they started talking over it' });
		const { items } = await log.read(id);
		assert.equal(items.length, 1);
		assert.deepEqual(items[0].s, ['One.', 'The rest is in the chat.']);
		assert.deepEqual(items[0].rescue, [1]);
		assert.deepEqual(items[0].cut, { i: 1, k: 2, why: 'they started talking over it' });
		assert.deepEqual(await log.read('not-an-id'), { items: [] });
		assert.deepEqual(await log.read('00000000-0000-4000-8000-000000000002'), { items: [] });
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('heard notes quote the words not heard exactly, ask a missed question again, and record the cut against the reply', () => {
	const sp = { heard: true }, v = { speakers: new Set([sp]) }, cuts = [];
	v.spokenCut = (c) => cuts.push(c);
	const T0 = Date.now() - 20_000;
	const n1 = heardSaid(v, sp, 'The pool is at seventy-two percent.'), n2 = heardSaid(v, sp, 'Should I start the scrub tonight?');
	heardRef(v, new Map([[n1, { uuid: 'u', block: 0, i: 0 }], [n2, { uuid: 'u', block: 0, i: 1 }]]));
	heardReport(v, { plays: [{ n: n1, in: T0 - Date.now(), dur: 2000 }, { n: n2, in: T0 + 2100 - Date.now(), dur: 2000 }] });
	heardReport(v, { cut: 'barge' }, T0 + 2600);
	assert.deepEqual(heardMissed(v, T0 + 3000), ['I start the scrub tonight?']); // a quarter of the sentence played: its first word heard
	const note = takeHeardNote(v, { now: T0 + 3000 });
	assert.match(note, /Not heard, as spoken: "I start the scrub tonight\?"/);
	assert.match(note, /The part not heard asked: "I start the scrub tonight\?"; ask that again first/);
	assert.deepEqual(cuts, [{ uuid: 'u', block: 0, i: 1, k: 1, why: 'they started talking over it' }]);
	// said again on request: nothing left to note
	heardSaid(v, sp, 'Another reply.'); markHeard(v); assert.equal(takeHeardNote(v), null);
});

test('spoken commands: what did I miss, read me the details; read it out loud stays "read that again"', () => {
	for (const t of ['what did i miss', 'say the rest', 'tell me the rest of that']) assert.equal(matchCommand(t)?.name, 'rest', t);
	for (const t of ['read me the details', 'read that out', 'read out the details', "read what's on the screen"]) assert.equal(matchCommand(t)?.name, 'details', t);
	assert.equal(matchCommand('read it out loud')?.name, 'reread');
});

// review findings, 2026-12-13
test('reading on request has no fallback and adds no words; build\'s own words can be held for the turn\'s end', () => {
	const text = 'Intro here, all good.\n## Heading\n- a\n- b\n- c\n- d\n- e\n- f\n`/mnt/x/notes.md`';
	const read = []; const r = new Sentences((t) => read.push(t), { fallback: false }); r.push(text); r.flush();
	assert.deepEqual(read, ['Intro here, all good.', 'Heading.', 'a.', 'b.', 'c.', 'd.', 'e.', 'f.', 'notes.']);
	const live = [], s = new Sentences((t) => live.push(t), { hold: true }); s.push(text); s.flush();
	assert.deepEqual(live, ['Intro here, all good.']);
	assert.deepEqual(s.held, ['The rest is in the chat.']);
});

test('streamed with a chunk of only spaces at a line start, the line rules still apply', () => {
	for (const [chunks, how, said] of [
		[['Answer here, fine.\n', '  ', '---\nhidden part\n'], 'divider', ['Answer here, fine.']],
		[['Run it.\n', ' ', '```\nrm -rf x\n```\nAfter that, done.\n'], 'plain', ['Run it.', 'After that, done.']],
	]) {
		const out = [], s = new SpeechSplit((m) => out.push(asSentence(forSpeech(m)))); s.first = false;
		for (const c of chunks) s.push(c);
		assert.equal(s.end().how, how); assert.deepEqual(out, said);
	}
});

test('words the review caught', () => {
	const cases = { 'the 1990s': 'the nineteen nineties', "the '80s": 'the eighties', 'wait 30s': 'wait thirty seconds', 'rated 9/10': 'rated nine out of ten', '7/10 tests': 'seven out of ten tests',
		'due 2/9': 'due February ninth', 'Room 12 B': 'Room twelve B', 'at 5 A.M.': 'at five a m', '4 V-shaped': 'four V-shaped', 'an 8-bit bus': 'an eight bit bus',
		'see README.md': 'see readme', 'in src/lib/voice.mjs:42': 'in voice', 'ratio 16:9': 'ratio sixteen to nine', 'y=3': 'y equals three', 'Wait... what?': 'Wait… what?' };
	for (const [k, v] of Object.entries(cases)) assert.equal(forSpeech(k), v, k);
});

test('a question under a heading in the part not spoken is still asked', () => {
	assert.deepEqual(splitReply('Hi.\n## Heading\nbody text. Shall I go on?').rescue, ['The rest is in the chat.', 'Shall I go on?']);
});

test('a cut noted before its block ended is recorded once the block is known; build\'s later words append to the record', async () => {
	const sp = { heard: true }, v = { speakers: new Set([sp]) }, cuts = []; v.spokenCut = (c) => cuts.push(c);
	const T0 = Date.now() - 10_000, n = heardSaid(v, sp, 'One two three four.');
	heardReport(v, { plays: [{ n, in: T0 - Date.now(), dur: 2000 }] }); heardReport(v, { cut: 'barge' }, T0 + 1000);
	assert.ok(takeHeardNote(v, { now: T0 + 1500 }));
	assert.deepEqual(cuts, []);
	heardRef(v, new Map([[n, { uuid: 'u', block: 0, i: 0 }]]));
	assert.deepEqual(cuts, [{ uuid: 'u', block: 0, i: 0, k: 2, why: 'they started talking over it' }]);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoken-')), log = new SpokenLog({ dir }), id = '00000000-0000-4000-8000-000000000003';
	try {
		await log.add(id, { uuid: 'u', s: [{ text: 'Short version.' }] });
		await log.more(id, { uuid: 'u', s: [{ text: 'The rest is in the chat.', rescue: true }] }); await log.more(id, { uuid: 'u', s: [{ text: 'again' }] });
		await log.more(id, { uuid: 'w', s: [{ text: 'The details are in the chat.', rescue: true }] });
		const { items } = await log.read(id);
		assert.deepEqual(items.map((x) => [x.uuid, x.s, x.rescue]), [['u', ['Short version.', 'The rest is in the chat.'], [1]], ['w', ['The details are in the chat.'], [0]]]);
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the page asks for records only when a reply really uses the structure', async () => {
	const { looksSplit } = await import('../public/js/speech-split.js');
	assert.equal(looksSplit('a\n---\nb'), true); assert.equal(looksSplit('<display>x</display>'), true);
	for (const t of ['--- a/file.js\n+++ b/file.js', 'x\n```\n---\n```', 'a | b\n--- | ---', 'see `<display>`']) assert.equal(looksSplit(t), false, t);
});

// second review, 2026-12-13
test('dates stay dates before a word; only a score or a count of things is "out of"; lexicon words that look like files', () => {
	const cases = { 'On 12/11 Ben said yes.': 'On December eleventh Ben said yes.', 'Shipped 12/10 with fixes.': 'Shipped December tenth with fixes.', 'Meeting 12/14 Monday.': 'Meeting December fourteenth Monday.',
		'7/10 tests passed': 'seven out of ten tests passed', 'Use Node.js for it.': 'Use Node J S for it.', 'sha256 and ec2': 'S H A two hundred fifty-six and E C two' };
	for (const [k, v] of Object.entries(cases)) assert.equal(forSpeech(k), v, k);
});

test('a cut logged before its block\'s record (a pending cut) still reaches the record', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoken-')), log = new SpokenLog({ dir }), id = '00000000-0000-4000-8000-000000000004';
	try {
		await log.cut(id, { uuid: 'u', block: 0, i: 0, k: 1, why: 'they stopped it' });
		await log.add(id, { uuid: 'u', s: [{ text: 'One two.' }] });
		assert.deepEqual((await log.read(id)).items[0].cut, { i: 0, k: 1, why: 'they stopped it' });
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
