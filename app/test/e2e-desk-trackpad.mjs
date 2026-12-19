// Trackpad mode on the desktop page (public/desktop/desk.js, Ben 2026-11-29) on a throwaway instance:
//   node app/test/e2e-desk-trackpad.mjs <base>
// A phone (touch) opens a desktop, turns trackpad mode on, and touch gestures go in through CDP. A real Chromium runs ON the desktop
// with a page that logs what it receives, so each gesture is checked by its effect: a one-finger swipe moves the pointer (relative,
// not to the finger), a tap is a left click, a two-finger tap a right click, a two-finger swipe up scrolls down, press-and-hold then
// move drags with the button held. Screenshot in /tmp/e2e-desktop/desk-trackpad.png. Stops the desktop it made.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-desk-trackpad.mjs <base>'); process.exit(2); }
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
import { SHELL_EXE as SHELL, FULL_EXE as FULL } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
let id = null, inner = null;
const browser = await chromium.launch({ executablePath: SHELL });
try {
	const W = 800, H = 600;
	id = (await api('POST', '/api/desktop', { label: 'e2e trackpad', width: W, height: H })).desktop.id;
	const xenv = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth`, GDK_BACKEND: 'x11' };
	const mouse = () => { const m = /x:(\d+) y:(\d+)/.exec(String(execFileSync('xdotool', ['getmouselocation'], { env: xenv }))); return { x: Number(m[1]), y: Number(m[2]) }; };
	// a browser on the desktop, filling it, that logs every pointer event it gets
	inner = await chromium.launch({ executablePath: FULL, headless: false, env: xenv, args: ['--window-position=0,0', `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu'] });
	const ip = await (await inner.newContext({ viewport: null })).newPage();
	await ip.setContent(`<body style="margin:0;height:100vh;overflow:hidden;background:#345"><script>window.L=[];for(const t of ['mousedown','mouseup','contextmenu','wheel','dblclick'])addEventListener(t,(e)=>{L.push({t,b:e.button,bs:e.buttons,dy:e.deltaY||0});if(t==='contextmenu')e.preventDefault();},{passive:false});addEventListener('mousemove',(e)=>{if(e.buttons)L.push({t:'dragmove',bs:e.buttons});});</script>`);
	await sleep(1200);
	const log = () => ip.evaluate(() => window.L.splice(0));

	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await ctx.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); } catch {} }, id);
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/desk/${id}`);
	let f = null; for (let i = 0; i < 60 && !f; i++) { f = page.frames().find((x) => x.url().includes('/desktop/')); if (!f) await sleep(100); }
	await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && !document.getElementById('ctl').hidden, null, { timeout: 15000 });
	ok(await f.locator('#padbtn').isVisible(), 'phone, in control: the trackpad button shows');
	ok(await f.locator('#pcur').isHidden(), 'trackpad starts off (no drawn pointer)');
	await f.locator('#padbtn').click();
	ok(await f.locator('#pad').isVisible() && await f.locator('#pcur').isVisible(), 'trackpad on: the touch layer and pointer show');
	ok(await f.evaluate(() => localStorage.getItem('desk-pad')) === '1', 'the choice is kept');
	const cdp = await ctx.newCDPSession(page);
	const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
	const swipe = async (from, to, fingers = 1, steps = 10, holdFirst = 0) => {
		const at = (p) => Array.from({ length: fingers }, (_, i) => [p[0] + i * 40, p[1]]);
		await touch('touchStart', at(from)); if (holdFirst) await sleep(holdFirst);
		for (let i = 1; i <= steps; i++) { await touch('touchMove', at([from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps])); await sleep(16); }
		await touch('touchEnd', []);
	};
	const tap = async (p, fingers = 1) => { await touch('touchStart', Array.from({ length: fingers }, (_, i) => [p[0] + i * 40, p[1]])); await sleep(60); await touch('touchEnd', []); };

	// one finger: relative movement, not "click where the finger is"
	await tap([100, 300]); await sleep(400); await log(); // a first tap only places the pointer where it already is (centre)
	const m0 = mouse();
	await swipe([60, 600], [110, 600]); await sleep(500);
	const m1 = mouse();
	ok(m1.x > m0.x + 40 && m1.x < 760 && Math.abs(m1.y - m0.y) < 25, `a swipe right moves the pointer right from where it was (${m0.x},${m0.y} → ${m1.x},${m1.y}), not to the finger`);
	ok((await log()).filter((e) => e.t === 'mousedown').length === 0, 'moving does not click');
	await tap([300, 500]); await sleep(400);
	let L = await log();
	ok(L.some((e) => e.t === 'mousedown' && e.b === 0) && L.some((e) => e.t === 'mouseup' && e.b === 0), `tap = left click (${JSON.stringify(L.map((e) => e.t + e.b))})`);
	const m2 = mouse(); ok(Math.abs(m2.x - m1.x) < 3 && Math.abs(m2.y - m1.y) < 3, 'the click lands where the pointer is, not under the finger');
	await tap([200, 500], 2); await sleep(400);
	L = await log();
	ok(L.some((e) => e.t === 'mousedown' && e.b === 2) || L.some((e) => e.t === 'contextmenu'), `two-finger tap = right click (${JSON.stringify(L.map((e) => e.t + e.b))})`);
	await swipe([150, 650], [150, 450], 2, 12); await sleep(500);
	L = await log();
	ok(L.some((e) => e.t === 'wheel' && e.dy > 0), `two-finger swipe up scrolls down (${JSON.stringify(L.filter((e) => e.t === 'wheel').map((e) => e.dy))})`);
	ok(!L.some((e) => e.t === 'mousedown'), 'scrolling does not click');
	await swipe([100, 600], [60, 600], 1, 10, 650); await sleep(500);
	L = await log();
	const di = L.findIndex((e) => e.t === 'mousedown' && e.b === 0), ui = L.findIndex((e) => e.t === 'mouseup' && e.b === 0);
	ok(di >= 0 && ui > di && L.slice(di, ui).some((e) => e.t === 'dragmove' && e.bs & 1), `hold then move = drag with the button down (${JSON.stringify(L.map((e) => e.t))})`);
	await page.screenshot({ path: `${OUT}/desk-trackpad.png` });
	// a drag cut short by going view only: the button is released and noVNC's capture cover does not stay over the page
	await touch('touchStart', [[120, 600]]); await sleep(650); await touch('touchMove', [[100, 600]]); await sleep(150);
	ok(await f.evaluate(() => document.getElementById('pcur').classList.contains('drag')), 'hold: a drag is under way');
	await log();
	await f.locator('#ctl').evaluate((b) => b.click()); await sleep(400); // (the finger is still down on the layer)
	L = await log();
	ok(L.some((e) => e.t === 'mouseup' && e.b === 0), `going view only mid-drag releases the button (${JSON.stringify(L.map((e) => e.t))})`);
	ok(await f.evaluate(() => { const c = document.getElementById('noVNC_mouse_capture_elem'); return !c || c.style.display === 'none'; }), "noVNC's capture cover is not left over the page");
	await touch('touchEnd', []); await sleep(200);
	await f.locator('#ctl').click(); await sleep(200);
	await tap([300, 500]); await sleep(400);
	ok((await log()).some((e) => e.t === 'mousedown' && e.b === 0), 'back in control: the next tap clicks at once');
	// a system-cancelled touch never clicks
	await touch('touchStart', [[200, 500]]); await sleep(60); await touch('touchCancel', []); await sleep(300);
	ok(!(await log()).some((e) => e.t === 'mousedown'), 'touchcancel: no click');
	// view only: the layer goes away (noVNC's own pan/zoom gestures take over)
	await f.locator('#ctl').click(); await sleep(200);
	ok(await f.locator('#pcur').isHidden() && await f.locator('#padbtn').isHidden(), 'view only: no trackpad pointer or button');
	await f.locator('#ctl').click(); await sleep(200);
	ok(await f.locator('#pcur').isVisible(), 'back in control: the trackpad is on again');
	await f.locator('#padbtn').click();
	ok(await f.locator('#pcur').isHidden(), 'trackpad off again');
	await ctx.close();
	// a desktop browser (mouse) never gets the button
	const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const dp = await dctx.newPage();
	await dp.goto(`${BASE}/desktop/?id=${id}`);
	await dp.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
	await sleep(300);
	ok(await dp.locator('#padbtn').isHidden(), 'desktop browser: no trackpad button');
	await dctx.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	await inner?.close().catch(() => {});
	if (id) await api('DELETE', `/api/desktop/${id}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
