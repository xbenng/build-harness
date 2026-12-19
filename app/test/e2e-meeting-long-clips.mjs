// Meeting panel (2026-11-20, "meeting transcription is spotty"): long speech is cut into clips of at most ~20 s with no audio lost,
// and an upload that fails (both speech services down, build restarting) is tried again instead of being lost.
// A fake meeting-svc / voice-svc runs in this process, so the real ones (and any meeting Ben is in) are never touched.
// Usage: FAKE_SVC_PORT=8191 node app/test/e2e-meeting-long-clips.mjs <throwaway base> <fake-mic.wav>
//   the throwaway instance must run with MEETING_SVC=http://127.0.0.1:8191 VOICE_SVC=http://127.0.0.1:8191
//   fake-mic.wav: continuous speech of 25-40 s (no pause over ~0.2 s), then 20+ s of quiet; Chromium loops it. Make one with
//   ffmpeg -i testdata/fake-mic-3-readers.wav -af "silenceremove=stop_periods=-1:stop_duration=0.15:stop_threshold=-40dB,apad=pad_dur=25" -ar 16000 -ac 1 long-speech.wav
import { chromium } from 'playwright';
import http from 'node:http';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const [base, wav] = process.argv.slice(2);
const PORT = Number(process.env.FAKE_SVC_PORT || 8191);
if (!base || !wav) { console.error('usage: FAKE_SVC_PORT=8191 e2e-meeting-long-clips.mjs <base> <fake-mic.wav>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };

// the fake speech services: every clip's length from its WAV header; `failNext` answers 503 to that many /utt and /stt calls
const clips = []; let failNext = 0, failedCalls = 0;
const svc = http.createServer(async (req, res) => {
	const parts = []; for await (const c of req) parts.push(c);
	const b = Buffer.concat(parts);
	if (req.url.startsWith('/utt') || req.url.startsWith('/stt')) {
		if (failNext > 0) { if (req.url.startsWith('/stt')) failNext--; failedCalls++; res.writeHead(503); return res.end('{}'); }
		const dur = b.length > 44 ? (b.length - 44) / 32000 : 0;
		clips.push({ dur, bytes: b.length, at: Date.now() });
		res.setHeader('content-type', 'application/json');
		const emb = new Array(192).fill(0); emb[0] = 1;
		return res.end(JSON.stringify(req.url.startsWith('/utt') ? { text: `clip ${dur.toFixed(1)}`, emb, dur, ms: 1 } : { text: `clip ${dur.toFixed(1)}` }));
	}
	if (req.url === '/cluster') { const { embs } = JSON.parse(b || '{}'); res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ labels: (embs || []).map(() => 0) })); }
	res.writeHead(404); res.end('{}');
});
await new Promise((r) => svc.listen(PORT, '127.0.0.1', r));

const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json(); };
const projects = await api('GET', '/api/projects').catch(() => null);
const cwd = process.env.TEST_CWD || projects?.projects?.find((p) => p.name === 'Scratch')?.path;
const browser = await chromium.launch({
	executablePath: SHELL_EXE,
	args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required']
});
const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
let id = null;
try {
	({ id } = await api('POST', '/api/sessions', cwd ? { cwd } : {}));
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const ctx = await browser.newContext({ permissions: ['microphone'] });
	const page = await ctx.newPage();
	await page.goto(`${base}/#/s/${id}`);
	const frame = page.frameLocator('#meeting iframe');
	await frame.locator('#mic').waitFor();
	await frame.locator('#mic').click();

	console.log('-- long speech is cut, nothing lost');
	// one whole pass of the file: speech, quiet, and the start of the next pass's speech
	const quiet = await waitFor(() => clips.length && Date.now() - clips.at(-1).at > 8000 && clips.reduce((s, c) => s + c.dur, 0) > 20, 90_000);
	check('the speech arrived', quiet, `${clips.length} clips`);
	const durs = clips.map((c) => +c.dur.toFixed(1)), total = durs.reduce((s, d) => s + d, 0);
	console.log('     clip lengths (s):', durs.join(', '));
	check('no clip longer than 20.5 s', durs.every((d) => d <= 20.5), `longest ${Math.max(...durs)}`);
	check('the long stretch came in more than one clip', durs.length >= 2);
	check('cut clips are not tiny (>= 3 s each but the last)', durs.slice(0, -1).every((d) => d >= 3));
	check('all of the speech is there (25-40 s in all)', total >= 25 && total <= 40, `${total.toFixed(1)} s`);
	const want = clips.length; let shown = 0;
	for (let i = 0; i < 20 && shown < want; i++) { shown = await frame.locator('#log p.ln').count().catch(() => 0); if (shown < want) await page.waitForTimeout(250); }
	check('the panel shows a line per clip', shown >= want, `${shown} shown of ${want}`);

	console.log('-- a failed upload is tried again');
	const before = clips.length;
	failNext = 2; failedCalls = 0; // two clips' worth: /utt and /stt both fail, twice
	const got = await waitFor(() => clips.length > before, 120_000);
	check('the clip made it after the services came back', got, `${failedCalls} failed calls first`);
	check('it had really failed first (4 calls refused)', failedCalls >= 4, String(failedCalls));
	const perr = await frame.locator('#perr').textContent().catch(() => '');
	check('no "Could not transcribe" error left behind', !/Could not transcribe/.test(perr || ''), perr || '');
	await frame.locator('#mic').click();
	await ctx.close();
} finally {
	if (id) { await api('PATCH', `/api/sessions/${id}`, { meeting: false }).catch(() => {}); }
	await browser.close(); svc.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
