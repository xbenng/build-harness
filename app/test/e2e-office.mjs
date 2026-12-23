// node test/e2e-office.mjs [port] — Word/Excel/PowerPoint previews (Ben, 2026-12-02) in a real browser, desktop and phone. The page
// runs against a SCRIPTED chat (as e2e-inline.mjs) whose /api/file goes to a THROWAWAY instance of this checkout's server
// (test/instance.sh, started and stopped here), so LibreOffice really converts the fixtures in test/fixtures/office/.
// Checks: in a finished reply, a .docx/.pptx shows its pages as pictures under a DOCX/PPTX header ("2 pages", "3 slides"), a .xlsx
// its tables in a sandboxed frame, a file too big to convert says so; in the viewer the docx is zoomable page pictures, the xlsx
// its sheets behind tabs (js/sheet-view.js, 2026-12-23: every sheet, hidden ones behind a chip, real row and column labels that
// stick, merged cells, cell text never markup, its chart, zoom by buttons / keys / pinch kept per file, the sheet kept per file,
// ⌥PageDown), and the too-big file says why with Download. Needs soffice and bwrap (the maintainer's server has both).
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, copyFileSync, rmSync, closeSync, openSync, ftruncateSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-777777777777';
const INSTANCE = path.join(import.meta.dirname, 'instance.sh');

// the files, in a folder of their own under /tmp (the viewer may open /tmp)
const F = mkdtempSync(path.join(os.tmpdir(), 'office-e2e-'));
for (const f of ['doc.docx', 'deck.pptx', 'sheet.xlsx', 'sheets.xlsx']) copyFileSync(path.join(import.meta.dirname, 'fixtures', 'office', f), path.join(F, f));
spawnSync('python3', ['-I', path.join(import.meta.dirname, 'fixtures', 'office', 'make-sheets.py'), path.join(F, 'big.xlsx'), '3000']); // its Data sheet: 3,000 rows x 30 columns
{ const fd = openSync(path.join(F, 'huge.pptx'), 'w'); ftruncateSync(fd, (40 << 20) + 1); closeSync(fd); } // sparse: over the 40 MB cap

const started = spawnSync('bash', [INSTANCE, 'start'], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }

const status = { id: SID, cwd: F, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Office test', since: null, activity: null };
let seq = 0; const subs = new Set(), sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Office', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/file') { // the real server's answer, headers (CSP, encoding) and all
		const r = await fetch(new URL(req.url, env.BASE), { headers: { 'accept-encoding': 'identity' } });
		const h = {}; for (const k of ['content-type', 'content-security-policy', 'x-content-type-options', 'content-disposition', 'cache-control']) if (r.headers.get(k)) h[k] = r.headers.get(k);
		res.writeHead(r.status, h); return res.end(Buffer.from(await r.arrayBuffer()));
	}
	if (p === '/api/files/check') return json(200, { states: {} });
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const REPLY = [
	'Here are the files:',
	'',
	`- the report [doc.docx](${F}/doc.docx)`,
	`- the slides [deck.pptx](${F}/deck.pptx)`,
	`- the numbers [sheet.xlsx](${F}/sheet.xlsx)`,
	`- the workbook [sheets.xlsx](${F}/sheets.xlsx)`,
	`- a big one [huge.pptx](${F}/huge.pptx)`,
].join('\n');
const browser = await launch();
const errors = [];
const loaded = (loc) => loc.evaluateAll((ims) => ims.filter((i) => i.complete && i.naturalWidth > 0).length);
const sheetText = async (page, sel) => { const h = await page.$(sel); const fr = h && (await h.contentFrame()); return fr ? fr.evaluate(() => document.body.innerText).catch(() => '') : ''; };

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) { push({ t: 'user', uuid: 'u1', text: 'show me' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }); }
	await page.waitForSelector('#log .inlpdfbox', { timeout: 20000 });
	await page.waitForFunction(() => document.querySelectorAll('#log .inlpdfbox').length >= 4 && document.querySelector('#log .inlsheet'), null, { timeout: 20000 }).catch(() => {});
	const boxes = await page.$$eval('#log .inlpdfbox', (ds) => ds.map((d) => [d.querySelector('.fi').textContent, d.querySelector('.fn').textContent, d.querySelector('summary .sub').textContent]));
	check(`${label}: docx, pptx and xlsx each get a preview with their own label`, JSON.stringify(boxes) === JSON.stringify([['DOCX', 'doc.docx', '2 pages'], ['PPTX', 'deck.pptx', '3 slides'], ['XLSX', 'sheet.xlsx', 'spreadsheet'], ['XLSX', 'sheets.xlsx', 'spreadsheet']]), JSON.stringify(boxes));
	const pics = page.locator('#log .inlpdfbox img.inlpage');
	await page.waitForFunction(() => [...document.querySelectorAll('#log .inlpdfbox img.inlpage')].filter((i) => i.complete && i.naturalWidth).length >= 4, null, { timeout: 15000 }).catch(() => {});
	check(`${label}: the first pages of the docx and the pptx show as pictures`, (await loaded(pics)) >= 4, `${await loaded(pics)} of ${await pics.count()}`);
	const w = await page.$eval('#log .inlpdfbox img.inlpage', (i) => [i.getBoundingClientRect().width, i.closest('.inlpdfbox').getBoundingClientRect().width]);
	check(`${label}: a page fits the reply's width`, w[0] > 100 && w[0] <= w[1] + 1, JSON.stringify(w));
	let txt = ''; for (let i = 0; i < 40 && !/Numbers/.test(txt); i++) { txt = await sheetText(page, '#log .inlsheet'); if (!/Numbers/.test(txt)) await sleep(250); }
	check(`${label}: the xlsx shows its tables inline`, /Numbers/.test(txt) && /North/.test(txt), txt.slice(0, 120));
	check(`${label}: the inline sheet frame allows no script`, (await page.$eval('#log .inlsheet', (f) => f.getAttribute('sandbox'))) === 'allow-popups allow-popups-to-escape-sandbox');
	const big = await page.locator('#log .inl', { hasText: 'huge.pptx' }).innerText().catch(() => '');
	check(`${label}: the file over the cap says it is too big`, /too big/.test(big), big);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-inline-${label}.png` });

	// the viewer: docx as zoomable page pictures
	await page.locator('#log .inlpdfbox', { hasText: 'doc.docx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .zdoc img.zpg', { timeout: 10000 });
	await page.waitForFunction(() => [...document.querySelectorAll('#viewer .zpg')].filter((i) => i.complete && i.naturalWidth).length >= 2, null, { timeout: 15000 }).catch(() => {});
	check(`${label}: the viewer shows the docx's 2 pages as pictures`, (await page.locator('#viewer .zpg').count()) === 2 && (await loaded(page.locator('#viewer .zpg'))) === 2);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-viewer-docx-${label}.png` });
	await page.keyboard.press('Escape'); await sleep(300);

	// the viewer: xlsx as tabs of sheets
	await page.locator('#log .inlpdfbox', { hasText: 'sheet.xlsx' }).first().locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .sheetwrap .sheettab', { timeout: 15000 });
	const tabsOf = () => page.$$eval('#viewer .sheettab', (bs) => bs.map((b) => b.textContent + (b.getAttribute('aria-selected') === 'true' ? '*' : '') + (b.classList.contains('hid') ? '(h)' : '')));
	check(`${label}: the viewer shows a tab for each sheet of the xlsx, the first one open`, JSON.stringify(await tabsOf()) === JSON.stringify(['Numbers*', 'Second']), JSON.stringify(await tabsOf()));
	const grid = () => page.$eval('#viewer .sheetgrid .xg tbody', (b) => b.innerText);
	check(`${label}: the first sheet's cells are in the grid`, /North/.test(await grid()), (await grid()).slice(0, 80));
	await page.waitForFunction(() => { const i = document.querySelector('#viewer .sheetpics img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 }).catch(() => {});
	check(`${label}: the sheet's chart shows as a picture under its cells`, await page.$eval('#viewer .sheetpics', (p) => [...p.querySelectorAll('img')].filter((i) => i.naturalWidth > 0).length === 1).catch(() => false));
	await page.locator('#viewer .sheettab', { hasText: 'Second' }).click(); await sleep(150);
	check(`${label}: a tab shows its own sheet`, JSON.stringify(await tabsOf()) === JSON.stringify(['Numbers', 'Second*']) && !/North/.test(await grid()), (await grid()).slice(0, 80));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-viewer-xlsx-${label}.png` });
	await page.keyboard.press('Escape'); await sleep(300);

	// the viewer: a workbook with hidden sheets, hidden rows and columns, a merged title, a sheet that starts at C4
	await page.locator('#log .inlpdfbox', { hasText: 'sheets.xlsx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .sheetwrap .sheettab', { timeout: 15000 });
	check(`${label}: hidden sheets are left out of the tabs, in the workbook's order`, JSON.stringify(await tabsOf()) === JSON.stringify(['Summary*', 'Data', 'Offset', 'Last & <Quotes>']), JSON.stringify(await tabsOf()));
	check(`${label}: a chip says how many sheets are hidden`, (await page.locator('#viewer .sheethid').innerText()).includes('2 hidden'));
	const title = await page.$eval('#viewer .xg tbody tr td', (td) => ({ t: td.textContent, span: td.colSpan }));
	check(`${label}: a merged title spans its columns`, title.t === 'Quarterly summary' && title.span === 4, JSON.stringify(title));
	const esc = await page.evaluate(() => ({ text: [...document.querySelectorAll('#viewer .xg td')].some((td) => td.textContent === '<script>alert(1)</script>'), el: !!document.querySelector('#viewer .sheetgrid script') }));
	check(`${label}: a cell's text stays text`, esc.text && !esc.el, JSON.stringify(esc));
	const looks = await page.$eval('#viewer .xg tbody tr:nth-child(2) td', (td) => [getComputedStyle(td).backgroundColor, getComputedStyle(td).color, getComputedStyle(td).fontWeight]);
	check(`${label}: cell colours and bold come through`, looks[0] === 'rgb(68, 114, 196)' && looks[1] === 'rgb(255, 255, 255)' && Number(looks[2]) >= 600, JSON.stringify(looks));
	await page.locator('#viewer .sheethid').click(); await sleep(100);
	check(`${label}: the chip shows the hidden sheets, marked`, JSON.stringify(await tabsOf()) === JSON.stringify(['Summary*', 'Hidden(h)', 'Data', 'Secret(h)', 'Offset', 'Last & <Quotes>']), JSON.stringify(await tabsOf()));
	await page.locator('#viewer .sheettab', { hasText: 'Secret' }).click(); await sleep(100);
	check(`${label}: a hidden sheet opens like any other`, /very hidden text/.test(await grid()));
	await page.locator('#viewer .sheethid').click(); await sleep(100);
	check(`${label}: leaving hidden sheets out keeps the open one in the strip`, (await tabsOf()).includes('Secret*(h)'), JSON.stringify(await tabsOf()));
	await page.locator('#viewer .sheettab', { hasText: 'Data' }).click(); await sleep(150);
	const labels = await page.evaluate(() => ({ cols: [...document.querySelectorAll('#viewer .xg thead th.cl')].slice(0, 4).map((t) => t.textContent + (t.classList.contains('gap') ? '|' : '')), rows: [...document.querySelectorAll('#viewer .xg th.rnum')].slice(0, 6).map((t) => t.textContent + (t.classList.contains('gap') ? '|' : '')) }));
	check(`${label}: hidden columns and rows are left out, the labels keep their real letters and numbers`, labels.cols.join() === 'A,B,D|,E' && labels.rows.join() === '1,2,3,4,6|,7', JSON.stringify(labels));
	// sticky labels: scrolled down and right, the letters stay at the top and the numbers at the left
	const stick = await page.evaluate(async () => {
		const sc = document.querySelector('#viewer .sheetgrid'); sc.scrollTop = 400; sc.scrollLeft = 600; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const g = sc.getBoundingClientRect(), th = sc.querySelector('thead th.cl').getBoundingClientRect(), rn = [...sc.querySelectorAll('th.rnum')].find((t) => t.getBoundingClientRect().top > g.top + 30).getBoundingClientRect();
		return { top: Math.round(th.top - g.top), left: Math.round(rn.left - g.left), scrolled: sc.scrollTop > 0 && sc.scrollLeft > 0 };
	});
	check(`${label}: column letters and row numbers stay in view when scrolled`, stick.scrolled && Math.abs(stick.top) <= 1 && Math.abs(stick.left) <= 1, JSON.stringify(stick));
	await page.locator('#viewer .sheettab', { hasText: 'Offset' }).click(); await sleep(150);
	await page.locator('#viewer .xg td', { hasText: 'starts at C4' }).click(); await sleep(100);
	check(`${label}: a sheet that starts at C4 keeps its place, and a tapped cell shows its reference and text`, (await page.locator('#viewer .sheetcell').innerText()).replace(/\s+/g, ' ') === 'C4 starts at C4', await page.locator('#viewer .sheetcell').innerText());
	await page.locator('#viewer .xg td', { hasText: 'two lines' }).click(); await sleep(100);
	check(`${label}: a two-line cell shows its lines in the cell bar`, /two\nlines/.test(await page.locator('#viewer .sheetval').innerText()), await page.locator('#viewer .sheetval').innerText());
	const tall = await page.evaluate(() => ({ rows: document.querySelectorAll('#viewer .xg tbody tr').length, span: [...document.querySelectorAll('#viewer .xg td')].find((t) => t.textContent === 'tall')?.rowSpan }));
	check(`${label}: a merge down to row 100,000 does not make the sheet that long`, tall.rows <= 70 && tall.span > 1 && tall.span <= 70, JSON.stringify(tall));
	// zoom: the − % + buttons, the keys, and (phone) two fingers
	const zoomOf = () => page.$eval('#viewer .sheetwrap', (w) => w._sheets().zoom);
	await page.locator('#viewer .sheetzoom [aria-label="Zoom in"]').click(); await sleep(350);
	check(`${label}: + zooms the grid in 5%`, Math.abs((await zoomOf()) - 1.05) < 0.001 && (await page.locator('#viewer .sheetpct').innerText()) === '105%', String(await zoomOf()));
	const fs = await page.$eval('#viewer .xg', (t) => parseFloat(getComputedStyle(t).fontSize));
	check(`${label}: the grid's text grows with it`, Math.abs(fs - 13 * 1.05) < 0.2, String(fs));
	if (label === 'desktop') {
		{ const g = await page.$eval('#viewer .sheetgrid', (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await page.mouse.move(g[0], g[1]); } await page.keyboard.press('Control+Equal'); await sleep(350);
		check(`${label}: Ctrl+= over the viewer zooms the grid`, Math.abs((await zoomOf()) - 1.1) < 0.001, String(await zoomOf()));
		await page.keyboard.press('Alt+PageDown'); await sleep(150);
		check(`${label}: Alt+PageDown opens the next sheet`, (await tabsOf()).includes('Last & <Quotes>*'), JSON.stringify(await tabsOf()));
		await page.keyboard.press('Alt+PageUp'); await sleep(150);
		check(`${label}: Alt+PageUp the one before`, (await tabsOf()).includes('Offset*'), JSON.stringify(await tabsOf()));
	} else {
		const b = await page.$eval('#viewer .sheetgrid', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
		const cdp = await page.context().newCDPSession(page);
		const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
		const z0 = await zoomOf();
		await touch('touchStart', [[b.x - 40, b.y], [b.x + 40, b.y]]);
		for (let i = 1; i <= 8; i++) { await touch('touchMove', [[b.x - 40 - i * 8, b.y], [b.x + 40 + i * 8, b.y]]); await sleep(30); }
		await touch('touchEnd', []); await sleep(400);
		const z1 = await zoomOf(), vv = await page.evaluate(() => visualViewport.scale);
		check(`${label}: two fingers zoom the grid, not the page`, z1 > z0 * 1.4 && Math.abs(vv - 1) < 0.01, JSON.stringify({ z0, z1, vv }));
		const th = await page.$eval('#viewer .sheettab', (b) => b.getBoundingClientRect().height);
		check(`${label}: sheet tabs are a thumb's height`, th >= 44, String(th));
	}
	const kept = { zoom: await zoomOf(), sheet: (await page.$eval('#viewer .sheetwrap', (w) => w._sheets().cur)) };
	await page.keyboard.press('Escape'); await sleep(300);
	await page.locator('#log .inlpdfbox', { hasText: 'sheets.xlsx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .sheetwrap .sheettab', { timeout: 15000 }); await sleep(150);
	const again = { zoom: await zoomOf(), sheet: (await page.$eval('#viewer .sheetwrap', (w) => w._sheets().cur)) };
	check(`${label}: the zoom and the sheet are kept for the file`, Math.abs(again.zoom - kept.zoom) < 0.002 && again.sheet === kept.sheet, JSON.stringify({ kept, again }));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-viewer-sheets-${label}.png` });
	await page.keyboard.press('Escape'); await sleep(300);

	// the viewer: too big says why
	await page.locator('#log .inl', { hasText: 'huge.pptx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .vmsg >> text=No preview', { timeout: 10000 }).catch(() => {}); // not the "Loading…" .vmsg before it
	const msg = await page.locator('#viewer .vmsg').innerText();
	check(`${label}: the viewer says why there is no preview, and points at Download`, /No preview/.test(msg) && /too big/.test(msg) && /Download/.test(msg), msg);
	await page.close();
}

// a big sheet (desktop only): the first rows at once, more as you scroll, all with Show all; a kept place deep in it comes back
async function big() {
	const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
	page.on('pageerror', (e) => errors.push(`big pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/view?p=${encodeURIComponent(F + '/big.xlsx')}`);
	await page.waitForSelector('.sheetwrap .sheettab', { timeout: 30000 });
	await page.locator('.sheettab', { hasText: 'Data' }).click(); await sleep(100);
	const rows = () => page.$$eval('.sheetgrid .xg tbody tr', (t) => t.length);
	const r0 = await rows();
	check('big: a 3,000-row sheet draws its first rows only', r0 > 40 && r0 < 300 && (await page.locator('.sheetmore').first().isVisible()), String(r0));
	await page.$eval('.sheetgrid', (sc) => { sc.scrollTop = sc.scrollHeight; }); await sleep(300);
	const r1 = await rows();
	check('big: scrolling near the end draws more', r1 > r0, `${r0} -> ${r1}`);
	await page.locator('.sheetmore .btn-chip', { hasText: 'Show all' }).click(); await sleep(300);
	const r2 = await rows();
	check('big: Show all draws every shown row (row 5 is hidden)', r2 === 2999 && !(await page.locator('.sheetmore').first().isVisible()), String(r2));
	const last = await page.$eval('.sheetgrid .xg tbody tr:last-child th', (t) => t.textContent);
	check('big: the last row is row 3,000', last === '3000', last);
	await page.locator('.sheettab', { hasText: 'Summary' }).click(); await sleep(100);
	const back = await page.$eval('.sheetwrap', (w) => { w._restore({ sheet: 'Data', top: 30000, left: 200 }); const sc = w.querySelector('.sheetgrid'); return { top: sc.scrollTop, left: sc.scrollLeft, cur: w._sheets().cur }; });
	check('big: a kept place deep in a sheet comes back (its rows drawn first)', back.cur === 'Data' && Math.abs(back.top - 30000) < 2 && back.left === 200, JSON.stringify(back));
	await page.close();
}

try {
	await big();
	await run('desktop', { width: 1300, height: 900 });
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
