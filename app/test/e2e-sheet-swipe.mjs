// Usage: node app/test/e2e-sheet-swipe.mjs <throwaway base>
// Sheet swipe-down checks with real touch input (CDP Input.dispatchTouchEvent, so the browser scrolls natively).
import { openAllSettings } from './lib/settings.mjs';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2];
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const cdp = await ctx.newCDPSession(p);
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
// one stroke through the given points, `ms` per 8 px step
async function stroke(pts, ms = 16) {
	await touch('touchStart', ...pts[0]);
	for (let i = 1; i < pts.length; i++) {
		const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 8));
		for (let k = 1; k <= n; k++) { await touch('touchMove', ax + (bx - ax) * k / n, ay + (by - ay) * k / n); await p.waitForTimeout(ms); }
	}
	await p.waitForTimeout(80); await touch('touchEnd'); await p.waitForTimeout(450);
}
const open = () => p.locator('#sheet:not([hidden])').count().then((n) => n === 1);
const st = () => p.evaluate(() => document.getElementById('sheet').scrollTop);
async function appSettings() {
	if (await open()) { await p.click('#sheet-scrim', { force: true }); await p.waitForTimeout(300); }
	if (!(await p.locator('#app.drawer-open').count())) { await p.click('#menu'); await p.waitForTimeout(400); } await p.click('#open-settings'); await p.waitForSelector('#app-settings'); await openAllSettings(p); await p.waitForTimeout(400); // every page open: long enough to scroll (#52 shows one page at a time)
}
await p.goto(base); await p.waitForTimeout(1500);

await appSettings();
const box = await p.locator('#sheet').boundingBox();
const midY = box.y + box.height * 0.45, x = 200;
ok(await p.evaluate(() => document.getElementById('sheet').scrollHeight > document.getElementById('sheet').clientHeight + 200), 'App Settings sheet scrolls (long enough for the test)');

// 1. swipe down from the middle of the content (not the handle), sheet at its top
await stroke([[x, midY], [x, midY + 200]]);
ok(!(await open()), 'down from mid-sheet at the top closes it');

// 2. swipe up scrolls and keeps it open
await appSettings();
await stroke([[x, midY + 150], [x, midY - 150]]);
ok(await open() && (await st()) > 50, `up scrolls the content and keeps it open (scrollTop ${await st()})`);

// 3. one stroke: scroll the content back to the top, then keep going down: closes
const s0 = await st();
await stroke([[x, box.y + 120], [x, box.y + 120 + s0 + 220]]);
ok(!(await open()), `one stroke scrolling ${s0}px back to the top and on down closes it`);

// 4. scrolled down, a short down stroke that does not reach the top: stays open, just scrolls
await appSettings();
await stroke([[x, midY + 200], [x, midY - 250]]);
const s1 = await st();
await stroke([[x, midY - 100], [x, midY - 40]]);
ok(await open() && (await st()) < s1 && (await st()) > 0, `scrolled, a short down stroke only scrolls (${s1} -> ${await st()})`);

// 5. at the top, a short slow pull snaps back
await p.evaluate(() => { document.getElementById('sheet').scrollTop = 0; });
await stroke([[x, midY], [x, midY + 40]], 40);
ok(await open() && (await p.evaluate(() => document.getElementById('sheet').style.translate)) === '', 'a short slow pull snaps back');

// 6. sideways stays open
await stroke([[100, midY], [330, midY + 30]]);
ok(await open(), 'a sideways stroke leaves it open');

// 7. jitter up first then down (the old handler gave up on the first upward pixel)
await p.evaluate(() => { document.getElementById('sheet').scrollTop = 0; });
await stroke([[x, midY], [x, midY - 3], [x, midY + 200]]);
ok(!(await open()), 'a stroke that wobbles up 3 px first still closes it');

// 8. chat settings sheet (the title of an open chat)
const id = (await p.locator('.srow').count()) > 0;
if (id) {
	if (!(await p.locator('#app.drawer-open').count())) { await p.click('#menu'); await p.waitForTimeout(400); }
	await p.locator('.srow').first().click(); await p.waitForTimeout(1500);
	await p.click('#titlebox'); await p.waitForTimeout(500);
	ok(await open(), 'chat settings sheet opens');
	const bb = await p.locator('#sheet').boundingBox();
	await stroke([[200, bb.y + bb.height * 0.6], [200, bb.y + bb.height * 0.6 + 200]]);
	ok(!(await open()), 'chat settings: down from the middle closes it');
	await p.click('#titlebox'); await p.waitForTimeout(500);
	const scrolls = await p.evaluate(() => document.getElementById('sheet').scrollHeight > document.getElementById('sheet').clientHeight + 60);
	if (scrolls) {
		const b2 = await p.locator('#sheet').boundingBox();
		await stroke([[200, b2.y + b2.height - 60], [200, b2.y + 80]]);
		const s = await st();
		await stroke([[200, b2.y + 80], [200, b2.y + 80 + s + 220]]);
		ok(!(await open()), `chat settings: scrolled ${s}px, one stroke past the top closes it`);
	} else console.log('note chat settings sheet does not scroll at this size');
} else console.log('note no session to open');
ok(errs.length === 0, 'no page errors ' + errs.join('; '));
await b.close();
