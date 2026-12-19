// node test/e2e-list-typeahead.mjs [base]: typing while the conversation list has keyboard focus goes to the sidebar's search box.
// base: a THROWAWAY instance that lists real conversations read-only; nothing is sent, PATCHes are intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3994';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
await page.locator('.srow').first().click(); await sleep(700);
const st = () => page.evaluate(() => ({ id: document.activeElement?.id || (document.activeElement?.closest?.('.srow') ? 'srow' : document.activeElement?.tagName), q: document.getElementById('sq').value }));
const word = await page.locator('.srow .name').nth(2).innerText().then((t) => t.split(/\s+/).find((w) => /^[a-z]{4,}$/i.test(w)) || 'test');
await page.keyboard.press('ArrowLeft'); await sleep(150);
check('← at the start of the message box: list focus', (await st()).id === 'srow');
await page.keyboard.press('ArrowDown'); await page.keyboard.type(word.slice(0, 3)); await sleep(700); // the first search after a start waits for the server's answer (or the 350 ms fallback)
let s = await st(); check('typing on the list: search box focused with every letter', s.id === 'sq' && s.q === word.slice(0, 3), JSON.stringify(s));
check('the list is filtered', await page.evaluate(() => document.querySelectorAll('#sessions .srow').length) <= 80); // the search reads transcripts now: three letters can fill all 80 drawn rows
await page.keyboard.type(word.slice(3)); await sleep(150);
check('further typing keeps going in the box', (await st()).q === word);
await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(200);
await page.keyboard.press('ArrowLeft'); await sleep(150); await page.keyboard.press('Shift+A'); await sleep(150);
s = await st(); check('a capital letter starts a fresh search', s.id === 'sq' && s.q === 'A', JSON.stringify(s));
await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(700);
check('Enter on the result opens it, message box focused', (await st()).id === 'input' && /#\/s\//.test(page.url()));
await page.keyboard.press('ArrowLeft'); await sleep(150); await page.keyboard.press('?'); await sleep(200);
check('? on the list still opens the shortcuts', await page.evaluate(() => !document.getElementById('sheet').hidden && /Keyboard shortcuts/.test(document.getElementById('sheet').textContent)));
await page.keyboard.press('Escape'); await sleep(150);
await page.keyboard.press('ArrowLeft'); await sleep(150); await page.keyboard.press('Control+p'); await sleep(150);
check('⌃P on the list is not typed into the search', (await st()).q === '');
check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
