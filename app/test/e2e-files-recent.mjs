// node test/e2e-files-recent.mjs <base> <scratch dir under /tmp> — the files pane's Recent section (2026-12-23): under Pinned, newest first,
// this chat's files only, 3 in view and up to 10 behind "Show more", folds, Clear and a row's ×, kept per device (localStorage), a deleted file leaves it; desktop and an iPad (touch).
// Against a THROWAWAY instance (app/test/instance.sh start). Shots: /tmp/recent-*.png.
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path'; import { randomUUID } from 'node:crypto'; import { end } from './lib/end.mjs'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const BASE = process.argv[2], D = process.argv[3] && fs.realpathSync(process.argv[3]);
if (!BASE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-files-recent.mjs <base> <scratch dir under /tmp>'); end(2); }
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const cwd = path.join(D, 'work'), SID = randomUUID(); fs.mkdirSync(cwd, { recursive: true });
const names = Array.from({ length: 12 }, (_, i) => `file-${String(i + 1).padStart(2, '0')}.md`);
for (const n of names) fs.writeFileSync(path.join(cwd, n), `# ${n}\n`);
const lines = []; let parent = null, t = Date.now() - 60000;
const add = (type, message) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString() })); parent = uuid; };
add('user', { role: 'user', content: [{ type: 'text', text: 'read them' }] });
for (const n of names) add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'tool_use', id: 't' + randomUUID().slice(0, 8), name: 'Read', input: { file_path: path.join(cwd, n) } }] });
add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'done' }] });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, SID + '.jsonl'), lines.join('\n') + '\n');
const OTHER = randomUUID(); fs.writeFileSync(path.join(proj, OTHER + '.jsonl'), lines.join('\n').replaceAll(SID, OTHER) + '\n');

const browser = await chromium.launch();
let removedFirst = '';
async function run(label, vp, opts, openPane) {
	const ctx = await browser.newContext({ viewport: vp, ...opts }); await ctx.addInitScript(() => localStorage.setItem('prefetch', '0'));
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${BASE}/#/s/${SID}`); await p.waitForSelector('.prose.reply', { timeout: 20000 }); await p.waitForTimeout(600);
	const pane = async () => { await p.waitForTimeout(500); if (!(await p.locator('.vfiles .fpins').isVisible().catch(() => false))) await openPane(p); await p.waitForSelector('.vfiles .fpins'); await p.waitForTimeout(700); };
	await pane();
	check(`${label}: no Recent section before anything is opened`, !(await p.$('.vfiles .frecent')));
	const rows = () => p.$$eval('.vfiles .frecent .frow', (r) => r.filter((e) => e.getClientRects().length).map((e) => e.querySelector('.vn').textContent));
	const openFile = async (n) => { await p.locator('.vfiles .fsec[data-sec="files"] .frow', { hasText: n }).first().click(); await p.waitForSelector('.view-body:not(.vfiles)'); await p.waitForTimeout(250); await p.click('.view-head .vback'); await p.waitForSelector('.vfiles .fpins'); await p.waitForTimeout(500); };
	for (const n of names.slice(0, 12)) { if (!(await p.$('.vfiles .fsec[data-sec="files"] .fover'))) {} const more = p.locator('.vfiles .fsec[data-sec="files"] .fmore'); if (await more.count() && await more.first().isVisible() && /more/.test(await more.first().textContent())) await more.first().click(); await openFile(n); }
	const r = await rows();
	check(`${label}: Recent is directly below Pinned`, await p.$eval('.vfiles .fchat > .fsec:nth-child(2)', (e) => e.classList.contains('frecent')));
	check(`${label}: three in view, newest first`, r.join(',') === 'file-12.md,file-11.md,file-10.md', r.join(','));
	check(`${label}: a Show more button`, (await p.textContent('.frecent .fmore')) === 'Show 7 more');
	await p.click('.frecent .fmore'); await p.waitForTimeout(300);
	const full = await rows(); check(`${label}: Show more gives ten`, full.length === 10 && full[9] === 'file-03.md', full.join(','));
	await p.click('.frecent .fmore'); await p.waitForTimeout(300); check(`${label}: Show fewer folds back to three`, (await rows()).length === 3);
	await p.goto(`${BASE}/#/s/${OTHER}`); await p.reload(); await p.waitForSelector('.prose.reply'); await p.waitForTimeout(600); await pane();
	check(`${label}: another chat does not see them`, !(await p.$('.vfiles .frecent')));
	await p.goto(`${BASE}/#/s/${SID}`); await p.reload(); await p.waitForSelector('.prose.reply'); await p.waitForTimeout(600); await pane();
	check(`${label}: header count`, (await p.textContent('.frecent .frfold .sub')) === '10');
	await p.screenshot({ path: `/tmp/recent-${label}.png` });
	// the row opens the file
	await p.locator('.vfiles .frecent .frow').nth(2).click(); await p.waitForSelector('.view-body:not(.vfiles)');
	check(`${label}: a Recent row opens its file`, /file-10/.test(await p.textContent('.view-head .vpath')));
	await p.click('.view-head .vback'); await p.waitForSelector('.vfiles .fpins'); await p.waitForTimeout(400);
	check(`${label}: reopening moves it to the top`, (await rows())[0] === 'file-10.md');
	// remove one
	await p.locator('.vfiles .frecent .frow').nth(1).locator('.frx').click(); await p.waitForTimeout(400);
	await p.screenshot({ path: `/tmp/recent-${label}-x.png` });
	check(`${label}: × removes one`, !(await rows()).includes('file-12.md') && (await rows()).length === 3 && (await p.textContent('.frecent .frfold .sub')) === '10', 'the next one moves up');
	// Delete on a focused row removes it
	{ const first = removedFirst = (await rows())[0]; await p.locator('.vfiles .frecent .frow').first().focus(); await p.keyboard.press('Delete'); await p.waitForTimeout(400); check(`${label}: Delete removes the focused row`, !(await rows()).includes(first), first); }
	// kept per device: a reload keeps it
	await p.reload(); await p.waitForSelector('.prose.reply'); await pane();
	check(`${label}: kept after a reload`, (await rows()).length === 3 && !(await rows()).includes('file-12.md') && !(await rows()).includes(removedFirst));
	// a deleted file leaves
	fs.unlinkSync(path.join(cwd, 'file-10.md')); await p.click('.view-head .vrefresh'); await p.waitForTimeout(1500);
	check(`${label}: a file that no longer exists is not listed`, !(await rows()).includes('file-10.md'), (await rows()).join(','));
	fs.writeFileSync(path.join(cwd, 'file-10.md'), '# back\n');
	// fold
	await p.click('.frecent .frfold'); check(`${label}: the heading folds it`, !(await p.locator('.frecent .frow').first().isVisible()));
	await p.reload(); await p.waitForSelector('.prose.reply'); await pane();
	check(`${label}: folded state is remembered`, await p.$eval('.frecent', (e) => e.classList.contains('folded')));
	await p.click('.frecent .frfold');
	// clear
	await p.click('.frecent .frclear'); await p.waitForTimeout(400);
	check(`${label}: Clear empties it and drops the section`, !(await p.$('.vfiles .frecent')));
	check(`${label}: no page errors`, errs.length === 0, errs.join(' | '));
	await ctx.close();
}
await run('desktop', { width: 1400, height: 900 }, {}, (p) => p.keyboard.press('Control+e'));
await run('ipad', { width: 1024, height: 1366 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, async (p) => { if (await p.$('.vfiles')) return; if (await p.$('#titlebox')) { await p.click('#titlebox'); await p.click('#sheet button:text-is("Files")'); } else await p.keyboard.press('Control+e'); });
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); end(failed ? 1 : 0);
