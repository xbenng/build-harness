// Usage: node app/test/e2e-brody.mjs <throwaway base> [shot dir]
// Brody's pocket in the phone sidebar, with real touch input (CDP): resistance, snap open, snap shut, pulling past Brody to the
// search box, taps, ordinary scrolling; and that desktop has none of it.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2] || 'http://127.0.0.1:3999', shots = process.argv[3];
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const ctx = await b.newContext({ viewport: { width: 430, height: 932 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
const cdp = await ctx.newCDPSession(p);
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function stroke(pts, { ms = 16, hold = 80, step = 8, lift = true } = {}) {
	await touch('touchStart', ...pts[0]);
	for (let i = 1; i < pts.length; i++) {
		const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
		for (let k = 1; k <= n; k++) { await touch('touchMove', ax + (bx - ax) * k / n, ay + (by - ay) * k / n); await p.waitForTimeout(ms); }
	}
	await p.waitForTimeout(hold); if (lift) { await touch('touchEnd'); await p.waitForTimeout(500); }
}
const off = () => p.evaluate(() => { const m = /translateY\(([-\d.]+)px\)/.exec(document.getElementById('sessions').style.transform); return m ? Number(m[1]) : 0; });
const isOpen = () => p.evaluate(() => document.getElementById('sesswrap').classList.contains('brody-open'));
const drawer = () => p.locator('#app.drawer-open').count().then((n) => n === 1);
await p.goto(base + '/#/'); await p.waitForSelector('.srow'); await p.waitForTimeout(1200);
if (!(await drawer())) { await p.click('#menu'); await p.waitForTimeout(500); }
await stroke([[215, 400], [215, 380]]); // first touch after load settles headless touch handling
await p.evaluate(() => { document.getElementById('sessions').scrollTop = 0; });
const r = await p.locator('#sessions').boundingBox(), x = 215, y = r.y + 60;
const top0 = (await p.locator('.srow').first().boundingBox()).y;
// resistance: a 60 px pull moves the list < 20 px, and letting go there snaps back
await stroke([[x, y], [x, y + 60]], { lift: false }); const o60 = await off();
ok(o60 > 3 && o60 <= 20, `60 px pull meets resistance: list moved ${o60.toFixed(1)} px`);
if (shots) await p.screenshot({ path: shots + '/1-resist.png' });
await touch('touchEnd'); await p.waitForTimeout(500);
ok(!(await isOpen()) && (await off()) === 0, 'let go inside the resistance: snaps back shut');
// past it: follows the finger, opens on release
await stroke([[x, y], [x, y + 200]], { lift: false }); const o200 = await off();
ok(o200 > 120, `200 px pull is past the resistance: list follows (${o200.toFixed(0)} px)`);
if (shots) await p.screenshot({ path: shots + '/2-pulling.png' });
await touch('touchEnd'); await p.waitForTimeout(600);
const H = await p.evaluate(() => parseFloat(getComputedStyle(document.getElementById('sesswrap')).getPropertyValue('--brody-h')));
ok(await isOpen() && Math.abs((await off()) - H) < 1, `snaps open to ${H} px`);
const top1 = (await p.locator('.srow').first().boundingBox()).y;
ok(top1 - top0 > 200 && top1 - top0 < 260 && top1 > 300 && top1 < 560, `first chat moved down about Brody's height, mid-screen ${Math.round(top1 - top0)} px (now at y=${Math.round(top1)} of 932)`);
const img = await p.locator('#brody img').boundingBox();
ok(img && img.height > 80 && img.y + img.height <= top1 + 2 && (await p.evaluate(() => getComputedStyle(document.getElementById('brody')).opacity)) === '1' && (await p.evaluate(() => document.querySelector('#brody img').naturalWidth)) === 192, 'Brody is visible above the list, loaded');
if (shots) await p.screenshot({ path: shots + '/3-open.png' });
// a further pull down only stretches a little and stays open, short of the search threshold
const sqFocused = () => p.evaluate(() => document.activeElement?.id === 'sq');
const hintOf = () => p.evaluate(() => { const h = document.getElementById('brodyhint'); return { op: Number(getComputedStyle(h).opacity), go: h.classList.contains('go'), text: h.textContent }; });
await stroke([[x, top1 + 20], [x, top1 + 80]], { lift: false }); const o60b = await off(), h60 = await hintOf();
ok(o60b > H && o60b < H + 30 && !h60.go && h60.op > 0, `a 60 px pull past Brody stretches a little (${Math.round(o60b - H)} px) and hints "${h60.text}"`);
await touch('touchEnd'); await p.waitForTimeout(500);
ok(await isOpen() && Math.abs((await off()) - H) < 1 && !(await sqFocused()), 'let go short of it: stays open, search not focused');
ok((await hintOf()).op === 0, 'the hint goes away on release');
// past Brody: a 130 px pull while open hints "Release to search", and letting go focuses the search box and shuts the pocket
await stroke([[x, top1 + 20], [x, top1 + 150]], { lift: false }); const h130 = await hintOf(), o130 = await off();
ok(h130.go && h130.op === 1 && /release/i.test(h130.text) && o130 <= H + 49, `a 130 px pull past Brody: "${h130.text}", list stretch capped (${Math.round(o130 - H)} px)`);
if (shots) await p.screenshot({ path: shots + '/4-release-to-search.png' });
await touch('touchEnd'); await p.waitForTimeout(600);
ok(await sqFocused(), 'let go past Brody: the search box has focus');
ok(!(await isOpen()) && (await off()) === 0 && (await drawer()), 'and the pocket shut, sidebar still open');
if (shots) await p.screenshot({ path: shots + '/5-search-focused.png' });
await p.evaluate(() => document.activeElement.blur()); await p.waitForTimeout(200);
// one long stroke from shut, right past Brody, does the same
await stroke([[x, r.y + 20], [x, r.y + 20 + 420]], { lift: false }); const hLong = await hintOf();
ok(hLong.go, `one long pull from shut past Brody hints "${hLong.text}"`);
await touch('touchEnd'); await p.waitForTimeout(600);
ok((await sqFocused()) && !(await isOpen()) && (await off()) === 0, 'and focuses the search box on release');
await p.evaluate(() => document.activeElement.blur()); await p.waitForTimeout(200);
// a long stroke from shut that stops short of it just opens the pocket
await stroke([[x, r.y + 20], [x, r.y + 20 + 300]]); ok(await isOpen() && !(await sqFocused()), 'a 300 px pull from shut (not past Brody by enough) just opens');
// a cancelled touch past it does nothing
await stroke([[x, top1 + 20], [x, top1 + 150]], { lift: false }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }); await p.waitForTimeout(500);
ok(!(await sqFocused()) && (await hintOf()).op === 0, 'a cancelled touch past Brody does not focus search');
// a stroke past Brody that also goes well sideways does not focus search
if (!(await isOpen())) await stroke([[x, y], [x, y + 220]]);
await stroke([[x, top1 + 20], [x, top1 + 60], [x - 60, top1 + 170]]); ok(!(await sqFocused()), 'a stroke past Brody that drifts 60 px sideways does not focus search');
if (!(await drawer())) { await p.click('#menu'); await p.waitForTimeout(500); }
await p.evaluate(() => { document.getElementById('sessions').scrollTop = 0; }); await p.waitForTimeout(200);
if (!(await isOpen())) await stroke([[x, y], [x, y + 220]]);
ok(await isOpen(), 'open again for the next steps');
// a small upward drag springs back open, a bigger one snaps shut
await stroke([[x, top1 + 100], [x, top1 + 70]]); ok(await isOpen(), 'a 30 px upward drag springs back open');
await stroke([[x, top1 + 200], [x, top1 + 60]]); ok(!(await isOpen()) && (await off()) === 0, 'a 140 px upward drag snaps shut');
// a quick short pull inside the resistance does not open it
await stroke([[x, y], [x, y + 50]], { ms: 0, hold: 0, step: 12 }); ok(!(await isOpen()), 'a quick 50 px flick does not open it');
// ordinary scrolling still works, and a pull from a scrolled list just scrolls
await stroke([[x, y + 500], [x, y + 100]]); const st = await p.evaluate(() => document.getElementById('sessions').scrollTop);
ok(st > 100, `scrolling the list down still works (scrollTop ${st})`);
await stroke([[x, y + 100], [x, y + 200]]); ok(!(await isOpen()) && (await off()) === 0, 'pulling down a scrolled list scrolls it, no pocket');
// tapping a chat while open opens it and the pocket shuts with the sidebar
await p.evaluate(() => { document.getElementById('sessions').scrollTop = 0; }); await p.waitForTimeout(200);
await stroke([[x, y], [x, y + 220]]); ok(await isOpen(), 'opened again');
const row = p.locator('.srow').first(), rb = await row.boundingBox(), want = await row.getAttribute('data-id');
await p.touchscreen.tap(rb.x + 80, rb.y + rb.height / 2); await p.waitForTimeout(800);
ok(!(await drawer()) && (want ? (await p.evaluate(() => location.hash)).includes(want) : true), 'tapping the moved first chat opens it (sidebar closes)');
ok(!(await isOpen()) && (await off()) === 0, 'the pocket shut with the sidebar');
// sideways swipe to close the sidebar is unaffected
await p.click('#menu'); await p.waitForTimeout(500);
await stroke([[300, y + 200], [60, y + 210]]); ok(!(await drawer()), 'a left swipe on the list still closes the sidebar');
// desktop: no pocket
const d = await b.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true }); const q = await d.newPage();
await q.goto(base + '/#/'); await q.waitForSelector('.srow'); await q.waitForTimeout(600);
ok(await q.evaluate(() => getComputedStyle(document.getElementById('brody')).display) === 'none', 'desktop: pocket hidden');
// desktop: wheel and touch pulls at the top of the list neither move it nor focus the search box
const qr = await q.locator('#sessions').boundingBox(); await q.mouse.move(qr.x + 100, qr.y + 100);
for (let i = 0; i < 6; i++) { await q.mouse.wheel(0, -400); await q.waitForTimeout(40); }
await q.mouse.wheel(0, 300); await q.waitForTimeout(200); await q.mouse.wheel(0, -900); await q.waitForTimeout(300);
const qcdp = await d.newCDPSession(q); const qt = (type, yy) => qcdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: qr.x + 100, y: yy }] });
await qt('touchStart', qr.y + 30); for (let k = 1; k <= 50; k++) { await qt('touchMove', qr.y + 30 + k * 9); await q.waitForTimeout(10); } await qt('touchEnd'); await q.waitForTimeout(400);
ok(await q.evaluate(() => document.activeElement?.id !== 'sq' && !document.getElementById('sessions').style.transform), 'desktop: scrolling up/pulling at the top does not focus search or move the list');
ok(!errs.length, 'no page errors ' + errs.join('; '));
await b.close();
