// node test/e2e-files.mjs [base] [sessionId] — the files pane (2026-11-17), READ-ONLY against a THROWAWAY instance: opens an
// existing conversation that read and edited files, then checks the pane on desktop (button, ⌃E, rows open the viewer,
// back returns, the folder lists, the filter) and on a phone (a leftward swipe on the chat pulls it in, a short one does not,
// a rightward swipe still opens the sidebar, a rightward swipe on the pane closes it). Shots go to /tmp/files-*.png.
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const SID = process.argv[3];
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const browser = await chromium.launch({ executablePath: exe });
const errors = [];
const shown = (page) => page.evaluate(() => { const v = document.querySelector('#viewer'); return Boolean(v && !v.hidden && v.querySelector('.vfiles, .view-body.vfiles')); });

{ // desktop
	const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForSelector('#log .step, #log .group', { timeout: 30000 });
	await page.waitForTimeout(1500);
	await page.click('#files');
	await page.waitForSelector('#viewer:not([hidden]) .vfiles .frow', { timeout: 10000 });
	const rows = await page.$$eval('.vfiles .fsec .frow[data-fp]', (rs) => rs.map((r) => [r.dataset.fp, r.querySelector('.ftags').textContent]));
	console.log(`${rows.length} chat files, e.g.`, rows.slice(0, 4));
	check('button opens the pane with the chat\'s files', rows.length > 0);
	check('edited files are tagged', rows.some(([, t]) => /edited|wrote/.test(t)));
	check('read files are tagged', rows.some(([, t]) => /read/.test(t)));
	check('paths are absolute', rows.every(([p]) => p.startsWith('/') || /^[\w.@-]+:/.test(p)));
	await page.waitForSelector('.vfiles .fdir .vrow', { timeout: 10000 });
	const folder = await page.$$eval('.vfiles .fdir .vrow', (rs) => rs.map((r) => r.textContent.trim()));
	check('the session folder is listed', folder.some((t) => /app\//.test(t)), folder.slice(0, 6).join(' | '));
	check('the pane sits beside the chat', (await page.$eval('#chat', (e) => e.getBoundingClientRect().width)) > 340);
	await page.screenshot({ path: '/tmp/files-desktop.png' });
	// filter
	const term = rows[0][0].split('/').pop().toLowerCase();
	const before = await page.$$eval('.vfiles .vrow[data-fp]:not(.up)', (rs) => rs.length);
	await page.fill('.ffilter', term);
	const vis = await page.$$eval('.vfiles .vrow[data-fp]:not([hidden]):not(.up)', (rs) => rs.map((r) => r.dataset.fp));
	check('filter narrows the rows', vis.length > 0 && vis.length < before && vis.every((p) => p.toLowerCase().includes(term)), `${term}: ${vis.length} of ${before}`);
	await page.fill('.ffilter', '');
	// open a file and come back
	const first = await page.$('.vfiles .frow');
	const fp = await first.getAttribute('data-fp');
	await first.click();
	await page.waitForFunction(() => !document.querySelector('.view-body.vfiles') && !/Loading/.test(document.querySelector('.view-body')?.textContent || ''), null, { timeout: 10000 });
	const title = await page.$eval('.vpath', (e) => e.textContent);
	check('a row opens the file in the viewer', title.includes(fp.split('/').pop()), title);
	await page.click('.view-head button[aria-label="Back"]');
	await page.waitForSelector('.view-body.vfiles .frow', { timeout: 5000 });
	check('Back returns to the files pane', await shown(page));
	// folder row → folder in the viewer, Back
	await page.click('.vfiles .fdir .vrow.dir');
	await page.waitForSelector('.view-body:not(.vfiles) .vdir', { timeout: 5000 });
	check('a folder row browses into it', true);
	await page.keyboard.press('Alt+ArrowLeft');
	await page.waitForSelector('.view-body.vfiles', { timeout: 5000 });
	check('Alt+← back to the pane', await shown(page));
	await page.click('.view-head .vclose');
	check('✕ closes it', !(await page.isVisible('#viewer')));
	await page.focus('#input');
	await page.keyboard.press('Control+E');
	await page.waitForSelector('.view-body.vfiles', { timeout: 5000 });
	check('⌃E opens it', await shown(page));
	await page.keyboard.press('Control+E');
	check('⌃E again closes it', !(await page.isVisible('#viewer')));
	await page.keyboard.press('Control+E');
	await page.waitForSelector('.view-body.vfiles', { timeout: 5000 });
	await page.keyboard.press('Escape');
	check('Esc closes it', !(await page.isVisible('#viewer')));
	await page.close();
}

{ // phone
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForSelector('#log .step, #log .group', { timeout: 30000 });
	await page.evaluate(() => document.querySelector('#app').classList.remove('drawer-open'));
	await page.waitForTimeout(1200);
	const cdp = await ctx.newCDPSession(page);
	const swipe = async (x0, x1, y = 420, steps = 10) => {
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
		for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y }] }); await page.waitForTimeout(16); }
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await page.waitForTimeout(400);
	};
	await page.evaluate(() => { document.querySelector('#log').scrollTop = 0; }); // the top of the chat: plain text, nothing scrolled sideways
	await swipe(300, 260);
	check('a short leftward swipe does not open it', !(await page.isVisible('#viewer')));
	await swipe(330, 120);
	check('a leftward swipe on the chat opens the files pane', await shown(page));
	const box = await page.$eval('#viewer', (e) => e.getBoundingClientRect().toJSON());
	check('full screen on a phone, settled in place', box.x === 0 && box.width === 390, JSON.stringify(box));
	await page.waitForSelector('.vfiles .fdir .vrow', { timeout: 10000 });
	await page.screenshot({ path: '/tmp/files-phone.png' });
	await swipe(80, 300);
	await page.waitForTimeout(300);
	check('a rightward swipe on the pane closes it', !(await page.isVisible('#viewer')));
	check('and does not open the sidebar', !(await page.evaluate(() => document.querySelector('#app').classList.contains('drawer-open'))));
	await swipe(100, 320);
	check('a rightward swipe on the chat still opens the sidebar', await page.evaluate(() => document.querySelector('#app').classList.contains('drawer-open')));
	check('and not the files pane', !(await page.isVisible('#viewer')));
	await page.close();
}
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
