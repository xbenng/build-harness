// Virtual desktops in the page (#/desk, public/desktop/, lib/desktop.mjs) on a throwaway instance:
//   node app/test/e2e-desktop.mjs <base> [share base]
// The WebSocket gates (no ticket, a used ticket, a foreign Origin; the share listener has no desktop route); desktop browser: the
// picker, opening a desktop by URL, a click and typing land on the X display (zenity's entry field gets the text), "resize to this
// screen" reshapes the desktop; an agent-style desktop opens view only (a click does nothing) until Take control, and its actions
// show as the pulsing "Claude: …" line; phone: key row and size button, screenshots in /tmp/e2e-desktop. Stops every desktop it made.
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome
const BASE = process.argv[2], SHARE = process.argv[3] || null;
if (!BASE) { console.error('usage: e2e-desktop.mjs <base> [share base]'); process.exit(2); }
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
const EXE = SHELL_EXE;
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port, runtime = `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}`;
const xenv = (id) => ({ PATH: process.env.PATH, DISPLAY: `:${id}`, XAUTHORITY: `${runtime}/${id}.xauth`, GDK_BACKEND: 'x11' });
const mouse = (id) => String(execFileSync('xdotool', ['getmouselocation'], { env: xenv(id) }));
const geometry = (id) => String(execFileSync('xdotool', ['getdisplaygeometry'], { env: xenv(id) })).trim();
// a raw upgrade request: resolves to the HTTP status (101 = upgraded)
const wsTry = (base, path, headers = {}) => new Promise((res) => {
	const u = new URL(base);
	const req = http.request({ host: u.hostname, port: u.port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', ...headers } });
	req.on('upgrade', (r, s) => { s.destroy(); res(101); }); req.on('response', (r) => { r.resume(); res(r.statusCode); }); req.on('error', () => res(0)); req.end();
});
const frameOf = async (page) => { for (let i = 0; i < 60; i++) { const f = page.frames().find((x) => x.url().includes('/desktop/')); if (f) return f; await sleep(100); } throw new Error('no desktop frame'); };
const connected = (f) => f.waitForFunction(() => { const c = document.querySelector('#screen canvas'); return c && c.width > 0 && document.querySelector('#ctl') && !document.querySelector('#ctl').hidden; }, null, { timeout: 15000 });
const made = [];
const browser = await chromium.launch({ executablePath: EXE });
try {
	const start = await api('POST', '/api/desktop', { label: 'e2e mine', width: 1024, height: 700 });
	ok(start.status === 201 && start.desktop?.kind === 'own', `POST /api/desktop starts one (${start.status} ${start.error || ''})`);
	const id = start.desktop.id; made.push(id);

	// ---------- gates ----------
	ok(await wsTry(BASE, `/api/desktop/${id}/ws`) === 403, 'no ticket: refused');
	const t1 = (await api('POST', `/api/desktop/${id}/ticket`)).ticket;
	ok(await wsTry(BASE, `/api/desktop/${id}/ws?t=${t1}`, { Origin: 'https://evil.example' }) === 403, 'foreign Origin: refused');
	ok(await wsTry(BASE, `/api/desktop/${id}/ws?t=${t1}`) === 101, 'a local caller with a ticket gets the stream');
	ok(await wsTry(BASE, `/api/desktop/${id}/ws?t=${t1}`) === 403, 'the same ticket again: refused');
	const t2 = (await api('POST', `/api/desktop/${id}/ticket`)).ticket;
	ok(await wsTry(BASE, `/api/desktop/9999/ws?t=${t2}`) === 404, 'unknown desktop: 404');
	if (SHARE) ok(![101].includes(await wsTry(SHARE, `/api/desktop/${id}/ws?t=${t2}`)), 'the public share listener never streams a desktop');

	// ---------- desktop browser ----------
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/desk`);
	let f = await frameOf(page);
	await f.waitForSelector('.empty .card', { timeout: 10000 });
	ok(await page.locator('#deskview').isVisible() && await page.locator('#chat').isHidden(), 'the desk view replaces the chat pane');
	ok(await f.locator('.card', { hasText: 'e2e mine' }).count() === 1 && await f.locator('.tab.all.on').count() === 1, 'the home page (the All tab) lists the running desktop by its name');
	await page.screenshot({ path: `${OUT}/desk-picker.png` });
	await f.locator('.card', { hasText: 'e2e mine' }).locator('.cpic').click();
	await connected(f);
	ok(await page.evaluate(() => location.hash) === `#/desk/${id}`, 'opening it puts its id in the URL');
	ok(await f.locator('#ctl').textContent() === 'Controlling', 'a desktop you started opens in control');
	await sleep(1200);
	ok((await api('GET', '/api/desktop')).desktops.find((d) => d.id === id)?.viewers === 1, 'the server counts the viewer');
	// it opens fitted at its own size (Ben, 2026-11-29); the Size button (fit → actual → resize) makes it take the view's size
	ok(geometry(id) === '1024 700', `a desktop you started keeps its own size (${geometry(id)})`);
	await f.locator('#fit').click(); await sleep(200); await f.locator('#fit').click(); await sleep(1500);
	const box = await f.locator('#screen').boundingBox();
	ok(geometry(id) === `${Math.floor(box.width)} ${Math.floor(box.height)}` || geometry(id) === `${Math.round(box.width)} ${Math.round(box.height)}`, `the desktop resized to the view (${geometry(id)} vs ${box.width}x${box.height})`);
	// a click lands where it was made
	const canvas = f.locator('#screen canvas');
	const cb = await canvas.boundingBox();
	await page.mouse.click(cb.x + 150, cb.y + 120); await sleep(500);
	ok(/x:15\d y:12\d/.test(mouse(id)), `a click moves the desktop's pointer there (${mouse(id).trim()})`);
	// typing reaches a window: zenity's entry prints what was typed when Enter closes it
	const z = spawn('zenity', ['--entry', '--text=e2e'], { env: { ...process.env, ...xenv(id) } });
	let zout = ''; z.stdout.on('data', (d) => (zout += d));
	// click into its window through the page, as a person would (the desktop is 1:1 with the view in resize mode)
	const win = String(execFileSync('xdotool', ['search', '--sync', '--name', 'entry', 'getwindowgeometry', '--shell'], { env: xenv(id), timeout: 10000 }));
	const g = Object.fromEntries(win.trim().split('\n').map((l) => l.split('=')));
	await sleep(800);
	await page.mouse.click(cb.x + Number(g.X) + Number(g.WIDTH) / 2, cb.y + Number(g.Y) + Number(g.HEIGHT) / 2); await sleep(300);
	await page.keyboard.type('Hi there 42'); await page.keyboard.press('Enter');
	await new Promise((r) => { z.on('exit', r); setTimeout(r, 4000); });
	ok(zout.trim() === 'Hi there 42', `typed text reached the window (${JSON.stringify(zout.trim())})`);
	try { z.kill(); } catch {}
	await page.screenshot({ path: `${OUT}/desk-own.png` });

	// ---------- an agent's desktop: view only, then Take control; its actions show ----------
	const agent = await api('POST', '/api/desktop', { label: 'e2e agent', width: 900, height: 600 });
	made.push(agent.desktop.id);
	// the REST route marks desktops as yours; flip this one to an agent's the way desktop_start would have
	await page.goto(`${BASE}/desktop/?id=${agent.desktop.id}`);
	await page.evaluate((aid) => sessionStorage.setItem(`desk-ctl-${aid}`, '0'), agent.desktop.id);
	await page.reload();
	f = page.mainFrame();
	await connected(f);
	ok(await f.locator('#ctl').textContent() === 'View only', 'a view-only desktop says so');
	const before = mouse(agent.desktop.id);
	const ab = await f.locator('#screen canvas').boundingBox();
	await page.mouse.click(ab.x + 300, ab.y + 200); await sleep(400);
	ok(mouse(agent.desktop.id) === before, 'view only: a click does nothing');
	await api('POST', `/api/desktop/${agent.desktop.id}/act`, { actions: [{ click: [40, 40] }] });
	await f.waitForSelector('#agent:not([hidden])', { timeout: 6000 }).catch(() => {});
	ok(/Claude: .*clicked 40,40/.test(await f.locator('#agent').textContent()), `Claude's action shows in the bar (${await f.locator('#agent').textContent()})`);
	await f.locator('#ctl').click();
	ok(await f.locator('#ctl').textContent() === 'Controlling', 'Take control');
	await page.mouse.click(ab.x + 300, ab.y + 200); await sleep(400);
	ok(mouse(agent.desktop.id) !== before, 'in control: the click lands');
	await page.screenshot({ path: `${OUT}/desk-agent.png` });
	await ctx.close();

	// ---------- the chat header pill: a chat's desktop shows there, pulsing while Claude acts on it ----------
	const sid = (await api('GET', '/api/sessions')).sessions?.find((x) => x.id || x.sessionId);
	if (sid) {
		const chatId = sid.id || sid.sessionId;
		const cd = await api('POST', '/api/desktop', { label: 'e2e chat', width: 640, height: 480, session: chatId });
		made.push(cd.desktop.id);
		const cctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		const cp = await cctx.newPage();
		await cp.goto(`${BASE}/#/s/${chatId}`);
		await cp.waitForSelector('#deskpill:not([hidden])', { timeout: 15000 }).catch(() => {});
		ok(await cp.locator('#deskpill').isVisible(), 'a chat that owns a desktop shows the Desktop pill');
		await api('POST', `/api/desktop/${cd.desktop.id}/act`, { actions: [{ move: [5, 5] }] });
		await cp.waitForSelector('#deskpill.live', { timeout: 8000 }).catch(() => {});
		ok(await cp.locator('#deskpill.live').count() === 1, 'the pill pulses while Claude acts on it');
		await cp.screenshot({ path: `${OUT}/desk-pill.png`, clip: { x: 320, y: 0, width: 960, height: 60 } });
		// split view (Ben, 2026-11-29: "A: Desktop docked on top"): docking is on by default, so the chat shows its desktop beside the transcript
		await cp.waitForSelector('#deskdock:not([hidden]) iframe', { timeout: 8000 }).catch(() => {});
		ok(await cp.locator('#deskdock iframe').count() === 1 && (await cp.locator('#deskdock iframe').getAttribute('src')).includes('dock=1'), 'a chat that owns a desktop docks it in the chat');
		ok(await cp.locator('#chat').evaluate((c) => c.classList.contains('dock-side')), 'wide screen: the dock is a column beside the chat');
		ok(await cp.locator('#input').isVisible() && await cp.locator('#log').isVisible(), 'the transcript and the message box stay usable beside it');
		const cr = await cp.locator('#chat').boundingBox(), dr = await cp.locator('#deskdock').boundingBox(), lr = await cp.locator('#composer').boundingBox();
		ok(Math.abs(dr.width - cr.width / 2) < 4 && lr.x + lr.width <= dr.x + 2 && lr.width > cr.width / 2 - 40, `side by side: the dock is half the chat and the message box fills the rest (chat ${Math.round(cr.width)}, dock ${Math.round(dr.width)}, box ${Math.round(lr.width)})`);
		const df = cp.frames().find((x) => x.url().includes('dock=1'));
		await df.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
		ok(await df.locator('#expand').isVisible() && await df.locator('#menu').isHidden() && await df.locator('#add').isHidden(), 'the docked desktop has the compact bar (expand, no menu or add)');
		await cp.screenshot({ path: `${OUT}/desk-dock-wide.png` });
		// top or side, his choice (Ben: "should have a side and top docked option"), kept
		await df.locator('#dockpos').click(); await sleep(400);
		ok(!(await cp.locator('#chat').evaluate((c) => c.classList.contains('dock-side'))) && await cp.evaluate(() => localStorage.getItem('desk-dockpos')) === 'top', 'the dock button moves it above the chat on a wide screen (kept)');
		const tb = await cp.locator('#deskdock').boundingBox(), tl = await cp.locator('#log').boundingBox();
		ok(tb.y + tb.height <= tl.y + 1, 'docked on top: the transcript is below it');
		await cp.screenshot({ path: `${OUT}/desk-dock-wide-top.png` });
		await df.locator('#dockpos').click(); await sleep(400);
		ok(await cp.locator('#chat').evaluate((c) => c.classList.contains('dock-side')), 'and back beside the chat');
		// a meeting taking the side column (convo.js meetLayout toggles meet-side) moves the dock on top at once, and locks its button
		await cp.locator('#chat').evaluate((c) => c.classList.add('meet-side')); await sleep(400);
		ok(!(await cp.locator('#chat').evaluate((c) => c.classList.contains('dock-side'))), 'a meeting in the side column puts the dock on top');
		ok(await df.locator('#dockpos').isHidden(), 'and hides the top/side button meanwhile');
		await cp.locator('#chat').evaluate((c) => c.classList.remove('meet-side')); await sleep(400);
		ok(await cp.locator('#chat').evaluate((c) => c.classList.contains('dock-side')) && await df.locator('#dockpos').isVisible(), 'the meeting gone: beside the chat again, button back');
		await df.locator('#expand').click();
		await cp.waitForFunction((i) => location.hash === `#/desk/${i}`, cd.desktop.id, { timeout: 5000 }).catch(() => {});
		ok(await cp.evaluate(() => location.hash) === `#/desk/${cd.desktop.id}`, 'expand opens the full desktop view');
		ok(await cp.locator('#deskdock').isHidden(), 'the dock goes while the full view is on');
		// the full view's ✕ goes back to the chat (views change with replaceState, so not the browser's back)
		let ff = null; for (let i = 0; i < 50 && !ff; i++) { ff = cp.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1')); if (!ff) await sleep(100); }
		await ff.waitForSelector('#close', { timeout: 8000 }); await ff.locator('#close').click();
		await cp.waitForSelector('#deskdock:not([hidden]) iframe', { timeout: 8000 }).catch(() => {});
		ok(await cp.locator('#deskdock').isVisible(), 'back in the chat: docked again');
		await cp.locator('#deskpill').click(); await sleep(300);
		ok(await cp.locator('#deskdock').isHidden() && await cp.locator('#deskdock iframe').count() === 0, 'the pill hides the dock (and its stream)');
		await cp.locator('#deskpill').click(); await sleep(300);
		ok(await cp.locator('#deskdock').isVisible(), 'and shows it again');
		let df2 = null; for (let i = 0; i < 50 && !df2; i++) { df2 = cp.frames().find((x) => x.url().includes('dock=1')); if (!df2) await sleep(100); }
		await df2.waitForSelector('#close', { timeout: 8000 }); await df2.locator('#close').click(); await sleep(300);
		ok(await cp.locator('#deskdock').isHidden(), "the dock's ✕ hides it");
		await cp.locator('#deskpill').click(); await sleep(300);
		// pop out (computers; Ben, 2026-11-30): a window of its own; the dock steps aside while it is open and comes back when it closes
		let dfp = null; for (let i = 0; i < 50 && !dfp; i++) { dfp = cp.frames().find((x) => x.url().includes('dock=1')); if (!dfp) await sleep(100); }
		await dfp.waitForSelector('#popout:not([hidden])', { timeout: 8000 }).catch(() => {});
		ok(await dfp.locator('#popout').isVisible(), 'computer: the dock has a pop-out button');
		const [popw] = await Promise.all([cctx.waitForEvent('page', { timeout: 8000 }), dfp.locator('#popout').click()]);
		await popw.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 }).catch(() => {});
		ok(popw.url().includes('pop=1') && await popw.evaluate(() => document.querySelector('#screen canvas')?.width > 0), `the desktop opens in a window of its own (${popw.url().replace(BASE, '')})`);
		ok(await popw.locator('#popout').isHidden() && await popw.locator('#menu').isHidden(), 'the popped-out window has no pop-out or menu button');
		await sleep(400);
		ok(await cp.locator('#deskdock').isHidden() && await cp.locator('#deskpill.popped').count() === 1, 'meanwhile the chat has no dock (no second stream) and the pill says so');
		await cp.reload(); await sleep(3000);
		ok(await cp.locator('#deskdock').isHidden() && await cp.locator('#deskpill.popped').count() === 1, 'after a reload the chat still knows the desktop is popped out (no second stream)');
		await popw.close({ runBeforeUnload: true }); await sleep(2500); // fires pagehide, as closing a real window does
		ok(await cp.locator('#deskdock').isVisible(), 'the window closed: the dock is back');
		// from the full view too: the window opens and the app goes back to the chat
		await cp.evaluate((i) => { location.hash = `#/desk/${i}`; }, cd.desktop.id);
		let ffp = null; for (let i = 0; i < 60 && !ffp; i++) { ffp = cp.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1')); if (!ffp) await sleep(100); }
		await ffp.waitForSelector('#popout:not([hidden])', { timeout: 10000 }).catch(() => {});
		const [popw2] = await Promise.all([cctx.waitForEvent('page', { timeout: 8000 }), ffp.locator('#popout').click()]);
		await sleep(600);
		ok(popw2.url().includes('pop=1') && (await cp.evaluate(() => location.hash)).startsWith('#/s/'), 'popping out of the full view opens the window and goes back to the chat');
		// while it is popped out, the full view says so instead of opening a second stream; "Watch it here instead" closes the window
		await cp.evaluate((i) => { location.hash = `#/desk/${i}`; }, cd.desktop.id); await sleep(1500);
		let ff3 = null; for (let i = 0; i < 50 && !ff3; i++) { ff3 = cp.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1')); if (!ff3) await sleep(100); }
		await ff3.waitForSelector('.poppedmsg', { timeout: 8000 }).catch(() => {});
		ok(await ff3.locator('.poppedmsg').isVisible() && !(await ff3.evaluate(() => document.querySelector('#screen canvas')?.width > 0)), 'the full view of a popped-out desktop says so and does not stream');
		await ff3.locator('.poppedmsg .btn.quiet').click();
		await ff3.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 }).catch(() => {});
		await sleep(800);
		ok(popw2.isClosed() && await ff3.evaluate(() => document.querySelector('#screen canvas')?.width > 0), '"Watch it here instead" closes the window and shows it here');
		if (!popw2.isClosed()) await popw2.close({ runBeforeUnload: true });
		await ff3.locator('#close').click(); await sleep(2500);
		// a terminal opened from the chat (⌃⇧`, not a route change) hides the chat pane: the dock and its stream go too (review)
		await cp.locator('#input').focus(); await cp.keyboard.press('Control+Shift+Backquote'); await sleep(800);
		ok(await cp.locator('#deskdock iframe').count() === 0, 'a terminal opened from the chat closes the dock');
		await cp.evaluate((i) => { location.hash = `#/s/${i}`; }, chatId); await cp.waitForSelector('#deskdock:not([hidden]) iframe', { timeout: 8000 }).catch(() => {});
		ok(await cp.locator('#deskdock iframe').count() === 1, 'back in the chat: docked again');
		// phone: on top, the handle sets the split
		const pc2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
		const pq = await pc2.newPage();
		await pq.addInitScript(() => localStorage.setItem('desk-dock', '1'));
		await pq.goto(`${BASE}/#/s/${chatId}`);
		await pq.waitForSelector('#deskdock:not([hidden]) iframe', { timeout: 10000 }).catch(() => {});
		ok(await pq.locator('#deskdock').isVisible() && !(await pq.locator('#chat').evaluate((c) => c.classList.contains('dock-side'))), 'phone: the desktop docks on top');
		{ let pfx = null; for (let i = 0; i < 50 && !pfx; i++) { pfx = pq.frames().find((x) => x.url().includes('dock=1')); if (!pfx) await sleep(100); } await pfx.waitForSelector('#ctl:not([hidden])', { timeout: 10000 }).catch(() => {}); ok(await pfx.locator('#popout').isHidden(), 'phone: no pop-out button (computers only)'); }
		const db = await pq.locator('#deskdock').boundingBox(), lb = await pq.locator('#log').boundingBox(), ib = await pq.locator('#input').boundingBox();
		ok(db && lb && ib && db.y + db.height <= lb.y + 1 && ib.y > db.y + db.height, `phone: desktop above, transcript and message box below (${db && Math.round(db.height)} px dock)`);
		const gb = await pq.locator('#dockgrip').boundingBox();
		await pq.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2); await pq.mouse.down(); await pq.mouse.move(gb.x + gb.width / 2, gb.y + 180, { steps: 6 }); await pq.mouse.up(); await sleep(200);
		const db2 = await pq.locator('#deskdock').boundingBox();
		ok(db2.height > db.height + 100, `phone: dragging the handle makes the desktop taller (${Math.round(db.height)} → ${Math.round(db2.height)} px)`);
		await pq.screenshot({ path: `${OUT}/desk-dock-phone.png` });
		let pf2 = null; for (let i = 0; i < 50 && !pf2; i++) { pf2 = pq.frames().find((x) => x.url().includes('dock=1')); if (!pf2) await sleep(100); }
		await pf2.waitForSelector('#dockpos', { timeout: 8000 }); await pf2.locator('#dockpos').tap(); await sleep(400);
		ok(await pq.locator('#chat').evaluate((c) => c.classList.contains('dock-side')), 'phone: the dock can go beside the chat too');
		await pq.screenshot({ path: `${OUT}/desk-dock-phone-side.png` });
		await pc2.close();
		await cctx.close();
	} else console.log('skip the header pill: no chat listed on this instance');

	// ---------- phone ----------
	const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
	const pp = await pctx.newPage();
	pp.on('pageerror', (e) => { console.log('pageerror (phone)', e.message); fails++; });
	await pp.goto(`${BASE}/#/desk/${id}`);
	const pf = await frameOf(pp);
	await connected(pf);
	ok(await pf.locator('#keys').isVisible(), 'phone: the key row shows while in control');
	ok(await pf.locator('#kbd').isVisible(), 'phone: the keyboard button shows');
	await pf.locator('#fit').click(); await sleep(300);
	await pp.screenshot({ path: `${OUT}/desk-phone.png` });
	// the keyboard button opens the keyboard and, tapped again, closes it, also when iOS takes focus off the field mid-tap
	const kinFocused = () => pf.evaluate(() => document.activeElement === document.getElementById('kin'));
	await pf.locator('#kbd').tap(); await sleep(150);
	ok(await kinFocused() && await pf.locator('#kbd.on').count() === 1, 'phone: the keyboard button opens the keyboard (and lights)');
	await pf.locator('#kbd').tap(); await sleep(150);
	ok(!(await kinFocused()) && await pf.locator('#kbd.on').count() === 0, 'phone: tapped again it closes the keyboard');
	const iosTap = (sel) => pf.evaluate((q) => { const b = document.querySelector(q), o = { bubbles: true, cancelable: true, pointerType: 'touch' };
		b.dispatchEvent(new PointerEvent('pointerdown', o)); document.getElementById('kin').blur(); b.dispatchEvent(new PointerEvent('pointerup', o)); b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); }, sel); // detail 1: a tap, not a keyboard press
	await pf.locator('#kbd').tap(); await sleep(150);
	await iosTap('#kbd'); await sleep(150);
	ok(!(await kinFocused()), 'phone: closes even when the field lost focus during the tap (iOS)');
	await pf.locator('#kbd').tap(); await sleep(150);
	await iosTap('#keys [data-k="Escape"]'); await sleep(150);
	ok(await kinFocused(), 'phone: another key keeps the keyboard up even when the tap took focus (iOS)');
	// a tap on a key goes through the page's own touch path (the default, which on iOS takes the keyboard down, is cancelled) and
	// keeps the keyboard up; a sideways swipe on the row presses nothing
	await pf.evaluate(() => { window.__kc = []; for (const b of document.querySelectorAll('#keys button')) b.addEventListener('click', (e) => window.__kc.push(e.detail), true); });
	await pf.locator('#keys .kpage[data-p="1"] [data-k="alt"]').tap(); await sleep(150);
	ok(await kinFocused() && await pf.locator('#keys .kpage[data-p="1"] [data-k="alt"].on').count() === 1, 'phone: tapping a modifier keeps the keyboard up and sets the modifier');
	ok(JSON.stringify(await pf.evaluate(() => window.__kc)) === '[0]', `phone: the tap is handled by the page's touch path, not the browser's (${JSON.stringify(await pf.evaluate(() => window.__kc))})`);
	await pf.locator('#keys .kpage[data-p="1"] [data-k="alt"]').tap(); await sleep(100);
	const kb = await pf.locator('#keys [data-k="Tab"]').boundingBox();
	const cdpk = await pctx.newCDPSession(pp);
	const tch = (type, x) => cdpk.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: kb.y + kb.height / 2, id: 0 }] });
	await pf.evaluate(() => { window.__kc = []; });
	await tch('touchStart', kb.x + 20); for (const dx of [10, 25, 45, 70]) { await tch('touchMove', kb.x + 20 - dx); await sleep(16); } await tch('touchEnd'); await sleep(200);
	ok((await pf.evaluate(() => window.__kc)).length === 0, 'phone: a swipe along the key row presses nothing');
	await pf.locator('#kbd').tap(); await sleep(150);
	await pf.locator('#keys .kpage[data-p="1"] [data-k="ctrl"]').click();
	ok(await pf.locator('#keys .kpage[data-p="1"] [data-k="ctrl"]').evaluate((b) => b.classList.contains('on')), 'phone: Ctrl is sticky');
	await pctx.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	for (const id of made) await api('DELETE', `/api/desktop/${id}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
