// node test/e2e-restart-now.mjs <base> <dataDir>: "Halt everything and restart now" (Ben, 2026-11-18).
// base: a THROWAWAY instance started with RESTART_NOW_CMD (e.g. '["true"]'), dataDir its DATA_DIR. The test writes a fake
// restart-pending.json there (a deploy waiting), checks the bar above the chat and its Restart now (the file gets "now":true),
// then App Settings' button with no deploy waiting (the server runs RESTART_NOW_CMD and reports it is restarting).
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [BASE = 'http://127.0.0.1:3999', DATA] = process.argv.slice(2);
if (!DATA) { console.error('usage: e2e-restart-now.mjs <base> <dataDir>'); process.exit(2); }
const FILE = path.join(DATA, 'restart-pending.json');
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
// the confirm comes after the page has asked the server what is busy, so wait for it
// the in-app confirm (js/confirm.js): resolves with its text, then presses OK (accept) or Esc
const nextDialog = async (page, accept) => { await page.waitForSelector('#confirm', { timeout: 15_000 }); const m = await page.textContent('#confirm .confirm-card'); if (accept) await page.click('#confirm-ok'); else await page.keyboard.press('Escape'); await page.waitForSelector('#confirm', { state: 'detached' }); return m; };
const until = async (page, fn, arg, ms = 6000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
rmSync(FILE, { force: true });

for (const phone of [true, false]) {
	const tag = phone ? 'phone' : 'desktop';
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(BASE + '/#/'); await page.waitForSelector('#rsbar', { state: 'attached' }); await page.waitForTimeout(1200);
	check(`${tag}: no bar while nothing waits`, await page.evaluate(() => document.getElementById('rsbar').hidden));

	// a deploy starts waiting: the bar appears by itself (the server's file watcher pings the feed)
	writeFileSync(FILE, JSON.stringify({ until: Date.now() + 600_000, since: Date.now(), by: '/x/some-branch/app', from: '' }) + '\n');
	check(`${tag}: bar appears when a deploy waits`, await until(page, () => !document.getElementById('rsbar').hidden && /Update waiting \(some-branch\)/.test(document.getElementById('rsbar').textContent)));
	const side = await page.evaluate(() => { const b = document.getElementById('rsbar-side'); return !b.hidden && getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().height > 0; });
	check(`${tag}: sidebar bar ${phone ? 'shown' : 'hidden'}`, side === phone);
	await page.click(phone ? '#rsbar-side .rs-go' : '#rsbar .rs-go'); const dialog = await nextDialog(page, true);
	check(`${tag}: confirm asked first`, /Halt everything and restart build now\?\s*The waiting update installs first/.test(dialog), dialog);
	await page.waitForTimeout(600);
	let f = {}; try { f = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
	check(`${tag}: the waiting deploy is told "now"`, f.now === true && f.by === '/x/some-branch/app', JSON.stringify(f));
	check(`${tag}: bar says restarting`, await until(page, () => /restarting now/.test(document.getElementById('rsbar').textContent)));

	// the deploy finishes (removes the file): the bar goes
	rmSync(FILE, { force: true });
	check(`${tag}: bar goes when the deploy is done`, await until(page, () => document.getElementById('rsbar').hidden));

	// a cancelled confirm changes nothing
	writeFileSync(FILE, JSON.stringify({ until: Date.now() + 600_000, since: Date.now() + 1, by: '/x/b2/app', from: '' }) + '\n');
	await until(page, () => !document.getElementById('rsbar').hidden);
	await page.click(phone ? '#rsbar-side .rs-go' : '#rsbar .rs-go'); await nextDialog(page, false); await page.waitForTimeout(600);
	f = {}; try { f = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
	check(`${tag}: Cancel leaves the deploy waiting`, !f.now && /Update waiting/.test(await page.textContent('#rsbar')), JSON.stringify(f));
	rmSync(FILE, { force: true }); await until(page, () => document.getElementById('rsbar').hidden);
	check(`${tag}: no page errors`, !errors.length, errors.join(' | '));
	await ctx.close();
}

// App Settings, nothing waiting: the button restarts build itself (the instance's RESTART_NOW_CMD). Last, since afterwards the
// instance believes it is restarting for good.
{
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(BASE + '/#/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await page.waitForTimeout(800);
	await page.evaluate(() => document.getElementById('open-settings').click());
	await page.waitForSelector('#app-settings'); await openAllSettings(page);
	check('settings: button there', await until(page, () => /Halt everything and restart now/.test(document.getElementById('restart-now')?.textContent || '')));
	await page.click('#restart-now'); const dialog = await nextDialog(page, true);
	check('settings: confirm says nothing is running', /Nothing is running/.test(dialog) && !/update installs/.test(dialog), dialog);
	check('settings: bar says restarting', await until(page, () => /restarting now/.test(document.getElementById('rsbar').textContent) && !document.getElementById('rsbar').hidden));
	const r = await (await fetch(BASE + '/api/restart')).json();
	check('settings: server is halting (new turns held)', r.pending && r.going, JSON.stringify(r));
	check('settings: no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
