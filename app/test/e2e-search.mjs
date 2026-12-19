// node test/e2e-search.mjs [base]: ⌃⇧F search over transcripts (POST /api/search) and the filter chips by keyboard.
// base: a THROWAWAY instance that lists real conversations read-only. Sends nothing; every PATCH is intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3987';
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (b) => (await fetch(BASE + '/api/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();

/* ---- API ---- */
let r; for (let i = 0; i < 40; i++) { r = await post({ q: 'the' }); if (!r.pending) break; await sleep(500); }
check('api: index filled', r.pending === 0 && r.total > 0, `total ${r.total}`);
// a word that is said in a conversation but is in no title, project or first prompt of any result: found by transcript only
const main = (await (await fetch(BASE + '/api/sessions?scope=main&limit=400')).json()).sessions;
let word = null, hitRow = null;
for (const w of ['because', 'however', 'instead', 'already', 'checked', 'looking', 'running', 'working']) { const x = await post({ q: w }); hitRow = x.rows?.find((y) => y.hit); if (hitRow) { word = w; r = x; break; } }
check('api: a word found only in the text of a conversation', Boolean(word), word ? `"${word}" → ${r.total}, "${hitRow.hit.text.slice(0, 60)}"` : '');
check('api: the snippet marks the word', hitRow && hitRow.hit.text.slice(hitRow.hit.at, hitRow.hit.at + hitRow.hit.len).toLowerCase() === word);
check('api: rows carry no file path', r.rows.every((x) => !('file' in x)));
const typo = word.slice(0, 2) + word[3] + word[2] + word.slice(4) + 'zq'.slice(0, 0); // two letters swapped
const t = await post({ q: typo }); check('api: a typo still finds conversations', t.total > 0, `"${typo}" → ${t.total}`);
check('api: nonsense finds nothing', (await post({ q: 'xqzvwkjq' })).total === 0);
check('api: empty query', (await post({ q: '  ' })).total === 0);
const all = await post({ q: word, all: true }); check('api: all includes archived', all.total >= r.total, `${all.total} ≥ ${r.total}`);

/* ---- page ---- */
const browser = await chromium.launch({ executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.route('**/api/sessions/*', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) : route.continue()));
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(1000);
const active = () => page.evaluate(() => { const a = document.activeElement; return { id: a.id, cls: a.className, text: a.textContent.slice(0, 40), box: a.parentElement?.id }; });
const nRows = () => page.evaluate(() => document.querySelectorAll('#sessions .srow').length);

await page.locator('#input').focus();
await page.keyboard.press('Control+l'); await sleep(200); check('⌃L no longer opens the search', (await active()).id !== 'sq');
await page.keyboard.press('Control+Shift+f'); await sleep(200); check('⌃⇧F focuses the search box', (await active()).id === 'sq');
check('the box shows ⌃G', (await page.textContent('#sqk')).includes('G'), await page.textContent('#sqk'));
const before = await nRows();
await page.keyboard.type(word, { delay: 30 }); await page.waitForSelector('#sessions .l2 mark', { timeout: 5000 }).catch(() => {}); await sleep(700); // answers for the prefixes typed on the way come first
const shown = await page.evaluate(() => ({ rows: document.querySelectorAll('#sessions .srow').length, marks: [...document.querySelectorAll('#sessions .l2 mark')].map((m) => m.textContent.toLowerCase()), hit: Boolean(document.querySelector('.srow.qhit')) }));
check('page: results with the found place marked', shown.marks.length > 0 && shown.marks.every((m) => m === word), JSON.stringify({ rows: shown.rows, marks: shown.marks.length, before }));
check('page: first result is selected', shown.hit);
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
const sel = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow')].findIndex((x) => x.classList.contains('qhit'))); check('page: ↓↓ selects the third', sel === 2, String(sel));
// a typo, then Enter at once (before the answer can be back): it must open the best match of the typo query, read from the API
await page.keyboard.press('Control+a'); await page.keyboard.type(typo); await page.keyboard.press('Enter'); await sleep(1500);
const want = (await post({ q: typo })).rows[0].id;
check('page: Enter right after typing opens the best match', (await page.evaluate(() => location.hash)).includes(want), await page.evaluate(() => location.hash));
check('page: search cleared after opening', (await page.inputValue('#sq')) === '' && (await nRows()) >= Math.min(before, 80));
await page.keyboard.press('Control+Shift+f'); await sleep(200); await page.keyboard.type('xqzvwkjq'); await sleep(600);
check('page: nothing matches', (await page.textContent('#sessions')).includes('Nothing matches'));
await page.keyboard.press('Escape'); await sleep(200); check('page: Esc clears', (await page.inputValue('#sq')) === '' && (await active()).id === 'sq');
// ⌃R: everything, archived too
await page.keyboard.press('Control+r'); await sleep(300); await page.keyboard.type(word); await sleep(1200);
check('page: ⌃R searches all', (await page.getAttribute('#sq', 'placeholder')).includes('archived') && (await nRows()) > 0);
await page.keyboard.press('Escape'); await sleep(300);

/* ---- chips ---- */
const chips = await page.evaluate(() => ({ acct: [...document.querySelectorAll('#chips-acct .chip-f')].map((c) => c.textContent), proj: [...document.querySelectorAll('#chips .chip-f')].map((c) => c.textContent) }));
check('chips: both rows are there', chips.acct.length > 1 && chips.proj.length > 2, JSON.stringify({ acct: chips.acct, proj: chips.proj.length }));
check('chips: one Tab stop a row', await page.evaluate(() => document.querySelectorAll('#chips .chip-f[tabindex="0"]').length === 1 && document.querySelectorAll('#chips-acct .chip-f[tabindex="0"]').length === 1));
// the folder row is a drop-down since 2026-11-30 (shut by default; #projbtn opens it, a pick shuts it and the focus goes back to the button)
await page.evaluate(() => { try { localStorage.removeItem('projOpen'); } catch {} });
await page.locator('#sq').focus(); await page.keyboard.press('ArrowUp'); let a = await active();
check('chips: ↑ in the empty search box goes to the account chips (the folder row is shut)', a.box === 'chips-acct', JSON.stringify(a));
await page.locator('#projbtn').focus(); await page.keyboard.press('Enter'); await sleep(250); a = await active();
check('chips: Enter on the folder button opens the row onto All', a.box === 'chips' && a.text === 'All', JSON.stringify(a));
await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); a = await active(); check('chips: →→ walks without picking', a.text === chips.proj[2] && await page.evaluate(() => document.querySelector('#chips .on').textContent === 'All'), JSON.stringify(a));
await page.keyboard.press('Space'); await sleep(250); a = await active();
const picked = await page.evaluate(() => ({ on: document.querySelector('#chips .on')?.textContent, shut: document.getElementById('chips').hidden, btn: document.querySelector('#projbtn .projname').textContent, tags: [...new Set([...document.querySelectorAll('#sessions .srow .l3 .tag:not(.acctag):not(.archtag)')].map((x) => x.textContent))] }));
check('chips: Space picks it, the row shuts, the button names it and has the focus', picked.on === chips.proj[2] && picked.shut && picked.btn === chips.proj[2] && a.id === 'projbtn', JSON.stringify({ picked, a }));
check('chips: the list is filtered', picked.tags.length === 1 && picked.tags[0] === chips.proj[2], JSON.stringify(picked.tags));
await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) })); await sleep(900); a = await active();
check('chips: a list refresh keeps the focus on the folder button', a.id === 'projbtn', JSON.stringify(a));
await page.keyboard.press('Enter'); await sleep(250); a = await active();
check('chips: Enter reopens it onto the picked chip', a.box === 'chips' && a.text === chips.proj[2], JSON.stringify(a));
await page.keyboard.press('Enter'); await sleep(250); check('chips: Enter on the picked chip unpicks it', await page.evaluate(() => document.querySelector('#chips .on').textContent === 'All' && !document.querySelector('#projbtn .projname').textContent));
a = await active(); check('chips: focus back on the folder button after unpicking', a.id === 'projbtn', JSON.stringify(a));
await page.keyboard.press('Enter'); await sleep(250);
await page.keyboard.press('Home'); a = await active(); check('chips: Home', a.text === 'All');
await page.keyboard.press('End'); a = await active(); check('chips: End', a.text === chips.proj.at(-1));
await page.keyboard.press('ArrowUp'); a = await active(); check('chips: ↑ to the account row', a.box === 'chips-acct', JSON.stringify(a));
await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter'); await sleep(300); a = await active();
check('chips: Enter picks an account', a.box === 'chips-acct' && a.text === chips.acct[1] && await page.evaluate(() => document.querySelector('#chips-acct .on').textContent) === chips.acct[1], JSON.stringify(a));
await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Space'); await sleep(300); check('chips: back to All accounts', await page.evaluate(() => document.querySelector('#chips-acct .on').textContent) === chips.acct[0]);
await page.keyboard.press('ArrowUp'); check('chips: ↑ from the account row is the search box', (await active()).id === 'sq');
await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown'); a = await active(); check('chips: ↓ from the project row is the first conversation', a.cls.includes('srow'), JSON.stringify(a));
check('chips: it is the first row', await page.evaluate(() => document.activeElement === document.querySelector('#sessions .srow')));
await page.keyboard.press('ArrowUp'); a = await active(); check('chips: ↑ from the first conversation is the chips', a.box === 'chips', JSON.stringify(a));
await page.keyboard.press('Escape'); await sleep(200);
await page.evaluate(() => document.querySelector('#sessions .srow').focus()); await page.keyboard.press('Control+ArrowUp'); a = await active();
check('⌃↑ on the first row of the list is the search box', a.id === 'sq', JSON.stringify(a));
await page.keyboard.press('Escape'); await sleep(200);
const topId = await page.evaluate(() => document.querySelector('#sessions .srow')?.dataset.id);
await page.evaluate((id) => { location.hash = '#/s/' + id; }, topId); await sleep(800); await page.locator('#input').focus();
await page.keyboard.press('Control+ArrowUp'); await sleep(150); a = await active();
check('⌃↑ with the top chat open is the search box', a.id === 'sq', JSON.stringify(a));
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
