// node test/e2e-live-preview.mjs <base> <scratch dir>: file previews follow the file on disk (2026-11-24, task board: "make sure
// file previews update when the file changes on disk, so that when an agent edits a Markdown file, Ben can see the new content
// in the preview without reloading"). On a THROWAWAY instance started with RESTRICT_CWD=<scratch dir>.
// Part A, no Claude: the viewer tab on a Markdown file, edited in place (what Claude Code's Edit/Write do), by temp file +
// rename (editors), in Source view, a file that does not exist yet, a picture, a selection holding the redraw, and no
// re-fetch of an unchanged file. Part B, one real chat (the instance's DEFAULT_MODEL): it links a Markdown file, the viewer
// and the reply's inline preview are opened on it, then the chat changes it with its Edit tool and both show the new text
// with no reload.
import { chromium } from 'playwright';
import { writeFileSync, readFileSync, renameSync, mkdirSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', CWD = process.argv[3];
if (!CWD) { console.log('usage: e2e-live-preview.mjs <base> <scratch dir>'); process.exit(2); }
const EXE = SHELL_EXE;
const PUB = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public');
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const DIR = path.join(CWD, 'live-' + Date.now().toString(36)); mkdirSync(DIR, { recursive: true });
const NOTES = path.join(DIR, 'notes.md');
const long = (v) => `# Notes\n\nVersion ${v}\n\n` + Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1} of the notes, long enough to need scrolling.`).join('\n\n') + '\n';
const editInPlace = (f, a, b) => writeFileSync(f, readFileSync(f, 'utf8').replace(a, b)); // Claude Code's Edit: read, replace, write the same file

const browser = await chromium.launch({ executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
let page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
let navs = 0; page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
let fileGets = 0; page.on('request', (q) => { if (q.url().includes('/api/file?') && !q.url().includes('raw=1') && !q.url().includes('render=1')) fileGets++; });
const body = (sel) => page.evaluate((s) => document.querySelector('#viewer .view-body ' + s)?.textContent || '', sel);
const waitText = async (sel, text, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await body(sel)).includes(text)) return Date.now() - t0; await page.waitForTimeout(100); } return -1; };

// ---- A. the viewer tab, edits without Claude ----
writeFileSync(NOTES, long('one'));
await page.goto(`${BASE}/#/view?p=${encodeURIComponent(NOTES)}`);
check('A1 the viewer shows the Markdown file', (await waitText('.vmd', 'Version one')) >= 0);
navs = 0;
await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 600; });
editInPlace(NOTES, 'Version one', 'Version two');
let ms = await waitText('.vmd', 'Version two');
check('A2 an edit in place shows without a reload', ms >= 0 && navs === 0, `${ms} ms, ${navs} navigations`);
const top = await page.evaluate(() => document.querySelector('#viewer .view-body').scrollTop);
check('A3 …at the same scroll position', Math.abs(top - 600) < 4, `scrollTop ${top}`);
check('A4 …with "Updated" in the header', await page.evaluate(() => Boolean(document.querySelector('#viewer .vlive'))));
const pill = await page.evaluate(() => document.querySelector('#viewer .vlive')?.textContent || ''); check('A4b …as "Updated N · HH:MM"', /^Updated \d+ · \d\d:\d\d( [↑↓])?$/.test(pill), pill);
await page.waitForTimeout(300); editInPlace(NOTES, 'Version two', 'Version 2b'); await waitText('.vmd', 'Version 2b');
const pill2 = await page.evaluate(() => document.querySelector('#viewer .vlive')?.textContent || ''); check('A4c …the count goes up with each update', +pill2.match(/\d+/)[0] > +pill.match(/\d+/)[0], pill2);
await page.click('#viewer .view-head .vsrcbtn[aria-label="Show the source"]');
editInPlace(NOTES, 'Version 2b', 'Version three');
ms = await waitText('.vsrc', 'Version three');
check('A5 Source view follows too and stays Source', ms >= 0 && !(await page.evaluate(() => document.querySelector('#viewer .vmd'))), `${ms} ms`);
await page.click('#viewer .view-head .vsrcbtn[aria-label="Show it rendered"]');
const tmp = NOTES + '.tmp'; writeFileSync(tmp, long('four')); renameSync(tmp, NOTES);
ms = await waitText('.vmd', 'Version four');
check('A6 a write by temp file + rename (editors) shows too', ms >= 0, `${ms} ms`);

// a header control with focus keeps it through a redraw
await page.focus('#viewer .view-head .vsrcbtn');
editInPlace(NOTES, 'Version four', 'Version 4b');
await waitText('.vmd', 'Version 4b');
check('A6b a focused header button keeps focus through a redraw', await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Show the source' && Boolean(document.activeElement.closest('.view-head'))));
await page.focus('#viewer .view-head > :last-child:not(.vlive)'); const lastLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
editInPlace(NOTES, 'Version 4b', 'Version four'); await waitText('.vmd', 'Version four');
check('A6c …the header\'s last control too ("Updated" goes in before it)', await page.evaluate((l) => document.activeElement?.getAttribute('aria-label') === l && Boolean(document.activeElement.closest('.view-head')), lastLabel), lastLabel);
// a selection holds the redraw until it is cleared
await page.evaluate(() => { const p = document.querySelector('#viewer .vmd p:nth-of-type(3)'); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); });
editInPlace(NOTES, 'Version four', 'Version five');
await page.waitForTimeout(3500);
check('A7 a selection in the preview holds the redraw', (await body('.vmd')).includes('Version four'));
await page.evaluate(() => getSelection().removeAllRanges());
check('A8 …which comes once the selection is gone', (await waitText('.vmd', 'Version five')) >= 0);

// nothing changes: only the cheap check runs, the file is not fetched again
await page.waitForTimeout(500); fileGets = 0;
await page.waitForTimeout(5000);
check('A9 an unchanged file is not fetched again', fileGets === 0, `${fileGets} GETs in 5 s`);

// deleted: the last version stays, marked; written again: shown again, mark gone
const kept = readFileSync(NOTES, 'utf8');
(await import('node:fs')).unlinkSync(NOTES);
await page.waitForFunction(() => Boolean(document.querySelector('#viewer .vgone')), null, { timeout: 6000 }).catch(() => {});
check('A9b a deleted file is marked Deleted, its last version kept', await page.evaluate(() => Boolean(document.querySelector('#viewer .vgone'))) && (await body('.vmd')).includes('Version five'));
writeFileSync(NOTES, kept.replace('Version five', 'Version six'));
check('A9c …and comes back when written again', (await waitText('.vmd', 'Version six')) >= 0 && !(await page.evaluate(() => document.querySelector('#viewer .vgone'))));
// a file that is not there yet opens once it is written
const LATER = path.join(DIR, 'later.md');
await page.goto(`${BASE}/#/view?p=${encodeURIComponent(LATER)}`);
await page.waitForTimeout(1200);
check('A10 a missing file says Not found', (await body('.vmsg')).includes('Not found'));
await page.evaluate(() => { const t = document.createElement('textarea'); t.id = 'probe'; document.body.append(t); t.focus(); });
writeFileSync(LATER, '# Later\n\nWritten after the viewer opened.\n');
check('A11 …and shows once it is written', (await waitText('.vmd', 'Written after the viewer opened')) >= 0);
check('A11b …without taking focus from a text box', await page.evaluate(() => document.activeElement?.id === 'probe'));

// a picture: the new file, not the browser's cached copy
const PIC = path.join(DIR, 'pic.png'); copyFileSync(path.join(PUB, 'icon-180.png'), PIC);
await page.goto(`${BASE}/#/view?p=${encodeURIComponent(PIC)}`);
await page.waitForFunction(() => document.querySelector('#viewer .zpic img')?.naturalWidth > 0, null, { timeout: 6000 }).catch(() => {});
const w1 = await page.evaluate(() => document.querySelector('#viewer .zpic img')?.naturalWidth);
await page.waitForTimeout(1100); // a different mtime second as well as a different size
copyFileSync(path.join(PUB, 'icon-512.png'), PIC);
await page.waitForFunction(() => document.querySelector('#viewer .zpic img')?.naturalWidth === 512, null, { timeout: 6000 }).catch(() => {});
const w2 = await page.evaluate(() => document.querySelector('#viewer .zpic img')?.naturalWidth);
check('A12 a replaced picture shows the new one', w1 === 180 && w2 === 512, `${w1} -> ${w2}`);

// a picture a Markdown file shows (issue #185): written over, the new one shows with no reload; the Markdown redrawn, still the new one
const SHOT = path.join(DIR, 'shot.png'), DOC = path.join(DIR, 'doc.md'); copyFileSync(path.join(PUB, 'icon-180.png'), SHOT);
writeFileSync(DOC, '# Doc\n\nBefore\n\n![shot](shot.png)\n');
await page.goto(`${BASE}/#/view?p=${encodeURIComponent(DOC)}`);
const docW = () => page.evaluate(() => document.querySelector('#viewer .vmd img')?.naturalWidth || 0);
const waitW = async (w, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await docW()) === w) return true; await page.waitForTimeout(100); } return false; };
const d1 = await waitW(180);
await page.waitForTimeout(2000); // the first poll only notes the picture
let shotGets = 0; const countShot = (q) => { if (q.url().includes('shot.png') && q.url().includes('raw=1')) shotGets++; }; page.on('request', countShot);
await page.waitForTimeout(3500);
check('A13 a picture in a Markdown file that did not change is not loaded again', d1 && shotGets === 0, `${d1 ? 180 : await docW()} px, ${shotGets} loads`);
navs = 0; copyFileSync(path.join(PUB, 'icon-512.png'), SHOT);
const d2 = await waitW(512);
check('A14 a picture a Markdown file shows, written over, shows the new one with no reload', d2 && navs === 0, `${await docW()} px, ${navs} navigations`);
editInPlace(DOC, 'Before', 'After'); await waitText('.vmd', 'After'); await page.waitForTimeout(600);
check('A15 …and still the new one once the Markdown is redrawn', (await docW()) === 512, `${await docW()} px`);
page.off('request', countShot);

// ---- B. a real chat edits a Markdown file with its Edit tool ----
const PLAN = path.join(DIR, 'plan.md');
writeFileSync(PLAN, '# Plan\n\n- Step one: draft\n- Step two: review\n');
const { j: { id } } = await api('POST', '/api/sessions', { cwd: CWD });
if (!id) { console.log('FAIL create session'); process.exit(1); }
await page.close(); // the viewer tab stays a viewer tab across hash changes: the chat gets a page of its own
page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await page.waitForTimeout(800);
const say = async (t) => { await page.fill('#input', ''); await page.focus('#input'); await page.keyboard.type(t); await page.keyboard.press('Enter'); };
const idle = async (ms) => { const end = Date.now() + ms; await page.waitForTimeout(1500); while (Date.now() < end) { const s = (await api('GET', `/api/sessions/${id}`)).j.status; if (s && s.state === 'idle' && !s.queued?.length) return true; await page.waitForTimeout(700); } return false; };
await say(`Reply with exactly this Markdown link and nothing else, do not use any tools: [plan](${PLAN})`);
check('B1 the first turn finished', await idle(120_000));
await page.waitForTimeout(800);
const sum = page.locator('#log details.inldoc summary').last();
const hasInline = await sum.count() > 0;
check('B2 the reply has an inline preview of plan.md', hasInline);
if (hasInline) await sum.click();
const inl = () => page.evaluate(() => [...document.querySelectorAll('#log details.inldoc')].pop()?.textContent || '');
await page.waitForTimeout(800);
check('B3 …showing the file', (await inl()).includes('Step one: draft'));
await page.locator(`#log a[data-fp]`).last().click();
check('B4 the viewer is open on plan.md beside the chat', (await waitText('.vmd', 'Step one: draft')) >= 0);
navs = 0;
await say(`Use your Edit tool to change the line "- Step one: draft" to "- Step one: done" in ${PLAN}. Change nothing else, then reply OK.`);
const t0 = Date.now();
let seenViewer = -1, seenInline = -1, changedAt = -1;
while (Date.now() - t0 < 120_000 && (seenViewer < 0 || seenInline < 0)) {
	if (changedAt < 0 && readFileSync(PLAN, 'utf8').includes('Step one: done')) changedAt = Date.now();
	if (seenViewer < 0 && (await body('.vmd')).includes('Step one: done')) seenViewer = Date.now();
	if (seenInline < 0 && (await inl()).includes('Step one: done')) seenInline = Date.now();
	await page.waitForTimeout(100);
}
const after = (t) => (t < 0 || changedAt < 0 ? 'never' : `${Math.max(0, t - changedAt)} ms after the edit`);
check('B5 the chat changed the file', changedAt > 0 && readFileSync(PLAN, 'utf8') === '# Plan\n\n- Step one: done\n- Step two: review\n', JSON.stringify(readFileSync(PLAN, 'utf8')));
check('B6 the viewer shows the edit without a reload', seenViewer > 0 && navs === 0 && seenViewer - changedAt < 5000, after(seenViewer) + `, ${navs} navigations`);
check('B7 the inline preview in the reply shows it too', seenInline > 0 && seenInline - changedAt < 5000, after(seenInline));
await idle(60_000);
// the chat's own transcript says which tool changed it
const projects = path.join(process.env.HOME, '.claude', 'projects');
const tfile = readdirSync(projects).map((d) => path.join(projects, d, `${id}.jsonl`)).find(existsSync);
const tools = tfile ? readFileSync(tfile, 'utf8').split('\n').flatMap((l) => { try { return (JSON.parse(l).message?.content || []).filter((c) => c.type === 'tool_use').map((c) => `${c.name} ${c.input?.file_path || ''}`); } catch { return []; } }) : [];
check('B8 it was the chat\'s Edit tool', tools.some((t) => t === `Edit ${PLAN}`), JSON.stringify(tools));
await page.screenshot({ path: '/tmp/e2e-live-preview.png' });
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok', '· shot /tmp/e2e-live-preview.png', '· session', id);
process.exit(failed ? 1 : 0);
