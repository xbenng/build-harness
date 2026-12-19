// The desktop page as a phone remote desktop (public/desktop/desk.js, Ben 2026-11-29: "make sure it is a full featured mobile remote
// desktop") on a throwaway instance started with DESKTOP_DOWNLOADS=<dir>:
//   node app/test/e2e-desk-mobile.mjs <base> <downloads dir>
// A real Chromium runs ON the desktop and logs what it receives; touches go in through CDP on a phone viewport. Touch mode: tap
// clicks under the finger, one finger scrolls, hold and lift right-clicks, hold then move drags, two- and three-finger taps; pinch
// zooms locally and a tap while zoomed still lands on the right desktop pixel; the zoom chip resets; view only pans and pinches but
// never clicks; sticky Shift and Ctrl reach the desktop (A, Ctrl-click); the Fn page sends Home; full screen hides the bar; settings
// keep the quality; a file sent from the phone lands in the downloads dir; something copied on the desktop is offered to copy.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome
const BASE = process.argv[2], DL = process.argv[3];
if (!BASE || !DL) { console.error('usage: e2e-desk-mobile.mjs <base> <downloads dir (the instance\'s DESKTOP_DOWNLOADS)>'); process.exit(2); }
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
const PW = `${os.homedir()}/.cache/ms-playwright`;
const SHELL = SHELL_EXE, FULL = FULL_EXE;
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
let id = null, inner = null;
const browser = await chromium.launch({ executablePath: SHELL });
try {
	const W = 800, H = 600;
	id = (await api('POST', '/api/desktop', { label: 'e2e mobile', width: W, height: H })).desktop.id;
	const xenv = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth`, GDK_BACKEND: 'x11' };
	const mouse = () => { const m = /x:(\d+) y:(\d+)/.exec(String(execFileSync('xdotool', ['getmouselocation'], { env: xenv }))); return { x: Number(m[1]), y: Number(m[2]) }; };
	inner = await chromium.launch({ executablePath: FULL, headless: false, env: xenv, args: ['--window-position=0,0', `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu', '--kiosk'] });
	const ip = await (await inner.newContext({ viewport: null })).newPage();
	await ip.setContent(`<body style="margin:0;height:100vh;overflow:hidden;background:#345"><textarea id="t" style="position:absolute;left:600px;top:20px;width:150px;height:40px">copied-from-desktop</textarea><script>window.L=[];for(const t of ['mousedown','mouseup','contextmenu','wheel'])addEventListener(t,(e)=>{L.push({t,b:e.button,dy:e.deltaY||0,ctrl:e.ctrlKey,x:e.screenX,y:e.screenY});if(t==='contextmenu')e.preventDefault();},{passive:false});addEventListener('mousemove',(e)=>{if(e.buttons)L.push({t:'dragmove'});});addEventListener('keydown',(e)=>L.push({t:'key',k:e.key}));</script>`);
	await sleep(1500);
	const log = () => ip.evaluate(() => window.L.splice(0));

	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await ctx.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); localStorage.setItem('desk-pad', '0'); localStorage.removeItem('desk-full'); } catch {} }, id);
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/desk/${id}`);
	let f = null; for (let i = 0; i < 60 && !f; i++) { f = page.frames().find((x) => x.url().includes('/desktop/')); if (!f) await sleep(100); }
	await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && !document.getElementById('ctl').hidden, null, { timeout: 15000 });
	await sleep(500);
	const cdp = await ctx.newCDPSession(page);
	const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
	const tap = async (p, fingers = 1) => { await touch('touchStart', Array.from({ length: fingers }, (_, i) => [p[0] + i * 40, p[1]])); await sleep(60); await touch('touchEnd', []); };
	const swipe = async (from, to, steps = 10, holdFirst = 0) => { await touch('touchStart', [from]); if (holdFirst) await sleep(holdFirst); for (let i = 1; i <= steps; i++) { await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]]); await sleep(16); } await touch('touchEnd', []); };
	const pinch = async (c, d0, d1, steps = 10) => { await touch('touchStart', [[c[0] - d0 / 2, c[1]], [c[0] + d0 / 2, c[1]]]); for (let i = 1; i <= steps; i++) { const d = d0 + ((d1 - d0) * i) / steps; await touch('touchMove', [[c[0] - d / 2, c[1]], [c[0] + d / 2, c[1]]]); await sleep(16); } await touch('touchEnd', []); };
	// where on the desktop a finger at page point p lands (from the canvas's on-screen box, zoom included)
	const frameOff = await page.evaluate(() => { const r = document.querySelector('#deskview iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; });
	const deskAt = async (p) => { const b = await f.evaluate(() => { const r = document.querySelector('#screen canvas').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; }); return { x: ((p[0] - frameOff.x - b.l) * W) / b.w, y: ((p[1] - frameOff.y - b.t) * H) / b.h }; };
	const near = (a, b, tol = 4) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

	ok(await f.locator('#pad').isVisible() && await f.locator('#pcur').isHidden(), 'phone: the touch layer is on, no drawn pointer in touch mode');
	// touch mode
	let want = await deskAt([200, 400]);
	await tap([200, 400]); await sleep(400);
	let L = await log();
	ok(L.some((e) => e.t === 'mousedown' && e.b === 0), `touch: tap = left click (${JSON.stringify(L.map((e) => e.t + e.b))})`);
	ok(near(mouse(), want), `touch: the click lands under the finger (${JSON.stringify(mouse())} vs ${Math.round(want.x)},${Math.round(want.y)})`);
	await swipe([200, 500], [200, 350]); await sleep(400);
	L = await log();
	ok(L.some((e) => e.t === 'wheel' && e.dy > 0) && !L.some((e) => e.t === 'mousedown'), `touch: one finger up scrolls down, no click (${JSON.stringify(L.map((e) => e.t + (e.dy || '')))})`);
	await touch('touchStart', [[150, 450]]); await sleep(650); await touch('touchEnd', []); await sleep(400);
	L = await log();
	ok(L.some((e) => e.t === 'mousedown' && e.b === 2), `touch: hold and lift = right click (${JSON.stringify(L.map((e) => e.t + e.b))})`);
	await swipe([150, 450], [220, 470], 10, 650); await sleep(400);
	L = await log();
	const di = L.findIndex((e) => e.t === 'mousedown' && e.b === 0), ui = L.findIndex((e) => e.t === 'mouseup' && e.b === 0);
	ok(di >= 0 && ui > di && L.slice(di, ui).some((e) => e.t === 'dragmove'), `touch: hold then move = drag (${JSON.stringify(L.map((e) => e.t))})`);
	await tap([150, 450], 2); await sleep(400);
	ok((await log()).some((e) => e.t === 'mousedown' && e.b === 2), 'touch: two-finger tap = right click');
	await tap([120, 450], 3); await sleep(400);
	ok((await log()).some((e) => e.t === 'mousedown' && e.b === 1), 'touch: three-finger tap = middle click');
	// the black around the fitted picture: a tap there clicks nothing (review: it clicked the desktop's edge)
	const pic = await f.evaluate(() => { const r = document.querySelector('#screen canvas').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
	await tap([200, frameOff.y + pic.bottom + 60]); await sleep(400);
	ok((await log()).filter((e) => e.t === 'mousedown').length === 0, 'touch: a tap on the black around the picture does not click');
	// hold one finger, then pinch: zoom only, no right click on lift (review)
	await touch('touchStart', [[180, 420]]); await sleep(650);
	await touch('touchStart', [[180, 420], [240, 420]]); for (const d of [80, 110, 140]) { await touch('touchMove', [[210 - d / 2, 420], [210 + d / 2, 420]]); await sleep(20); } await touch('touchEnd', []); await sleep(400);
	ok(!(await log()).some((e) => e.t === 'mousedown'), 'touch: hold, then pinch: no right click');
	await f.locator('#zoomchip').tap().catch(() => {}); await sleep(200);

	// pinch to zoom, then a tap still lands on the right pixel
	await pinch([195, 420], 60, 200); await sleep(300);
	ok(await f.locator('#zoomchip').isVisible(), `pinch out zooms in (${await f.locator('#zoomchip').textContent()})`);
	ok((await log()).filter((e) => e.t === 'mousedown').length === 0, 'pinching never clicks');
	want = await deskAt([230, 380]);
	await tap([230, 380]); await sleep(400); await log();
	ok(near(mouse(), want), `zoomed: a tap lands on the desktop pixel under the finger (${JSON.stringify(mouse())} vs ${Math.round(want.x)},${Math.round(want.y)})`);
	await page.screenshot({ path: `${OUT}/desk-mobile-zoom.png` });
	await f.locator('#zoomchip').tap(); await sleep(300);
	ok(await f.locator('#zoomchip').isHidden(), 'the zoom chip fits it again');

	// view only: look around, never click
	await f.locator('#ctl').tap(); await sleep(300);
	ok(await f.locator('#ctl').textContent() === 'View only', 'view only');
	await pinch([195, 420], 60, 220); await sleep(200);
	const tr0 = await f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	await swipe([200, 450], [300, 520]); await sleep(200);
	const tr1 = await f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	ok(tr0 && tr1 && tr0 !== tr1, `view only: pinch zooms and a drag moves the view (${tr0} → ${tr1})`);
	await tap([200, 450]); await sleep(400);
	ok((await log()).filter((e) => e.t === 'mousedown').length === 0, 'view only: a tap does not click');
	// a slow pan longer than the page's 2.5 s poll keeps moving (review: the poll ended it)
	const trA = await f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	await touch('touchStart', [[200, 450]]);
	for (let i = 1; i <= 40; i++) { await touch('touchMove', [[200 - i * 2, 450 - i]]); await sleep(90); } // ~3.6 s
	const trB = await f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	for (let i = 41; i <= 50; i++) { await touch('touchMove', [[200 - i * 2, 450 - i]]); await sleep(60); }
	const trC = await f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	await touch('touchEnd', []);
	ok(trA !== trB && trB !== trC, `view only: a pan longer than 3 s keeps moving (${trB} → ${trC})`);
	await f.locator('#zoomchip').tap(); await f.locator('#ctl').tap(); await sleep(300);

	// keys: sticky Shift types a capital, sticky Ctrl makes a Ctrl-click, the Fn page sends Home
	await f.locator('#kbd').tap(); await sleep(150);
	await f.locator('#keys .kpage[data-p="1"] [data-k="shift"]').tap(); await sleep(100);
	await page.keyboard.type('a'); await sleep(400);
	L = await log();
	ok(L.some((e) => e.t === 'key' && e.k === 'A'), `sticky Shift + a = A (${JSON.stringify(L.filter((e) => e.t === 'key').map((e) => e.k))})`);
	ok(await f.locator('#keys .kpage[data-p="1"] [data-k="shift"].on').count() === 0, 'a sticky modifier lets go after one key');
	await f.locator('#keys .kpage[data-p="1"] [data-k="ctrl"]').tap(); await sleep(100);
	await tap([200, 420]); await sleep(400);
	ok((await log()).some((e) => e.t === 'mousedown' && e.ctrl), 'sticky Ctrl + tap = Ctrl-click');
	await f.locator('#keys [data-k="page"]').tap(); await sleep(150);
	ok(await f.locator('#keys .kpage[data-p="2"]').isVisible() && await f.locator('#keys .kpage[data-p="1"]').isHidden(), 'Fn shows the second key page');
	await f.locator('#keys [data-k="Home"]').tap(); await sleep(300);
	ok((await log()).some((e) => e.t === 'key' && e.k === 'Home'), 'the Home key reaches the desktop');
	await ip.evaluate(() => { window.__c = []; addEventListener('keydown', (e) => window.__c.push({ k: e.key, c: e.ctrlKey, s: e.shiftKey }), { capture: true }); });
	await f.locator('#keys [data-k="ctrl+shift+t"]').tap(); await sleep(400);
	const cs = await ip.evaluate(() => window.__c);
	ok(cs.some((e) => e.k.toLowerCase() === 't' && e.c && e.s), `^⇧T arrives as Ctrl+Shift+T (${JSON.stringify(cs)})`);
	await page.screenshot({ path: `${OUT}/desk-mobile-keys.png` });
	await f.locator('#keys [data-k="page"]').tap(); await sleep(100);
	ok(await f.locator('#keys .kpage[data-p="1"]').isVisible(), 'Fn again: back to the first page');
	await f.locator('#kbd').tap(); await sleep(100);

	// full screen: on a phone it is in the ⋯ sheet (the bar has no room for it, 2026-12-07), as is Start a desktop
	ok(await f.locator('#full').isHidden() && await f.locator('#add').isHidden(), 'a phone\'s bar has no full screen or + button');
	await f.locator('#more').tap(); await sleep(200);
	ok(await f.locator('.sh-box button', { hasText: 'Start a desktop…' }).isVisible(), 'the ⋯ sheet offers Start a desktop');
	await f.locator('.sh-box button', { hasText: 'Full screen' }).tap(); await sleep(300);
	ok(await f.locator('#bar').isHidden() && await f.locator('#unfull').isVisible(), 'full screen hides the bar, a button brings it back');
	await page.screenshot({ path: `${OUT}/desk-mobile-full.png` });
	await f.locator('#unfull').tap(); await sleep(300);
	ok(await f.locator('#bar').isVisible(), 'the bar is back');

	// settings: quality kept; send a file
	await f.locator('#more').tap(); await sleep(200);
	ok(await f.locator('.sh-box h3').textContent() === 'Desktop settings', 'settings sheet opens');
	await f.locator('.sh-box select').selectOption('low');
	ok(await f.evaluate(() => localStorage.getItem('desk-quality')) === 'low', 'quality choice is kept');
	writeFileSync('/tmp/e2e-desk-upload.txt', 'hello from the phone\n');
	await f.locator('.sh-box input[type=file]').setInputFiles('/tmp/e2e-desk-upload.txt');
	await sleep(1500);
	ok(existsSync(`${DL}/e2e-desk-upload.txt`) && readFileSync(`${DL}/e2e-desk-upload.txt`, 'utf8') === 'hello from the phone\n', 'a file sent from the phone lands in the downloads folder');
	ok(/Saved to/.test(await f.locator('#note').textContent()), `the page says where (${await f.locator('#note').textContent()})`);
	await f.evaluate(() => localStorage.setItem('desk-quality', 'auto'));

	// the desktop copies something: the page offers it
	await ip.focus('#t'); await ip.evaluate(() => document.getElementById('t').select());
	execFileSync('xdotool', ['key', 'ctrl+c'], { env: xenv }); await sleep(1500);
	ok(await f.locator('#toast').isVisible() && /copied-from-desktop/.test(await f.locator('#toast').textContent()), `something copied on the desktop is offered (${await f.locator('#toast').textContent().catch(() => '')})`);
	await ctx.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	await inner?.close().catch(() => {});
	if (id) await api('DELETE', `/api/desktop/${id}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
