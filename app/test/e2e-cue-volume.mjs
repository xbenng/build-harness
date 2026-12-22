// App Settings → Conversation sounds (2026-12-08, js/cue-settings.js): the activity sounds' volume (default 50 %) and switch, per device,
// with a live preview while dragging. Desktop and phone layouts in a browser (localStorage voiceCueVol / voiceThink, which the voice page
// follows), then the iPhone app over the bridge ({t:'prefs', cueVolume | sounds, preview}).
// node app/test/e2e-cue-volume.mjs <throwaway base>
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAllSettings } from './lib/settings.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.argv[2] || 'http://localhost:3999';
let bad = 0; const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) bad++; };
const SEC = '#app-settings .sset[data-s="cues"]';
const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell');
const browser = await chromium.launch({ ...(existsSync(exe) ? { executablePath: exe } : {}), args: ['--autoplay-policy=no-user-gesture-required'] });
// count the previews: wrap ActivityCues.preview when cues.js defines it (it is loaded on the first drag)
const spy = () => { window.__prev = []; let v; Object.defineProperty(window, 'ActivityCues', { configurable: true, get: () => v, set: (x) => { const p = x.preview; x.preview = (...a) => { window.__prev.push(a[1]); return p(...a); }; v = x; } }); };
const openSheet = async (page) => {
	await page.evaluate(() => document.getElementById('open-settings').click());
	await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page); await page.waitForSelector(`${SEC} .sub`); // the block is loaded on demand (js/cue-settings.js)
};
const drag = (page, v) => page.$eval(`${SEC} input[type=range]`, (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
try {
	for (const phone of [false, true]) {
		const tag = phone ? 'phone' : 'desktop';
		const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
		await ctx.addInitScript(spy);
		const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.goto(BASE + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await page.waitForTimeout(800);
		await openSheet(page);
		check(`${tag}: heading says this browser`, await page.locator(`${SEC} h3`, { hasText: 'Conversation sounds' }).filter({ has: page.locator('.sscope', { hasText: 'This browser' }) }).count() === 1);
		check(`${tag}: default 50 %, on`, (await page.$eval(`${SEC} input[type=range]`, (e) => e.value)) === '50' && await page.$eval(`${SEC} input[type=checkbox]`, (e) => e.checked) && (await page.textContent(`${SEC} output`)) === '50 %');
		const box = await page.$eval(`${SEC} input[type=range]`, (e) => { const r = e.getBoundingClientRect(); return { w: r.width, inView: r.right <= innerWidth }; });
		check(`${tag}: the slider is usable (${Math.round(box.w)} px wide, inside the screen)`, box.w >= 120 && box.inView);
		// a fast drag: many input events, few previews, the last position plays
		for (const v of [55, 60, 65, 70, 75, 80, 85]) { await drag(page, v); await page.waitForTimeout(40); }
		await page.waitForTimeout(700);
		const prev = await page.evaluate(() => window.__prev);
		check(`${tag}: stored per device (voiceCueVol 85)`, (await page.evaluate(() => localStorage.voiceCueVol)) === '85');
		check(`${tag}: a drag previews, throttled (${prev.length} previews for 7 moves)`, prev.length >= 1 && prev.length <= 3);
		check(`${tag}: the last preview is at the last position`, prev.at(-1)?.volume === 85);
		check(`${tag}: label follows`, (await page.textContent(`${SEC} output`)) === '85 %');
		// mute
		await page.click(`${SEC} input[type=checkbox]`); await page.waitForTimeout(100);
		check(`${tag}: mute stored (voiceThink 0), slider disabled`, (await page.evaluate(() => localStorage.voiceThink)) === '0' && await page.$eval(`${SEC} input[type=range]`, (e) => e.disabled));
		const n = (await page.evaluate(() => window.__prev.length));
		await page.click(`${SEC} input[type=checkbox]`); await page.waitForTimeout(500);
		check(`${tag}: unmute stored and previews once`, (await page.evaluate(() => localStorage.voiceThink)) === '1' && (await page.evaluate(() => window.__prev.length)) === n + 1);
		// the voice page (the conversation bar's frame) reads the same setting
		const voice = await ctx.newPage(); await voice.goto(BASE + '/voice/'); await voice.waitForSelector('#cuevol', { state: 'attached' });
		check(`${tag}: the voice page shows the same volume`, (await voice.$eval('#cuevol', (e) => e.value)) === '85');
		check(`${tag}: no page errors${errs.length ? ': ' + errs.join('; ') : ''}`, errs.length === 0);
		await ctx.close();
	}
	// the iPhone app: a stand-in for webkit.messageHandlers.build
	const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	await ctx2.addInitScript(() => { window.__sent = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__sent.push(m) } } }; });
	await ctx2.addInitScript(spy);
	const app = await ctx2.newPage();
	await app.goto(BASE + '/#/'); await app.waitForSelector('#open-settings', { state: 'attached' }); await app.waitForTimeout(800);
	await app.evaluate(() => document.getElementById('open-settings').click()); await app.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(app); await app.waitForSelector(`${SEC} .sub`);
	check('old app build (no cueVolume in its state): a note, no slider', (await app.locator(`${SEC} input[type=range]`).count()) === 0 && (await app.locator(SEC, { hasText: 'cannot take it from here yet' }).count()) === 1);
	await app.evaluate(() => { window.buildNative.state({ cueVolume: 40, sounds: true }); document.querySelector('.sheet-close, #sheet .close')?.click(); });
	await openSheet(app);
	check('app: shows the app’s 40 %, heading says this iPhone app', (await app.$eval(`${SEC} input[type=range]`, (e) => e.value)) === '40' && await app.locator(`${SEC} h3`, { hasText: 'this iPhone app' }).count() === 1);
	for (const v of [45, 50, 55, 60]) { await drag(app, v); await app.waitForTimeout(40); }
	await app.waitForTimeout(600);
	const sent = await app.evaluate(() => window.__sent.filter((m) => m.t === 'prefs'));
	check('app: every move is sent ({t:prefs, cueVolume})', sent.filter((m) => !m.preview).map((m) => m.cueVolume).join() === '45,50,55,60');
	const pv = sent.filter((m) => m.preview);
	check(`app: previews are asked of the app, throttled, last at 60 (${pv.length})`, pv.length >= 1 && pv.length <= 3 && pv.at(-1).cueVolume === 60);
	check('app: the browser’s own preview and setting are left alone', (await app.evaluate(() => [window.__prev.length, localStorage.voiceCueVol])).join() === '0,');
	await app.click(`${SEC} input[type=checkbox]`); await app.waitForTimeout(100);
	check('app: mute goes to the app ({t:prefs, sounds:false})', (await app.evaluate(() => window.__sent.at(-1))).sounds === false && (await app.evaluate(() => localStorage.voiceThink)) === undefined);
	await ctx2.close();
} finally { await browser.close(); }
console.log(bad ? `${bad} failed` : 'all passed'); process.exitCode = bad ? 1 : 0;
