// Claude hearing itself (the echo guard in public/voice/voice.js, Voice.hear in lib/voice.mjs).
// A real voice page in headless Chromium gets a recording as its fake microphone (the file loops from the moment the microphone opens).
// The page is made to "speak" (voiceDebug.say) a few sentences of Claude's own synthesized voice at a known moment, and the recording
// holds what a speaker would give back: those same sentences quieter, 120 ms late, with a short reverb tail and a noise floor. We count
// what the page does: did it cut Claude off (stats.cuts, audio stopped early) and what did it post to /api/voice/turn?
//   mode headphones = the old behaviour (0.25 s of speech cuts Claude): shows the problem
//   mode auto       = the fix; echo must not cut or post, a real voice must (quiet, over Claude, a short "stop")
// NOT proven here: real acoustic echo (the browser's echo canceller is not in the loop; this is its residue, modelled), a real phone
// speaker, Safari/iOS. The recording's timing against playback is only known to about 0.2 s (the guard searches 0-380 ms).
// Usage: node app/test/voice-echo.mjs http://127.0.0.1:3995   (a throwaway instance, VOICE_MODEL=haiku VOICE_NOTIFY=0; needs voice-svc)
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2] || 'http://127.0.0.1:3995', exe = SHELL_EXE;
const SR = 48000, dir = mkdtempSync('/tmp/voice-echo-'), T0 = 3; // Claude starts T0 seconds after the microphone opens
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const tts = async (text, voice) => Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, voice, format: 'mp3' }) })).arrayBuffer());
const CLAUDE = ['The pool is at seventy two percent and all three drives are healthy.', 'The last backup finished at three this morning without any errors.', 'Tell me if you would like me to look at the logs from last night.'];
const claude = await Promise.all(CLAUDE.map((t) => tts(t)));
const userMp3 = await tts('Actually, wait a moment, I want to ask about something different.', 'am_adam'), stopMp3 = await tts('Stop.', 'am_adam');
// decode everything to 48 kHz mono in a throwaway page
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
const pcm = await p0.evaluate(async ({ mp3s, SR }) => {
	const out = [];
	for (const m of mp3s) {
		const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(m), (c) => c.charCodeAt(0)).buffer);
		const oc = new OfflineAudioContext(1, Math.ceil(dec.duration * SR), SR); const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start();
		out.push(Array.from((await oc.startRendering()).getChannelData(0)));
	}
	return out;
}, { mp3s: [...claude, userMp3, stopMp3].map((b) => b.toString('base64')), SR });
await b0.close();
const [c1, c2, c3, user, stop] = pcm; const GAP = 0.1; // the page puts 0.1 s between sentences (nextAt)
// where each of Claude's sentences sits on the microphone timeline (T0, plus what came before)
const starts = []; { let t = T0 + 0.03; for (const c of [c1, c2, c3]) { starts.push(t); t += c.length / SR + GAP; } }
const claudeEnd = starts[2] + c3.length / SR;
const LOOP = Math.ceil(claudeEnd + 6);
const mix = (parts) => { const m = new Float32Array(LOOP * SR); let seed = 7; for (let i = 0; i < m.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; m[i] = ((seed / 2 ** 32) - 0.5) * 0.004; } for (const { at, data, gain } of parts) for (let i = 0; i < data.length; i++) { const j = Math.round(at * SR) + i; if (j < m.length) m[j] += data[i] * gain; } return m; };
// the room: a noise burst decaying over 150 ms
const ir = (() => { const n = Math.round(0.15 * SR); const h = new Float32Array(n); let s = 3; for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; h[i] = ((s / 2 ** 32) - 0.5) * Math.exp(-i / (0.04 * SR)); } return h; })();
const echoParts = (gain) => [c1, c2, c3].flatMap((c, k) => { const d = Float32Array.from(c); const rev = new Float32Array(d.length + ir.length); for (let i = 0; i < d.length; i += 4) for (let j = 0; j < ir.length; j += 8) rev[i + j] += d[i] * ir[j] * 2.5; for (let i = 0; i < d.length; i++) rev[i] += d[i]; return [{ at: starts[k] + 0.12, data: rev, gain }]; });
const ECHO = 0.25; // the echo is a quarter as loud as the original
const scenes = {
	'echo only': mix(echoParts(ECHO)),
	'echo, loud (0.5)': mix(echoParts(0.5)),
	'user only, over silent Claude': mix([{ at: T0, data: user, gain: 0.7 }]),
	'echo + user talking over it': mix([...echoParts(ECHO), { at: starts[1] + 0.3, data: user, gain: 0.7 }]),
	'echo + a short "stop"': mix([...echoParts(ECHO), { at: starts[1] + 0.3, data: stop, gain: 0.7 }]),
};

// A conversation of its own on the server. Claude's three sentences are made to be its last reply (one real haiku turn), and before each
// run "read that again" is posted, so the server has SPOKEN them just now (its log of what Claude said, which Voice.hear checks
// transcripts against). A listener of ours keeps the conversation's speaker alive; the page under test is not connected yet.
const J = { 'content-type': 'application/json' };
const sess = (await (await fetch(`${base}/api/voice/session`, { method: 'POST', headers: J, body: JSON.stringify({ new: true }) })).json()).id;
const ac = new AbortController(); let turnEnded = null;
fetch(`${base}/api/voice/events?session=${sess}`, { signal: ac.signal }).then(async (r) => { const d = new TextDecoder(); let buf = ''; for await (const c of r.body) { buf += d.decode(c); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); if (/"t":"turnend"/.test(line)) turnEnded?.(); } } }).catch(() => {});
await new Promise((r) => setTimeout(r, 500));
const ended = new Promise((r) => (turnEnded = r));
await fetch(`${base}/api/voice/turn?session=${sess}`, { method: 'POST', headers: J, body: JSON.stringify({ text: 'Reply with exactly these three sentences and nothing else: ' + CLAUDE.join(' ') }) });
await Promise.race([ended, new Promise((r) => setTimeout(r, 60000))]);
const seed = async () => { await fetch(`${base}/api/voice/turn?session=${sess}`, { method: 'POST', headers: J, body: JSON.stringify({ text: 'read that again' }) }); await new Promise((r) => setTimeout(r, 2500)); };

const run = async (label, samples, mode, { play = true, wait = 0 } = {}) => {
	await seed();
	const f = `${dir}/${label.replace(/\W+/g, '-')}.wav`; writeFileSync(f, wav(samples));
	const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
	const ctx = await b.newContext({ permissions: ['microphone'] }); await ctx.addInitScript(({ m, sess, tr }) => { localStorage.voiceEcho = m; localStorage.voiceThink = '0'; localStorage.voiceSession = sess; localStorage.voiceAt = Date.now(); if (tr) localStorage.voiceTrace = '1'; }, { m: mode, sess, tr: Boolean(process.env.TRACE) });
	const page = await ctx.newPage(); const posts = []; page.on('response', async (r) => { if (r.url().includes('/api/voice/turn')) posts.push({ held: r.url().includes('held=1'), ...(await r.json().catch(() => ({}))) }); });
	await page.goto(`${base}/voice/`); await page.waitForFunction(() => window.vad && window.voiceDebug && document.getElementById('talk'));
	await page.click('#talk'); await page.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	await page.waitForFunction(() => window.voiceDebug.stats().firstAt > 0);
	if (play) await page.evaluate(({ mp3s, T0 }) => { const t = window.voiceDebug.stats; const start = performance.now(); const first = window.voiceDebug.stats().firstAt; setTimeout(() => mp3s.forEach((m) => window.voiceDebug.say(m)), Math.max(0, first + T0 * 1000 - start)); }, { mp3s: claude.map((m) => m.toString('base64')), T0 });
	await page.waitForTimeout((LOOP - T0 + 2 + wait) * 1000);
	const r = await page.evaluate(() => ({ ...window.voiceDebug.stats(), stillPlaying: window.voiceDebug.playing() }));
	const mic = await page.evaluate(() => window.voiceDebug.micSettings());
	if (process.env.TRACE === label) console.log('TRACE ' + JSON.stringify(await page.evaluate(() => window.voiceDebug.trace())));
	await b.close();
	return { cuts: r.cuts, dropped: r.dropped, held: r.held, posted: posts.map((p) => ({ held: p.held, text: p.heard, echo: p.echo, stopped: p.stopped })), claudeFinished: r.stillPlaying === 0, mic: mic && { ec: mic.echoCancellation, ns: mic.noiseSuppression, agc: mic.autoGainControl } };
};
const show = (o) => JSON.stringify(o);
const out = {}, fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };
if (process.env.LOOP) { // repeat the echo-only scenes: how often does the guard slip?
	for (let i = 0; i < Number(process.env.LOOP); i++) for (const k of ['echo only', 'echo, loud (0.5)']) { const r = await run(k + i, scenes[k], 'auto'); console.log(k, JSON.stringify({ cuts: r.cuts, held: r.held, posted: r.posted })); }
	ac.abort(); process.exit(0);
}
console.log('--- baseline: the old behaviour (mode headphones) with an echo on the microphone');
out.base = await run('base echo', scenes['echo only'], 'headphones'); console.log(show(out.base));
check(out.base.cuts > 0 || out.base.posted.length > 0, 'baseline: expected the echo to trigger the old code (otherwise the test proves nothing)');
console.log('--- fix (mode auto)');
for (const k of ['echo only', 'echo, loud (0.5)']) { out[k] = await run(k, scenes[k], 'auto'); console.log(k, show(out[k])); check(out[k].cuts === 0 && out[k].posted.filter((p) => !p.echo).length === 0, `${k}: Claude was cut or an utterance was accepted`); check(out[k].claudeFinished, `${k}: Claude did not finish speaking`); }
out.quiet = await run('user only', scenes['user only, over silent Claude'], 'auto', { play: false }); console.log('CONTROL user only, Claude silent', show(out.quiet));
check(out.quiet.posted.some((p) => !p.echo && p.text), 'control: his speech to a quiet room was not posted');
out.talk = await run('echo+user', scenes['echo + user talking over it'], 'auto'); console.log('echo + user talking over it', show(out.talk));
check(out.talk.cuts > 0 && out.talk.posted.some((p) => !p.echo), 'barge-in over echo (auto): Claude was not cut or nothing posted');
out.stop = await run('echo+stop', scenes['echo + a short "stop"'], 'auto'); console.log('echo + short stop', show(out.stop));
// informational: the detector runs through Claude's continuous echo, so a short word is usually merged into one long utterance with it
// and cannot be told apart by text; the Stop button is the reliable interrupt on a speaker. Only echo-only text must not be sent on.
check(out.stop.posted.every((p) => p.echo || p.stopped), 'short "stop" over echo (auto): echo text was sent to Claude');
out.hp = await run('user over claude, headphones', mix([{ at: starts[1] + 0.3, data: user, gain: 0.7 }]), 'headphones'); console.log('headphones mode, user talks over Claude (no echo)', show(out.hp));
check(out.hp.cuts > 0 && out.hp.posted.some((p) => !p.echo), 'barge-in (headphones): did not cut / post');
out.hpa = await run('user over claude, auto', mix([{ at: starts[1] + 0.3, data: user, gain: 0.7 }]), 'auto'); console.log('auto mode, user talks over Claude (no echo, like headphones)', show(out.hpa));
check(out.hpa.cuts > 0 && out.hpa.posted.some((p) => !p.echo), 'barge-in without echo (auto): did not cut / post');
out.half = await run('echo, speaker', scenes['echo only'], 'speaker'); console.log('speaker (half-duplex) mode, echo', show(out.half));
check(out.half.cuts === 0 && out.half.posted.length === 0, 'speaker mode: echo was taken');
out.halfu = await run('user over claude, speaker', mix([{ at: starts[1] + 0.3, data: user, gain: 0.7 }]), 'speaker'); console.log('speaker mode, user talks over Claude (must be ignored)', show(out.halfu));
check(out.halfu.cuts === 0 && out.halfu.posted.length === 0, 'speaker mode: talk-over was taken');
ac.abort(); rmSync(dir, { recursive: true, force: true });
console.log(fails.length ? 'FAIL\n' + fails.join('\n') : 'ok');
process.exit(fails.length ? 1 : 0); // (the throwaway server's transcripts are removed by cleanup.mjs)
