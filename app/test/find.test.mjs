// node --test app/test/find.test.mjs: the Quick thought search (lib/find.mjs ranking and guess, lib/search.mjs "most"/"norm" options,
// lib/outbox.mjs send-with-Undo). Throwaway transcripts and files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { Index } from '../lib/search.mjs';
import { fuseChats, guessTarget, matchProjects, cleanSnip, stateOf, PRIOR } from '../lib/find.mjs';
import { Outbox } from '../lib/outbox.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'build-find-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const U = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } });
const A = (t) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
const file = (name, lines) => { const p = path.join(dir, name + '.jsonl'); writeFileSync(p, lines.join('\n') + '\n'); return p; };
const filler = (n) => Array.from({ length: n }, (_, i) => A(`unrelated chatter number ${i} about lunch plans and weather and ${'padding '.repeat(40)}`));

test('index: "most" keeps a chat that has most of the words; the default still needs every word', async () => {
	const rows = [
		{ id: 'o', title: 'Doc outline pane width', project: 'build', account: 'personal', firstPrompt: 'outline', last: 5, file: file('o', [U('make the outline panel resizable'), A('The grip drags the pane on iPhone too.')]) },
		{ id: 'x', title: 'Trip', project: 'Home', account: 'personal', firstPrompt: 'trip', last: 6, file: file('x', [U('flights to Lisbon')]) },
	];
	const ix = new Index(path.join(dir, 'c1')); ix.sync(rows); await ix.idle();
	const q = 'make the outline pane wider on iPhone';
	assert.equal(ix.search(rows, q).hits.length, 0, 'every word: nothing has "wider"');
	const r = ix.search(rows, q, { most: true });
	assert.deepEqual(r.hits.map((h) => h.id), ['o']);
	assert.ok(r.hits[0].found >= 3 && r.hits[0].of >= 5, JSON.stringify(r.hits[0]));
	assert.equal(r.hits[0].why & 1, 1, 'found in the title');
	assert.equal(ix.search(rows, 'lisbon pane', { most: true }).hits.length, 0, 'two words: both still needed');
});

test('index: "norm" lets a short chat on the topic beat a huge chat that mentions the words somewhere', async () => {
	const rows = [
		{ id: 'big', title: 'Concierge', project: 'Home', account: 'personal', firstPrompt: 'hello', last: 9, file: file('big', [...filler(1500), U('the light switch in the hall'), ...filler(300)]) },
		{ id: 'small', title: 'Hall lighting', project: 'Home', account: 'personal', firstPrompt: 'smart switch', last: 2, file: file('small', [U('which smart switch for the light in the hall'), A('A Lutron switch works.')]) },
	];
	const ix = new Index(path.join(dir, 'c2')); ix.sync(rows); await ix.idle();
	const plain = ix.search(rows, 'switch light').hits.map((h) => h.id), normed = ix.search(rows, 'switch light', { norm: true }).hits.map((h) => h.id);
	assert.equal(normed[0], 'small', `norm: ${normed} (plain: ${plain})`);
	const b = ix.search(rows, 'switch light', { norm: true }).hits.find((h) => h.id === 'big'), p = ix.search(rows, 'switch light').hits.find((h) => h.id === 'big');
	assert.ok(b.score < p.score, 'the long chat scores less with norm');
});

const row = (o) => ({ id: o.id, title: o.title || o.id, project: o.project || 'build', account: o.account || 'personal', cwd: o.cwd || '/w/build', state: 'asleep', last: 1, origin: 'build', ...o });

test('fuse: words and meaning in one list; waiting and working first; archived lower; why and snippets', () => {
	const rows = [row({ id: 'a' }), row({ id: 'b', state: 'requires_action' }), row({ id: 'c', archivedRow: true }), row({ id: 'd', job: 'nightly' }), row({ id: 'e', state: 'running' })];
	const words = [{ id: 'a', why: 1 }, { id: 'c', why: 1 }, { id: 'b', why: 4, snip: { text: 'see the outline grip', at: 8, len: 7 } }, { id: 'd', why: 4 }];
	const meaning = [{ id: 'e', score: 0.7, snip: 'about resizing panels' }, { id: 'a', score: 0.66 }, { id: 'f:/x.md', score: 0.9 }];
	const out = fuseChats({ rows, words, meaning });
	// a (both indexes) first; e (meaning's best, working) and b (words' third, waiting) close; the job run and the archived chat last
	assert.deepEqual(out.map((c) => c.id), ['a', 'e', 'b', 'd', 'c'], JSON.stringify(out.map((c) => [c.id, c.score])));
	const by = Object.fromEntries(out.map((c) => [c.id, c]));
	assert.equal(by.a.by, 'both'); assert.deepEqual(by.a.why, ['title']);
	assert.equal(by.b.state, 'waiting'); assert.deepEqual(by.b.why, ['text']); assert.equal(by.b.snip.text.slice(by.b.snip.at, by.b.snip.at + by.b.snip.len), 'outline');
	assert.deepEqual(by.e.why, ['meaning']); assert.equal(by.e.state, 'working'); assert.equal(by.e.snip.text, 'about resizing panels');
	assert.equal(by.c.archived, true); assert.equal(by.d.job, 'nightly');
	assert.ok(!out.some((c) => c.id.includes(':')), 'files and meetings from the meaning index are not chats');
	assert.equal(PRIOR.archived < 1 && PRIOR.waiting > PRIOR.working, true);
});

test('snippets never show a secret-looking value', () => {
	const key = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
	const raw = `the token ${key} for the outline repo`, s = cleanSnip({ text: raw, at: raw.indexOf('outline'), len: 7 });
	assert.ok(!s.text.includes(key) && !s.text.includes(key.slice(4, 12)), s.text);
	assert.match(s.text, /\[redacted\]/);
	assert.equal(s.text.slice(s.at, s.at + s.len), 'outline');
	const gone = cleanSnip({ text: `x ${key} y`, at: 2, len: key.length });
	assert.equal(gone.at, -1, 'the matched text itself was the secret: no highlight');
	assert.equal(cleanSnip(`plain meaning text`).text, 'plain meaning text');
	// a key cut in half where the snippet was cut no longer matches its pattern: the first or last word still goes
	const cutKey = 'my key is sk-ant-api03-Ab3d', cs = cleanSnip({ text: 'outline ' + cutKey, at: 0, len: 7, cutB: true });
	assert.ok(!cs.text.includes('sk-ant') && cs.text.endsWith('…') && cs.text.slice(cs.at, cs.at + 7) === 'outline', cs.text);
	const ca = cleanSnip({ text: 'Ab3dEaf9hIjKlMn0pQ then the outline grip', at: 28, len: 7, cutA: true });
	assert.ok(!ca.text.includes('Ab3d') && ca.text.startsWith('…') && ca.text.slice(ca.at, ca.at + 7) === 'outline', JSON.stringify(ca));
	const sem = cleanSnip('\n' + 'about the outline panel '.repeat(9) + 'tk_ab3deaei1234xyz');
	assert.ok(!sem.text.includes('tk_ab3') && sem.text.endsWith('…') && !sem.text.startsWith('\n'), sem.text);
	assert.equal(cleanSnip('the configuration of the outline panel resizable').text, 'the configuration of the outline panel resizable', 'a short whole text stays as it is');
});

test('state words', () => {
	assert.equal(stateOf({ state: 'idle', asks: 1 }), 'waiting');
	assert.equal(stateOf({ state: 'idle', queued: 2 }), 'working');
	assert.equal(stateOf({ state: 'asleep' }), 'asleep');
});

test('guess: continue in an idle chat on the topic; a busy or foreign one is ruled out with the reason', () => {
	const rows = [row({ id: 'idle', title: 'Outline width' }), row({ id: 'busy', title: 'Inline previews', state: 'running' }), row({ id: 'conc', concierge: true }), row({ id: 'term', origin: 'terminal' })];
	const fuse = (ids) => fuseChats({ rows, words: ids.map((id) => ({ id, why: 1 })), meaning: ids.map((id) => ({ id, score: 0.7 })) });
	const g1 = guessTarget({ chats: fuse(['idle']), rows, words: 4 });
	assert.equal(g1.kind, 'continue'); assert.equal(g1.chat.id, 'idle');
	const g2 = guessTarget({ chats: fuse(['busy']), rows, words: 4 });
	assert.equal(g2.kind, 'new'); assert.equal(g2.blocked.id, 'busy'); assert.match(g2.blocked.why, /busy/); assert.equal(g2.cwd, '/w/build'); assert.equal(g2.project, 'build');
	assert.equal(guessTarget({ chats: fuse(['conc']), rows, words: 4 }), null, 'the concierge is never the guess');
	assert.match(guessTarget({ chats: fuse(['term']), rows, words: 4 }).blocked.why, /not started in build/);
	assert.equal(guessTarget({ chats: fuse(['idle']), rows, words: 1 }), null, 'one word is a search, not a task');
	assert.match(guessTarget({ chats: fuse(['idle']), rows, words: 3, account: 'work' }).blocked.why, /personal account/);
});

test('projects by name', () => {
	const rows = [row({ id: '1', project: 'build-harness', cwd: '/w/bh' }), row({ id: '2', project: 'build-harness', cwd: '/w/bh' }), row({ id: '3', project: 'maple-agent', cwd: '/w/m' }), row({ id: '4', project: 'old', cwd: '/w/o', archivedRow: true })];
	assert.deepEqual(matchProjects(rows, ['build']).map((p) => [p.name, p.chats]), [['build-harness', 2]]);
	assert.deepEqual(matchProjects(rows, ['harn']).map((p) => p.name), ['build-harness']);
	assert.deepEqual(matchProjects(rows, ['old']), [], 'archived chats do not make a project');
});

const waitFor = async (f, ms = 3000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setImmediate(r)); } };

test('outbox: held, then sent; Undo takes it back; a failure is kept with its text; it survives a restart', async () => {
	const f = path.join(dir, 'outbox.json'), sent = [];
	let fail = false;
	const deliver = async (it) => { if (fail) throw new Error('that chat is not there any more'); sent.push(it); };
	const ob = new Outbox({ file: f, deliver, holdMs: 40, log: () => {} });
	const a = await ob.add({ to: 'chat-1', text: 'hello', when: 'after' });
	assert.equal(ob.state(a.id).state, 'waiting');
	assert.equal(JSON.parse(readFileSync(f, 'utf8'))[0].text, 'hello', 'kept on disk while it waits');
	await waitFor(() => sent.length === 1);
	assert.deepEqual([sent[0].to, sent[0].text, sent[0].when], ['chat-1', 'hello', 'after']);
	await waitFor(() => ob.state(a.id).state === 'sent');
	assert.equal(await ob.cancel(a.id), null, 'too late to undo');
	// Undo inside the hold: a long hold for this one, so a slow runner (GitHub's arm64, 2026-12-19) cannot send it before the cancel lands;
	// then its timer is gone, and even a timer that fired late finds nothing to send
	ob.holdMs = 60_000;
	const b = await ob.add({ to: 'chat-2', text: 'never mind' });
	ob.holdMs = 40;
	assert.equal((await ob.cancel(b.id)).text, 'never mind');
	assert.equal(ob.timers.has(b.id), false, 'the cancel clears its timer');
	await ob.fire(b.id);
	assert.equal(sent.length, 1, 'an undone message never goes out'); assert.equal(ob.state(b.id).state, 'cancelled');
	fail = true;
	const c = await ob.add({ to: 'gone', text: 'x' });
	await waitFor(() => ob.state(c.id)?.state === 'failed');
	assert.match(ob.state(c.id).error, /not there/);
	// a restart while one waits: the next server sends it once
	fail = false; ob.holdMs = 60_000;
	const d = await ob.add({ to: 'chat-3', text: 'after restart' }); ob.stop(); await ob.chain;
	const again = []; const ob2 = new Outbox({ file: f, deliver: async (it) => again.push(it), holdMs: 60_000, log: () => {} });
	await ob2.load(); assert.equal(ob2.state(d.id).state, 'waiting');
	clearTimeout(ob2.timers.get(d.id)); await ob2.fire(d.id);
	assert.deepEqual(again.map((x) => x.text), ['after restart']); assert.equal(JSON.parse(readFileSync(f, 'utf8')).length, 0);
	ob2.stop();
});
