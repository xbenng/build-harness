// node app/test/e2e-vizbg.mjs <throwaway base> [shot dir]: the agent visualizer inside build (2026-11-19): the #/viz page from
// the Agents button, the background behind chats with its shade slider (App Settings → Chat background), and that both
// frames pause (no frames, no polling) when out of sight and go away when switched off. Read-only: no chat is started.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', SHOTS = process.argv[3] || '/tmp/e2e-vizbg';
mkdirSync(SHOTS, { recursive: true });
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frameOf = (page, sel) => page.$(sel).then((el) => el?.contentFrame());
const state = async (page, sel) => { const f = await frameOf(page, sel); if (!f) return null; try { return await f.evaluate(() => window.vizPaused?.()); } catch { return null; } };

{
	const r = await fetch(BASE + '/viz/');
	check('/viz/ may be framed by build itself', /frame-ancestors 'self'/.test(r.headers.get('content-security-policy') || '') && r.headers.get('x-frame-options') === 'SAMEORIGIN', r.headers.get('x-frame-options'));
}

// ---- desktop
{
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage(); const errors = [];
	page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
	await page.goto(BASE + '/'); await page.waitForSelector('#chatbg iframe', { state: 'attached', timeout: 8000 }).catch(() => {});
	await sleep(1500);
	const bg = await page.evaluate(() => { const f = document.querySelector('#chatbg iframe'), sh = document.querySelector('#chatbg .shade'); return { src: f?.getAttribute('src'), shown: !document.getElementById('chatbg').hidden, cls: document.getElementById('chat').classList.contains('vizbg'), op: sh && getComputedStyle(sh).opacity, pe: f && getComputedStyle(document.getElementById('chatbg')).pointerEvents }; });
	check('background: on by default, /viz/?bg=1 behind the chat under an 82% shade, no pointer through', bg.src === '/viz/?bg=1' && bg.shown && bg.cls && Math.abs(Number(bg.op) - 0.82) < 0.01 && bg.pe === 'none', JSON.stringify(bg));
	let st = await state(page, '#chatbg iframe');
	check('background: running while in sight', st && st.bg && !st.paused && st.raf, JSON.stringify(st));
	const bgui = await (await frameOf(page, '#chatbg iframe')).evaluate(() => ({ top: getComputedStyle(document.getElementById('top')).display, lanes: getComputedStyle(document.getElementById('lanes')).display, stage: document.getElementById('stage').getBoundingClientRect().width }));
	check('background: the map alone (no bar, no lanes)', bgui.top === 'none' && bgui.lanes === 'none' && bgui.stage > 600, JSON.stringify(bgui));
	// the message box is still usable over it
	check('nothing in the chat pane is covered by the background', await page.evaluate(() => { const r = document.getElementById('chat').getBoundingClientRect(); return [[.5, .5], [.5, .95], [.2, .05]].every(([x, y]) => !document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)?.closest('#chatbg')); }));
	await page.screenshot({ path: SHOTS + '/desktop-bg.png' });

	// the Agents button opens #/viz
	check('the Agents button sits in the sidebar foot right after Terminal', await page.evaluate(() => { const b = document.getElementById('open-viz'); return b && b.closest('.drawer-foot') && b.previousElementSibling?.id === 'open-term'; }));
	await page.click('#open-viz'); await page.waitForSelector('#vizview iframe', { timeout: 5000 }); await sleep(2500);
	const pg = await page.evaluate(() => ({ hash: location.hash, view: !document.getElementById('vizview').hidden, chat: getComputedStyle(document.getElementById('chat')).display, on: document.getElementById('open-viz').classList.contains('on'), src: document.querySelector('#vizview iframe').getAttribute('src') }));
	check('#/viz: the visualizer replaces the chat pane, button lit', pg.hash === '#/viz' && pg.view && pg.chat === 'none' && pg.on && pg.src === '/viz/?embed=1', JSON.stringify(pg));
	st = await state(page, '#vizview iframe'); check('#/viz: running', st && st.embed && !st.paused && st.raf, JSON.stringify(st));
	st = await state(page, '#chatbg iframe'); check('background: paused while the page is shown (no frames, no timers)', st && st.paused && !st.raf && st.timers === 0, JSON.stringify(st));
	const vf = await frameOf(page, '#vizview iframe');
	check('#/viz: its bar has a way back', await vf.evaluate(() => Boolean(document.getElementById('vclose')) && getComputedStyle(document.getElementById('top')).display !== 'none'));
	await page.screenshot({ path: SHOTS + '/desktop-page.png' });
	// a link to a chat or file inside the page opens in build itself
	await vf.evaluate(() => { const a = document.createElement('a'); a.href = '/#/board'; a.id = 'tlink'; a.textContent = 'x'; a.target = '_blank'; document.body.append(a); a.click(); });
	await sleep(400);
	check('#/viz: a link into build opens in build, not in the frame', await page.evaluate(() => location.hash === '#/board') && await vf.evaluate(() => location.pathname === '/viz/'));
	st = await state(page, '#vizview iframe'); check('#/viz: paused once left', st && st.paused && !st.raf, JSON.stringify(st));
	st = await state(page, '#chatbg iframe'); check('background: still paused on the board', st && st.paused, JSON.stringify(st));
	await page.click('#open-viz'); await sleep(600);
	st = await state(page, '#vizview iframe'); check('#/viz: the same frame resumes on coming back', st && !st.paused && st.raf && st.timers === 3, JSON.stringify(st));
	await vf.click('#vclose'); await sleep(600);
	const back = await page.evaluate(() => ({ hash: location.hash, view: document.getElementById('vizview').hidden }));
	check('✕ goes back to the chat pane', back.hash !== '#/viz' && back.view, JSON.stringify(back));
	st = await state(page, '#chatbg iframe'); check('background: resumes with the chat', st && !st.paused && st.raf, JSON.stringify(st));

	// hovering the Agents button shows the switch and the shade slider (Ben, 2026-11-19)
	await page.hover('#open-viz'); await sleep(500);
	const pop = await page.evaluate(() => { const p = document.querySelector('.vizpop'), r = p?.getBoundingClientRect(), b = document.getElementById('open-viz').getBoundingClientRect(); return p && { slider: Boolean(p.querySelector('input[type=range]')), sw: Boolean(p.querySelector('input[type=checkbox]')), above: r.bottom <= b.top, inView: r.left >= 0 && r.right <= innerWidth }; });
	check('hover the Agents button: a pop-up above it with the switch and the shade slider', pop && pop.slider && pop.sw && pop.above && pop.inView, JSON.stringify(pop));
	await page.hover('.vizpop input[type=range]'); await sleep(500);
	check('the pop-up stays while the pointer is on it', await page.evaluate(() => Boolean(document.querySelector('.vizpop'))));
	await page.$eval('.vizpop input[type=range]', (el) => { el.value = '65'; el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(150);
	check('its slider sets the shade', await page.evaluate(() => Math.abs(Number(getComputedStyle(document.querySelector('#chatbg .shade')).opacity) - 0.65) < 0.01));
	await page.mouse.move(700, 300); await sleep(700);
	check('the pop-up closes once the pointer leaves', await page.evaluate(() => !document.querySelector('.vizpop')));
	await page.mouse.move(10, 300); await page.mouse.move(150, 300);
	// App Settings → Chat background
	await page.click('#open-settings'); await page.waitForSelector('#vizbg-on', { timeout: 8000 });
	await page.$eval('input[aria-label="Chat shade"]', (el) => { el.value = '40'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await sleep(200);
	const sh = await page.evaluate(() => ({ op: getComputedStyle(document.querySelector('#chatbg .shade')).opacity, ls: localStorage.getItem('vizBg') }));
	check('the shade slider sets the shade at once and keeps it', Math.abs(Number(sh.op) - 0.4) < 0.01 && JSON.parse(sh.ls).shade === 0.4, JSON.stringify(sh));
	await page.click('#vizbg-on'); await sleep(300);
	const offs = await page.evaluate(() => ({ frame: Boolean(document.querySelector('#chatbg iframe')), hidden: document.getElementById('chatbg').hidden, cls: document.getElementById('chat').classList.contains('vizbg'), slider: document.querySelector('input[aria-label="Chat shade"]').disabled }));
	check('switched off: the background frame is gone at once', !offs.frame && offs.hidden && !offs.cls && offs.slider, JSON.stringify(offs));
	await page.reload(); await sleep(1500);
	check('switched off: stays off after a reload', await page.evaluate(() => !document.querySelector('#chatbg iframe') && document.getElementById('chatbg').hidden));
	await page.evaluate(() => localStorage.removeItem('vizBg'));
	// loading straight into another view starts no background frame
	await page.goto(BASE + '/#/board'); await sleep(2000);
	check('cold load of #/board: no background frame made', await page.evaluate(() => !document.querySelector('#chatbg iframe')));
	await page.goto(BASE + '/#/viz'); await sleep(2000);
	check('cold load of #/viz: only the page frame', await page.evaluate(() => !document.querySelector('#chatbg iframe') && Boolean(document.querySelector('#vizview iframe'))));
	check('no page errors (desktop)', errors.length === 0, errors.slice(0, 3).join(' | '));
	await ctx.close();
}

// ---- phone
{
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const page = await ctx.newPage(); const errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(BASE + '/'); await sleep(1500);
	const vs = await page.evaluate(() => { const r = document.getElementById('open-viz').getBoundingClientRect(), foot = document.querySelector('.drawer-foot').getBoundingClientRect(); return { w: r.width, inFoot: r.right <= foot.right + 1 && r.left >= foot.left - 1 }; });
	check('phone: the Agents button fits in the bottom row', vs.w > 0 && vs.inFoot, JSON.stringify(vs));
	await page.screenshot({ path: SHOTS + '/phone-list.png' });
	// a long-press on the Agents button shows the pop-up instead of opening the page
	{
		const b = await page.evaluate(() => { const r = document.getElementById('open-viz').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
		const cdp = await ctx.newCDPSession(page);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y }] }); await sleep(700);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(400);
		const lp = await page.evaluate(() => ({ pop: Boolean(document.querySelector('.vizpop input[type=range]')), hash: location.hash, inView: (() => { const r = document.querySelector('.vizpop')?.getBoundingClientRect(); return r && r.left >= 0 && r.right <= innerWidth && r.top >= 0; })() }));
		check('phone: a long-press on Agents shows the shade pop-up and stays put', lp.pop && lp.inView && lp.hash !== '#/viz', JSON.stringify(lp));
		await page.screenshot({ path: SHOTS + '/phone-pop.png' });
		{ const c = await page.evaluate(() => { const f = document.querySelector('.drawer-foot'), r = f.getBoundingClientRect(), y = r.top + 3; for (let x = r.left + 2; x < r.right; x += 3) if (document.elementFromPoint(x, y) === f) return [x, y]; return [r.left + 2, y]; }); await page.touchscreen.tap(c[0], c[1]); await sleep(300); } // a harmless spot: bare sidebar foot
		check('phone: a tap elsewhere closes it', await page.evaluate(() => !document.querySelector('.vizpop')));
		await page.touchscreen.tap(b.x, b.y); await sleep(800);
		check('phone: a plain tap on Agents still opens the page', await page.evaluate(() => location.hash === '#/viz'));
		await page.evaluate(() => { location.hash = '#/'; }); await sleep(500);
	}
	await page.evaluate(() => { location.hash = '#/viz'; }); await sleep(2500);
	const ph = await page.evaluate(() => ({ view: !document.getElementById('vizview').hidden, h: document.querySelector('#vizview iframe')?.getBoundingClientRect().height }));
	check('phone: #/viz fills the screen', ph.view && ph.h > 600, JSON.stringify(ph));
	const vf = await frameOf(page, '#vizview iframe');
	check('phone: ☰ in its bar opens the chat list', Boolean(await vf.$('#vmenu')) && await (async () => { await vf.click('#vmenu'); await sleep(400); return page.evaluate(() => document.getElementById('app').classList.contains('drawer-open')); })());
	await page.screenshot({ path: SHOTS + '/phone-page.png' });
	check('no page errors (phone)', errors.length === 0, errors.slice(0, 3).join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
