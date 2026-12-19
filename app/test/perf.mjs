// node test/perf.mjs [base] [--rate=4] [--runs=3] [--json] [--only=drawer,reload,row,convo,type,desktop]
// Front-end snappiness benchmark (headless Chromium with CPU throttling; NOT Safari). Run it against a THROWAWAY
// instance that lists real conversations read-only (see CLAUDE.md "Testing"), e.g. base http://127.0.0.1:3996.
// It never sends a message; archive/pin PATCHes are intercepted. Numbers: frame deltas come from requestAnimationFrame
// inside the page during a CDP touch gesture; "cost" is Performance.getMetrics deltas (ms of script / layout / style).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const args = process.argv.slice(2);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] ?? d;
const BASE = args.find((a) => /^https?:/.test(a)) || 'http://127.0.0.1:3996';
const RATE = Number(opt('rate', 4)), RUNS = Number(opt('runs', 3)), ONLY = opt('only', '').split(',').filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(n);
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const r1 = (n) => Math.round(n * 10) / 10;
const out = {};

async function mk({ phone = true } = {}) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } });
	// a handle on the feed stream so a test can fire the "changed" event that makes the page reload its list
	await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage();
	await page.route('**/api/sessions/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) : route.continue()));
	const cdp = await ctx.newCDPSession(page);
	await cdp.send('Performance.enable');
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(1500);
	return { ctx, page, cdp };
}
const metrics = async (cdp) => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const diff = (a, b) => ({ script: r1((b.ScriptDuration - a.ScriptDuration) * 1000), layout: r1((b.LayoutDuration - a.LayoutDuration) * 1000), style: r1((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000), task: r1((b.TaskDuration - a.TaskDuration) * 1000), nLayout: b.LayoutCount - a.LayoutCount, nStyle: b.RecalcStyleCount - a.RecalcStyleCount });
const startFrames = (page) => page.evaluate(() => { window.__f = { t: [], go: true, lt: 0 }; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__f.lt += e.duration; }).observe({ entryTypes: ['longtask'] }); } catch {} const loop = (t) => { if (!window.__f.go) return; window.__f.t.push(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop); });
const stopFrames = async (page) => { const f = await page.evaluate(() => { window.__f.go = false; return window.__f; }); const d = f.t.slice(1).map((t, i) => t - f.t[i]); return { frames: d.length, worst: r1(Math.max(0, ...d)), p95: r1([...d].sort((a, b) => a - b)[Math.floor(d.length * .95)] || 0), dropped: d.filter((x) => x > 25).length, longtask: r1(f.lt) }; };
async function touch(cdp, pts, every = 16) {
	const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
	await send('touchStart', pts[0]);
	for (const p of pts.slice(1)) { await send('touchMove', p); await sleep(every); }
	await send('touchEnd', null);
}
const line = (x0, y0, x1, y1, n = 20) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
const merge = (arr) => { const o = {}; for (const k of Object.keys(arr[0])) o[k] = r1(med(arr.map((x) => x[k]))); return o; };
const show = (name, arr) => { const m = merge(arr); out[name] = m; console.log(name.padEnd(28), JSON.stringify(m)); };

/* ---- (a) drawer swipe open / close, (b) a list reload, (c) a row swipe ---- */
if (want('drawer') || want('reload') || want('row')) {
	const { ctx, page, cdp } = await mk();
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
	const open = () => page.evaluate(() => document.getElementById('app').classList.contains('drawer-open'));
	const rowsN = await page.locator('.srow').count(); console.log(`phone 393x852, CPU x${RATE}, ${rowsN} rows, ${await page.evaluate(() => document.querySelectorAll('*').length)} nodes`);
	if (want('drawer')) {
		const close = [], opn = [];
		for (let i = 0; i < RUNS; i++) {
			if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(500); }
			const m0 = await metrics(cdp); await startFrames(page);
			await touch(cdp, line(300, 400, 20, 400, 14)); await sleep(400);
			const f = await stopFrames(page); close.push({ ...f, ...diff(m0, await metrics(cdp)), ok: (await open()) ? 0 : 1 });
			const m1 = await metrics(cdp); await startFrames(page);
			await touch(cdp, line(10, 400, 300, 400, 14)); await sleep(600);
			const g = await stopFrames(page); opn.push({ ...g, ...diff(m1, await metrics(cdp)), ok: (await open()) ? 1 : 0 });
		}
		show('a. drawer close swipe', close); show('a. drawer open swipe', opn);
	}
	if (want('reload')) {
		const rl = [];
		for (let i = 0; i < RUNS + 1; i++) {
			if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(600); }
			await page.evaluate(() => { window.__n = 0; }); await sleep(300);
			const m0 = await metrics(cdp); await startFrames(page); const t0 = Date.now();
			// the feed's "changed" event: the page debounces 250 ms, refetches /api/sessions and repaints
			await page.evaluate(() => { const es = window.__es.find((e) => /\/api\/feed/.test(e.url)); es.onmessage({ data: JSON.stringify({ t: 'changed' }) }); });
			await sleep(1500);
			const f = await stopFrames(page); if (i) rl.push({ ...f, ...diff(m0, await metrics(cdp)) });
		}
		show('b. list reload (feed event)', rl);
	}
	if (want('row')) {
		const rw = [];
		for (let i = 0; i < RUNS; i++) {
			if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(600); }
			const y = 330; const m0 = await metrics(cdp); await startFrames(page);
			await touch(cdp, line(40, y, 230, y, 16)); await sleep(500);
			const f = await stopFrames(page); rw.push({ ...f, ...diff(m0, await metrics(cdp)) });
			await sleep(4300); // the armed state times out
		}
		show('c. row swipe right', rw);
	}
	await ctx.close();
}

/* ---- (d) open a long conversation and scroll it, (e) type 30 characters ---- */
const SESSION = opt('session', ''); // the id of a long transcript on the instance (~10 MB makes a good test); no default
if ((want('convo') || want('type')) && !SESSION) {
	if (ONLY.length) { console.error('perf: convo and type need --session=<id> (a long conversation on that instance)'); process.exitCode = 1; }
	else console.log('perf: convo and type skipped (pass --session=<id> to run them)');
} else if (want('convo') || want('type')) {
	const { ctx, page, cdp } = await mk();
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
	const id = SESSION;
	if (want('convo')) {
		const o = [], sc = [];
		for (let i = 0; i < RUNS; i++) {
			await page.goto(BASE + '/#/'); await sleep(800);
			const m0 = await metrics(cdp);
			const r = await page.evaluate(async (id) => {
				const log = document.getElementById('log'); const t0 = performance.now(); let first = 0, last = t0, n = -1, stableAt = 0;
				location.hash = '#/s/' + id;
				while (performance.now() - t0 < 25000) { await new Promise((r) => setTimeout(r, 25)); const c = log.querySelectorAll('*').length; if (c && !first && !log.querySelector('.welcome')) first = performance.now() - t0; if (c !== n) { n = c; last = performance.now(); } else if (first && performance.now() - last > 600) break; }
				return { first: Math.round(first), settled: Math.round(last - t0), logNodes: n, allNodes: document.querySelectorAll('*').length };
			}, id);
			o.push({ ...r, ...diff(m0, await metrics(cdp)) });
			await sleep(500); await startFrames(page);
			await page.evaluate(async () => { const log = document.getElementById('log'); const max = log.scrollHeight - log.clientHeight; for (let k = 0; k < 60; k++) { log.scrollTop = max - (max * k) / 60; await new Promise((r) => requestAnimationFrame(r)); } });
			sc.push(await stopFrames(page));
		}
		show('d. open long convo', o); show('d. scroll long convo (60 steps)', sc);
	}
	if (want('type')) {
		await page.goto(BASE + '/#/s/' + id); await sleep(5000);
		await page.evaluate(() => { const i = document.getElementById('input'); window.__k = []; i.addEventListener('input', () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__k.push(performance.now() - t), 0)); }); i.focus(); });
		const ty = [];
		for (let r = 0; r < RUNS; r++) {
			await page.evaluate(() => { window.__k.length = 0; document.getElementById('input').value = ''; });
			const m0 = await metrics(cdp);
			for (const ch of 'hello this is a longer test msg') { await page.keyboard.type(ch); await sleep(30); }
			await sleep(200); const d = diff(m0, await metrics(cdp)); const k = await page.evaluate(() => window.__k);
			ty.push({ keys: k.length, perKeyMs: r1(med(k)), worstKeyMs: r1(Math.max(...k)), script: d.script, layout: d.layout, style: d.style });
		}
		await page.evaluate(() => { const i = document.getElementById('input'); i.value = ''; i.dispatchEvent(new Event('input')); }); // leave no draft behind
		show('e. type 31 chars', ty);
	}
	await ctx.close();
}

/* ---- (f) desktop: arrow keys through the list ---- */
if (want('desktop')) {
	const { ctx, page, cdp } = await mk({ phone: false });
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: Math.max(1, RATE / 2) });
	const keyTimes = async (key, n) => {
		await page.evaluate(() => { window.__k = []; if (!window.__kh) { window.__kh = 1; addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__k.push(performance.now() - t), 0)); }, true); } window.__k.length = 0; });
		const m0 = await metrics(cdp);
		for (let i = 0; i < n; i++) { await page.keyboard.press(key); await sleep(40); }
		await sleep(200); const k = await page.evaluate(() => window.__k);
		return { keys: k.length, perKeyMs: r1(med(k)), worstKeyMs: r1(Math.max(...k)), ...diff(m0, await metrics(cdp)) };
	};
	const list = [], search = [], typing = [];
	for (let i = 0; i < RUNS; i++) {
		await page.evaluate(() => document.querySelector('.srow')?.focus()); list.push(await keyTimes('ArrowDown', 25));
		await page.click('#sq'); await page.fill('#sq', ''); // the box, then a query that matches many rows
		await page.evaluate(() => document.getElementById('sq').focus());
		const m0 = await metrics(cdp); const tk = []; await page.evaluate(() => { window.__k = []; });
		for (const ch of 'claude') { await page.keyboard.type(ch); await sleep(60); }
		await sleep(300); typing.push({ ...diff(m0, await metrics(cdp)), rows: await page.locator('.srow').count() });
		search.push(await keyTimes('ArrowDown', 25));
		await page.fill('#sq', ''); await page.keyboard.press('Escape'); await sleep(300);
	}
	show('f. list focus ArrowDown x25', list); show('f. search ArrowDown x25', search); show('f. type 6 chars in search', typing);
	await ctx.close();
}
await browser.close();
if (args.includes('--json')) console.log(JSON.stringify(out));
