// The Desktop page's home (public/desktop/home.js, add.js, look.js; Ben's pick A, 2026-12-23) on a throwaway instance:
//   node app/test/e2e-desk-home.mjs <base>
// Cards by name with state and chat, the ⋯ menu (Rename, Stop), the All tab and the URL, the Add sheet's choices and what was typed
// kept, closing a sheet (Esc, ✕, swipe down), focus kept through a poll; phone: nothing runs off the bar. Pictures in /tmp/e2e-desktop.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2]; if (!BASE) throw new Error('usage: e2e-desk-home.mjs <base>');
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
let fails = 0; const made = [];
const ok = (c, what) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const frameOf = async (page) => { for (let i = 0; i < 80; i++) { const f = page.frames().find((x) => x.url().includes('/desktop/')); if (f) return f; await sleep(100); } throw new Error('no desktop frame'); };
const start = async (b) => { const r = await api('POST', '/api/desktop', { width: 1024, height: 640, ...b }); made.push(r.desktop.id); return r.desktop.id; };
const sheetShut = (f) => f.waitForFunction(() => document.getElementById('sheet').hidden, null, { timeout: 3000 }).then(() => true, () => false);
const browser = await chromium.launch({ executablePath: SHELL_EXE });
try {
	const chat = '11111111-2222-4333-8444-555555555555';
	const a = await start({ label: 'Trip page', session: chat }), b = await start({ label: 'Flight prices' });
	await api('POST', `/api/desktop/${a}/act`, { actions: [{ click: [50, 60] }] });
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(); page.setDefaultTimeout(8000);
	page.on('pageerror', (e) => ok(false, `page error: ${e.message}`));
	await page.goto(`${BASE}/#/desk`);
	let f = await frameOf(page); const card = (n) => f.locator('.home .card', { hasText: n });
	await card('Trip page').waitFor();
	ok(/Claude clicked 50,60/.test(await card('Trip page').innerText()) && await card('Trip page').locator('.cchat').count() === 1, 'a card says what Claude just did, and links to its chat');
	ok(/Started by you, no chat/.test(await card('Flight prices').innerText()), 'and one with no chat says so');
	ok(!/:\d{3}/.test(await card('Flight prices').innerText()), 'no display number on a card');
	await page.screenshot({ path: `${OUT}/home.png` });
	// ⋯ menu
	await card('Flight prices').locator('.cmore').click();
	ok((await f.locator('.cmenu .cminfo').innerText()).startsWith(`:${b} · 1024 × 640`), 'the ⋯ menu has the number and the size');
	await page.keyboard.press('Escape');
	ok(await f.locator('.cmenu').count() === 0 && await f.evaluate(() => document.activeElement?.dataset.k) === `c:${b}:more`, 'Esc closes it, focus back on its button');
	await card('Flight prices').click({ button: 'right' }); await f.locator('.cmenu button', { hasText: 'Rename' }).click();
	await f.locator('.sh-box input').fill('Hotels'); await page.keyboard.press('Enter');
	await card('Hotels').waitFor(); ok((await api('GET', '/api/desktop')).desktops.find((d) => d.id === b).label === 'Hotels', 'Rename (from a right click) names it, here and on the server');
	// focus and place through polls
	await card('Hotels').locator('.cpic').focus(); await api('POST', `/api/desktop/${b}/act`, { actions: [{ move: [5, 5] }] });
	await f.waitForFunction(() => /Claude moved/.test([...document.querySelectorAll('.card')].map((c) => c.innerText).join()), null, { timeout: 12000 }).catch(() => {});
	ok(await f.evaluate(() => document.activeElement?.dataset.k) === `c:${b}`, 'a poll that redraws the cards keeps the keyboard focus');
	// open and come back
	await card('Hotels').locator('.cpic').click();
	await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0);
	ok(await f.locator('.home').count() === 0 && await page.evaluate(() => location.hash) === `#/desk/${b}` && (await f.locator('.tab.on').innerText()).trim() === 'Hotels', 'opening one: its tab, its URL');
	await f.locator('.tab.all').click(); await card('Hotels').waitFor();
	const back = await page.waitForFunction(() => location.hash === '#/desk', null, { timeout: 4000 }).then(() => f.waitForFunction(() => !document.querySelector('#screen canvas'), null, { timeout: 4000 })).then(() => true, () => false); // noVNC takes its canvas out once the socket has closed
	ok(back, 'All goes back to the home page and drops the stream');
	ok((await api('GET', '/api/desktop')).desktops.length === 2, 'both still run');
	// Add
	await f.locator('[data-k=new]').click(); await f.locator('.segbody input').first().fill('kept');
	await f.locator('[data-seg=remote]').click(); ok(await f.locator('.segbody input[type=password]').isVisible(), 'Add: RDP or VNC shows the form');
	await f.locator('[data-seg=desk]').click(); ok(await f.locator('.segbody input').first().inputValue() === 'kept', 'what was typed is kept when looking at another choice');
	await page.screenshot({ path: `${OUT}/home-add.png` });
	await page.keyboard.press('Escape'); ok(await sheetShut(f), 'Esc closes the sheet');
	await f.locator('[data-k=new]').click(); await f.locator('.sh-hd .ib').click(); ok(await sheetShut(f), 'so does ✕');
	// save a computer with its Windows account in one box
	await f.locator('[data-k=add]').click(); const inp = f.locator('.segbody .fgrid').first().locator('input');
	await inp.nth(0).fill('nowhere'); await inp.nth(1).fill('127.0.0.1'); await inp.nth(2).fill('corp\\ben'); await f.locator('.sh-box .btn.pri').click();
	await f.waitForFunction(() => document.querySelector('.sh-hd h3')?.textContent === 'nowhere', null, { timeout: 8000 }).catch(() => {});
	const host = (await api('GET', '/api/remote')).hosts?.[0];
	ok(host?.user === 'ben' && host.domain === 'corp' && await f.locator('#note').innerText() === 'Enter the password first', `saved with user and domain apart, then asks for the password (${host?.domain} ${host?.user})`);
	await page.keyboard.press('Escape'); ok(await f.locator('.home .comp', { hasText: 'nowhere' }).getByRole('button', { name: 'Set password' }).count() === 1, 'it is under Computers, with Set password');
	// an address changed and changed back is saved both times (connect stubbed: nothing is reached)
	let sent = null, hold = null; const reply = { ok: true, kind: 'failed', msg: 'stub' };
	await page.route('**/api/remote/*/connect', async (r) => { sent = r.request().postDataJSON(); if (hold) await hold; await r.fulfill({ json: reply }); });
	const addr = async () => (await api('GET', '/api/remote')).hosts.find((x) => x.name === 'nowhere')?.address, row = f.locator('.home .comp', { hasText: 'nowhere' });
	await row.locator('.cmore').click(); const box = f.locator('.sh-box .fgrid').first().locator('input').first(), saveGo = async (v) => { sent = null; await box.fill(v); await f.locator('.sh-box .btn.pri').click(); for (let i = 0; i < 40 && !sent; i++) await sleep(50); return addr(); };
	ok(await saveGo('127.0.0.2') === '127.0.0.2' && await saveGo('127.0.0.1') === '127.0.0.1', 'an address changed, then changed back in the same form, is saved both times');
	await page.keyboard.press('Escape'); await sheetShut(f);
	// a new computer under a saved name
	await f.locator('[data-k=add]').click(); await inp.nth(0).fill('nowhere'); await inp.nth(1).fill('10.9.9.9'); sent = null; await f.locator('.sh-box .btn.pri').click();
	await f.waitForFunction(() => /already saved/.test(document.getElementById('note').textContent)).catch(() => {});
	ok(await addr() === '127.0.0.1' && !sent, 'Add never takes over a saved computer, and does not connect');
	await inp.nth(0).fill('another'); await f.locator('.sh-box .btn.pri').click(); for (let i = 0; i < 40 && !sent; i++) await sleep(50); // saved; the connect fails, the sheet stays
	const saved = Boolean(sent); await sleep(200); await f.evaluate(() => { document.getElementById('note').textContent = ''; }); sent = null; await inp.nth(0).fill('nowhere'); await f.locator('.sh-box .btn.pri').click();
	await f.waitForFunction(() => /already saved/.test(document.getElementById('note').textContent)).catch(() => {});
	ok(saved && await addr() === '127.0.0.1' && !sent, 'nor when the name is changed to a saved one after a first save');
	await page.keyboard.press('Escape'); await sheetShut(f);
	// a connect that answers late leaves the sheet opened meanwhile alone
	await api('POST', '/api/remote', { name: 'later', protocol: 'vnc', address: '127.0.0.1' }); await f.evaluate(() => document.querySelector('.tab.all').click());
	let free; hold = new Promise((r) => { free = r; }); Object.assign(reply, { kind: 'remote', state: 'connected', desktop: { id: a } });
	await page.reload(); f = await frameOf(page); await card('Trip page').waitFor();
	await f.locator('.home .comp', { hasText: 'later' }).getByRole('button', { name: 'Connect' }).click();
	await f.locator('[data-k=new]').click(); await f.locator('.segbody input').first().fill('typing'); free(); await sleep(700);
	ok(await f.locator('.segbody input').first().inputValue().catch(() => '') === 'typing' && await f.locator('.home').count() === 1 && /under Running/.test(await f.locator('#note').textContent()), 'a connect that finishes later closes nothing and says where it is');
	await page.unroute('**/api/remote/*/connect'); await page.keyboard.press('Escape'); await sheetShut(f);
	// from one machine to another in one click: the saved computers are tabs too
	await page.route('**/api/remote/*/connect', async (r) => { sent = r.request().url(); await r.fulfill({ json: { ok: true, kind: 'remote', state: 'connected', desktop: { id: b } } }); }); sent = null;
	await f.locator('.tab', { hasText: 'Trip page' }).click(); await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0);
	ok((await f.locator('#title').innerText()).startsWith('Trip page') && await f.locator('.tab.saved').count() === 3, 'an open desktop: its name above the tabs, and every saved computer is a tab');
	await page.screenshot({ path: `${OUT}/home-live.png` });
	const kept = await f.evaluate(() => { window.__t = document.querySelector('.tab.saved'); return true; }); await sleep(6000); ok(kept && await f.evaluate(() => window.__t.isConnected), 'polls that change nothing leave the tabs alone');
	await f.locator('.tab.on').focus(); await page.keyboard.press('End'); await sleep(200); ok(!sent && await f.evaluate(() => document.activeElement.classList.contains('saved')), 'arrow keys reach a saved computer without connecting');
	await f.locator('.tab.saved', { hasText: 'later' }).click(); await f.waitForFunction((n) => document.querySelector('.tab.on')?.textContent.includes(n), 'Hotels').then(() => ok(/later\/connect/.test(sent), 'its tab connects and opens it'), () => ok(false, 'its tab connects and opens it'));
	await page.unroute('**/api/remote/*/connect'); await f.locator('.tab.all').click(); await card('Hotels').waitFor();
	// Stop from the menu
	page.once('dialog', (d) => d.accept());
	await card('Hotels').locator('.cmore').click(); await f.locator('.cmenu button', { hasText: 'Stop' }).click();
	await card('Hotels').waitFor({ state: 'detached' }).then(() => ok(true, 'Stop ends it and takes the card away'), () => ok(false, 'Stop ends it and takes the card away'));
	// the chat link: the app goes to that chat
	await card('Trip page').locator('.cchat').click(); await page.waitForFunction((c) => location.hash === `#/s/${c}`, chat, { timeout: 5000 }).then(() => ok(true, 'a card\'s chat link opens the chat'), () => ok(false, 'a card\'s chat link opens the chat'));

	// a popped-out window whose desktop has ended shows the home page, computers included
	const pop = await page.context().newPage(); await pop.goto(`${BASE}/desktop/?pop=1`);
	await pop.waitForFunction(() => document.querySelectorAll('.home .comp').length === 3, null, { timeout: 6000 }).then(() => ok(true, 'a popped-out window with no desktop lists the computers'), () => ok(false, 'a popped-out window with no desktop lists the computers')); await pop.close();

	// phone
	for (const w of [390, 360]) {
		const p = await (await browser.newContext({ viewport: { width: w, height: 780 }, isMobile: true, hasTouch: true })).newPage(); p.setDefaultTimeout(8000);
		p.on('pageerror', (e) => ok(false, `phone page error: ${e.message}`));
		await p.goto(`${BASE}/#/desk`); const pf = await frameOf(p); await pf.locator('.card').first().waitFor();
		ok(await pf.evaluate(() => document.querySelector('.home').scrollWidth <= innerWidth), `${w} px: the home page does not scroll sideways`);
		await p.screenshot({ path: `${OUT}/home-phone-${w}.png` });
		if (w === 390) {
			await pf.locator('[data-k=new]').tap();
			await pf.evaluate(() => { const hd = document.querySelector('.sh-hd'), r = hd.getBoundingClientRect(), at = (type, y) => hd.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: r.left + 40, clientY: r.top + y })); hd.setPointerCapture = () => {}; at('pointerdown', 5); at('pointermove', 200); at('pointerup', 260); });
			ok(await sheetShut(pf), 'swiping the sheet\'s title down closes it');
		}
		await pf.locator('.card .cpic').first().tap(); await pf.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0);
		const bar = await pf.evaluate(() => { const r = (q) => [...document.querySelectorAll(q)].filter((e) => e.offsetWidth).map((e) => e.getBoundingClientRect()), top = r('#bar > :not(#tabs)'); return { right: Math.max(...top.map((x) => x.right)), rows: new Set(top.map((x) => Math.round(x.top / 12))).size, tabs: r('#tabs')[0].top >= Math.max(...top.map((x) => x.bottom)) - 1, wide: r('#tabs')[0].width / innerWidth, title: r('#title')[0].width }; });
		ok(bar.right <= w && bar.tabs && bar.wide > .9 && bar.title >= 40, `${w} px: the controls on one row, the tabs on their own below (${JSON.stringify(bar)})`);
		ok(await pf.locator('.tab', { hasText: 'nowhere' }).isVisible() && await pf.locator('.tab').count() === 5, `${w} px: with one open, the other tabs are still there: All, the desktop, every saved computer`);
		await p.screenshot({ path: `${OUT}/home-phone-live-${w}.png` });
		await pf.locator('#more').tap();
		ok(await pf.locator('.sh-box .btn', { hasText: 'Stop it' }).isVisible() && await pf.locator('.sh-box .btn', { hasText: 'Open in a chat…' }).isVisible(), `${w} px: ⋯ has Stop and Open in a chat`);
		await p.context().close();
	}
} catch (e) { ok(false, e.stack || e.message); }
finally { for (const id of made) await api('DELETE', `/api/desktop/${id}`).catch(() => {}); await browser.close(); }
console.log(fails ? `${fails} failed` : 'all ok'); process.exitCode = fails ? 1 : 0;
