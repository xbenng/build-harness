// Microphone sensitivity in build's Settings (2026-11-19, task board): a browser keeps it in localStorage.voiceSens, which the voice
// page (also the conversation bar's frame) follows at once; in the iPhone app it goes over the bridge as {t:'prefs', threshold}.
// node app/test/e2e-mic-sens.mjs <throwaway base>
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.argv[2] || 'http://localhost:3999';
let bad = 0; const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) bad++; };
const LIST = '#app-settings .optlist[aria-label="Microphone sensitivity"]';

const exe = SHELL_EXE; // the browser this box has
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {});
try {
	// a browser (the Mac)
	const ctx = await browser.newContext();
	const page = await ctx.newPage(), voice = await ctx.newPage();
	await voice.goto(BASE + '/voice/'); await voice.waitForSelector('#sens', { state: 'attached' });
	check('voice page: Normal by default', (await voice.$eval('#sens', (e) => e.value)) === 'normal');
	await page.goto(BASE + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await page.waitForTimeout(800);
	await page.evaluate(() => document.getElementById('open-settings').click());
	await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
	await page.waitForSelector(LIST);
	const opt = page.locator(`${LIST} .optc`);
	check('settings: five steps, Normal on', (await opt.count()) === 5 && (await opt.nth(2).getAttribute('aria-checked')) === 'true');
	check('settings: heading says this browser', await page.locator('#app-settings h3', { hasText: 'Microphone sensitivity' }).filter({ has: page.locator('.sscope', { hasText: 'This browser' }) }).count() === 1);
	await opt.nth(3).click(); await page.waitForTimeout(600);
	check('pick Less sensitive: stored', (await page.evaluate(() => localStorage.voiceSens)) === 'low');
	check('sheet repainted with it on', (await page.locator(`${LIST} .optc`).nth(3).getAttribute('aria-checked')) === 'true');
	check('the open voice page follows (storage event)', (await voice.$eval('#sens', (e) => e.value)) === 'low');
	await voice.click('#setup'); await voice.selectOption('#sens', 'vhigh');
	check('voice page sheet sets it too', (await voice.evaluate(() => localStorage.voiceSens)) === 'vhigh');
	await ctx.close();

	// the iPhone app: a stand-in for webkit.messageHandlers.build
	const ctx2 = await browser.newContext();
	await ctx2.addInitScript(() => { window.__sent = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__sent.push(m) } } }; });
	const app = await ctx2.newPage();
	await app.goto(BASE + '/#/'); await app.waitForSelector('#open-settings', { state: 'attached' }); await app.waitForTimeout(800);
	await app.evaluate(() => document.getElementById('open-settings').click()); await app.waitForSelector('#app-settings .sgroup', { state: 'attached' });
	check('old app build (no threshold in its state): a note, no list', (await app.locator(LIST).count()) === 0 && (await app.locator('#app-settings', { hasText: 'cannot take it from here yet' }).count()) === 1);
	await app.evaluate(() => { window.buildNative.state({ threshold: 0.8 }); document.querySelector('.sheet-close, #sheet .close')?.click(); });
	await app.evaluate(() => document.getElementById('open-settings').click()); await app.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(app); await app.waitForSelector(LIST);
	const o2 = app.locator(`${LIST} .optc`);
	check('app: nearest step to 0.8 is Sensitive', (await o2.nth(1).getAttribute('aria-checked')) === 'true');
	check('app: heading says this iPhone app', await app.locator('#app-settings h3', { hasText: 'this iPhone app' }).count() === 1);
	await o2.nth(4).click(); await app.waitForTimeout(500);
	const sent = await app.evaluate(() => window.__sent.filter((m) => m.t === 'prefs'));
	check('app: posts {t:prefs, threshold: 2.2}', sent.length === 1 && sent[0].threshold === 2.2);
	check('app: the browser setting is left alone', (await app.evaluate(() => localStorage.voiceSens)) === undefined);
	await ctx2.close();
} finally { await browser.close(); }
console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0);
