// Usage: node app/test/e2e-design-pages.mjs <throwaway base> [shot dir]
// Design review 2026-12-02 (P2-7, P2-10, P2-12): page headers carry their title on a phone, five board columns fit at 1440 with the
// sidebar open, the empty states say what is empty and how to start, the desktop home lists what needs you. Board and sessions are faked.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2] || 'http://127.0.0.1:3999', shots = process.argv[3] || '';
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const now = Date.now();
const BOARD = { now, mode: 'ask', accounts: ['personal', 'work'], cards: [{ id: 'i1', col: 'inbox', title: 'a thought', text: 'a thought', state: 'note', source: 'thought', account: 'personal', updated: now - 1000 }] };
const row = (id, title, o = {}) => ({ id, title, state: 'idle', project: 'Home', account: 'personal', last: now - 5000, ...o });
const SESS = [row('a1', 'Needs an answer', { state: 'requires_action' }), row('a2', 'Unread one', { unread: true }), row('w1', 'Busy chat', { state: 'running' }), row('q1', 'Quiet chat')];
async function setup(ctx, sessions) {
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.route('**/api/board**', (r) => r.request().method() === 'GET' ? r.fulfill({ json: BOARD }) : r.fulfill({ json: {} }));
	await p.route('**/api/sessions?*', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { sessions, archived: 0 } }) : r.fallback());
	return [p, errs];
}
// desktop
{
	const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
	let [p, errs] = await setup(ctx, SESS);
	await p.goto(base + '/#/'); await p.waitForSelector('.welcome.home'); await p.waitForTimeout(600);
	const home = await p.locator('.welcome.home').innerText();
	ok(/needs you/i.test(home) && /Needs an answer/.test(home) && /Unread one/.test(home) && /working now/i.test(home) && /Busy chat/.test(home) && !/Quiet chat/.test(home), 'home: Needs you and Working now list the right chats');
	ok(!/Pick a session|Pick a conversation/.test(home) && await p.locator('.welcome.home button.primary').count() === 1, 'home: New button, no "Pick a session" line');
	await p.locator('.home-row', { hasText: 'Needs an answer' }).click(); await p.waitForTimeout(300);
	ok(/#\/s\/a1/.test(p.url()), 'home: a row opens its chat');
	if (shots) { await p.goto(base + '/#/'); await p.waitForSelector('.welcome.home'); await p.waitForTimeout(800); await p.screenshot({ path: shots + '/dr-pages-desk-home.png' }); }
	await p.close();
	[p, errs] = await setup(ctx, [row('q1', 'Quiet chat')]);
	await p.goto(base + '/#/'); await p.waitForSelector('.welcome.home');
	ok(/Nothing needs you\./.test(await p.locator('.welcome.home').innerText()), 'home: nothing needs you says so');
	await p.goto(base + '/#/board'); await p.waitForSelector('#bd-cols .bd-col'); await p.waitForTimeout(500);
	const fit = await p.evaluate(() => { const c = document.getElementById('bd-cols'); return [c.scrollWidth, c.clientWidth, document.querySelectorAll('#bd-cols .bd-col').length]; });
	ok(fit[2] === 5 && fit[0] <= fit[1] + 1, `board: five columns fit at 1440 with the sidebar open (${fit})`);
	const seg = await p.locator('#bd-acct button').allTextContents();
	ok(seg.join() === 'All,personal,work', 'board: account segment shows the account names as they are (' + seg + ')');
	const empties = await p.locator('#bd-cols .bd-empty').allTextContents();
	ok(empties.some((t) => /No chat is working on a card\./.test(t)) && empties.some((t) => /Nothing to review\./.test(t)) && empties.some((t) => /Nothing finished yet\./.test(t)) && empties.some((t) => /Nothing is waiting on you\./.test(t)), 'board: empty columns use the shared wording');
	if (shots) await p.screenshot({ path: shots + '/dr-pages-desk-board.png' });
	await ctx.close();
}
// phone
{
	const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	const [p, errs] = await setup(ctx, SESS);
	await p.route('**/api/jobs**', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { jobs: [], runs: [], week: { cost: 1.5 }, dry: false } }) : r.fallback());
	await p.goto(base + '/#/board'); await p.waitForSelector('#bd-cols .bd-col'); await p.waitForTimeout(500);
	const vis = (s) => p.locator(s).first().isVisible();
	ok(await vis('#board .bd-title'), 'phone board: the title shows');
	const w = await p.evaluate(() => { const t = document.querySelector('#board .bd-top'); return [t.scrollWidth, t.clientWidth]; });
	ok(w[0] <= w[1] + 1, `phone board: header fits (${w})`);
	if (shots) await p.screenshot({ path: shots + '/dr-pages-phone-board.png' });
	await p.goto(base + '/#/jobs'); await p.waitForSelector('#jb-list .bd-empty, #jb-list .jb-group'); await p.waitForTimeout(500);
	ok(await vis('#jobs .bd-title'), 'phone jobs: the title shows');
	const w2 = await p.evaluate(() => { const t = document.querySelector('#jobs .bd-top'); return [t.scrollWidth, t.clientWidth]; });
	ok(w2[0] <= w2[1] + 1, `phone jobs: header fits (${w2})`);
	const jt = await p.locator('#jb-list').innerText();
	ok(/No jobs yet\./.test(jt) && /Tap \+ New to schedule one\./.test(jt), 'jobs: empty state says how to start (' + jt.replace(/\n/g, ' | ') + ')');
	if (shots) await p.screenshot({ path: shots + '/dr-pages-phone-jobs.png' });
	ok(errs.length === 0, 'no page errors ' + errs.join(';'));
	await ctx.close();
}
await b.close();
