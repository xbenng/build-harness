// Two-finger scrolling on the desktop page (public/desktop/desk.js; Ben, 2026-12-05: "a two-finger scroll gesture on a trackpad or
// touch screen should send mouse-wheel scroll events to the remote machine, in natural direction") on a throwaway instance:
//   node app/test/e2e-desk-wheel.mjs <base>
// A real Chromium runs ON the desktop and logs the wheel and button events it gets, so each gesture is checked by its effect.
// Computer: wheel events from a trackpad (pixel deltas, as a Mac sends them with natural scrolling already applied) reach the desktop
// in the same direction on both axes, never as a click; view only sends nothing. Phone, touch mode (the default): a two-finger swipe
// up scrolls down (content follows the fingers), down scrolls up, sideways scrolls sideways, with no zoom and no click; a pinch
// still zooms; three fingers move the zoomed view. Reverse scrolling (settings, kept per machine as desk-rev-<machine>) flips the
// computer's wheel and the phone's fingers; the old all-desktops touch switch still counts until a machine has its own choice.
// Stops the desktop it made.
import { chromium } from 'playwright';
import os from 'node:os';
import { end } from './lib/end.mjs';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-desk-wheel.mjs <base>'); end(2); }
else {
const SHELL = SHELL_EXE, FULL = FULL_EXE; // lib/chrome-path.mjs: the newest Playwright builds, else Google Chrome
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
let id = null, inner = null;
const browser = await chromium.launch({ executablePath: SHELL });
const openDesk = async (ctx) => {
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/desk/${id}`);
	let f = null; for (let i = 0; i < 60 && !f; i++) { f = page.frames().find((x) => x.url().includes('/desktop/')); if (!f) await sleep(100); }
	await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && !document.getElementById('ctl').hidden, null, { timeout: 15000 });
	await sleep(400);
	return { page, f };
};
// the settings sheet's Reverse scrolling switch (the page caches the choice per desktop, so it is set the way a person would)
const setRev = async (f, on) => { await f.locator('#more').click(); await sleep(200); await f.locator('#set-reverse').setChecked(on); await f.locator('.sh-box button', { hasText: 'Done' }).click(); await sleep(200); };
const wheels = (L) => L.filter((e) => e.t === 'wheel');
const show = (L) => JSON.stringify(L.map((e) => e.t === 'wheel' ? `w${e.dx ? `x${e.dx}` : ''}${e.dy ? `y${e.dy}` : ''}` : e.t));
try {
	const W = 800, H = 600;
	id = (await api('POST', '/api/desktop', { label: 'e2e wheel', width: W, height: H })).desktop.id;
	const xenv = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth`, GDK_BACKEND: 'x11' };
	inner = await chromium.launch({ executablePath: FULL, headless: false, env: xenv, args: ['--window-position=0,0', `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu', '--kiosk'] });
	const ip = await (await inner.newContext({ viewport: null })).newPage();
	await ip.setContent(`<body style="margin:0;height:100vh;overflow:hidden;background:#345"><script>window.L=[];for(const t of ['mousedown','mouseup','contextmenu','wheel'])addEventListener(t,(e)=>{L.push({t,b:e.button,dx:Math.sign(e.deltaX||0),dy:Math.sign(e.deltaY||0)});e.preventDefault();},{passive:false});</script>`);
	await sleep(1500);
	const log = () => ip.evaluate(() => window.L.splice(0));

	// a computer with a trackpad: the browser's wheel events (natural scrolling already applied by the OS) pass straight through
	{
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		await ctx.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); localStorage.removeItem('desk-full'); } catch {} }, id);
		const { page, f } = await openDesk(ctx);
		ok(await f.locator('#pad').isHidden(), 'computer: no touch layer, noVNC takes the pointer');
		const cb = await page.evaluate(() => { const fr = document.querySelector('#deskview iframe').getBoundingClientRect(); const c = fr && document.querySelector('#deskview iframe').contentDocument.querySelector('#screen canvas').getBoundingClientRect(); return { x: fr.left + c.left + c.width / 2, y: fr.top + c.top + c.height / 2 }; });
		await page.mouse.move(cb.x, cb.y); await sleep(200); await log();
		const swipe = async (dx, dy) => { for (let i = 0; i < 12; i++) { await page.mouse.wheel(dx / 12, dy / 12); await sleep(16); } await sleep(400); return log(); };
		let L = await swipe(0, 300);
		ok(wheels(L).length && wheels(L).every((e) => e.dy > 0) && !L.some((e) => e.t === 'mousedown'), `computer: trackpad scroll down reaches the desktop as wheel down, no click (${show(L)})`);
		L = await swipe(0, -300);
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0) && !L.some((e) => e.t === 'mousedown'), `computer: scroll up reaches it as wheel up (${show(L)})`);
		L = await swipe(300, 0);
		ok(wheels(L).length && wheels(L).every((e) => e.dx > 0), `computer: sideways scroll reaches it sideways (${show(L)})`);
		// Reverse scrolling, per machine (for a remote that flips scrolling itself): the settings sheet's switch, kept for this machine
		await f.locator('#more').click(); await sleep(200);
		ok(await f.locator('#set-reverse').isVisible() && !(await f.locator('#set-reverse').isChecked()), 'computer: settings offer Reverse scrolling, off by default');
		ok(/build's desktops/.test(await f.locator('label[for=set-reverse]').textContent()), `it names the machine (${await f.locator('label[for=set-reverse]').textContent()})`);
		await f.locator('#set-reverse').check(); await f.locator('.sh-box button', { hasText: 'Done' }).click(); await sleep(200);
		ok(await f.evaluate(() => localStorage.getItem('desk-rev-own')) === '1', 'the choice is kept for this machine (desk-rev-own)');
		await page.mouse.move(cb.x, cb.y); await sleep(100); await log();
		L = await swipe(0, 300);
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0) && !L.some((e) => e.t === 'mousedown'), `computer, reversed: scroll down reaches the desktop as wheel up (${show(L)})`);
		L = await swipe(300, 0);
		ok(wheels(L).length && wheels(L).every((e) => e.dx < 0), `computer, reversed: sideways is flipped too (${show(L)})`);
		await setRev(f, false);
		L = await swipe(0, 300);
		ok(wheels(L).length && wheels(L).every((e) => e.dy > 0), `computer: switched off again, the wheel passes as it was (${show(L)})`);
		await f.locator('#ctl').click(); await sleep(300);
		await setRev(f, true);
		L = await swipe(0, 300);
		ok(await f.locator('#ctl').textContent() === 'View only' && !L.length, `computer, view only: scrolling sends nothing, reversed or not (${show(L)})`);
		await setRev(f, false);
		await f.locator('#ctl').click(); await sleep(300);
		await ctx.close();
	}

	// a phone in touch mode (the default)
	{
		const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
		await ctx.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); localStorage.setItem('desk-pad', '0'); localStorage.removeItem('desk-full'); } catch {} }, id);
		let { page, f } = await openDesk(ctx); // a fresh context: no desk-natural or desk-rev-* yet
		const cdp = await ctx.newCDPSession(page);
		const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
		const swipe = async (from, to, fingers, steps = 12) => {
			const at = (p) => Array.from({ length: fingers }, (_, i) => [p[0] + i * 40, p[1]]);
			await touch('touchStart', at(from));
			for (let i = 1; i <= steps; i++) { await touch('touchMove', at([from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps])); await sleep(16); }
			await touch('touchEnd', []); await sleep(400);
		};
		const zoomed = () => f.locator('#zoomchip').isVisible();
		const tr = () => f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
		ok(await f.locator('#pad').isVisible() && await f.locator('#pcur').isHidden(), 'phone: touch mode');
		await log();
		await swipe([160, 520], [160, 360], 2);
		let L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy > 0) && !L.some((e) => e.t === 'mousedown') && !(await zoomed()), `phone: two fingers up scroll down (content follows the fingers), no click, no zoom (${show(L)})`);
		await swipe([160, 360], [160, 520], 2);
		L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0) && !L.some((e) => e.t === 'mousedown'), `phone: two fingers down scroll up (${show(L)})`);
		await swipe([260, 440], [100, 440], 2);
		L = await log();
		ok(wheels(L).length && wheels(L).some((e) => e.dx > 0) && wheels(L).every((e) => e.dx >= 0), `phone: two fingers left scroll right (${show(L)})`);
		// a pinch still zooms (and never scrolls or clicks)
		const c = [195, 440];
		await touch('touchStart', [[c[0] - 30, c[1]], [c[0] + 30, c[1]]]);
		for (let i = 1; i <= 10; i++) { const d = 60 + 14 * i; await touch('touchMove', [[c[0] - d / 2, c[1]], [c[0] + d / 2, c[1]]]); await sleep(16); }
		await touch('touchEnd', []); await sleep(400);
		L = await log();
		ok(await zoomed() && !wheels(L).length && !L.some((e) => e.t === 'mousedown'), `phone: a pinch zooms, no scroll or click (${show(L)})`);
		// zoomed: two fingers still scroll the desktop; three fingers move the view
		const t0 = await tr();
		await swipe([160, 520], [160, 400], 2);
		L = await log();
		ok(wheels(L).some((e) => e.dy > 0) && await tr() === t0, `phone, zoomed: two fingers scroll the desktop, the view stays (${show(L)})`);
		await swipe([120, 500], [200, 560], 3);
		L = await log();
		ok(await tr() !== t0 && !wheels(L).length && !L.some((e) => e.t === 'mousedown'), `phone, zoomed: three fingers move the view, nothing sent (${t0} → ${await tr()})`);
		await f.locator('#zoomchip').tap(); await sleep(300);
		// view only: two fingers never reach the desktop
		await f.locator('#ctl').tap(); await sleep(300);
		await swipe([160, 520], [160, 360], 2);
		L = await log();
		ok(!L.length, `phone, view only: two fingers send nothing (${show(L)})`);
		await f.locator('#ctl').tap(); await sleep(300);
		// Reverse scrolling on this machine: two fingers up now scroll up
		await setRev(f, true);
		await swipe([160, 520], [160, 360], 2);
		L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0), `phone, reversed: two fingers up scroll up (${show(L)})`);
		await swipe([160, 520], [160, 360], 1);
		L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0), `phone, reversed: one finger is flipped too (${show(L)})`);
		// the old all-desktops touch switch (desk-natural '0') still counts while a machine has no choice of its own
		await f.evaluate(() => { localStorage.removeItem('desk-rev-own'); localStorage.setItem('desk-natural', '0'); });
		await page.reload(); f = null; for (let i = 0; i < 60 && !f; i++) { f = page.frames().find((x) => x.url().includes('/desktop/')); if (!f) await sleep(100); }
		await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && !document.getElementById('ctl').hidden, null, { timeout: 15000 }); await sleep(400);
		await swipe([160, 520], [160, 360], 2);
		L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy < 0), `phone: the old 'natural scrolling off' setting still reverses (${show(L)})`);
		await setRev(f, false);
		ok(await f.evaluate(() => localStorage.getItem('desk-rev-own')) === '0', 'switching it off is kept for this machine');
		await swipe([160, 520], [160, 360], 2);
		L = await log();
		ok(wheels(L).length && wheels(L).every((e) => e.dy > 0), `phone: the machine's own choice wins over the old setting (${show(L)})`);
		await ctx.close();
	}
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	await inner?.close().catch(() => {});
	if (id) await api('DELETE', `/api/desktop/${id}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
end(fails ? 1 : 0);
}
