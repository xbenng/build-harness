// Public view links end to end, on a throwaway instance (never the live one):
//   node app/test/e2e-share.mjs <build base> <share base> <session id with a Bash step>
// The instance must have the session; this test makes its link, turns the global switch on and off, and leaves it OFF.
// Checks: off = 404; the viewer draws messages, tool calls with output, highlighted code, no injected markup; it runs with an
// opaque origin (cannot read build's API); new messages appear by themselves; the switch off and "stop sharing" end it;
// the controls in the chat's settings sheet and App Settings. Shots in /tmp/e2e-share.
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { chromium } from './lib/browser.mjs';
import { mkdirSync } from 'node:fs';
import { openAllSettings } from './lib/settings.mjs';
const pw = { chromium }; // Playwright as lib/browser.mjs finds it (PLAYWRIGHT_DIR, else this checkout's node_modules)
const [BASE, SHARE, ID] = process.argv.slice(2);
if (!ID) { console.error('usage: e2e-share.mjs <build base> <share base> <session id>'); process.exit(2); }
const OUT = '/tmp/e2e-share'; mkdirSync(OUT, { recursive: true });
const exe = SHELL_EXE; // test/lib/chrome-path.mjs (the Playwright cache went on 12-07)
let fails = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 300)); } };

const browser = await pw.chromium.launch({ executablePath: exe });
try {
	await api('PUT', '/api/share', { enabled: false });
	const link = await api('POST', `/api/sessions/${ID}/share`, { on: true, fresh: true });
	const path = new URL(link.url, 'http://x').pathname;
	ok((await fetch(SHARE + path)).status === 404, 'switch off: the link answers 404');
	await api('PUT', '/api/share', { enabled: true });

	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const dialogs = []; page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
	const foreign = []; page.on('request', (r) => { if (!r.url().startsWith(SHARE)) foreign.push(r.url()); });
	const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	await page.goto(SHARE + path);
	await page.waitForSelector('.user', { timeout: 15000 });
	ok(await page.locator('.user').count() >= 1, 'his message is shown');
	ok(await page.locator('.group .gchip').count() >= 1, 'the turn\'s steps fold into a summary chip, as in build');
	ok(/\d+ steps? · |Ran /.test(await page.locator('.group .gchip').first().innerText()), `the chip says what was done (${await page.locator('.group .gchip').first().innerText()})`);
	await page.locator('.group .gchip').first().click();
	const tool = page.locator('.step', { hasText: 'Ran' }).first();
	await tool.locator('.shead').click();
	ok(/hello-share/.test(await tool.innerText()), 'the command output is shown');
	ok(await tool.locator('pre.hl').count() >= 1, 'the command is coloured as shell (build\'s hlPre)');
	ok(await page.locator('.prose pre code .hljs-keyword').count() >= 1, 'code is coloured');
	ok(await page.locator('#log img').count() === 0 && dialogs.length === 0, 'no markup from the transcript ran (no img, no dialog)');
	ok((await page.title()).includes('shared chat'), `title: ${await page.title()}`);
	ok(errors.length === 0, `no page errors on load (${errors.join(' | ')})`);
	ok(foreign.length === 0, `no request to any other host (${foreign.join(' ')})`);
	const origin = await page.evaluate(() => self.origin);
	ok(origin === 'null', `opaque origin (${origin})`);
	const apiRead = await page.evaluate(async (b) => { try { const r = await fetch(b + '/api/sessions'); return r.status; } catch (e) { return 'blocked'; } }, BASE);
	ok(apiRead === 'blocked', `build's API cannot be read from the viewer (${apiRead})`);
	const storage = await page.evaluate(() => { try { localStorage.setItem('x', '1'); return 'allowed'; } catch { return 'blocked'; } });
	ok(storage === 'blocked', 'no storage in the sandbox');
	await page.screenshot({ path: `${OUT}/phone.png`, fullPage: false });

	// live: a new message shows up by itself
	const before = await page.locator('.user').count();
	await api('POST', `/api/sessions/${ID}/messages`, { text: 'Reply with exactly the word: pineapple-live' });
	ok(await until(async () => (await page.locator('.user').count()) > before, 30000), 'his new message appeared without a reload');
	ok(await until(async () => /pineapple-live/i.test(await page.locator('#log .prose').last().innerText().catch(() => '')), 60000), 'the new reply appeared without a reload');
	await page.screenshot({ path: `${OUT}/phone-live.png` });

	// the switch off ends it on the open page
	await api('PUT', '/api/share', { enabled: false });
	ok(await until(async () => (await page.locator('#log .welcome').count()) > 0, 20000), 'switch off: the open page says it is no longer shared');
	ok((await fetch(SHARE + path + '/data')).status === 404, 'switch off: data 404');
	await api('PUT', '/api/share', { enabled: true });
	ok((await fetch(SHARE + path + '/data')).status === 200, 'switch on again: the same link works');
	ok(await until(async () => (await page.locator('.user').count()) > 0 && (await page.locator('#log .welcome').count()) === 0, 45000), 'switch on again: the open page comes back by itself');
	await api('POST', `/api/sessions/${ID}/share`, { on: false });
	ok((await fetch(SHARE + path + '/data')).status === 404, 'stop sharing: 404 even with the switch on');
	await ctx.close();

	// suggestions: off = no box and the POST is refused; on = the viewer sends one, build shows a card, he edits and sends it
	const L2 = await api('POST', `/api/sessions/${ID}/share`, { on: true });
	const p2 = new URL(L2.url, 'http://x').pathname;
	const refused = await fetch(SHARE + p2 + '/suggest', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ text: 'x' }) });
	ok(refused.status === 404, `suggestions off: a POST is refused (${refused.status})`);
	await api('POST', `/api/sessions/${ID}/share`, { suggest: true });
	const vctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	const viewer = await vctx.newPage();
	await viewer.goto(SHARE + p2);
	await viewer.waitForSelector('#sform:not([hidden])', { timeout: 15000 });
	ok(true, 'suggestions on: the viewer shows the suggestion box');
	await viewer.fill('#stext', 'Please also print the date');
	await viewer.fill('#sname', 'Alex');
	await viewer.click('#ssend');
	ok(await until(async () => /Waiting for approval/.test(await viewer.locator('#smine').innerText().catch(() => '')), 8000), 'the viewer shows its suggestion as waiting');
	await viewer.screenshot({ path: `${OUT}/viewer-suggest.png` });
	const d0 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	const app0 = await d0.newPage();
	await app0.goto(`${BASE}/#/s/${ID}`);
	await app0.waitForSelector('#suggests .sugg', { timeout: 15000 });
	ok(/Alex/.test(await app0.locator('#suggests .sugg').innerText()), 'build shows the suggestion with its name above the message box');
	await app0.screenshot({ path: `${OUT}/build-suggest.png` });
	await app0.locator('#suggests .sugg button', { hasText: 'Edit' }).click();
	await app0.locator('#suggests .sugg textarea').fill('Reply with exactly the word: mango-approved');
	await app0.locator('#suggests .sugg button', { hasText: 'Send' }).click();
	ok(await until(async () => (await app0.locator('#suggests .sugg').count()) === 0, 8000), 'Send clears the card');
	ok(await until(async () => /Sent to Claude/.test(await viewer.locator('#smine').innerText().catch(() => '')), 20000), 'the viewer sees it was sent');
	ok(await until(async () => /mango-approved/.test(await viewer.locator('#log .user').last().innerText().catch(() => '')), 30000), 'his edited text (not the suggestion) went in as his message');
	await viewer.fill('#stext', 'something to dismiss');
	await viewer.click('#ssend');
	await app0.waitForSelector('#suggests .sugg', { timeout: 15000 });
	await app0.locator('#suggests .sugg button', { hasText: 'Dismiss' }).click();
	ok(await until(async () => /Not sent/.test(await viewer.locator('#smine').innerText().catch(() => '')), 20000), 'a dismissed one shows as not sent');
	await viewer.screenshot({ path: `${OUT}/viewer-after.png` });
	// a stranger's /command never runs as his unless he edits it himself
	const sl = await (await fetch(SHARE + p2 + '/suggest', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ text: '/compact' }) })).json();
	const r409 = await fetch(`${BASE}/api/sessions/${ID}/suggestions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: sl.id, action: 'send' }) });
	ok(r409.status === 409, `an unedited "/command" suggestion is refused (${r409.status})`);
	const hid = await fetch(SHARE + p2 + '/suggest', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ text: 'hi\u202eevil' }) });
	ok(hid.status === 400, `hidden characters refused (${hid.status})`);
	await api('POST', `/api/sessions/${ID}/suggestions`, { action: 'dismiss-all' });
	await api('POST', `/api/sessions/${ID}/share`, { suggest: false });
	ok(await until(async () => await viewer.locator('#sform').isHidden(), 20000), 'suggestions off again: the box goes away');
	await vctx.close(); await d0.close();
	await api('POST', `/api/sessions/${ID}/share`, { on: false });

	// the controls, desktop
	const d = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	const app = await d.newPage();
	await app.goto(`${BASE}/#/s/${ID}`);
	await app.waitForSelector('#titlebox', { timeout: 15000 });
	await app.waitForTimeout(800);
	await app.click('#titlebox');
	await app.waitForSelector('#share-link', { timeout: 8000 }); // its own row (js/share-sheet.js), opened with a tap
	await app.click('#share-link');
	await app.click('#share-make');
	await app.waitForSelector('#share-url', { timeout: 8000 });
	const shown = await app.inputValue('#share-url');
	ok(/\/s\/[0-9a-f]{32}$/.test(shown), `the sheet shows the link (${shown})`);
	ok((await fetch(SHARE + new URL(shown, 'http://x').pathname + '/data')).status === 200, 'that link opens');
	await app.screenshot({ path: `${OUT}/sheet.png` });
	await app.click('#share-stop'); await app.click('#confirm-ok');
	await app.waitForSelector('#share-make', { timeout: 8000 });
	ok((await fetch(SHARE + new URL(shown, 'http://x').pathname + '/data')).status === 404, 'Stop sharing in the sheet ends it');
	await app.keyboard.press('Escape');
	await api('POST', `/api/sessions/${ID}/share`, { on: true });
	await app.click('#open-settings'); await app.waitForSelector('#app-settings'); await openAllSettings(app);
	await app.waitForSelector('#share-settings .optc', { timeout: 8000 });
	ok(await app.locator('#share-settings .opt').count() === 1, 'App Settings lists the shared chat');
	await app.locator('#share-settings .optc', { hasText: 'Off' }).first().click();
	ok(await until(async () => (await api('GET', '/api/share')).enabled === false, 5000), 'App Settings: Off turns the switch off');
	await app.locator('#share-settings').scrollIntoViewIfNeeded();
	await app.screenshot({ path: `${OUT}/settings.png` });
	await d.close();
} finally {
	await api('PUT', '/api/share', { enabled: false }).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
