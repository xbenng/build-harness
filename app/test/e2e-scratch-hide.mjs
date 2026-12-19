// Scratch chats hidden unless pinned (2026-11-18): the shared setting, the "N scratch hidden" label and its show/hide button.
// node app/test/e2e-scratch-hide.mjs <throwaway base> <its scratch dir>
// Writes three short transcripts in the scratch folder (cleanup.mjs removes them with the instance) and pins one.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [BASE, SCR] = process.argv.slice(2);
if (!BASE || !SCR) { console.error('usage: e2e-scratch-hide.mjs <base> <scratch dir>'); process.exit(2); }
const exe = SHELL_EXE;
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };

const cwd = fs.realpathSync(SCR), proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
const ids = ['alpha', 'beta', 'gamma'].map((word, k) => {
	const id = randomUUID(); let parent = null, t = Date.now() - 60_000 * (k + 1); const lines = [];
	const add = (type, message) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString() })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: `scratchtest ${word}` }] });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `ok ${word}` }] });
	fs.writeFileSync(path.join(proj, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
});
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
await new Promise((r) => setTimeout(r, 4500)); // the server's list cache
const list = (await api('GET', '/api/sessions')).sessions || [];
const mine = list.filter((s) => ids.includes(s.id));
check('the three transcripts are listed as Scratch', mine.length === 3 && mine.every((s) => s.project === 'Scratch'), JSON.stringify(mine.map((s) => s.project)));
await api('PATCH', `/api/sessions/${ids[0]}`, { pinned: true });
const hiddenElsewhere = list.filter((s) => s.project === 'Scratch' && !ids.includes(s.id) && !s.pinned).length;
const want = 2 + hiddenElsewhere;
await api('PUT', '/api/prefs', { hideScratch: false });

const browser = await chromium.launch({ executablePath: exe });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
page.on('pageerror', (e) => check('no page error', false, e.message));
await page.goto(BASE + '/'); await page.waitForSelector('#sessions .srow');
const visible = () => page.evaluate((ids) => ids.map((id) => Boolean(document.querySelector(`#sessions .srow[data-id="${id}"]`))), ids);
const label = () => page.evaluate(() => document.querySelector('#sessions .morelink')?.textContent || null);
check('setting off: all three show, no count', JSON.stringify(await visible()) === '[true,true,true]' && !(await label()));

// another tab turns it on through the shared prefs: this page follows by the feed
await api('PUT', '/api/prefs', { hideScratch: true, tab: 'other' });
await page.waitForFunction(() => document.querySelector('#sessions .morelink'), null, { timeout: 5000 }).catch(() => {});
check('on: the pinned one stays, the other two go', JSON.stringify(await visible()) === '[true,false,false]', JSON.stringify(await visible()));
check(`on: the label counts ${want} hidden`, (await label())?.startsWith(`Hidden · Archived ${want}`), String(await label()));
check('on: the label sits after the Pinned section', await page.evaluate(() => { const l = document.querySelector('#sessions .scratchlbl'); const p = [...document.querySelectorAll('#sessions .slabel')].find((x) => x.textContent === 'Pinned'); return Boolean(l && p && (p.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING)); }));

await page.click('#sessions .morelink');
check('show: all three back, the button now hides', JSON.stringify(await visible()) === '[true,true,true]' && (await page.$('#sessions .morelink.open')) !== null);
await page.focus('#sessions .morelink'); await page.keyboard.press('Enter');
check('keyboard: Enter keeps focus on the button', await page.evaluate(() => document.activeElement?.classList.contains('morelink')));
check('hide again', JSON.stringify(await visible()) === '[true,false,false]');

// the open chat is never hidden
await page.goto(BASE + `/#/s/${ids[1]}`); await page.waitForTimeout(1500);
check('an open hidden chat stays in the list', (await visible())[1] === true);
await page.goto(BASE + '/#/'); await page.waitForTimeout(1500);
check('left: hidden again', (await visible())[1] === false);

// a reload keeps it (localStorage + prefs), and search still finds hidden ones
await page.reload(); await page.waitForSelector('#sessions .srow');
check('after reload still hidden', JSON.stringify(await visible()) === '[true,false,false]');
await page.fill('#sq', 'scratchtest gamma'); await page.waitForTimeout(1500);
check('search finds a hidden one', (await visible())[2] === true);
await page.fill('#sq', ''); await page.waitForTimeout(600);

// the settings sheet shows the choice and turns it off
await page.click('#open-settings'); await page.waitForSelector('#app-settings .optlist[aria-label="Scratch chats in the list"]');
const opt = page.locator('#app-settings .optlist[aria-label="Scratch chats in the list"] .optc');
check('settings: two options, "Hide unless pinned" on', (await opt.count()) === 2 && (await opt.nth(1).getAttribute('aria-checked')) === 'true');
await opt.nth(0).click(); await page.waitForTimeout(800);
check('settings off: all three show again', JSON.stringify(await visible()) === '[true,true,true]' && !(await label()));
check('server kept it off', (await api('GET', '/api/prefs')).hideScratch === false);
await page.screenshot({ path: '/tmp/e2e-scratch-hide.png' });

await browser.close();
for (const id of ids) fs.rmSync(path.join(proj, id + '.jsonl'), { force: true });
console.log(bad ? `${bad} failed` : 'all ok'); process.exit(bad ? 1 : 0);
