// node test/e2e-media-overlay.mjs [port] — the media overlay (js/media-overlay.js; Ben, 2026-12-10: "clicking inline media link/preview on
// desktop should first open an overlay viewer where it would normally open the file explorer, with a button to open in file explorer pane",
// then "only for media photos and such", "handled systematically", and on the card "we should try to minimize black shutter box").
// Desktop: a picture clicked in a reply opens over the chat (the chat's scroll and width unchanged), sized to the picture (no empty bars),
// header with the count, previous/next, Open in file pane, pop-out and download; ← → step through the chat's media (four in one reply,
// wrapping), a trackpad swipe steps too; Tab stays inside; Esc and the scrim close it and focus goes back to the preview; Open in file pane
// keeps a picture's zoom and a 300-page PDF's page; a big picture fits the window; Markdown still opens in the pane; ⌘-click still opens a
// window; Settings "File pane" turns it off. Phone: the full-screen viewer as before; there and in the pane a swipe, ← → and the side buttons
// step through the chat's pictures (js/picture-steps.js).
// Scripted backend like e2e-md-inline.mjs. VENDOR_MODULES=~/.local/opt/build/app/node_modules when the checkout has none.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3992;
const SID = '11111111-2222-4333-8444-666666666666';
const DIR = '/tmp/mov', WIDE = `${DIR}/wide.png`, TALL = `${DIR}/tall.png`, PDF = `${DIR}/report.pdf`, BIG = `${DIR}/big.png`, NOTES = `${DIR}/notes.md`;
// a real PNG (w x h, one colour), so the browser decodes it and lays it out at its size
function png(w, h, rgb) {
	const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
	const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])]);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const PICS = { [WIDE]: png(1600, 500, [40, 120, 200]), [TALL]: png(400, 900, [200, 120, 40]), [BIG]: png(6000, 4000, [90, 160, 90]) };
const PAGE = png(600, 800, [250, 250, 250]);
const status = { id: SID, cwd: DIR, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Media overlay test', since: null, activity: null };
let seq = 0; const subs = new Set(); const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };
const FILLER = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of an earlier reply, to give the chat something to scroll.`).join('\n\n');

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, b) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Mov', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/files/check') return json(200, { states: {} });
	if (p === '/api/file') {
		const fp = url.searchParams.get('path');
		if (url.searchParams.get('text')) return json(404, { error: 'no text layer here' });
		if (url.searchParams.get('page')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PAGE); }
		if (url.searchParams.get('raw')) { if (PICS[fp]) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PICS[fp]); } res.writeHead(404); return res.end(); }
		if (PICS[fp]) return json(200, { path: fp, name: path.basename(fp), size: PICS[fp].length, mtime: 1, kind: 'image' });
		if (fp === PDF) return json(200, { path: fp, name: 'report.pdf', size: 9e6, mtime: 1, kind: 'pdf', pages: 300 });
		if (fp === NOTES) return json(200, { path: fp, name: 'notes.md', size: 40, mtime: 1, kind: 'markdown', text: '# Notes\n\nSome notes.\n' });
		return json(404, { error: 'not found' });
	}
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

function script() {
	push({ t: 'user', uuid: 'u0', text: 'earlier' });
	push({ t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: FILLER }] });
	push({ t: 'result', uuid: 'r0' });
	push({ t: 'user', uuid: 'u1', text: 'show me' });
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `The wide one: [wide](${WIDE})\n\nThe tall one: \`${TALL}\`\n\nThe report: [report](${PDF})\n\nThe big one: [big](${BIG})\n\nAnd [the notes](${NOTES}).` }] });
	push({ t: 'result', uuid: 'r1' });
}

const errors = [];
async function open(browser, label, viewport, init = '', more = {}) {
	const context = await browser.newContext({ viewport, ...more });
	if (init) await context.addInitScript(init);
	const page = await context.newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) script();
	await page.waitForSelector('#log .inl-image img', { timeout: 8000 });
	await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#log .inl-image img')].every((i) => i.complete && i.naturalWidth)), { timeout: 8000 });
	await page.evaluate(() => { const l = document.getElementById('log'); l.scrollTop = l.scrollHeight; });
	await sleep(400);
	return { page, context };
}
const ov = (page) => page.evaluate(() => {
	const v = document.getElementById('viewer'), app = document.getElementById('app'), log = document.getElementById('log'), chat = document.getElementById('chat');
	const r = v && !v.hidden ? v.getBoundingClientRect() : null, z = v?.querySelector('.zpic'), img = z?.querySelector('img'), zr = z?.getBoundingClientRect(), ir = img?.getBoundingClientRect();
	return { open: Boolean(v && !v.hidden), overlay: Boolean(v?.classList.contains('voverlay')), dialog: v?.getAttribute('role') === 'dialog' && v?.getAttribute('aria-modal') === 'true', voverlaid: app.classList.contains('voverlaid'), viewing: app.classList.contains('viewing'),
		scrim: Boolean(document.querySelector('.voscrim:not([hidden])')), count: v?.querySelector('.vcount')?.textContent || null, path: v?.querySelector('.vpath')?.textContent || '',
		btns: ['vprev', 'vnext', 'vpane', 'vtab', 'vdl', 'vclose'].filter((c) => v?.querySelector('.' + c)), logTop: Math.round(log.scrollTop), chatW: Math.round(chat.getBoundingClientRect().width),
		box: r && { w: Math.round(r.width), h: Math.round(r.height), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }, pic: zr && ir && img.complete ? { bw: Math.round(zr.width), bh: Math.round(zr.height), iw: Math.round(ir.width), ih: Math.round(ir.height), s: z._state?.().s } : null,
		focusIn: v?.contains(document.activeElement) || false, extra: ['.vpin', '.vraw'].some((c) => v?.querySelector(c)?.offsetWidth), active: document.activeElement?.className || document.activeElement?.tagName };
});
const picReady = (page, name) => waitFor(() => ov(page).then((x) => x.path.endsWith(name) && x.pic && x.pic.iw > 0), { timeout: 6000 }).then(Boolean);
const bars = (x) => x.pic ? { x: x.pic.bw - x.pic.iw, y: x.pic.bh - x.pic.ih } : null;

async function desktop(browser) {
	const label = 'desktop';
	const { page, context } = await open(browser, label, { width: 1300, height: 900 });
	// the picture in view first, scrolled the way a person does (the chat keeps itself at the end otherwise): Playwright's click would
	// scroll it there itself, which is not the overlay's doing
	await page.mouse.move(700, 400);
	for (let i = 0; i < 60; i++) { const bb = await page.locator('#log .inl-image img').first().boundingBox(); if (bb && bb.y > 120 && bb.y + bb.height < 800) break; await page.mouse.wheel(0, bb && bb.y > 400 ? 120 : -120); await sleep(40); }
	await sleep(500);
	let base = await ov(page);
	await page.locator('#log .inl-image img').first().click();
	await picReady(page, 'wide.png'); await sleep(300);
	let s = await ov(page);
	check(`${label}: a picture clicked in the reply opens in the overlay, not the pane`, s.open && s.overlay && s.dialog && s.voverlaid && !s.viewing && s.scrim, JSON.stringify(s));
	check(`${label}: the chat behind keeps its scroll place and its width`, s.logTop === base.logTop && s.chatW === base.chatW, JSON.stringify([base.logTop, s.logTop, base.chatW, s.chatW]));
	check(`${label}: header: count 1 / 4 (the reply's four media, not the Markdown), previous, next, Open in file pane, pop out, download, close; no pin or raw file`, s.count === '1 / 4' && s.btns.length === 6 && !s.extra, JSON.stringify([s.count, s.btns]));
	let b = bars(s);
	check(`${label}: the wide picture fills its box: no empty bars (within 4 px)`, b && Math.abs(b.x) <= 4 && Math.abs(b.y) <= 4, JSON.stringify(s.pic));
	const cover = await page.evaluate(() => [[20, 450], [1280, 450], [650, 20], [650, 880]].map(([x, y]) => document.elementFromPoint(x, y)?.className));
	check(`${label}: the scrim covers everything around it (the chat, the sidebar, the message bar)`, cover.every((c) => c === 'voscrim'), JSON.stringify(cover));
	check(`${label}: centred in the window`, Math.abs(s.box.cx - 650) <= 2 && Math.abs(s.box.cy - 450) <= 2, JSON.stringify(s.box));
	check(`${label}: focus is inside the overlay`, s.focusIn, s.active);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/media-overlay-wide.png` });
	// → steps to the tall picture: the box takes its shape
	await page.keyboard.press('ArrowRight'); await picReady(page, 'tall.png'); await sleep(350);
	s = await ov(page); b = bars(s);
	check(`${label}: → steps to the next media (2 / 4, the tall picture), still in the overlay`, s.count === '2 / 4' && s.overlay, JSON.stringify([s.count, s.path]));
	check(`${label}: the tall picture: its box is its height, no bars above or below; at most the header's minimum width beside it`, b && Math.abs(b.y) <= 4 && s.box.w <= 560, JSON.stringify(s.pic));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/media-overlay-tall.png` });
	await page.keyboard.press('ArrowLeft'); await picReady(page, 'wide.png');
	await page.keyboard.press('ArrowLeft'); await picReady(page, 'big.png'); await sleep(350);
	s = await ov(page); b = bars(s);
	check(`${label}: ← wraps round to the last (4 / 4): the 6000×4000 picture fits the window, no bars`, s.count === '4 / 4' && s.box.w <= 1300 * 0.94 + 1 && s.box.h <= 900 * 0.92 + 1 && b && Math.abs(b.x) <= 4 && Math.abs(b.y) <= 4, JSON.stringify([s.box, s.pic]));
	// a two-finger swipe on a trackpad steps too (big → wide)
	await page.mouse.move(650, 450);
	for (let i = 0; i < 6; i++) { await page.mouse.wheel(40, 0); await sleep(16); }
	await picReady(page, 'wide.png'); s = await ov(page);
	check(`${label}: a trackpad swipe sideways steps once`, s.count === '1 / 4', s.count);
	await sleep(300);
	// Tab stays inside
	const where = [];
	for (let i = 0; i < 24; i++) { await page.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab'); where.push(await page.evaluate(() => document.getElementById('viewer').contains(document.activeElement))); }
	check(`${label}: Tab and Shift+Tab never leave the overlay`, where.every(Boolean), JSON.stringify(where));
	// Esc closes: focus back on the preview it came from, chat unchanged
	await page.keyboard.press('Escape'); await sleep(300);
	s = await ov(page);
	const back = await page.evaluate(() => Boolean(document.activeElement?.closest('#log .inl-image')));
	check(`${label}: Esc closes it; focus back on the picture's preview; chat scroll unchanged`, !s.open && !s.voverlaid && !s.scrim && back && s.logTop === base.logTop, JSON.stringify({ s, back }));
	// the scrim closes it
	await page.locator('#log .inl-image img').nth(1).click(); await picReady(page, 'tall.png');
	await page.mouse.click(20, 20); await sleep(300);
	s = await ov(page);
	check(`${label}: a click outside (on the scrim) closes it`, !s.open && !s.voverlaid, JSON.stringify(s));
	// Open in file pane keeps a picture's zoom
	await page.locator('#log .inl-image img').first().click(); await picReady(page, 'wide.png'); await sleep(300);
	await page.keyboard.press('+'); await sleep(300); await page.keyboard.press('+'); await sleep(350);
	const z0 = (await ov(page)).pic.s;
	await page.locator('#viewer .vpane').click(); await sleep(500);
	s = await ov(page);
	check(`${label}: Open in file pane: the viewer becomes the pane (the chat narrows), overlay controls gone`, s.open && !s.overlay && s.viewing && !s.voverlaid && !s.scrim && !s.btns.includes('vpane') && !s.count && !s.dialog, JSON.stringify(s));
	check(`${label}: ... and the picture keeps its zoom`, z0 > 2 && Math.abs(s.pic.s - z0) < 0.02, JSON.stringify([z0, s.pic]));
	// in the pane, a click on another picture opens there (the pane is already open), not in an overlay
	await page.locator('#log .inl-image img').nth(1).click(); await picReady(page, 'tall.png'); s = await ov(page);
	check(`${label}: with the pane open, another picture opens in the pane`, s.viewing && !s.overlay, JSON.stringify(s));
	await page.keyboard.press('Escape'); await sleep(300);
	// Open in file pane keeps a long PDF's page
	await page.locator(`#log a[data-fp="${PDF}"]`).click();
	await page.waitForSelector('#viewer .zdoc img.zpg', { timeout: 6000 }); await sleep(600);
	s = await ov(page);
	const pw = await page.evaluate(() => { const z = document.querySelector('#viewer .zdoc'), im = z.querySelector('img.zpg'); return { box: z.clientWidth, page: Math.round(im.getBoundingClientRect().width), path: document.querySelector('#viewer .vpath b').getBoundingClientRect().width }; });
	check(`${label}: a 300-page PDF opens in the overlay at a reading width, the full height, its pages filling the width, the name readable`, s.overlay && s.count === '3 / 4' && s.box.w >= 820 && s.box.h >= 820 && pw.box - pw.page < 40 && pw.path > 60, JSON.stringify([s.box, pw]));
	await page.evaluate(() => { const z = document.querySelector('#viewer .zdoc'); const im = z.querySelectorAll('img.zpg')[40]; z.scrollTop += im.getBoundingClientRect().top - z.getBoundingClientRect().top + 30; });
	await sleep(500);
	const p0 = await page.evaluate(() => document.querySelector('#viewer .zdocwrap')._place?.());
	await page.locator('#viewer .vpane').click(); await sleep(800);
	const p1 = await page.evaluate(() => document.querySelector('#viewer .zdocwrap')._place?.());
	s = await ov(page);
	check(`${label}: Open in file pane keeps the PDF's page`, s.viewing && p0 && p1 && p0.page === p1.page && p0.page >= 39 && Math.abs(p0.f - p1.f) < 0.1, JSON.stringify([p0, p1]));
	await page.keyboard.press('Escape'); await sleep(300);
	// the first click ever is a double click (the module still loading): one overlay, one scrim
	const c3 = await open(browser, label, { width: 1300, height: 900 });
	await c3.page.locator('#log .inl-image img').first().dblclick(); await picReady(c3.page, 'wide.png'); await sleep(300);
	const scrims = await c3.page.evaluate(() => document.querySelectorAll('.voscrim').length);
	s = await ov(c3.page);
	check(`${label}: a double click on the first open: one overlay, one scrim`, s.overlay && scrims === 1, JSON.stringify({ scrims, s: s.overlay }));
	// a text file opened from inside the overlay (a link, Back, ⌃G, a pin) moves it to the pane
	await c3.page.evaluate((n) => document.querySelector(`#log a[data-fp="${n}"]`).click(), NOTES);
	await c3.page.waitForSelector('#viewer .vmd .prose', { timeout: 5000 }); await sleep(200); s = await ov(c3.page);
	check(`${label}: Markdown opened while the overlay is up goes to the pane, the overlay's size and scrim gone`, s.viewing && !s.overlay && !s.scrim && !(await c3.page.evaluate(() => document.getElementById('viewer').style.width)), JSON.stringify(s));
	await c3.page.keyboard.press('Escape'); await sleep(300);
	// a sheet opened over the overlay keeps its own focus
	await c3.page.locator('#log .inl-image img').first().click(); await picReady(c3.page, 'wide.png');
	const sheetFocus = await c3.page.evaluate(async () => { const b = document.createElement('button'); b.textContent = 'x'; document.getElementById('sheet').append(b); document.getElementById('sheet').hidden = false; b.focus(); await new Promise((r) => setTimeout(r, 50)); const ok = document.activeElement === b; b.remove(); document.getElementById('sheet').hidden = true; return ok; });
	check(`${label}: a sheet opened over the overlay keeps its focus`, sheetFocus);
	await c3.page.locator('#viewer .view-body').focus();
	// the window narrowed to a phone's layout: the same viewer, shown the narrow way
	await c3.page.setViewportSize({ width: 800, height: 900 }); await sleep(400); s = await ov(c3.page);
	check(`${label}: narrowed under 900 px: the overlay becomes the full-screen viewer, no scrim`, s.open && s.viewing && !s.overlay && !s.scrim && !s.voverlaid, JSON.stringify(s));
	await c3.context.close();
	// Markdown is not media: straight to the pane
	await page.locator(`#log a[data-fp="${NOTES}"]`).click(); await page.waitForSelector('#viewer .vmd .prose', { timeout: 5000 }); s = await ov(page);
	check(`${label}: a Markdown link opens in the pane as before`, s.viewing && !s.overlay && !s.scrim, JSON.stringify(s));
	await page.keyboard.press('Escape'); await sleep(300);
	// ⌘-click still opens a window of its own
	await page.evaluate(() => { window.__opens = []; window.open = (u) => { window.__opens.push(u); return { closed: true, focus() {} }; }; });
	await page.locator('#log .inl-image img').first().click({ modifiers: ['Meta'] }); await sleep(300);
	s = await ov(page); const opens = await page.evaluate(() => window.__opens);
	check(`${label}: ⌘-click still opens the picture in a window, no overlay`, !s.open && opens.length === 1 && opens[0].includes(encodeURIComponent(WIDE)), JSON.stringify({ opens, s }));
	await context.close();
	// Settings: File pane
	const c2 = await open(browser, label, { width: 1300, height: 900 }, "localStorage.setItem('media-open', 'pane')");
	await c2.page.locator('#log .inl-image img').first().click(); await picReady(c2.page, 'wide.png'); s = await ov(c2.page);
	check(`${label}: Settings "File pane": pictures open in the pane`, s.viewing && !s.overlay, JSON.stringify(s));
	await c2.context.close();
}
async function phone(browser) {
	const { page, context } = await open(browser, 'phone', { width: 393, height: 852 });
	await page.locator('#log .inl-image img').first().click(); await picReady(page, 'wide.png'); const s = await ov(page);
	check('phone: the full-screen viewer as before, no overlay', s.open && s.viewing && !s.overlay && !s.scrim, JSON.stringify(s));
	await context.close();
	// from one picture to the next (js/picture-steps.js): a finger, the keys, the buttons; pictures only (three here), no wrapping
	const t = await open(browser, 'touch', { width: 393, height: 852 }, '', { isMobile: true, hasTouch: true }), pg = t.page, cdp = await t.context.newCDPSession(pg);
	const swipe = async (dx, dy = 0) => { const pt = (k) => [{ x: 196 + dx * k, y: 420 + dy * k }]; await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(0) }); for (let k = 1; k <= 8; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(k / 8) }); await sleep(16); } await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(450); };
	const at = () => pg.evaluate(() => { const v = document.getElementById('viewer'), z = v.querySelector('.zpic'); return { open: !v.hidden, n: v.querySelector('.pcount')?.textContent || null, name: v.querySelector('.vpath b')?.textContent, moved: z?.style.translate || '', s: z?._state?.().s, back: !v.querySelector('.vback')?.disabled }; });
	await pg.locator('#log .inl-image img').first().click(); await picReady(pg, 'wide.png'); await sleep(250);
	let a = await at(); check('touch: the header counts the chat\'s pictures', a.n === '1 of 3' && a.name === 'wide.png', JSON.stringify(a));
	await swipe(140); a = await at(); check('touch: a swipe right on the first picture stays there, springs back, and does not close the viewer', a.open && a.n === '1 of 3' && !a.moved, JSON.stringify(a));
	await swipe(-140); a = await at(); check('touch: a swipe left goes to the next picture', a.n === '2 of 3' && a.name === 'tall.png' && a.back, JSON.stringify(a));
	await pg.evaluate(() => { const b = document.querySelector('#viewer .view-body'); b.focus(); }); await pg.keyboard.press('+'); await sleep(300); const z = (await at()).s;
	await swipe(-140); a = await at(); check('touch: zoomed in, a drag pans and does not step', z > 1.2 && a.n === '2 of 3', JSON.stringify([z, a]));
	await pg.keyboard.press('0'); await sleep(300); await swipe(-140); a = await at(); check('touch: the next picture is at fit size', a.n === '3 of 3' && a.name === 'big.png' && a.s === 1, JSON.stringify(a));
	await swipe(-140); a = await at(); check('touch: no wrapping after the last picture', a.n === '3 of 3' && !a.moved, JSON.stringify(a));
	await swipe(140); a = await at(); check('touch: a swipe right goes back one', a.n === '2 of 3', JSON.stringify(a));
	await pg.locator('#viewer .vback').click(); await picReady(pg, 'big.png'); await sleep(250); a = await at(); check('touch: Back opens the picture seen before', a.n === '3 of 3' && a.name === 'big.png', JSON.stringify(a));
	await swipe(0, 260); a = await at(); check('touch: a swipe down still closes the viewer', !a.open, JSON.stringify(a));
	await t.context.close();
	// the file pane on a desktop (Settings: File pane): keys and the side buttons
	const d = await open(browser, 'pane', { width: 1300, height: 900 }, "localStorage.setItem('media-open', 'pane')"), dp = d.page, n = () => dp.evaluate(() => document.querySelector('#viewer .pcount')?.textContent);
	await dp.locator('#log .inl-image img').first().click(); await picReady(dp, 'wide.png'); await sleep(250);
	await dp.keyboard.press('ArrowRight'); await picReady(dp, 'tall.png'); const k1 = await n(); await dp.keyboard.press('ArrowLeft'); await picReady(dp, 'wide.png'); const k2 = await n(); await dp.keyboard.press('ArrowLeft'); await sleep(300); const k3 = await n();
	check('pane: → and ← step, and stop at the first', k1 === '2 of 3' && k2 === '1 of 3' && k3 === '1 of 3', JSON.stringify([k1, k2, k3]));
	await dp.hover('#viewer .zpic'); await sleep(250); const vis = await dp.evaluate(() => ['.pprev', '.pnext'].map((c) => { const b = document.querySelector('#viewer ' + c); return b.hidden ? 'hidden' : Number(getComputedStyle(b).opacity) > 0.5; }));
	await dp.locator('#viewer .pnext').click(); await picReady(dp, 'tall.png'); check('pane: the buttons show on hover, only where there is a picture that way, and step', vis[0] === 'hidden' && vis[1] === true && (await n()) === '2 of 3', JSON.stringify([vis, await n()]));
	if (process.env.SHOT) { await dp.hover('#viewer .zpic'); await sleep(250); console.log('IMG pane ' + (await dp.screenshot({ type: 'jpeg', quality: 70 })).toString('base64')); }
	await d.context.close();
}

// a one-page PDF whose page just fits the overlay's height, with classic scrollbars (Ben, 2026-12-18: "this preview jitters"): the scrollbar
// came and went every frame (its width narrowed the page, which then fit; gone, the page was 3 px too tall again). The box keeps the
// scrollbar's room (.zdoc scrollbar-gutter), so the page holds one width.
async function onePage() {
	const b = await launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
	try {
		const { page } = await open(b, 'one-page PDF', { width: 1139, height: 1357 });
		await page.route((u) => u.pathname === '/api/file' && u.searchParams.get('path') === PDF && !u.searchParams.get('page') && !u.searchParams.get('text'), (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path: PDF, name: 'report.pdf', size: 9e5, mtime: 1, kind: 'pdf', pages: 1 }) }));
		await page.locator(`#log a[data-fp="${PDF}"]`).click();
		await page.waitForSelector('#viewer.voverlay .zpg[data-ok]', { timeout: 5000 }); await sleep(800);
		const w = await page.evaluate(() => new Promise((res) => { const seen = new Set(); let n = 0; const f = () => { seen.add(document.querySelector('#viewer .zdoc')?.clientWidth); if (++n < 60) requestAnimationFrame(f); else res([...seen]); }; f(); }));
		// still the edge case: the page's column within a few px of the box's height (else the check passes without testing anything)
		const edge = await page.evaluate(() => { const z = document.querySelector('#viewer .zdoc'); return z.scrollHeight - z.clientHeight; });
		check('a one-page PDF that just fits the overlay holds one width with classic scrollbars (no scrollbar flicker)', w.length === 1 && Math.abs(edge) < 24, JSON.stringify({ widths: w, edge }));
	} finally { await b.close(); }
}

if (process.env.MOV_SERVE) { script(); console.log(`serving the scripted backend on ${PORT} (MOV_SERVE: no browsers, for a look in a real browser)`); await new Promise(() => {}); }
try {
	const cr = await launch();
	await desktop(cr);
	await phone(cr);
	await cr.close();
	await onePage();
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
server.close();
summary();
