// node test/e2e-tab-title.mjs <base> <projects dir> <scratch dir>: the tab title (document.title) of every view, on a THROWAWAY instance. Makes
// three chats (a project folder, a second project, the scratch folder) with no messages sent, names them with PATCH, and checks
// desktop and phone pages agree: the chat's name then its project, Home left out, no repeat, no "· Build" on a chat; the home
// screen, board, jobs, terminal, projects, meetings, a desktop and an in-page file say what they are; a rename while open shows at once; a popped-out window says the same.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { tabTitle } from '../public/js/core.js';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2], PROJ = process.argv[3], DIR = process.argv[4]; // start it with PROJECTS_DIR=<projects dir> RESTRICT_CWD=<its parent>
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({})); };
const make = async (cwd, title) => { mkdirSync(cwd, { recursive: true }); const { id, error } = await api('POST', '/api/sessions', { cwd }); if (!id) { console.log(`FAIL create a chat in ${cwd}: ${error}`); process.exit(1); } if (title) await api('PATCH', `/api/sessions/${id}`, { title }); return id; };
const chats = [
	{ id: await make(path.join(PROJ, 'build-harness'), 'Clean up build harness tab titles'), want: 'Clean up build harness tab titles' },
	{ id: await make(path.join(PROJ, 'birch-agent'), 'Retrain the **jump** detector with the new clips from yesterday afternoon run on the far field'), want: 'Retrain the jump detector with the new clips from yesterday afternoon run on… · birch-agent' },
	{ id: await make(DIR, 'Plan the week'), want: 'Plan the week · Scratch' },
	{ id: await make(path.join(PROJ, 'birch-agent')), want: 'New chat · birch-agent' },
];
const browser = await chromium.launch({ executablePath: EXE });
const errors = [];
const until = (page, t) => page.waitForFunction((t) => document.title === t, t, { timeout: 6000 }).catch(() => {});
for (const [label, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }]]) {
	const ctx = await browser.newContext(opts); const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(BASE + '/#/'); await page.waitForSelector('#input', { state: 'attached' }); await until(page, 'Build');
	check(`${label}: home screen is "Build"`, (await page.title()) === 'Build', await page.title());
	const rows = (await api('GET', '/api/sessions?scope=main&limit=400')).sessions || [];
	for (const c of chats) {
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, c.id); await until(page, c.want);
		const row = rows.find((r) => r.id === c.id);
		check(`${label}: ${c.want}`, (await page.title()) === c.want && tabTitle(row?.title, row?.project) === c.want, `${await page.title()} (row: ${row?.title} / ${row?.project})`);
	}
	for (const [hash, want] of [['#/board', 'Board · Build'], ['#/jobs', 'Jobs · Build'], ['#/term', 'Terminal · Build'], ['#/projects', 'Projects · Build'], ['#/meetings', 'Meetings · Build'], ['#/desk/299', 'Desktop 299 · Build'], [`#/view?p=${encodeURIComponent(path.join(PROJ, 'build-harness', 'notes.md'))}`, 'notes.md · Build']]) {
		await page.evaluate((h) => { location.hash = h; }, hash); await until(page, want);
		check(`${label}: ${hash} is "${want}"`, (await page.title()) === want, await page.title());
	}
	await page.evaluate((id) => { location.hash = `#/s/${id}`; }, chats[2].id); await until(page, chats[2].want);
	check(`${label}: back to a chat after the board`, (await page.title()) === chats[2].want, await page.title());
	await ctx.close();
}
// a rename while the chat is open, and a popped-out window
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${BASE}/#/s/${chats[2].id}`); await until(page, chats[2].want);
await api('PATCH', `/api/sessions/${chats[2].id}`, { title: 'Plan the month' }); await until(page, 'Plan the month · Scratch');
check('a rename shows in the open tab', (await page.title()) === 'Plan the month · Scratch', await page.title());
const pop = await ctx.newPage(); pop.on('pageerror', (e) => errors.push('popup: ' + e.message));
await pop.goto(`${BASE}/?pop=1#/s/${chats[1].id}`); await until(pop, chats[1].want);
check('a popped-out window has the same title', (await pop.title()) === chats[1].want, await pop.title());
check('no page errors', !errors.length, errors.join(' | '));
for (const c of chats) await api('DELETE', `/api/sessions/${c.id}`).catch(() => {});
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
