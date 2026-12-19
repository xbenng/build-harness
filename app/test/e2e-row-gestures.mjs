// node test/e2e-row-gestures.mjs <throwaway base>
// Sidebar row gestures (2026-11-18): pinned order is fixed and saved (PUT /api/pins), a mouse drag reorders pinned rows,
// press and hold on a phone opens the row menu (no chat opens), a held pinned row drags to a new place, and the swipe to
// archive survives a feed repaint mid-stroke, counts a flick, and archives on the second swipe.
// Uses the throwaway instance's own DATA_DIR only (pins, archive marks); never renames (that writes to a real transcript).
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3951';
const EXE = SHELL_EXE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const api = async (method, path, body) => { const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`); return r.json(); };
const list = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions;
const pinned = async () => (await list()).filter((s) => s.pinned).map((s) => s.id);

// ---- server: order ----
const all = await list();
for (const s of all.filter((x) => x.pinned)) await api('PATCH', `/api/sessions/${s.id}`, { pinned: false });
const [A, B, C] = all.filter((s) => !s.concierge && !/scratch/i.test(s.project || '')).slice(2, 5).map((s) => s.id);
let X, Y; // the top unpinned rows the page draws (on screen on a phone), picked once the page is up: it hides some (Scratch, this very chat)
for (const id of [A, B, C]) { await api('PATCH', `/api/sessions/${id}`, { pinned: true }); await sleep(20); }
let p = await pinned();
ok(p.join() === [A, B, C].join(), 'a fresh pin goes at the bottom');
await api('PUT', '/api/pins', { ids: [A, B, C] });
ok((await pinned()).join() === [A, B, C].join(), 'PUT /api/pins sets the order');
await api('PATCH', `/api/sessions/${A}`, { pinned: false }); await api('PATCH', `/api/sessions/${A}`, { pinned: true });
ok((await pinned()).join() === [B, C, A].join(), 'unpin + pin puts it at the bottom');
await api('PUT', '/api/pins', { ids: [B, A] });
ok((await pinned()).join() === [B, A, C].join(), 'a partial order keeps the rest after it');
await api('PUT', '/api/pins', { ids: [A, B, C] });
const bad = await fetch(BASE + '/api/pins', { method: 'PUT', headers: { 'content-type': 'application/json', origin: BASE }, body: '{"ids":"x"}' });
ok(bad.status === 400, 'bad ids: 400');

const b = await chromium.launch({ executablePath: EXE });
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
const pinRows = (page) => page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin')].map((w) => w.dataset.id));
const box = (page, id, see = false) => page.evaluate(async ([id, see]) => { if (see) { document.querySelector(`.srow[data-id="${id}"]`).scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 300)); } const r = document.querySelector(`.srow[data-id="${id}"]`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; }, [id, see]);

// ---- desktop: mouse drag ----
{
	const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
	await ctx.addInitScript(() => localStorage.setItem('prefetch', '0'));
	const page = await ctx.newPage(); await page.goto(BASE + '/#/'); await page.waitForSelector('.srow-wrap.pin'); await sleep(800);
	ok((await pinRows(page)).join() === [A, B, C].join(), 'desktop: pinned rows drawn in the saved order');
	[X, Y] = await page.evaluate(() => [...document.querySelectorAll('#sessions > .srow-wrap:not(.pin)')].slice(0, 2).map((w) => w.dataset.id));
	const a = await box(page, A), c = await box(page, C);
	await page.mouse.move(a.x, a.y); await page.mouse.down();
	for (let i = 1; i <= 12; i++) { await page.mouse.move(a.x, a.y + (c.y - a.y + 10) * i / 12); await sleep(16); }
	ok(await page.evaluate(() => Boolean(document.querySelector('.srow-wrap.lifted'))), 'desktop: the dragged row is lifted');
	await page.mouse.up(); await sleep(400);
	ok((await pinRows(page)).join() === [B, C, A].join(), 'desktop: dropped below the last pinned row');
	ok(!(await page.evaluate(() => location.hash)).startsWith('#/s/'), 'desktop: the drag did not open the chat');
	ok((await pinned()).join() === [B, C, A].join(), 'desktop: server has the new order');
	// an unpinned row dragged up a little (still below the Pinned section): slides back, stays unpinned
	const dragUp = async (id, toY) => { const q = await box(page, id); await page.mouse.move(q.x, q.y); await page.mouse.down(); for (let i = 1; i <= 12; i++) { await page.mouse.move(q.x, q.y + (toY - q.y) * i / 12); await sleep(16); } };
	{ const q = await box(page, X); await dragUp(X, q.y - 12);
		ok(await page.evaluate((id) => { const w = document.querySelector(`.srow-wrap[data-id="${id}"]`); return w.classList.contains('lifted') && !w.classList.contains('pinning'); }, X), 'desktop: an unpinned row lifts, not yet pinning');
		await page.mouse.up(); await sleep(500);
		ok(!(await pinned()).includes(X) && !(await pinRows(page)).includes(X), 'desktop: let go below the Pinned section: not pinned'); }
	// dragged down: nothing (an unpinned row only goes up)
	{ const q = await box(page, X); await page.mouse.move(q.x, q.y); await page.mouse.down(); for (let i = 1; i <= 6; i++) { await page.mouse.move(q.x, q.y + i * 8); await sleep(16); }
		ok(!(await page.evaluate(() => document.querySelector('.srow-wrap.lifted'))), 'desktop: an unpinned row dragged down does not lift'); await page.mouse.up(); await sleep(300);
		await page.evaluate(() => { location.hash = '#/'; }); await sleep(500); } // that stroke is a click as before: it opened the chat
	// dragged up between the first two pinned rows: pinned in that slot
	{ const p0 = await box(page, B), p1 = await box(page, C); await dragUp(X, (p0.y + p1.y) / 2 + 2);
		ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('pinning'), X), 'desktop: over the Pinned section it shows .pinning');
		await page.mouse.up(); await sleep(700);
		ok((await pinRows(page)).join() === [B, X, C, A].join(), `desktop: dropped into the Pinned section, pinned in that slot (${(await pinRows(page)).map((i) => [A, B, C, X].indexOf(i)).join()})`);
		ok((await pinned()).join() === [B, X, C, A].join(), 'desktop: server has it pinned in that slot');
		ok(!(await page.evaluate(() => location.hash)).startsWith('#/s/'), 'desktop: the drag did not open the chat'); }
	// dragged to just below the last pinned row: pinned at the bottom
	{ const l = await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).getBoundingClientRect().bottom, A), q = await box(page, Y);
		await dragUp(Y, l + q.h / 2 + 4); await page.mouse.up(); await sleep(700);
		ok((await pinned()).join() === [B, X, C, A, Y].join(), 'desktop: let go just under the last pinned row: pinned at the bottom'); }
	// vice versa (Ben, 2026-12-01): a pinned row dragged down out of the Pinned section is unpinned; a short way down stays pinned
	{ const l = await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).getBoundingClientRect().bottom, Y), q = await box(page, X);
		await dragUp(X, l + q.h / 2 + 4);
		ok(!(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('unpinning'), X)), 'desktop: a pinned row just under the last pin is not unpinning');
		await page.mouse.up(); await sleep(700);
		ok((await pinned()).join() === [B, C, A, Y, X].join(), 'desktop: let go just under the last pin: still pinned, moved to the bottom');
		const l2 = await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).getBoundingClientRect().bottom, X), q2 = await box(page, X); // X is the last pin now
		await dragUp(X, l2 + q2.h / 2 + 40);
		ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('unpinning'), X), 'desktop: dragged below the Pinned section it shows .unpinning');
		await page.mouse.up(); await sleep(800);
		ok((await pinned()).join() === [B, C, A, Y].join() && !(await pinRows(page)).includes(X), 'desktop: let go below the Pinned section: unpinned');
		ok(!(await page.evaluate(() => location.hash)).startsWith('#/s/'), 'desktop: the unpin drag did not open the chat'); }
	for (const id of [X, Y]) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
	await api('PUT', '/api/pins', { ids: [B, C, A] }); await sleep(600);
	await page.click(`.srow[data-id="${X}"]`, { button: 'right' }); await sleep(200);
	ok(await page.evaluate(() => Boolean(document.querySelector('#sheet:not([hidden]) .rowmenu'))), 'desktop: right-click opens the row menu');
	await page.keyboard.press('Escape');
	await ctx.close();
}

// ---- phone: touch ----
{
	const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
	await ctx.addInitScript(() => { localStorage.setItem('prefetch', '0'); const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage();
	let change = null; // rewrite the list so a row's data changes (its row would be rebuilt) mid-gesture
	await page.route(/\/api\/sessions(\?|$)/, async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(), d = await res.json(); if (change) for (const s of d.sessions) if (s.id === change) s.title += ' (changed)'; r.fulfill({ response: res, json: d }); });
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow-wrap.pin');
	await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(800);
	const cdp = await ctx.newCDPSession(page);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	const feed = () => page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) }));
	const hash0 = await page.evaluate(() => location.hash);

	// hold an unpinned row and drag it up into the Pinned section: pinned there
	await page.evaluate(() => { for (let el = document.getElementById('sessions'); el; el = el.parentElement) el.scrollTop = 0; }); await sleep(300);
	let r = await box(page, X);
	{ const p0 = await pinRows(page), t = await box(page, p0[0]), goal = t.y - 2 - r.y;
		await touch('touchStart', r.x, r.y); await sleep(550);
		ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('held'), X), 'phone: a held unpinned row lifts');
		for (let i = 1; i <= 15; i++) { await touch('touchMove', r.x, r.y + goal * i / 15); await sleep(16); }
		await touch('touchEnd'); await sleep(700);
		ok((await pinned()).join() === [X, ...p0].join(), 'phone: an unpinned row dragged to the top of the Pinned section is pinned first');
		ok(!(await page.evaluate(() => document.querySelector('#sheet:not([hidden])'))) && await page.evaluate(() => location.hash) === hash0, 'phone: no menu, no chat after that drag');
		await api('PATCH', `/api/sessions/${X}`, { pinned: false }); await api('PUT', '/api/pins', { ids: p0 }); await sleep(700); }
	// hold an unpinned row: letting go opens the menu, and no chat opens
	await page.evaluate((id) => document.querySelector(`.srow[data-id="${id}"]`).scrollIntoView({ block: 'center' }), X); await sleep(300);
	r = await box(page, X);
	await touch('touchStart', r.x, r.y); await sleep(600);
	await touch('touchEnd'); await sleep(300);
	ok(await page.evaluate(() => Boolean(document.querySelector('#sheet:not([hidden]) .rowmenu'))), `phone: press and hold opens the row menu (row at ${r.y.toFixed(0)}, hit ${await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.srow')?.dataset.id === undefined ? document.elementFromPoint(x, y)?.className : 'row', [r.x, r.y])})`);
	ok(await page.evaluate(() => location.hash) === hash0, 'phone: letting go after the hold does not open the chat');
	const names = await page.evaluate(() => [...document.querySelectorAll('.rowmenu .optc b')].map((b) => b.textContent));
	ok(names.includes('Pin') && names.includes('Archive') && names.includes('Rename'), `phone: menu has ${names.join(', ')}`);
	await page.evaluate(() => [...document.querySelectorAll('.rowmenu .optc')].find((o) => o.querySelector('b').textContent === 'Pin').click()); await sleep(800);
	{ const pp = await pinned(); ok(pp[pp.length - 1] === X, 'phone: Pin from the menu puts it at the bottom'); }

	// hold a pinned row and drag it down two places
	let order = await pinRows(page); const first = order[0];
	await page.evaluate(() => { for (let el = document.getElementById('sessions'); el; el = el.parentElement) el.scrollTop = 0; }); await sleep(300);
	r = await box(page, first);
	await touch('touchStart', r.x, r.y); await sleep(550);
	ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('held'), first), 'phone: a held pinned row lifts');
	const goal = (await box(page, order[2])).y + 10 - r.y; // just past the third pinned row's middle (rows differ in height)
	for (let i = 1; i <= 15; i++) { await touch('touchMove', r.x, r.y + goal * i / 15); await sleep(16); }
	await touch('touchEnd'); await sleep(500);
	const want = [...order]; want.splice(2, 0, want.shift());
	ok((await pinRows(page)).join() === want.join(), 'phone: dragged two places down');
	ok((await pinned()).join() === want.join(), 'phone: server has it');
	ok(!(await page.evaluate(() => document.querySelector('#sheet:not([hidden])'))), 'phone: no menu after a drag');
	// hold the first pinned row and drag it down out of the section: unpinned
	{ const o = await pinRows(page), f = await box(page, o[0]), lb = await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).getBoundingClientRect().bottom, o[o.length - 1]), goal = lb + f.h + 30 - f.y;
		await touch('touchStart', f.x, f.y); await sleep(550);
		for (let i = 1; i <= 15; i++) { await touch('touchMove', f.x, f.y + goal * i / 15); await sleep(16); }
		await touch('touchEnd'); await sleep(800);
		ok((await pinned()).join() === o.slice(1).join(), 'phone: a pinned row dragged out of the Pinned section is unpinned');
		ok(!(await page.evaluate(() => document.querySelector('#sheet:not([hidden])'))) && await page.evaluate(() => location.hash) === hash0, 'phone: no menu, no chat after that drag');
		await api('PATCH', `/api/sessions/${o[0]}`, { pinned: true }); await api('PUT', '/api/pins', { ids: o }); await sleep(700); }
	ok(await page.evaluate(() => location.hash) === hash0, 'phone: the drag did not open a chat');

	// swipe right with a repaint in the middle: same element, arms
	await page.evaluate((id) => document.querySelector(`.srow[data-id="${id}"]`).scrollIntoView({ block: 'center' }), Y); await sleep(300);
	r = await box(page, Y); const el0 = await page.evaluateHandle((id) => document.querySelector(`.srow[data-id="${id}"]`), Y);
	await touch('touchStart', r.x - 100, r.y);
	for (let i = 1; i <= 6; i++) { await touch('touchMove', r.x - 100 + i * 10, r.y + 1); await sleep(16); }
	change = Y; await feed(); await sleep(300);
	ok(await el0.evaluate((e) => e.isConnected), 'phone: the swiped row is not rebuilt by a repaint mid-swipe');
	for (let i = 7; i <= 14; i++) { await touch('touchMove', r.x - 100 + i * 10, r.y + 1); await sleep(16); }
	const tx = await el0.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform === 'none' ? '' : getComputedStyle(e).transform).m41);
	ok(tx > 100, `phone: the row follows the finger (${tx.toFixed(0)} px for 140)`);
	ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`).classList.contains('past'), Y), 'phone: past the point it says so');
	await touch('touchEnd'); await sleep(400);
	ok(await page.evaluate((id) => document.querySelector(`.srow-wrap[data-id="${id}"]`)?.classList.contains('armed'), Y), 'phone: first swipe arms the row');
	ok(await page.evaluate((id) => document.querySelector(`.srow[data-id="${id}"] .name`).textContent.includes('(changed)'), Y), 'phone: the deferred repaint happened after the swipe');
	ok(await page.evaluate(() => location.hash) === hash0, 'phone: the swipe did not open the chat');
	// second swipe: a quick flick of 60 px
	r = await box(page, Y);
	await touch('touchStart', r.x - 100, r.y);
	for (let i = 1; i <= 4; i++) await touch('touchMove', r.x - 100 + i * 15, r.y); // as fast as CDP goes (about 1 px/ms here)
	await touch('touchEnd'); await sleep(1000);
	const last = await page.evaluate(() => window.__rgLast);
	ok(!(await rowsOf(page)).includes(Y), `phone: a flick on the armed row archives it (${JSON.stringify(last)})`);
	ok(!(await list()).some((s) => s.id === Y), 'phone: archived on the server');
	await api('PATCH', `/api/sessions/${Y}`, { archived: false });

	// a vertical stroke still scrolls the list (no swipe, no hold)
	const st0 = await page.evaluate(() => document.getElementById('sessions').closest('.sesswrap, #sessions')?.scrollTop ?? 0);
	r = await box(page, X);
	await touch('touchStart', r.x, r.y + 200);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', r.x, r.y + 200 - i * 20); await sleep(16); }
	await touch('touchEnd'); await sleep(300);
	ok(!(await page.evaluate(() => document.querySelector('#sheet:not([hidden])'))) && !(await page.evaluate(() => document.querySelector('.srow-wrap.sw, .srow-wrap.held, .srow-wrap.lifted'))), 'phone: a vertical stroke is neither a swipe nor a hold');
	ok(await page.evaluate(() => { let n = 0; const s = document.getElementById('sessions'); for (let el = s; el; el = el.parentElement) n += el.scrollTop; return n; }) > st0, 'phone: and it scrolls the list');
	await ctx.close();
}
for (const id of [A, B, C, X]) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
await b.close();
console.log(fail ? `${fail} FAILED` : 'all ok'); process.exit(fail ? 1 : 0);
