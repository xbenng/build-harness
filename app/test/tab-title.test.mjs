// tabTitle() (public/js/core.js): the browser tab / window / Safari tab-list name of a chat is its name, then its project, with no
// repeated project, no Home, no markdown marks and no half word left by a cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabTitle, pageTitle, TAB_MAX } from '../public/js/core.js';

test('the name, then the project', () => {
	assert.equal(tabTitle('Smooth transcript glide animation', 'build-harness'), 'Smooth transcript glide animation · build-harness');
	assert.equal(tabTitle('Fix the deploy script', 'Scratch'), 'Fix the deploy script · Scratch');
});
test('Home and a missing project are left out', () => {
	assert.equal(tabTitle('Check installed RAM', 'Home'), 'Check installed RAM');
	assert.equal(tabTitle('Check installed RAM', ''), 'Check installed RAM');
	assert.equal(tabTitle('Check installed RAM', null), 'Check installed RAM');
});
test('a name that already says the project does not repeat it', () => {
	assert.equal(tabTitle('Clean up build harness tab titles', 'build-harness'), 'Clean up build harness tab titles');
	assert.equal(tabTitle('maple_agent: retrain', 'maple-agent'), 'maple_agent: retrain');
	assert.equal(tabTitle('Robinhood agent check', 'robinhood-agent'), 'Robinhood agent check');
	assert.equal(tabTitle('Build a map', 'map-tools'), 'Build a map · map-tools', 'a word of the project alone is not the project');
	assert.equal(tabTitle('Notes on harness', 'build-harness'), 'Notes on harness · build-harness');
});
test('no name is a new session', () => {
	assert.equal(tabTitle('', 'build-harness'), 'New chat · build-harness');
	assert.equal(tabTitle(null, 'Home'), 'New chat');
	assert.equal(tabTitle('  \n\n ', ''), 'New chat');
});
test('a first prompt standing in as a name: its first line, without markdown, cut at a word', () => {
	const t = tabTitle('Clean up the tab titles for build harness. Read the current title logic, and make titles short\n\n(From Ben\'s task board…', 'build-harness');
	assert.equal(t, 'Clean up the tab titles for build harness. Read the current title logic, and…');
	assert.ok(t.length <= TAB_MAX);
	assert.equal(tabTitle('# **Fix** the `deploy` script', 'x'), 'Fix the deploy script · x');
	assert.equal(tabTitle('> - 1. quoted list item', ''), 'quoted list item');
	assert.equal(tabTitle('Supercalifragilisticexpialidocious-and-a-very-long-single-token-name-that-never-ends', '').length, TAB_MAX);
});
test('a name cut by its source loses the half word and the open bracket', () => {
	assert.equal(tabTitle('sec-audit: nas-host No full upgrade for 74 days (last 2026-09-', 'Home'), 'sec-audit: nas-host No full upgrade for 74 days');
	assert.equal(tabTitle('Notes…', 'maple-agent'), 'Notes · maple-agent');
	assert.equal(tabTitle('Disk use (srv100)', ''), 'Disk use (srv100)', 'a closed bracket stays');
	assert.equal(tabTitle('sec-audit: srv100 / 94% full', 'Home'), 'sec-audit: srv100 / 94% full');
});
test('only real list and heading marks are taken off the front', () => {
	assert.equal(tabTitle('-5 degrees tonight?', ''), '-5 degrees tonight?');
	assert.equal(tabTitle('#hashtag ideas', ''), '#hashtag ideas');
	assert.equal(tabTitle('## Plan', ''), 'Plan');
});
test('a name that is only marks or a cut is a new session', () => {
	for (const n of ['#', '1.', '-', '**', '…', '(', '...']) assert.equal(tabTitle(n, 'x'), 'New chat · x', n);
});
test('two chats whose names differ only at the end stay apart (Ben\'s Northwind pair, 2026-12-03)', () => {
	const a = tabTitle('Draft Northwind datacenter battery rack system requirements', 'northwind'), b = tabTitle('Draft Northwind datacenter battery rack system requirements (branch 2)', 'northwind');
	assert.equal(b, 'Draft Northwind datacenter battery rack system requirements (branch 2)');
	assert.notEqual(a, b);
});
test('every view that is not a chat says what it is', () => {
	for (const [hash, want] of [['#/board', 'Board · Build'], ['#/jobs', 'Jobs · Build'], ['#/projects', 'Projects · Build'], ['#/term', 'Terminal · Build'], ['#/viz', 'Agents · Build'],
		['#/desk', 'Desktop · Build'], ['#/desk/201', 'Desktop 201 · Build'], ['#/desk/t-winbox0118', 'winbox0118 · Desktop'],
		['#/meetings', 'Meetings · Build'], ['#/meetings/0a1b2c3d', 'Meetings · Build'], ['#/view?p=%2Fsrv%2Fdata%2Fx%2Fmy_dir%2F__init__.py', '__init__.py · Build'],
		['#/view?p=%2Fhome%2Fuser%2Fnotes.md%3A12-20', 'notes.md · Build']]) assert.equal(pageTitle(hash), want, hash);
	assert.equal(pageTitle('#/meetings/0a1b2c3d', 'Weekly sync · Meeting'), 'Weekly sync · Meeting', 'the meetings page names the meeting');
	for (const hash of ['#/', '', '#/s/40bc97d7-4bbf-4e34-aa89-80521d988d9a', '#/new-chat', '#/desk/12345', '#/desk/foo']) assert.equal(pageTitle(hash), null, hash);
});
