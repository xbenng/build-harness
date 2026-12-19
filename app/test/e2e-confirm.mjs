// node test/e2e-confirm.mjs <base> [shotDir]: askConfirm (js/confirm.js; Ben 2026-12-02 design review P2-8), the in-app replacement for
// the native confirm(). Against a THROWAWAY instance: Enter = OK, Esc / scrim / ✕ cancel, danger puts focus on Cancel and styles OK,
// a question asked from inside a sheet leaves that sheet as it was, and no native dialog ever opens.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [BASE = 'http://127.0.0.1:3999', SHOTS = ''] = process.argv.slice(2);
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
for (const phone of [true, false]) {
	const tag = phone ? 'phone' : 'desktop';
	const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
	const page = await ctx.newPage(); const errors = []; let native = 0;
	page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => { native++; d.dismiss(); });
	await page.goto(BASE + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await page.waitForTimeout(800);
	await page.evaluate(() => { window.__ask = (o) => import('/js/confirm.js').then((m) => { const p = m.askConfirm(o); p.then((v) => { window.__ans = v; }); window.__ans = undefined; return true; }); });
	const ask = async (o) => { await page.evaluate((x) => window.__ask(x), o); await page.waitForSelector('#confirm'); };
	const ans = async () => { await page.waitForSelector('#confirm', { state: 'detached' }); return page.evaluate(() => window.__ans); };
	const D = { title: 'Restart build?', body: 'Everything halts.\n\nSecond line.', ok: 'Restart', danger: true };

	await ask(D);
	check(`${tag}: danger: OK is a warn button, focus on Cancel`, await page.evaluate(() => document.querySelector('#confirm-ok').classList.contains('warn') && document.activeElement.id === 'confirm-cancel'));
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/dr-confirm-undo-${tag}-danger.png` });
	await page.keyboard.press('Enter'); check(`${tag}: Enter on the focused Cancel cancels`, (await ans()) === false);
	await ask(D); await page.keyboard.press('Escape'); check(`${tag}: Esc cancels`, (await ans()) === false);
	await ask(D); await page.click('#confirm .confirm-scrim', { position: { x: 5, y: 5 } }); check(`${tag}: scrim cancels`, (await ans()) === false);
	await ask(D); await page.click('#confirm .sheet-close'); check(`${tag}: ✕ cancels`, (await ans()) === false);
	await ask(D); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); check(`${tag}: Tab then Enter confirms a danger action`, (await ans()) === true);
	await ask(D); await page.click('#confirm-ok'); check(`${tag}: clicking OK confirms`, (await ans()) === true);
	await ask({ title: 'Remove?', ok: 'Remove' });
	check(`${tag}: plain: OK is the primary button and focused`, await page.evaluate(() => document.querySelector('#confirm-ok').classList.contains('go') && document.activeElement.id === 'confirm-ok'));
	await page.keyboard.press('Enter'); check(`${tag}: Enter = OK`, (await ans()) === true);

	// a second ask while one is open shares its answer and leaves the sheet's inert state alone
	await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#sheet:not([hidden]) #app-settings');
	await page.evaluate((o) => { window.__ask(o); window.__ask(o); }, D); await page.waitForSelector('#confirm');
	check(`${tag}: a double ask opens one dialog`, (await page.locator('#confirm').count()) === 1);
	await page.click('#confirm-ok'); await ans();
	check(`${tag}: and the sheet is not left inert`, await page.evaluate(() => !document.getElementById('sheet').inert));
	await page.keyboard.press('Escape'); await page.waitForSelector('#sheet', { state: 'hidden' });
	// from inside a sheet: the sheet survives either answer, and Esc does not also close it
	await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#sheet:not([hidden]) #app-settings');
	await ask(D); await page.keyboard.press('Escape'); await ans();
	check(`${tag}: Esc closed only the confirm, the settings sheet is still open`, await page.evaluate(() => !document.getElementById('sheet').hidden && !!document.getElementById('app-settings') && !document.getElementById('sheet').inert));
	await ask(D); await page.click('#confirm-ok'); await ans();
	check(`${tag}: after OK the settings sheet is still open`, await page.evaluate(() => !document.getElementById('sheet').hidden && !!document.getElementById('app-settings')));
	check(`${tag}: no native dialog opened, no page errors`, native === 0 && !errors.length, errors.join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
