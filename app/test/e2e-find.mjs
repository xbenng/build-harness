// node test/e2e-find.mjs [base]: ⌃F finds in the open chat, ⌃⇧F searches the sidebar (Ben, 2026-11-17).
// base: a THROWAWAY instance that lists real conversations read-only; nothing is sent, PATCHes are intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
const active = () => page.evaluate(() => document.activeElement?.id);
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(800);

// no chat open: ⌃F goes to the sidebar search
await page.keyboard.press('Control+f'); await sleep(200);
check('no chat open: ⌃F searches the sidebar', (await active()) === 'sq' && await page.evaluate(() => document.getElementById('findbar').hidden));
await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(150);

// open a chat with a decent transcript
const rows = await page.locator('.srow').count(); let word = null;
for (let i = 0; i < Math.min(rows, 12) && !word; i++) {
	await page.locator('.srow').nth(i).click(); await sleep(1500);
	word = await page.evaluate(() => {
		const words = (document.getElementById('log').innerText.toLowerCase().match(/\b[a-z]{6,}\b/g) || []);
		const n = {}; for (const w of words) n[w] = (n[w] || 0) + 1;
		return Object.entries(n).filter(([, c]) => c >= 3 && c <= 40).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
	});
}
check('found a chat with a repeated word', Boolean(word), word || '');
if (!word) { await browser.close(); process.exit(1); }

await page.locator('#input').focus();
await page.keyboard.press('Control+f'); await sleep(200);
check('⌃F opens the find bar, focused', (await active()) === 'fq' && await page.evaluate(() => !document.getElementById('findbar').hidden));
check('the sidebar search did not take it', (await page.inputValue('#sq')) === '');
await page.keyboard.type(word.toUpperCase()); await sleep(300);
const st = () => page.evaluate(() => ({ n: document.getElementById('fn').textContent, hl: CSS.highlights.get('chat-find')?.size ?? -1, cur: CSS.highlights.get('chat-find-cur')?.size ?? 0 }));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
let s = await st(); const total = Number(s.n.split('/')[1]);
check('matches counted, case-insensitive', /^\d+ \/ \d+$/.test(s.n) && total >= 3, s.n);
check('all matches highlighted, one current', s.hl === total - 1 && s.cur === 1, JSON.stringify(s));
const idx = async () => Number((await st()).n.split('/')[0]);
const i0 = await idx();
await page.keyboard.press('Enter'); await sleep(150); const i1 = await idx();
check('Enter: next match', i1 === (i0 % total) + 1, `${i0} → ${i1}`);
await page.keyboard.press('Shift+Enter'); await sleep(150);
check('⇧Enter: previous match', (await idx()) === i0);
// the current match is scrolled into view
const inView = await page.evaluate(() => { const r = CSS.highlights.get('chat-find-cur').values().next().value.getBoundingClientRect(), b = document.getElementById('log').getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom; });
check('current match is in view', inView);
await page.keyboard.press('ArrowDown'); await sleep(150); check('↓ steps too', (await idx()) === (i0 % total) + 1);
await page.keyboard.press('Control+a'); await page.keyboard.type('xqzvwkjqzz'); await sleep(250);
s = await st(); check('no matches shown', s.n === 'No matches' && s.hl === 0, JSON.stringify(s));
await page.keyboard.press('Escape'); await sleep(200);
check('Esc closes it and returns to the message box', (await active()) === 'input' && await page.evaluate(() => document.getElementById('findbar').hidden && !CSS.highlights.has('chat-find')));
check('the chat is still open after Esc', /#\/s\//.test(page.url()));

// ⌃⇧F: the sidebar search, even with a chat open
await page.keyboard.press('Control+Shift+f'); await sleep(200);
check('⌃⇧F focuses the sidebar search', (await active()) === 'sq');
check('the box shows ⌃G', (await page.textContent('#sqk')).includes('G'), await page.textContent('#sqk'));
await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(150);

// reopening keeps the last query, selected
await page.keyboard.press('Control+f'); await sleep(250);
check('⌃F again: last query kept and selected', (await page.inputValue('#fq')) === 'xqzvwkjqzz' && await page.evaluate(() => { const q = document.getElementById('fq'); return q.selectionStart === 0 && q.selectionEnd === q.value.length; }));
await page.locator('#fclose').click(); await sleep(150);
check('× closes it', await page.evaluate(() => document.getElementById('findbar').hidden));
await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('?'); await sleep(200);
check('? sheet lists both', await page.evaluate(() => { const t = document.getElementById('sheet').textContent; return /Find in this chat/.test(t) && /⇧F/.test(t); }));
check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
