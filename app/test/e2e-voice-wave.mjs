// Usage: node app/test/e2e-voice-wave.mjs <throwaway base> <its scratch dir> [shot dir]
// The conversation bar's wave (voice.js wave()/waveTick()): a spoken sentence from voice-svc is the fake microphone. Checks that the
// bars are hidden while off, sway while listening, are taller while he talks, turn into hopping dots while Claude thinks, follow
// Claude's output while it speaks, and keep still (but present) under Reduce Motion. Needs voice-svc; one short Haiku turn.
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, scratch, shots = '/tmp/e2e-voice-wave'] = process.argv.slice(2);
const exe = SHELL_EXE;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
mkdirSync(shots, { recursive: true });
const SR = 48000, dir = mkdtempSync('/tmp/vwave-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const mp3 = Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Please say the word banana and nothing else.', format: 'mp3' }) })).arrayBuffer()).toString('base64');
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
const speech = await p0.evaluate(async ({ mp3, SR }) => {
	const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0)).buffer);
	const oc = new OfflineAudioContext(1, SR * (Math.ceil(dec.duration) + 40), SR); const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start(5);
	return Array.from((await oc.startRendering()).getChannelData(0));
}, { mp3, SR });
await b0.close();
const f = `${dir}/speech.wav`; writeFileSync(f, wav(speech));

const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
async function page(reduce) {
	const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 56 }, deviceScaleFactor: 2, reducedMotion: reduce ? 'reduce' : 'no-preference' });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/voice/?embed=1&session=${id}`); await p.waitForFunction(() => window.vad && document.getElementById('talk'));
	return { ctx, p, errs };
}
// bar scales (scaleY) and lifts (translateY) of the five bars, plus the state
const sample = (p) => p.evaluate(() => ({ state: document.body.dataset.state, shown: getComputedStyle(document.getElementById('wave')).display !== 'none',
	s: [...document.querySelectorAll('#wave i')].map((i) => { const m = /translateY\(([-\d.]+)px\) scaleY\(([\d.]+)\)/.exec(i.style.transform) || []; return { y: +m[1] || 0, h: +m[2] || 0 }; }) }));
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

{
	const { ctx, p, errs } = await page(false);
	let s = await sample(p); ok(s.state === 'off' && !s.shown, 'off: no wave');
	await p.click('#talk'); await p.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	// collect frames per state over the whole exchange
	const by = {}; const t0 = Date.now(); const shot = new Set();
	while (Date.now() - t0 < 40000) {
		s = await sample(p); (by[s.state] ||= []).push(s);
		if (!shot.has(s.state) && s.shown && by[s.state].length === 8) { shot.add(s.state); await p.screenshot({ path: `${shots}/${s.state}.png` }); }
		if (by.speaking?.length > 20 && s.state === 'listening') break;
		await p.waitForTimeout(60);
	}
	console.log('frames per state', Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])));
	const L = by.listening || [], H = by.hearing || [], T = by.thinking || [], S = by.speaking || [];
	ok(L.length > 5 && L.every((x) => x.shown), 'listening: the wave shows');
	const lh = L.map((x) => x.s[0].h); ok(Math.max(...lh) - Math.min(...lh) > 0.03, `listening: bars sway (${Math.min(...lh).toFixed(2)}..${Math.max(...lh).toFixed(2)})`);
	ok(H.length > 3, 'hearing: the sentence was heard');
	const lm = mean(L.flatMap((x) => x.s.map((b) => b.h))), hm = mean(H.slice(3).flatMap((x) => x.s.map((b) => b.h)));
	ok(hm > lm + 0.1, `hearing: bars jump with the voice (mean ${hm.toFixed(2)} vs listening ${lm.toFixed(2)})`);
	ok(await p.evaluate(() => window.voiceDebug.meter().mic), 'the wave reads the microphone itself (analyser on the detector source)');
	// the bars follow the voice's own shape: within one frame they differ by band, not only by the old timers
	ok(H.slice(3).some((x) => Math.max(...x.s.map((b) => b.h)) - Math.min(...x.s.map((b) => b.h)) > 0.08), 'hearing: bars take different heights (frequency bands)');
	ok(T.length > 3 && T.some((x) => x.s.some((b) => b.y < -2)), 'thinking: the dots hop');
	ok(S.length > 3, 'speaking: Claude answered aloud');
	const sh = S.flatMap((x) => x.s.map((b) => b.h)); ok(sh.length && Math.max(...sh) - Math.min(...sh) > 0.2, `speaking: bars ripple (${Math.min(...sh).toFixed(2)}..${Math.max(...sh).toFixed(2)})`);
	await p.evaluate(() => window.voiceEnd()); await p.waitForTimeout(400); s = await sample(p); // a tap on the mic mutes now
	ok(s.state === 'off' && !s.shown, 'ending it hides the wave');
	ok(!errs.length, `no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
{
	const { ctx, p, errs } = await page(true);
	await p.click('#talk'); await p.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	const a = []; for (let i = 0; i < 12; i++) { const s = await sample(p); if (s.state === 'listening') a.push(s.s[0].h); await p.waitForTimeout(80); }
	ok(a.length > 5 && Math.max(...a) - Math.min(...a) < 0.02, `Reduce Motion: no sway while listening (${a.length} frames)`);
	await p.evaluate(() => window.voiceEnd()); ok(!errs.length, `Reduce Motion: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
await b.close(); rmSync(dir, { recursive: true, force: true });
console.log('shots in', shots);
