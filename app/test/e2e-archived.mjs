// Archived chats as a fold in the sidebar (2026-11-29): the list's `archived` count, the folded "Archived" row, its rows, Unarchive
// from the row's ↩ button, its menu and the chat's settings sheet; the old archive button is gone. Desktop and phone.
// node app/test/e2e-archived.mjs <throwaway base> <its scratch dir>
// Writes three short terminal-style transcripts in <scratch>/arch-e2e (cleanup.mjs removes them) and archives two.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [BASE, SCR] = process.argv.slice(2);
if (!BASE || !SCR) { console.error('usage: e2e-archived.mjs <base> <scratch dir>'); process.exit(2); }
const exe = SHELL_EXE;
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };

const cwd = path.join(fs.realpathSync(SCR), 'arch-e2e'); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
const write = (word, k) => {
	const id = randomUUID(); let parent = null, t = Date.now() - 60_000 * (k + 1); const lines = [];
	const add = (type, message, extra = {}) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: `archtest ${word}` }] }, { origin: { kind: 'human' } });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `ok ${word}` }] });
	fs.writeFileSync(path.join(proj, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
};
const [A, B, C] = ['alpha', 'beta', 'gamma'].map(write);
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
await new Promise((r) => setTimeout(r, 4500)); // the server's list cache
const archive = async (...ids) => { for (const id of ids) await api('PATCH', `/api/sessions/${id}`, { archived: true }); await new Promise((r) => setTimeout(r, 300)); };
await archive(B, C);
const main = await api('GET', '/api/sessions?scope=main&limit=400');
check('the list answer carries the archived count', typeof main.archived === 'number' && main.archived >= 2, String(main.archived));
check('the archived ones are out of the main list', !main.sessions.some((s) => s.id === B || s.id === C) && main.sessions.some((s) => s.id === A));
check('an archive-scope answer has no count', !('archived' in await api('GET', '/api/sessions?scope=archive&limit=5')));
{ // by last activity only: a pinned archived chat does not jump ahead (Ben, 2026-11-30). B is the older by `last` (both are adopted just now)
	const order = async () => (await api('GET', '/api/sessions?scope=archive&limit=2000')).sessions.map((s) => s.id).filter((id) => id === B || id === C);
	const plain = await order();
	const older = plain[1];
	await api('PATCH', `/api/sessions/${older}`, { pinned: true });
	const pinned = await order();
	check('archived chats are by last activity, a pin does not float one', pinned.join() === plain.join(), `${plain.map((x) => x.slice(0, 4))} -> ${pinned.map((x) => x.slice(0, 4))}`);
	await api('PATCH', `/api/sessions/${older}`, { pinned: false });
}

const b = await chromium.launch({ executablePath: exe });
const errs = [];
for (const [name, vp, phone] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
	const p = await b.newPage({ viewport: vp, isMobile: phone, hasTouch: phone });
	p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
	await p.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); localStorage.removeItem('archOpen'); localStorage.removeItem('moreOpen'); } catch {} });
	await p.goto(BASE + '/'); await p.waitForSelector('.srow', { timeout: 20000 }); await p.waitForTimeout(600);
	const drawer = async () => { if (phone && !(await p.evaluate(() => document.querySelector('.drawer-open')))) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); } };
	await drawer();
	const drawn = () => p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	check(`${name}: no archive button by the search box`, !(await p.$('#open-archive')));
	const link = await p.textContent('.morelink').catch(() => null);
	check(`${name}: one quiet link, closed: no Archived header or rows`, /Hidden · Archived\s*\d+/.test(link || '') && !(await p.$('.archfold')) && !(await p.$('.morelink.open')), String(link));
	await p.focus('.morelink'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
	check(`${name}: Enter opens it and keeps the focus`, Boolean(await p.$('.morelink.open')) && await p.evaluate(() => document.activeElement?.classList.contains('morelink')));
	const fold = await p.textContent('.archfold').catch(() => null);
	check(`${name}: a folded Archived row with the count`, /Archived/.test(fold || '') && /\d+/.test(fold || '') && !(await p.$('.archfold.open')), String(fold));
	check(`${name}: folded, no archived chat is drawn`, !(await drawn()).some((id) => id === B || id === C));
	await p.click('.archfold'); await p.waitForTimeout(1200);
	const open = await drawn();
	check(`${name}: open, the archived chats show`, open.includes(B) && open.includes(C), JSON.stringify([open.indexOf(B), open.indexOf(C)]));
	check(`${name}: they sit above Recent`, open.indexOf(C) < open.indexOf(A));
	check(`${name}: drawn as archived rows`, await p.evaluate((id) => Boolean(document.querySelector(`.srow-wrap.archrun[data-id="${id}"]`)), B));
	if (!phone) {
		// desktop: the row's ↩ button on hover
		await p.hover(`.archrun .srow[data-id="${B}"]`); await p.click(`.archrun .srow[data-id="${B}"] .row-unarchive`); await p.waitForTimeout(1200);
		check('desktop: ↩ unarchives: back in the list', !(await api('GET', '/api/sessions?scope=archive&limit=2000')).sessions.some((s) => s.id === B) && await p.evaluate((id) => Boolean(document.querySelector(`.srow-wrap:not(.archrun)[data-id="${id}"]`)), B));
		check('desktop: the toast offers Undo', /Unarchived/.test(await p.textContent('#toast').catch(() => '') || '') || await p.evaluate(() => /Unarchived/.test(document.body.innerText)));
	} else {
		// phone: the row's menu (press and hold; the menu key / contextmenu opens the same one)
		const cdp = await p.context().newCDPSession(p);
		await p.evaluate((id) => document.querySelector(`.archrun .srow[data-id="${id}"]`).scrollIntoView({ block: 'center' }), B); await p.waitForTimeout(300);
		const r = await p.evaluate((id) => { const b = document.querySelector(`.archrun .srow[data-id="${id}"]`).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, B);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [r] }); await p.waitForTimeout(650);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(400);
		check('phone: press and hold opens the menu with Unarchive', (await p.locator('#sheet:not([hidden]) .optc', { hasText: 'Unarchive' }).count()) >= 1);
		await p.locator('#sheet .optc', { hasText: 'Unarchive' }).first().click({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(1200);
		check('phone: the row menu\'s Unarchive brings it back', !(await api('GET', '/api/sessions?scope=archive&limit=2000')).sessions.some((s) => s.id === B));
		await drawer();
	}
	// the chat's settings sheet: open the archived C, then Unarchive there
	await drawer(); if (!(await p.$('.archfold.open'))) { if (!(await p.$('.archfold'))) await p.click('.morelink'); await p.click('.archfold'); await p.waitForTimeout(1000); }
	await p.click(`.archrun .srow[data-id="${C}"]`); await p.waitForTimeout(1500);
	check(`${name}: an archived chat opens`, (await p.evaluate(() => location.hash)).includes(C));
	await p.click('#titlebox'); await p.waitForTimeout(500);
	const btn = p.locator('#sheet button', { hasText: /^Unarchive$/ });
	check(`${name}: its settings sheet offers Unarchive`, (await btn.count()) === 1);
	await btn.click().catch(() => {}); await p.waitForTimeout(1200);
	check(`${name}: and it is back in the list`, !(await api('GET', '/api/sessions?scope=archive&limit=2000')).sessions.some((s) => s.id === C));
	await p.click('#titlebox').catch(() => {}); await p.waitForTimeout(500);
	check(`${name}: then the sheet says Archive again`, (await p.locator('#sheet button', { hasText: /^Archive$/ }).count()) === 1);
	await p.keyboard.press('Escape');
	await p.close();
	await archive(B, C); // for the next layout
}
check('no page errors', !errs.length, errs.join(' | '));
await b.close();
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exitCode = bad ? 1 : 0;
