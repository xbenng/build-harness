// Kept meeting audio (Ben, 2026-12-01: "add keeping audio"): encode to AAC in MP4 (real ffmpeg on a small WAV), the WAV fallback, the toggles,
// the hard link into the meeting folder (a move carries it), delete, the clip route's rules and the re-transcribe job. Notes: docs/features/meeting.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { MeetingRecords } from '../lib/meeting-records.mjs';
import { AudioStore, Retranscriber, parseRange, CLIP_RE } from '../lib/meeting-audio.mjs';

const SID = '11111111-2222-4333-8444-555555555555';
const tmp = () => mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'maud-'));
// a 16 kHz mono 16-bit WAV of `secs` seconds of a tone, as the panel's wav() makes it
function wav(secs = 1, hz = 440) {
	const n = Math.round(16000 * secs), b = Buffer.alloc(44 + n * 2);
	b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
	b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
	for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * hz * i / 16000) + 600 * Math.sin(i * 0.37)), 44 + i * 2);
	return b;
}
// a fake meeting-svc: /utt answers `words(buf, query)`; every request is logged
async function fakeSvc(words = (_b, i) => `heard ${i}`) {
	const seen = []; let i = 0;
	const srv = http.createServer((req, res) => {
		const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
			const body = Buffer.concat(chunks), u = new URL(req.url, 'http://x'); seen.push({ path: u.pathname, prompt: u.searchParams.get('prompt'), size: body.length });
			res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: words(body, ++i), emb: [1, 0, 0, 0].map((x) => x + 0.01 * i), dur: 4 }));
		});
	});
	await new Promise((r) => srv.listen(0, '127.0.0.1', r));
	return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}
async function setup({ keep = true, cmd, svc } = {}) {
	const dir = tmp(), audio = new AudioStore({ dir, cmd, log: { warn() {} } });
	const meeting = new Meeting({ dir, svc, audio, keepDefault: () => keep });
	const records = new MeetingRecords({ dir, meeting, info: () => ({ title: 'Acme sync', project: 'quartz-engine' }), gapMs: 60_000, renderMs: 3_600_000, relabelMs: 3_600_000, log: { warn() {} } });
	await records.init();
	return { dir, audio, meeting, records, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const settle = async (m, r) => { await m.audio.idle(); await new Promise((x) => setTimeout(x, 20)); await r.idle(); };
const at = Date.now() - 100_000;

test('AudioStore: a WAV becomes a small AAC m4a file; the line set is kept in memory', async () => {
	const dir = tmp(), a = new AudioStore({ dir });
	try {
		const w = wav(3), ext = await a.save(SID, 7, w);
		assert.equal(ext, 'm4a');
		const f = path.join(dir, `${SID}.audio`, '7.m4a'), b = readFileSync(f);
		assert.equal(b.subarray(4, 8).toString(), 'ftyp');
		assert.ok(b.length < w.length / 4,  `${b.length} bytes vs ${w.length}`);
		assert.deepEqual(readdirSync(path.join(dir, `${SID}.audio`)), ['7.m4a'], 'no temp file left');
		assert.equal(await a.file(SID, 7), f); assert.equal(await a.file(SID, 8), null);
		assert.equal((await new AudioStore({ dir }).clips(SID)).get(7), 'm4a', 'a fresh store finds it on disk');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AudioStore: the encoder failing (missing program, non-zero exit) keeps the WAV', async () => {
	for (const cmd of [['definitely-no-such-encoder'], ['false']]) {
		const dir = tmp(), a = new AudioStore({ dir, cmd, log: { warn() {} } });
		try {
			const w = wav(1);
			assert.equal(await a.save(SID, 2, w), 'wav');
			assert.deepEqual(readdirSync(path.join(dir, `${SID}.audio`)), ['2.wav']);
			assert.deepEqual(readFileSync(path.join(dir, `${SID}.audio`, '2.wav')), w);
			assert.equal((await a.clips(SID)).get(2), 'wav');
		} finally { rmSync(dir, { recursive: true, force: true }); }
	}
});

test('AudioStore: at most `conc` encodes at once, and save() never throws', async () => {
	const dir = tmp(), a = new AudioStore({ dir, conc: 2 });
	try {
		let max = 0; const real = a.constructor.prototype; void real;
		const orig = a.save.bind(a); const ps = [];
		for (let i = 0; i < 6; i++) { ps.push(orig(SID, i, wav(0.5))); max = Math.max(max, a.active); }
		assert.ok(max <= 2, `active ${max}`);
		assert.deepEqual(await Promise.all(ps), Array(6).fill('m4a'));
		assert.equal((await a.save(SID, 99, Buffer.from('not audio at all'))), 'wav', 'garbage in: the bytes are kept as they came');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('hear(): a kept utterance is saved under its line number, the line does not wait for it; off writes nothing', async () => {
	const svc = await fakeSvc(), s = await setup({ svc: svc.url });
	try {
		const line = await s.meeting.hear(SID, wav(2), { src: 'mic', at });
		assert.ok(line && line.n === 0);
		await settle(s.meeting, s.records);
		assert.deepEqual(readdirSync(path.join(s.dir, `${SID}.audio`)), ['0.m4a']);
		// his pick for this meeting beats the setting
		assert.deepEqual(s.meeting.setKeep(SID, false), { t: 'audio', available: true, keep: false, own: false, problem: null });
		await s.meeting.hear(SID, wav(2), { src: 'mic', at: at + 5000 });
		await settle(s.meeting, s.records);
		assert.deepEqual(readdirSync(path.join(s.dir, `${SID}.audio`)), ['0.m4a'], 'line 1 has no audio');
		// null: follow the setting again
		assert.equal(s.meeting.setKeep(SID, null).keep, true);
		assert.equal(JSON.parse(readFileSync(path.join(s.dir, `${SID}.json`), 'utf8')).keepAudio, null);
	} finally { svc.close(); s.cleanup(); }
	const svc2 = await fakeSvc(), off = await setup({ keep: false, svc: svc2.url });
	try {
		await off.meeting.hear(SID, wav(2), { src: 'mic', at });
		await settle(off.meeting, off.records);
		assert.ok(!existsSync(path.join(off.dir, `${SID}.audio`)), 'the setting is off: nothing written');
		assert.equal(off.meeting.setKeep(SID, true).keep, true, 'a meeting can opt in');
	} finally { svc2.close(); off.cleanup(); }
});

test('the voice-svc fallback line keeps its audio too; a Meeting with no store keeps none', async () => {
	const dir = tmp(), audio = new AudioStore({ dir }), m = new Meeting({ dir, svc: 'http://127.0.0.1:9', stt: async () => 'fallback words', audio });
	const plain = new Meeting({ dir: tmp(), svc: 'http://127.0.0.1:9', stt: async () => 'x' });
	try {
		const line = await m.hear(SID, wav(1), { src: 'tab', at });
		assert.equal(line.text, 'fallback words'); await audio.idle();
		assert.equal(await audio.file(SID, line.n) !== null, true);
		assert.equal(m.audioEvent(SID).available, true);
		await plain.hear(SID, wav(1), { src: 'tab', at }); assert.equal(plain.audioEvent(SID).available, false); assert.equal(plain.keepNow(SID), false);
	} finally { rmSync(dir, { recursive: true, force: true }); rmSync(plain.dir, { recursive: true, force: true }); }
});

test('the meeting folder links the clip (same file), a move carries it, detail flags the lines, delete removes both', async () => {
	const svc = await fakeSvc(), s = await setup({ svc: svc.url });
	try {
		for (let i = 0; i < 3; i++) await s.meeting.hear(SID, wav(1.5, 300 + i * 50), { src: 'mic', at: at + i * 4000 });
		s.meeting.add(SID, { src: 'note', who: 'Note', text: 'typed, no audio', at: at + 20_000 });
		await settle(s.meeting, s.records);
		const [r] = await s.records.list(), orig = path.join(s.dir, `${SID}.audio`, '1.m4a'), mine = path.join(r.paths.folder, 'audio', '1.m4a');
		assert.ok(existsSync(mine), 'linked as it arrived');
		assert.equal(statSync(mine).ino, statSync(orig).ino); assert.equal(statSync(orig).nlink, 2);
		await s.records.render(r.mid); await s.records.render(r.mid);
		assert.deepEqual(readdirSync(path.join(r.paths.folder, 'audio')).sort(), ['0.m4a', '1.m4a', '2.m4a'], 'idempotent, the note has none');
		const d = await s.records.detail(r.mid);
		assert.deepEqual(d.transcript.map((l) => !!l.audio), [true, true, true, false]); assert.equal(d.audioLines, 3);
		// a move renames the folder: the links go with it
		const moved = await s.records.update(r.mid, { project: 'other' });
		assert.ok(existsSync(path.join(moved.record.paths.folder, 'audio', '2.m4a')));
		// the route's rules
		const c = await s.records.audioFile(r.mid, 1); assert.equal(c.type, 'audio/mp4'); assert.ok(c.size > 100); assert.ok(c.file.startsWith(moved.record.paths.folder));
		for (const bad of [3, 4, -1, 1.5, 'x', '../1', NaN]) assert.equal(await s.records.audioFile(r.mid, bad), null, `n=${bad}`);
		assert.equal(await s.records.audioFile('00000000', 1), null);
		// delete: the chat's originals and the folder's links, the transcript stays
		assert.equal(await s.records.deleteAudio(r.mid), 3);
		assert.ok(!existsSync(path.join(moved.record.paths.folder, 'audio'))); assert.deepEqual(readdirSync(path.join(s.dir, `${SID}.audio`)), []);
		assert.equal(await s.records.audioFile(r.mid, 1), null);
		const d2 = await s.records.detail(r.mid); assert.equal(d2.transcript.length, 4); assert.ok(!d2.transcript.some((l) => l.audio));
		await s.records.render(r.mid); assert.ok(!existsSync(path.join(moved.record.paths.folder, 'audio')), 'a render does not bring it back');
		assert.equal(await s.records.deleteAudio(r.mid), 0, 'twice is fine');
	} finally { svc.close(); s.cleanup(); }
});

test('a clip belongs to its meeting only: another stretch of the same chat cannot read it', async () => {
	const svc = await fakeSvc(), s = await setup({ svc: svc.url });
	try {
		await s.meeting.hear(SID, wav(1), { src: 'mic', at: at - 90_000 + 1 }); // first meeting
		s.meeting.add(SID, { src: 'note', text: 'later', at: Date.now() - 1000 }); // second meeting: more than gapMs (60 s) later
		await settle(s.meeting, s.records);
		const list = await s.records.list(); assert.equal(list.length, 2);
		const [late, early] = list;
		assert.equal(await s.records.audioFile(late.mid, 0), null, 'line 0 is in the other meeting');
		assert.ok(await s.records.audioFile(early.mid, 0));
	} finally { svc.close(); s.cleanup(); }
});

test('re-transcribe: new words from the clips, n / at / spk / fingerprints untouched, files rewritten whole; a prompt goes along', async () => {
	const svc = await fakeSvc(), s = await setup({ svc: svc.url });
	try {
		for (let i = 0; i < 5; i++) await s.meeting.hear(SID, wav(1, 300 + i * 30), { src: 'mic', at: at + i * 4000 });
		await settle(s.meeting, s.records);
		const [r] = await s.records.list(), before = readFileSync(path.join(s.dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x)), embBefore = readFileSync(path.join(s.dir, `${SID}.emb.jsonl`), 'utf8');
		await s.records.close(SID); await s.records.idle();
		svc.seen.length = 0;
		const rt = new Retranscriber({ meeting: s.meeting, records: s.records, audio: s.audio, svc: svc.url, batch: 2, prompt: () => 'Acme, Quartz' });
		const first = await rt.start(r.mid); assert.equal(first.total, 5);
		await assert.rejects(rt.start(r.mid), { status: 409 }, 'one job at a time');
		while (rt.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		await s.records.idle();
		const st = rt.status(r.mid); assert.equal(st.state, 'done'); assert.equal(st.done, 5); assert.equal(st.changed, 5);
		assert.ok(svc.seen.every((q) => q.prompt === 'Acme, Quartz' && q.size > 100));
		const after = readFileSync(path.join(s.dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
		assert.equal(after.length, 5);
		after.forEach((l, i) => { assert.equal(l.n, before[i].n); assert.equal(l.at, before[i].at); assert.equal(l.spk, before[i].spk); assert.equal(l.who, before[i].who); assert.notEqual(l.text, before[i].text); assert.match(l.text, /^heard \d+$/); });
		assert.equal(readFileSync(path.join(s.dir, `${SID}.emb.jsonl`), 'utf8'), embBefore, 'fingerprints untouched');
		assert.ok(!readdirSync(s.dir).some((f) => f.endsWith('.tmp')), 'no temp file left');
		assert.equal(readFileSync(path.join(s.dir, `${SID}.txt`), 'utf8').trim().split('\n').length, 5);
		const tr = readFileSync(path.join(r.paths.folder, 'transcript.md'), 'utf8'); assert.match(tr, /heard \d+/); assert.ok(!tr.includes(before[0].text) || before[0].text.startsWith('heard'));
		s.records.retranscriber = rt; assert.equal((await s.records.detail(r.mid)).retranscribe.state, 'done');
	} catch (e) { throw e; } finally { svc.close(); s.cleanup(); }
});

test('re-transcribe: refuses a live meeting and one without audio; cancel stops after the current clip; a dead service fails the job; empty answers keep the old words', async () => {
	const svc = await fakeSvc(), s = await setup({ svc: svc.url });
	try {
		await s.meeting.hear(SID, wav(1), { src: 'mic', at }); await settle(s.meeting, s.records);
		const [r] = await s.records.list(); const rt = new Retranscriber({ meeting: s.meeting, records: s.records, audio: s.audio, svc: svc.url });
		s.records.retranscriber = rt;
		await assert.rejects(rt.start(r.mid), { status: 409 }, 'live');
		await s.records.close(SID); await s.records.idle();
		await s.records.deleteAudio(r.mid);
		await assert.rejects(rt.start(r.mid), { status: 404 }, 'no audio');
	} finally { svc.close(); s.cleanup(); }
	// empty text from the service: the words stay; a service that is gone: the job fails after a few tries
	const svc2 = await fakeSvc((_b, i) => (i <= 7 ? `first ${i}` : '')), s2 = await setup({ svc: svc2.url });
	try {
		for (let i = 0; i < 7; i++) await s2.meeting.hear(SID, wav(1, 300 + i * 20), { src: 'mic', at: at + i * 4000 });
		await settle(s2.meeting, s2.records); await s2.records.close(SID); await s2.records.idle();
		const [r] = await s2.records.list(), words = s2.meeting.get(SID).lines.map((l) => l.text);
		const rt = new Retranscriber({ meeting: s2.meeting, records: s2.records, audio: s2.audio, svc: svc2.url }); s2.records.retranscriber = rt;
		await rt.start(r.mid); while (rt.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		assert.equal(rt.status(r.mid).changed, 0); assert.deepEqual(s2.meeting.get(SID).lines.map((l) => l.text), words);
		const dead = new Retranscriber({ meeting: s2.meeting, records: s2.records, audio: s2.audio, svc: 'http://127.0.0.1:9' });
		await dead.start(r.mid); while (dead.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		assert.equal(dead.status(r.mid).state, 'failed'); assert.match(dead.status(r.mid).error, /meeting-svc/); assert.equal(dead.status(r.mid).done, 4, 'gave up after 5 in a row');
		// cancel
		const slow = new Retranscriber({ meeting: s2.meeting, records: s2.records, audio: s2.audio, svc: svc2.url });
		await slow.start(r.mid); assert.equal(slow.cancel(r.mid), true); while (slow.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		assert.equal(slow.status(r.mid).state, 'cancelled'); assert.equal(slow.cancel(r.mid), false);
	} finally { svc2.close(); s2.cleanup(); }
});

test('Meeting.reword: only the text of the named lines changes, in one rewrite', () => {
	const dir = tmp(), m = new Meeting({ dir });
	try {
		m.add(SID, { src: 'note', who: 'A', text: 'one', at }); m.add(SID, { src: 'note', who: 'B', text: 'two', at: at + 1000 });
		const got = []; m.listen(SID, (e) => got.push(e));
		assert.equal(m.reword(SID, new Map([[1, 'deux'], [5, 'x'], [0, 'one'], [0, '']])), 1);
		assert.deepEqual(m.get(SID).lines.map((l) => [l.n, l.who, l.text]), [[0, 'A', 'one'], [1, 'B', 'deux']]);
		assert.match(readFileSync(path.join(dir, `${SID}.txt`), 'utf8'), /B: deux/);
		assert.deepEqual(got.at(-1), { t: 'reword', changes: [{ n: 1, text: 'deux' }] });
		assert.equal(m.reword(SID, new Map([[1, 'deux']])), 0);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('parseRange and the clip name pattern', () => {
	assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 }); assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
	assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 }); assert.deepEqual(parseRange('bytes=50-500', 100), { start: 50, end: 99 });
	assert.equal(parseRange('bytes=100-', 100), false); assert.equal(parseRange('bytes=9-3', 100), false);
	assert.equal(parseRange(undefined, 100), null); assert.equal(parseRange('items=1-2', 100), null); assert.equal(parseRange('bytes=0-1,5-6', 100), null);
	assert.ok(CLIP_RE.test('12.m4a') && CLIP_RE.test('3.wav') && !CLIP_RE.test('3.m4a.tmp') && !CLIP_RE.test('../3.m4a') && !CLIP_RE.test('x.m4a'));
});

test('review fixes: keep() is asked again at the encoder\'s turn; Delete drops queued and in-flight encodes and sweeps *.tmp; old .opus clips still read', async () => {
	const dir = tmp(), a = new AudioStore({ dir, conc: 1 });
	try {
		let on = true;
		const p0 = a.save(SID, 0, wav(2), () => true), p1 = a.save(SID, 1, wav(1), () => on), p2 = a.save(SID, 2, wav(1), () => true), p3 = a.save(SID, 3, wav(1), () => true);
		on = false; // line 1 waits behind line 0: the switch was flipped meanwhile
		assert.equal(await p0, 'm4a');
		const removed = a.remove(SID, [2, 3, 7]); // 2 and 3 are still queued or running
		assert.equal(await p1, null); await removed;
		assert.ok(['dropped', 'm4a'].includes(await p2) && ['dropped', 'm4a'].includes(await p3));
		await a.idle(); await a.remove(SID, [2, 3]);
		const dd = path.join(dir, `${SID}.audio`); await import('node:fs/promises').then((f) => f.writeFile(path.join(dd, '5.m4a.tmp'), 'x'));
		await a.remove(SID, [0]);
		assert.deepEqual(readdirSync(dd), [], 'clips and leftovers gone');
		// an older Ogg Opus clip is still found and served as ogg
		await import('node:fs/promises').then((f) => f.writeFile(path.join(dd, '4.opus'), 'OggS'));
		const b = new AudioStore({ dir });
		assert.equal((await b.clips(SID)).get(4), 'opus'); assert.equal(path.basename(await b.file(SID, 4)), '4.opus');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the panel is told when saving trouble starts (WAV fallback), once, and when it clears; a loaded closed chat is evicted', async () => {
	const dir = tmp(), audio = new AudioStore({ dir, cmd: ['false'], log: { warn() {} } }), logs = [];
	const m = new Meeting({ dir, svc: 'http://127.0.0.1:9', stt: async () => 'words', audio }); m.log = (x) => logs.push(x);
	try {
		const got = []; const stop0 = m.listen(SID, (e) => e.t === 'audio' && got.push(e));
		await m.hear(SID, wav(1), { src: 'mic', at }); await audio.idle(); await new Promise((r) => setTimeout(r, 20));
		await m.hear(SID, wav(1), { src: 'mic', at: at + 5000 }); await audio.idle(); await new Promise((r) => setTimeout(r, 20));
		assert.equal(m.audioEvent(SID).problem, 'wav');
		assert.equal(logs.filter((x) => /kept as WAV/.test(x)).length, 1, 'logged once');
		assert.ok(got.some((e) => e.problem === 'wav'));
		audio.cmd = ['nice', '-n', '10', 'ffmpeg'];
		await m.hear(SID, wav(1), { src: 'mic', at: at + 9000 }); await audio.idle(); await new Promise((r) => setTimeout(r, 20));
		assert.equal(m.audioEvent(SID).problem, null);
		stop0();
		// evict: nothing listening and meeting mode off for this chat
		const stop = m.listen(SID, () => {}); m.evict(SID); assert.ok(m.m.has(SID), 'a listener keeps it'); stop();
		m.evict(SID); assert.ok(!m.m.has(SID));
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('re-transcribe: an answer that only repeats the spelling list keeps the old words', async () => {
	const PROMPT = 'Ben Doe, Acme, QX-7731, Zephyr, Sam Doe';
	let echo = false;
	const svc = await fakeSvc((_b, i) => (echo && i % 2 ? `${PROMPT}.` : `heard ${i}`)), s = await setup({ svc: svc.url });
	try {
		for (let i = 0; i < 4; i++) await s.meeting.hear(SID, wav(1, 300 + i * 30), { src: 'mic', at: at + i * 4000 });
		await settle(s.meeting, s.records);
		const [r] = await s.records.list(), before = readFileSync(path.join(s.dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x).text);
		await s.records.close(SID); await s.records.idle();
		echo = true;
		const rt = new Retranscriber({ meeting: s.meeting, records: s.records, audio: s.audio, svc: svc.url, prompt: async () => PROMPT });
		await rt.start(r.mid);
		while (rt.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		await s.records.idle();
		const st = rt.status(r.mid), after = readFileSync(path.join(s.dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x).text);
		assert.equal(st.state, 'done'); assert.equal(st.failed, 0);
		assert.ok(after.every((t) => !t.includes('Acme')), 'the spelling list never became a line');
		const kept = after.filter((t, i) => t === before[i]).length;
		assert.equal(kept, 2, 'the two echoed lines keep their old words'); assert.equal(st.changed, 2);
	} finally { svc.close(); s.cleanup(); }
});
