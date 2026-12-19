// node test/perf-drawer.mjs <throwaway base> [--rate=4] [--runs=5] [--from=8]
// The phone sidebar pulled in from the left edge, frame by frame: every rAF delta from touchstart through the settle animation,
// with the moments the drag starts and the finger lifts, so a hitch can be placed (first move / mid-drag / release / settle).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const args = process.argv.slice(2), BASE = args.find((a) => /^https?:/.test(a)) || 'http://127.0.0.1:3996';
const opt = (k, d) => Number((args.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1]);
const RATE = opt('rate', 4), RUNS = opt('runs', 5), FROM = opt('from', 8); // --from=150: a swipe from the middle of the chat (the 'maybe' path)
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
// rows' times move on every reload, as while chats work, so a repaint really redraws some rows while the sidebar is closed
let bump = 0;
const page = await ctx.newPage();
await page.route(/\/api\/sessions(\?|$)/, async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(), d = await res.json(); bump++; for (const s of d.sessions.slice(0, 6)) s.preview = 'update ' + bump + ' ' + s.id.slice(0, 4); r.fulfill({ response: res, json: d }); });
const cdp = await ctx.newCDPSession(page);
const id = (await (await fetch(BASE + '/api/sessions')).json()).sessions[0].id; // a chat open, as when he swipes from it
await page.goto(BASE + '/#/s/' + id); await page.waitForSelector('.srow'); await sleep(2000);
const open = () => page.evaluate(() => document.getElementById('app').classList.contains('drawer-open'));
const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
const all = [];
for (let r = 0; r < RUNS; r++) {
	if (await open()) { await send('touchStart', [300, 400]); for (let x = 300; x >= 20; x -= 20) { await send('touchMove', [x, 400]); await sleep(16); } await send('touchEnd'); await sleep(700); }
	// the list repaints while the sidebar is closed (a feed event), as it does all the time with chats working
	await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) })); await sleep(700);
	await page.evaluate(() => { window.__f = { t: [], go: true, marks: {} }; const loop = (t) => { if (!window.__f.go) return; window.__f.t.push(t); requestAnimationFrame(loop); }; requestAnimationFrame(loop); });
	await sleep(100);
	await page.evaluate(() => { window.__f.marks.start = performance.now(); });
	await send('touchStart', [FROM, 420]);
	for (let x = FROM; x <= FROM + 322; x += 16) { await send('touchMove', [x, 420]); await sleep(16); }
	await page.evaluate(() => { window.__f.marks.lift = performance.now(); });
	await send('touchEnd'); await sleep(600);
	const f = await page.evaluate(() => { window.__f.go = false; return window.__f; });
	const d = f.t.slice(1).map((t, i) => ({ at: f.t[i + 1], dt: t - f.t[i] }));
	const phase = (x) => x.at < f.marks.start ? 'before' : x.at < f.marks.start + 120 ? 'first' : x.at < f.marks.lift ? 'drag' : x.at < f.marks.lift + 300 ? 'release' : 'after';
	const by = {}; for (const x of d) { const p = phase(x); (by[p] ||= []).push(Math.round(x.dt)); }
	all.push(by); console.log(`run ${r + 1}`, (await open()) ? 'opened' : 'NOT OPEN', Object.entries(by).map(([k, v]) => `${k}: worst ${Math.max(...v)} >25ms ${v.filter((x) => x > 25).length}/${v.length}`).join(' | '));
}
await b.close();
