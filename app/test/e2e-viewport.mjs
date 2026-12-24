// node test/e2e-viewport.mjs [base] — the app reaches the real bottom of the screen, and the top of
// the keyboard, in a browser tab and on the home screen.
// Found 2026-09-18 on Sean's iPhone, home screen, iOS 26. Its readout, which this test replays:
//   no keyboard  fixed box 793 · visual viewport 793 at +0   · innerHeight 793 · 100lvh 852 = screen
//   keyboard     fixed box 793 · visual viewport 449 at +344 · innerHeight 449 · 100lvh 852
// i.e. the box fixed elements live in is the status bar (59px) short of the screen, only 100lvh knows
// better, and with the keyboard up iOS scrolls the visual viewport down so the box's bottom meets it.
// Chromium's box is the real 844 viewport; the strip is simulated by making 100lvh 59px taller.
import { chromium } from 'playwright';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const H = 844, LOST = 59, SCREEN = H + LOST, KEYBOARD = 336, SCROLLED = 344;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };

const browser = await chromium.launch();
const phone = { viewport: { width: 390, height: H }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errors = [];
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const FORM_BAR = 0; // app.js FORM_BAR: 58 for iOS's floating ‹ › ✓ bar (2026-10-27), 0 since Ben's 2026-11-06 screenshots (no lift)
const open = async (homeScreen, userAgent) => {
	const ctx = await browser.newContext(userAgent ? { ...phone, userAgent } : phone);
	if (homeScreen) await ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true }));
	const pg = await ctx.newPage(); pg.on('pageerror', (e) => errors.push(e.message));
	await pg.goto(BASE + '/#/'); await pg.waitForSelector('#composer');
	if (await pg.locator('#app.drawer-open').count()) await pg.locator('#scrim').click({ position: { x: 370, y: 400 } }); // with sessions in the list the phone layout opens on the drawer, whose scrim would swallow the taps below
	return pg;
};
// what iOS reports: the visual viewport `height` tall, scrolled `offset` into the box; innerHeight follows it
const viewport = (pg, height, offset = 0) => pg.evaluate(([hh, o]) => {
	Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => hh });
	Object.defineProperty(window.visualViewport, 'offsetTop', { configurable: true, get: () => o });
	Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => hh });
	window.visualViewport.dispatchEvent(new Event('resize'));
}, [height, offset]);
const pretendLvh = (pg) => pg.addStyleTag({ content: `[data-probe="lvh"] { height: ${SCREEN}px !important; }` }).then(() => pg.evaluate(() => window.dispatchEvent(new Event('resize'))));
const state = (pg) => pg.evaluate(() => {
	const rect = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
	const st = getComputedStyle(document.documentElement);
	return { app: rect('#app'), composer: rect('#composer')?.[1], sheet: rect('.sheet:not([hidden])')?.[1], pad: getComputedStyle(document.getElementById('composer')).paddingBottom, kb: document.documentElement.classList.contains('kb'), floor: st.getPropertyValue('--floor').trim(), lost: st.getPropertyValue('--lost').trim() };
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
	/* ---- 1. a browser tab ---- */
	const tab = await open(false);
	let s = await state(tab);
	check('tab: app spans the window', same(s.app, [0, H]) && s.floor === '0px' && s.lost === '0px', JSON.stringify(s));
	await tab.locator('#input').focus(); await viewport(tab, H - KEYBOARD);
	s = await state(tab);
	check('tab: keyboard open, composer sits on it', same(s.app, [0, H - KEYBOARD]) && s.composer === H - KEYBOARD, JSON.stringify(s));
	check('tab: no home-indicator pad above the keyboard', s.pad === '8px', s.pad);
	await tab.evaluate(() => document.activeElement.blur()); await viewport(tab, H);
	s = await state(tab);
	check('tab: keyboard closed, full window again', same(s.app, [0, H]), JSON.stringify(s));
	await pretendLvh(tab);
	s = await state(tab);
	check('tab: a taller 100lvh never extends it (it means "toolbars hidden" there)', s.lost === '0px' && same(s.app, [0, H]), JSON.stringify(s));

	/* ---- 1b. iOS 26 (Ben's iPhone app, 2026-12-23): visualViewport shrinks first, then the fixed box itself shrinks to the keyboard ---- */
	const two = await open(false, IPHONE_UA);
	await two.waitForTimeout(1500); await two.evaluate(() => { const i = document.getElementById('input'); i.disabled = false; i.focus(); }); // no chat here: the box is disabled once the empty home has loaded, which takes its focus; this case needs one that stays focused, as a keyboard does
	await viewport(two, H - KEYBOARD);
	await two.setViewportSize({ width: 390, height: H - KEYBOARD }); await viewport(two, H - KEYBOARD); await two.waitForTimeout(100); // the box catches up (the ResizeObserver on .vp-watch runs fit())
	s = await state(two);
	check('iOS 26: box shrunk too, composer sits on the keyboard', same(s.app, [0, H - KEYBOARD]) && s.composer === H - KEYBOARD && s.floor === '0px', JSON.stringify(s));
	check('iOS 26: still known as a keyboard (html.kb: no home-indicator pad on the composer or a sheet)', s.kb === true, JSON.stringify(s));
	await two.evaluate(() => document.getElementById('open-settings').click()); await two.waitForSelector('.sheet:not([hidden])'); await two.waitForTimeout(400);
	s = await state(two);
	check('iOS 26: a sheet sits on the keyboard', s.sheet === H - KEYBOARD && s.kb === true, JSON.stringify(s));
	await two.evaluate(() => { document.activeElement?.blur?.(); document.getElementById('sheet').hidden = true; });
	await two.setViewportSize({ width: 390, height: H }); await viewport(two, H); await two.waitForTimeout(100);
	s = await state(two);
	check('iOS 26: keyboard closed, full window and the home-indicator pad back', same(s.app, [0, H]) && s.kb === false && s.floor === '0px', JSON.stringify(s));
	await two.setViewportSize({ width: 390, height: H - 200 }); await viewport(two, H - 200); await two.waitForTimeout(100);
	s = await state(two);
	check('a shorter window with nothing focused is no keyboard', s.kb === false && same(s.app, [0, H - 200]), JSON.stringify(s));

	/* ---- 1c. a desktop window dragged shorter while the message box has focus is no keyboard ---- */
	const desk = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage(); desk.on('pageerror', (e) => errors.push(e.message));
	await desk.goto(BASE + '/#/'); await desk.waitForSelector('#composer'); await desk.waitForTimeout(1500);
	await desk.evaluate(() => { const i = document.getElementById('input'); i.disabled = false; i.focus(); });
	await desk.setViewportSize({ width: 1200, height: 500 }); await desk.waitForTimeout(150);
	s = await state(desk);
	check('desktop: a shorter window with the box focused is no keyboard', s.kb === false && same(s.app, [0, 500]), JSON.stringify(s));

	/* ---- 2. Sean's iPhone on the home screen ---- */
	const home = await open(true); await pretendLvh(home);
	s = await state(home);
	check('home screen: the missing strip is measured', s.lost === `${LOST}px` && s.floor === `-${LOST}px`, JSON.stringify(s));
	check('home screen: app and composer reach the real bottom', same(s.app, [0, SCREEN]) && s.composer === SCREEN, JSON.stringify(s));
	await home.locator('#input').focus(); await viewport(home, H - SCROLLED, SCROLLED);
	s = await state(home);
	check('home screen: keyboard open, app is exactly the visible part', same(s.app, [SCROLLED, H]) && s.composer === H && s.floor === '0px', `${JSON.stringify(s)} (was ${SCROLLED}–${SCREEN}: composer ${LOST}px under the keyboard)`);
	check('home screen: no home-indicator pad above the keyboard', s.pad === '8px', s.pad);
	await home.evaluate(() => document.activeElement.blur()); await viewport(home, H, 0);
	s = await state(home);
	check('home screen: keyboard closed, back to the real bottom', same(s.app, [0, SCREEN]) && s.composer === SCREEN, JSON.stringify(s));
	await home.evaluate(() => document.getElementById('open-settings').click()); await home.waitForSelector('.sheet:not([hidden])'); await home.waitForTimeout(400); // past its slide-in
	s = await state(home);
	check('home screen: a sheet sits on the real bottom too', s.sheet === SCREEN, JSON.stringify(s));

	/* ---- 3. the same, as an iPhone: room for the form bar above the keyboard ---- */
	const ios = await open(true, IPHONE_UA); await pretendLvh(ios);
	await ios.locator('#input').focus(); await viewport(ios, H - SCROLLED, SCROLLED);
	s = await state(ios);
	check('iPhone: keyboard open, composer stops above the form bar (none since 11-06)', s.composer === H - FORM_BAR && s.floor === `${FORM_BAR}px`, JSON.stringify(s));
	await ios.evaluate(() => document.activeElement.blur()); await viewport(ios, H, 0);
	s = await state(ios);
	check('iPhone: keyboard closed, no gap left behind', same(s.app, [0, SCREEN]) && s.composer === SCREEN, JSON.stringify(s));

	check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
	await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nall good');
process.exit(failed ? 1 : 0);
