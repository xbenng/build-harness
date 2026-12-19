// node test/e2e-keyhints.mjs [base] [shot dir]: holding Control alone for 0.5 s puts 1-9 over the first nine sidebar identicons, the
// ⌃1-9 targets (Ben, 2026-11-30; js/keyhints.js). base: a THROWAWAY instance that lists real conversations read-only; nothing is sent.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', SHOTS = process.argv[3] || '';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);
const keys = () => page.$$eval('#sessions .ident[data-key]', (els) => els.map((el) => [el.dataset.key, el.closest('.srow').dataset.id]));
const visible = () => page.evaluate(() => [...document.querySelectorAll('#sessions .srow[data-id]')].map((r) => r.dataset.id));
const shownAfter = async (ms) => { await sleep(ms); return (await keys()).length > 0; };

await page.locator('#input').focus();
await page.keyboard.down('Control');
check("no hints before 0.5 s", !(await shownAfter(300)));
const k = await shownAfter(400) ? await keys() : [];
const rows = await visible();
check('hints after 0.5 s', k.length === Math.min(9, rows.length), JSON.stringify(k.map((x) => x[0])));
const order = await page.evaluate(() => { const ids = [...new Set([...document.querySelectorAll('#sessions .srow[data-id]')].map((r) => r.dataset.id))]; return ids; });
check('numbered 1..N in the list order the ⌃digits follow', k.every(([n, id], i) => n === String(i + 1) && id === order[i]), JSON.stringify(k.slice(0, 3)));
const after = await page.$eval('#sessions .ident[data-key="1"]', (el) => { const s = getComputedStyle(el, '::after'); return { c: s.content, d: s.display }; }).catch(() => null);
check('the number is drawn over the identicon', after && after.c.includes('1') && after.d !== 'none', JSON.stringify(after));
if (SHOTS) await page.locator('#drawer').screenshot({ path: `${SHOTS}/keyhints.png` });
// ⌃2 opens the second chat and the hints stay while Control is down
const second = k[1]?.[1];
await page.keyboard.press('Digit2'); await sleep(600);
check('⌃2 opens the second row', second && (await page.evaluate(() => location.hash)) === `#/s/${second}`, await page.evaluate(() => location.hash));
check('hints stay after ⌃2 while Control is held', (await keys()).length > 0);
// a repaint of the list keeps them
await page.evaluate(() => { const b = document.getElementById('sessions'); b.append(b.firstElementChild.cloneNode(true)); b.lastElementChild.remove(); });
await sleep(100); check('still drawn after the list changes', (await keys()).length > 0);
await page.keyboard.up('Control'); await sleep(100);
check('letting go of Control hides them', (await keys()).length === 0 && !(await page.evaluate(() => document.getElementById('sessions').classList.contains('keyhints'))));

// a ⌃ shortcut before the time is up never shows them
await page.locator('#input').focus();
await page.keyboard.down('Control'); await sleep(200); await page.keyboard.press("KeyF"); await sleep(300);
check('⌃F cancels the hold', !(await shownAfter(1200)));
await page.keyboard.up('Control'); await page.keyboard.press('Escape'); await sleep(300);

// a short tap shows nothing
await page.keyboard.down('Control'); await sleep(200); await page.keyboard.up('Control');
check('a short tap of Control shows nothing', !(await shownAfter(1300)));

// another key once shown hides them
await page.locator('#input').focus();
await page.keyboard.down('Control'); await sleep(1350);
const was = (await keys()).length > 0; await page.keyboard.down('Shift'); await sleep(100);
check('another key hides them', was && (await keys()).length === 0);
await page.keyboard.up('Shift'); await page.keyboard.up('Control');

// with Shift (or ⌥/⌘) held first, Control does not start a hold
await page.keyboard.down('Shift'); await page.keyboard.down('Control');
check('⇧⌃ held shows nothing', !(await shownAfter(1400)));
await page.keyboard.up('Control'); await page.keyboard.up('Shift');

// a sheet open: nothing
await page.keyboard.press('Control+Comma'); await sleep(500);
await page.keyboard.down('Control');
check('with a sheet open nothing shows', !(await shownAfter(1400)));
await page.keyboard.up('Control'); await page.keyboard.press('Escape'); await sleep(300);

// a popped-out window holds one chat: no hints
const pop = await ctx.newPage(); await pop.goto(BASE + `/?pop=1#/s/${order[0]}`); await sleep(1500);
await pop.keyboard.down('Control'); await sleep(1400);
check('a popped-out window shows none', (await pop.$$('#sessions .ident[data-key]')).length === 0);
await pop.keyboard.up('Control'); await pop.close();

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
