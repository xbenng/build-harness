// Kept meeting audio (Ben, 2026-12-01: "add keeping audio"), end to end on a THROWAWAY instance this script starts itself, with a fake
// meeting-svc (a local HTTP server) so real WAV uploads are transcribed: the App Settings switch, the panel's indicator in all three layouts
// and its per-meeting switch, the Meetings page's play buttons and Play from here, the clip route (audio/mp4, Range, strict n), Re-transcribe
// and Delete audio. Screenshots in <outdir>. No model calls.
//   node app/test/e2e-meeting-audio.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';

const OUT = process.argv[2] || '/tmp/e2e-meeting-audio';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-audtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'quartz-engine');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(P, { recursive: true }); await fs.mkdir(W, { recursive: true });

function wav(secs, hz) {
	const n = Math.round(16000 * secs), b = Buffer.alloc(44 + n * 2);
	b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
	b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
	for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * hz * i / 16000)), 44 + i * 2);
	return b;
}
let word = 'heard', count = 0, delay = 0; // delay: a SLOW meeting-svc (real Whisper takes seconds per clip)
const svc = http.createServer((req, res) => { req.resume(); req.on('end', () => setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: `${word} ${++count}`, emb: [1, 0.1 * count, 0, 0], dur: 4 })); }, delay)); });
await new Promise((r) => svc.listen(0, '127.0.0.1', r));

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'MEETING_GAP_MS=2000', 'MEETING_MINUTES=0', `MEETING_SVC=http://127.0.0.1:${svc.address().port}`, `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); svc.close(); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const upload = (id, w, at) => fetch(`${BASE}/api/meeting/${id}/audio?src=mic&at=${at}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: w }).then((r) => r.status);
const errs = [], browser = await launch();
try {
	const { j: { id } } = await api('POST', '/api/sessions', { cwd: PROJ });
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const now = Date.now(), t0 = now - 300_000;
	// ---- three real uploads (kept: the default), then a note long after so that meeting is over
	for (let i = 0; i < 3; i++) check(`upload ${i} accepted`, (await upload(id, wav(1.2, 300 + 80 * i), t0 + i * 400)) === 200);
	await api('POST', `/api/meeting/${id}/line`, { who: 'Ben', text: 'a typed note, no audio', at: t0 + 60_000 });
	const first = await waitFor(async () => { const r = await api('GET', '/api/meetings?limit=10'); const m = r.j.meetings?.find((x) => x.lines === 3 || x.to - x.from === 3); return m && !m.live ? m : null; }, { timeout: 8000 });
	check('the first meeting is over and has three lines', Boolean(first), JSON.stringify((await api('GET', '/api/meetings')).j.meetings?.map((m) => [m.from, m.to, m.live])));
	if (!first) throw new Error('no meeting');
	const D = await waitFor(async () => { const d = (await api('GET', `/api/meetings/${first.mid}`)).j; return d.audioLines === 3 ? d : null; }, { timeout: 8000 });
	check('detail rows carry audio: true for the three spoken lines, not the note', Boolean(D) && D.transcript.filter((l) => l.audio).length === 3, JSON.stringify(D?.transcript?.map((l) => l.audio)));
	await waitFor(async () => Boolean(await fs.stat(path.join(D.paths.folder, 'audio', '2.m4a')).catch(() => null)), { timeout: 5000 });
	const clip = (n, h = {}) => fetch(`${BASE}/api/meetings/${first.mid}/audio/${n}`, { headers: h });
	const r1 = await clip(1), body1 = Buffer.from(await r1.arrayBuffer());
	check('clip route: 200 audio/mp4, an MP4 file, Accept-Ranges', r1.status === 200 && r1.headers.get('content-type') === 'audio/mp4' && body1.subarray(4, 8).toString() === 'ftyp' && r1.headers.get('accept-ranges') === 'bytes' && r1.headers.get('cache-control') === 'no-store', `${r1.status} ${r1.headers.get('content-type')}`);
	const rr = await clip(1, { range: 'bytes=0-9' });
	check('clip route: Range gives 206 with the right length', rr.status === 206 && (await rr.arrayBuffer()).byteLength === 10 && rr.headers.get('content-range') === `bytes 0-9/${body1.length}`);
	check('clip route: an unsatisfiable range is 416', (await clip(1, { range: 'bytes=99999999-' })).status === 416);
	const bad = await Promise.all(['3', '99', '-1', '1.5', 'x', '..%2F1', '0001x'].map((n) => clip(n).then((r) => r.status)));
	check('clip route: the note line, unknown, negative, fractional and odd names are 404', bad.every((s) => s === 404), bad.join());
	check('clip route: another meeting id is 404', (await fetch(`${BASE}/api/meetings/deadbeef/audio/1`)).status === 404);
	const dataDir = path.join(vars.D, 'data', 'meetings');
	check('files: <session>.audio/<n>.m4a and the folder link are the same file', await (async () => { const a = await fs.stat(path.join(dataDir, `${id}.audio`, '0.m4a')).catch(() => null), b = await fs.stat(path.join(D.paths.folder, 'audio', '0.m4a')).catch(() => null); return Boolean(a && b) && a.ino === b.ino; })());

	// ---- the panel: the indicator in side, tall and strip layouts; a per-meeting switch; follows the setting
	const live = (await api('GET', `/api/meetings?limit=10`)).j.meetings.find((m) => m.live);
	const pp = await (await ctx(browser, 'desktop')).newPage();
	pp.on('pageerror', (e) => errs.push(`panel: ${e.message}`));
	await pp.goto(`${BASE}/meeting/?session=${id}`); await pp.waitForSelector('#keep:not([hidden])', { timeout: 10000 });
	const kt = () => pp.locator('#keeptxt').textContent();
	for (const mode of ['side', 'tall', 'strip']) {
		await pp.evaluate((m) => window.meetingLayout(m, m !== 'strip'), mode); await sleep(150);
		check(`panel ${mode}: the indicator shows "Audio kept"`, (await pp.locator('#keep').isVisible()) && (await kt()) === 'Audio kept' && (await pp.locator('#keep.on').count()) === 1, await kt());
		const box = await pp.locator('#keep').boundingBox(), vp = pp.viewportSize();
		check(`panel ${mode}: it is inside the window`, box && box.x >= 0 && box.x + box.width <= vp.width && box.height > 10);
		await pp.screenshot({ path: `${OUT}/panel-${mode}-kept.png` });
	}
	await api('PUT', '/api/prefs', { keepAudio: false });
	check('panel: follows the App Settings pick while the meeting has none of its own', Boolean(await waitFor(async () => (await kt()) === 'Audio not kept', { timeout: 4000 })));
	await pp.evaluate(() => window.meetingLayout('strip', false)); await pp.screenshot({ path: `${OUT}/panel-strip-notkept.png` });
	await api('PUT', '/api/prefs', { keepAudio: true });
	await waitFor(async () => (await kt()) === 'Audio kept', { timeout: 4000 });
	await pp.click('#keep');
	check('panel: a tap turns audio off for this meeting only', Boolean(await waitFor(async () => (await kt()) === 'Audio not kept', { timeout: 4000 })));
	const nClips = async () => (await fs.readdir(path.join(dataDir, `${id}.audio`))).length;
	const before = await nClips();
	check('upload with audio off: ok, and no clip is written', (await upload(id, wav(1.2, 500), Date.now() - 1000)) === 200 && (await sleep(700), await nClips()) === before, `${before} -> ${await nClips()}`);
	await api('PUT', '/api/prefs', { keepAudio: false }); await sleep(300);
	check('his own pick beats a later setting', (await kt()) === 'Audio not kept');
	await pp.click('#keep'); await waitFor(async () => (await kt()) === 'Audio kept', { timeout: 4000 });
	await api('PUT', '/api/prefs', { keepAudio: true });
	const bk = await api('PUT', '/api/prefs', { keepAudio: 'yes' });
	check('prefs: a non-boolean keepAudio is refused', bk.status === 400);
	await pp.close();
	void live;

	// ---- the Meetings page
	for (const kind of ['phone', 'desktop']) { // the desktop pass last: it re-transcribes and deletes
		const page = await (await ctx(browser, kind)).newPage(), K = (s) => `${kind}: ${s}`;
		page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
		await page.goto(`${BASE}/#/meetings/${first.mid}`); await page.waitForSelector('.mtg-head', { timeout: 15000 });
		await page.click('.mtab[data-tab=transcript]');
		await page.waitForSelector('.mtg-play');
		check(K('three play buttons, one per spoken line'), (await page.locator('.mtg-tr .mtg-play').count()) === 3 && (await page.locator('.mtg-tr .ln').count()) === 3);
		check(K('audio bar: "Audio kept for 3 lines", Play all, Re-transcribe, Delete audio'), /Audio kept for 3 lines/.test(await page.locator('.mtg-audio').textContent()) && (await page.locator('#mtg-playall, #mtg-retr, #mtg-delaud').count()) === 3);
		await page.screenshot({ path: `${OUT}/${kind}-meetings-audio.png` });
		// the ▶ and the speaker editor's ⋯ share one row; the ⋯ sheet offers Play from here for a line with audio, the ▶'s long press does not open it
		if (await page.locator('.mtg-tr .ln[data-n="1"] .spk-more').count()) {
			const box = (sel) => page.locator(`.mtg-tr .ln[data-n="1"] ${sel}`).boundingBox();
			const [pb, mb] = [await box('.mtg-play'), await box('.spk-more')];
			check(K('▶ and ⋯ do not overlap on a row'), pb.x + pb.width <= mb.x || mb.x + mb.width <= pb.x, JSON.stringify([pb, mb]));
			await page.locator('.mtg-tr .ln[data-n="1"] .spk-more').click(); await page.waitForSelector('#sheet .optlist');
			check(K('⋯ sheet: has Play from here'), (await page.locator('#sheet .optlist').textContent()).includes('Play from here'));
			await page.locator('#sheet .optlist [role=option]', { hasText: 'Play from here' }).click();
			await waitFor(async () => (await page.locator('.mtg-tr .ln.playing').count()) === 1);
			check(K('⋯ sheet: Play from here plays the line'), (await page.locator('.mtg-tr .ln[data-n="1"].playing').count()) === 1);
			await page.locator('.mtg-tr .ln[data-n="1"] .mtg-play').click(); // stop
		} else check(K('⋯ line button present on lines with a voice'), false, 'no .spk-more');
		// Play from here: the menu, then lines 1 and 2 play in order
		await page.evaluate(() => { window.__seen = []; new MutationObserver(() => { const n = document.querySelector('#mt-body .ln.playing')?.dataset.n; if (n !== undefined && window.__seen.at(-1) !== n) window.__seen.push(n); }).observe(document.getElementById('mt-body'), { subtree: true, attributes: true, attributeFilter: ['class'] }); });
		await page.locator('.mtg-tr .ln[data-n="1"] .mtg-play').click({ button: 'right' });
		await page.waitForSelector('#sheet .optc');
		check(K('line menu: Play from here, Play this line'), (await page.locator('#sheet .optc b').allTextContents()).join() === 'Play from here,Play this line');
		await page.locator('#sheet .optc', { hasText: 'Play from here' }).click();
		await waitFor(async () => (await page.locator('.mtg-tr .ln.playing').count()) === 1, { timeout: 5000 });
		check(K('the current line is highlighted while it plays'), (await page.locator('.mtg-tr .ln.playing .mtg-play').textContent()) === '■');
		await page.screenshot({ path: `${OUT}/${kind}-meetings-playing.png` });
		const order = await waitFor(async () => { const s = await page.evaluate(() => window.__seen); return s.length >= 2 ? s : false; }, { timeout: 12000 });
		check(K('Play from here goes on to the next line in order (1 then 2)'), Array.isArray(order) && order[0] === '1' && order[1] === '2', JSON.stringify(order));
		await waitFor(async () => (await page.locator('.mtg-tr .ln.playing').count()) === 0, { timeout: 8000 });
		check(K('it ends after the last line'), (await page.locator('.mtg-tr .ln.playing').count()) === 0);
		// stop: one player at a time
		await page.locator('.mtg-tr .ln[data-n="0"] .mtg-play').click();
		await page.locator('.mtg-tr .ln[data-n="2"] .mtg-play').click();
		await waitFor(async () => (await page.locator('.mtg-tr .ln.playing').count()) === 1, { timeout: 3000 });
		check(K('one player: starting another line replaces it'), (await page.locator('.mtg-tr .ln.playing').getAttribute('data-n')) === '2');
		await page.locator('.mtg-tr .ln[data-n="2"] .mtg-play').click();
		check(K('the button stops it'), Boolean(await waitFor(async () => (await page.locator('.mtg-tr .ln.playing').count()) === 0, { timeout: 3000 })));

		if (kind === 'desktop') {
			// ---- re-transcribe with new words
			word = 'better'; count = 0; delay = 2500; // 2.5 s a clip: longer than the 1.5 s poll, so the page must keep polling by itself
			await page.click('#mtg-retr');
			const seen = new Set(); const t0 = Date.now();
			while (Date.now() - t0 < 40000) { const t = await page.locator('.mtg-audio').textContent(); for (const m of t.matchAll(/Re-transcribing (\d)\/3/g)) seen.add(m[1]); if (/Re-transcribed 3 lines: 3 changed/.test(t)) break; await sleep(250); }
			delay = 0;
			check(K('re-transcribe with a slow service: the counter advances on its own (no reload) to the end'), seen.size >= 2 && /Re-transcribed 3 lines: 3 changed/.test(await page.locator('.mtg-audio').textContent()), `seen ${[...seen]}`);
			check(K('re-transcribe: result line and the new words on the page'), /Re-transcribed 3 lines: 3 changed/.test(await page.locator('.mtg-audio').textContent()) && /better 1/.test(await page.locator('.mtg-tr').textContent()), await page.locator('.mtg-audio').textContent());
			check(K('re-transcribe: offers Write minutes after, runs nothing itself'), (await page.locator('#mtg-retr-minutes').count()) === 1);
			const tr = await fs.readFile(D.paths.transcript, 'utf8');
			check('re-transcribe: transcript.md has the new words; the fingerprints are all still there', /better 1/.test(tr) && (await fs.readFile(path.join(dataDir, `${id}.emb.jsonl`), 'utf8')).trim().split('\n').length === 4);
			await page.screenshot({ path: `${OUT}/desktop-meetings-retranscribed.png` });
			// ---- delete audio
			await page.click('#mtg-delaud'); await page.waitForSelector('#mtg-delaud-yes');
			await page.screenshot({ path: `${OUT}/desktop-meetings-delete-sheet.png` });
			await page.click('#mtg-delaud-yes');
			await waitFor(async () => (await page.locator('.mtg-play').count()) === 0, { timeout: 8000 });
			check(K('delete: the play buttons are gone, the transcript stays'), (await page.locator('.mtg-play').count()) === 0 && (await page.locator('.mtg-tr .ln').count()) === 3);
			check('delete: the clip route is 404 and both files are gone', (await clip(1)).status === 404 && !(await fs.stat(path.join(D.paths.folder, 'audio')).catch(() => null)) && !(await fs.readdir(path.join(dataDir, `${id}.audio`))).some((f) => /^[012]\./.test(f)));
		}
		await page.close();
	}

	// ---- App Settings: the switch
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		await page.goto(BASE + '/'); await page.waitForSelector('#menu, #open-settings', { timeout: 15000 });
		if (!(await page.locator('#open-settings').isVisible())) await page.click('#menu');
		await page.click('#open-settings'); await page.waitForSelector('#app-settings'); await openAllSettings(page); // the grouped Settings sheet folds Voice & meetings by default
		const grp = page.locator('#app-settings [aria-label="Keep meeting audio"]');
		check('settings: Keep meeting audio defaults to keeping', (await grp.locator('.optc.on').getAttribute('data-value')) === 'keep');
		check('settings: the hint says where it lives, the size and the consent point', /this machine and in its state backups/.test(await page.locator('#app-settings').textContent()) && /MB per hour/.test(await page.locator('#app-settings').textContent()) && /consent/.test(await page.locator('#app-settings').textContent()));
		await grp.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/desktop-keep-setting.png` });
		await grp.locator('.optc[data-value="drop"]').click();
		check('settings: choosing "Do not keep it" saves the pref', Boolean(await waitFor(async () => (await api('GET', '/api/prefs')).j.keepAudio === false, { timeout: 5000 })));
		await api('POST', `/api/meeting/${id}/keep`, { keep: null }); // back to following the setting
		const a0 = await fs.readdir(path.join(dataDir, `${id}.audio`)).then((x) => x.length, () => 0);
		await upload(id, wav(1, 700), Date.now() - 500); await sleep(800);
		check('settings off: a new upload writes no audio', (await fs.readdir(path.join(dataDir, `${id}.audio`)).then((x) => x.length, () => 0)) === a0);
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close(); svc.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { encoding: 'utf8' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
