// node test/e2e-slash.mjs <base> <scratch dir>: the slash-command list walks with ↑↓ and lists (and scrolls to) every match.
// base: a THROWAWAY instance. It creates one session (no message reaches it: the send route is intercepted) and fakes 60 commands.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', CWD = process.argv[3];
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const r = await fetch(BASE + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ cwd: CWD }) });
const { id } = await r.json(); if (!id) { console.log('FAIL create session', r.status); process.exit(1); }
const browser = await chromium.launch({ executablePath: EXE });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
let sent = 0; await page.route(`**/api/sessions/${id}/messages`, (route) => { sent++; return route.fulfill({ status: 200, json: {} }); });
// app.js is an ES module (nothing global): expose its state object so the test can hand it a long command list
await page.route('**/app.js*', async (route) => { const res = await route.fetch(); return route.fulfill({ response: res, body: (await res.text()).replace('const S = {', 'const S = window.__S = {') }); });
await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await page.waitForTimeout(800);
const fake = Array.from({ length: 60 }, (_, i) => `cmd${String(i).padStart(2, '0')}`);
await page.evaluate((c) => { window.__S.commands = c; }, fake);
const st = () => page.evaluate(() => { const b = document.getElementById('slash'), on = b.querySelector('.slitem.on'); const br = b.getBoundingClientRect(), r = on?.getBoundingClientRect();
	return { hidden: b.hidden, n: b.children.length, on: on ? [...b.children].indexOf(on) : -1, text: on?.textContent, visible: r ? r.top >= br.top - 1 && r.bottom <= br.bottom + 1 : null, scroll: b.scrollTop, scrollable: b.scrollHeight > b.clientHeight, val: document.getElementById('input').value, focus: document.activeElement?.id }; });
const typeIn = async (t) => { await page.fill('#input', ''); await page.focus('#input'); await page.keyboard.type(t); };

await typeIn('/'); let s = await st();
check('list shows every match (68 with build\'s own eight, not capped at 40)', !s.hidden && s.n === 68, JSON.stringify(s));
check('list scrolls', s.scrollable);
check('nothing highlighted before an arrow', s.on === -1);
await page.keyboard.press('ArrowDown'); s = await st();
check('↓ highlights the first', s.on === 0 && s.text.startsWith('/compact'), JSON.stringify(s));
for (let i = 0; i < 49; i++) await page.keyboard.press('ArrowDown');
s = await st(); check('↓ ×50 reaches row 50 and scrolls it into view', s.on === 49 && s.visible && s.scroll > 0, JSON.stringify(s));
check('caret stayed in the box, value unchanged', s.focus === 'input' && s.val === '/');
await page.keyboard.press('End'); s = await st(); check('End goes to the last', s.on === 67 && s.visible);
await page.keyboard.press('ArrowDown'); s = await st(); check('↓ on the last wraps to the first', s.on === 0 && s.visible);
await page.keyboard.press('ArrowUp'); s = await st(); check('↑ on the first wraps to the last', s.on === 67 && s.text === '/cmd59');
await page.keyboard.press('Enter'); s = await st();
check('Enter picks it: "/cmd59 " in the box, list closed, nothing sent', s.hidden && s.val === '/cmd59 ' && sent === 0, JSON.stringify(s));

await typeIn('/cmd1'); s = await st();
check('typing filters (10 matches)', s.n === 10 && s.on === -1, JSON.stringify(s));
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.type('1'); s = await st();
check('highlight follows its command through a filter change', s.n === 1 && s.on === 0 && s.text === '/cmd11', JSON.stringify(s));
await page.keyboard.press('Backspace'); await page.keyboard.press('ArrowDown'); await page.keyboard.type('0'); s = await st(); // /cmd12 highlighted, then /cmd10
check('…and clears when its command is filtered out', s.n === 1 && s.on === -1, JSON.stringify(s));
await page.keyboard.press('Tab'); s = await st(); check('Tab completes the first match', s.hidden && s.val === '/cmd10 ' && s.focus === 'input', JSON.stringify(s));

await typeIn('/c'); await page.keyboard.press('Tab'); await page.waitForTimeout(300); s = await st();
check('Tab on a pinned command only completes it (no /compact sent)', s.hidden && s.val === '/compact ' && sent === 0, JSON.stringify(s) + ` sent=${sent}`);
await typeIn('/'); await page.keyboard.press('PageDown'); s = await st();
check('PageDown from nothing highlights the first', s.on === 0, JSON.stringify(s));
await page.keyboard.press('PageDown'); s = await st(); check('PageDown moves 8', s.on === 8 && s.visible, JSON.stringify(s));

await typeIn('/cmd'); await page.keyboard.press('Escape'); s = await st();
check('Esc closes the list, keeps the text', s.hidden && s.val === '/cmd');
await typeIn('/cmd3'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
check('Enter with nothing highlighted sends the typed text as before', sent === 1, `sent=${sent}`);
await typeIn('/cm'); await page.click('#slash .slitem:nth-child(3)'); s = await st();
check('a click still picks', s.hidden && s.val === '/cmd02 ', JSON.stringify(s));
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
