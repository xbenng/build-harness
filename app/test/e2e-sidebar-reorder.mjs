// node test/e2e-sidebar-reorder.mjs <throwaway base>
// Sidebar rows slide into place when the order changes (flipStart in js/sidebar.js). The list the server sends is rewritten so the 5th
// unpinned chat gets a new message and goes to the top; a feed "changed" repaints. Checks, desktop and phone (drawer open):
// the moved row starts translated downward and settles at 0, rows it passed start translated upward, the drawn order is the new
// one (the chats get made-up activity times over a minute old, so the bump is a fresh burst), a repaint with the SAME order starts no slide, a search (or clearing it) starts none, rows still slide up after a swiped
// row is archived, no row is left marked .flipping, and Reduce Motion starts none.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3971';
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };

const at0 = (base, d) => { const pin = new Set(d.sessions.filter((s) => s.pinned).map((s) => s.id)); const k = base.findIndex((id) => !pin.has(id)); return k < 0 ? 0 : k; };
async function run(name, ctxOpts, reduce) {
	const ctx = await b.newContext({ ...ctxOpts, reducedMotion: reduce ? 'reduce' : 'no-preference' });
	await ctx.addInitScript(() => { localStorage.setItem('prefetch', '0'); const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage();
	const T0 = Date.now() - 3600_000;
	let bump = null, drop = null, last = null, base = null; // base: the first answer's order, so chats really working meanwhile do not reorder it
	await page.route(/\/api\/sessions(\?|$)/, async (r) => {
		if (r.request().method() !== 'GET') return r.continue();
		const res = await r.fetch(), d = await res.json();
		if (!base) base = d.sessions.map((s) => s.id);
		else { const pos = new Map(base.map((id, i) => [id, i])); d.sessions = d.sessions.filter((s) => pos.has(s.id)).sort((x, y) => pos.get(x.id) - pos.get(y.id)); for (const s of d.sessions) s.state = 'idle'; }
		for (const s of d.sessions) s.last = T0 - base.indexOf(s.id) * 600_000; // made-up times, all over a minute old: the bump is a fresh burst, so the calm order (js/calm-order.js) moves it at once
		if (drop) d.sessions = d.sessions.filter((s) => s.id !== drop);
		const free = d.sessions.filter((s) => !s.pinned);
		if (bump) { const i = d.sessions.findIndex((s) => s.id === bump); const s = d.sessions.splice(i, 1)[0]; base.splice(base.indexOf(bump), 1); base.splice(at0(base, d), 0, bump); s.last = new Date().toISOString(); const at = d.sessions.findIndex((x) => !x.pinned); d.sessions.splice(at < 0 ? 0 : at, 0, s); }
		else d.__free = free.map((s) => s.id);
		last = d; r.fulfill({ response: res, json: d });
	});
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(1500);
	if (ctxOpts.isMobile) { await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(600); }
	const free = last.__free;
	if (free.length < 6) { ok(false, `${name}: need 6 unpinned chats, have ${free.length}`); await ctx.close(); return; }
	const target = free[4], passed = free[0];
	const feed = () => page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) }));
	const flips = () => page.evaluate(() => document.getElementById('sessions').getAnimations({ subtree: true }).filter((a) => a.id === 'flip').length);
	const ty = (id) => page.evaluate((id) => { const w = document.querySelector(`.srow[data-id="${id}"]`)?.closest('.srow-wrap'); return w ? new DOMMatrix(getComputedStyle(w).transform === 'none' ? '' : getComputedStyle(w).transform).m42 : null; }, id);
	// same order: nothing slides
	await feed(); await sleep(400);
	ok(await flips() === 0, `${name}: a repaint with the same order starts no slide`);
	// move the 5th unpinned chat to the top
	bump = target; await feed();
	await page.waitForFunction((id) => document.querySelector('#sessions .srow:not(.pinned-x)') && [...document.querySelectorAll('#sessions .srow')].some((r) => r.dataset.id === id), target);
	let t0 = null, p0 = null, n = 0;
	for (let i = 0; i < 40 && t0 == null; i++) { n = await flips(); if (n) { t0 = await ty(target); p0 = await ty(passed); } else await sleep(15); }
	if (reduce) ok(t0 == null, `${name} reduce: no slide under Reduce Motion`);
	else {
		ok(n > 1, `${name}: ${n} rows slide`);
		ok(t0 > 20, `${name}: moved row starts below its new place (${t0?.toFixed(0)} px)`);
		ok(p0 < -20, `${name}: a row it passed starts above its new place (${p0?.toFixed(0)} px)`);
		await sleep(500);
		ok(await flips() === 0 && Math.abs(await ty(target)) < 0.5, `${name}: settled at 0 after the slide`);
	}
	const ids = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	const want = last.sessions.map((s) => s.id).filter((id) => ids.includes(id));
	ok(ids.join() === want.join() && ids.includes(target), `${name}: drawn order is the new order`);
	// a search reorders without sliding
	if (!reduce) {
		bump = passed; await page.fill('#sq', 'a'); await sleep(50); await feed(); await sleep(60);
		ok(await flips() === 0, `${name}: no slide while searching`);
		await page.fill('#sq', ''); await sleep(60);
		ok(await flips() === 0, `${name}: clearing the search starts no slide`);
		await sleep(600);
		// a row swiped away (archived): it leaves with .sw still on its wrap; the rows below must still slide up
		const gone = await page.evaluate(() => { const w = [...document.querySelectorAll('#sessions .srow-wrap')][3]; w.classList.add('sw'); w.querySelector('.srow').style.transform = 'translateX(100%)'; return w.querySelector('.srow').dataset.id; });
		drop = gone; await feed();
		let m = 0; for (let i = 0; i < 40 && !m; i++) { m = await flips(); if (!m) await sleep(15); }
		ok(m > 0, `${name}: rows slide up after a swiped row is archived (${m})`);
		await sleep(600);
		ok(await page.evaluate(() => !document.querySelector('#sessions .flipping')), `${name}: no row left marked as sliding`);
	}
	await ctx.close();
}
await run('desktop', { viewport: { width: 1280, height: 900 } }, false);
await run('phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, false);
await run('desktop', { viewport: { width: 1280, height: 900 } }, true);
await b.close();
console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0);
