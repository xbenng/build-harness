// node test/e2e-pins.mjs <base> <scratch dir> — pins inside a chat (2026-11-24): files, links, attached pictures and messages,
// pinned from the files pane, the viewer's header (and ⌃⇧P), a reply's pin button and his message's sheet; the Pinned box at the
// top of the files pane; jumping to a pinned message that is not drawn yet; a phone's long press menu. Against a THROWAWAY
// instance started with PROJECTS_DIR=<scratch dir> RESTRICT_CWD=<scratch dir> (app/test/instance.sh start PROJECTS_DIR=$X RESTRICT_CWD=$X).
// It writes its own conversation under ~/.claude/projects/<scratch>-work/ (instance.sh stop / cleanup.mjs removes it).
// Shots: /tmp/pins-*.png.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.argv[2], D = process.argv[3] && fs.realpathSync(process.argv[3]);
if (!BASE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-pins.mjs <base> <scratch dir under /tmp>'); process.exit(2); }
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };

/* ----- the fixture: a first exchange far up (not drawn at first), filler, then a reply that links files, a page and a picture ----- */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGP8z8DAwMDAxMDAwMBAGAMAQwgBD3vJ3bQAAAAASUVORK5CYII=';
const cwd = path.join(D, 'work'), SID = randomUUID();
fs.mkdirSync(cwd, { recursive: true });
fs.writeFileSync(path.join(cwd, 'plan.md'), '# Plan\n\nretry once\n');
fs.writeFileSync(path.join(cwd, 'notes.txt'), 'notes\n');
fs.writeFileSync(path.join(cwd, 'pic.png'), Buffer.from(PNG, 'base64'));
const lines = []; let parent = null, t = Date.now() - 3_600_000;
const add = (type, message) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString() })); parent = uuid; return uuid; };
const FIRST = add('user', { role: 'user', content: [{ type: 'text', text: 'FIRSTMSG where is the retry logic?' }] });
add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'It is in the meeting service.' }] });
for (let i = 0; i < 130; i++) {
	add('user', { role: 'user', content: [{ type: 'text', text: `filler question ${i}` }] });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `filler answer ${i}` }] });
}
add('user', { role: 'user', content: [{ type: 'text', text: 'LASTQ show me the files' }] });
const LAST = add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: [
	'LASTREPLY Here they are.', '',
	`- the plan: [plan.md](${cwd}/plan.md)`,
	`- notes: \`${cwd}/notes.txt\``,
	`- the picture: [pic.png](${cwd}/pic.png)`,
	'- the docs: [Audio guide](https://example.org/audio)',
].join('\n') }] });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, SID + '.jsonl'), lines.join('\n') + '\n');
console.log('session', SID);

const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const pinsNow = async () => (await api('GET', `/api/sessions/${SID}`)).data?.status?.pins || (await api('GET', `/api/sessions/${SID}`)).data?.pins || [];

/* ----- the route by itself ----- */
{
	for (let i = 0; i < 40 && (await api('GET', `/api/sessions/${SID}`)).status !== 200; i++) await new Promise((r) => setTimeout(r, 500)); // the chat list is cached a few seconds
	const bad = await api('PATCH', `/api/sessions/${SID}`, { pin: { kind: 'link', ref: 'javascript:alert(1)' } });
	check('route: a javascript: link is refused', bad.status === 400, JSON.stringify(bad));
	const ok = await api('PATCH', `/api/sessions/${SID}`, { pin: { kind: 'file', ref: `${cwd}/notes.txt` } });
	check('route: pinning answers with status.pins', ok.status === 200 && ok.data.status?.pins?.[0]?.ref === `${cwd}/notes.txt`, JSON.stringify(ok.data.status?.pins));
	const off = await api('PATCH', `/api/sessions/${SID}`, { pin: { kind: 'file', ref: `${cwd}/notes.txt`, on: false } });
	check('route: unpinning empties it', off.data.status?.pins?.length === 0);
}

const browser = await chromium.launch({ executablePath: exe });
try {
	/* ----- desktop ----- */
	const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
	await ctx.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	const page = await ctx.newPage();
	const errs = []; page.on('pageerror', (e) => errs.push(e.message));
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForSelector('.prose.reply:has-text("LASTREPLY")', { timeout: 20000 });
	await page.waitForTimeout(600);
	check('the first message is not drawn at first (lazy history)', !(await page.$('.user:has-text("FIRSTMSG")')));
	await page.keyboard.press('Control+e');
	await page.waitForSelector('.vfiles .fpins', { timeout: 5000 });
	check('files pane: a Pinned box comes first', await page.$eval('.vfiles .fchat > .fsec:first-child', (e) => e.classList.contains('fpins')));
	check('files pane: empty Pinned box says how to pin', /Nothing pinned/.test(await page.textContent('.fpins')));
	// pin a file from its row
	const row = page.locator('.vfiles .fsec[data-sec="files"] .frow', { hasText: 'plan.md' }).first();
	await row.hover(); await row.locator('.fpin').click();
	await page.waitForTimeout(500);
	check('row pin: plan.md is in the Pinned box', await page.locator('.fpins .frow', { hasText: 'plan.md' }).count() === 1);
	check('row pin: saved on the server', (await pinsNow()).some((p) => p.kind === 'file' && p.ref === `${cwd}/plan.md`));
	// a link, with its text kept as the label
	const link = page.locator('.vfiles .fsec[data-sec="links"] .flink').first();
	await link.hover(); await link.locator('.fpin').click(); await page.waitForTimeout(500);
	const lp = (await pinsNow()).find((p) => p.kind === 'link');
	check('link pin: kept with its text', lp?.ref === 'https://example.org/audio' && lp?.label === 'Audio guide', JSON.stringify(lp));
	check('link pin: shown in the Pinned box', await page.locator('.fpins .flink').count() === 1);
	// the picture as a tile
	const tile = page.locator('.vfiles .fsec[data-sec="media"] .ftile').first();
	await tile.hover(); await tile.locator('.fpin').click(); await page.waitForTimeout(500);
	check('media pin: the picture is a tile in the Pinned box', await page.locator('.fpins .fgrid .ftile').count() === 1);
	// Undo in the toast
	await page.click('#toast button'); await page.waitForTimeout(500);
	check('undo: the picture is unpinned again', !(await pinsNow()).some((p) => p.ref === `${cwd}/pic.png`) && await page.locator('.fpins .fgrid .ftile').count() === 0);
	// P on a focused row
	await page.locator('.vfiles .fsec[data-sec="files"] .frow', { hasText: 'notes.txt' }).first().focus();
	await page.keyboard.press('p'); await page.waitForTimeout(500);
	check('P on a focused row pins it', (await pinsNow()).some((p) => p.ref === `${cwd}/notes.txt`));
	// the viewer's header
	await page.locator('.fpins .frow', { hasText: 'plan.md' }).click();
	await page.waitForSelector('.view-head .vpin', { timeout: 5000 });
	check('viewer: the header pin shows it is pinned', await page.$eval('.view-head .vpin', (b) => b.classList.contains('on')));
	await page.click('.view-head .vpin'); await page.waitForTimeout(500);
	check('viewer: the header pin unpins', !(await pinsNow()).some((p) => p.ref === `${cwd}/plan.md`) && !(await page.$eval('.view-head .vpin', (b) => b.classList.contains('on'))));
	await page.keyboard.press('Control+Shift+P'); await page.waitForTimeout(500);
	check('viewer: ⌃⇧P pins it again', (await pinsNow()).some((p) => p.ref === `${cwd}/plan.md`) && await page.$eval('.view-head .vpin', (b) => b.classList.contains('on')));
	await page.click('.view-head .vbtn[aria-label="Back"]'); await page.waitForSelector('.vfiles .fpins');
	// a reply's pin button
	const reply = page.locator('.prose.reply', { hasText: 'LASTREPLY' });
	await reply.hover(); await reply.locator('.mpin').click(); await page.waitForTimeout(500);
	const mp = (await pinsNow()).find((p) => p.kind === 'msg');
	check('reply pin: saved as uuid:block with its first words', mp?.ref === `${LAST}:0` && /^LASTREPLY Here they are\. the plan: plan\.md notes/.test(mp?.label || '') && !/Loading|preview/.test(mp?.label || '') && mp?.who === 'claude', JSON.stringify(mp));
	check('reply pin: the reply is marked', await reply.evaluate((e) => e.classList.contains('pinnedmsg')));
	check('reply pin: listed first in the Pinned box', /LASTREPLY/.test(await page.locator('.fpins .fmsg').first().textContent()));
	await page.screenshot({ path: '/tmp/pins-desktop.png' });
	// his first message, far up: pinned from elsewhere (another browser), then reached from the pane
	await api('PATCH', `/api/sessions/${SID}`, { pin: { kind: 'msg', ref: FIRST, who: 'user', label: 'FIRSTMSG where is the retry logic?' } });
	await page.waitForSelector('.fpins .fmsg:has-text("FIRSTMSG")', { timeout: 5000 }).catch(() => {});
	check('another browser\'s pin arrives live', await page.locator('.fpins .fmsg', { hasText: 'FIRSTMSG' }).count() === 1);
	await page.locator('.fpins .fmsg', { hasText: 'FIRSTMSG' }).click({ position: { x: 20, y: 10 } });
	await page.waitForSelector('.user.pinnedmsg:has-text("FIRSTMSG")', { timeout: 20000 }).catch(() => {});
	await page.waitForTimeout(900);
	const vis = await page.evaluate(() => { const u = [...document.querySelectorAll('.user')].find((x) => x.textContent.includes('FIRSTMSG')); if (!u) return null; const r = u.getBoundingClientRect(), l = document.getElementById('log').getBoundingClientRect(); return { inView: r.bottom > l.top && r.top < l.bottom, marked: u.classList.contains('pinnedmsg') }; });
	check('jump: the undrawn first message is loaded, marked and scrolled into view', vis?.inView && vis?.marked, JSON.stringify(vis));
	// his message's sheet
	await page.locator('.user .bubble', { hasText: 'FIRSTMSG' }).click({ button: 'right' });
	await page.waitForSelector('#sheet:not([hidden])');
	check('message sheet: offers Unpin message', /Unpin message/.test(await page.textContent('#sheet')));
	await page.locator('#sheet .opt', { hasText: 'Unpin message' }).click().catch(async () => { await page.locator('#sheet :text("Unpin message")').click(); });
	await page.waitForTimeout(500);
	check('message sheet: unpinned', !(await pinsNow()).some((p) => p.ref === FIRST) && !(await page.$('.user.pinnedmsg:has-text("FIRSTMSG")')));
	// after a reload everything comes back from the server
	await page.reload(); await page.waitForSelector('.prose.reply:has-text("LASTREPLY")', { timeout: 20000 }); await page.waitForTimeout(800);
	check('reload: the pinned reply is still marked', await page.locator('.prose.reply.pinnedmsg', { hasText: 'LASTREPLY' }).count() === 1);
	await page.keyboard.press('Control+e'); await page.waitForSelector('.vfiles .fpins');
	const kinds = await page.$$eval('.fpins .frow', (rs) => rs.map((r) => r.classList.contains('fmsg') ? 'msg' : r.classList.contains('flink') ? 'link' : 'file'));
	check('reload: the Pinned box lists message, then files/links', kinds[0] === 'msg' && kinds.includes('link') && kinds.filter((k) => k === 'file').length === 2, kinds.join(','));
	// the filter looks through pins too
	await page.fill('.ffilter', 'example.org'); await page.waitForTimeout(200);
	check('filter: finds the pinned link', await page.locator('.fpins .flink:not([hidden])').count() === 1 && await page.locator('.fpins .frow:not(.flink):not([hidden])').count() === 0);
	await page.fill('.ffilter', '');
	check('desktop: no page errors', !errs.length, errs.join(' | '));
	await ctx.close();

	/* ----- phone ----- */
	const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
	await pctx.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	const ph = await pctx.newPage();
	const perrs = []; ph.on('pageerror', (e) => perrs.push(e.message));
	await ph.goto(`${BASE}/#/s/${SID}`);
	await ph.waitForSelector('.prose.reply:has-text("LASTREPLY")', { timeout: 20000 }); await ph.waitForTimeout(800);
	check('phone: the reply pin is visible on a pinned reply', await ph.$eval('.prose.reply.pinnedmsg .mpin', (b) => getComputedStyle(b).opacity === '1'));
	await ph.click('#titlebox'); await ph.click('#sheet button:text-is("Files")'); // a phone's top bar has no Files icon: the chat's sheet has it (2026-11-30)
	await ph.waitForSelector('.vfiles .fpins');
	// 2026-11-30: a transcript pill's bare `.fchat` rule made this wrapper an inline-flex pill, so the four sections sat side by side
	const stack = await ph.evaluate(() => {
		const w = document.querySelector('.vfiles .fchat'), r = w.getBoundingClientRect(), secs = [...w.querySelectorAll(':scope > .fsec')].map((s) => s.getBoundingClientRect());
		return { display: getComputedStyle(w).display, n: secs.length, full: secs.every((s) => s.width >= r.width - 2), down: secs.every((s, i) => !i || s.top >= secs[i - 1].bottom - 1) };
	});
	check('phone: the Pinned, In this chat, Links and Media sections stack full width', stack.display === 'block' && stack.n === 4 && stack.full && stack.down, JSON.stringify(stack));
	check('phone: unpinned rows show no pin', await ph.$$eval('.vfiles .fsec[data-sec="files"] .fpin:not(.on)', (bs) => bs.every((b) => getComputedStyle(b).display === 'none')));
	// long press a row → the menu → Pin
	const cdp = await pctx.newCDPSession(ph);
	const target = ph.locator('.vfiles .fsec[data-sec="media"] .ftile').first();
	await target.scrollIntoViewIfNeeded();
	const bb = await target.boundingBox();
	const pt = [{ x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 }];
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
	await ph.waitForTimeout(750);
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await ph.waitForTimeout(300);
	const sheetOpen = await ph.$('#sheet:not([hidden])');
	check('phone: a long press opens the menu', Boolean(sheetOpen));
	check('phone: the viewer did not also open the picture', await ph.evaluate(() => document.querySelector('.view-body')?.classList.contains('vfiles')));
	await ph.screenshot({ path: '/tmp/pins-phone-menu.png' });
	if (sheetOpen) { await ph.locator('#sheet .optc', { hasText: 'Pin to this chat' }).click(); await ph.waitForTimeout(600); }
	check('phone: pinned from the menu', (await pinsNow()).some((p) => p.ref === `${cwd}/pic.png`) && await ph.locator('.fpins .ftile').count() === 1);
	await ph.screenshot({ path: '/tmp/pins-phone.png' });
	// a pinned message from the phone's pane closes the pane and shows it
	await ph.locator('.fpins .fmsg').first().click(); await ph.waitForTimeout(900);
	check('phone: a pinned message closes the pane and is on screen', await ph.evaluate(() => document.getElementById('viewer')?.hidden && (() => { const r = document.querySelector('.prose.reply.pinnedmsg').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })()));
	check('phone: no page errors', !perrs.length, perrs.join(' | '));
	await pctx.close();
} finally { await browser.close(); }
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
