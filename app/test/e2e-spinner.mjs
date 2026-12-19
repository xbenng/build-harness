// node test/e2e-spinner.mjs [base]: a working row's spinner actually turns (pixel frames of the badge differ), with and without
// the OS "Reduce Motion" setting, live-transition and fresh load, desktop and phone. Chromium always; WebKit too when
// WEBKIT_EXE points at a Playwright WebKit launcher (pw_run.sh). base: a THROWAWAY instance; /api/sessions is faked, nothing is sent.
import { chromium, webkit } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3994';
const engines = [['chromium', () => chromium.launch({ executablePath: SHELL_EXE })]];
if (process.env.WEBKIT_EXE) engines.push(['webkit', () => webkit.launch({ executablePath: process.env.WEBKIT_EXE })]);
let failed = 0;
for (const [name, launch] of engines) {
	const b = await launch();
	for (const phone of [false, true]) for (const rm of ['no-preference', 'reduce']) for (const live of [false, true]) {
		const ctx = await b.newContext({ serviceWorkers: 'block', reducedMotion: rm, ...(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } }) });
		await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
		const page = await ctx.newPage(); const mut = { on: !live };
		await page.route(/\/api\/sessions\?/, async (r) => { const res = await r.fetch(); const j = await res.json(); const arr = j.sessions || j; if (mut.on) [0, 3, 40].forEach((i) => { if (arr[i]) arr[i].state = 'running'; }); await r.fulfill({ response: res, json: j }); });
		await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await page.waitForTimeout(1200);
		if (live) { mut.on = true; await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) })); }
		await page.waitForSelector('.srow .dot.running'); await page.waitForTimeout(500);
		const box = await page.evaluate(() => { const r = document.querySelector('.srow .dot.running').getBoundingClientRect(); return { x: r.x - 2, y: r.y - 2, width: r.width + 4, height: r.height + 4 }; });
		const shots = []; for (let i = 0; i < 6; i++) { shots.push((await page.screenshot({ clip: box })).toString('base64')); await page.waitForTimeout(110); }
		const n = new Set(shots).size, ok = n > 1; if (!ok) failed++;
		console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${phone ? 'phone' : 'desktop'} reducedMotion=${rm} ${live ? 'live change' : 'fresh load'}: ${n} distinct frames of 6`);
		await ctx.close();
	}
	await b.close();
}
process.exit(failed ? 1 : 0);
