// Streamed speech (2026-12-05, lib/voice-tts.mjs): ttsPieces cuts voice-svc's /tts/stream PCM into pieces (first FIRST_MS, then
// PART_MS, the rest at the end), stops when told to, and fails before any piece so the caller can fall back; speakOne streams only
// the first sentence while nothing else is pending, keeps the order, and falls back to the whole mp3 when the stream cannot start.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ttsPieces, speakOne, leadMs, estimateMs, MARGIN, CUSHION_MS } from '../lib/voice-tts.mjs';

const RATE = 1000; // 1000 samples/s: 1 ms = 2 bytes
let mode = 'ok', aborted = 0, written = 0; const log = []; // written: network chunks sent of the current stream; log: what the service saw, in order
const svc = createServer((req, res) => {
	let body = ''; req.on('data', (c) => (body += c));
	req.on('end', async () => {
		if (req.url === '/tts') { log.push('mp3:' + JSON.parse(body).text); res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(Buffer.from('MP3:' + JSON.parse(body).text)); }
		if (mode === '404') { res.writeHead(404); return res.end(); }
		if (mode === 'empty') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': String(RATE) }); return res.end(); }
		res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': String(RATE) });
		res.on('close', () => { if (!res.writableFinished) aborted++; });
		written = 0;
		if (mode === 'break') { for (let i = 0; i < 5; i++) { res.write(Buffer.alloc(100, i)); written++; await new Promise((r) => setTimeout(r, 70)); } return res.destroy(); }
		if (mode === 'slow') { // 0.71x real time, like Pocket on a small CPU with a second sentence beside it: 10 x 50 ms of audio, 70 ms apart
			for (let i = 0; i < 10; i++) { if (res.destroyed) return; res.write(Buffer.alloc(100, i)); written++; await new Promise((r) => setTimeout(r, 70)); }
			return res.end();
		}
		for (let i = 0; i < 10; i++) { if (res.destroyed) return; res.write(Buffer.alloc(150, i)); written++; await new Promise((r) => setTimeout(r, 5)); } // 10 x 75 ms
		log.push('stream-end'); res.end();
	});
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
const SVC = `http://127.0.0.1:${svc.address().port}`;
after(() => svc.close());

test('pieces: 200 ms first, then 300 ms, then the rest; bytes and order kept', async () => {
	mode = 'ok'; const got = [];
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, rate, i) => { got.push([i, b.length, rate, b[0]]); });
	assert.equal(n, 3);
	assert.deepEqual(got.map((g) => g[1]), [400, 600, 500]); // 1500 bytes = 750 ms
	assert.ok(got.every((g) => g[2] === RATE));
	assert.deepEqual(got.map((g) => g[0]), [0, 1, 2]);
});
test('onPiece returning false stops the stream (voice-svc sees the client go)', async () => {
	mode = 'ok'; aborted = 0; let calls = 0;
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, () => { calls++; return false; });
	assert.equal(n, 1); assert.equal(calls, 1);
	await new Promise((r) => setTimeout(r, 100)); assert.equal(aborted, 1);
});
test('an empty stream (Pocket failed before its first chunk) throws, so the caller falls back', async () => {
	mode = 'empty';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /sent no audio/);
});
test('alive() going false stops the stream at the next network chunk, before the next piece', async () => {
	mode = 'ok'; aborted = 0; let checks = 0, calls = 0;
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, () => { calls++; }, { alive: () => ++checks < 2 }); // cut on the 2nd network chunk (300 of the 400 bytes a first piece needs)
	assert.equal(n, 0); assert.equal(calls, 0);
	await new Promise((r) => setTimeout(r, 100)); assert.equal(aborted, 1);
});

test('pacing math: no lead above MARGIN x real time, B = T (1 - p) below it; the length estimate errs long and follows the speed', () => {
	assert.equal(leadMs(5000, 2 * MARGIN), 0); assert.equal(leadMs(5000, 7), 0);
	assert.equal(leadMs(5000, MARGIN), CUSHION_MS); // in time on average, but measured on a few chunks: a cushion
	assert.equal(Math.round(leadMs(5000, MARGIN / 2)), 2500 + CUSHION_MS);
	assert.equal(Math.round(leadMs(1000, 0)), 1000 + CUSHION_MS);
	const s1 = 'Sure, I took a look at the logs from last night and the deploy finished without any errors.'; // Pocket: 4.3-4.7 s
	assert.ok(estimateMs(s1) >= 4700 && estimateMs(s1) < 6500);
	assert.equal(Math.round(estimateMs(s1, 2)), Math.round(estimateMs(s1) / 2));
});
test('paced: on a slow stream the first piece waits until the rest cannot run dry; unpaced it goes at 200 ms as before', async () => {
	mode = 'slow'; let at = null, total = 0;
	await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, r, i) => { if (!i) at = written; total += b.length; });
	assert.equal(at, 4); assert.equal(total, 1000); // 200 ms = 4 chunks of 50
	at = null; total = 0;
	await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, r, i) => { if (!i) at = written; total += b.length; }, { estMs: 600 }); // lead 600 (1 - 0.71/1.3) + 300 ≈ 570 ms: 6 or more of the 10 chunks
	assert.ok(at >= 6, `first piece after ${at} chunks`); assert.equal(total, 1000);
	at = null; const sizes = [];
	await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, r, i) => { if (!i) at = written; sizes.push(b.length); }, { estMs: 1e7 }); // never safe: everything at the end, cut as usual
	assert.equal(at, 10); assert.deepEqual(sizes, [400, 600]);
});
test('paced: a stream cut off while its first piece is held speaks what came instead of failing (no second synthesis)', async () => {
	mode = 'break'; let total = 0, pieces = 0;
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b) => { pieces++; total += b.length; }, { estMs: 1e7 });
	assert.equal(n, pieces); assert.equal(total, 500); // 5 chunks of 100 bytes, then the connection dies
});
test('paced: audio still queued at the page counts towards the lead (a later sentence of a reply)', async () => {
	mode = 'slow'; let at = null;
	await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, r, i) => { if (!i) at = written; }, { estMs: 600, ahead: () => 2000 }); // 2 s ahead x 0.55 covers the 570 ms
	assert.equal(at, 4);
});
test('paced: a fast stream is not held (live speed)', async () => {
	mode = 'ok'; let at = null;
	await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, r, i) => { if (!i) at = written; }, { estMs: 5000 });
	assert.ok(at <= 9, `first piece after ${at} chunks`); // held only until PROBE_DT (25 ms) of arrivals is measured: chunks come 5 ms apart here, 15 ms on the live box
});

function harness() {
	const sent = [], sp = { epoch: 1, chain: Promise.resolve(), pending: 0 };
	const gate = (fn) => fn();
	const say = (n, text, stream = true, solo = false) => { sp.chain = speakOne({ sp, e: 1, n, text, solo, send: (ev) => sent.push(ev), gate, mp3: () => fetch(`${SVC}/tts`, { method: 'POST', body: JSON.stringify({ text }) }).then((r) => r.arrayBuffer()).then(Buffer.from), pieces: stream ? (alive, on, stats, ahead) => ttsPieces(SVC, { text, speed: 1 }, on, { alive, stats, ahead }) : null }); };
	return { sent, sp, say };
}
test('speakOne: the first sentence streams, the ones queued behind it go whole, in order', async () => {
	mode = 'ok'; const { sent, sp, say } = harness();
	say(1, 'one'); say(2, 'two'); say(3, 'three');
	await sp.chain;
	assert.deepEqual(sent.map((e) => [e.n, e.part ?? null, Boolean(e.pcm)]), [[1, 0, true], [1, 1, true], [1, 2, true], [2, null, false], [3, null, false]]);
	assert.equal(sent[0].text, 'one'); assert.equal(sent[1].text, undefined);
	assert.equal(Buffer.from(sent[3].data, 'base64').toString(), 'MP3:two');
	assert.equal(sp.pending, 0);
	say(4, 'four'); await sp.chain; // idle again: streams again
	assert.ok(sent.at(-1).pcm && sent.at(-1).n === 4);
});
test('speakOne: a stream that cannot start falls back to the whole mp3; a cut sends nothing more', async () => {
	mode = 'empty'; const a = harness(); a.say(1, 'one'); await a.sp.chain;
	assert.deepEqual(a.sent.map((e) => [e.n, Boolean(e.pcm), Buffer.from(e.data, 'base64').toString()]), [[1, false, 'MP3:one']]);
	mode = 'ok'; const b = harness(); b.say(1, 'one'); b.sp.epoch = 2; await b.sp.chain;
	assert.equal(b.sent.length, 0);
	const c = harness(); c.say(1, 'one', false); await c.sp.chain; // a listener that did not ask: whole
	assert.equal(c.sent.length, 1); assert.ok(!c.sent[0].pcm);
});
test('speakOne solo: sentences said while the first one streams are synthesized after its last sample, without solo alongside it', async () => {
	mode = 'ok'; log.length = 0; let h = harness();
	h.say(1, 'one', true, true); h.say(2, 'two', true, true); h.say(3, 'three', true, true);
	await h.sp.chain;
	assert.deepEqual(log, ['stream-end', 'mp3:two', 'mp3:three']);
	assert.deepEqual(h.sent.map((e) => e.n), [1, 1, 1, 2, 3]); assert.ok(h.sp.pace >= 3); // the stream proved the service fast: the rest go whole
	log.length = 0; h = harness();
	h.say(1, 'one'); h.say(2, 'two');
	await h.sp.chain;
	assert.deepEqual(log, ['mp3:two', 'stream-end']); // a Chatterbox voice: as before
});
test('speakOne solo on a slow service: every sentence streams, one after the other, in order; a long one after a short one streams even when fast', async () => {
	mode = 'slow'; log.length = 0; let h = harness();
	h.say(1, 'one', true, true); h.say(2, 'two', true, true);
	await h.sp.chain;
	assert.ok(h.sent.every((e) => e.pcm)); assert.deepEqual([...new Set(h.sent.map((e) => e.n))], [1, 2]); assert.ok(!log.some((x) => x.startsWith('mp3')));
	assert.ok(h.sp.pace < 1);
	mode = 'ok'; log.length = 0; h = harness();
	h.say(1, 'one', true, true); h.say(2, 'x'.repeat(1500), true, true);
	await h.sp.chain;
	assert.ok(h.sent.every((e) => e.pcm)); assert.ok(!log.some((x) => x.startsWith('mp3')));
});
test('speakOne solo: a cut while streaming frees the sentences behind it (they send nothing)', async () => {
	mode = 'slow'; const h = harness();
	h.say(1, 'one', true, true); h.say(2, 'two', true, true);
	setTimeout(() => { h.sp.epoch = 2; }, 100);
	await h.sp.chain;
	assert.ok(h.sent.every((e) => e.n === 1)); assert.equal(h.sp.pending, 0);
});
test('a stream voice-svc cannot give (404) throws before any piece, and is not asked again for a while (last: it sets the flag)', async () => {
	mode = '404';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /could not stream/);
	mode = 'ok';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /cannot stream/);
});
