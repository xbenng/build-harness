// Page fixes B (architecture review, 2026-11-25): job log follow loop stops, hidden-chat shortcuts and read marks, board scroll kept, edge tap.
// node app/test/e2e-arch-client-b.mjs <base>   (throwaway instance; the jobs list is the machine's real job state, the run is stubbed)
// E2E_JOB=<name of a job that exists on this machine> (required: part 1 opens that job's sheet)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const EXE = process.env.CHROME || SHELL_EXE;
const JOB = process.env.E2E_JOB;
if (!JOB) { console.error('e2e-arch-client-b: set E2E_JOB to the name of a job that exists on this machine'); process.exitCode = 2; throw new Error('E2E_JOB not set'); }
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) failed++; };
const errs = [];
{ // 1: the job log of a run that ends
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	page.on('pageerror', (e) => errs.push(e.message));
	let logs = 0, details = 0, ended = false;
	await page.route(new RegExp(`/api/jobs/${JOB}(\\?.*)?$`), async (route) => {
		const res = await route.fetch(); const d = await res.json(); details++;
		if (!ended) { d.status = 'running'; d.current = { id: 'R1', start: Date.now() - 5000 }; }
		else { d.status = 'ok'; d.current = null; d.runs = [{ id: 'R1', start: Date.now() - 9000, ok: true, rc: 0, duration: 8, trigger: 'timer', summary: 'done' }, ...(d.runs || [])]; }
		await route.fulfill({ response: res, json: d });
	});
	await page.route(new RegExp(`/api/jobs/${JOB}/log`), async (route) => { logs++; await route.fulfill({ json: { id: 'R1', path: '/tmp/x.log', size: 3, from: 0, cut: false, text: 'hi\n', done: ended } }); });
	await page.goto(BASE + '/#/jobs'); await page.waitForSelector('.jb-card', { timeout: 15000 });
	await page.locator('.jb-card', { hasText: JOB }).first().click();
	await page.waitForSelector('.jb-run.cur'); await page.locator('.jb-run.cur').click(); await page.waitForSelector('.jb-log');
	ended = true; await page.waitForTimeout(3500); const l0 = logs, d0 = details; await page.waitForTimeout(3000);
	ok(l0 < 8 && logs - l0 <= 1 && details - d0 <= 1, `run ended: ${l0} log / ${d0} detail requests, then +${logs - l0}/+${details - d0}`);
	ok(/✓/.test(await page.locator('.jb-loghead').textContent()), 'shows the finished run');
	// closing the sheet during a live run stops the follower
	ended = false; await page.keyboard.press('Escape'); await page.waitForTimeout(300); await page.locator('.jb-card', { hasText: JOB }).first().click(); await page.waitForSelector('.jb-run.cur'); await page.locator('.jb-run.cur').click(); await page.waitForTimeout(500);
	await page.keyboard.press('Escape'); await page.waitForTimeout(500); const l1 = logs; await page.waitForTimeout(4500);
	ok(logs === l1, `sheet closed: no more log requests (${logs - l1})`);
	await page.close();
}
{ // 2: a chat behind the board is not marked read, and shortcuts leave it alone
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
	page.on('pageerror', (e) => errs.push(e.message));
	const posts = []; page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/sessions\//.test(r.url())) posts.push(r.method() + ' ' + r.url().replace(/.*\/api\/sessions\/[^/]+/, '')); });
	await page.goto(BASE + '/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 });
	await page.locator('#sessions .srow').first().click(); await page.waitForFunction(() => document.querySelector('#log')?.children.length > 0 || true); await page.waitForTimeout(800);
	await page.evaluate(() => { location.hash = '#/board'; }); await page.waitForSelector('#board:not([hidden])'); await page.waitForTimeout(600);
	posts.length = 0;
	await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
	await page.keyboard.press('Control+x'); await page.keyboard.press('Control+x'); await page.keyboard.press('Control+j'); await page.waitForTimeout(900);
	ok(!posts.some((p) => /seen|interrupt|PATCH/.test(p)), `board open: no seen/interrupt/archive (${posts.join(',') || 'none'})`);
	ok(await page.evaluate(() => location.hash) === '#/board', 'still on the board');
	await page.close();
}
{ // 3: a still tap within 28 px of the left edge reaches the menu button (touch)
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message));
	await page.goto(BASE + '/#/board'); await page.waitForSelector('#board:not([hidden])'); await page.waitForTimeout(500);
	await page.touchscreen.tap(16, 26); await page.waitForTimeout(500);
	ok(await page.evaluate(() => document.getElementById('app')?.classList.contains('drawer-open') ?? document.querySelector('.drawer-open') != null), 'tap at x=16 opens the drawer');
	await ctx.close();
}
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
await browser.close(); process.exit(failed ? 1 : 0);
