// node test/e2e-popout.mjs [base]: ⌘-click, middle-click, a double-click and ⌃Enter on a sidebar row pop the chat out into a popup window
// (/?pop=1#/s/<id>) with no sidebar; a plain click still opens it in place. base: a THROWAWAY instance listing real
// conversations read-only (nothing is sent; PATCHes are answered locally).
import { chromium } from 'playwright';
import { tabTitle } from '../public/js/core.js';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.route('**/api/sessions/*', (route) => route.request().method() === 'PATCH' ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) : route.continue());
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
const ids = await page.$$eval('.srow[data-id]', (r) => r.slice(0, 3).map((x) => x.dataset.id));
check('rows carry their session id', ids.length >= 2, ids.join(' '));

async function popWith(fn, label, id) {
	const before = ctx.pages().length;
	const pending = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
	await fn();
	const pop = await pending;
	check(`${label}: a new window opens`, !!pop && ctx.pages().length === before + 1);
	if (!pop) return null;
	pop.on('pageerror', (e) => errors.push('popup: ' + e.message));
	await pop.waitForLoadState('domcontentloaded'); await pop.waitForFunction(() => document.getElementById('title')?.textContent && document.getElementById('title').textContent !== 'Build', null, { timeout: 8000 }).catch(() => {});
	const url = pop.url();
	check(`${label}: it is the popped chat`, url.includes('pop=1') && url.endsWith(`#/s/${id}`), url);
	const st = await pop.evaluate(() => ({ popout: document.documentElement.classList.contains('popout'), drawer: getComputedStyle(document.getElementById('drawer')).display, menu: getComputedStyle(document.getElementById('menu')).display, title: document.title, head: document.getElementById('title').textContent, opener: !!window.opener, name: window.name }));
	check(`${label}: no sidebar, no ☰`, st.popout && st.drawer === 'none' && st.menu === 'none', JSON.stringify(st));
	const row = (await (await fetch(`${BASE}/api/sessions?scope=main&limit=400`)).json()).sessions.find((r) => r.id === id);
	check(`${label}: window title is the chat's, as in a tab`, st.title === tabTitle(st.head, row?.project), st.title);
	check(`${label}: window named for the chat`, st.name === `build-pop-${id}`, st.name);
	// the sidebar cannot be brought back in it
	await pop.keyboard.press('Control+BracketLeft'); await sleep(200);
	check(`${label}: ⌃[ does not bring the sidebar back`, await pop.evaluate(() => getComputedStyle(document.getElementById('drawer')).display === 'none'));
	return pop;
}

// (the throwaway instance is HTTP/1.1: Chrome allows 6 connections per host and every page holds event streams open,
// so each popup is closed once checked; live goes through Caddy over HTTP/2)
const row = (id) => page.locator(`.srow[data-id="${id}"]`);
const p1 = await popWith(() => row(ids[0]).click({ modifiers: ['Meta'] }), '⌘-click', ids[0]);
check('⌘-click leaves the main window where it was', !page.url().includes(ids[0]), page.url());
check('main window keeps its sidebar', await page.evaluate(() => getComputedStyle(document.getElementById('drawer')).display !== 'none' && !document.documentElement.classList.contains('popout')));
// the same chat again: focuses the window it already has, no second one
{ const n = ctx.pages().length; await row(ids[0]).click({ modifiers: ['Meta'] }); await sleep(800); check('⌘-click again on an already popped chat opens no second window', ctx.pages().length === n, String(ctx.pages().length)); }
// it holds its one chat: list navigation keys do nothing there, and a popup moved elsewhere is brought back by popping its chat again
if (p1) {
	await p1.keyboard.press('Alt+ArrowDown'); await p1.keyboard.press('Control+Digit2'); await sleep(400);
	check('popout: ⌥↓ / ⌃2 keep its chat', p1.url().endsWith(`#/s/${ids[0]}`), p1.url());
	await p1.evaluate((id) => { location.hash = `#/s/${id}`; }, ids[1]); await sleep(400);
	await row(ids[0]).click({ modifiers: ['Meta'] }); await sleep(600);
	check('⌘-click re-points its popup back to the chat', p1.url().endsWith(`#/s/${ids[0]}`), p1.url());
}
// a popout survives a reload as a popout; a narrow popout (phone layout) still has no drawer
if (p1) {
	await p1.evaluate(() => { window.__old = 1; location.reload(); }).catch(() => {}); await sleep(2000); await p1.waitForSelector('#title');
	check('reloaded popout is still a popout', await p1.evaluate(() => !window.__old && document.documentElement.classList.contains('popout') && getComputedStyle(document.getElementById('drawer')).display === 'none'));
	await p1.setViewportSize({ width: 600, height: 700 }); await sleep(300);
	check('narrow popout: no drawer, no ☰', await p1.evaluate(() => getComputedStyle(document.getElementById('drawer')).display === 'none' && getComputedStyle(document.getElementById('menu')).display === 'none'));
	await p1.close();
}
const p2 = await popWith(() => row(ids[1]).click({ button: 'middle' }), 'middle-click', ids[1]); await p2?.close();
if (ids[2]) { await row(ids[2]).focus(); const p3 = await popWith(() => page.keyboard.press('Control+Enter'), '⌃Enter on a focused row', ids[2]); await p3?.close(); }
// a plain click opens it in place, no window
{ const n = ctx.pages().length; await row(ids[1]).click(); await sleep(800); check('plain click opens in place, no window', ctx.pages().length === n && page.url().endsWith(`#/s/${ids[1]}`), page.url()); }
// a double-click (js/row-double.js): the first click opens the chat here at once, the second pops it out and this window goes back to its view
{
	const home = () => page.evaluate(() => location.hash);
	await sleep(600); const was = await home();
	const pd = await popWith(() => row(ids[0]).dblclick(), 'double-click', ids[0]);
	check('double-click puts the main window back on the chat it had', (await home()) === was && was.endsWith(ids[1]), await home());
	check('the chat passed through is not a stop in the view history', !(await page.evaluate(() => sessionStorage.getItem('viewHistory'))).slice(-60).includes(ids[0]));
	await pd?.close(); await sleep(600);
	const p3 = await popWith(() => row(ids[0]).click({ clickCount: 3 }), 'triple-click', ids[0]);
	await sleep(400); check('a third click does nothing more', (await home()) === was, await home());
	await p3?.close(); await sleep(600);
	const po = await popWith(() => row(ids[1]).dblclick(), 'double-click on the open chat', ids[1]);
	check('double-click on the open chat leaves it open here too', (await home()) === was, await home()); await po?.close(); await sleep(600);
	let n = ctx.pages().length; await row(ids[0]).click(); await sleep(700); await row(ids[0]).click(); await sleep(600);
	check('two slow clicks are two clicks: no window', ctx.pages().length === n && (await home()).endsWith(ids[0]), await home());
	await row(ids[1]).click(); await row(ids[0]).click(); await sleep(700);
	check('quick clicks on two chats open the second one, no window', ctx.pages().length === n && (await home()).endsWith(ids[0]), await home());
	await row(ids[1]).focus(); await page.keyboard.press('Enter'); await row(ids[1]).focus(); await page.keyboard.press('Enter'); await sleep(700);
	check('Enter twice opens no window', ctx.pages().length === n && (await home()).endsWith(ids[1]), await home());
	// from a page over a chat (the board): that page comes back, with the chat that was behind it
	await page.evaluate(() => { location.hash = '#/board'; }); await sleep(500);
	const pb = await popWith(() => row(ids[0]).dblclick(), 'double-click from the board', ids[0]);
	check('the board is back, over the chat it was opened from', (await home()) === '#/board' && await page.evaluate((id) => document.querySelector('.srow.current')?.dataset.id === id, ids[1]), await home());
	await pb?.close(); await page.evaluate((id) => { location.hash = `#/s/${id}`; }, ids[1]); await sleep(600);
	// the narrow layout: the first click slides the sidebar away, the second lands on the chat under it
	await page.setViewportSize({ width: 820, height: 800 }); await sleep(300); await page.click('#menu'); await sleep(500);
	const at = await home(), pn = await popWith(() => row(ids[0]).dblclick({ delay: 20 }), 'double-click, narrow window', ids[0]);
	check('narrow window: nothing selected', (await page.evaluate(() => String(getSelection()))) === '');
	check('narrow window: back on its chat', (await home()) === at, await home()); await pn?.close();
	await page.setViewportSize({ width: 1280, height: 800 }); await sleep(600);
}
// ⌃-click is not a pop-out (Ben: "don't need ^ click")
{ const n = ctx.pages().length; await row(ids[0]).click({ modifiers: ['Control'] }); await sleep(800); check('⌃-click opens no window', ctx.pages().length === n, String(ctx.pages().length)); }
// the top bar's ↗ (#popwin) pops out THIS chat; App Settings → "Pop out the whole app" opens the whole app in a window of its own
{
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(300);
	check('home screen: no ↗ (nothing to pop out)', await page.evaluate(() => document.getElementById('popwin').hidden));
	await page.goto(BASE + `/#/s/${ids[0]}`); await page.waitForSelector('#popwin'); await sleep(500);
	check('top bar has the pop-out button', await page.evaluate(() => !document.getElementById('popwin').hidden && getComputedStyle(document.getElementById('popwin')).display !== 'none'));
	const pc = await popWith(() => page.click('#popwin'), 'top bar ↗', ids[0]);
	if (pc) { check('popped-out chat has no ↗ of its own', await pc.evaluate(() => document.getElementById('popwin').hidden)); await pc.close(); }
	check('↗ leaves the main window on its chat', page.url().endsWith(`#/s/${ids[0]}`), page.url());
	// the chat's settings sheet ("This chat") has the same action first in its list, with the key in its tooltip (Ben's task board, 2026-12-05)
	{ await page.click('#titlebox'); await page.waitForSelector('#sheet .setsheet #sheet-popout'); await sleep(200);
		const f = await page.evaluate(() => { const b = document.getElementById('sheet-popout'), first = document.querySelector('#sheet .setsheet').children[1]; return { text: b.textContent.trim(), title: b.title, first: first.contains(b) }; });
		check('chat sheet: "Pop out into its own window" is the first item, tooltip names the key', f.first && f.text === 'Pop out into its own window' && f.title === 'Pop out this chat (Alt+O)', JSON.stringify(f));
		const sp = await popWith(() => page.click('#sheet-popout'), 'chat sheet row', ids[0]);
		if (sp) await sp.close();
		check('chat sheet: the row closes the sheet', await page.evaluate(() => document.getElementById('sheet').hidden)); }
	// ⌥O (Alt+O; ⌃O too on a Mac) pops out the open chat like ↗, from the message box as well (Ben's task board, 2026-12-02)
	check('↗ tooltip names the key', await page.evaluate(() => document.getElementById('popwin').title) === 'Pop out this chat (Alt+O)');
	await page.focus('#input');
	const pk = await popWith(() => page.keyboard.press('Alt+KeyO'), '⌥O from the message box', ids[0]);
	if (pk) { const n = ctx.pages().length; await pk.keyboard.press('Alt+KeyO'); await sleep(600); check('⌥O in a popped-out chat opens nothing', ctx.pages().length === n); await pk.close(); }
	check('⌥O typed nothing into the message box', await page.evaluate(() => document.getElementById('input').value) === '');
	{ const n = ctx.pages().length; await page.keyboard.press('Control+KeyO'); await sleep(600); check('⌃O is left to the browser off a Mac (Open File)', ctx.pages().length === n); }
	{ await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(300); const n = ctx.pages().length; await page.keyboard.press('Alt+KeyO'); await sleep(600);
		check('⌥O on the home screen opens nothing, says why', ctx.pages().length === n && /Open a chat to pop it out/.test(await page.evaluate(() => document.body.innerText)));
		await page.goto(BASE + '/#/jobs'); await sleep(800); await page.evaluate(() => { document.getElementById('toast').hidden = true; }); const n2 = ctx.pages().length; await page.keyboard.press('Alt+KeyO'); await sleep(600);
		check('⌥O in the jobs view opens nothing, no toast (the key is the view\'s)', ctx.pages().length === n2 && !/Open a chat to pop it out/.test(await page.evaluate(() => document.body.innerText)));
		await page.goto(BASE + `/#/s/${ids[0]}`); await page.waitForSelector('#popwin'); await sleep(500); }
	check('shortcuts list has the pop-out key', await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true })); return /Alt\+O[\s\S]{0,40}Pop the open chat out/.test(document.getElementById('sheet').innerText); }));
	await page.keyboard.press('Escape'); await sleep(200);
	// as a Mac: ⌃O works too and the tooltip says ⌃O
	{ const mctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); await mctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
		await mctx.route('**/api/sessions/*', (route) => route.request().method() === 'PATCH' ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) : route.continue());
		const mp = await mctx.newPage(); mp.on('pageerror', (e) => errors.push('mac: ' + e.message));
		await mp.goto(BASE + `/#/s/${ids[0]}`); await mp.waitForSelector('#popwin'); await sleep(800);
		check('Mac: ↗ tooltip names ⌃O', await mp.evaluate(() => document.getElementById('popwin').title) === 'Pop out this chat (⌃O)');
		await mp.focus('#input');
		const pending = mctx.waitForEvent('page', { timeout: 5000 }).catch(() => null); await mp.keyboard.press('Control+KeyO'); const mw = await pending; await mw?.waitForURL(/pop=1/, { timeout: 5000 }).catch(() => {});
		check('Mac: ⌃O pops the chat out', !!mw && /pop=1/.test(mw.url()) && mw.url().endsWith(`#/s/${ids[0]}`), mw?.url());
		await mw?.close(); await mctx.close(); }

	await page.click('#open-settings'); await page.waitForSelector('#app-settings'); await openAllSettings(page); await page.waitForSelector('#popapp');
	const pending = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
	await page.click('#popapp'); const w = await pending;
	check('settings button opens a window', !!w);
	check('settings sheet closes', await page.evaluate(() => document.getElementById('sheet').hidden));
	if (w) {
		await w.waitForSelector('.srow'); await sleep(500);
		const st = await w.evaluate(() => ({ url: location.href, name: window.name, appwin: document.documentElement.classList.contains('appwin'), popout: document.documentElement.classList.contains('popout'), drawer: getComputedStyle(document.getElementById('drawer')).display }));
		check('app window: whole app at the same chat', st.url.includes('?win=1#/s/' + ids[0]) && st.appwin && !st.popout && st.drawer !== 'none', JSON.stringify(st));
		check('app window: named build-app', st.name === 'build-app', JSON.stringify(st));
		await w.click('#open-settings'); await w.waitForSelector('#app-settings'); await sleep(200);
		check('app window: its settings have no "Pop out the whole app"', !(await w.$('#popapp')));
		await w.keyboard.press('Escape'); await sleep(200);
		// a chat the MAIN window popped out, popped again from the app window: found by name, focused, not reloaded
		{ const pending2 = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null); await page.click('#popwin'); const pc2 = await pending2;
			if (pc2) { await pc2.waitForSelector('#title'); await sleep(800); await pc2.evaluate(() => { window.__mark = 1; });
				const n2 = ctx.pages().length; await w.click('#popwin'); await sleep(800);
				check('↗ in the app window reuses the popup the main window opened, no reload', ctx.pages().length === n2 && await pc2.evaluate(() => window.__mark === 1), String(ctx.pages().length));
				await pc2.close(); } else check('main ↗ opened a popup for the reuse check', false); }
		await w.click(`.srow[data-id="${ids[1]}"]`); await sleep(400);
		check('app window: its sidebar switches chats', w.url().endsWith(`#/s/${ids[1]}`), w.url());
		const n = ctx.pages().length; await page.click('#open-settings'); await page.waitForSelector('#app-settings'); await openAllSettings(page); await page.waitForSelector('#popapp'); await page.click('#popapp'); await sleep(600);
		check('second press reuses the window and moves it to this chat', ctx.pages().length === n && w.url().endsWith(`#/s/${ids[0]}`), w.url());
		await w.close();
	}
}
const allErr = [...errors];
check('no page errors', allErr.length === 0, allErr.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
