// lib/bgreply.mjs: send_message_with_reply {background: true}; build watches the ask and posts the reply into the calling chat.
// Stand-in state/deliver functions and a fake clock: no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { BgReplies, replyNote, MAX_MS, UNKNOWN_MS, RETRY_MS } from '../lib/bgreply.mjs';

const A = '11111111-2222-4333-8444-555555555555', B = '66666666-7777-4888-9999-000000000000', ask = 'abcde12345';
function rig(states) {
	const dir = mkdtempSync((process.env.TMPDIR || '/tmp') + '/bgreply-test-'), file = `${dir}/bg.json`;
	let t = 1000; const sent = [];
	const mk = () => new BgReplies({ file, now: () => t, state: async (target, a) => states[`${target}:${a}`] ?? null, deliver: async (from, text, o) => { if (states.refuse) throw new Error('refused'); if (states.busy && !o?.force) return false; sent.push({ from, text }); return true; } });
	return { dir, file, sent, mk, tick: (ms) => (t += ms), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a reply is posted into the calling chat once, then forgotten', async () => {
	const st = { [`${B}:${ask}`]: { status: 'working', reply: 'so far' } };
	const r = rig(st); const w = r.mk();
	assert.throws(() => w.add({ target: B, ask, from: B }), /calling chat itself/);
	w.add({ target: B, ask, from: A, title: 'Other chat' });
	await w.tick(); assert.equal(r.sent.length, 0, 'still working: nothing posted');
	st[`${B}:${ask}`] = { status: 'waiting', reply: '' }; await w.tick(); assert.equal(r.sent.length, 0, 'asking Ben: keep watching');
	st[`${B}:${ask}`] = { status: 'replied', reply: 'The answer is 42.' };
	await w.tick(); await w.tick();
	assert.equal(r.sent.length, 1); assert.equal(r.sent[0].from, A);
	assert.match(r.sent[0].text, /^\[Background reply from build chat "Other chat" 6666.*ask id abcde12345\)\. status: replied\]\nThe answer is 42\.$/);
	assert.ok(!r.sent[0].text.includes(`via build tools; ask ${ask}.`), 'never carries the ask marker');
	assert.equal(w.list().length, 0); await w.save();
	assert.deepEqual(JSON.parse(readFileSync(r.file, 'utf8')).watches, []);
	r.done();
});

test('watches survive a restart (file), a failure is posted with what was written', async () => {
	const st = { [`${B}:${ask}`]: { status: 'queued', reason: 'restart', reply: '' } };
	const r = rig(st); const w = r.mk(); w.add({ target: B, ask, from: A }); await w.save(); await w.tick();
	w.stop(); // the old process is gone: its own look-soon timer (add's 300 ms) must not post too, as it did on a slow runner
	const w2 = r.mk(); assert.equal(w2.list().length, 1, 'reloaded from the file');
	st[`${B}:${ask}`] = { status: 'failed', error: 'cut short', reply: 'partial', title: 'T' };
	await w2.tick();
	assert.equal(r.sent.length, 1); assert.match(r.sent[0].text, /status: failed\]\nIt did not finish: cut short\.\nWhat it wrote before that:\npartial/);
	r.done();
});

test('unknown only after a grace period; gives up after MAX_MS; a refused delivery is retried', async () => {
	const st = {}; const r = rig(st); const w = r.mk();
	w.add({ target: B, ask, from: A }); await w.tick(); assert.equal(r.sent.length, 0);
	r.tick(UNKNOWN_MS); await w.tick(); assert.equal(r.sent.length, 1); assert.match(r.sent[0].text, /status: unknown/);
	st[`${B}:${ask}`] = { status: 'working', reply: 'x' }; w.add({ target: B, ask, from: A });
	r.tick(MAX_MS); await w.tick(); assert.equal(r.sent.length, 2); assert.match(r.sent[1].text, /stopped watching.*get_reply/s);
	st[`${B}:${ask}`] = { status: 'replied', reply: 'y' }; st.refuse = true; w.add({ target: B, ask, from: A });
	await w.tick(); assert.equal(w.list().length, 1, 'kept for another try'); assert.ok(w.list()[0].failSince);
	st.refuse = false; await w.tick(); assert.equal(r.sent.length, 3); assert.equal(w.list().length, 0);
	st.refuse = true; w.add({ target: B, ask, from: A }); await w.tick(); r.tick(RETRY_MS); await w.tick();
	assert.equal(w.list().length, 0, 'a caller that keeps refusing is given up on after RETRY_MS'); st.refuse = false;
	r.done();
});

test('replyNote: a background job left running is mentioned; an empty reply says so', () => {
	const w = { target: B, ask, title: null };
	assert.match(replyNote(w, { status: 'replied', reply: 'ok', background: true }), /left a background job running/);
	assert.match(replyNote(w, { status: 'replied', reply: '' }), /without writing any text/);
	assert.match(replyNote({ ...w, title: '[Message sent from another build chat x via build tools; ask abcde12345. Your…' }, { status: 'replied', reply: 'r' }), /^\[Background reply from build chat 6666/);
});

test('a busy caller gets it once idle; drop, awaiting, one watch per caller', async () => {
	const st = { [`${B}:${ask}`]: { status: 'replied', reply: 'R' }, busy: true };
	const r = rig(st); const w = r.mk();
	w.add({ target: B, ask, from: A });
	const C = '22222222-2222-4222-8222-222222222222';
	w.add({ target: B, ask, from: C }); w.add({ target: B, ask, from: C });
	assert.equal(w.list().length, 2, 'keyed by caller too');
	assert.equal(w.awaiting(A), true); assert.equal(w.awaiting(B), false);
	await w.tick(); assert.equal(r.sent.length, 0, 'busy: not delivered'); assert.equal(w.list().length, 2);
	assert.equal(w.drop({ target: B, ask, from: C }), true, 'C read it itself');
	st.busy = false; await w.tick();
	assert.deepEqual(r.sent.map((x) => x.from), [A]); assert.equal(w.awaiting(A), false);
	// a caller busy for over a day: queued behind its turn after all
	st.busy = true; w.add({ target: B, ask, from: A }); r.tick(MAX_MS + 3600_000); await w.tick();
	assert.equal(r.sent.length, 2);
	r.done();
});

test('a reply that narrated while working: narration and final answer under their own markers', () => {
	const w = { target: B, ask, from: A, title: 'Other chat' };
	const t = replyNote(w, { status: 'replied', reply: 'I will start.\n\nDone.', narration: 'I will start.', final: 'Done.' });
	assert.match(t, /status: replied\]\n\[What it wrote while it worked, before its final answer \(13 characters\):\]\nI will start\.\n\[Its final answer:\]\nDone\.$/);
	// split, but the narration did not fit under the cap: the final answer alone
	assert.match(replyNote(w, { status: 'replied', reply: 'I will start.\n\nDone.', narration: '', final: 'Done.' }), /status: replied\]\nDone\.$/);
	// none: the plain form
	assert.match(replyNote(w, { status: 'replied', reply: 'Done.' }), /status: replied\]\nDone\.$/);
	// a failed turn keeps "what it wrote before that" whole
	assert.match(replyNote(w, { status: 'failed', error: 'boom', reply: 'a\n\nb', narration: 'a', final: 'b' }), /What it wrote before that:\na\n\nb$/);
});

test('the narration head carries its length (the page cuts there even when the narration quotes the final-answer line)', () => {
	const narration = 'quoting\n[Its final answer:]\nhere';
	const t = replyNote({ target: B, ask, from: A }, { status: 'replied', reply: 'x', narration, final: 'real answer' });
	assert.ok(t.includes(`(${narration.length} characters):]\n${narration}\n[Its final answer:]\nreal answer`));
});
