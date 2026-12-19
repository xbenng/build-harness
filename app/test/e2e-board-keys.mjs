// node test/e2e-board-keys.mjs [base]: the task board by keyboard, and the message box getting focus when a chat is picked or the board closes.
// base: a THROWAWAY instance that lists real conversations read-only. /api/board is answered with fake cards here, so nothing is sorted
// or dispatched; opening a chat only reads it, every PATCH and board action is intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();
const card = (id, col, extra = {}) => ({ id, col, title: `card ${id}`, text: `card ${id}`, state: col === 'inbox' ? 'note' : 'x', source: 'thought', account: 'personal', updated: now - Number(id.slice(1)) * 1000, ...extra });
// inbox: i1 i2 i3 · doing: none · need: n1 · review: r1 r2
let BOARD = { now, mode: 'ask', accounts: ['personal'], cards: [card('i1', 'inbox'), card('i2', 'inbox'), card('i3', 'inbox'), card('n1', 'need', { ask: { type: 'ok', q: 'Go?', opts: ['Go ahead', 'Not now'] } }), card('r1', 'review', { result: 'done' }), card('r2', 'review', { result: 'done' })] };

async function mk(phone) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 } } : { viewport: { width: 1280, height: 800 } });
	await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage(); const errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/api/board**', (route) => route.request().method() === 'GET' ? route.fulfill({ json: BOARD }) : route.fulfill({ json: {} }));
	await page.route('**/api/sessions/*', (route) => route.request().method() === 'PATCH' ? route.fulfill({ json: {} }) : route.continue());
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
	return { ctx, page, errors };
}
const active = (page) => page.evaluate(() => { const a = document.activeElement; return a?.dataset?.id || a?.id || (a?.closest?.('.srow') ? 'srow' : a?.tagName); });
const key = async (page, k, n = 1) => { for (let i = 0; i < n; i++) { await page.keyboard.press(k); await sleep(60); } };

/* ---- desktop ---- */
{
	const { ctx, page, errors } = await mk(false);
	// open a chat first, so the board has one to go back to
	await page.locator('.srow').first().click(); await sleep(700);
	check('clicking a chat focuses the message box', await active(page) === 'input');
	await key(page, 'Control+b'); await sleep(400);
	check('⌃B opens the board on the thought box', await active(page) === 'bd-input');
	await key(page, 'ArrowDown');
	check('↓ from the thought box: first inbox card', await active(page) === 'i1');
	await key(page, 'ArrowDown', 2);
	check('↓↓ walks the column', await active(page) === 'i3');
	await key(page, 'ArrowDown');
	check('↓ at the bottom stays', await active(page) === 'i3');
	await key(page, 'ArrowRight');
	check('→ skips the empty Doing column, clamps the height', await active(page) === 'n1');
	await key(page, 'ArrowRight');
	check('→ to Review', await active(page) === 'r1');
	await key(page, 'End');
	check('End: last card of the column', await active(page) === 'r2');
	await key(page, 'ArrowLeft');
	check('← back to Needs you', await active(page) === 'n1');
	// a repaint (countdown tick, feed) keeps the focus
	await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'board' }) })); await sleep(500);
	check('focus survives a repaint', await active(page) === 'n1');
	await key(page, 'Tab'); const btnBefore = await page.evaluate(() => document.activeElement.textContent);
	await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'board' }) })); await sleep(500);
	check('a button inside a card keeps focus through a repaint', await page.evaluate(() => document.activeElement.tagName === 'BUTTON' && document.activeElement.closest('.bd-card')?.dataset.id === 'n1') && await page.evaluate(() => document.activeElement.textContent) === btnBefore, btnBefore);
	await page.locator('.bd-card[data-id="n1"]').focus();
	await key(page, 'ArrowLeft'); await key(page, 'ArrowLeft');
	check('← from the first column: the sidebar list', await active(page) === 'srow');
	await key(page, 'ArrowRight'); await sleep(100);
	check('→ in the list returns to the card it left', await active(page) === 'i1');
	await key(page, 'ArrowUp');
	check('↑ from the top card: the thought box', await active(page) === 'bd-input');
	await key(page, 'ArrowLeft'); await sleep(100);
	check('← at the start of the thought box: the sidebar list', await active(page) === 'srow');
	await key(page, 'Escape'); await sleep(100);
	check('Esc in the list returns to the board', await active(page) === 'bd-input');
	await key(page, 'ArrowDown'); await key(page, 'Escape');
	check('Esc on a card: the thought box', await active(page) === 'bd-input');
	await key(page, 'Escape'); await sleep(500);
	check('Esc in the thought box closes the board onto the chat, message box focused', !(await page.evaluate(() => !document.getElementById('board').hidden)) && await active(page) === 'input');
	await key(page, 'Control+b'); await sleep(300); await page.locator('#bd-close').click(); await sleep(400);
	check('✕ closes the board, message box focused', await active(page) === 'input');
	await key(page, 'Control+b'); await sleep(300); await key(page, 'Control+b'); await sleep(400);
	check('⌃B twice: message box focused', await active(page) === 'input');
	// picking a chat from the list while on the board
	await key(page, 'Control+b'); await sleep(300); await key(page, 'ArrowLeft'); await sleep(100); await key(page, 'ArrowDown'); await key(page, 'Enter'); await sleep(800);
	check('Enter on a sidebar row from the board: chat open, message box focused', !(await page.evaluate(() => !document.getElementById('board').hidden)) && await active(page) === 'input');
	await key(page, 'Control+ArrowDown'); await sleep(700);
	check('⌃↓ next chat: message box focused', await active(page) === 'input');
	check('desktop: no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
/* ---- phone: columns are tabs ---- */
{
	const { ctx, page, errors } = await mk(true);
	await page.evaluate(() => { location.hash = '#/board'; }); await sleep(500);
	await page.locator('#bd-input').focus(); await key(page, 'ArrowDown');
	check('phone: ↓ first inbox card', await active(page) === 'i1');
	await key(page, 'ArrowRight'); await sleep(100);
	check('phone: → switches to the Needs you tab', await active(page) === 'n1' && await page.evaluate(() => document.querySelector('.bd-col.cur')?.dataset.c) === 'need');
	await key(page, 'ArrowLeft'); await key(page, 'ArrowLeft'); await sleep(300);
	check('phone: ← from the first tab opens the drawer on the list', await active(page) === 'srow' && await page.evaluate(() => document.getElementById('app').classList.contains('drawer-open')));
	// the focused card moves to another column (a dispatch): the tab follows it and it keeps focus
	await page.keyboard.press('Escape'); await page.evaluate(() => { location.hash = '#/board'; }); await sleep(400);
	await page.locator('#bd-input').focus(); await key(page, 'ArrowDown');
	BOARD.cards[0].col = 'doing'; BOARD.cards[0].state = 'x';
	await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'board' }) })); await sleep(500);
	check('phone: a focused card that moves column keeps focus, tab follows', await active(page) === 'i1' && await page.evaluate(() => document.querySelector('.bd-col.cur')?.dataset.c) === 'doing', await active(page));
	check('phone: no page errors', !errors.length, errors.join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
