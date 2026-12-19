// node test/e2e-files-following.mjs <base> <instance dir> — the files pane lists the chats a chat follows (Ben, 2026-11-30, task
// board: "each chat should list followed chats in side explorer"). Against a THROWAWAY instance (app/test/instance.sh start): it
// makes four empty chats over the instance's control socket ($D/ctl.sock), has A follow B and C (on) and D (offered, off), then
// checks in a browser at 1300 and 390 px: A's pane has a Following section with B and C only, a row opens the chat (the pane stays
// open on a wide screen, closes on a phone), ✕ stops following; a chat that follows nothing has no section. Shots go to /tmp/files-following-*.png.
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? path.join(process.env.PLAYWRIGHT_DIR, 'playwright') : 'playwright');
const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: node test/e2e-files-following.mjs <base> <instance dir>'); process.exitCode = 2; throw new Error('usage'); }
const SOCK = path.join(D, 'ctl.sock');
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const ctl = (method, p, body) => new Promise((resolve, reject) => {
	const req = http.request({ socketPath: SOCK, path: p, method, headers: { 'content-type': 'application/json' } }, (res) => {
		let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { try { const j = JSON.parse(s); res.statusCode < 300 ? resolve(j) : reject(new Error(`${method} ${p}: ${res.statusCode} ${j.error || s}`)); } catch (e) { reject(e); } });
	});
	req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
});
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json(); };

const cwd = path.join(D, 'scratch');
const ids = [];
for (let i = 0; i < 4; i++) ids.push((await ctl('POST', '/api/sessions', { cwd })).id);
const [a, b, c, e] = ids;
const fb = await ctl('POST', '/api/follows', { from: a, target: b, tool: 'new_chat', title: 'Beta work', follow: true });
const fc = await ctl('POST', '/api/follows', { from: a, target: c, tool: 'dispatch', title: 'Gamma work', follow: true });
const fe = await ctl('POST', '/api/follows', { from: a, target: e, tool: 'send_message', title: 'Epsilon work', follow: false });
// a dispatched card not picked up yet: a record with a card and no chat
const fk = await ctl('POST', '/api/follows', { from: a, card: 'abcd1234', tool: 'dispatch', title: 'Kappa card', follow: true });
check('follow records made (three on, one off)', fb.on === true && fc.on === true && fk.on === true && fe.on === false, JSON.stringify([fb.on, fc.on, fk.on, fe.on]));

const browser = await chromium.launch({ executablePath: exe });
try {
	for (const [label, vp] of [['desktop', { width: 1300, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
		const ctx = await browser.newContext({ viewport: vp, hasTouch: label === 'phone', isMobile: label === 'phone' });
		const page = await ctx.newPage();
		const errs = []; page.on('pageerror', (x) => errs.push(String(x)));
		await page.goto(`${BASE}/#/s/${a}`);
		await page.waitForFunction((id) => window.location.hash.includes(id) && document.querySelector('#files'), a, { timeout: 15000 });
		await page.waitForTimeout(800);
		if (await page.locator('#files').isVisible()) await page.click('#files'); else await page.keyboard.press('Control+e'); // a phone header has no folder button (swipe left / ⌃E)
		const sec = page.locator('.fsec[data-sec="follows"]');
		await sec.waitFor({ timeout: 8000 }).catch(() => {});
		const rows = await sec.locator('.ffollow').evaluateAll((els) => els.map((x) => ({ chat: x.dataset.chat, text: x.textContent, href: x.getAttribute('href') })));
		// the desktop pass stops following C, so the phone pass sees B alone
		const want = label === 'desktop' ? [b, c] : [b];
		const chatRows = rows.filter((r) => r.chat);
		check(`${label}: Following section lists the followed chats (${want.length})`, chatRows.length === want.length && want.every((id) => rows.some((r) => r.chat === id)), JSON.stringify(rows.map((r) => r.text)));
		check(`${label}: the offered-but-off chat is not listed`, !rows.some((r) => r.chat === e));
		check(`${label}: rows link the chat`, chatRows.every((r) => r.href === '/#/s/' + r.chat));
		check(`${label}: the section sits under Pinned`, await page.evaluate(() => { const p = document.querySelector('.fsec.fpins'), f = document.querySelector('.fsec[data-sec="follows"]'); return Boolean(p && f && p.nextElementSibling === f); }));
		await page.screenshot({ path: `/tmp/files-following-${label}.png` });
		const card = sec.locator('.ffollow:not([data-chat])');
		check(`${label}: the card with no chat yet is listed, waiting, without a link`, await card.count() === 1 && /Kappa card/.test(await card.textContent()) && !(await card.getAttribute('href')));
		if (label === 'desktop') {
			// the pane's arrow keys get past the card row (it can take focus)
			await card.focus();
			check('desktop: the card row takes focus (arrow keys get past it)', await card.evaluate((x) => document.activeElement === x));
			// right-click: no pane menu for these rows (the browser's own instead)
			const prevented = await sec.locator(`.ffollow[data-chat="${b}"]`).evaluate((x) => { const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }); x.dispatchEvent(ev); return ev.defaultPrevented; });
			await page.waitForTimeout(300);
			check('desktop: right-click on a row leaves the browser menu alone (no pane menu)', !prevented);
			// ✕ stops following C
			await sec.locator(`.ffollow[data-chat="${c}"]`).hover();
			await sec.locator(`.ffollow[data-chat="${c}"] .fstop`).click();
			await page.waitForFunction((id) => !document.querySelector(`.fsec[data-sec="follows"] .ffollow[data-chat="${id}"]`), c, { timeout: 5000 }).catch(() => {});
			check('desktop: ✕ removes the row', await sec.locator(`.ffollow[data-chat="${c}"]`).count() === 0);
			const list = (await api('GET', `/api/follows?watcher=${a}`)).follows;
			check('desktop: ✕ stopped the follow on the server', list.find((r) => r.id === fc.id)?.ended === 'stopped');
			// the filter narrows it
			await page.fill('.ffilter', 'zzz-nothing');
			check('desktop: the filter hides a row that does not match', await sec.locator(`.ffollow[data-chat="${b}"]`).isHidden());
			await page.fill('.ffilter', '');
		}
		// a row opens the chat in place
		await sec.locator(`.ffollow[data-chat="${b}"]`).click();
		await page.waitForFunction((id) => window.location.hash.includes(id), b, { timeout: 5000 }).catch(() => {});
		check(`${label}: a row opens its chat`, (await page.evaluate(() => window.location.hash)).includes(b));
		await page.waitForTimeout(600);
		const paneOpen = await page.evaluate(() => { const v = document.querySelector('#viewer, .viewer'); return Boolean(v && !v.hidden && v.querySelector('.vfiles')); });
		if (label === 'phone') check('phone: the pane closes on the way', !paneOpen);
		else check('desktop: the pane stays open on B, which follows nothing: no Following section', paneOpen && await page.locator('.fsec[data-sec="follows"]').count() === 0);
		check(`${label}: no page errors`, !errs.length, errs.join(' | '));
		await ctx.close();
	}
} finally { await browser.close(); }
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
