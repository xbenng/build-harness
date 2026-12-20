// node test/e2e-zoom.mjs [port] — pictures in the file viewer zoom inside their own box (zoomPic() in app.js) while the page never
// zooms: desktop double-click, ⌃+wheel (Chrome's trackpad pinch), Safari's gesture events (synthetic here), drag/scroll to pan,
// + − 0 keys, the fit button; phone: a real two-finger pinch (CDP touch), one-finger pan without closing the viewer, double-tap
// back to fit, at fit a swipe right steps to the chat's picture before and a pull down closes the viewer; a picture attached to a message opens in the same viewer. PDFs (zoomDoc()):
// pages as pictures, ⌃+wheel/gesture/keys/double-click/pinch zoom about the pointer, sharper pages once settled (a failed one keeps
// the last good page), native scrolling, swipe-away at fit, the framed fallback for a PDF the server cannot draw.
// Scripted backend like e2e-tool-thumbs.mjs. VENDOR_MODULES=~/.local/opt/build/app/node_modules when the checkout has none.
// WEBKIT_EXE=<pw_run.sh> also runs the desktop part in WebKit (see CLAUDE.md "Safari spinner" for that engine).
import http from 'node:http';
import os from 'node:os';
import zlib from 'node:zlib';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, webkit, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-888888888888';

// a 1600 x 1000 picture with a pattern, so a zoomed screenshot shows something
function png(w, hgt) {
	const rows = [];
	for (let y = 0; y < hgt; y++) {
		const row = Buffer.alloc(1 + w * 3);
		for (let x = 0; x < w; x++) { const c = ((x >> 5) + (y >> 5)) & 1; row[1 + x * 3] = c ? 230 : (x * 255) / w; row[2 + x * 3] = c ? 230 : (y * 255) / hgt; row[3 + x * 3] = c ? 230 : 120; }
		rows.push(row);
	}
	const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hgt, 4); ihdr[8] = 8; ihdr[9] = 2;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const PIC = png(1600, 1000), PAGE = png(850, 1100);
const widths = []; // page widths the viewer asked for
const status = { id: SID, cwd: '/tmp/zoom-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Zoom test', since: null, activity: null };
let seq = 0; const subs = new Set(); const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };
const ATT = `/uploads/${SID}/attached.png`;

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Zoom', models: [] })}\n\n`);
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
	if (p === '/api/file') {
		const fp = url.searchParams.get('path');
		if (/\.pdf$/.test(fp)) {
			if (url.searchParams.get('page')) { widths.push(Number(url.searchParams.get('w'))); if (url.searchParams.get('w') === '3200') { res.writeHead(500); return res.end(); } /* the sharpest render fails here */ res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PAGE); }
			if (url.searchParams.get('raw')) { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF-1.4\n%%EOF\n'); }
			return json(200, { path: fp, name: path.basename(fp), size: 1000, kind: 'pdf', pages: /noren/.test(fp) ? null : 3 }); // "noren": the server could not render it
		}
		if (url.searchParams.get('raw')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PIC); }
		return json(200, { path: fp, name: path.basename(fp), size: PIC.length, kind: 'image' });
	}
	if (p === ATT) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PIC); }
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
	push({ t: 'user', uuid: 'u1', text: 'here is a screenshot', images: [ATT] });
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'The chart is in `/tmp/zoom-test/chart.png`.\n\nThe report is [report.pdf](/tmp/zoom-test/report.pdf).' }] });
	push({ t: 'result', uuid: 'res1' });
}

const errors = [];
const state = (page) => page.evaluate(() => document.querySelector('#viewer .zpic')?._state?.());
const boxRect = (page) => page.evaluate(() => { const r = document.querySelector('#viewer .zpic').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const dstate = (page) => page.evaluate(() => document.querySelector('#viewer .zdocwrap')?._state?.());
const docRect = (page) => page.evaluate(() => { const r = document.querySelector('#viewer .zdoc').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
async function openPdf(page) {
	await page.locator('#log .inl img.inlpage').first().click();
	await page.waitForSelector('#viewer .zdocwrap', { timeout: 5000 });
	await page.waitForFunction(() => document.querySelector('#viewer .zpg')?.naturalWidth > 0, null, { timeout: 5000 });
	await sleep(200);
}
const pageScale = (page) => page.evaluate(() => window.visualViewport?.scale ?? 1);

async function open(browser, label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) script();
	await page.waitForSelector('#log .inl img', { timeout: 8000 });
	await sleep(600);
	return page;
}
async function openInline(page) {
	await page.locator('#log .inl img').first().click();
	await page.waitForSelector('#viewer .zpic.ready', { timeout: 5000 });
	await sleep(150);
}
async function closeViewer(page) { await page.keyboard.press('Escape'); await sleep(250); }

async function desktop(browser, label) {
	const page = await open(browser, label, { width: 1300, height: 900 });
	await openInline(page);
	let st = await state(page), b = await boxRect(page);
	check(`${label}: the picture opens fitted inside the viewer`, st.s === 1 && st.iw <= st.bw + 0.5 && st.ih <= st.bh + 0.5 && (Math.abs(st.iw - st.bw) < 1 || Math.abs(st.ih - st.bh) < 1), JSON.stringify(st));
	check(`${label}: no fit button at fit size`, await page.locator('#viewer .zfit').isHidden());
	await page.mouse.dblclick(b.x + b.w / 2, b.y + b.h / 2); await sleep(300);
	st = await state(page);
	check(`${label}: a double-click zooms in`, st.s > 1.5 && (await page.locator('#viewer .zpic.zoomed').count()) === 1, JSON.stringify(st));
	check(`${label}: the fit button shows the zoom`, /^\d+%$/.test(await page.locator('#viewer .zfit').innerText()));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/zoom-${label}-in.png` });
	const t0 = st.tx;
	await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2); await page.mouse.down(); await page.mouse.move(b.x + b.w / 2 + 120, b.y + b.h / 2 + 40, { steps: 6 }); await page.mouse.up(); await sleep(100);
	st = await state(page);
	check(`${label}: dragging pans the zoomed picture`, Math.abs(st.tx - t0 - 120) < 2 || st.tx === 0, `tx ${t0} -> ${st.tx}`);
	await page.keyboard.press('0'); await sleep(300);
	check(`${label}: the 0 key goes back to fit`, (await state(page)).s === 1);
	await page.keyboard.press('+'); await sleep(300);
	check(`${label}: + zooms in`, (await state(page)).s > 1.4);
	await page.keyboard.press('-'); await sleep(300);
	check(`${label}: − zooms out`, (await state(page)).s < 1.01);
	// Chrome/Firefox trackpad pinch = wheel with ctrlKey
	await page.mouse.move(b.x + b.w * 0.3, b.y + b.h * 0.3);
	await page.keyboard.down('Control'); await page.mouse.wheel(0, -60); await page.keyboard.up('Control'); await sleep(200);
	st = await state(page);
	check(`${label}: ⌃+wheel (trackpad pinch) zooms in`, st.s > 1.5, JSON.stringify(st));
	check(`${label}: and the page itself stays at 1x`, (await pageScale(page)) === 1);
	// at this zoom the picture is wider than the pane but not taller, so a scroll can only move it sideways
	const tx1 = st.tx; await page.mouse.wheel(80, 0); await sleep(200);
	check(`${label}: a sideways wheel / two-finger scroll pans the zoomed picture`, Math.abs((await state(page)).tx - (tx1 - 80)) < 1, `tx ${tx1} -> ${(await state(page)).tx}`);
	await page.locator('#viewer .zfit').click(); await sleep(300);
	check(`${label}: the fit button goes back to fit`, (await state(page)).s === 1 && (await page.locator('#viewer .zfit').isHidden()));
	await page.keyboard.press('+'); await sleep(300);
	check(`${label}: after the fit button the keys still work (focus back on the viewer)`, (await state(page)).s > 1.4);
	await page.keyboard.press('0'); await sleep(300);
	await page.keyboard.press('-'); await sleep(300); await page.keyboard.press('-'); await sleep(300);
	st = await state(page);
	check(`${label}: − at fit zooms out below fit, the picture centred`, st.s < 0.5 && st.s >= 0.25 && Math.abs(st.tx - (st.bw - st.iw * st.s) / 2) < 1 && Math.abs(st.ty - (st.bh - st.ih * st.s) / 2) < 1, JSON.stringify(st));
	check(`${label}: zoomed out, the fit button shows the zoom`, /^\d+%$/.test(await page.locator('#viewer .zfit').innerText()));
	for (let i = 0; i < 6; i++) await page.keyboard.press('-');
	await sleep(300);
	check(`${label}: zooming out stops at a quarter of fit`, Math.abs((await state(page)).s - 0.25) < 1e-6, JSON.stringify(await state(page)));
	await page.mouse.dblclick(b.x + b.w / 2, b.y + b.h / 2); await sleep(300);
	check(`${label}: a double-click when zoomed out goes back to fit`, (await state(page)).s === 1 && (await page.locator('#viewer .zfit').isHidden()));
	// a pointer whose up never came (a ⌃-click's menu swallowed it): the context menu forgets it, so a later drag still pans
	await page.evaluate(() => { const z = document.querySelector('#viewer .zpic'); z.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 77, pointerType: 'mouse', button: 0, clientX: 300, clientY: 300, bubbles: true })); z.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
	await page.mouse.dblclick(b.x + b.w / 2, b.y + b.h / 2); await sleep(300);
	const p0 = (await state(page)).tx;
	await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2); await page.mouse.down(); await page.mouse.move(b.x + b.w / 2 + 50, b.y + b.h / 2, { steps: 4 }); await page.mouse.up(); await sleep(100);
	const p1 = await state(page);
	check(`${label}: a stuck pointer is forgotten: a drag still pans (no mouse "pinch")`, Math.abs(p1.tx - p0 - 50) < 2 && p1.s > 1.5, `tx ${p0} -> ${p1.tx}, s ${p1.s}`);
	await page.keyboard.press('0'); await sleep(300);
	// Safari's trackpad pinch: gesture events with a scale (synthetic here; no engine on Linux fires them)
	const g = await page.evaluate(({ x, y }) => {
		const el = document.querySelector('#viewer .zpic img');
		const ev = (type, scale) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(e, { scale: { value: scale }, clientX: { value: x }, clientY: { value: y } }); el.dispatchEvent(e); return e.defaultPrevented; };
		const a = ev('gesturestart', 1), b = ev('gesturechange', 1.6), c = ev('gesturechange', 2.2), d = ev('gestureend', 2.2);
		return { prevented: a && b && c && d, s: document.querySelector('#viewer .zpic')._state().s };
	}, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
	check(`${label}: Safari gesture events zoom the picture and are kept from zooming the page`, g.prevented && Math.abs(g.s - 2.2) < 0.01, JSON.stringify(g));
	const gOut = await page.evaluate(() => { const e = new Event('gesturestart', { bubbles: true, cancelable: true }); document.querySelector('#log').dispatchEvent(e); return e.defaultPrevented; });
	check(`${label}: a gesture elsewhere on the page is no longer blocked (page pinch zoom allowed, Ben 2026-12-02 P4-4)`, !gOut);
	await closeViewer(page);
	check(`${label}: Esc still closes the viewer`, await page.locator('#viewer').isHidden());
	// a picture attached to a message opens in the viewer by its URL
	await page.locator('#log .user .imgs a').first().click();
	await page.waitForSelector('#viewer .zpic.ready', { timeout: 5000 }).catch(() => {});
	const att = await page.evaluate(() => ({ src: document.querySelector('#viewer .zpic img')?.getAttribute('src'), raw: document.querySelector('#viewer .vraw')?.getAttribute('href'), vs: [...document.querySelectorAll('#viewer .vbtn')].some((a) => a.classList.contains('vscode') || a.classList.contains('vtab')), path: document.querySelector('#viewer .vpath')?.textContent }));
	check(`${label}: an attached picture opens in the zoom viewer, not a new tab`, att.src === ATT && att.raw === ATT && !att.vs && /attached\.png/.test(att.path), JSON.stringify(att));
	check(`${label}: no new tab was opened`, page.context().pages().length === 1);
	const sb = await boxRect(page);
	await page.mouse.dblclick(sb.x + sb.w / 2, sb.y + sb.h / 2); await sleep(300);
	check(`${label}: and it zooms`, (await state(page)).s > 1.5);
	await closeViewer(page);
	// a picture that cannot be loaded says so instead of an empty box
	await page.evaluate((u) => { const a = document.createElement('a'); a.href = u; a.dataset.pic = ''; a.textContent = 'x'; document.querySelector('#log').append(a); a.click(); }, `/uploads/${SID}/missing.png`);
	await page.waitForSelector('#viewer .zpic.zerr', { timeout: 5000 }).catch(() => {});
	check(`${label}: a picture that fails to load shows a message`, /Could not load the picture/.test(await page.locator('#viewer').innerText().catch(() => '')));
	await closeViewer(page);
	// PDFs: pages as pictures in a column that zooms
	await openPdf(page);
	let ds = await dstate(page), db = await docRect(page);
	check(`${label} PDF: the viewer shows the pages as pictures, not a frame`, ds.pages === 3 && (await page.locator('#viewer iframe').count()) === 0 && Math.abs(ds.colW - ds.fitW) < 2, JSON.stringify(ds));
	const foc = () => page.evaluate(() => document.activeElement?.tagName + '.' + document.activeElement?.className);
	check(`${label} PDF: the pages have the focus (arrow keys, Page Down)`, /zdoc/.test(await foc()), await foc());
	const w0 = ds.want;
	const px = db.w * 0.3, py = db.h * 0.4, docX = (st) => (st.left + px - 8) / st.s, docY = (st) => (st.top + py - 8) / st.s; // the column sits 8 px in from the box's left and top
	const before = { x: docX(ds), y: docY(ds) };
	await page.mouse.move(db.x + px, db.y + py);
	await page.keyboard.down('Control'); await page.mouse.wheel(0, -80); await page.keyboard.up('Control'); await sleep(150);
	ds = await dstate(page);
	check(`${label} PDF: ⌃+wheel (trackpad pinch) zooms the pages`, ds.s > 1.5 && Math.abs(ds.colW - ds.fitW * ds.s) < 2, JSON.stringify(ds));
	check(`${label} PDF: the spot under the pointer stays put`, Math.abs(docX(ds) - before.x) < 3 && Math.abs(docY(ds) - before.y) < 3, `${JSON.stringify(before)} -> ${docX(ds)},${docY(ds)}`);
	check(`${label} PDF: the page stays at 1x`, (await pageScale(page)) === 1);
	await sleep(500);
	ds = await dstate(page);
	check(`${label} PDF: once the zoom settles the pages are fetched sharper`, ds.want > w0 && widths.includes(ds.want), `${w0} -> ${ds.want}; asked ${[...new Set(widths)]}`);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/zoom-${label}-pdf.png` });
	const top0 = ds.top; await page.mouse.wheel(0, 300); await sleep(300);
	check(`${label} PDF: a plain wheel scrolls the pages`, (await dstate(page)).top > top0);
	await page.keyboard.press('0'); await sleep(200);
	check(`${label} PDF: 0 goes back to fit width`, (await dstate(page)).s === 1 && await page.locator('#viewer .zdocwrap .zfit').isHidden(), await page.evaluate(() => `s ${document.querySelector('#viewer .zdocwrap')._state().s}, focus ${document.activeElement?.tagName}.${document.activeElement?.className}`));
	await page.mouse.dblclick(db.x + db.w / 2, db.y + db.h / 2); await sleep(300);
	check(`${label} PDF: a double-click does not zoom (it only selects a word)`, (await dstate(page)).s === 1);
	await page.keyboard.press('+'); await page.keyboard.press('+'); await sleep(300);
	await page.locator('#viewer .zdocwrap .zfit').click(); await sleep(200);
	check(`${label} PDF: the fit button goes back to fit`, (await dstate(page)).s === 1);
	await page.keyboard.press('+'); await sleep(200);
	check(`${label} PDF: + zooms in (keys work after the fit button)`, (await dstate(page)).s > 1.4);
	await page.keyboard.press('0'); await sleep(200);
	await page.keyboard.press('-'); await sleep(150); await page.keyboard.press('-'); await sleep(200);
	ds = await dstate(page);
	check(`${label} PDF: − at fit zooms out below fit width, the column centred`, ds.s < 0.5 && Math.abs(ds.colW - ds.fitW * ds.s) < 2 && Math.abs(ds.colLeft - (ds.boxW - ds.colW) / 2) < 2 && await page.locator('#viewer .zdocwrap .zfit').isVisible(), JSON.stringify(ds));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/zoom-${label}-pdf-out.png` });
	for (let i = 0; i < 6; i++) await page.keyboard.press('-');
	await sleep(200);
	check(`${label} PDF: zooming out stops at a quarter of fit width`, Math.abs((await dstate(page)).s - 0.25) < 1e-6);
	await page.mouse.dblclick(db.x + db.w / 2, db.y + db.h / 2); await sleep(300);
	check(`${label} PDF: a double-click when zoomed out leaves the zoom alone`, Math.abs((await dstate(page)).s - 0.25) < 1e-6);
	await page.keyboard.press('0'); await sleep(200);
	ds = await dstate(page);
	check(`${label} PDF: 0 from zoomed out goes back to fit`, ds.s === 1 && Math.abs(ds.colLeft - 8) < 1, JSON.stringify(ds));
	const gs = await page.evaluate(({ x, y }) => {
		const el = document.querySelector('#viewer .zpg');
		const ev = (type, scale) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(e, { scale: { value: scale }, clientX: { value: x }, clientY: { value: y } }); el.dispatchEvent(e); return e.defaultPrevented; };
		const ok = ev('gesturestart', 1) && ev('gesturechange', 1.8) && ev('gestureend', 1.8);
		return { ok, s: document.querySelector('#viewer .zdocwrap')._state().s };
	}, { x: db.x + db.w / 2, y: db.y + db.h / 2 });
	check(`${label} PDF: Safari gesture events zoom the pages`, gs.ok && Math.abs(gs.s - 1.8) < 0.01, JSON.stringify(gs));
	await closeViewer(page);
	// a PDF the server cannot draw keeps the browser's own viewer
	await page.evaluate(() => { const a = document.createElement('a'); a.dataset.fp = '/tmp/zoom-test/noren.pdf'; a.href = '#'; a.textContent = 'x'; document.querySelector('#log').append(a); a.click(); });
	await page.waitForSelector('#viewer iframe.vpdf', { timeout: 5000 }).catch(() => {});
	check(`${label} PDF: one the server cannot draw keeps the framed viewer`, (await page.locator('#viewer iframe.vpdf').count()) === 1 && (await page.locator('#viewer .zdocwrap').count()) === 0);
	await closeViewer(page);
	await page.close();
}

async function phone(browser, label) {
	const page = await open(browser, label, { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const cdp = await page.context().newCDPSession(page);
	const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
	await openInline(page);
	const b = await boxRect(page), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
	const tap = async () => { await touch('touchStart', [[cx, cy]]); await touch('touchEnd', []); };
	// pinch out from 60 px apart to 260 px apart
	await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
	for (let i = 1; i <= 10; i++) { const d = 30 + i * 10; await touch('touchMove', [[cx - d, cy], [cx + d, cy]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(250);
	let st = await state(page);
	check(`${label}: a two-finger pinch zooms the picture`, st.s > 3, JSON.stringify(st));
	check(`${label}: the page itself does not zoom`, (await pageScale(page)) === 1);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/zoom-${label}-pinch.png` });
	// one finger pans, and the viewer does not swipe away
	const tx0 = st.tx;
	await touch('touchStart', [[cx, cy]]);
	for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx + i * 15, cy + i * 3]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(300);
	st = await state(page);
	const vt = await page.evaluate(() => document.getElementById('viewer').style.translate);
	check(`${label}: one finger pans the zoomed picture`, st.tx > tx0 + 60 || st.tx === 0, `tx ${tx0} -> ${st.tx}`);
	check(`${label}: and the viewer stays open (no swipe-away while zoomed)`, (await page.locator('#viewer').isVisible()) && !vt, vt);
	// a second finger landing while a swipe-away is under way puts the viewer back (the swipe is dropped). A pull down from the header:
	// with another picture in the chat a swipe right is a step to it (js/picture-steps.js), not the swipe-away
	await tap(); await sleep(90); await tap(); await sleep(400); // back to fit first
	const vh = await page.locator('#viewer .view-head').boundingBox(), hx = vh.x + vh.width / 2, hy = vh.y + vh.height / 2;
	await touch('touchStart', [[hx, hy]]);
	for (let i = 1; i <= 5; i++) { await touch('touchMove', [[hx, hy + i * 10]]); await sleep(16); }
	const mid = await page.evaluate(() => document.getElementById('viewer').style.translate);
	await touch('touchStart', [[hx, hy + 50], [cx - 40, cy + 10]]); await sleep(300);
	const after2 = await page.evaluate(() => document.getElementById('viewer').style.translate);
	await touch('touchEnd', []); await sleep(300);
	check(`${label}: a pinch that starts mid-swipe puts the viewer back in place`, /^0(px)? [1-9]\d*(\.\d+)?px/.test(mid) && !after2 && (await page.locator('#viewer').isVisible()), `${mid} -> '${after2}'`);
	await tap(); await sleep(90); await tap(); await sleep(400); // zoomed in again for the double-tap check
	// double-tap back to fit
	await tap(); await sleep(90); await tap(); await sleep(400);
	check(`${label}: a double-tap goes back to fit`, (await state(page)).s === 1);
	await tap(); await sleep(90); await tap(); await sleep(400);
	check(`${label}: a double-tap at fit zooms in`, (await state(page)).s > 1.5);
	await tap(); await sleep(90); await tap(); await sleep(400);
	// at fit, a swipe right goes to the chat's picture before this one (js/picture-steps.js, PR #16: the chat also has attached.png);
	// at the first picture it only gives a little; a pull down closes the viewer. With nothing to step to (the PDF below) a swipe right closes it.
	const swipeRight = async () => { await touch('touchStart', [[60, cy]]); for (let i = 1; i <= 10; i++) { await touch('touchMove', [[60 + i * 20, cy + 2]]); await sleep(16); } await touch('touchEnd', []); await sleep(500); };
	const shown = () => page.evaluate(() => document.querySelector('#viewer .zpic img')?.getAttribute('src'));
	await swipeRight();
	await page.waitForSelector('#viewer .zpic.ready', { timeout: 5000 }).catch(() => {});
	check(`${label}: at fit size a swipe right steps to the chat's picture before`, (await page.locator('#viewer').isVisible()) && (await shown()) === ATT, await shown());
	await swipeRight();
	check(`${label}: at the first picture a swipe right leaves the viewer open on it`, (await page.locator('#viewer').isVisible()) && (await shown()) === ATT, await shown());
	const hd = await page.locator('#viewer .view-head').boundingBox();
	await touch('touchStart', [[hd.x + hd.width / 2, hd.y + hd.height / 2]]);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', [[hd.x + hd.width / 2 + 2, hd.y + hd.height / 2 + i * 25]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(500);
	check(`${label}: a pull down closes the picture viewer`, await page.locator('#viewer').isHidden());
	// an attached picture on the phone
	await page.locator('#log .user .imgs a').first().tap();
	await page.waitForSelector('#viewer .zpic.ready', { timeout: 5000 }).catch(() => {});
	check(`${label}: an attached picture opens in the zoom viewer`, (await page.evaluate(() => document.querySelector('#viewer .zpic img')?.getAttribute('src'))) === ATT && page.context().pages().length === 1);
	await closeViewer(page);
	if (!(await page.locator('#viewer').isHidden())) await page.locator('#viewer .vclose').click().catch(() => {});
	await sleep(300);
	// PDF on the phone
	await page.evaluate(() => document.querySelector('#log .inl img.inlpage')?.scrollIntoView());
	await openPdf(page);
	const d = await docRect(page), dx = d.x + d.w / 2, dy = d.y + d.h / 2;
	await touch('touchStart', [[dx, dy + 200]]);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', [[dx, dy + 200 - i * 25]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(600);
	let ps = await dstate(page);
	check(`${label} PDF: one finger scrolls the pages`, ps.top > 100, JSON.stringify(ps));
	await touch('touchStart', [[dx - 30, dy], [dx + 30, dy]]);
	for (let i = 1; i <= 10; i++) { const k = 30 + i * 10; await touch('touchMove', [[dx - k, dy], [dx + k, dy]]); await sleep(20); }
	await touch('touchEnd', []); await sleep(400);
	ps = await dstate(page);
	check(`${label} PDF: a two-finger pinch zooms the pages`, ps.s > 2.5 && Math.abs(ps.colW - ps.fitW * ps.s) < 2, JSON.stringify(ps));
	check(`${label} PDF: the page itself does not zoom`, (await pageScale(page)) === 1);
	await sleep(700);
	const sharp = await page.evaluate(() => ({ want: document.querySelector('#viewer .zdocwrap')._state().want, shown: [...document.querySelectorAll('#viewer .zpg')].slice(0, 2).map((i) => [i.naturalWidth, Boolean(i.dataset.bad), (i.currentSrc || '').match(/w=(\d+)/)?.[1]]) }));
	check(`${label} PDF: a sharper page that fails to render keeps the last good one`, sharp.want === 3200 && sharp.shown.every(([w, bad, at]) => w > 0 && !bad && at !== '3200'), JSON.stringify(sharp));
	// a quick release: the last move and the lift in the same frame (no page error)
	await touch('touchStart', [[dx - 40, dy], [dx + 40, dy]]); await touch('touchMove', [[dx - 30, dy], [dx + 30, dy]]); await touch('touchEnd', []); await sleep(200);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/zoom-${label}-pdf.png` });
	const l0 = (await dstate(page)).left;
	await touch('touchStart', [[dx, dy]]);
	for (let i = 1; i <= 8; i++) { await touch('touchMove', [[dx + i * 20, dy]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(500);
	check(`${label} PDF: zoomed in, a sideways drag pans and the viewer stays`, (await dstate(page)).left < l0 && (await page.locator('#viewer').isVisible()) && !(await page.evaluate(() => document.getElementById('viewer').style.translate)));
	const dtap = async () => { await touch('touchStart', [[dx, dy]]); await touch('touchEnd', []); await sleep(80); await touch('touchStart', [[dx, dy]]); await touch('touchEnd', []); await sleep(400); };
	const zBefore = (await dstate(page)).s;
	await dtap();
	check(`${label} PDF: a double-tap does not change the zoom`, zBefore > 2 && (await dstate(page)).s === zBefore);
	await page.locator('#viewer .zdocwrap .zfit').click(); await sleep(300);
	check(`${label} PDF: the fit button goes back to fit`, (await dstate(page)).s === 1);
	await dtap();
	check(`${label} PDF: a double-tap at fit width does not zoom in`, (await dstate(page)).s === 1 && (await pageScale(page)) === 1);
	await touch('touchStart', [[60, dy]]);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', [[60 + i * 20, dy + 2]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(500);
	check(`${label} PDF: at fit width a swipe right still closes the viewer`, await page.locator('#viewer').isHidden());
	await page.close();
}

try {
	const cr = await launch();
	await desktop(cr, 'chromium-desktop');
	await phone(cr, 'chromium-phone');
	await cr.close();
	if (process.env.WEBKIT_EXE) {
		const wk = await webkit.launch({ executablePath: process.env.WEBKIT_EXE });
		await desktop(wk, 'webkit-desktop');
		await wk.close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
server.close();
summary();
