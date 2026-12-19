// node test/e2e-outline.mjs [port] — the file viewer's Outline panel for PDFs and Word files (Ben, 2026-12-04), desktop and phone.
// As e2e-office.mjs: the page runs against a SCRIPTED chat whose /api/file (and the live-refresh check) go to a THROWAWAY instance of
// this checkout's server, so poppler and LibreOffice really read the fixtures in test/fixtures/outline/ (made with LibreOffice from
// HTML: headings.docx has "heading 1"/"heading 2" styles, bookmarks.pdf is it exported with bookmarks, plain.pdf without, big.docx
// has 10 chapters of 20 topics) plus a generated PDF with one font size (no outline: pages) and the office deck.
// Checks: a docx lists its heading styles (both levels, which its own bookmarks miss) in a column beside the pages; an entry jumps to
// its heading, scrolling marks the section read; zoomed in, a jump still lands; a live refresh keeps the zoom, the place and the
// panel; ⌃⇧O toggles and on/off is kept; bookmarks.pdf lists its bookmarks and switches to Pages with thumbnails; plain.pdf finds
// its headings by size; a PDF with neither lists pages; a deck lists slides; a long outline opens folded and unfolds by click and
// keys; on the phone the panel slides over the pages, an entry jumps and closes it, the scrim closes it. Needs soffice and bwrap.
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, statSync, mkdtempSync, copyFileSync, rmSync, utimesSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';
import { pdf } from './pdf.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-888888888888';
const INSTANCE = path.join(import.meta.dirname, 'instance.sh');

const F = mkdtempSync(path.join(os.tmpdir(), 'outline-e2e-'));
for (const f of ['headings.docx', 'bookmarks.pdf', 'plain.pdf', 'big.docx']) copyFileSync(path.join(import.meta.dirname, 'fixtures', 'outline', f), path.join(F, f));
copyFileSync(path.join(import.meta.dirname, 'fixtures', 'office', 'deck.pptx'), path.join(F, 'deck.pptx'));
writeFileSync(path.join(F, 'scan.pdf'), pdf(['just some text', 'all one size'], 3));

const started = spawnSync('bash', [INSTANCE, 'start'], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }

const status = { id: SID, cwd: F, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Outline test', since: null, activity: null };
let seq = 0; const subs = new Set(), sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };
const proxy = async (req, res) => {
	const chunks = []; for await (const c of req) chunks.push(c);
	const r = await fetch(new URL(req.url, env.BASE), { method: req.method, headers: { 'accept-encoding': 'identity', 'content-type': req.headers['content-type'] || 'application/json' }, body: chunks.length ? Buffer.concat(chunks) : undefined });
	const h = {}; for (const k of ['content-type', 'content-security-policy', 'x-content-type-options', 'content-disposition', 'cache-control']) if (r.headers.get(k)) h[k] = r.headers.get(k);
	res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
};
const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Outline', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/file' || p === '/api/files/check') return proxy(req, res); // the real server's answers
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

const NAMES = ['headings.docx', 'bookmarks.pdf', 'plain.pdf', 'scan.pdf', 'deck.pptx', 'big.docx'];
const REPLY = ['The files:', '', ...NAMES.map((n) => `- \`${F}/${n}\``)].join('\n');
const browser = await launch();
const errors = [];

// the panel's state as the page sees it
const ost = (page) => page.evaluate(() => {
	const w = document.querySelector('#viewer .zdocwrap'); if (!w) return null;
	const toc = w.querySelector('.otoc'), panel = w.querySelector('.otpanel'), box = w.querySelector('.zdoc');
	const rows = [...w.querySelectorAll('.otr')].filter((r) => r.offsetParent);
	const pr = panel.getBoundingClientRect(), br = box.getBoundingClientRect();
	return { ...w._outlineState(), btn: document.querySelector('#viewer .vtocbtn')?.getAttribute('aria-pressed'), cls: w.className, head: w.querySelector('.othd')?.innerText.replace(/\s+/g, ' ').trim(), labels: rows.map((r) => r.querySelector('.otl').textContent), lvs: rows.map((r) => Number(r.style.getPropertyValue('--lv'))), on: w.querySelector('.oti.on .otl')?.textContent || null, shownToc: getComputedStyle(toc).display !== 'none', panelLeft: Math.round(pr.left), panelRight: Math.round(pr.right), panelW: Math.round(pr.width), boxLeft: Math.round(br.left), boxW: Math.round(br.width), scrim: getComputedStyle(w.querySelector('.otscrim')).display !== 'none', doc: w._state() };
});
// how far below the top of the pages box the entry's spot is now (what a jump aims at: about 8 px)
const spot = (page, label) => page.evaluate((t) => {
	const w = document.querySelector('#viewer .zdocwrap'), row = [...w.querySelectorAll('.otr')].find((r) => r.querySelector('.otl').textContent === t);
	const it = row._n.it, im = w.querySelectorAll('.zpg')[it.p - 1], r = im.getBoundingClientRect();
	return Math.round(r.top + it.y * r.height - w.querySelector('.zdoc').getBoundingClientRect().top);
}, label);
const entry = (page, label) => page.locator('#viewer .otr .oti', { has: page.locator('.otl', { hasText: new RegExp(`^${label.replace(/[.()]/g, '\\$&')}$`) }) });
async function openFile(page, name) {
	await page.locator(`#log code.fileref[data-fp="${F}/${name}"]`).first().click();
	await page.waitForSelector('#viewer:not([hidden]) .zdocwrap .zpg', { timeout: 30000 });
	await page.waitForFunction(() => document.querySelector('#viewer .zdocwrap')?._state().fitW > 0, null, { timeout: 5000 });
	await sleep(200);
}
const outlineOn = async (page) => { await page.locator('#viewer .vtocbtn').click(); await page.waitForFunction(() => document.querySelector('#viewer .zdocwrap .otin .oti, #viewer .zdocwrap .otin .otnone:not(:empty)') && !/Loading/.test(document.querySelector('#viewer .zdocwrap .otin').textContent), null, { timeout: 30000 }); await sleep(250); };
const closeViewer = async (page) => { await page.keyboard.press('Escape'); await sleep(300); };

async function desktop() {
	const label = 'desktop';
	const dctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }); await dctx.addInitScript(() => localStorage.setItem('media-open', 'pane')); // the outline in the pane (a PDF clicked in the chat would open in the media overlay, js/media-overlay.js)
	const page = await dctx.newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) { push({ t: 'user', uuid: 'u1', text: 'show me' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }); }
	await page.waitForSelector(`#log code.fileref[data-fp="${F}/big.docx"]`, { timeout: 10000 });

	// a Word file: its heading styles, in a column beside the pages
	await openFile(page, 'headings.docx');
	await page.evaluate(() => document.documentElement.style.setProperty('--view-w', '900px')); await sleep(300);
	let o = await ost(page);
	check(`${label} docx: an Outline button, off at first`, o.btn === 'false' && !o.on && !o.shownToc, JSON.stringify(o));
	await outlineOn(page);
	o = await ost(page);
	check(`${label} docx: both heading levels from the file's styles (its bookmarks have only the second)`, o.n === 16 && o.labels[0] === '1. Introduction' && o.labels[1] === '1.1 Introduction part 1' && o.lvs[0] === 0 && o.lvs[1] === 1 && /Headings · 16/.test(o.head), JSON.stringify({ n: o.n, l: o.labels.slice(0, 3), lv: o.lvs.slice(0, 3), head: o.head }));
	check(`${label} docx: a column left of the pages, kept on for this browser`, o.shownToc && !/onarrow/.test(o.cls) && o.panelRight <= o.boxLeft + 1 && o.panelW >= 160 && o.panelW <= 262 && o.side === true, JSON.stringify(o));
	await entry(page, '3.2 Testing part 2').click(); await sleep(350);
	let at = await spot(page, '3.2 Testing part 2'); o = await ost(page);
	check(`${label} docx: an entry jumps to its heading on its page, and is marked`, at >= 0 && at <= 20 && o.on === '3.2 Testing part 2', `at ${at}, on ${o.on}`);
	await page.evaluate(() => { const w = document.querySelector('#viewer .zdocwrap'), row = [...w.querySelectorAll('.otr')].find((r) => r.querySelector('.otl').textContent === '2.1 Design part 1'); const it = row._n.it, im = w.querySelectorAll('.zpg')[it.p - 1], box = w.querySelector('.zdoc'); box.scrollTop += im.getBoundingClientRect().top + it.y * im.getBoundingClientRect().height - box.getBoundingClientRect().top - 2; });
	await sleep(250);
	check(`${label} docx: scrolling the pages marks the section being read`, (await ost(page)).on === '2.1 Design part 1', (await ost(page)).on);
	{ // the column's width (Ben, 2026-12-09): its grip drags it, the pages lay out again beside it; a double-click puts the default back
		const gs = () => page.evaluate(() => { const w = document.querySelector('#viewer .zdocwrap'), g = w.querySelector('.otgrip'), r = g.getBoundingClientRect(), box = w.querySelector('.zdoc'), pg = w.querySelector('.zpg'); return { w: Math.round(w.querySelector('.otoc').getBoundingClientRect().width), x: r.left + r.width / 2, y: r.top + r.height / 2, shown: getComputedStyle(g).display !== 'none', top: g === document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), boxL: Math.round(box.getBoundingClientRect().left), pgW: Math.round(pg.getBoundingClientRect().width), kept: localStorage.getItem('outline-width') }; });
		const a0 = await gs();
		await page.mouse.move(a0.x, a0.y); await page.mouse.down(); for (let i = 1; i <= 5; i++) await page.mouse.move(a0.x + i * 16, a0.y); await page.mouse.up(); await sleep(400);
		const a1 = await gs();
		check(`${label} docx: dragging the column's grip widens it, the pages box moves over and its pages fit again`, a0.shown && a0.top && Math.abs(a1.w - a0.w - 80) <= 3 && a1.boxL - a0.boxL >= 77 && a1.pgW < a0.pgW && a1.kept === String(a1.w), JSON.stringify([a0, a1]));
		await page.mouse.dblclick(a1.x + 0, a1.y); await sleep(400);
		const a2 = await gs();
		check(`${label} docx: a double-click on the grip puts the default width back`, Math.abs(a2.w - a0.w) <= 1 && a2.kept === null, JSON.stringify(a2));
	}
	await page.locator('#viewer .zdoc').focus(); await page.keyboard.press('+'); await page.keyboard.press('+'); await sleep(450);
	await entry(page, '4.1 Results part 1').click(); await sleep(350);
	at = await spot(page, '4.1 Results part 1'); o = await ost(page);
	check(`${label} docx: zoomed in (${Math.round(o.doc.s * 100)}%), a jump still lands on the heading`, o.doc.s > 2 && at >= 0 && at <= 20 && o.on === '4.1 Results part 1', `at ${at} ${JSON.stringify(o.doc)}`);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/outline-${label}-docx.png` });
	await closeViewer(page);

	// a PDF with bookmarks; a live refresh keeps zoom, place and panel; Pages with thumbnails
	await openFile(page, 'bookmarks.pdf'); await sleep(300);
	await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading'), null, { timeout: 20000 });
	o = await ost(page);
	check(`${label} pdf: kept on, the next PDF opens with its outline: its 12 bookmarks`, o.on !== undefined && o.btn === 'true' && o.n === 12 && /Bookmarks · 12/.test(o.head) && o.labels[0] === '1.1 Introduction part 1', JSON.stringify({ n: o.n, head: o.head, l: o.labels.slice(0, 2) }));
	await page.locator('#viewer .zdoc').focus(); await page.keyboard.press('+'); await sleep(400);
	await entry(page, '3.1 Testing part 1').click(); await sleep(400);
	// 40 px into the section: the jump puts its heading at the very top, where the refresh's allowed drift (under 30 px, checked below) could
	// mark the section before it (2026-12-19: back 14 px under load, "2.3 Design part 3" marked)
	await page.evaluate(() => { document.querySelector('#viewer .zdoc').scrollTop += 40; });
	await waitFor(async () => (await ost(page)).on === '3.1 Testing part 1', { timeout: 3000 });
	const before = await ost(page);
	const t = new Date(); utimesSync(path.join(F, 'bookmarks.pdf'), t, t); // "changed on disk": the viewer polls and redraws in place
	await page.waitForSelector('#viewer .vlive', { timeout: 8000 }).catch(() => {});
	await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading') && document.querySelector('#viewer .zdocwrap')._state().fitW > 0, null, { timeout: 15000 }).catch(() => {});
	await sleep(500);
	const after = await ost(page);
	check(`${label} pdf: a live refresh redrew it`, (await page.locator('#viewer .vlive').count()) > 0);
	check(`${label} pdf: …keeping the zoom and the place on the page`, Math.abs(after.doc.s - before.doc.s) < 0.01 && Math.abs(after.doc.top - before.doc.top) < 30, `${JSON.stringify(before.doc)} -> ${JSON.stringify(after.doc)}`);
	check(`${label} pdf: …and the outline open, the same section marked`, after.shownToc && after.on === '3.1 Testing part 1', `${after.on}`);
	await page.locator('#viewer .otsw').click(); await sleep(400);
	o = await ost(page);
	check(`${label} pdf: Pages lists every page with a thumbnail`, o.n === 8 && /Pages · 8/.test(o.head) && o.labels[0] === 'Page 1', JSON.stringify({ n: o.n, head: o.head, l: o.labels.slice(0, 2) }));
	await page.waitForFunction(() => [...document.querySelectorAll('#viewer .otth')].some((i) => i.complete && i.naturalWidth > 0), null, { timeout: 15000 }).catch(() => {});
	check(`${label} pdf: the thumbnails load as they come into view (not all at once)`, await page.evaluate(() => { const t = [...document.querySelectorAll('#viewer .otth')]; return t.some((i) => i.naturalWidth > 0) && t.length === 8; }));
	await entry(page, 'Page 6').click(); await sleep(350);
	at = await page.evaluate(() => { const w = document.querySelector('#viewer .zdocwrap'); return Math.round(w.querySelectorAll('.zpg')[5].getBoundingClientRect().top - w.querySelector('.zdoc').getBoundingClientRect().top); });
	check(`${label} pdf: a page jumps to its top`, at >= 0 && at <= 20, String(at));
	await page.locator('#viewer .otsw').click(); await sleep(200); // back to Bookmarks for the next file
	await page.locator('#viewer .zdoc').focus(); await page.keyboard.press('0');
	await closeViewer(page);

	// no outline: headings by size; neither: pages; a deck: slides
	await openFile(page, 'plain.pdf'); await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading'), null, { timeout: 20000 }); o = await ost(page);
	check(`${label} pdf without bookmarks: headings found by type size, nested`, o.n === 16 && /Headings · 16/.test(o.head) && o.labels[0] === '1. Introduction' && o.lvs[1] === 1, JSON.stringify({ n: o.n, head: o.head, l: o.labels.slice(0, 2), lv: o.lvs.slice(0, 2) }));
	await closeViewer(page);
	await openFile(page, 'scan.pdf'); await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading'), null, { timeout: 20000 }); o = await ost(page);
	check(`${label} pdf with neither: its pages, no switch`, o.n === 3 && /Pages · 3/.test(o.head) && o.labels.join() === 'Page 1,Page 2,Page 3' && (await page.locator('#viewer .otsw').count()) === 0, JSON.stringify({ n: o.n, head: o.head, l: o.labels }));
	await closeViewer(page);
	await openFile(page, 'deck.pptx'); await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading'), null, { timeout: 30000 }); o = await ost(page);
	check(`${label} deck: its slides ("Slide N" bookmarks are not an outline)`, o.n === 3 && /Slides · 3/.test(o.head) && o.labels[0] === 'Slide 1', JSON.stringify({ n: o.n, head: o.head, l: o.labels }));
	await closeViewer(page);

	// a long outline: folded to its chapters; a click or → unfolds, ← folds
	await openFile(page, 'big.docx'); await page.waitForFunction(() => !/Loading/.test(document.querySelector('#viewer .otin')?.textContent || 'Loading'), null, { timeout: 40000 }); o = await ost(page);
	check(`${label} long outline: 210 entries open folded to the 10 chapters`, o.n === 210 && o.shown === 10 && o.labels[9] === 'Chapter 10' && (await page.locator('#viewer .otc[aria-expanded="false"]').count()) === 10, JSON.stringify({ n: o.n, shown: o.shown, l: o.labels.slice(0, 3) }));
	await page.locator('#viewer .otr', { hasText: 'Chapter 3' }).locator('.otc').click(); await sleep(150);
	o = await ost(page);
	await page.evaluate(() => { const r = [...document.querySelectorAll('#viewer .otl')].find((x) => x.textContent === 'Topic 3.1'); r.textContent = 'A very long entry that goes on and on well past the width of any outline column at all'; });
	check(`${label} long outline: a long entry does not widen the column`, (await ost(page)).panelW <= 262, String((await ost(page)).panelW));
	await page.evaluate(() => { const r = [...document.querySelectorAll('#viewer .otl')].find((x) => x.textContent.startsWith('A very long entry')); r.textContent = 'Topic 3.1'; });
	check(`${label} long outline: unfolding a chapter shows its 20 topics, drawn only now`, o.shown === 30 && o.labels[3] === 'Topic 3.1', JSON.stringify({ shown: o.shown, l: o.labels.slice(2, 5) }));
	await entry(page, 'Chapter 5').focus(); await page.keyboard.press('ArrowRight'); await sleep(100);
	o = await ost(page); const unf = o.shown;
	await page.keyboard.press('ArrowDown'); await sleep(50);
	const focused = await page.evaluate(() => document.activeElement?.querySelector?.('.otl')?.textContent);
	await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await sleep(100);
	o = await ost(page);
	check(`${label} long outline: → unfolds, ↓ walks into it, ← goes to the parent and folds it`, unf === 50 && focused === 'Topic 5.1' && o.shown === 30, JSON.stringify({ unf, focused, shown: o.shown }));
	// ⌃⇧O toggles, and off is kept
	await page.keyboard.press('Control+Shift+KeyO'); await sleep(200);
	o = await ost(page);
	check(`${label}: ⌃⇧O turns it off, and off is kept`, !o.shownToc && o.btn === 'false' && (await page.evaluate(() => localStorage.getItem('md-outline'))) === null, JSON.stringify({ cls: o.cls, btn: o.btn }));
	await page.keyboard.press('Control+Shift+KeyO'); await sleep(200);
	check(`${label}: ⌃⇧O turns it back on`, (await ost(page)).shownToc);
	// a middling pane (620 px): the column takes room from the pages, but the pane, not the pages, decides column or slide-over
	await page.evaluate(() => document.documentElement.style.setProperty('--view-w', '620px')); await sleep(400);
	o = await ost(page);
	check(`${label} 620 px pane: still a column (the pages narrower than 480 px beside it)`, o.shownToc && !/onarrow/.test(o.cls) && !o.narrow && o.boxW < 480, JSON.stringify({ cls: o.cls, boxW: o.boxW }));
	await page.locator('#viewer .vtocbtn').click(); await sleep(250);
	o = await ost(page);
	check(`${label} 620 px pane: the button turns the column off, and off is kept`, !o.shownToc && (await page.evaluate(() => localStorage.getItem('md-outline'))) === null, JSON.stringify({ cls: o.cls }));
	await page.locator('#viewer .vtocbtn').click(); await sleep(250);
	await page.evaluate(() => document.documentElement.style.setProperty('--view-w', '622px')); await sleep(300);
	check(`${label} 620 px pane: on again, a small resize leaves it open`, (await ost(page)).shownToc && (await page.evaluate(() => localStorage.getItem('md-outline'))) === '1');
	// a narrow pane: it slides over the pages instead
	await page.evaluate(() => document.documentElement.style.setProperty('--view-w', '420px')); await sleep(400);
	o = await ost(page);
	check(`${label} narrow pane: a kept column does not slide over the pages by itself`, !o.shownToc && o.btn === 'false', JSON.stringify({ cls: o.cls }));
	await page.locator('#viewer .vtocbtn').click(); await sleep(350);
	o = await ost(page);
	check(`${label} narrow pane: the button slides it over the pages, with a scrim`, o.shownToc && /onarrow/.test(o.cls) && o.scrim && o.panelLeft <= o.boxLeft + 1 && o.boxW > 380, JSON.stringify(o));
	await page.keyboard.press('Escape'); await sleep(250);
	check(`${label} narrow pane: Esc closes it, not the viewer`, !(await ost(page)).shownToc && (await page.locator('#viewer').isVisible()));
	await page.evaluate(() => document.documentElement.style.removeProperty('--view-w'));
	await page.evaluate(() => localStorage.removeItem('md-outline'));
	await closeViewer(page);
	await page.close();
}

async function phone() {
	const label = 'phone';
	const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await page.waitForSelector(`#log code.fileref[data-fp="${F}/headings.docx"]`, { timeout: 10000 });
	await page.locator(`#log code.fileref[data-fp="${F}/headings.docx"]`).first().tap();
	await page.waitForSelector('#viewer:not([hidden]) .zdocwrap .zpg', { timeout: 30000 }); await sleep(400);
	// the header's button, or the shade's strip when the header is hidden (split)
	const strip = (await page.locator('#viewer .vstoc').isVisible().catch(() => false)) ? 1 : 0, head = await page.locator('#viewer .vtocbtn').isVisible().catch(() => false);
	check(`${label}: an Outline button within reach (header or the shade's strip)`, strip > 0 || head, `strip ${strip} head ${head}`);
	if (strip) await page.locator('#viewer .vstoc').tap(); else { await page.evaluate(() => document.querySelector('#viewer .vtocbtn').scrollIntoView()); await page.locator('#viewer .vtocbtn').tap(); }
	await page.waitForFunction(() => document.querySelector('#viewer .zdocwrap .otin .oti'), null, { timeout: 30000 }); await sleep(400);
	let o = await ost(page);
	check(`${label}: the outline slides over the pages (not a column), most of the width`, o.shownToc && /onarrow/.test(o.cls) && o.scrim && o.panelW >= 300 && o.panelW <= 340 && o.n === 16, JSON.stringify({ cls: o.cls, w: o.panelW, n: o.n, boxW: o.boxW }));
	check(`${label}: opening it there is not remembered`, (await page.evaluate(() => localStorage.getItem('md-outline'))) === null);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/outline-${label}-open.png` });
	await entry(page, '2.2 Design part 2').tap(); await sleep(450);
	const at = await spot(page, '2.2 Design part 2'); o = await ost(page);
	check(`${label}: tapping an entry jumps to its heading and closes the panel`, !o.shownToc && at >= 0 && at <= 20, `at ${at} ${o.cls}`);
	if (strip) await page.locator('#viewer .vstoc').tap(); else await page.locator('#viewer .vtocbtn').tap();
	await sleep(350);
	check(`${label}: reopened, the section read is marked`, (await ost(page)).on === '2.2 Design part 2', (await ost(page)).on);
	await page.mouse.click(370, 500); await sleep(300); // the scrim, right of the panel
	check(`${label}: a tap on the scrim closes it`, !(await ost(page)).shownToc && (await page.locator('#viewer').isVisible()));
	if (strip) await page.locator('#viewer .vstoc').tap(); else await page.locator('#viewer .vtocbtn').tap();
	await sleep(350);
	await page.locator('#viewer .vsclose:visible, #viewer .vclose:visible').first().tap(); await sleep(500);
	await page.locator(`#log code.fileref[data-fp="${F}/headings.docx"]`).first().tap();
	await page.waitForSelector('#viewer:not([hidden]) .zdocwrap .otoc', { state: 'attached', timeout: 30000 }); await sleep(500);
	check(`${label}: left open and the file opened again, it starts closed`, !(await ost(page)).shownToc, (await ost(page))?.cls);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/outline-${label}-closed.png` });
	await page.close();
}

try { await desktop(); await phone(); } catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
