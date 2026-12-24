// Board pushes are held, dropped when read or moved on, and combined: `node --test app/test/board-push.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
process.env.ACCOUNTS = 'personal:'; process.env.APP_LINKS = '0'; delete process.env.BOARD_NOTIFY;
const { Board, reviewNeeds, inRepo } = await import('../lib/board.mjs');

const D = mkdtempSync(path.join(os.tmpdir(), 'board-push-'));
const metas = {}, views = new Map();
const chat = { views, working: () => 0, store: { upsertSession(id, m) { Object.assign(metas[id] ||= {}, m); }, session: (id) => metas[id] }, view: async () => null };
const board = new Board({ chat, dataDir: D, projects: () => [{ name: 'Home', path: '/h' }], origin: 'https://b' });
await board.load();
board.save = () => {}; // no file writes needed
const sent = []; board.send = (args) => sent.push(args);
test.after(() => { clearTimeout(board.pushTimer); rmSync(D, { recursive: true, force: true }); });
const t0 = Date.now() - 60_000;
const card = (id, extra = {}) => { const c = { id, title: 'T' + id, col: 'doing', kind: 'task', session: 's' + id, dispatchedAt: t0, newChat: true, proposal: {}, ...extra }; board.data.cards.push(c); return c; };
const live = (state, tasks = []) => ({ live: { state: () => state, tasks: new Map(tasks.map((t, i) => [String(i), t])) }, queued: [] });
const reset = () => { sent.length = 0; board.pushes = []; clearTimeout(board.pushTimer); board.pushTimer = null; board.data.cards = []; };

test('one finished card: one push to its chat, after the hold', () => {
	reset(); const c = card('a'); metas.sa = { lastResultAt: Date.now(), preview: 'Merged: x into master', seenAt: t0 };
	board.sync(); assert.equal(c.col, 'done'); assert.equal(sent.length, 0, 'held, not sent at once');
	board.flushPushes(); assert.equal(sent.length, 1); assert.equal(sent[0][1], 'Home: Ta'); assert.match(sent[0][3], /#\/s\/sa$/); assert.equal(sent[0][4], 'Merged'); assert.ok(!sent[0].includes('--tags')); assert.doesNotMatch(sent[0][4], /into master/);
});
test('a chat he read meanwhile is not pushed', () => {
	reset(); card('b', { kind: 'question' }); metas.sb = { lastResultAt: Date.now(), preview: 'the answer', seenAt: t0 };
	board.sync(); metas.sb.seenAt = Date.now() + 1; board.flushPushes(); assert.equal(sent.length, 0);
});
test('several cards: one combined push opening the board', () => {
	reset(); for (const id of ['c', 'd', 'e']) { card(id); metas['s' + id] = { lastResultAt: Date.now(), preview: 'Not merged: tests fail', seenAt: t0 }; }
	board.sync(); board.flushPushes(); assert.equal(sent.length, 1); assert.equal(sent[0][1], 'Board: 3 not merged'); assert.equal(sent[0][3], 'https://b/#/board'); assert.equal(sent[0][4].split('\n').length, 3); assert.match(sent[0][4], /^Tc \(Home\): Not merged: tests fail$/m);
});
test('a turn that left a background job running keeps the card in Doing, no push', () => {
	reset(); const c = card('f'); metas.sf = { lastResultAt: Date.now(), preview: 'started the build in the background', seenAt: t0 }; views.set('sf', live('idle', [{ background: true }]));
	board.sync(); assert.equal(c.col, 'doing'); board.flushPushes(); assert.equal(sent.length, 0);
	views.set('sf', live('idle')); metas.sf.preview = 'Merged: f into master'; metas.sf.lastResultAt = Date.now() + 1;
	board.sync(); assert.equal(c.col, 'done'); board.flushPushes(); assert.equal(sent.length, 1); assert.equal(sent[0][4].split('\n')[0], 'Merged');
});
test('Ready for review then Merged within the hold: only Merged goes out', () => {
	reset(); const c = card('g'); metas.sg = { lastResultAt: Date.now(), preview: 'Not merged: waiting', seenAt: t0 };
	board.sync(); assert.equal(c.col, 'review'); views.delete('sg');
	metas.sg.lastResultAt = Date.now() + 5; metas.sg.preview = 'Merged: g into master'; c.finishedAt = Date.now();
	metas.sg.lastResultAt = c.finishedAt + 1; board.sync(); assert.equal(c.col, 'done');
	board.flushPushes(); assert.equal(sent.length, 1); assert.equal(sent[0][1], 'Home: Tg'); assert.equal(sent[0][4], 'Merged');
});
test('an answered question: the board never archives its chat, read or not', () => {
	reset(); const c = card('q', { kind: 'question', proposal: { target: 'new' } }); metas.sq = { lastResultAt: Date.now(), preview: 'the answer', seenAt: t0, lastUserAt: t0 };
	board.sync(); assert.equal(c.col, 'done'); assert.ok(!metas.sq.archived); assert.ok(!c.archiveWhenRead);
	metas.sq.seenAt = metas.sq.lastResultAt + 1; board.sync(); assert.ok(!metas.sq.archived, 'read: still not archived');
	const d = card('r', { kind: 'question', col: 'done', archiveWhenRead: true, proposal: { target: 'new' } }); metas.sr = { lastResultAt: t0, seenAt: Date.now() };
	board.sync(); assert.ok(!metas.sr.archived && !d.archiveWhenRead, 'a flag left by the old auto-archive is dropped, the chat stays');
});
test('dispatch notes tell the chat not to notify him itself', async () => {
	reset(); const texts = []; chat.create = async ({ cwd }) => ({ id: 'n' + texts.length, cwd }); chat.message = async (v, { text }) => texts.push(text);
	for (const kind of ['task', 'question']) { const c = { id: 'k' + kind, title: 't', col: 'inbox', proposal: { kind, project: '/h', target: 'new', account: 'personal', brief: 'x' } }; board.data.cards.push(c); await board.dispatch(c); }
	for (const t of texts) assert.match(t, /Do not run `notify`/);
});

const { pushText, replyLines } = await import('../lib/board.mjs');
const REPLY = `## Summary
Board pushes now name the **project** and task, and say what the chat did.

- \`notify()\` builds the text from the final reply
| a | b |
|---|---|
\`\`\`
code that is skipped
\`\`\`
Tested with node --test.

Merged and deployed: descriptive-notifications into master, live 1a2b3c4d5e`;
test('a deployed task: project + task in the title, outcome and gist in the body, no emoji', () => {
	const m = pushText({ title: 'Clearer notifications', kind: 'task', proposal: { projectName: 'build-harness' } }, REPLY);
	assert.equal(m.title, 'build-harness: Clearer notifications');
	const [first, gist] = m.body.split('\n');
	assert.equal(first, 'Live now');
	assert.match(gist, /^Board pushes now name the project and task/); assert.doesNotMatch(gist, /Summary|code that|\|/);
});
test('not merged: the reason leads; a question: the answer is the body', () => {
	const f = pushText({ title: 'X', kind: 'task', project: '/w/dltrades' }, 'Tried it.\n\nNot merged: tests fail on CI');
	assert.equal(f.title, 'dltrades: X'); assert.match(f.body, /^Not merged: tests fail on CI\nTried it\.$/);
	const q = pushText({ title: 'Disk free?', kind: 'question' }, 'About **120 GB** free on /srv/data.');
	assert.equal(q.title, 'Home: Disk free?'); assert.equal(q.body, 'Answered\nAbout 120 GB free on /srv/data.');
	assert.equal(pushText({ title: 'Y', kind: 'task' }, 'Done, have a look.').body, 'Ready for review\nDone, have a look.');
	assert.equal(replyLines('a\n**Merged:** b into master').status, 'Merged: b into master');
});
test('the push reads the full final reply from the chat, not just its last line', () => {
	reset(); const c = card('h', { proposal: { projectName: 'dltrades' } }); metas.sh = { lastResultAt: Date.now(), preview: 'Merged: h into master', seenAt: t0 };
	views.set('sh', { ...live('idle'), events: [{ t: 'user', text: 'go' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Made the order book refresh every second.\n\nMerged: h into master' }] }] });
	board.sync(); board.flushPushes(); views.delete('sh');
	assert.equal(sent[0][1], 'dltrades: Th'); assert.equal(sent[0][4], 'Merged\nMade the order book refresh every second.');
});

test('a combined push says what each merged card did, not "merged x into y"', () => {
	reset();
	const replies = { i: 'Search is now on Ctrl+F and forgives typos. It is merged into master.\n\nMerged and deployed: search-fuzzy into master, live 3782a13',
		j: 'The file viewer finds relative paths again.\n\nMerged: fileview-fallback into master', k: 'Tried.\n\nNot merged: tests fail' };
	for (const id of 'ijk') { card(id, { title: 'Task ' + id, proposal: { projectName: 'build-harness' } }); metas['s' + id] = { lastResultAt: Date.now(), preview: replies[id].split('\n').at(-1), seenAt: t0 }; views.set('s' + id, { ...live('idle'), events: [{ t: 'assistant', blocks: [{ type: 'text', text: replies[id] }] }] }); }
	board.sync(); board.flushPushes(); for (const id of 'ijk') views.delete('s' + id);
	assert.equal(sent[0][1], 'Board: 2 merged, 1 not merged');
	assert.deepEqual(sent[0][4].split('\n'), ['Task i (build-harness): Live now. Search is now on Ctrl+F and forgives typos.', 'Task j (build-harness): Merged. The file viewer finds relative paths again.', 'Task k (build-harness): Not merged: tests fail']);
	assert.doesNotMatch(sent[0][4], /into master|3782a13/);
});

test('no emoji anywhere in a push', () => {
	for (const [kind, reply] of [['question', 'Yes.'], ['task', 'Did it.\n\nMerged and deployed: b into master, live abc1234'], ['task', 'x\n\nMerged: b into master'], ['task', 'x\n\nNot merged: no'], ['task', 'x']]) {
		const m = pushText({ title: 'T', kind }, reply); assert.doesNotMatch(m.title + m.body + m.line, /\p{Extended_Pictographic}/u);
	}
});
test('under the test runner the real sender never runs notify', () => {
	const b = new Board({ chat, dataDir: D, projects: () => [], origin: 'https://b' });
	assert.ok(process.env.NODE_TEST_CONTEXT); assert.equal(b.send(['-t', 'x', 'y']), undefined);
});

// architecture review 2026-11-25 (board-dispatch-3, -4)
test('a card entering Needs you on a question card queues one held push with the question; reading the chat drops it', () => {
	reset(); const c = card('g'); const now = Date.now();
	chat.openAsks = (id) => (id === 'sg' ? 1 : 0);
	metas.sg = { seenAt: t0, asks: { q: { state: 'open', at: now, questions: [{ question: 'Which approach?' }] } } };
	board.sync(); assert.equal(c.col, 'need'); assert.equal(sent.length, 0);
	board.flushPushes(); assert.equal(sent.length, 1); assert.equal(sent[0][1], 'Home: Tg'); assert.equal(sent[0][4], 'Needs you: Which approach?');
	sent.length = 0; const c2 = card('h'); chat.openAsks = (id) => (id === 'sh' ? 1 : 0);
	metas.sh = { seenAt: t0, asks: { q: { state: 'open', at: now, questions: [{ question: 'x?' }] } } };
	board.sync(); metas.sh.seenAt = now + 5; board.flushPushes(); assert.equal(sent.length, 0);
	delete chat.openAsks;
});
test('a Review card is closed only by its matching closer, never by Answered', () => {
	reset(); const c = card('i', { col: 'review', finishedAt: t0 + 1000, reviewNeeds: 'merged' }); const d = card('j', { col: 'review', finishedAt: t0 + 1000, reviewNeeds: 'done' });
	metas.si = { lastResultAt: Date.now(), preview: 'Answered: it is fine' }; metas.sj = { lastResultAt: Date.now(), preview: 'Merged: x into master' };
	board.sync(); assert.equal(c.col, 'review'); assert.equal(d.col, 'review');
	metas.si.preview = 'Merged: z into master'; metas.sj.preview = 'Done: ok'; metas.si.lastResultAt = metas.sj.lastResultAt = Date.now() + 1;
	board.sync(); assert.equal(c.col, 'done'); assert.equal(d.col, 'done');
});
test('a card put in Review by "Not merged" remembers what closes it', () => {
	reset(); const c = card('k'); metas.sk = { lastResultAt: Date.now(), preview: 'Not merged: tests fail', seenAt: t0 };
	board.sync(); assert.equal(c.col, 'review'); assert.equal(c.reviewNeeds, 'merged');
});
test('what a Review card waits for follows the task\'s kind: a non-code task still closes on a later "Done:"', () => {
	// old typed cards keep the rule they were started with
	assert.equal(reviewNeeds({ work: 'other' }, 'here is what I found'), 'done');
	assert.equal(reviewNeeds({ work: 'code' }, 'Not done: blocked'), 'merged');
	// the line says which family it is
	assert.equal(reviewNeeds({}, 'Not done: no access'), 'done');
	for (const l of ['Not merged: tests fail', 'Merged, not deployed: health check', '**Merged:** x into master']) assert.equal(reviewNeeds({ repo: false }, l), 'merged', l);
	// no status line: by the folder
	assert.equal(reviewNeeds({ repo: false }, 'here is the draft'), 'done');
	assert.equal(reviewNeeds({ repo: true }, 'here is the draft'), 'merged');
	assert.equal(reviewNeeds({}, 'here is the draft'), 'any');
	reset();
	const a = card('m', { kind: undefined, repo: false }); metas.sm = { lastResultAt: Date.now(), preview: 'I drafted the letter, see letter.md', seenAt: t0 };
	const b = card('n', { kind: undefined, repo: true }); metas.sn = { lastResultAt: Date.now(), preview: 'I looked at it, see notes.md', seenAt: t0 };
	const u = card('o', { kind: undefined }); metas.so = { lastResultAt: Date.now(), preview: 'see notes.md', seenAt: t0 };
	board.sync(); for (const x of [a, b, u]) assert.equal(x.col, 'review');
	assert.equal(a.reviewNeeds, 'done'); assert.equal(b.reviewNeeds, 'merged'); assert.equal(u.reviewNeeds, 'any');
	for (const id of ['sm', 'sn', 'so']) { metas[id].preview = 'Answered: yes'; metas[id].lastResultAt = Date.now() + 1; }
	board.sync(); for (const x of [a, b, u]) assert.equal(x.col, 'review', 'Answered never closes a Review card');
	for (const id of ['sm', 'sn', 'so']) { metas[id].preview = 'Done: letter sent to the folder'; metas[id].lastResultAt = Date.now() + 2; }
	board.sync(); assert.equal(a.col, 'done', 'outside a repository Done: closes it, as before'); assert.equal(b.col, 'review', 'code work in a repository needs Merged:'); assert.equal(u.col, 'done');
	metas.sn.preview = 'Merged: fix into master'; metas.sn.lastResultAt = Date.now() + 3;
	board.sync(); assert.equal(b.col, 'done');
});
test('inRepo: a .git folder or worktree file in the folder or a parent; nothing = false', async () => {
	const R = mkdtempSync(path.join(os.tmpdir(), 'board-repo-'));
	try {
		mkdirSync(path.join(R, 'plain/sub'), { recursive: true }); mkdirSync(path.join(R, 'repo/.git'), { recursive: true }); mkdirSync(path.join(R, 'repo/a/b'), { recursive: true });
		mkdirSync(path.join(R, 'wt/x'), { recursive: true }); writeFileSync(path.join(R, 'wt/.git'), 'gitdir: /elsewhere\n');
		assert.equal(await inRepo(path.join(R, 'plain/sub')), false);
		assert.equal(await inRepo(path.join(R, 'repo')), true);
		assert.equal(await inRepo(path.join(R, 'repo/a/b')), true);
		assert.equal(await inRepo(path.join(R, 'wt/x')), true);
		assert.equal(await inRepo(''), null);
	} finally { rmSync(R, { recursive: true, force: true }); }
});
test('dispatch notes whether its chat\'s folder is in a git repository, beside the start (the card is in Doing at once)', async () => {
	const R = mkdtempSync(path.join(os.tmpdir(), 'board-disp-'));
	try {
		mkdirSync(path.join(R, 'repo/.git'), { recursive: true }); mkdirSync(path.join(R, 'plain')); mkdirSync(path.join(R, 'data-a')); mkdirSync(path.join(R, 'data-b'));
		for (const [folder, want, data] of [[path.join(R, 'plain'), false, 'data-a'], [path.join(R, 'repo'), true, 'data-b']]) {
			const chat2 = { list: async () => [], views: new Map(), working: () => 0, usage: async () => null, store: { session: () => null, upsertSession: () => {} },
				create: async ({ cwd, account }) => ({ id: '0000000a-0000-4000-8000-00000000000' + (want ? 1 : 2), cwd, account, queued: [], status: () => ({}) }), message: async () => {} };
			const b = new Board({ chat: chat2, dataDir: path.join(R, data), projects: () => [{ name: 'Home', path: folder }] }); b.save = () => {};
			b.triage = async (text) => ({ kind: 'task', account: 'personal', project: null, target: 'new', brief: text, title: 't', by: 'rules', projectName: 'Home', auto: true });
			const c = await b.add({ text: 'write up the notes' });
			for (let i = 0; i < 50 && b.card(c.id).col !== 'doing'; i++) await new Promise((r) => setTimeout(r, 10));
			assert.equal(b.card(c.id).col, 'doing');
			for (let i = 0; i < 100 && b.card(c.id).repo === undefined; i++) await new Promise((r) => setTimeout(r, 10));
			assert.equal(b.card(c.id).repo, want, folder);
		}
	} finally { rmSync(R, { recursive: true, force: true }); }
});
