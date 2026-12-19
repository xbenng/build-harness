// node test/e2e-csv.mjs: CSV and TSV files as a table (Ben, 2026-12-10, task board: "should add csv table render in preview as well";
// js/csv-view.js, js/csv-worker.js, js/csv-parse.js, js/csv-charts.js). Starts a THROWAWAY instance of this checkout's server
// (test/instance.sh) on a scratch folder and opens files in the main page's viewer (a [data-fp] button, as a reply's link does):
// a messy CSV (BOM, CRLF, quotes, a line break in a cell, ragged rows, HTML in cells that must stay text), sort (numbers as numbers,
// empty last, back to the file's order), the quick filter, the header switch, copy, column resize, Source with the rainbow on and off,
// a semicolon file with decimal commas, a 30 MB file (first rows at once, "Load all", sort, the last row), the place kept through a
// close, the summary strip and the column chart (switches), the inline preview in a Markdown file; on the phone: tap, a second tap
// opens the value, a long press selects a block.
import { writeFileSync, mkdtempSync, rmSync, openSync, writeSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'csv-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

const MESSY = path.join(F, 'messy.csv'), SEMI = path.join(F, 'semi.csv'), MID = path.join(F, 'mid.csv'), BIG = path.join(F, 'big.csv'), DOC = path.join(F, 'doc.md');
writeFileSync(MESSY, '﻿Name,Note,Amount,Script\r\n"Smith, John","said ""hi""\r\nthen left",1234.5,<img src=x onerror="window.__pwned=1">\r\nJane,plain,"1,200",<script>window.__pwned=2</script>\r\nShort row,two\r\n"Bob",,-17,ok,EXTRA\r\n\r\nLong,x,99,y\r\n');
writeFileSync(SEMI, 'Produkt;Preis;Menge\nApfel;1,50;10\nBirne;2,25;3\n"Kiwi; grün";0,99;100\n');
writeFileSync(MID, 'n,sq,label\n' + Array.from({ length: 3000 }, (_, i) => `${i},${i * i},row ${i}`).join('\n') + '\n');
{ // ~30 MB: over the 25 MB a desktop loads by itself
	const fd = openSync(BIG, 'w'); writeSync(fd, 'id,amount,city,comment\n');
	let n = 0, size = 0, chunk = [];
	while (size < 30 * 1024 * 1024) { n++; const l = `${n},${(n * 7919) % 100000}.5,${['Paris', 'Berlin', 'New York, NY'][n % 3]},"some comment text for row ${n}, with a comma"\n`; chunk.push(l); size += l.length; if (chunk.length === 5000) { writeSync(fd, chunk.join('')); chunk = []; } }
	writeSync(fd, chunk.join('')); closeSync(fd); var BIG_ROWS = n; // eslint-disable-line no-var
}
const BIN = path.join(F, 'blob.dat'), BIGTXT = path.join(F, 'big.log');
writeFileSync(BIN, Buffer.from([0, 1, 2, 3, 0, 255, 0, 7])); writeFileSync(BIGTXT, 'x'.repeat(2.5 * 1024 * 1024));
writeFileSync(DOC, `# Data\n\nThe messy one: [messy](${MESSY}) and the long one [mid](${MID}).\n`);

const browser = await launch();
const errors = [];

async function run(label, viewport, extra = {}) {
	const context = await browser.newContext({ viewport, ...extra });
	if (label === 'desktop') await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
	const page = await context.newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#app', { timeout: 10000 }); await sleep(400);
	const open = async (f, sel = '#viewer .csvsc .csvr') => {
		await page.evaluate((f) => { const b = document.createElement('button'); b.dataset.fp = f; b.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; document.body.append(b); b.click(); b.remove(); }, f);
		await page.waitForSelector(sel, { timeout: 15000 }); await sleep(300);
	};
	const close = async () => { await page.evaluate(() => document.querySelector('#viewer .vclose').click()); await sleep(200); };
	const info = () => page.$eval('#viewer .csvinfo', (e) => e.textContent);
	const ready = () => waitFor(async () => !/Reading|Loading/.test(await info()), { timeout: 20000 });
	const col = (c) => page.$$eval(`#viewer .csvc[data-c="${c}"]`, (els) => els.sort((a, b) => a.dataset.r - b.dataset.r).map((e) => e.textContent));
	const heads = () => page.$$eval('#viewer .csvth .csvtl', (els) => els.map((e) => e.textContent));
	const cellAt = (r, c) => page.$(`#viewer .csvc[data-r="${r}"][data-c="${c}"]`);

	// ---- other files keep their messages (a CSV branch in renderFile must not swallow them) ----
	if (label === 'desktop') {
		await open(BIN, '#viewer .vmsg'); check('desktop: a binary file still says so', /Not a text file/.test(await page.textContent('#viewer .vmsg')), await page.textContent('#viewer .vmsg'));
		await open(BIGTXT, '#viewer .vmsg'); check('desktop: a text file over 2 MB still says it is too big', /Too big to show here/.test(await page.textContent('#viewer .vmsg')), await page.textContent('#viewer .vmsg'));
		await close();
	}
	// ---- the messy file ----
	await open(MESSY); await ready();
	check(`${label}: header names from the first row (BOM gone), ragged rows make a 5th column`, JSON.stringify(await heads()) === JSON.stringify(['Name', 'Note', 'Amount', 'Script', 'E']), JSON.stringify(await heads()));
	check(`${label}: rows and columns counted, blank line skipped`, /^5 rows · 5 columns · uneven rows/.test(await info()), await info());
	check(`${label}: quoted comma and doubled quotes read`, (await col(0))[0] === 'Smith, John' && (await col(1))[0] === 'said "hi"\r\nthen left', JSON.stringify((await col(1))[0]));
	const html = await page.evaluate(() => ({ img: document.querySelectorAll('#viewer .csvwrap img, #viewer .csvwrap script').length, pwned: window.__pwned || 0, text: [...document.querySelectorAll('#viewer .csvc[data-c="3"]')].map((e) => e.textContent).join('|') }));
	check(`${label}: HTML in cells stays text`, html.img === 0 && !html.pwned && html.text.includes('<img src=x') && html.text.includes('<script>'), JSON.stringify(html));
	check(`${label}: a column of numbers is aligned right`, await page.$eval('#viewer .csvc[data-c="2"]', (e) => e.classList.contains('num') && getComputedStyle(e).textAlign === 'right'));
	if (label === 'desktop') {
		const amount = () => page.click('#viewer .csvth[data-c="2"] .csvtl');
		await amount(); await sleep(300);
		check('desktop: sort ascending: numbers as numbers, empty last', JSON.stringify(await col(2)) === JSON.stringify(['-17', '99', '1,200', '1234.5', '']), JSON.stringify(await col(2)));
		await amount(); await sleep(300);
		check('desktop: then descending, empty still last', JSON.stringify(await col(2)) === JSON.stringify(['1234.5', '1,200', '99', '-17', '']), JSON.stringify(await col(2)));
		check('desktop: the header says so (aria-sort)', await page.$eval('#viewer .csvth[data-c="2"]', (e) => e.getAttribute('aria-sort')) === 'descending');
		await amount(); await sleep(300);
		check('desktop: a third click: the file order again', (await col(0))[0] === 'Smith, John' && (await col(0))[4] === 'Long');
		await page.fill('#viewer .csvq', 'jane'); await sleep(500);
		check('desktop: the quick filter keeps the matching rows', JSON.stringify(await col(0)) === '["Jane"]' && /^1 of 5 rows/.test(await info()), await info());
		await page.fill('#viewer .csvq', ''); await sleep(500);
		await page.click('#viewer .csvhdr'); await sleep(400);
		check('desktop: header off: lettered columns, the first row is data', (await heads())[0] === 'A' && (await col(0))[0] === 'Name' && /^6 rows/.test(await info()), await info());
		await page.click('#viewer .csvhdr'); await sleep(400);
		// copy: one cell, then a block (shift-click), tab-separated
		await (await cellAt(0, 0)).click(); await page.keyboard.press('Control+c'); await sleep(300);
		check('desktop: Ctrl+C copies the cell', await page.evaluate(() => navigator.clipboard.readText()) === 'Smith, John');
		check('desktop: the bar shows the whole value', (await page.$eval('#viewer .csvval', (e) => e.textContent)) === 'Smith, John' && (await page.$eval('#viewer .csvref', (e) => e.textContent)).startsWith('Name · row 1'));
		await (await cellAt(1, 2)).click({ modifiers: ['Shift'] }); await page.keyboard.press('Control+c'); await sleep(300);
		check('desktop: a block copies as TSV (quoted where needed)', await page.evaluate(() => navigator.clipboard.readText()) === 'Smith, John\t"said ""hi""\r\nthen left"\t1234.5\nJane\tplain\t"1,200"'.replace('"1,200"', '1,200'), JSON.stringify(await page.evaluate(() => navigator.clipboard.readText())));
		await page.keyboard.press('ArrowDown'); await sleep(100);
		check('desktop: arrows move the selection', await page.$eval('#viewer .csvc.cur', (e) => e.dataset.r) === '2');
		// column width: drag a header's edge
		const w0 = await page.$eval('#viewer .csvth[data-c="0"]', (e) => e.offsetWidth), rz = await (await page.$('#viewer .csvth[data-c="0"] .tblrz')).boundingBox();
		await page.mouse.move(rz.x + rz.width / 2, rz.y + rz.height / 2); await page.mouse.down(); await page.mouse.move(rz.x + 60, rz.y + 10, { steps: 4 }); await page.mouse.up(); await sleep(200);
		const w1 = await page.$eval('#viewer .csvth[data-c="0"]', (e) => e.offsetWidth);
		check('desktop: dragging a header edge widens the column', w1 >= w0 + 50, `${w0} -> ${w1}`);
		// Source, rainbow on (default), off, and back to the table
		await page.click('#viewer .vsrcbtn'); await page.waitForSelector('#viewer pre.vsrc.rainbow .rb0', { timeout: 5000 });
		check('desktop: Source is coloured by column by default', await page.$$eval('#viewer pre.vsrc .rb1', (e) => e.length) >= 5 && !(await page.$('#viewer pre.vsrc img')));
		await page.click('#viewer .vrainbow'); await sleep(400);
		check('desktop: the rainbow switch makes it plain (kept)', !(await page.$('#viewer pre.vsrc.rainbow')) && await page.evaluate(() => localStorage.getItem('csv-rainbow')) === '0');
		await page.click('#viewer .vrainbow'); await sleep(400);
		await page.click('#viewer .vsrcbtn'); await page.waitForSelector('#viewer .csvsc .csvr');
		check('desktop: back to the table', true);
		// ---- hidden columns (Ben, 2026-12-10) ----
		const hideB = '#viewer .csvth[data-c="1"] .csvhide';
		// (waited for: the table was just redrawn, and its 120 ms fade may still be running on a busy box; a button that stays shown fails)
		const hideOp = () => page.$eval(hideB, (e) => getComputedStyle(e).opacity);
		await waitFor(async () => (await hideOp()) === '0', { timeout: 3000 });
		check('desktop: the hide button is out of sight until the header is hovered', (await hideOp()) === '0', await hideOp());
		await page.hover('#viewer .csvth[data-c="1"] .csvtl'); await sleep(250);
		check('desktop: hovering a header discloses its hide button', await page.$eval(hideB, (e) => getComputedStyle(e).opacity) === '1');
		await page.click(hideB); await sleep(300);
		check('desktop: Hide: the column leaves the table, the chip counts it', JSON.stringify(await heads()) === JSON.stringify(['Name', 'Amount', 'Script', 'E']) && (await page.textContent('#viewer .csvcolb')) === 'Columns · 1 hidden' && / 4 of 5 columns/.test(await info()), JSON.stringify(await heads()) + ' ' + await info());
		await page.focus('#viewer .csvth[data-c="3"]'); await page.keyboard.press('Delete'); await sleep(300);
		check('desktop: Delete on a focused header hides it too', JSON.stringify(await heads()) === JSON.stringify(['Name', 'Amount', 'E']));
		await page.click('#viewer .csvcolb'); await page.waitForSelector('#viewer .csvcolmenu');
		const menuItems = () => page.$$eval('#viewer .csvcolmenu .csvcoll > *', (els) => els.map((e) => (e.classList.contains('csvcoldiv') ? '---' : (e.querySelector('input').checked ? '+' : '-') + e.textContent)));
		check('desktop: Columns lists the hidden first, a divider, then the shown in file order', JSON.stringify(await menuItems()) === JSON.stringify(['-Note', '-Script', '---', '+Name', '+Amount', '+E']), JSON.stringify(await menuItems()));
		await page.click('#viewer .csvcolmenu input[data-c="1"]'); await sleep(300);
		check('desktop: ticking a hidden column puts it back in its place', JSON.stringify(await heads()) === JSON.stringify(['Name', 'Note', 'Amount', 'E']) && JSON.stringify(await menuItems()) === JSON.stringify(['-Script', '---', '+Name', '+Note', '+Amount', '+E']), JSON.stringify(await heads()));
		await page.keyboard.press('Escape'); await sleep(200);
		check('desktop: Esc closes the list, not the viewer', !(await page.$('#viewer .csvcolmenu')) && await page.isVisible('#viewer .csvsc'));
		await page.fill('#viewer .csvq', 'onerror'); await sleep(500);
		check('desktop: the filter does not search hidden columns, and says so', /^0 of 5 rows.*hidden columns not searched/.test(await info()), await info());
		await page.fill('#viewer .csvq', ''); await sleep(500);
		await (await cellAt(0, 0)).click(); await sleep(150); await (await cellAt(0, 2)).click({ modifiers: ['Shift'] }); await page.keyboard.press('Control+c'); await sleep(300);
		check('desktop: a copied block leaves the hidden column out', await page.evaluate(() => navigator.clipboard.readText()) === 'Smith, John\t"said ""hi""\r\nthen left"\t1234.5', JSON.stringify(await page.evaluate(() => navigator.clipboard.readText())));
		await close(); await open(MESSY); await ready();
		check('desktop: hidden columns are kept for the file', JSON.stringify(await heads()) === JSON.stringify(['Name', 'Note', 'Amount', 'E']) && JSON.parse(await page.evaluate(() => localStorage.getItem('csv-hidden')))[MESSY]?.c?.join() === '3', await page.evaluate(() => localStorage.getItem('csv-hidden')));
		await page.click('#viewer .csvcolb'); await page.click('#viewer .csvshowall'); await sleep(300);
		check('desktop: Show all', (await heads()).length === 5 && (await page.textContent('#viewer .csvcolb')) === 'Columns');
		await page.keyboard.press('Escape'); await sleep(100);
		await page.click('#viewer .csvth[data-c="2"] .csvtl'); await sleep(300); await page.hover('#viewer .csvth[data-c="2"] .csvtl'); await page.click('#viewer .csvth[data-c="2"] .csvhide'); await sleep(400);
		check('desktop: hiding the sorted column puts the file order back', (await col(0))[0] === 'Smith, John' && !(await page.$('#viewer .csvth[aria-sort="ascending"], #viewer .csvth[aria-sort="descending"]')), JSON.stringify(await col(0)));
		await page.click('#viewer .csvcolb'); await page.click('#viewer .csvshowall'); await sleep(300); await page.keyboard.press('Escape'); await sleep(100);
		await page.hover('#viewer .csvth[data-c="3"] .csvtl'); await page.click('#viewer .csvth[data-c="3"] .csvhide'); await sleep(200); // hidden again for the inline preview below
		await close();

		// ---- a semicolon file with decimal commas ----
		await open(SEMI); await ready();
		check('desktop: semicolons found; a quoted ; stays in the cell; decimal commas read as numbers', (await col(0))[2] === 'Kiwi; grün' && await page.$eval('#viewer .csvth[data-c="1"]', (e) => e.classList.contains('num')), JSON.stringify(await col(0)));
		await close();

		// ---- place kept through a close; summary and chart ----
		await open(MID); await ready();
		await page.evaluate(() => { const s = document.querySelector('#viewer .csvsc'); s.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); s.scrollTop = 28 * 1500; });
		// the row numbers on screen, waited for (not a fixed 300 ms): the rows are drawn on the next frame, and a reopened table puts its place back once the worker has read the file
		const rowsOnScreen = () => page.$$eval('#viewer .csvn', (e) => e.map((x) => +x.textContent.replace(/,/g, '')).filter((n) => n > 0));
		await waitFor(async () => (await rowsOnScreen()).includes(1500), { timeout: 5000 });
		const top0 = await rowsOnScreen();
		await close(); await open(MID); await ready();
		await waitFor(async () => (await rowsOnScreen()).includes(1500), { timeout: 5000 });
		const top1 = await rowsOnScreen();
		check('desktop: a closed table opens at the same rows', top1.includes(1500) && top0.includes(1500), `${top0.slice(0, 2)} / ${top1.slice(0, 2)}`);
		// ---- its own text size (Ben, 2026-12-10: "pinch zoom not working on table view") ----
		const zst = () => page.evaluate(() => { const r = document.querySelector('#viewer .csvr'), th = document.querySelector('#viewer .csvth[data-c="2"]'), p = document.querySelector('#viewer .csvbar .mdzpill'); return { rh: r.offsetHeight, w: th.offsetWidth, fs: parseFloat(getComputedStyle(document.querySelector('#viewer .csvc')).fontSize), pill: p && !p.hidden ? p.textContent : null, top: Math.min(...[...document.querySelectorAll('#viewer .csvn')].filter((e) => e.getBoundingClientRect().top >= document.querySelector('#viewer .csvbody').getBoundingClientRect().top - 1 + document.querySelector('#viewer .csvsc').scrollTop * 0 && e.getBoundingClientRect().top >= document.querySelector('#viewer .csvhead').getBoundingClientRect().bottom - 2).map((e) => +e.textContent.replace(/,/g, ''))) }; });
		const z0 = await zst(); const box = await (await page.$('#viewer .csvsc')).boundingBox();
		await page.mouse.move(box.x + 200, box.y + 200);
		await page.keyboard.down('Control'); for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await sleep(80); } await page.keyboard.up('Control'); await sleep(300); // ⌃+wheel: a mouse wheel's notches, 5% each
		const z1 = await zst();
		check('desktop: ⌃+wheel over the table sizes it: taller rows, wider columns, bigger text, the % pill in its toolbar', z1.rh > z0.rh && z1.w > z0.w && z1.fs > z0.fs && /^1[12]\d%$/.test(z1.pill || ''), JSON.stringify([z0, z1]));
		check('desktop: the row at the top stays the same', Math.abs(z1.top - z0.top) <= 1, `${z0.top} -> ${z1.top}`);
		await page.keyboard.press('Control+='); await sleep(200);
		check('desktop: ⌃+ steps it up', parseInt((await zst()).pill) === parseInt(z1.pill) + 5, (await zst()).pill);
		await close(); await open(MID); await ready(); await sleep(300);
		check('desktop: the size is kept for the file', (await zst()).pill === `${parseInt(z1.pill) + 5}%`, (await zst()).pill);
		await page.keyboard.press('Control+0'); await sleep(200);
		check('desktop: ⌃0 back to 100% (the pill goes)', (await zst()).pill === null && (await zst()).rh === z0.rh);
		check('desktop: no summary until it is switched on', !(await page.$('#viewer .csvsum')));
		await page.click('#viewer .csvsumb'); await page.waitForSelector('#viewer .csvsum .csvmini path', { timeout: 10000 });
		check('desktop: Summary: a histogram and the range for a column of numbers', /^0 – 3K/.test(await page.$eval('#viewer .csvsum[data-sc="0"] .csvsl', (e) => e.textContent)), await page.$eval('#viewer .csvsum[data-sc="0"] .csvsl', (e) => e.textContent));
		await page.click('#viewer .csvsum[data-sc="1"]'); await page.waitForSelector('#viewer .csvhist path', { timeout: 10000 });
		check('desktop: a summary opens its column chart', (await page.$eval('#viewer .csvref', (e) => e.textContent)).startsWith('sq'));
		const hb = await (await page.$('#viewer .csvhist')).boundingBox(); await page.mouse.move(hb.x + 3, hb.y + hb.height - 5); await sleep(100);
		check('desktop: hovering a bar reads its range and count', /^0 – .*rows? \(/.test(await page.$eval('#viewer .csvread', (e) => e.textContent)), await page.$eval('#viewer .csvread', (e) => e.textContent));
		await page.click('#viewer .csvsumb'); await sleep(200); await page.evaluate(() => localStorage.removeItem('csv-summary'));
		await close();

		// ---- 30 MB: the first rows at once, then Load all ----
		const t0 = Date.now(); await open(BIG); const first = Date.now() - t0;
		await waitFor(async () => /first .* rows of about/.test(await info()), { timeout: 15000 });
		check('desktop: 30 MB: the first rows show at once with an estimate, and a Load all button', first < 5000 && await page.isVisible('#viewer .csvall'), `${first} ms · ${await info()}`);
		await page.click('#viewer .csvall'); await waitFor(async () => (await info()).startsWith(BIG_ROWS.toLocaleString() + ' rows'), { timeout: 30000 });
		check('desktop: Load all: every row counted', (await info()).startsWith(BIG_ROWS.toLocaleString() + ' rows'), await info());
		await page.click('#viewer .csvth[data-c="1"] .csvtl'); await page.click('#viewer .csvth[data-c="1"] .csvtl'); await sleep(1500);
		check('desktop: sorted descending over every row', (await col(1))[0] === '99999.5', JSON.stringify((await col(1)).slice(0, 2)));
		await (await cellAt(0, 0)).click(); await page.keyboard.press('Control+End'); await sleep(800);
		const last = await page.$eval('#viewer .csvc.cur', (e) => { const b = e.getBoundingClientRect(), s = document.querySelector('#viewer .csvsc').getBoundingClientRect(); return { r: +e.dataset.r, inView: b.bottom <= s.bottom + 1 && b.top >= s.top }; });
		check('desktop: Ctrl+End reaches the last row, in view (scaled scroll)', last.r === BIG_ROWS - 1 && last.inView, JSON.stringify(last));
		await close();

		// ---- inline preview in a Markdown file ----
		await page.evaluate(() => localStorage.setItem('md-inline', '1'));
		await open(DOC, '#viewer .vmd');
		await page.evaluate(() => document.querySelectorAll('#viewer .inldoc').forEach((d) => { d.open = true; }));
		await page.waitForSelector('#viewer .csvinl table', { timeout: 10000 }); await sleep(500);
		const inl = await page.$$eval('#viewer .csvinl', (els) => els.map((e) => ({ rows: e.querySelectorAll('tbody tr').length, cols: e.querySelectorAll('thead th').length - 1, note: e.querySelector('.inlnote').textContent, more: Boolean(e.querySelector('button')), img: e.querySelectorAll('img, script').length })));
		check('desktop: inline previews are tables of the first rows, HTML as text, hidden columns left out', inl.length === 2 && inl[0].rows === 5 && inl[0].cols === 4 && /1 hidden/.test(inl[0].note) && !inl[0].more && inl[0].img === 0 && inl[1].rows === 12 && inl[1].more && /^12 of 200\+ rows/.test(inl[1].note), JSON.stringify(inl));
		await page.click('#viewer .csvinl .csvchip'); await sleep(200);
		check('desktop: More rows shows up to 200', await page.$$eval('#viewer .csvinl', (els) => els[1].querySelectorAll('tbody tr').length) === 200);
		await page.evaluate(() => localStorage.removeItem('md-inline'));
		await close();
	} else {
		// ---- phone: a tap selects, a second tap opens the value, a long press selects a block ----
		const tap = async (r, c) => { const b = await (await cellAt(r, c)).boundingBox(); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await sleep(250); };
		await tap(0, 1);
		check('phone: a tap selects the cell and shows its value', await page.isVisible('#viewer .csvcbar') && (await page.$eval('#viewer .csvval', (e) => e.textContent)).startsWith('said "hi"'));
		await tap(0, 1);
		check('phone: a second tap opens all of it', await page.$eval('#viewer .csvcbar', (e) => e.classList.contains('open')));
		const b = await (await cellAt(2, 2)).boundingBox();
		await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true })); }, { x: b.x + 10, y: b.y + 10 });
		await sleep(650);
		await page.evaluate(({ x, y }) => { document.elementFromPoint(x, y).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true })); }, { x: b.x + 10, y: b.y + 10 });
		await sleep(200);
		check('phone: a long press selects up to that cell', (await page.$eval('#viewer .csvref', (e) => e.textContent)) === '3 × 2 cells', await page.$eval('#viewer .csvref', (e) => e.textContent));
		const hdr = await (await page.$('#viewer .csvth[data-c="0"]')).boundingBox();
		await page.evaluate(({ x, y }) => { document.elementFromPoint(x, y).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true })); }, { x: hdr.x + 10, y: hdr.y + 10 });
		await sleep(650);
		await page.evaluate(({ x, y }) => { document.elementFromPoint(x, y).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true })); }, { x: hdr.x + 10, y: hdr.y + 10 });
		await sleep(200);
		check('phone: a long press on a header shows its hide button (and does not sort)', await page.$eval('#viewer .csvth[data-c="0"] .csvhide', (e) => getComputedStyle(e).opacity) === '1' && await page.$eval('#viewer .csvth[data-c="0"]', (e) => e.getAttribute('aria-sort')) === 'none');
		const hbb = await (await page.$('#viewer .csvth[data-c="0"] .csvhide')).boundingBox(); await page.touchscreen.tap(hbb.x + hbb.width / 2, hbb.y + hbb.height / 2); await sleep(300);
		check('phone: tapping it hides the column', (await heads())[0] === 'Note', JSON.stringify(await heads()));
		await page.evaluate(() => localStorage.removeItem('csv-hidden'));
		// a two-finger pinch on the table sizes it (js/md-zoom.js's touch path; the page itself does not zoom)
		const rh0 = await page.$eval('#viewer .csvr', (e) => e.offsetHeight);
		await page.evaluate(() => {
			const sc = document.querySelector('#viewer .csvsc'), r = sc.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + 150;
			const t = (id, x) => new Touch({ identifier: id, target: sc, clientX: x, clientY: cy });
			const fire = (type, d) => sc.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t(0, cx - d), t(1, cx + d)], changedTouches: [t(0, cx - d), t(1, cx + d)] }));
			fire('touchstart', 50); fire('touchmove', 60); fire('touchmove', 75);
			setTimeout(() => fire('touchend', 75), 100);
		});
		await sleep(400);
		const pz = await page.evaluate(() => ({ rh: document.querySelector('#viewer .csvr').offsetHeight, pill: document.querySelector('#viewer .csvbar .mdzpill')?.textContent, vz: visualViewport.scale }));
		check('phone: a pinch on the table sizes the table, not the page', pz.rh > rh0 && /^1[45]\d%$/.test(pz.pill || '') && pz.vz === 1, JSON.stringify({ rh0, ...pz }));
		await page.evaluate(() => document.querySelector('#viewer .csvbar .mdzpill')?.click()); await sleep(200);
		const scroll = await page.$eval('#viewer .csvsc', (e) => ({ sw: e.scrollWidth, cw: e.clientWidth, ta: getComputedStyle(e).touchAction }));
		check('phone: the table scrolls sideways inside itself', scroll.sw > scroll.cw && /pan-x/.test(scroll.ta), JSON.stringify(scroll));
		await close();
	}
	await context.close();
}

try {
	await run('desktop', { width: 1280, height: 800 });
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
