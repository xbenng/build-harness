// node test/perf-churn.mjs <throwaway base> [--rate=4]   (A/B: run it against two throwaway instances, one per build)
// Sidebar churn while chats work: every 300 ms one of three chats gets a "new message" (its time moves to now, it goes to the
// top, state running) and the list is repainted, as a feed event from a working chat does. Phone layout, drawer open, CPU
// throttled. Reports frames, the page's script/style/layout cost and how many nodes the repaints (re)inserted into #sessions.
// Headless Chromium, not Safari; the absolute numbers are only comparable between runs on the same machine.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const args = process.argv.slice(2), BASE = args.find((a) => /^https?:/.test(a)) || 'http://127.0.0.1:3996';
const RATE = Number((args.find((a) => a.startsWith('--rate=')) || '--rate=4').split('=')[1]);
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
const page = await ctx.newPage();
// the list as the server would send it while three chats work: each reload, the next of them has a new message (time = now, top)
let tick = -1, work = null, last = null;
await page.route(/\/api\/sessions(\?|$)/, async (r) => {
	if (r.request().method() !== 'GET') return r.continue();
	const res = await r.fetch(), d = await res.json();
	work ||= d.sessions.filter((s) => !s.pinned).slice(2, 5).map((s) => s.id);
	if (tick >= 0) { const id = work[tick % 3], i = d.sessions.findIndex((s) => s.id === id); const s = d.sessions.splice(i, 1)[0]; s.state = 'running'; s.last = new Date().toISOString(); s.preview = 'working… ' + tick; const at = d.sessions.findIndex((x) => !x.pinned); d.sessions.splice(at < 0 ? 0 : at, 0, s); }
	last = d.sessions; r.fulfill({ response: res, json: d });
});
await page.route('**/api/sessions/*', (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) : r.continue()));
const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable');
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(2500);
await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(800);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
const m = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
const a = await m();
const res = {};
await page.evaluate(() => {
	let moved = 0; const mo = new MutationObserver((l) => { for (const r of l) moved += r.addedNodes.length; }); mo.observe(document.getElementById('sessions'), { childList: true });
	const f = { t: [], go: true }; const loop = (t) => { if (!f.go) return; f.t.push(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
	window.__go = () => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) });
	window.__stop = () => { f.go = false; mo.disconnect(); const d = f.t.slice(1).map((t, i) => t - f.t[i]); return { moved, frames: d.length, worst: Math.round(Math.max(...d)), dropped: d.filter((x) => x > 25).length, rows: document.querySelectorAll('.srow').length }; };
});
for (let i = 0; i < 20; i++) { tick = i; await page.evaluate(() => window.__go()); await sleep(300); }
await sleep(400);
// the drawn rows must be exactly the list the page was given last, in its order (titles; app chats carry a phone mark)
const drawn = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow .name')].map((e) => e.textContent));
const want = last.map((x) => (x.app ? '📱 ' : '') + x.title), orderOk = drawn.length === want.length && drawn.every((t, k) => t === want[k]);
Object.assign(res, await page.evaluate(() => window.__stop()), { orderOk });
const z = await m(), r1 = (x) => Math.round(x * 1000);
console.log(JSON.stringify({ ...res, task: r1(z.TaskDuration - a.TaskDuration), script: r1(z.ScriptDuration - a.ScriptDuration), style: r1(z.RecalcStyleDuration - a.RecalcStyleDuration), layout: r1(z.LayoutDuration - a.LayoutDuration) }));
await b.close();
