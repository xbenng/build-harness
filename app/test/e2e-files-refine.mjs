// node test/e2e-files-refine.mjs <base> <scratch dir> — the files pane's sections (2026-11-17: latest few + "Show more",
// which files can still be opened, Links, Media), against a THROWAWAY instance started with PROJECTS_DIR=<scratch dir> and
// RESTRICT_CWD=<scratch dir> (the viewer may only open $HOME and PROJECTS_DIR, so the fixture's files must be inside it).
// It writes its own conversation: a transcript under ~/.claude/projects/<scratch>-work/ (test/cleanup.mjs <scratch dir>
// removes it) whose steps read and edit files and whose reply links files, web pages and pictures. Prints the session id
// first, so e2e-files.mjs can be run on the same conversation. Shots go to /tmp/files-refine-*.png.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.argv[2], D = process.argv[3] && fs.realpathSync(process.argv[3]);
if (!BASE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-files-refine.mjs <base> <scratch dir under /tmp>'); process.exit(2); }
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };

/* ----- the fixture ----- */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGP8z8DAwMDAxMDAwMBAGAMAQwgBD3vJ3bQAAAAASUVORK5CYII=';
const cwd = path.join(D, 'work'), SID = randomUUID();
fs.mkdirSync(path.join(cwd, 'app'), { recursive: true });
for (let i = 1; i <= 8; i++) fs.writeFileSync(path.join(cwd, `f${i}.txt`), `file ${i}\n`);
fs.writeFileSync(path.join(cwd, 'a.md'), '# A\n');
fs.writeFileSync(path.join(cwd, 'app', 'x.mjs'), 'export {};\n');
fs.writeFileSync(path.join(cwd, 'pic.png'), Buffer.from(PNG, 'base64'));
fs.writeFileSync(path.join(cwd, 'gone-soon.txt'), 'here for now\n');
const lines = []; let parent = null, t = Date.now() - 600_000;
const add = (type, message) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString() })); parent = uuid; };
add('user', { role: 'user', content: [{ type: 'text', text: 'Look through the notes and tell me what you find.' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] });
const uses = [...Array.from({ length: 8 }, (_, i) => ({ name: 'Read', input: { file_path: path.join(cwd, `f${i + 1}.txt`) } })), { name: 'Edit', input: { file_path: path.join(cwd, 'a.md'), old_string: 'A', new_string: 'B' } }];
uses.forEach((u, i) => {
	const id = `toolu_fix${String(i).padStart(2, '0')}`;
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'tool_use', id, ...u }] });
	add('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] });
});
const urls = Array.from({ length: 7 }, (_, i) => `https://example.org/page-${i + 1}`);
add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: [
	'Here is what I found.', '',
	`Background: ${urls.join(' , ')} and [the guide](https://example.com/guide).`, '',
	`- the picture is [pic.png](${cwd}/pic.png)`,
	'- a clip that was never made: `./clip.mp4`',
	'- a file that is gone: `./missing-file.txt`',
	'- one that will be removed: `./gone-soon.txt`',
	'- one outside what the viewer may open: `/mnt/files-refine-outside/note.txt`',
	'- and the module `app/x.mjs:1`', '',
	'![a remote picture](https://example.invalid/remote.png)',
].join('\n') }] });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, SID + '.jsonl'), lines.join('\n') + '\n');
console.log('session', SID);

/* ----- the check route by itself ----- */
{
	const ask = async (paths, session = SID) => (await (await fetch(`${BASE}/api/files/check`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ session, paths }) })).json()).states || {};
	const s = await ask([`${cwd}/f1.txt`, `${cwd}/nope.txt`, 'app/x.mjs:1', 'app', '/mnt/files-refine-outside/note.txt', '/etc/passwd', '~', 'zz/none.md']);
	check('check: a file that exists', s[`${cwd}/f1.txt`]?.ok === true);
	check('check: a missing file is "not found"', s[`${cwd}/nope.txt`]?.ok === false && s[`${cwd}/nope.txt`].why === 'not found', JSON.stringify(s[`${cwd}/nope.txt`]));
	check('check: a relative path with :line resolves in the session folder', s['app/x.mjs:1']?.ok === true);
	check('check: a folder', s.app?.ok === true && s.app.dir === true);
	check('check: outside the allowed folders is "not allowed"', s['/mnt/files-refine-outside/note.txt']?.why === 'not allowed' && s['/etc/passwd']?.why === 'not allowed', JSON.stringify(s['/etc/passwd']));
	check('check: home', s['~']?.ok === true);
	check('check: a relative path that is nowhere', s['zz/none.md']?.ok === false);
	const none = await ask(['app/x.mjs'], '');
	check('check: a relative path without a conversation is refused, not a crash', none['app/x.mjs']?.ok === false, JSON.stringify(none['app/x.mjs']));
	const junk = await (await fetch(`${BASE}/api/files/check`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ paths: 'x' }) })).json();
	check('check: junk input answers an empty set', JSON.stringify(junk.states) === '{}');
}

const browser = await chromium.launch({ executablePath: exe });
const errors = [];
const sec = (page, key) => page.evaluate((k) => {
	const s = document.querySelector(`.vfiles .fsec[data-sec="${k}"]`); if (!s) return null;
	const items = [...s.querySelectorAll('.vrow, .ftile')];
	return { count: s.querySelector('.fsech .sub')?.textContent || '', total: items.length, shown: items.filter((r) => !r.hidden).map((r) => ({ fp: r.dataset.fp || '', href: r.getAttribute('href') || '', text: r.textContent, gone: r.classList.contains('gone'), bad: r.querySelector('.t-bad')?.textContent || '', title: r.title })), more: s.querySelector('.fmore') && getComputedStyle(s.querySelector('.fmore')).display !== 'none' ? s.querySelector('.fmore').textContent : '' };
}, key);


/* link rows (Ben, 2026-11-25): a copy-link button instead of the old ↗ tag; the row itself opens the link in a new tab.
   The clipboard is stubbed (headless has none to read back), web pages are answered locally. */
const linkPrep = async (ctx) => {
	await ctx.route(/^https:\/\/example\.(org|com|invalid)\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));
	await ctx.addInitScript(() => { window.__copied = []; try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } }); } catch {} });
};
async function linkChecks(page, ctx, who, touch) {
	const row = page.locator('.fsec[data-sec="links"] a.flink').first(), href = await row.getAttribute('href');
	check(`${who} links: no separate open (↗) icon`, await page.$$eval('.fsec[data-sec="links"] .flink .ftag', (t) => t.filter((x) => x.textContent.includes('↗')).length) === 0);
	const btn = row.locator('.fcopy');
	const vis = await btn.evaluate((b) => { const r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { w: r.width, h: r.height, op: +cs.opacity, disp: cs.display, label: b.getAttribute('aria-label') }; });
	check(`${who} links: every link row has a copy-link button, visible`, await page.$$eval('.fsec[data-sec="links"] a.flink', (rs) => rs.every((r) => r.querySelector('.fcopy'))) && vis.w >= 20 && vis.disp !== 'none' && vis.op >= 0.7 && vis.label === 'Copy link', JSON.stringify(vis));
	if (touch) check(`${who} links: the copy button is a 32x30 touch target`, vis.w >= 32 && vis.h >= 30, `${vis.w}x${vis.h}`);
	let popped = null; const onPage = (p) => { popped = p; }; ctx.on('page', onPage);
	if (touch) await btn.tap(); else await btn.click();
	await page.waitForTimeout(700);
	const copied = await page.evaluate(() => window.__copied);
	check(`${who} links: the copy button copies the link`, copied.length === 1 && copied[0] === href, JSON.stringify(copied));
	check(`${who} links: copying does not open the link`, !popped && /#\/s\//.test(page.url()), popped?.url() || page.url());
	check(`${who} links: copying says so (toast, tick)`, await page.evaluate(() => /Link copied/.test(document.querySelector('#toast, .toast')?.textContent || document.body.innerText)) && await btn.evaluate((b) => b.classList.contains('done')));
	check(`${who} links: copying opens no menu`, await page.evaluate(() => document.getElementById('sheet').hidden));
	ctx.off('page', onPage);
	const pop = ctx.waitForEvent('page', { timeout: 6000 }).catch(() => null);
	const name = row.locator('.vn');
	if (touch) await name.tap(); else await name.click();
	const p = await pop;
	if (p) await p.waitForLoadState('domcontentloaded').catch(() => {});
	check(`${who} links: clicking the link itself opens it in a new tab`, p && p.url() === href, p?.url() || 'no new tab');
	check(`${who} links: and the chat stays where it was`, /#\/s\//.test(page.url()) && await page.evaluate(() => !document.getElementById('viewer').hidden));
	await p?.close();
}


/* hiding items (Ben, 2026-11-25) and the not-found toggle (same day, default off) */
const openPane = async (page) => { await page.click('#files'); await page.waitForSelector('#viewer:not([hidden]) .vfiles .frow', { timeout: 10000 }); await page.waitForTimeout(900); };
const rowsOf = (page, k) => page.$$eval(`.vfiles .fsec[data-sec="${k}"] .vrow, .vfiles .fsec[data-sec="${k}"] .ftile`, (rs) => rs.filter((r) => r.offsetParent).map((r) => r.dataset.fp || r.getAttribute('href') || ''));
const hiddenRows = (page) => page.$$eval('.vfiles .fhidwrap:not([hidden]) .fsec[data-sec="hidden"] .vrow', (rs) => rs.map((r) => r.dataset.fp || r.getAttribute('href') || ''));
async function hideChecks(page, who, touch) {
	const press = (loc) => touch ? loc.tap() : loc.click();
	check(`${who} hide: no Hidden section while nothing is hidden`, await page.$$eval('.vfiles .fhidwrap:not([hidden])', (e) => e.length) === 0);
	const fileRow = page.locator('.vfiles .fsec[data-sec="files"] .frow[data-fp$="x.mjs"]');
	if (!touch) await fileRow.hover();
	const fvis = await fileRow.locator('.fhide').evaluate((b) => ({ op: +getComputedStyle(b).opacity, w: b.getBoundingClientRect().width }));
	check(`${who} hide: a file row shows a hide button${touch ? ' (always, on touch)' : ' (on hover)'}`, fvis.op >= 0.7 && fvis.w >= 20, JSON.stringify(fvis));
	check(`${who} hide: every row and tile in the three sections has one, the Pinned box and folder do not`, await page.evaluate(() => ['files', 'links', 'media'].every((k) => [...document.querySelectorAll(`.vfiles .fsec[data-sec="${k}"] .vrow, .vfiles .fsec[data-sec="${k}"] .ftile`)].every((r) => r.querySelector('.fhide:not(.un)'))) && !document.querySelector('.fpins .fhide, .fdir .fhide')));
	await press(fileRow.locator('.fhide'));
	await page.waitForTimeout(600);
	check(`${who} hide: the file leaves In this chat`, !(await rowsOf(page, 'files')).some((r) => r.endsWith('x.mjs')));
	check(`${who} hide: and is listed under Hidden`, (await hiddenRows(page)).some((r) => r.endsWith('x.mjs')));
	check(`${who} hide: Hidden is the very last section, below the folder`, await page.evaluate(() => { const b = document.querySelector('.view-body.vfiles'); const last = [...b.children].filter((c) => !c.hidden).at(-1); return last?.classList.contains('fhidwrap') && [...b.children].findIndex((c) => c.querySelector?.('.fdir')) < [...b.children].indexOf(last); }));
	check(`${who} hide: the copy-link / open behaviour does not fire (no viewer change)`, await page.evaluate(() => document.querySelector('.view-body')?.classList.contains('vfiles')));
	// a link and a picture (a picture file is one item: it leaves Media and In this chat)
	const link = page.locator('.vfiles .fsec[data-sec="links"] a.flink').first(), href = await link.getAttribute('href');
	if (!touch) await link.hover();
	await press(link.locator('.fhide'));
	const tile = page.locator('.vfiles .fsec[data-sec="media"] .ftile[data-fp$="pic.png"]');
	if (!touch) await tile.hover();
	await press(tile.locator('.fhide'));
	await page.waitForTimeout(700);
	check(`${who} hide: a link leaves Links`, !(await rowsOf(page, 'links')).includes(href));
	check(`${who} hide: a picture leaves Media and In this chat`, !(await rowsOf(page, 'media')).some((r) => r.endsWith('pic.png')) && !(await rowsOf(page, 'files')).some((r) => r.endsWith('pic.png')));
	const hid = await hiddenRows(page);
	check(`${who} hide: Hidden lists all three, newest first`, hid.length === 3 && hid[0].endsWith('pic.png') && hid[1] === href && hid[2].endsWith('x.mjs'), hid.join(', '));
	await page.screenshot({ path: `/tmp/files-refine-${touch ? 'phone' : 'desktop'}-hidden.png` });
	// kept with the chat: a fresh page shows the same
	await page.reload(); await page.waitForSelector('#log .prose', { timeout: 30000 });
	if (touch) await page.evaluate(() => document.querySelector('#app').classList.remove('drawer-open'));
	await page.waitForTimeout(800); await openPane(page);
	check(`${who} hide: kept after a reload`, (await hiddenRows(page)).length === 3 && !(await rowsOf(page, 'files')).some((r) => r.endsWith('x.mjs')));
	// unhide from the Hidden section
	for (let i = 0; i < 3; i++) { const b = page.locator('.vfiles .fsec[data-sec="hidden"] .fhide.un').first(); await b.scrollIntoViewIfNeeded(); await press(b); await page.waitForTimeout(500); }
	check(`${who} hide: Unhide puts them back`, (await rowsOf(page, 'files')).some((r) => r.endsWith('x.mjs')) && (await rowsOf(page, 'links')).includes(href) && (await rowsOf(page, 'media')).some((r) => r.endsWith('pic.png')));
	check(`${who} hide: the Hidden section goes once it is empty`, await page.$$eval('.vfiles .fhidwrap:not([hidden])', (e) => e.length) === 0);
	if (!touch) { // the row menu (right-click) has Hide / Unhide too
		await page.click('.vfiles .fsec[data-sec="files"] .frow[data-fp$="x.mjs"]', { button: 'right' });
		await page.locator('#sheet .optc', { hasText: 'Hide from this list' }).click(); await page.waitForTimeout(500);
		check(`${who} hide: from the row menu`, (await hiddenRows(page)).some((r) => r.endsWith('x.mjs')));
		await page.click('.vfiles .fsec[data-sec="hidden"] .frow[data-fp$="x.mjs"]', { button: 'right' });
		await page.locator('#sheet .optc', { hasText: 'Unhide' }).click(); await page.waitForTimeout(500);
		check(`${who} hide: Unhide from the row menu`, (await rowsOf(page, 'files')).some((r) => r.endsWith('x.mjs')) && !(await hiddenRows(page)).length);
	}
}

{ // desktop
	const dctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }); await linkPrep(dctx);
	await dctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('files-missing', '1'); } }); // the checks below see not-found rows; the toggle is tested after
	const page = await dctx.newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForSelector('#log .prose', { timeout: 30000 });
	await page.waitForTimeout(1500);
	await page.click('#files');
	await page.waitForSelector('#viewer:not([hidden]) .vfiles .frow', { timeout: 10000 });
	await page.waitForSelector('.vfiles .frow .t-bad', { timeout: 10000 });
	await page.waitForTimeout(600);

	let f = await sec(page, 'files');
	console.log('files:', f.count, f.shown.map((r) => `${r.fp.split('/').pop()}${r.bad ? ' [' + r.bad + ']' : ''}`).join(', '), '|', f.more);
	check('files: every referenced file is counted', f.total === 15 && f.count === '15', `${f.total} rows, header ${f.count}`);
	check('files: only the latest 6 are shown', f.shown.length === 6, String(f.shown.length));
	check('files: the newest reference comes first', /x\.mjs$/.test(f.shown[0].fp), f.shown[0].fp);
	check('files: "Show 9 more"', f.more === 'Show 9 more', f.more);
	const by = (name) => f.shown.find((r) => r.fp.endsWith(name));
	check('files: a missing file is marked "not found"', by('missing-file.txt')?.gone && by('missing-file.txt').bad === 'not found', JSON.stringify(by('missing-file.txt')));
	check('files: a file outside the allowed folders is marked "not allowed"', by('note.txt')?.gone && by('note.txt').bad === 'not allowed' && /outside/.test(by('note.txt').title), JSON.stringify(by('note.txt')));
	check('files: files that exist are not marked', by('x.mjs') && !by('x.mjs').gone && !by('pic.png').gone && !by('gone-soon.txt').gone);
	await page.click('.fsec[data-sec="files"] .fmore');
	await page.waitForTimeout(700);
	f = await sec(page, 'files');
	check('files: Show more reveals the rest', f.shown.length === 15 && f.more === 'Show fewer', `${f.shown.length} · ${f.more}`);
	check('files: the revealed rows were checked too (none marked: they exist)', f.shown.filter((r) => r.gone).length === 3, f.shown.filter((r) => r.gone).map((r) => r.fp.split('/').pop()).join(','));
	check('files: tool steps keep their tags', f.shown.some((r) => /a\.md$/.test(r.fp) && /edited/.test(r.text)) && f.shown.some((r) => /f3\.txt$/.test(r.fp) && /read/.test(r.text)));
	await page.screenshot({ path: '/tmp/files-refine-desktop-open.png' });
	await page.click('.fsec[data-sec="files"] .fmore');
	f = await sec(page, 'files');
	check('files: Show fewer folds them again', f.shown.length === 6 && f.more === 'Show 9 more');

	// a file that disappears is marked after a refresh
	fs.unlinkSync(path.join(cwd, 'gone-soon.txt'));
	await page.click('.view-head button[aria-label="Refresh"]');
	await page.waitForFunction(() => [...document.querySelectorAll('.vfiles .frow.gone')].some((r) => r.dataset.fp.endsWith('gone-soon.txt')), null, { timeout: 8000 }).catch(() => {});
	f = await sec(page, 'files');
	check('files: Refresh notices a file that was removed', f.shown.find((r) => r.fp.endsWith('gone-soon.txt'))?.bad === 'not found');

	const l = await sec(page, 'links');
	console.log('links:', l.count, l.shown.map((r) => r.href).join(', '), '|', l.more);
	check('links: every web link once (the remote picture is a link: the page never loads it)', l.total === 9 && l.count === '9', `${l.total}`);
	check('links: latest 6 shown, newest first, with Show more', l.shown.length === 6 && l.shown[0].href === 'https://example.invalid/remote.png' && l.shown[1].href === 'https://example.com/guide' && l.more === 'Show 3 more', `${l.shown.length} · ${l.shown[0].href} · ${l.more}`);
	check('links: a named link shows its text and its address', /the guide/.test(l.shown[1].text) && /example\.com\/guide/.test(l.shown[1].text), l.shown[1].text);
	check('links: local file links are not listed as web links', !l.shown.some((r) => /api\/file|pic\.png/.test(r.href)));
	check('links: open in a new tab', await page.$eval('.fsec[data-sec="links"] a.flink', (a) => a.target === '_blank' && /noopener/.test(a.rel)));

	const m = await sec(page, 'media');
	console.log('media:', m.count, m.shown.map((r) => `${(r.fp || r.href).split('/').pop()}${r.gone ? ' [gone ' + r.bad + ']' : ''}`).join(', '));
	check('media: the picture, the clip and the attached picture', m.total === 3, String(m.total));
	const pic = await page.$eval('.fsec[data-sec="media"] .ftile[data-fp$="pic.png"] img', (i) => i.complete && i.naturalWidth > 0).catch(() => false);
	check('media: a local picture draws as a thumbnail', pic);
	check('media: a clip that does not exist is marked', m.shown.find((r) => r.fp.endsWith('clip.mp4'))?.bad === 'not found');
	check('media: the attached picture is there and draws', await page.$eval('.fsec[data-sec="media"] a.ftile[href^="/cache/"] img, .fsec[data-sec="media"] a.ftile[href^="/uploads/"] img', (i) => i.complete && i.naturalWidth > 0).catch(() => false));
	await page.screenshot({ path: '/tmp/files-refine-desktop.png' });
	await linkChecks(page, dctx, 'desktop:', false);
	await page.hover('.fsec[data-sec="links"] a.flink');
	await page.screenshot({ path: '/tmp/files-refine-desktop-links.png' });

	// the filter looks through everything, folded or not
	await page.fill('.ffilter', 'f2.txt');
	await page.waitForTimeout(300);
	f = await sec(page, 'files');
	check('filter: finds a file behind "Show more"', f.shown.length === 1 && f.shown[0].fp.endsWith('f2.txt') && f.more === '', `${f.shown.length} · "${f.more}"`);
	await page.fill('.ffilter', 'page-1');
	const l2 = await sec(page, 'links');
	check('filter: finds a link behind "Show more"', l2.shown.length === 1 && l2.shown[0].href.endsWith('page-1'), l2.shown.map((r) => r.href).join(','));
	check('filter: other sections narrow as well', (await sec(page, 'files')).shown.length === 0 && (await sec(page, 'media')).shown.length === 0);
	await page.fill('.ffilter', '');
	f = await sec(page, 'files');
	check('filter: clearing it folds back to the latest 6', f.shown.length === 6);

	// rows still open the viewer; a missing one says so there
	await page.click('.fsec[data-sec="media"] .ftile[data-fp$="pic.png"]');
	await page.waitForSelector('.view-body:not(.vfiles) img', { timeout: 8000 });
	check('a media tile opens the picture in the viewer', /pic\.png/.test(await page.$eval('.vpath', (e) => e.textContent)));
	await page.keyboard.press('Alt+ArrowLeft');
	await page.waitForSelector('.view-body.vfiles .frow', { timeout: 5000 });
	check('Back returns to the pane', true);
	// arrow keys skip folded rows
	await page.focus('.ffilter');
	await page.keyboard.press('ArrowDown');
	for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
	check('arrow keys walk the shown rows only (7th stop is the first link)', await page.evaluate(() => document.activeElement?.classList.contains('flink')), await page.evaluate(() => document.activeElement?.className + ' ' + (document.activeElement?.dataset?.fp || '')));
	// not found: the toggle (on for the checks above) switches the rows off; each section counts what is left
	const tog = page.locator('.fmisstog');
	await page.waitForSelector('.fmisstog:not([hidden])', { timeout: 5000 }).catch(() => {});
	check('not found: the toggle shows when files are missing', await tog.isVisible() && /Hide 3 missing files/.test(await tog.textContent()), await tog.textContent());
	await tog.click(); await page.waitForTimeout(300);
	let fs2 = await rowsOf(page, 'files');
	check('not found: switched off, missing files leave In this chat', !fs2.some((r) => /missing-file|gone-soon|clip\.mp4/.test(r)) && fs2.length === 6, fs2.map((r) => r.split('/').pop()).join(','));
	check('not found: and Media', !(await rowsOf(page, 'media')).some((r) => r.endsWith('clip.mp4')));
	check('not found: "not allowed" ones still show with their tag', fs2.some((r) => r.endsWith('note.txt')));
	check('not found: Show more and the count follow what is left', (await page.$eval('.fsec[data-sec="files"] .fmore', (b) => b.textContent)) === 'Show 6 more' && (await page.$eval('.fsec[data-sec="files"] .fsech .sub', (e) => e.textContent)) === '12', await page.$eval('.fsec[data-sec="files"] .fmore', (b) => b.textContent));
	check('not found: the toggle reads Show', /Show 3 missing files/.test(await tog.textContent()));
	await tog.click(); await page.waitForTimeout(300);
	check('not found: switched on again they come back', (await rowsOf(page, 'files')).some((r) => r.endsWith('missing-file.txt')));
	await tog.click(); await page.waitForTimeout(300);
	// review: the arrow keys skip the left-out rows (they used to stop on an invisible one)
	await page.focus('.ffilter'); await page.keyboard.press('ArrowDown');
	const walk = [];
	for (let i = 0; i < 8; i++) { walk.push(await page.evaluate(() => { const a = document.activeElement; return (a?.dataset?.fp || a?.getAttribute?.('href') || a?.className || '') + (a?.classList?.contains('missing') ? ' [missing]' : '') + (a?.offsetParent ? '' : ' [invisible]'); })); await page.keyboard.press('ArrowDown'); }
	check('not found: the arrow keys start at the first row, skip missing rows and keep moving', walk.every((w) => !/missing|invisible/.test(w)) && new Set(walk).size === walk.length && walk[0].endsWith('x.mjs'), walk.map((w) => w.split('/').pop()).join(' > '));
	// review: a pinned picture has no hide button, and pinned pictures never fold away
	await page.hover('.vfiles .fsec[data-sec="media"] .ftile[data-fp$="pic.png"]');
	await page.click('.vfiles .fsec[data-sec="media"] .ftile[data-fp$="pic.png"] .fpin'); await page.waitForTimeout(600);
	check('pinned: a pinned picture tile has no hide button', await page.locator('.fpins .ftile').count() === 1 && await page.locator('.fpins .ftile .fhide').count() === 0 && await page.locator('.fpins .ftile:not([hidden])').count() === 1);
	await page.click('.fpins .ftile .fpin'); await page.waitForTimeout(600);
	await hideChecks(page, 'desktop:', false);
	await page.close();
}

{ // phone
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
	await linkPrep(ctx);
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`${BASE}/#/s/${SID}`);
	await page.waitForSelector('#log .prose', { timeout: 30000 });
	await page.evaluate(() => document.querySelector('#app').classList.remove('drawer-open'));
	await page.waitForTimeout(800);
	await page.click('#titlebox'); await page.click('#sheet button:text-is("Files")'); // a phone's top bar has no Files icon: the chat's sheet has it (2026-11-30)
	await page.waitForSelector('.vfiles .frow .t-bad', { timeout: 10000 });
	await page.waitForTimeout(500);
	await page.waitForTimeout(800);
	const pf = await rowsOf(page, 'files');
	check('phone: not found is off by default (missing files are not listed)', !pf.some((r) => /missing-file|gone-soon/.test(r)) && await page.locator('.fmisstog').isVisible() && /Show \d+ missing file/.test(await page.locator('.fmisstog').textContent()), pf.map((r) => r.split('/').pop()).join(','));
	const f = await sec(page, 'files');
	check('phone: latest 6 with Show more', pf.length === 6 && f.more === 'Show 6 more', `${pf.length} · ${f.more}`);
	const wide = await page.evaluate(() => { const b = document.querySelector('.view-body'); return b.scrollWidth - b.clientWidth; });
	check('phone: nothing overflows sideways', wide <= 1, String(wide));
	const cols = await page.$$eval('.fsec[data-sec="media"] .ftile', (ts) => new Set(ts.map((t) => Math.round(t.getBoundingClientRect().left))).size);
	check('phone: media tiles sit in a grid', cols >= 3, `${cols} columns`);
	await page.screenshot({ path: '/tmp/files-refine-phone.png', fullPage: false });
	await page.locator('.fsec[data-sec="links"]').scrollIntoViewIfNeeded();
	await page.screenshot({ path: '/tmp/files-refine-phone-links.png', fullPage: false });
	await linkChecks(page, ctx, 'phone:', true);
	await hideChecks(page, 'phone:', true);
	await page.close();
}
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
