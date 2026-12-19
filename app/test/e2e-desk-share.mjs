// Share my actions with the chat (public/desktop/share.js, lib/desk-share.mjs; Ben, 2026-12-07) on a throwaway instance:
//   node app/test/e2e-desk-share.mjs <base> <instance dir D>
// A chat owns a desktop with a real Chromium on it showing a password field. The viewer (a computer, then a phone) turns Share on, clicks,
// types a password, presses Enter and Ctrl+A, scrolls; the notes reach the chat live (each starts a real turn, Haiku in a test instance) and
// are read back from its transcript: they must name the clicks, keys and scroll, say text was typed WITHOUT the text, and carry a
// screenshot (always). Off (the pill) records nothing. Also: the share pill is hidden while off; a desktop with no chat of its own asks which chat and sends there;
// Follow off (default) keeps the pointer still on hover while clicks land, Follow on makes it follow, a phone drag hovers; the dock's close is a
// disconnect; docked in a second chat, both chats get the events. Screenshots in /tmp/e2e-desktop/desk-share-*.png. Stops the desktops it made.
// Browsers: CHROME_EXE (viewer) and CHROME_FULL (on the desktop), else Playwright's newest builds, else ~/.local/opt/google-chrome.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { end } from './lib/end.mjs';
import os from 'node:os';
import path from 'node:path';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs';
const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: e2e-desk-share.mjs <base> <instance dir>'); end(2); }
else {
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
const SHELL = SHELL_EXE, FULL = FULL_EXE; // lib/chrome-path.mjs: CHROME_EXE / CHROME_FULL, else the newest Playwright builds, else Google Chrome
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${j.error || ''}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the share notes in the chat's transcript (live delivery: each one is a hidden message of its own, its text as the transcript keeps it)
const CWD = path.join(D, 'scratch');
const tfile = (sid) => path.join(os.homedir(), '.claude', 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`);
const notes = (sid) => { try { return [...readFileSync(tfile(sid), 'utf8').matchAll(/<system-reminder>[^<]*? is driving (?:desktop|the tunnel)[\s\S]*?<\/system-reminder>/g)].map((m) => JSON.parse(`"${m[0]}"`)).filter((t, i, all) => all.indexOf(t) === i); } catch { return []; } }; // the transcript keeps copies (request records)
async function waitNotes(sid, n, ms = 90_000) { const end = Date.now() + ms; for (;;) { const t = notes(sid); if (t.length >= n || Date.now() > end) return t; await sleep(500); } }
const port = new URL(BASE).port;
const SECRET = 'Hunter2Secret';
const made = [];
let inner = null;
const browser = await chromium.launch({ executablePath: SHELL });
try {
	const sid = (await api('POST', '/api/sessions', { cwd: CWD })).id;
	const W = 800, H = 600;
	const id = (await api('POST', '/api/desktop', { label: 'e2e share', width: W, height: H, session: sid })).desktop.id; made.push(id);
	const own = (await api('POST', '/api/desktop', { label: 'e2e no chat', width: 640, height: 480 })).desktop.id; made.push(own);
	const xenv = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth`, GDK_BACKEND: 'x11' };
	inner = await chromium.launch({ executablePath: FULL, headless: false, env: xenv, args: ['--window-position=0,0', `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu'] });
	const ip = await (await inner.newContext({ viewport: null })).newPage();
	await ip.setContent('<body style="margin:0;height:300vh;background:#345"><input id="pw" type="password" style="position:fixed;left:0;top:0;width:100vw;height:50vh;font-size:40px">');
	await sleep(1200);

	/* ---------- a computer ---------- */
	const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 } });
	await ctx.addInitScript(() => { try { for (const k of Object.keys(localStorage)) if (k.startsWith('desk-size-')) localStorage.removeItem(k); } catch {} });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/desktop/?id=${id}`);
	await page.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && document.getElementById('ctl').textContent === 'Controlling', null, { timeout: 15000 });
	ok((await page.locator('#sharetog.on').count()) === 0, 'sharing starts off: no pill');
	await page.locator('#more').click();
	const box = page.locator('#set-share');
	ok(await box.isVisible() && !(await box.isChecked()) && await box.isEnabled(), 'settings: "Share my actions with the chat", off, available for a chat\'s desktop');
	await box.check(); await page.locator('.sh-box button', { hasText: 'Done' }).click();
	ok((await page.locator('#sharetog.on').count()) === 1, 'on: the red Sharing pill shows');
	await page.screenshot({ path: `${OUT}/desk-share-on.png` });
	// burst 1: click into the password field, type the password, Enter, Ctrl+A
	const c = await page.locator('#screen canvas').first().boundingBox();
	const at = (x, y) => [c.x + (x / W) * c.width, c.y + (y / H) * c.height];
	await page.mouse.click(...at(400, 100)); await sleep(150);
	await page.keyboard.type(SECRET, { delay: 25 });
	await page.keyboard.press('Enter'); await page.keyboard.press('Control+a');
	await sleep(400);
	ok(await ip.evaluate(() => document.getElementById('pw').value) === SECRET, 'the password really reached the desktop');
	let t = await waitNotes(sid, 1);
	ok(t.length === 1, `the note reached the chat live, as a turn of its own (${t.length})`);
	const n1 = t[0] || '';
	{ const m = /clicked at \((\d+), (\d+)\)/.exec(n1); ok(m && Math.abs(m[1] - 400) <= 2 && Math.abs(m[2] - 100) <= 2, `it names the click in desktop pixels (${m?.slice(1)} vs 400,100)`); }
	ok(n1.includes('typed some text (not recorded)'), 'it says text was typed');
	ok(n1.includes('pressed Return') && n1.includes('pressed ctrl+a'), 'Enter and Ctrl+A are named');
	ok(!n1.includes(SECRET) && !/pressed (shift\+)?[A-Za-z0-9]\b/.test(n1) && !n1.toLowerCase().includes('hunter'), 'the typed password appears nowhere, not even as single keys');
	ok(n1.includes('A screenshot of the screen at the end is attached'), 'every burst carries a screenshot (Ben: "always send it screenshots"): the note says one is attached');
	ok(/"type":"image"/.test(readFileSync(tfile(sid), 'utf8')), 'and the picture really reached Claude (an image in the transcript)');
	// burst 2: a click and a scroll: with a screenshot
	await sleep(1600);
	await page.mouse.click(...at(400, 450)); await sleep(100);
	await page.mouse.move(...at(400, 450)); await page.mouse.wheel(0, 300); await sleep(100);
	t = await waitNotes(sid, 2);
	const n2 = t[1] || '';
	ok(/scrolled down( ×\d+)? at/.test(n2), 'the scroll is named');
	ok(/clicked at/.test(n2) && !n2.includes('typed'), 'the second burst: a click and a scroll, nothing typed');
	// burst 3: Ctrl held while going view only (noVNC lets go of it after view only is on), then control again and typing: plain typing
	await sleep(1600);
	await page.keyboard.down('Control'); await page.locator('#ctl').click(); await page.keyboard.up('Control');
	await page.locator('#ctl').click(); await sleep(200);
	await page.mouse.click(...at(400, 100)); await sleep(100);
	await page.keyboard.type('xyz', { delay: 30 });
	t = await waitNotes(sid, 3);
	const n3 = t[2] || '';
	ok(n3.includes('is attached') || n3.includes('Use desktop_screenshot'), 'a burst with typing gets the screenshot sentence too: attached, or (a picture went < 20 s ago) how to take one');
	ok(n3.includes('typed some text') && !/ctrl\+[xyz]/.test(n3), `a Ctrl let go during view only does not stick: typing stays unrecorded (${(n3.match(/^- .*$/gm) || []).join(' | ')})`);
	// off with the pill: nothing more is recorded
	await page.locator('#sharetog').click();
	ok((await page.locator('#sharetog.on').count()) === 0, 'the pill turns it off');
	await page.mouse.click(...at(300, 450)); await sleep(7000);
	ok(notes(sid).length === 3, 'off: clicks are no longer shared');
	// Follow my mouse (Ben, 2026-12-07: "the mouse would follow on movements, rather than just click, so that mouseover doesn't interrupt
	// the mouse"; off by default): the desktop's real pointer, read with xdotool
	const xptr = () => { const m = /x:(\d+) y:(\d+)/.exec(String(execFileSync('xdotool', ['getmouselocation'], { env: xenv }))); return { x: Number(m[1]), y: Number(m[2]) }; };
	const near = (p, x, y) => Math.abs(p.x - x) <= 3 && Math.abs(p.y - y) <= 3;
	ok(await page.locator('#track').isVisible() && !(await page.locator('#track').getAttribute('class')).includes('on'), 'computer, in control: the Follow button shows, off');
	await page.mouse.click(...at(300, 200)); await sleep(300);
	let xp = xptr(); ok(near(xp, 300, 200), `a click still lands where it is made (${xp.x},${xp.y})`);
	await page.mouse.move(...at(500, 400), { steps: 8 }); await sleep(400);
	xp = xptr(); ok(near(xp, 300, 200), `Follow off: moving over the desktop leaves its pointer where it was (${xp.x},${xp.y})`);
	await page.mouse.wheel(0, 200); await sleep(300);
	await page.locator('#track').click();
	ok((await page.locator('#track').getAttribute('class')).includes('on'), 'Follow on');
	await page.mouse.move(...at(520, 420), { steps: 8 }); await sleep(400);
	xp = xptr(); ok(near(xp, 520, 420), `Follow on: the pointer follows the mouse (${xp.x},${xp.y})`);
	await page.locator('#ctl').click();
	ok(await page.locator('#track').isHidden(), 'view only: no Follow button');
	await page.locator('#ctl').click();
	await page.locator('#track').click(); // back off for what follows
	// a desktop with no chat of its own (Ben, 2026-12-07: "not just remote desktop, but also desktop"): turning it on asks which chat.
	// The instance lists the real chats too, so the picker is shown ONLY the test chat (never send a note into a real one)
	await page.route('**/api/sessions', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { sessions: [{ id: sid, title: 'e2e share chat', cwd: CWD, project: 'e2e' }] } }) : r.fallback());
	await page.goto(`${BASE}/desktop/?id=${own}`);
	await page.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && document.getElementById('ctl').textContent === 'Controlling', null, { timeout: 15000 });
	await page.locator('#more').click();
	ok(await page.locator('#set-share').isEnabled() && (await page.locator('.sh-box .hint').first().textContent()).includes('You pick the chat'), 'a desktop with no chat: the switch is there, and says you pick the chat');
	await page.locator('#set-share').click(); // stays unchecked until a chat is picked (check() would wait for it)
	await page.locator('.sh-box h3', { hasText: 'Share with which chat?' }).waitFor({ timeout: 5000 });
	ok(await page.locator('.sh-box h3').textContent() === 'Share with which chat?' && (await page.locator('#sharetog.on').count()) === 0, 'turning it on asks which chat first (still off)');
	await page.locator('.sh-box .chatrow', { hasText: 'e2e share chat' }).click();
	ok((await page.locator('#sharetog.on').count()) === 1, 'picked: sharing is on');
	await page.locator('#more').click();
	ok((await page.locator('.sh-box .hint').first().textContent()).includes('Goes to “e2e share chat”'), 'the sheet names the chat it goes to');
	await page.locator('.sh-box button', { hasText: 'Done' }).click();
	await sleep(1600);
	{ const oc = await page.locator('#screen canvas').first().boundingBox(); await page.mouse.click(oc.x + oc.width / 2, oc.y + oc.height / 2); }
	t = await waitNotes(sid, 4);
	ok(/desktop :\d+ \(e2e no chat\)/.test(t[3] || '') && /clicked at/.test(t[3] || ''), 'its click reached the picked chat');
	await page.locator('#sharetog').click();
	await page.unroute('**/api/sessions');
	// the dock's close button is a disconnect icon, not an ✕
	await page.goto(`${BASE}/desktop/?embed=1&dock=1&id=${id}`);
	ok((await page.locator('#close').getAttribute('aria-label')) === 'Disconnect' && (await page.locator('#close').getAttribute('title')).startsWith('Disconnect'), 'docked: the close button is "Disconnect"');
	await page.locator('#bar').screenshot({ path: `${OUT}/desk-share-dockbar.png` }).catch(() => {});
	await ctx.close();

	/* ---------- a phone (touch layer) ---------- */
	const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await pctx.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); localStorage.setItem('desk-pad', '0'); } catch {} }, id);
	const pp = await pctx.newPage();
	pp.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await pp.goto(`${BASE}/desktop/?id=${id}`);
	await pp.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0 && document.getElementById('ctl').textContent === 'Controlling', null, { timeout: 15000 });
	ok((await pp.locator('#sharetog.on').count()) === 0, 'phone, a new tab: sharing starts off again');
	await pp.locator('#more').tap(); await pp.locator('#set-share').check(); await pp.locator('.sh-box button', { hasText: 'Done' }).tap();
	ok((await pp.locator('#sharetog.on').count()) === 1, 'phone: the pill shows while sharing');
	ok(await pp.locator('#trackbtn').isVisible() && await pp.locator('#track').isHidden(), 'phone: the Follow toggle sits in the key row');
	const pc = await pp.locator('#screen canvas').first().boundingBox();
	const cdp = await pctx.newCDPSession(pp);
	const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
	await sleep(1600);
	await touch('touchStart', [[pc.x + pc.width / 2, pc.y + pc.height * 0.75]]); await sleep(60); await touch('touchEnd', []);
	await pp.locator('#keys button[data-k="Tab"]').click();
	// phone, Follow on: a one-finger drag hovers (the pointer goes under the finger, nothing is clicked)
	await pp.locator('#trackbtn').click(); await sleep(300);
	{ const fx = pc.x + pc.width * 0.3, fy = pc.y + pc.height * 0.4, tx = pc.x + pc.width * 0.6, ty = pc.y + pc.height * 0.5;
		await touch('touchStart', [[fx, fy]]); for (let k = 1; k <= 10; k++) { await touch('touchMove', [[fx + (tx - fx) * k / 10, fy + (ty - fy) * k / 10]]); await sleep(16); } await touch('touchEnd', []);
		await sleep(400); const p = xptr(), want = { x: Math.round(0.6 * W), y: Math.round(0.5 * H) };
		ok(Math.abs(p.x - want.x) <= 6 && Math.abs(p.y - want.y) <= 6, `phone, Follow on: a drag moves the pointer under the finger (${p.x},${p.y} vs ${want.x},${want.y})`); }
	await pp.locator('#trackbtn').click(); await sleep(200); // off again
	t = await waitNotes(sid, 5);
	ok(/clicked at/.test(t[4] || '') && (t[4] || '').includes('pressed Tab'), 'phone: a tap and the key row\'s Tab are shared');
	await pp.screenshot({ path: `${OUT}/desk-share-phone.png` });
	// every chat attached to the desktop hears it (Ben, 2026-12-07: "each chat ... should be subscribed to it"): dock it into a second test
	// chat too; the next tap reaches both
	const sid2 = (await api('POST', '/api/sessions', { cwd: CWD })).id;
	await api('POST', `/api/desktop/${id}/chat`, { session: sid2, on: true });
	await sleep(1600);
	await touch('touchStart', [[pc.x + pc.width / 3, pc.y + pc.height * 0.75]]); await sleep(60); await touch('touchEnd', []);
	const both = [await waitNotes(sid, 6), await waitNotes(sid2, 1)];
	ok(both[0].length >= 6 && /clicked at/.test(both[0][5] || '') && both[1].length === 1 && /clicked at/.test(both[1][0] || ''), `a desktop docked in a second chat: both chats get the tap (${both[0].length}, ${both[1].length})`);
	await pctx.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	await inner?.close().catch(() => {});
	await browser.close();
	for (const i of made) await api('DELETE', `/api/desktop/${i}`).catch(() => {});
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
}
