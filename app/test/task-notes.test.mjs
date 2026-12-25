// The task board, follow-up and job notes and the extra instructions are editable (issue #148): with nothing edited the text sent is
// the same as before word for word; the status lines the board parses are always sent. `node --test app/test/task-notes.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
const { USER_NAME, USER_S, cap } = await import('../lib/site.mjs');
const { boardNote, followNote, jobNote, extra, NOTE_SEGMENTS, NOTES } = await import('../lib/task-notes.mjs');
const { dispatchNote, closes } = await import('../lib/board.mjs');
const { Prompts, BUILTIN, sharedNotesAt } = await import('../lib/prompts.mjs');
const { FIELDS } = await import('../lib/projects-file.mjs');

// the note as lib/board.mjs wrote it before it could be edited (copied unchanged)
const ASK_WAIT = `${cap(USER_NAME)} may well be following this chat: when something is unclear or their input would change the result, ask with a question card instead of guessing, and do that part only after they answer. Start on what is clear meanwhile.`;
const NO_NOTIFY = ` Do not run \`notify\` or notify ${USER_NAME} any other way: the board tells them when you finish.`;
function legacyNote(proj = {}, { ok = false } = {}) {
	const ship = proj?.ship, steps = typeof ship === 'string' && ship ? ` Project steps: ${ship}` : '';
	const code = ship
		? `test your work properly. Once the tests pass, ${USER_NAME} has approved that you merge it into the main branch and deploy it yourself, without waiting for their review; if the tests fail or you could not test it, do not merge or deploy: stop and say why. Last line: "Merged and deployed: <branch> into <main branch>, live <commit>", "Merged, not deployed: <reason>" or "Not merged: <reason>".${steps}`
		: proj?.merge === false
			? `do not merge: stop when the work is ready for their review. Last line: "Not merged: ready for review" or "Not merged: <reason>".`
			: 'when its tests or checks pass, merge your branch into the repository\'s main branch yourself (main or master, locally), then remove your worktree. Leave it unmerged if the checkout holding the main branch has uncommitted changes, if there are conflicts you cannot resolve with confidence, or if the checks fail. Never rewrite history, never force anything. Last line: "Merged: <branch> into <main branch>" or "Not merged: <reason>".';
	const out = `${ship ? 'Apart from deploying tested work as above, do' : 'Do'} not push, deploy, send, post, publish, buy, book, pay for or delete anything outside this machine${ok ? ` beyond what the thought itself explicitly asks for, which they have approved` : `; if the thought asks for that, prepare it and ask them with a question card before that step`}.`;
	return `(From ${USER_S} task board. Work in this folder only. Work out what they are asking for:
- A question: answer it directly and briefly without changing any files or settings. Last line: "Answered: <the answer in one line>".
- A change to code in a git repository: work on a new branch or worktree, never on the checked-out branch; ${code}
- Anything else (research, writing, planning, organising, admin): put the result in a file in this folder (or in your reply when it is short) and give its full path (absolute or ~/) in your final message, above the status line. If this folder is a git repository, never leave files in its checked-out branch: commit them on a branch or worktree of their own. Ask them with a question card before deleting, moving or overwriting any of their own files. Last line: "Done: <one line on what you did or produced>" or "Not done: <reason>".
${out} ${ASK_WAIT}${NO_NOTIFY} End with a short summary of what you did; the very last line of your final message must be one of the status lines above, as plain text: the board moves the card by that line.)`;
}
const FOLLOW_UP = `(From ${USER_S} task board, sent to this chat because it is on the same topic as the work earlier in it. Where the note below says to work on a new branch: if this continues or corrects the change you made earlier and that branch or worktree is still there and not merged, carry on in it; if it is a separate change, or the earlier branch was merged or removed, start a fresh branch from the current main branch.)`;

const PROJS = [{}, { merge: false }, { ship: true }, { ship: 'Run x.' }, { merge: true, ship: false }, null, undefined];
test('nothing edited: every variant of the board note is the same as before', () => {
	for (const p of PROJS) for (const ok of [false, true]) {
		assert.equal(boardNote(p ?? {}, { ok }), legacyNote(p ?? {}, { ok }), JSON.stringify({ p, ok }));
		assert.equal(dispatchNote(p ?? {}, { ok }), legacyNote(p ?? {}, { ok }));
	}
});
test('nothing edited: the follow-up and job notes are the same as before', () => {
	assert.equal(followNote(), FOLLOW_UP);
	assert.equal(jobNote('nightly'), `(Scheduled job "nightly" from build's Jobs panel; nobody is watching this chat live. Do the task, then end with a one-line summary of the outcome.)`);
	assert.equal(extra(undefined, 'minutes-extra'), ''); assert.equal(extra(undefined, 'router-extra'), '');
});
const blank = () => '';
test('every editable part emptied: the status lines and the opening words are still sent', () => {
	for (const p of [{}, { merge: false }, { ship: true }]) {
		const t = boardNote(p, { seg: blank });
		assert.ok(t.startsWith(`(From ${USER_S} task board.`), t);
		assert.match(t, /Last line: "Answered: <the answer in one line>"/); assert.match(t, /Last line: "Done: <one line on what you did or produced>" or "Not done: <reason>"/);
		assert.match(t, p.ship ? /"Merged and deployed: <branch> into <main branch>, live <commit>"/ : p.merge === false ? /"Not merged: ready for review"/ : /"Merged: <branch> into <main branch>"/);
		assert.match(t, /Do not run `notify`/); assert.match(t, /the board moves the card by that line\.\)$/);
		assert.doesNotMatch(t, /push, deploy, send/); // the outside-this-machine rule is editable, so it can be removed too
		assert.doesNotMatch(t, /  /);
	}
	assert.equal(followNote({ seg: blank }), `(From ${USER_S} task board, sent to this chat because it is on the same topic as the work earlier in it.)`);
	assert.equal(jobNote('j', { seg: blank }), `(Scheduled job "j" from build's Jobs panel;)`);
});
test('an edited part is sent as written, in its place', () => {
	const seg = (id) => ({ 'board-code': 'A code change: use gt and open a draft PR;', 'board-merge': 'never merge it yourself.', 'board-out': 'Ask before anything leaves this machine.' }[id] ?? NOTE_SEGMENTS[id].text);
	const t = boardNote({}, { seg });
	assert.match(t, /\n- A code change: use gt and open a draft PR; never merge it yourself\. Last line: "Merged: /);
	assert.match(t, /\nAsk before anything leaves this machine\. /);
	assert.match(boardNote({}, { seg, ok: true }), /Ask before anything leaves this machine\. What the thought itself explicitly asks for is approved\./);
	assert.match(boardNote({ ship: true }, { seg }), /^- A code change: use gt and open a draft PR; test your work properly/m); // ship uses its own line
	assert.match(followNote({ seg: (id) => (id === 'board-follow' ? 'Stay on the stack.' : '') }), /same topic as the work earlier in it\. Stay on the stack\.\)$/);
	assert.match(extra((id) => (id === 'minutes-extra' ? ' Use British spelling. ' : ''), 'minutes-extra'), /^\n\nExtra instructions from .+\nUse British spelling\.$/);
});
test('a project\'s own instructions follow the general parts and say they win', () => {
	const t = boardNote({ instructions: 'Leave changes uncommitted for review.' });
	const lines = t.split('\n');
	assert.equal(lines[4], 'Instructions for tasks in this project (where they differ from this note, they win): Leave changes uncommitted for review.');
	assert.ok(lines[3].startsWith('- Anything else')); assert.ok(lines[5].startsWith('Do not push'));
	assert.equal(boardNote({ instructions: '  ' }), legacyNote({}));
	assert.equal(FIELDS.instructions(' a\r\nb '), 'a\nb'); assert.equal(FIELDS.instructions(''), null);
	assert.throws(() => FIELDS.instructions('x'.repeat(3001)), /3000/); assert.throws(() => FIELDS.instructions(3), /text/);
});
test('the status line a chat ends with still closes the card', () => {
	const card = { reviewNeeds: 'merged' };
	assert.ok(closes(card, 'Merged: feat/x into main'));
});

test('note segments: saved, reset and shown apart from the chat prompts', () => {
	const D = mkdtempSync(path.join(os.tmpdir(), 'task-notes-'));
	try {
		const P = new Prompts(D);
		assert.ok(!P.segmentIds().some((id) => Object.hasOwn(NOTE_SEGMENTS, id)), 'not offered to chat kinds');
		assert.equal(P.compose('chat'), BUILTIN.phone.text);
		const v = P.view(); assert.deepEqual(v.notes.map((n) => n.id), NOTES.map((n) => n.id));
		const board = v.notes.find((n) => n.id === 'board');
		assert.ok(board.parts.some((x) => x.locked?.includes('"Answered: <the answer in one line>"')));
		assert.ok(board.parts.some((x) => x.aside && /risky word/.test(x.locked)), 'the risky-word check is shown, not hidden');
		const r = P.putSegment({ id: 'board-merge', text: 'leave it for review.' });
		assert.equal(P.segment('board-merge').text, 'leave it for review.'); assert.equal(P.segment('board-merge').edited, true);
		assert.equal(r.notes.find((n) => n.id === 'board').parts.find((x) => x.seg === 'board-merge').builtinText, NOTE_SEGMENTS['board-merge'].text);
		P.putSegment({ id: 'router-extra', text: 'Prefer the build project.' }); assert.equal(new Prompts(D).segment('router-extra').text, 'Prefer the build project.');
		P.putSegment({ id: 'board-merge', reset: true }); assert.equal(P.segment('board-merge').edited, false);
		assert.throws(() => P.putSegment({ id: 'job', remove: true }), /cannot be removed/);
		assert.throws(() => P.putKind({ kind: 'chat', segments: ['phone', 'board-merge'] }), /cannot go into a chat prompt/);
	} finally { rmSync(D, { recursive: true, force: true }); }
});
test('the Concierge names the shared notes file only where it is linked', () => {
	const t0 = BUILTIN.concierge.text;
	try {
		sharedNotesAt(null); assert.doesNotMatch(BUILTIN.concierge.text, /claude-shared|machine-wide rules/); assert.match(BUILTIN.concierge.text, /memory folder of the project it is about\)\./);
		sharedNotesAt('~/notes/CLAUDE.md'); assert.match(BUILTIN.concierge.text, /machine-wide rules go in the shared notes ~\/notes\/CLAUDE\.md\)\./);
	} finally { BUILTIN.concierge.text = t0; }
});
