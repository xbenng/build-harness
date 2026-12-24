// Desktops on public share links end to end (lib/share-desk.mjs, lib/rfb-viewonly.mjs, public/share/share-desk.js,
// public/desktop/public-watch.js), on a throwaway instance with a share listener and Xvnc:
//   eval "$(app/test/instance.sh start SHARE_PORT=<free port>)"; node app/test/e2e-share-desk.mjs "$BASE" "http://127.0.0.1:<port>" "$D"
// A chat with a desktop and a public link: no desktop panel until Show desktops; "not in use" until Claude acts; then the real
// picture (colours change live), view only (a click in the public page never moves the desktop's pointer); Ben's desktop page shows
// "Public · 1 watching" and the red outline; Pause, Resume, Show desktops off; the chat sheet's switch. Shots in /tmp/e2e-share-desk.
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome
import { chromium } from './lib/browser.mjs';
const pw = { chromium }; // Playwright as lib/browser.mjs finds it (PLAYWRIGHT_DIR, else this checkout's node_modules)
const [BASE, SHARE, DIR] = process.argv.slice(2);
if (!DIR) { console.error('usage: e2e-share-desk.mjs <build base> <share base> <instance dir>'); process.exitCode = 2; }
const OUT = '/tmp/e2e-share-desk'; mkdirSync(OUT, { recursive: true });
const exe = SHELL_EXE;
let fails = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j.error || ''}`); return j; };
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => false); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 250)); } };
const PORT = new URL(BASE).port;

let browser, desk;
if (DIR) try {
	browser = await pw.chromium.launch({ executablePath: exe });
	await api('PUT', '/api/share', { enabled: true });
	const scratch = path.join(DIR, 'scratch', 'deskshare'); mkdirSync(scratch, { recursive: true });
	const { id } = await api('POST', '/api/sessions', { cwd: scratch });
	const link = await api('POST', `/api/sessions/${id}/share`, { on: true, fresh: true });
	desk = (await api('POST', '/api/desktop', { session: id, width: 800, height: 500 })).desktop;
	const env = { ...process.env, DISPLAY: `:${desk.id}`, XAUTHORITY: path.join(process.env.XDG_RUNTIME_DIR, `build-desktops-${PORT}`, `${desk.id}.xauth`) };
	const root = (c) => execFileSync('xsetroot', ['-solid', c], { env });
	const pointer = () => execFileSync('xdotool', ['getmouselocation'], { env, encoding: 'utf8' });
	const shareUrl = SHARE + new URL(link.url, 'http://x').pathname;

	const vctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const v = await vctx.newPage();
	if (process.env.E2E_LOG) v.on('console', (m) => console.log('  [viewer]', m.type(), m.text().slice(0, 160)));
	const errors = []; v.on('pageerror', (e) => errors.push(e.message)); v.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|status of 40/.test(m.text())) errors.push(m.text()); });
	const novnc = []; v.on('request', (r) => { if (r.url().includes('/novnc/')) novnc.push(r.url()); });
	await v.goto(shareUrl);
	await v.waitForSelector('#stitle'); await v.waitForTimeout(1500);
	ok(await v.locator('#sdesk').count() === 0, 'Show desktops off: no desktop panel');
	const data0 = await (await fetch(`${shareUrl}/data`)).json();
	ok(data0.desks === null, '/data names no desktop while it is off');
	ok(novnc.length === 0, 'and the page fetched none of noVNC');

	await api('POST', `/api/sessions/${id}/share`, { desk: true });
	ok(await until(async () => (await v.locator('#sdesk .sdmsg').innerText()).includes('not in use'), 15000), 'on, but nobody using it: "not in use"');
	const data1 = await (await fetch(`${shareUrl}/data`)).json();
	ok(data1.desks?.length === 1 && data1.desks[0].label === 'Desktop' && !JSON.stringify(data1.desks).includes(desk.id), `the page gets a handle and a generic label (${JSON.stringify(data1.desks)})`);

	root('#ff0000'); // set only now: desktop-run.sh paints its own background a moment after the start
	await api('POST', `/api/desktop/${desk.id}/act`, { actions: [{ move: [10, 10] }] }); // Claude acted: in use for 10 minutes
	const colour = async () => v.evaluate(() => { const c = document.querySelector('#sdscreen canvas'); if (!c || !c.width) return null; const x = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return [x[0], x[1], x[2]]; });
	ok(await until(async () => { const c = await colour(); return c && c[0] > 200 && c[1] < 50 && c[2] < 50; }, 20000), 'the picture arrives: the desktop is red');
	ok(await v.locator('#sdesk.up .sdlive').isVisible(), '"Live · view only" badge');
	root('#0000ff');
	ok(await until(async () => { const c = await colour(); return c && c[2] > 200 && c[0] < 50; }, 10000), 'and follows live: now blue');
	await v.screenshot({ path: `${OUT}/viewer.png` });

	const box = await v.locator('#sdscreen canvas').boundingBox();
	await v.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await v.touchscreen.tap(box.x + 20, box.y + 20); await v.keyboard.type('xyz'); await v.waitForTimeout(600);
	ok(/x:10 y:10 /.test(pointer()), `view only: clicks and taps in the public page never move the desktop's pointer (${pointer().trim()})`);

	const ds = await api('GET', '/api/desktop');
	const mine = ds.desktops.find((x) => x.id === desk.id);
	ok(mine.public?.viewers === 1 && mine.public.chats[0].state === 'live', `Ben's list says 1 watching (${JSON.stringify(mine.public)})`);

	const bctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const b = await bctx.newPage();
	await b.goto(`${BASE}/desktop/?id=${desk.id}`);
	ok(await until(async () => (await b.locator('#pubpill').innerText()).includes('1 watching'), 10000), 'his desktop page: "Public · 1 watching"');
	ok(await b.evaluate(() => document.documentElement.classList.contains('pubwatched')), 'and the red outline');
	await b.screenshot({ path: `${OUT}/ben-desk.png` });

	await b.click('#pubpill'); await b.click('#pubpause');
	ok(await until(async () => (await v.locator('#sdesk .sdmsg').innerText()).includes('Paused'), 10000), 'Pause (from his pill): viewers see "Paused"');
	ok(await until(async () => (await v.locator('#sdscreen canvas').count()) === 0, 5000), 'and the picture is gone');
	ok(await until(async () => (await b.locator('#pubpill').innerText()).includes('paused'), 8000), 'his pill says paused');
	await b.click('#pubpill'); await b.click('#pubresume');
	ok(await until(async () => { const c = await colour(); return c && c[2] > 200; }, 15000), 'Resume: the picture comes back');

	// the chat's settings sheet
	const app = await bctx.newPage();
	await app.goto(`${BASE}/#/s/${id}`);
	await app.waitForSelector('#titlebox', { timeout: 15000 }); await app.waitForTimeout(800);
	await app.click('#titlebox');
	await app.waitForSelector('#share-desks:visible', { timeout: 8000 }); // the "Desktops on the link" row (js/share-sheet.js), shown while the chat has a link
	await app.click('#share-desks'); await app.waitForSelector('#share-desk', { timeout: 8000 });
	await app.locator('#share-desk').scrollIntoViewIfNeeded();
	ok(await app.getAttribute('#share-desk', 'aria-checked') === 'true', 'the chat sheet shows Show desktops on');
	ok(/1 watching/.test(await app.locator('.deskrow').first().innerText()), `and the desktop with its watcher (${await app.locator('.deskrow').first().innerText()})`);
	await app.screenshot({ path: `${OUT}/sheet.png` });
	await app.click('#share-desk');
	ok(await until(async () => (await v.locator('#sdesk').getAttribute('data-state')) === 'gone', 10000), 'Show desktops off in the sheet: "no longer shared" in the public page');
	ok(await until(async () => (await api('GET', '/api/desktop')).desktops.find((x) => x.id === desk.id).public === null, 5000), 'and nobody is counted as watching');
	await app.click('#share-desk'); await app.click('#confirm-ok');
	ok(await until(async () => (await api('GET', `/api/share`)).links.find((l) => l.id === id)?.desk === true, 5000), 'turning it on asks first (confirm), then it is on');
	ok(errors.length === 0, `no page errors (${errors.join(' | ')})`);
	await api('POST', `/api/sessions/${id}/share`, { on: false });
} catch (e) { console.error(e); fails++; } finally {
	if (desk) await api('DELETE', `/api/desktop/${desk.id}`).catch(() => {});
	await api('PUT', '/api/share', { enabled: false }).catch(() => {});
	await browser?.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : process.exitCode;
