// /rename with no name: the transcript digest and the title clean-up (lib/autoname.mjs). No model calls: `ask` is stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turnOf, digest, cleanTitle, nameChat, summarizeChat, hasSeparator, withoutBoardNote, titleCase } from '../lib/autoname.mjs';

const user = (content, extra = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
const asst = (content) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } });

test('turnOf keeps his words and Claude\'s replies only', () => {
	assert.deepEqual(turnOf(user('fix the login page')), { who: 'Ben', text: 'fix the login page' });
	assert.deepEqual(turnOf(asst([{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }])), { who: 'Claude', text: 'Done.' });
	assert.equal(turnOf(asst([{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }])), null);
	assert.equal(turnOf(user([{ type: 'tool_result', tool_use_id: 'x', content: 'out' }])), null);
	assert.equal(turnOf(user('<command-name>/compact</command-name>')), null);
	assert.equal(turnOf(user('hello', { isMeta: true })), null);
	assert.equal(turnOf(user('summary', { isCompactSummary: true })), null);
	assert.equal(turnOf(user('x', { isSidechain: true })), null);
	assert.equal(turnOf(JSON.stringify({ type: 'custom-title', customTitle: 'x' })), null);
	assert.equal(turnOf('not json "message"'), null);
	const pic = user([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(2_000_000) } }, { type: 'text', text: 'fix this screen' }]);
	assert.deepEqual(turnOf(pic), { who: 'Ben', text: 'fix this screen' });
	assert.deepEqual(turnOf(user('look at this\n<system-reminder>secret stuff</system-reminder>\nAttached file: /tmp/a.png (PNG file; 3 KB)')), { who: 'Ben', text: 'look at this' });
});

test('digest fits a long chat into the budget, keeping start, middle and end', () => {
	const turns = Array.from({ length: 400 }, (_, i) => ({ who: i % 2 ? 'Claude' : 'Ben', text: `message ${i} ` + 'word '.repeat(200) }));
	const d = digest(turns, 24_000);
	assert.ok(d.length <= 26_000, `digest is ${d.length} chars`);
	assert.match(d, /^Ben: message 0 /);
	assert.match(d, /message 399 /);
	assert.match(d, /message 2\d\d /); // something from the middle
	assert.match(d, /messages left out/);
});

test('digest of a short chat keeps every message whole', () => {
	const turns = [{ who: 'Ben', text: 'a' }, { who: 'Claude', text: 'b' }, { who: 'Ben', text: 'c '.repeat(3000) }];
	const d = digest(turns, 24_000);
	assert.equal(d, `Ben: a\n\nClaude: b\n\nBen: ${'c '.repeat(3000)}`);
	assert.equal(digest([]), '');
});

test('nameChat leaves out the board\'s note after the thought', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'autoname-board-'));
	try {
		const f = path.join(dir, 's.jsonl');
		writeFileSync(f, [user("Improve the auto rename prompt\n\n(Their thought says \"merge\", which may ...)\n\n(From Ben's task board. Work in this folder only.\n- A question: ...)"), asst([{ type: 'text', text: 'On it.' }]), user('also the dashes'), asst([{ type: 'text', text: 'Done.' }])].join('\n') + '\n');
		let seen; await nameChat(f, { ask: async (p) => { seen = p; return 'Auto rename prompt'; } });
		assert.match(seen, /"""\nImprove the auto rename prompt\n"""/);
		assert.doesNotMatch(seen, /task board|Their thought says/);
		assert.equal(withoutBoardNote('just a thought'), 'just a thought');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('titleCase: words capitalized, short joining words lower case, names and acronyms as written', () => {
	assert.equal(titleCase('iPhone widgets for build'), 'iPhone Widgets for Build');
	assert.equal(titleCase('build frozen on the Mac?'), 'Build Frozen on the Mac?');
	assert.equal(titleCase('Northwind 400V pack proposals in HA'), 'Northwind 400V Pack Proposals in HA');
	assert.equal(titleCase('/rename auto-name'), '/rename Auto-Name');
	assert.equal(titleCase("today's calendar"), "Today's Calendar");
	assert.equal(titleCase('what to look for'), 'What to Look For');
	assert.equal(titleCase('bkxln8018 data ingest'), 'bkxln8018 Data Ingest');
	assert.equal(titleCase(''), '');
	assert.equal(titleCase('café menu'), 'Café Menu'); assert.equal(titleCase('don’t panic'), 'Don’t Panic'); assert.equal(titleCase('(draft) notes'), '(Draft) Notes');
	for (const x of ['A very long title that goes on and over the limit up', 'Something about the plan for the build as', 'Notes: the plan for the trip and']) assert.equal(cleanTitle(cleanTitle(x)), cleanTitle(x)); // stable
});

test('cleanTitle tidies what the model says', () => {
	assert.equal(cleanTitle('"Fix the build login page."'), 'Fix the Build Login Page');
	assert.equal(cleanTitle('Title: **Voice commands fallback**\nmore'), 'Voice Commands Fallback');
	assert.equal(cleanTitle('Chat title: Files pane with Ctrl+E shortcut'), 'Files Pane with Ctrl+E Shortcut');
	assert.equal(cleanTitle('**Title:** Board fixes'), 'Board Fixes');
	assert.equal(cleanTitle('\n\n  Sidebar swipe fixes  \n'), 'Sidebar Swipe Fixes');
	assert.equal(cleanTitle(''), null);
	// no "Topic: detail" or dash separators; times, URLs and hyphenated words stay
	assert.equal(cleanTitle('Approval cards: Haiku check'), 'Approval Cards Haiku Check');
	assert.equal(cleanTitle('Northwind - proposal'), 'Northwind Proposal');
	assert.equal(cleanTitle('Voice — echo fixes'), 'Voice Echo Fixes');
	assert.equal(cleanTitle('Board fixes:'), 'Board Fixes');
	assert.equal(cleanTitle('10:30 standup notes'), '10:30 Standup Notes');
	assert.equal(cleanTitle('Wi-Fi Setup on the Pi'), 'Wi-Fi Setup on the Pi');
	assert.equal(cleanTitle('Northwind proposal update and pricing review'), 'Northwind Proposal Update'); // no dangling "and"
	assert.equal(cleanTitle('Foo -'), 'Foo'); assert.equal(cleanTitle('- Foo'), 'Foo');
	assert.equal(hasSeparator('Rename: Haiku'), true); assert.equal(hasSeparator('Wi-Fi 10:30'), false);
	assert.ok(cleanTitle('word '.repeat(40)).length <= 80);
});

test('nameChat reads the whole transcript and renames from the model answer', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'autoname-'));
	try {
		const f = path.join(dir, 's.jsonl');
		writeFileSync(f, [user('can you look at the slash commands'), asst([{ type: 'text', text: 'Sure.' }]), '{"type":"last-prompt"}', user('now make /rename use haiku'), asst([{ type: 'text', text: 'Done, /rename now names the chat.' }])].join('\n') + '\n');
		let seen;
		const title = await nameChat(f, { current: 'Old name', ask: async (prompt, o) => { seen = { prompt, o }; return '"Slash rename with Haiku."'; } });
		assert.equal(title, 'Slash Rename with Haiku');
		assert.match(seen.prompt, /Its current title \(a first guess[^)]*\): Old name/);
		assert.match(seen.prompt, /How the chat started \(Ben's first message\):\n"""\ncan you look at the slash commands\n"""/);
		assert.match(seen.prompt, /Claude: Done, \/rename now names the chat\./);
		assert.match(seen.prompt, /\(4 messages, condensed, first message left out\)/);
		assert.equal(seen.o.model, process.env.RENAME_MODEL || 'haiku');
		await assert.rejects(nameChat(f, { ask: async () => '   ' }), /did not suggest/);
		// the topic check: KEEP (or the same title) renames nothing; a real change of topic gives the new title
		const said = []; const chk = (a, current = 'Slash rename') => nameChat(f, { current, keep: true, ask: async (p) => { said.push(p); return a; } });
		assert.equal(await chk('KEEP'), null);
		assert.match(said[0], /Its current title: Slash rename\nKeep that title unless/);
		assert.equal(await chk('**KEEP**.'), null);
		assert.equal(await chk('slash rename'), null);
		assert.equal(await chk('KEEP - Slash rename tool'), null);
		assert.equal(await chk('The topic is still the slash rename work, so the title fits'), null); // prose, not a title
		assert.equal(await chk('Keep'), null); assert.equal(await chk('keep: same topic'), null);
		assert.equal(await chk('Keep notes sync'), 'Keep Notes Sync'); assert.equal(await chk('Keep-alive monitor'), 'Keep-alive Monitor'); // a real title starting with Keep
		assert.equal(await chk('Voice commands'), 'Voice Commands');
		// a current title with a colon breaks the rules: no KEEP offered, a new title is asked for
		assert.equal(await chk('Slash rename with Haiku', 'Rename: Haiku'), 'Slash Rename with Haiku');
		assert.doesNotMatch(said.at(-1), /KEEP/);
		writeFileSync(f, asst([{ type: 'text', text: 'hi' }]) + '\n');
		await assert.rejects(nameChat(f, { ask: async () => 'x' }), /nothing in this chat/);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('summarizeChat sends the condensed chat with its title and focus, and tidies the answer', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'autosum-'));
	try {
		const f = path.join(dir, 's.jsonl');
		writeFileSync(f, [user('add a summary tool to buildctl'), asst([{ type: 'text', text: 'Added get_chat_summary.' }, { type: 'tool_use', name: 'Bash', input: { command: 'secret-cmd' } }])].join('\n') + '\n');
		let seen;
		const r = await summarizeChat(f, { title: 'Summary tool', focus: 'is it merged?', ask: async (prompt, o) => { seen = { prompt, o }; return '**Summary:** Ben asked for a tool; it was added.\n'; } });
		assert.equal(r.summary, 'Ben asked for a tool; it was added.');
		assert.equal(r.messages, 2);
		assert.match(seen.prompt, /The chat's title: Summary tool/);
		assert.match(seen.prompt, /Ben: add a summary tool to buildctl/);
		assert.match(seen.prompt, /Focus the summary on this: is it merged\?/);
		assert.doesNotMatch(seen.prompt, /secret-cmd/);
		assert.match(seen.o.system, /summarize/i);
		assert.equal(seen.o.what, 'Summarizing');
		assert.equal((await summarizeChat(f, { ask: async () => '## Summary\nAll done.' })).summary, 'All done.');
		const plain = await summarizeChat(f, { ask: async (prompt) => { seen = prompt; return 'x'; } });
		assert.equal(plain.summary, 'x');
		assert.doesNotMatch(seen, /Focus the summary|chat's title/);
		await assert.rejects(summarizeChat(f, { ask: async () => '  ' }), /no summary/);
		writeFileSync(f, '{"type":"last-prompt"}\n');
		await assert.rejects(summarizeChat(f, { ask: async () => 'x' }), (e) => e.status === 409);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
