// Claude's voice volume and mute (task board, 2026-12-19; js/speech-vol.js), on a THROWAWAY instance, no claude turn, no voice-svc:
//  1. App Settings → Voice & meetings → Spoken replies: default 100 %, not muted; a drag saves localStorage.voiceVol, the mute box
//     voiceMute and disables the slider; desktop and phone layouts.
//  2. Read aloud's gain node (speechOut, the one Read aloud and Try it play through) starts at the saved level and glides to a new one
//     (squared: 50 % = 0.25), mute = 0.
//  3. The keys: ⌃⇧, quieter by 10, ⌃⇧. louder, ⌃⌥. mute / unmute, each with a toast; turning it up or down unmutes.
//  4. The voice page (/voice/, the conversation bar's page): its output gain starts at the saved level when a conversation starts, follows
//     a change made in another page of the same browser (the storage event) and its own sheet's slider and mute.
//  5. The iPhone app: the values also go over the bridge ({t:'prefs', speechVolume, speechMute}); an app that does not report
//     speechVolume gets the note.
//  6. Reopening Settings adds no listener.
// Usage: node app/test/e2e-speech-vol.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-speech-vol.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-speech-vol.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
const SEC = '#app-settings .sset[data-s="speech-vol"]';
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.01;
let browser;
const openSettings = async (page) => {
	await page.evaluate(() => document.getElementById('open-settings').click());
	await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page); await page.waitForSelector(`${SEC} input[type=range]`);
};
const closeSheet = (page) => page.evaluate(() => document.querySelector('#sheet .sheet-close, #sheet .close')?.click());
try {
	browser = await launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
	for (const kind of ['desktop', 'phone']) {
		const c = await ctx(browser, kind), page = await c.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await c.addInitScript(() => { window.__svl = 0; const add = EventTarget.prototype.addEventListener; EventTarget.prototype.addEventListener = function (t, ...a) { if (t === 'build-speech-vol') window.__svl++; return add.call(this, t, ...a); }; });
		await page.goto(base + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await sleep(600);
		await openSettings(page);
		check(`${kind}: Spoken replies, this browser, 100 % and not muted by default`, await page.locator(`${SEC} h3`, { hasText: 'Spoken replies' }).filter({ has: page.locator('.sscope', { hasText: 'This browser' }) }).count() === 1
			&& (await page.$eval(`${SEC} input[type=range]`, (e) => e.value)) === '100' && !(await page.$eval(`${SEC} input[type=checkbox]`, (e) => e.checked)) && (await page.textContent(`${SEC} output`)) === '100 %');
		const box = await page.$eval(`${SEC} input[type=range]`, (e) => { const r = e.getBoundingClientRect(); return { w: r.width, inView: r.right <= innerWidth }; });
		check(`${kind}: the slider is usable (${Math.round(box.w)} px wide, inside the screen)`, box.w >= 120 && box.inView);
		// Read aloud's gain node, made as a tap would
		await page.evaluate(async () => { const m = await import('/js/speech-vol.js'); window.__rd = { ctx: null, out: null }; m.speechOut(window.__rd); });
		check(`${kind}: Read aloud's gain starts at 100 % (1.0)`, near(await page.evaluate(() => window.__rd.out.gain.value), 1));
		await page.$eval(`${SEC} input[type=range]`, (el) => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
		check(`${kind}: a drag is saved (voiceVol 50) and labelled`, (await page.evaluate(() => localStorage.voiceVol)) === '50' && (await page.textContent(`${SEC} output`)) === '50 %');
		check(`${kind}: Read aloud's gain glides to 0.25 (squared)`, await waitFor(async () => near(await page.evaluate(() => window.__rd.out.gain.value), 0.25), { timeout: 2000 }));
		await page.click(`${SEC} input[type=checkbox]`); await sleep(100);
		check(`${kind}: mute saved (voiceMute 1), slider disabled`, (await page.evaluate(() => localStorage.voiceMute)) === '1' && await page.$eval(`${SEC} input[type=range]`, (e) => e.disabled));
		check(`${kind}: muted gain is 0`, await waitFor(async () => near(await page.evaluate(() => window.__rd.out.gain.value), 0), { timeout: 2000 }));
		await page.click(`${SEC} input[type=checkbox]`); await sleep(100);
		check(`${kind}: unmuted, back to 0.25`, (await page.evaluate(() => localStorage.voiceMute)) === '0' && await waitFor(async () => near(await page.evaluate(() => window.__rd.out.gain.value), 0.25), { timeout: 2000 }));
		check(`${kind}: no page errors${errs.length ? ': ' + errs.join('; ') : ''}`, errs.length === 0);
		// opening Settings again and again adds no listeners (one for the page)
		const before = await page.evaluate(() => window.__svl);
		for (let i = 0; i < 6; i++) { await closeSheet(page); await sleep(150); await openSettings(page); }
		check(`${kind}: reopening Settings 6 times adds no listener (${before} → ${await page.evaluate(() => window.__svl)})`, (await page.evaluate(() => window.__svl)) === before);
		if (kind === 'phone') { await c.close(); continue; }
		// the keys, with the sheet open (it follows) and closed
		const toast = () => page.evaluate(() => document.getElementById('toast')?.textContent || '');
		await page.keyboard.press('Control+Shift+Period'); await sleep(150);
		check('⌃⇧. louder by 10 (60 %), toast, the open sheet follows', (await page.evaluate(() => localStorage.voiceVol)) === '60' && /60 %/.test(await toast()) && (await page.$eval(`${SEC} input[type=range]`, (e) => e.value)) === '60');
		await closeSheet(page); await sleep(300); await page.focus('#input');
		await page.keyboard.press('Control+Shift+Comma'); await page.keyboard.press('Control+Shift+Comma'); await sleep(150);
		check('⌃⇧, twice from the message box: 40 %', (await page.evaluate(() => localStorage.voiceVol)) === '40' && /40 %/.test(await toast()));
		await page.keyboard.press('Control+Alt+Period'); await sleep(150);
		check('⌃⌥. mutes, toast says so', (await page.evaluate(() => localStorage.voiceMute)) === '1' && /muted/i.test(await toast()));
		check('the message box got no text from the keys', (await page.$eval('#input', (e) => e.value)) === '');
		await page.keyboard.press('Control+Shift+Period'); await sleep(150);
		check('⌃⇧. while muted unmutes at the same level (40 %)', (await page.evaluate(() => [localStorage.voiceMute, localStorage.voiceVol].join())) === '0,40');
		for (let i = 0; i < 8; i++) await page.keyboard.press('Control+Shift+Period');
		await sleep(200);
		check('it stops at 100 %', (await page.evaluate(() => localStorage.voiceVol)) === '100');
		await page.keyboard.press('Control+Comma'); await sleep(400);
		check('⌃, is still App Settings', await page.evaluate(() => !document.getElementById('sheet').hidden && Boolean(document.querySelector('#app-settings'))));
		await closeSheet(page);
		// the voice page, in the same browser (same storage)
		await page.evaluate(() => { localStorage.voiceVol = '80'; localStorage.voiceMute = '0'; });
		const voice = await c.newPage(); const verrs = []; voice.on('pageerror', (e) => verrs.push(e.message));
		await voice.goto(base + '/voice/'); await voice.waitForSelector('#talk');
		check('voice page sheet shows 80 %, not muted', (await voice.$eval('#speechvol', (e) => e.value)) === '80' && !(await voice.$eval('#speechmute', (e) => e.checked)));
		await voice.click('#talk');
		check('voice page: the output gain starts at 0.64 (80 %)', await waitFor(async () => near(await voice.evaluate(() => window.voiceDebug.outGain()), 0.64), { timeout: 8000 }));
		await page.evaluate(() => { localStorage.voiceVol = '30'; }); // another page: the storage event
		check('voice page follows a change made in another page (0.09)', await waitFor(async () => near(await voice.evaluate(() => window.voiceDebug.outGain()), 0.09), { timeout: 2000 }));
		await page.evaluate(() => { localStorage.voiceMute = '1'; });
		check('…and a mute (0), its sheet ticks the box', await waitFor(async () => near(await voice.evaluate(() => window.voiceDebug.outGain()), 0), { timeout: 2000 }) && await voice.$eval('#speechmute', (e) => e.checked && document.getElementById('speechvol').disabled));
		await voice.$eval('#speechmute', (el) => { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });
		await voice.$eval('#speechvol', (el) => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
		check('its own sheet: unmute and 50 % apply at once (0.25) and are saved', await waitFor(async () => near(await voice.evaluate(() => window.voiceDebug.outGain()), 0.25), { timeout: 2000 })
			&& (await voice.evaluate(() => [localStorage.voiceMute, localStorage.voiceVol].join())) === '0,50');
		check(`voice page: no page errors${verrs.length ? ': ' + verrs.join('; ') : ''}`, verrs.length === 0);
		await c.close();
	}
	// the iPhone app: a stand-in for webkit.messageHandlers.build
	const c2 = await ctx(browser, 'phone');
	await c2.addInitScript(() => { window.__sent = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__sent.push(m) } } }; });
	const app = await c2.newPage();
	await app.goto(base + '/#/'); await app.waitForSelector('#open-settings', { state: 'attached' }); await sleep(600);
	await openSettings(app);
	check('app: heading says this iPhone app; an app that does not report it gets the note', await app.locator(`${SEC} h3`, { hasText: 'this iPhone app' }).count() === 1 && await app.locator(SEC, { hasText: 'does not take this yet' }).count() === 1);
	await app.$eval(`${SEC} input[type=range]`, (el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await app.click(`${SEC} input[type=checkbox]`); await sleep(100);
	const sent = await app.evaluate(() => window.__sent.filter((m) => m.t === 'prefs' && 'speechVolume' in m));
	check('app: each change goes to the app ({t:prefs, speechVolume, speechMute})', sent.length === 2 && sent[0].speechVolume === 70 && sent[0].speechMute === false && sent[1].speechMute === true);
	check('app: and to this page’s own storage (Read aloud plays in the page)', (await app.evaluate(() => [localStorage.voiceVol, localStorage.voiceMute].join())) === '70,1');
	await app.evaluate(() => window.buildNative.state({ speechVolume: 70, speechMute: true })); await closeSheet(app); await sleep(300);
	await openSettings(app);
	check('app that reports speechVolume: no note', await app.locator(SEC, { hasText: 'does not take this yet' }).count() === 0);
	await c2.close();
} finally { await browser?.close().catch(() => {}); if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
summary();
