// Usage: node app/test/e2e-board-swipe.mjs <throwaway base>
// The task board on a phone: sideways swipes change column (real touch input through CDP). /api/board is answered with fake
// cards, so nothing is sorted or dispatched.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2] || 'http://127.0.0.1:3999';
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const now = Date.now();
const card = (id, col) => ({ id, col, title: `card ${id}`, text: `card ${id}`, state: col === 'inbox' ? 'note' : 'x', source: 'thought', account: 'personal', updated: now - 1000 });
const many = Array.from({ length: 30 }, (_, i) => card('d' + i, 'done'));
const BOARD = { now, mode: 'ask', accounts: ['personal'], cards: [card('i1', 'inbox'), card('n1', 'need'), card('r1', 'review'), ...many] };
const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.route('**/api/board**', (r) => r.request().method() === 'GET' ? r.fulfill({ json: BOARD }) : r.fulfill({ json: {} }));
const cdp = await ctx.newCDPSession(p);
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function stroke(pts, ms = 16, hold = 80, step = 8) {
	await touch('touchStart', ...pts[0]);
	for (let i = 1; i < pts.length; i++) {
		const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
		for (let k = 1; k <= n; k++) { await touch('touchMove', ax + (bx - ax) * k / n, ay + (by - ay) * k / n); await p.waitForTimeout(ms); }
	}
	await p.waitForTimeout(hold); await touch('touchEnd'); await p.waitForTimeout(450);
}
const tab = () => p.evaluate(() => document.querySelector('#bd-cols .bd-col.cur')?.dataset.c + '|' + document.querySelector('#bd-tabs button.on')?.textContent);
const col = async () => (await tab()).split('|')[0];
const drawer = () => p.locator('#app.drawer-open').count().then((n) => n === 1);
await p.goto(base + '/#/board'); await p.waitForSelector('#bd-cols .bd-col.cur'); await p.waitForTimeout(800);
await stroke([[200, 400], [200, 380]]); // a first touch to settle the page's touch handling (headless drops the rest of the very first stroke)
if (await drawer()) { await p.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await p.waitForTimeout(300); }
const r = await p.locator('#bd-cols').boundingBox(); const y = r.y + Math.min(200, r.height / 2), L = 90, R = 320;
ok(await col() === 'inbox', 'board opens on Inbox');
await stroke([[R, y], [L, y]]); ok(await col() === 'doing', `left swipe: Inbox -> Doing (${await tab()})`);
await stroke([[R, y], [L, y]]); ok(await col() === 'need', 'left swipe: Doing -> Needs you');
await stroke([[L, y], [R, y]]); ok(await col() === 'doing' && !(await drawer()), 'right swipe: Needs you -> Doing, sidebar stays shut');
await stroke([[L, y], [R, y]]); ok(await col() === 'inbox' && !(await drawer()), 'right swipe: Doing -> Inbox');
await stroke([[L, y], [R, y]]); ok(await col() === 'inbox' && await drawer(), 'right swipe on Inbox opens the sidebar');
await p.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await p.waitForTimeout(400);
await stroke([[R, y], [R - 45, y]], 40); ok(await col() === 'inbox', 'a short slow drag springs back');
await stroke([[R, y], [R - 50, y]], 0, 300, 12); ok(await col() === 'inbox', 'a quick short drag that stops before lifting springs back');
ok(await p.evaluate(() => document.querySelector('#bd-cols .bd-col.cur').style.transform === ''), 'spring back leaves no transform');
await stroke([[R, y], [R - 50, y]], 0, 0, 12); // CDP touches arrive ~30 ms apart here, so a flick needs bigger steps ok(await col() === 'doing', 'a quick short flick changes column');
for (let i = 0; i < 3; i++) await stroke([[R, y], [L, y]], 8);
ok(await col() === 'done', 'reached Done');
await stroke([[R, y], [L, y]]); ok(await col() === 'done', 'left swipe on the last column stays on Done');
await stroke([[200, y + 150], [205, y - 200]]); ok(await col() === 'done', 'a vertical stroke does not change column');
const sc = await p.evaluate(() => document.querySelector('#bd-cols .bd-col.cur .bd-list').scrollTop);
ok(sc > 30, `vertical stroke scrolls the list (scrollTop ${sc})`);
await stroke([[200, y], [215, y + 150]]); ok(await col() === 'done', 'a mostly vertical, slightly sideways stroke does not change column');
await p.tap('#bd-tabs button:nth-child(3)'); await p.waitForTimeout(300); ok(await col() === 'need', 'tapping a tab still works');
await stroke([[L, y], [R, y]]); ok(await col() === 'doing', 'swipe after a tab tap');
// desktop: no column swiping (all five columns shown)
const d = await b.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
const q = await d.newPage(); await q.route('**/api/board**', (r) => r.request().method() === 'GET' ? r.fulfill({ json: BOARD }) : r.fulfill({ json: {} }));
await q.goto(base + '/#/board'); await q.waitForSelector('#bd-cols .bd-col'); await q.waitForTimeout(500);
ok(await q.evaluate(() => [...document.querySelectorAll('#bd-cols .bd-col')].filter((c) => c.offsetParent).length) === 5, 'desktop shows all five columns');
ok(!errs.length, 'no page errors ' + errs.join('; '));
await b.close();
