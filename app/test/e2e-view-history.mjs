// node test/e2e-view-history.mjs [base]: ⌘← / ⌘→ (Ctrl+← / Ctrl+→ off a Mac) step back and forward through the views this tab
// showed (Ben, 2026-11-30; js/view-history.js). base: a THROWAWAY instance that lists real conversations read-only; nothing is sent.
// Runs twice: as Linux (Ctrl) and with navigator.platform = MacIntel (⌘).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mac) {
	const tag = mac ? 'mac' : 'linux', MOD = mac ? 'Meta' : 'Control', OTHER = mac ? 'Control' : 'Meta';
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	if (mac) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
	const hash = () => page.evaluate(() => location.hash || '#/');
	const press = async (k, mod = MOD) => { await page.keyboard.press(`${mod}+${k}`); await sleep(400); };
	const toastSays = (t) => page.evaluate((t) => [...document.querySelectorAll('.toast, #toast')].some((x) => x.textContent.includes(t)), t);
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
	// three distinct chats by id: the list can reorder as chats are opened, so a row index is not a chat
	const ids = [...new Set(await page.$$eval('.srow[data-id]', (rs) => rs.map((r) => r.dataset.id)))];
	if (ids.length < 3) { check(`${tag}: at least 3 conversations listed`, false, String(ids.length)); await ctx.close(); return; }
	const openRow = async (i) => { await page.locator(`.srow[data-id="${ids[i]}"]`).first().click(); await page.waitForFunction((id) => location.hash === `#/s/${id}`, ids[i]); await sleep(700); return hash(); };
	const A = await openRow(0), B = await openRow(1);
	await page.evaluate(() => { location.hash = '#/board'; }); await sleep(600);
	check(`${tag}: three views opened`, /^#\/s\//.test(A) && /^#\/s\//.test(B) && A !== B && (await hash()) === '#/board', `${A} ${B}`);

	await page.locator('#bd-input').focus().catch(() => {}); // the board's own (empty) box
	await press('ArrowLeft'); check(`${tag}: back from the board → second chat`, (await hash()) === B, await hash());
	await page.locator('#input').focus(); // the empty message box
	await press('ArrowLeft'); check(`${tag}: back from the empty message box → first chat`, (await hash()) === A, await hash());
	await press('ArrowLeft'); check(`${tag}: back → home`, (await hash()) === '#/', await hash());
	await press('ArrowLeft'); check(`${tag}: nothing further back: stays, says so`, (await hash()) === '#/' && await toastSays('Nothing further back'));
	await press('ArrowRight'); check(`${tag}: forward → first chat`, (await hash()) === A, await hash());
	await press('ArrowRight'); check(`${tag}: forward → second chat`, (await hash()) === B, await hash());

	// the other modifier does nothing here (⌃← on a Mac is Spaces; Win+← off a Mac is the system's)
	await page.locator('#input').focus();
	await press('ArrowLeft', OTHER); check(`${tag}: ${OTHER}+← does not step`, (await hash()) === B, await hash());

	// a message box with text keeps the keys for its caret
	await page.locator('#input').focus(); await page.keyboard.type('hello there');
	await page.evaluate(() => { window.__vhPrevented = null; addEventListener('keydown', (e) => { if (e.code === 'ArrowLeft') window.__vhPrevented = e.defaultPrevented; }); });
	await press('ArrowLeft');
	// the page leaves the key to the browser (headless Chromium on Linux has no Mac caret bindings, so only Linux can show the caret move)
	check(`${tag}: in a box with text the key is the caret’s, no step`, (await hash()) === B && (await page.evaluate(() => window.__vhPrevented)) === false && (mac || (await page.evaluate(() => document.getElementById('input').selectionStart)) < 11), `${await hash()} prevented=${await page.evaluate(() => window.__vhPrevented)}`);
	await page.evaluate(() => { const i = document.getElementById('input'); i.value = ''; i.dispatchEvent(new Event('input')); }); await sleep(200);

	// a sheet keeps its keys
	await page.keyboard.press('Control+Comma'); await sleep(500);
	const sheet = await page.evaluate(() => !document.getElementById('sheet').hidden);
	await press('ArrowLeft'); check(`${tag}: with a sheet open nothing steps`, sheet && (await hash()) === B, await hash());
	await page.keyboard.press('Escape'); await sleep(400);

	// a new view after stepping back drops the forward part
	await page.locator('#input').focus();
	await press('ArrowLeft'); check(`${tag}: back → first chat again`, (await hash()) === A);
	const C = await openRow(2);
	await page.locator('#input').focus();
	await press('ArrowRight'); check(`${tag}: a new view drops the forward views`, (await hash()) === C && await toastSays('Nothing further forward'), await hash());
	await press('ArrowLeft'); check(`${tag}: back from the new view → first chat`, (await hash()) === A, await hash());

	// a reload keeps the list (sessionStorage)
	await page.reload(); await page.waitForSelector('.srow'); await sleep(900);
	check(`${tag}: reload lands on the same view`, (await hash()) === A, await hash());
	await page.locator('#input').focus();
	await press('ArrowLeft'); check(`${tag}: after a reload, back → home`, (await hash()) === '#/', await hash());
	await press('ArrowRight'); await press('ArrowRight'); check(`${tag}: after a reload, forward twice → the new view`, (await hash()) === C, await hash());

	// the same view twice in a row is one entry
	await page.evaluate((C) => { location.hash = C; }, C); await sleep(400);
	await press('ArrowLeft'); check(`${tag}: the same view twice is one entry`, (await hash()) === A, await hash());
	// a chat that is gone: it sends the page home after the step; its entry becomes home and Back carries on past it
	const GONE = '#/s/00000000-0000-4000-8000-000000000000';
	await page.evaluate((B) => { location.hash = B; }, B); await sleep(300); // first: its hashchange saves the page's own list
	await page.evaluate(([A, G, B]) => sessionStorage.setItem('viewHistory', JSON.stringify({ list: ['#/', A, G, B], at: 3 })), [A, GONE, B]);
	await page.reload(); await page.waitForSelector('.srow'); await sleep(900);
	await page.locator('#input').focus();
	await press('ArrowLeft');
	const home = await page.waitForFunction(() => !location.hash || location.hash === '#/', null, { timeout: 10000 }).then(() => true, () => false);
	await sleep(300);
	check(`${tag}: back onto a gone chat lands home`, home, await hash());
	await page.locator('#sq').focus(); // the empty search box
	await press('ArrowLeft'); check(`${tag}: back again passes the gone chat → first chat`, (await hash()) === A, await hash());
	const vh = await page.evaluate(() => JSON.parse(sessionStorage.getItem('viewHistory')));
	check(`${tag}: the gone chat's entry is now home`, JSON.stringify(vh.list) === JSON.stringify(['#/', A, '#/', B]) && vh.at === 1, JSON.stringify(vh));
	await press('ArrowRight'); await press('ArrowRight'); check(`${tag}: forward past it again → second chat`, (await hash()) === B, await hash());
	check(`${tag}: no page errors`, !errors.length, errors.join(' | '));
	await ctx.close();
}
await run(false);
await run(true);
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
