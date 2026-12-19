// Usage: node app/test/e2e-voice-mute.mjs <throwaway base> <its scratch dir> [shot dir]
// The conversation bar's mute (voice.js setMuted(), Ben 2026-11-18: "the listening bar should show tap to mute, and indicate muted even
// when thinking"). A spoken sentence from voice-svc, looping, is the fake microphone. Checks: listening says "tap to mute"; a tap mutes
// (struck-out mic, aria-pressed, the microphone track is let go, the looping speech is not heard); a message sent to the chat while
// muted shows "Muted · Thinking…" / "Muted · Speaking…" with the struck-out mic; a second tap unmutes and the speech is heard again;
// the composer's toggle still ends the conversation. Needs voice-svc; one short Haiku turn.
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch, shots = '/tmp/e2e-voice-mute'] = process.argv.slice(2);
const exe = SHELL_EXE;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
mkdirSync(shots, { recursive: true });
const SR = 48000, dir = mkdtempSync('/tmp/vmute-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const mp3 = Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Please say the word banana and nothing else.', format: 'mp3' }) })).arrayBuffer()).toString('base64');
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
// speech at 2 s, then 6 s of quiet: loops every ~11 s
const speech = await p0.evaluate(async ({ mp3, SR }) => {
	const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0)).buffer);
	const oc = new OfflineAudioContext(1, SR * (Math.ceil(dec.duration) + 8), SR); const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start(2);
	return Array.from((await oc.startRendering()).getChannelData(0));
}, { mp3, SR });
await b0.close();
const f = `${dir}/speech.wav`; writeFileSync(f, wav(speech));

const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 56 }, deviceScaleFactor: 2 });
await ctx.addInitScript(() => { // count live microphone tracks
	const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__tracks = [];
	navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); window.__tracks.push(...s.getAudioTracks()); return s; };
});
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`${base}/voice/?embed=1&session=${id}`); await p.waitForFunction(() => window.vad && document.getElementById('talk'));
const look = () => p.evaluate(() => {
	const vis = (sel) => getComputedStyle(document.querySelector(sel)).display !== 'none';
	return { state: document.body.dataset.state, muted: document.body.hasAttribute('data-muted'), text: document.getElementById('status').textContent,
		mic: vis('#talk .mic'), micoff: vis('#talk .micoff'), stop: vis('#talk .stop'), pressed: document.getElementById('talk').getAttribute('aria-pressed'),
		label: document.getElementById('talk').getAttribute('aria-label'), live: window.__tracks.filter((t) => t.readyState === 'live').length };
});
const waitFor = (fn, arg, t = 30000) => p.waitForFunction(fn, arg, { timeout: t }).then(() => true, () => false);

await p.click('#talk');
ok(await waitFor(() => document.body.dataset.state === 'listening'), 'starts listening');
let s = await look();
ok(s.text.startsWith('Listening · tap to mute'), `listening says tap to mute ("${s.text}")`);
ok(s.mic && !s.micoff && !s.stop && s.pressed === 'false' && s.label === 'Mute the microphone', 'live mic icon, not pressed');
ok(s.live >= 1, `the microphone is open (${s.live} live track)`);
await p.screenshot({ path: `${shots}/listening.png` });

await p.click('#talk'); await p.waitForTimeout(800); s = await look();
ok(s.muted && s.text.startsWith('Muted · tap to unmute'), `a tap mutes ("${s.text}")`);
ok(!s.mic && s.micoff && s.pressed === 'true' && s.label === 'Unmute the microphone', 'struck-out mic, pressed');
ok(s.live === 0, `the microphone is let go (${s.live} live tracks)`);
ok(await p.evaluate(() => window.voiceMuted()), 'voiceMuted() says so');
await p.screenshot({ path: `${shots}/muted.png` });
// the looping sentence plays within 11 s: it must not be heard
const heard = await waitFor(() => document.body.dataset.state === 'hearing', null, 13000);
ok(!heard, 'muted: the looping speech is not heard');

// a message typed in the chat while muted: thinking and speaking keep "Muted" and the struck-out mic
await api('POST', `/api/sessions/${id}/messages`, { text: 'Reply with exactly one short sentence: the word banana.' });
ok(await waitFor(() => document.body.dataset.state === 'thinking', null, 20000), 'Claude thinks');
s = await look();
ok(s.muted && s.text.startsWith('Muted · ') && /Thinking|Working/.test(s.text) && s.micoff && !s.mic, `thinking shows muted ("${s.text}")`);
await p.screenshot({ path: `${shots}/muted-thinking.png` });
if (await waitFor(() => document.body.dataset.state === 'speaking', null, 40000)) {
	s = await look(); ok(s.muted && s.text === 'Muted · Speaking…' && s.micoff, `speaking shows muted ("${s.text}")`);
	await p.screenshot({ path: `${shots}/muted-speaking.png` });
} else ok(false, 'Claude spoke');
await waitFor(() => document.body.dataset.state === 'listening', null, 40000);
s = await look(); ok(s.muted && s.text.startsWith('Muted · tap to unmute'), `back to muted listening after the turn ("${s.text}")`);

await p.click('#talk'); s = await look(); ok(!s.muted && s.label === 'Mute the microphone', `the unmute shows at once, before the microphone opens ("${s.text}")`);
await p.waitForTimeout(1500); s = await look();
ok(!s.muted && s.text.startsWith('Listening · tap to mute') && s.mic && s.live >= 1, `a second tap unmutes and reopens the mic ("${s.text}", ${s.live} live)`);
ok(await waitFor(() => document.body.dataset.state === 'hearing', null, 14000), 'unmuted: the speech is heard again');

// muting in the middle of his sentence (review): the cut-short utterance must not leave Claude's audio switched off
await p.waitForTimeout(700); ok(await p.evaluate(() => document.body.dataset.state === 'hearing'), 'still in the sentence');
await p.click('#talk'); await p.waitForTimeout(400); s = await look();
ok(s.muted && s.state !== 'hearing' && s.live === 0, `muting mid-sentence stops hearing and lets go ("${s.text}")`);
await p.waitForTimeout(4000); // the sentence would have ended by now: nothing may be posted
await api('POST', `/api/sessions/${id}/messages`, { text: 'Reply with exactly one short sentence: the word apple.' });
ok(await waitFor(() => document.body.dataset.state === 'speaking', null, 45000), 'after muting mid-sentence Claude still speaks');
s = await look(); ok(s.muted && s.text === 'Muted · Speaking…', `and it shows muted ("${s.text}")`);
await waitFor(() => document.body.dataset.state === 'listening', null, 40000);
// rapid taps settle on the last one, with the microphone matching
await p.click('#talk'); await p.waitForTimeout(1500); s = await look(); ok(!s.muted && s.live === 1, `unmuted again first (${s.live} live)`);
for (let i = 0; i < 5; i++) await p.click('#talk');
await p.waitForTimeout(2500); s = await look();
ok(s.muted && s.live === 0, `five quick taps end muted with the microphone let go (${s.live} live)`);
await p.click('#talk'); await p.click('#talk'); await p.waitForTimeout(2500); s = await look();
ok(s.muted && s.live === 0, `unmute then mute at once: still let go (${s.live} live)`);
// end while an unmute is still opening the microphone
await p.click('#talk'); await p.evaluate(() => window.voiceEnd()); await p.waitForTimeout(2500); s = await look();
ok(s.state === 'off' && s.live === 0, `ending while unmuting leaves no microphone open (${s.live} live)`);
await p.click('#talk'); await waitFor(() => document.body.dataset.state === 'listening');

await p.evaluate(() => window.voiceEnd()); await p.waitForTimeout(500); s = await look();
ok(s.state === 'off' && !s.muted && s.text === 'Tap the mic to talk', 'voiceEnd() ends the conversation');
await p.click('#talk'); await waitFor(() => document.body.dataset.state === 'listening');
s = await look(); ok(!s.muted, 'a new conversation starts unmuted');
await p.evaluate(() => window.voiceEnd());
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await b.close(); rmSync(dir, { recursive: true, force: true });
await api('PATCH', `/api/sessions/${id}`, { convo: false }).catch(() => {});
console.log('shots in', shots);
