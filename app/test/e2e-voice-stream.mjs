// Streamed speech in the voice page (2026-12-05, lib/voice-tts.mjs; docs/features/voice-and-conversation.md "Streamed speech").
// A real voice page listening (fake microphone of silence) gets a spoken "help" answer: build speaks it itself, no claude turn.
// Checks, against the real voice-svc:
//   1. the first sentence arrives as raw PCM pieces that play back to back (each starts where the one before ends, within 5 ms)
//   2. sentences after it (when the answer has more than one) come whole (mp3) with the usual 0.1 s breath between sentences
//   3. the first sound is scheduled sooner than with localStorage voiceStream = '0' (whole mp3s, the old way) on the same answer
// Usage: V=$(mktemp -d /tmp/vcwd-XXXX); eval "$(app/test/instance.sh start RESTRICT_CWD=$V VOICE_CWD=$V)"; node app/test/e2e-voice-stream.mjs "$BASE"
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { end } from './lib/end.mjs';
import { chromeExe } from './lib/browser.mjs';
const base = process.argv[2]; if (!base) { console.error('usage: e2e-voice-stream.mjs <base>'); end(2); await new Promise(() => {}); }
const exe = chromeExe(); // the newest installed headless shell (the pinned 1217 cache is gone)
const dir = mkdtempSync('/tmp/vstream-'), f = `${dir}/silence.wav`, SR = 48000, secs = 40;
{ const n = SR * secs, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); writeFileSync(f, b); }

async function run(stream) {
	const br = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
	const ctx = await br.newContext({ permissions: ['microphone'] }); const page = await ctx.newPage();
	await page.addInitScript((on) => { localStorage.voiceStream = on ? '1' : '0'; localStorage.voiceThink = '0'; }, stream);
	let session = null;
	page.on('response', async (r) => { if (r.url().includes('/api/voice/session') && r.request().method() === 'POST') { try { session = (await r.json()).id || session; } catch {} } });
	await page.goto(`${base}/voice/`); await page.waitForFunction(() => window.vad && document.getElementById('talk'));
	await page.click('#talk'); await page.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	for (let i = 0; i < 40 && !session; i++) await page.waitForTimeout(100);
	await page.waitForTimeout(800); // the events stream is open
	const t0 = await page.evaluate(() => performance.now());
	const r = await fetch(`${base}/api/voice/turn?session=${session}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'help' }) });
	const deadline = Date.now() + 20000; let plays = [];
	while (Date.now() < deadline) { plays = await page.evaluate(() => window.voiceDebug.plays()); if (new Set(plays.map((p) => p.n)).size >= 3) break; await page.waitForTimeout(200); }
	await br.close();
	return { status: r.status, plays, first: plays[0] ? plays[0].t - t0 : null };
}
let fail = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };
const a = await run(true), b = await run(false);
console.log(JSON.stringify({ streamed: a.plays.slice(0, 8).map((p) => [p.n, p.part, +p.at.toFixed(3), +p.dur.toFixed(3), p.pcm]), whole: b.plays.slice(0, 4).map((p) => [p.n, p.part, +p.at.toFixed(3), +p.dur.toFixed(3), p.pcm]) }));
check(a.status === 200 && a.plays.length > 0, `the spoken "help" was answered with audio (${a.plays.length} pieces)`);
const n1 = a.plays[0]?.n, first = a.plays.filter((p) => p.n === n1);
check(first.length >= 2 && first.every((p) => p.pcm), `the first sentence came as ${first.length} PCM pieces`);
const gaps = first.slice(1).map((p, i) => p.at - (first[i].at + first[i].dur));
check(gaps.every((g) => Math.abs(g) < 0.005), `its pieces play back to back (gaps ${gaps.map((g) => Math.round(g * 1000)).join(', ')} ms)`);
const later = a.plays.filter((p) => p.n !== n1); // the "help" answer is one long sentence today; test/voice-tts.test.mjs covers later sentences
if (later.length) {
	check(later.every((p) => !p.pcm), `the sentences after it came whole (${later.length}, mp3)`);
	const brk = later[0].at - (first.at(-1).at + first.at(-1).dur);
	check(brk >= 0.095, `with the usual breath before the next sentence (${Math.round(brk * 1000)} ms)`);
} else console.log('info: one sentence only, so "later sentences whole" is left to test/voice-tts.test.mjs');
check(b.plays.length > 0 && b.plays.every((p) => !p.pcm), 'voiceStream = 0: whole mp3s only (the old way)');
check(a.first != null && b.first != null && a.first < b.first, `first sound scheduled ${Math.round(a.first)} ms after the answer was asked for, against ${Math.round(b.first)} ms whole`);
rmSync(dir, { recursive: true, force: true });
console.log(fail ? `${fail} FAILED` : 'all ok');
end(fail ? 1 : 0);
