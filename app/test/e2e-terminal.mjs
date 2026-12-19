// Terminal view (#/term, public/terminal/, lib/term.mjs) on a throwaway instance:
//   node app/test/e2e-terminal.mjs <base> <a folder inside RESTRICT_CWD>
// Desktop: opens a shell, types, ⌃B stays in the shell, ⌃` leaves and comes back to the same shell, a reload re-attaches
// with the screen intact, the size follows the window, "Terminal" in a chat's settings opens a shell in that chat's folder,
// ⌃⇧` opens a new tab (inside the terminal: this tab's folder; from a chat: its folder), A− / A+ size the text and are kept.
// Phone: the extra-keys row (Ctrl sticky, ↑ recalls history). Closes every terminal it made.
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2], DIR = process.argv[3];
if (!BASE || !DIR) { console.error('usage: e2e-terminal.mjs <base> <folder inside RESTRICT_CWD>'); process.exit(2); }
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frameOf = async (page) => { for (let i = 0; i < 50; i++) { const f = page.frames().find((x) => x.url().includes('/terminal/')); if (f) return f; await sleep(100); } throw new Error('no terminal frame'); };
const screen = (f) => f.evaluate(() => { const b = term.buffer.active, out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) || ''); return out.join('\n'); });
async function waitFor(f, re, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const s = await screen(f).catch(() => ''); if (re.test(s)) return true; await sleep(150); } return false; }
const before = new Set((await api('GET', '/api/term')).terms.map((t) => t.name));

try {
	// ---------- desktop ----------
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/term`);
	let f = await frameOf(page);
	await f.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 });
	ok(await page.locator('#termview').isVisible() && await page.locator('#chat').isHidden(), 'terminal view replaces the chat pane');
	const made = (await api('GET', '/api/term')).terms.filter((t) => !before.has(t.name));
	ok(made.length === 1, `opening #/term with no terminals started one (${made.length})`);
	await page.keyboard.type('echo hi-$((2+3))\n');
	ok(await waitFor(f, /^hi-5$/m), 'typed command ran in the shell');
	// ⌃B is tmux's prefix: it must reach the shell, not open the board
	await page.keyboard.press('Control+b'); await page.keyboard.press('Escape'); await sleep(300);
	ok(await page.evaluate(() => location.hash) === '#/term' && await page.locator('#board').isHidden(), '⌃B inside the terminal stays in the terminal');
	await page.keyboard.press('Control+Backquote'); await sleep(300);
	ok(await page.evaluate(() => location.hash) !== '#/term' && await page.locator('#termview').isHidden(), '⌃` inside the terminal goes back');
	await sleep(1500);
	ok((await api('GET', '/api/term')).terms.find((t) => !before.has(t.name))?.attached === 0, 'leaving the terminal view detaches its client');
	await page.locator('body').click({ position: { x: 600, y: 300 } }).catch(() => {});
	await page.keyboard.press('Control+Backquote'); await sleep(500);
	ok(await page.evaluate(() => location.hash) === '#/term', '⌃` from the app opens the terminal again');
	ok((await api('GET', '/api/term')).terms.filter((t) => !before.has(t.name)).length === 1, 'coming back made no new terminal');
	await f.waitForFunction(() => T.cid, null, { timeout: 8000 }).catch(() => {});
	ok((await api('GET', '/api/term')).terms.find((t) => !before.has(t.name))?.attached === 1, 'coming back attaches again');
	await page.keyboard.type('echo again-$((3*3))\n');
	ok(await waitFor(f, /^again-9$/m), 'same shell still takes keys after coming back');
	// size follows the window
	await page.setViewportSize({ width: 900, height: 600 }); await sleep(800);
	await page.keyboard.type('clear; stty size\n'); await waitFor(f, /^\d+ \d+\s*$/m);
	const cols = await f.evaluate(() => term.cols), rows = await f.evaluate(() => term.rows);
	const got = /^(\d+) (\d+)\s*$/m.exec(await screen(f)); if (!got) console.log(JSON.stringify((await screen(f)).trim().slice(-800)));
	ok(got && Number(got[1]) === rows - 1 && Number(got[2]) === cols && cols < 120, `stty size follows the page (shell ${got?.[1]} ${got?.[2]}, page ${rows} rows ${cols} cols; tmux keeps a status row)`);
	// reload: re-attach to the same shell with its screen
	await page.keyboard.type('echo marker-$((40+2))\n'); await waitFor(f, /^marker-42$/m);
	await page.reload(); f = await frameOf(page); await f.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 });
	ok(await waitFor(f, /marker-42/), 'after a reload the same shell is back with its screen');
	ok((await api('GET', '/api/term')).terms.filter((t) => !before.has(t.name)).length === 1, 'reload made no new terminal');
	// a chat's settings → Terminal opens one in that chat's folder
	const s = await api('POST', '/api/sessions', { cwd: DIR });
	ok(Boolean(s.id), 'made a chat to open a terminal from');
	await page.goto(`${BASE}/#/s/${s.id}`); await sleep(800);
	await page.keyboard.press('Control+KeyM'); await page.locator('.setsheet').waitFor({ timeout: 5000 });
	await page.locator('.setsheet button', { hasText: /^Terminal$/ }).click();
	await sleep(400); f = await frameOf(page);
	await f.waitForFunction(() => typeof T !== 'undefined' && T.cid && T.list.length >= 2, null, { timeout: 10000 }).catch(() => {});
	await sleep(300); await page.keyboard.type('pwd\n');
	ok(await waitFor(f, new RegExp(`^${DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm')), `"Terminal" in the chat's settings opens a shell in its folder (${DIR})`);
	ok(await f.locator('.tab').count() >= 2, 'tabs list both terminals');
	// again, now that the frame exists (leaving hides it; 'new' un-hides and starts a third)
	await page.keyboard.press('Control+Backquote'); await sleep(500);
	await page.keyboard.press('Control+KeyM'); await page.locator('.setsheet').waitFor({ timeout: 5000 });
	await page.locator('.setsheet button', { hasText: /^Terminal$/ }).click();
	await f.waitForFunction(() => T.cid && T.list.length >= 3 && !T.away, null, { timeout: 10000 }).catch(() => {});
	await sleep(300); await page.keyboard.type('echo third-$((1+2))\n');
	ok(await waitFor(f, /^third-3$/m) && await f.locator('.tab').count() >= 3, '"Terminal" from a chat with the frame already made opens a third shell and takes keys');

	// ⌃⇧` inside the terminal: a new tab in this tab's folder; the key never reaches the shell (Ben, 2026-11-25)
	const mine = async () => (await api('GET', '/api/term')).terms.filter((t) => !before.has(t.name));
	let n0 = (await mine()).length, cur0 = await f.evaluate(() => T.cur);
	await page.keyboard.type('printf "[%s]\\n" "'); // an open quote: anything the shortcut leaked would land inside it
	await page.keyboard.press('Control+Shift+Backquote');
	await f.waitForFunction((c) => T.cid && T.cur !== c, cur0, { timeout: 10000 }).catch(() => {});
	ok((await mine()).length === n0 + 1 && await page.evaluate(() => location.hash) === '#/term', `⌃⇧\` in the terminal opens a new tab and stays in the terminal (${n0} → ${(await mine()).length})`);
	await sleep(300); await page.keyboard.type('pwd\n');
	ok(await waitFor(f, new RegExp(`^${DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm')), '⌃⇧` new tab starts in the current tab\'s folder');
	await f.locator('.tab', { hasText: /./ }).nth(await f.evaluate((c) => T.list.findIndex((t) => t.name === c), cur0)).click();
	await f.waitForFunction((c) => T.cid && T.cur === c, cur0, { timeout: 8000 }).catch(() => {});
	await sleep(300); await page.keyboard.type('"\n');
	ok(await waitFor(f, /^\[\]$/m), '⌃⇧` sent nothing to the shell it was pressed in (the open quote closed empty)');
	// ⌃⇧` from the chat: the terminal view with a new tab in the open chat's folder
	await page.keyboard.press('Control+Backquote'); await sleep(500);
	ok(await page.evaluate(() => location.hash) === `#/s/${s.id}`, '⌃` (no shift) still goes back to the chat');
	n0 = (await mine()).length; cur0 = await f.evaluate(() => T.cur);
	await page.keyboard.press('Control+Shift+Backquote');
	await f.waitForFunction((c) => T.cid && T.cur !== c && !T.away, cur0, { timeout: 10000 }).catch(() => {});
	ok(await page.evaluate(() => location.hash) === '#/term' && (await mine()).length === n0 + 1, `⌃⇧\` from a chat opens the terminal with a new tab (${n0} → ${(await mine()).length})`);
	await sleep(300); await page.keyboard.type('pwd\n');
	ok(await waitFor(f, new RegExp(`^${DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm')), '⌃⇧` from a chat starts in that chat\'s folder');

	// font size buttons in the header: whole-px steps, the shell is told the new size, kept across a reload
	const fs0 = await f.evaluate(() => term.options.fontSize), cols0 = await f.evaluate(() => term.cols);
	await f.locator('#font-up').click(); await f.locator('#font-up').click(); await sleep(500);
	const fs1 = await f.evaluate(() => term.options.fontSize), cols1 = await f.evaluate(() => term.cols);
	ok(fs1 === Math.floor(fs0) + 2 && cols1 < cols0, `A+ twice: ${fs0} → ${fs1} px, ${cols0} → ${cols1} columns`);
	ok(await f.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')), 'A+ leaves the focus on the terminal');
	await page.keyboard.type('clear; stty size\n'); await waitFor(f, /^\d+ \d+\s*$/m);
	const g1 = /^(\d+) (\d+)\s*$/m.exec(await screen(f));
	ok(g1 && Number(g1[2]) === cols1, `the shell sees the new width (${g1?.[2]} = ${cols1})`);
	await f.locator('#font-down').click(); await sleep(300);
	ok(await f.evaluate(() => term.options.fontSize) === fs1 - 1, 'A− makes the text 1 px smaller');
	ok(await f.evaluate(() => localStorage.getItem('term-font')) === String(fs1 - 1), 'the size is saved for this browser');
	await page.reload(); f = await frameOf(page); await f.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 });
	ok(await f.evaluate(() => term.options.fontSize) === fs1 - 1, `after a reload the terminal keeps ${fs1 - 1} px`);
	await page.screenshot({ path: '/tmp/e2e-terminal-desktop.png' });
	for (let i = 0; i < 40; i++) await f.locator('#font-down').click({ force: true }).catch(() => {});
	ok(await f.evaluate(() => term.options.fontSize) === 8 && await f.locator('#font-down').isDisabled(), 'A− stops at 8 px and greys out');
	await f.evaluate(() => localStorage.removeItem('term-font'));
	await ctx.close();

	// ---------- phone ----------
	const pctx = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
	const pp = await pctx.newPage();
	pp.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await pp.goto(`${BASE}/#/term`);
	const pf = await frameOf(pp); await pf.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 });
	ok(await pf.locator('#keys').isVisible(), 'phone: extra keys row shows');
	await pf.evaluate(() => term.focus());
	await pp.keyboard.type('echo phone-$((5+5))\n');
	ok(await waitFor(pf, /^phone-10$/m), 'phone: typing works');
	await pf.locator('#keys [data-k="ctrl"]').tap(); await pp.keyboard.type('l'); await sleep(500);  // ⌃L clears
	ok(!/phone-10/.test(await screen(pf)), 'phone: sticky Ctrl + L cleared the screen');
	await pf.locator('#keys [data-k="up"]').tap(); await pf.locator('#keys [data-k="tab"]').tap(); await sleep(200); await pp.keyboard.press('Enter');
	ok(await waitFor(pf, /^phone-10$/m), 'phone: ↑ key recalled the last command');
	await pp.screenshot({ path: '/tmp/e2e-terminal-phone.png' });
	// Home-screen app on an iPhone: drawn under the status bar (black-translucent, viewport-fit=cover). The frame's own inset is
	// always 0, so the view around it must keep ☰ / ✕ below the status bar, or they cannot be tapped (Ben, 2026-11-18).
	const cdp = await pctx.newCDPSession(pp);
	await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } }); await sleep(300);
	const off = await pp.evaluate(() => document.querySelector('#termview iframe').getBoundingClientRect().top);
	const tops = await pf.evaluate(() => ['menu', 'close'].map((id) => document.getElementById(id).getBoundingClientRect().top));
	ok(tops.every((t) => t + off >= 59), `phone: ☰ and ✕ sit below a 59 px status bar (${tops.map((t) => Math.round(t + off)).join(', ')})`);
	const keysBottom = await pf.evaluate(() => document.getElementById('keys').getBoundingClientRect().bottom) + off, ih = await pp.evaluate(() => innerHeight);
	ok(keysBottom <= ih - 34, `phone: extra keys stay above a 34 px home indicator (bottom ${Math.round(keysBottom)} of ${ih})`);
	await pf.locator('#close').tap(); await sleep(400);
	ok(await pp.evaluate(() => location.hash) !== '#/term' && await pp.locator('#termview').isHidden(), 'phone: tapping ✕ goes back to the chat');
	await pctx.close();
} finally {
	for (const t of (await api('GET', '/api/term')).terms) if (!before.has(t.name)) await fetch(`${BASE}/api/term/${t.name}`, { method: 'DELETE' });
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
