// Tools & connectors sheet (lib/tools.mjs, js/tools-sheet.js): App Settings summary, the sheet per profile, Check now, the
// switches writing settings.json, a change from elsewhere repainting the open sheet, arrow keys, no secret on the page; since
// 2026-12-05 the tool-schema cost, the tools drawer, health and the Blocked group.
// Needs a throwaway instance with stand-in profiles and TOOLS_WRITE=1 (never the real ~/.claude*):
//   ACCOUNTS="alpha:$D/p1,beta:$D/p2" with $D/p1/.claude.json holding servers "echo-ok" (node test/fixtures-tools-echo.mjs),
//   "broken" (a command that does not exist, args/env carrying SECRETVALUE) and "remote" (an http URL), $D/p2 one server "sp".
// node app/test/e2e-tools.mjs <base> <D> [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import { openAllSettings } from './lib/settings.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3987', D = process.argv[3], OUT = process.argv[4] || '/tmp/e2e-tools';
if (!D) { console.error('usage: e2e-tools.mjs <base> <D> [outdir]'); process.exit(2); }
const EXE = process.env.CHROME || SHELL_EXE;
fs.mkdirSync(OUT, { recursive: true });
const SETTINGS = `${D}/p1/settings.json`;
const denies = () => (JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).deniedMcpServers || []).map((r) => r.serverName);
const put = (b) => fetch(BASE + '/api/tools', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const browser = await chromium.launch({ executablePath: EXE });
const errs = [];
let failed = 0; const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) failed++; };
for (const [label, vp] of [['desktop', { width: 1400, height: 900 }], ['phone', { width: 390, height: 844, isMobile: true, hasTouch: true }]]) {
	await put({ account: 'alpha', kind: 'server', id: 'broken', enabled: true }); await put({ account: 'alpha', kind: 'server', id: 'echo-ok', enabled: true });
	const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch, deviceScaleFactor: 2 });
	page.on('pageerror', (e) => errs.push(`${label}: ${e.message}`));
	await page.goto(BASE + '/'); await page.waitForSelector('#open-settings', { state: 'attached' });
	{ const bb = await page.locator('#open-settings').boundingBox(); if (!bb || bb.x < 0 || bb.x + bb.width > vp.width) { await page.locator('#menu').click(); await page.waitForTimeout(400); } }
	await page.locator('#open-settings').click();
	await page.waitForSelector('#app-settings'); await openAllSettings(page);
	await page.waitForSelector('#tools-summary .acct');
	ok(await page.locator('#tools-summary .acct').count() === 2, `${label}: summary has a row per profile`);
	ok(/3 MCP servers/.test(await page.locator('#tools-summary').textContent()), `${label}: summary counts alpha's servers`);
	ok(!/null/.test(await page.locator('#spare-logins').textContent()), `${label}: no stray "null" under Spare logins`);
	await page.locator('#tools-summary .acct').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/${label}-summary.png` });
	await page.locator('#tools-summary .acct').first().getByRole('button', { name: 'Manage' }).click();
	await page.waitForSelector('#tools-sheet .tsrow');
	const row = (name) => page.locator('#tools-sheet .tsrow:not(.tsblk)', { has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
	ok(await row('echo-ok').count() === 1 && await row('broken').count() === 1 && await row('remote').count() === 1, `${label}: alpha's three servers listed`);
	ok(await row('Gmail').count() === 1, `${label}: the ever-connected connector is listed`);
	ok(!(await page.content()).includes('SECRETVALUE'), `${label}: no secret value on the page`);
	// Check now: a real probe of the stand-in profile
	await page.locator('#tools-sheet').getByRole('button', { name: 'Check now' }).click();
	ok(await until(async () => /connected · 1 tool/.test(await row('echo-ok').textContent()), 30000), `${label}: Check now shows echo-ok connected with its tool`);
	ok(/failed/.test(await row('broken').textContent()) && /ENOENT|no such file/i.test(await row('broken').textContent()), `${label}: broken shows failed with its error`);
	ok(await row('broken').locator('.tsdot.bad').count() === 1, `${label}: a failed server has the coral dot`);
	await page.screenshot({ path: `${OUT}/${label}-sheet.png`, fullPage: false });
	ok(!/null/.test(await page.locator('#tools-sheet').textContent()), `${label}: no stray "null" in the sheet`);
	ok(await until(async () => (await page.locator('#tools-sheet').getByRole('button', { name: 'Check now' }).count()) === 1), `${label}: the Check now button comes back after the check`);
	// insight (2026-12-05, stage 1): tool-schema cost, the tools drawer, health, the Blocked group
	ok(await until(async () => /tokens in full/.test(await row('echo-ok').textContent())), `${label}: echo-ok shows its tool-schema cost`);
	ok(/tokens in full/.test(await page.locator('#tools-sheet .tsnote').allTextContents().then((x) => x.join(' '))), `${label}: the profile's total schema cost is shown`);
	await row('echo-ok').locator('.tsmore').click();
	ok(await until(async () => await row('echo-ok').locator('.tstool code', { hasText: /^echo$/ }).count() === 1), `${label}: its tools drawer lists the echo tool`);
	await page.screenshot({ path: `${OUT}/${label}-tools.png` });
	ok(await until(async () => /failed in \d+ of the last \d+ start/.test(await row('broken').textContent())), `${label}: broken's health counts its failed starts`);
	const blk = page.locator('#tools-sheet .tsblk', { has: page.locator('b', { hasText: /^old-one$/ }) });
	ok(await blk.count() === 1 && /matches nothing listed here/.test(await blk.textContent()), `${label}: Blocked lists the hand-made rule`);
	{ const r = await fetch(BASE + '/api/tools/list?account=alpha&id=echo-ok').then((x) => x.json()); ok(r.tools?.[0]?.n === 'echo', `${label}: /api/tools/list returns the server's tools`); }
	// switch off from the page → settings.json; and back on
	const sw = (name) => row(name).locator('.tsw');
	await sw('broken').click();
	ok(await until(() => denies().includes('broken')), `${label}: switching off writes deniedMcpServers`);
	ok(await until(async () => (await sw('broken').getAttribute('aria-checked')) === 'false'), `${label}: its switch shows off`);
	ok(await until(async () => /turned off here/.test(await row('broken').textContent())), `${label}: row says it was turned off here`);
	ok(await until(async () => await page.locator('#toast').isVisible() && /broken off for alpha/.test(await page.locator('#toast').textContent())), `${label}: a toast says what changed`);
	ok(denies().includes('old-one'), `${label}: an entry the page did not make is kept`);
	await page.screenshot({ path: `${OUT}/${label}-off.png` });
	await sw('broken').click();
	ok(await until(() => !denies().includes('broken')), `${label}: switching on removes it again`);
	// a change made elsewhere repaints the open sheet (feed {t:'tools'})
	await put({ account: 'alpha', kind: 'server', id: 'echo-ok', enabled: false });
	ok(await until(async () => (await sw('echo-ok').getAttribute('aria-checked')) === 'false'), `${label}: a change from elsewhere repaints the sheet`);
	await put({ account: 'alpha', kind: 'server', id: 'echo-ok', enabled: true });
	ok(await until(async () => (await sw('echo-ok').getAttribute('aria-checked')) === 'true'), `${label}: and back`);
	ok(await row('echo-ok').locator('.tstools:not([hidden]) .tstool').count() === 1, `${label}: the open tools drawer stays open over repaints`);
	if (label === 'desktop') {
		await sw('echo-ok').focus(); await page.keyboard.press('ArrowDown');
		ok(await page.evaluate(() => document.activeElement?.closest('.tsrow')?.querySelector('b')?.textContent) === 'broken', `${label}: ↓ moves to the next switch`);
		await page.keyboard.press('Space');
		ok(await until(() => denies().includes('broken')), `${label}: Space toggles the focused switch`);
		ok(await until(async () => (await page.evaluate(() => document.activeElement?.closest('.tsrow')?.querySelector('b')?.textContent)) === 'broken'), `${label}: focus stays on it after the repaint`);
		await page.keyboard.press('Space'); await until(() => !denies().includes('broken'));
	}
	// the other profile's tab
	await page.locator('#tools-sheet .tstab', { hasText: 'beta' }).click();
	ok(await until(async () => await row('sp').count() === 1), `${label}: beta's tab lists its server`);
	await page.screenshot({ path: `${OUT}/${label}-beta.png` });
	await page.close();
}
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
await browser.close(); process.exit(failed ? 1 : 0);
