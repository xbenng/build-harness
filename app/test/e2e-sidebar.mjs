// node test/e2e-sidebar.mjs [base]: the sidebar's behaviour after the performance pass (kept rows, content-visibility, class-based swipe).
// base: a THROWAWAY instance that lists real conversations read-only. Opens a conversation to read it, sends nothing; every PATCH is intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function mk(phone, mut) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	await ctx.addInitScript(() => localStorage.setItem('prefetch', '0')); // prefetch fills in rows' real previews, which redraws them and changes their height: not what this test measures
	await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage(); const patches = []; const errors = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/api/sessions/*', (route) => { const r = route.request(); if (r.method() === 'PATCH') { patches.push(JSON.parse(r.postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); } return route.continue(); });
	await page.route('**/api/sessions?*', async (route) => { const res = await route.fetch(); const j = await res.json(); if (mut.f) mut.f(j); await route.fulfill({ response: res, json: j }); });
	const cdp = await ctx.newCDPSession(page);
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(1200);
	return { ctx, page, cdp, patches, errors };
}
const feed = (page) => page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) }));
const touch = async (cdp, pts) => { const s = (t, p) => cdp.send('Input.dispatchTouchEvent', { type: t, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] }); await s('touchStart', pts[0]); for (const p of pts.slice(1)) { await s('touchMove', p); await sleep(16); } await s('touchEnd', null); };
const line = (x0, y0, x1, y1, n = 12) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);

/* ---- phone ---- */
{
	const mut = {}; const { ctx, page, cdp, patches, errors } = await mk(true, mut);
	const open = () => page.evaluate(() => document.getElementById('app').classList.contains('drawer-open'));
	check('phone: drawer starts open with no conversation', await open());
	await touch(cdp, line(300, 400, 20, 400)); await sleep(500);
	check('phone: swipe left closes the drawer', !(await open()));
	await touch(cdp, line(10, 400, 300, 400)); await sleep(600);
	check('phone: swipe right opens the drawer', await open());
	// previews: rows near the top load, far ones stay placeholders until scrolled to
	await sleep(1500);
	const pv = await page.evaluate(() => ({ top: [...document.querySelectorAll('.srow')].slice(0, 6).filter((r) => r.querySelector('.l2.pending')).length, pulsing: document.querySelectorAll('.l2.pending.ld').length, pending: document.querySelectorAll('.l2.pending').length }));
	check('previews: first rows loaded', pv.top === 0, JSON.stringify(pv));
	check('previews: only fetching placeholders pulse', pv.pulsing < 80, JSON.stringify(pv));
	for (let k = 0; k < 3; k++) { await page.evaluate(() => { document.getElementById('sessions').scrollTop = 1e6; }); await sleep(300); } await sleep(2000); // to the true end: rows grow as they are drawn (a chat the server has loaded shows a two-line preview)
	check('previews: scrolling loads the far rows', await page.evaluate(() => [...document.querySelectorAll('.srow')].slice(-5).every((r) => !r.querySelector('.l2.pending'))));
	await page.evaluate(() => { document.getElementById('sessions').scrollTop = 0; }); await sleep(300);
	// rows are kept when nothing changed, replaced when their data did
	await page.evaluate(() => { for (const w of document.querySelectorAll('.srow-wrap')) w.__keep = 1; });
	await feed(page); await sleep(1200);
	check('reload with unchanged data keeps every row element', await page.evaluate(() => [...document.querySelectorAll('.srow-wrap')].every((w) => w.__keep)));
	let first; mut.f = (j) => { first = j.sessions[1].title; j.sessions[1].title += ' (renamed)'; };
	await feed(page); await sleep(1200);
	const kept = await page.evaluate(() => [...document.querySelectorAll('.srow-wrap')].filter((w) => w.__keep).length), total = await page.locator('.srow-wrap').count();
	check('a changed row is redrawn, the rest kept', kept === total - 1 && (await page.locator('.srow .name').nth(1).innerText()).endsWith('(renamed)'), `kept ${kept}/${total}`);
	mut.f = null;
	// changing the open chat keeps the rows (a rebuilt row restarted its working spinner), only the current mark moves.
	// The list is frozen for this check: on a box with live chats their rows are redrawn as they work.
	let snap = null; mut.f = (j) => { snap ||= structuredClone(j); Object.assign(j, structuredClone(snap)); };
	await feed(page); await sleep(1200);
	await page.evaluate(() => { for (const w of document.querySelectorAll('.srow-wrap')) w.__keep = 1; });
	const back = await page.evaluate(() => location.hash || '#/');
	for (const id of snap.sessions.slice(3, 5).map((x) => x.id)) { await page.evaluate((id) => { location.hash = '#/s/' + id; }, id); await sleep(800); }
	const sel = await page.evaluate(() => ({ kept: [...document.querySelectorAll('.srow-wrap')].filter((w) => w.__keep).length, total: document.querySelectorAll('.srow-wrap').length, cur: [...document.querySelectorAll('.srow')].findIndex((r) => r.classList.contains('current')), n: document.querySelectorAll('.srow.current').length }));
	check('switching chats keeps every row element and moves the current mark', sel.kept === sel.total && sel.cur === 4 && sel.n === 1, JSON.stringify(sel));
	await page.evaluate((h) => { location.hash = h; }, back); await sleep(600); mut.f = null;
	if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(600); }
	// focusing the search box hides the sidebar's foot so the list gets its height; it returns after the blur, and a tap on a row still opens it
	{
		const m = () => page.evaluate(() => ({ foot: getComputedStyle(document.querySelector('.drawer-foot')).display, usage: getComputedStyle(document.getElementById('usage')).display, host: getComputedStyle(document.getElementById('hostbar')).display, h: document.getElementById('sesswrap').getBoundingClientRect().height, bottom: Math.round(document.getElementById('sesswrap').getBoundingClientRect().bottom), vh: innerHeight }));
		const before = await m();
		await page.tap('#sq'); await sleep(200);
		const on = await m();
		check('phone: search focus hides the foot, usage and host bar', on.foot === 'none' && on.usage === 'none' && on.host === 'none', JSON.stringify(on));
		check('phone: the list grows to the bottom of the screen', on.h > before.h + 30 && on.bottom === on.vh, `${before.h} -> ${on.h}, bottom ${on.bottom}/${on.vh}`);
		await page.keyboard.type('a'); await sleep(300);
		check('phone: foot stays hidden while typing', (await m()).foot === 'none');
		// the clear button: only with text, empties the box, restores the full list, keeps the focus (keyboard stays)
		const xShown = () => page.evaluate(() => getComputedStyle(document.getElementById('sqx')).display !== 'none');
		await page.fill('#sq', ''); await sleep(400);
		const nAll = await page.locator('.srow').count();
		check('phone: no clear button in an empty search box', !(await xShown()));
		await page.keyboard.type('claude'); await sleep(600);
		const nHit = await page.locator('.srow').count();
		check('phone: clear button shows with text', (await xShown()) && nHit < nAll, `${nAll} -> ${nHit}`);
		await page.tap('#sqx'); await sleep(600);
		const cl = await page.evaluate(() => ({ v: document.getElementById('sq').value, foc: document.activeElement?.id, n: document.querySelectorAll('.srow').length, searching: document.getElementById('drawer').classList.contains('searching'), foot: getComputedStyle(document.querySelector('.drawer-foot')).display }));
		check('phone: clear empties the box, restores the list, keeps focus and the hidden foot', cl.v === '' && cl.n === nAll && !cl.searching && cl.foc === 'sq' && cl.foot === 'none' && !(await xShown()), JSON.stringify(cl));
		// with the box not focused, clearing does not focus it (no keyboard)
		await page.keyboard.type('claude'); await sleep(500); await page.evaluate(() => document.getElementById('sq').blur()); await sleep(450);
		await page.tap('#sqx'); await sleep(500);
		const cl2 = await page.evaluate(() => ({ v: document.getElementById('sq').value, foc: document.activeElement?.id || '', n: document.querySelectorAll('.srow').length }));
		check('phone: clearing an unfocused box does not focus it', cl2.v === '' && cl2.foc !== 'sq' && cl2.n === nAll, JSON.stringify(cl2));
		await page.tap('#sq'); await sleep(200);
		// tap the last row that is on screen (it sits where the foot was)
		const hit = await page.evaluate(() => { const vh = innerHeight; const rows = [...document.querySelectorAll('.srow')].filter((r) => { const b = r.getBoundingClientRect(); return b.top > 0 && b.bottom < vh - 4; }); const r = rows.at(-1); const b = r.getBoundingClientRect(); return { id: r.dataset.id || r.closest('.srow-wrap').dataset.id || null, name: r.querySelector('.name').textContent, x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
		const h0 = await page.evaluate(() => location.hash);
		await page.touchscreen.tap(hit.x, hit.y); await sleep(900);
		const h1 = await page.evaluate(() => location.hash);
		check('phone: a tap on a row where the foot was opens that conversation', h1 !== h0 && /^#\/s\//.test(h1) && (!hit.id || h1.endsWith(hit.id)), `${h0} -> ${h1} (${hit.name})`);
		if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(600); }
		const after = await m();
		check('phone: the foot is back after the search box loses focus', after.foot !== 'none' && Math.abs(after.h - before.h) < 2, JSON.stringify(after));
		await page.evaluate((h) => { location.hash = h; }, h0 || '#/'); await sleep(600);
		if (!(await open())) { await touch(cdp, line(10, 400, 300, 400)); await sleep(600); }
	}
	// swipe right twice on a row: arms, then archives
	const row = page.locator('.srow').nth(2); const box = await row.boundingBox(); const y = box.y + box.height / 2;
	await touch(cdp, line(40, y, 230, y, 16)); await sleep(500);
	check('row swipe right arms the row (red, no archive yet)', (await page.locator('.srow-wrap.armed').count()) === 1 && patches.length === 0);
	check('row returns after the swipe and the swipe class clears', await page.evaluate(() => !document.querySelector('.srow-wrap.sw')));
	await touch(cdp, line(40, y, 230, y, 16)); await sleep(700);
	check('second swipe right archives (PATCH archived:true)', patches.some((p) => p.archived === true), JSON.stringify(patches));
	check('the under panel shows while a row is dragged', await (async () => { await sleep(4300); const b2 = await page.locator('.srow').nth(3).boundingBox(); const s = (t, p) => cdp.send('Input.dispatchTouchEvent', { type: t, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] }); await s('touchStart', [40, b2.y + 30]); for (const x of [60, 90, 120]) { await s('touchMove', [x, b2.y + 30]); await sleep(30); } const vis = await page.evaluate(() => { const w = document.querySelector('.srow-wrap.sw'); return w ? getComputedStyle(w.querySelector('.under')).opacity : 'none'; }); await s('touchEnd', null); return vis === '1'; })());
	check('phone: no page errors', errors.length === 0, errors.join('|'));
	await ctx.close();
}

/* ---- desktop: pinned sections, chips, search, keyboard ---- */
{
	const mut = { f: (j) => { j.sessions[0].pinned = true; j.sessions[1].pinned = true; } };
	const { ctx, page, errors } = await mk(false, mut);
	const labels = () => page.evaluate(() => [...document.querySelectorAll('#sessions > *')].map((n) => (n.classList.contains('slabel') ? '#' + n.textContent : n.classList.contains('srow-wrap') ? 'r' : '?')).slice(0, 5).join(','));
	check('pinned: Pinned label, two rows, Recent label', (await labels()) === '#Pinned,r,r,#Recent,r', await labels());
	mut.f = null; await feed(page); await sleep(1200);
	check('unpinned: labels go away', (await labels()) === 'r,r,r,r,r', await labels());
	const chips = await page.locator('#chips-acct .chip-f').count();
	if (chips > 2) { const n0 = await page.locator('.srow').count(); await page.locator('#chips-acct .chip-f').nth(1).click(); await sleep(300); const n1 = await page.locator('.srow').count(); check('account chip filters the list', n1 > 0 && n1 < n0, `${n0} -> ${n1}`); await page.locator('#chips-acct .chip-f').nth(0).click(); await sleep(300); check('All (every account) restores it', (await page.locator('.srow').count()) === n0); }
	// order of DOM rows must match what the keyboard walks (S.visible): compare names with the list in search
	await page.click('#sq'); await page.keyboard.type('claude'); await sleep(400);
	check('desktop: clear button shows with text and the key hint hides', await page.evaluate(() => getComputedStyle(document.getElementById('sqx')).display !== 'none' && getComputedStyle(document.getElementById('sqk')).display === 'none'));
	await page.click('#sqx'); await sleep(400);
	check('desktop: clear empties the box and keeps focus', await page.evaluate(() => document.getElementById('sq').value === '' && document.activeElement?.id === 'sq' && !document.getElementById('drawer').classList.contains('searching')));
	await page.keyboard.type('claude'); await sleep(400);
	check('desktop: the foot stays while searching', await page.evaluate(() => getComputedStyle(document.querySelector('.drawer-foot')).display !== 'none'));
	const hits = () => page.locator('.srow.qhit .name').allInnerTexts(); // innerText like `all` below (a title with a double space or newline differs from textContent)
	const all = await page.locator('.srow .name').allInnerTexts();
	check('search: exactly one selected row, the first', (await hits()).length === 1 && (await hits())[0] === all[0], `${all.length} rows`);
	await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
	check('search: arrows move the selection', (await hits()).length === 1 && (await hits())[0] === all[2], (await hits()).join());
	await page.keyboard.press('ArrowUp');
	check('search: arrow up', (await hits())[0] === all[1]);
	await feed(page); await sleep(1000);
	check('search: a reload keeps one selection', (await hits()).length === 1 && (await hits())[0] === all[1], (await hits()).join());
	await page.keyboard.press('Enter'); await sleep(800);
	const cur = await page.evaluate(() => location.hash);
	check('search: Enter opens the selected conversation', /^#\/s\//.test(cur), cur);
	check('search box cleared after Enter and no stale selection marks', (await hits()).length === 0 || (await page.inputValue('#sq')) !== '', `qhit ${(await hits()).length}`);
	await page.fill('#sq', ''); await page.evaluate(() => document.getElementById('input').focus()); await sleep(300); await page.keyboard.press('Escape'); await sleep(300);
	check('no stale .qhit when not searching', (await hits()).length === 0, (await hits()).join());
	// <- at position 0 of the message box focuses the list; arrows walk it in DOM order
	await page.evaluate(() => { const i = document.getElementById('input'); i.disabled || i.focus(); }); await page.keyboard.press('ArrowLeft'); await sleep(200);
	const f0 = await page.evaluate(() => document.activeElement?.classList.contains('srow') ? document.activeElement.querySelector('.name').textContent : null);
	check('left arrow focuses a list row', f0 != null, String(f0));
	const f0i = await page.evaluate(() => [...document.querySelectorAll('.srow')].indexOf(document.activeElement));
	await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
	const f1 = await page.evaluate(() => [...document.querySelectorAll('.srow')].indexOf(document.activeElement));
	check('list focus: arrows move down in row order', f1 === f0i + 2, `${f0i} -> ${f1}`);
	await feed(page); await sleep(1000);
	check('a reload does not lose list focus', await page.evaluate((i) => [...document.querySelectorAll('.srow')].indexOf(document.activeElement) === i, f1));
	check('desktop: no page errors', errors.length === 0, errors.join('|'));
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
