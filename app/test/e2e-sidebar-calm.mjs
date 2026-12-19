// node test/e2e-sidebar-calm.mjs <throwaway base>
// The sidebar's calm order (js/calm-order.js): the list the server sends is rewritten with made-up activity times, and a feed
// "changed" repaints. Desktop: a fresh burst lifts a chat; a chat still streaming (its previous activity under a minute old) does
// not pass the one above it; a quiet minute then more lifts it; an unread chat rises at once; a mouse over the list holds a move
// until it leaves; the open chat's row holds its move until another chat is opened. Phone: with the drawer shut the list takes the
// true order, so it opens in it; open, a streaming chat stays put; a scroll holds a move about 1.5 s.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3971';
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const MIN = 60_000;

async function run(name, ctxOpts) {
	const phone = Boolean(ctxOpts.isMobile);
	const ctx = await b.newContext(ctxOpts);
	await ctx.addInitScript(() => { localStorage.setItem('prefetch', '0'); const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
	const page = await ctx.newPage();
	const T0 = Date.now() - 2 * 3600_000, base = new Map(), OV = new Map(); // made-up times: the i-th chat was last active i*10 min before T0
	await page.route(/\/api\/sessions(\?|$)/, async (r) => {
		if (r.request().method() !== 'GET') return r.continue();
		const res = await r.fetch(), d = await res.json();
		if (!base.size) d.sessions.forEach((s, i) => base.set(s.id, T0 - i * 10 * MIN));
		d.sessions = d.sessions.filter((s) => base.has(s.id));
		for (const s of d.sessions) Object.assign(s, { last: base.get(s.id), state: 'idle', unread: false, asks: 0, bg: 0 }, OV.get(s.id) || {});
		d.sessions.sort((x, y) => Number(y.pinned) - Number(x.pinned) || (x.pinned ? x.pinOrder - y.pinOrder : 0) || y.last - x.last); // as the server does
		r.fulfill({ response: res, json: d });
	});
	await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(1200);
	const feed = async () => { await page.evaluate(() => window.__es.find((e) => /\/api\/feed/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'changed' }) })); await sleep(700); };
	const drawn = () => page.evaluate(() => [...document.querySelectorAll('#sessions .srow:not(.jobrun):not(.archrun):not(.projrun)')].map((r) => r.dataset.id));
	const set = (id, o) => OV.set(id, { ...(OV.get(id) || {}), ...o });
	const lastOf = (id) => OV.get(id)?.last ?? base.get(id);
	const top2 = async () => (await drawn()).slice(0, 2).join();
	const ids = await drawn();
	if (ids.length < 10) { ok(false, `${name}: need 10 chats in the list, have ${ids.length}`); await ctx.close(); return; }
	const [A, B, C, D, E] = [ids[4], ids[6], ids[8], ids[3], ids[9]];
	const open = (on) => page.evaluate((on) => document.getElementById('app').classList.toggle('drawer-open', on), on);
	if (!phone) {
		await page.mouse.move(1000, 450); // over the chat pane
		set(A, { last: T0 + MIN }); await feed();
		ok((await drawn())[0] === A, `${name}: a fresh burst lifts the chat to the top`);
		set(B, { last: T0 + 2 * MIN }); await feed();
		ok(await top2() === [B, A].join(), `${name}: another burst goes above it`);
		set(A, { last: T0 + 2 * MIN + 10_000 }); await feed(); // A's previous activity was 70 s before: a fresh burst
		ok(await top2() === [A, B].join(), `${name}: a 70 s gap counts as a fresh burst`);
		set(B, { last: T0 + 2 * MIN + 40_000 }); await feed(); // B streams (40 s after its last)...
		set(B, { last: T0 + 2 * MIN + 80_000 }); await feed(); // ...and is now newer than A, but stays below it
		ok(await top2() === [A, B].join(), `${name}: a streaming chat does not pass the one above it`);
		set(B, { last: T0 + 2 * MIN + 80_000 + MIN }); await feed(); // a quiet minute, then more: it moves
		ok(await top2() === [B, A].join(), `${name}: after a quiet minute it moves up`);
		for (const t of [50, 90, 130, 170, 210]) { set(A, { last: T0 + 2 * MIN + t * 1000 }); await feed(); } // A streams (40 s steps) past B's time, below it
		ok(await top2() === [B, A].join(), `${name}: still streaming, it stays below`);
		set(A, { last: lastOf(A) + 5000, unread: true }); await feed(); // 5 s after its last, but unread
		ok(await top2() === [A, B].join(), `${name}: an unread chat rises at once`);
		set(A, { unread: false });
		// a mouse over the list holds the move until it leaves
		const box = await page.locator('#sessions .srow').nth(5).boundingBox();
		await page.mouse.move(box.x + 40, box.y + box.height / 2); await sleep(100);
		set(C, { last: T0 + 10 * MIN }); await feed();
		ok((await drawn())[0] !== C, `${name}: no move while the mouse is over the list`);
		await page.mouse.move(1000, 450); await sleep(2200); // no feed: the hold's own timer repaints
		ok((await drawn())[0] === C, `${name}: the held move happens once the mouse leaves`);
		// the open chat's row holds its routine move
		await page.locator(`#sessions .srow[data-id="${D}"]`).click(); await page.mouse.move(1000, 450); await sleep(2200);
		const pos = (await drawn()).indexOf(D);
		set(D, { last: T0 + 20 * MIN }); await feed(); await sleep(1800);
		ok((await drawn()).indexOf(D) === pos && pos > 0, `${name}: the open chat's row stays put (at ${pos})`);
		await page.locator(`#sessions .srow[data-id="${E}"]`).click(); await page.mouse.move(1000, 450); await sleep(2400);
		ok((await drawn())[0] === D, `${name}: it moves after another chat is opened`);
	} else {
		await open(false); await sleep(400);
		set(A, { last: T0 + MIN }); await feed();
		set(B, { last: T0 + 2 * MIN }); await feed();
		set(A, { last: T0 + 2 * MIN + 20_000 }); await feed(); // streaming: shown, it would stay under B
		await open(true); await feed();
		ok(await top2() === [A, B].join(), `${name}: with the drawer shut the list took the true order`);
		set(B, { last: T0 + 2 * MIN + 30_000 }); await feed();
		ok(await top2() === [A, B].join(), `${name}: drawer open, a streaming chat stays put`);
		await page.evaluate(() => document.getElementById('sessions').dispatchEvent(new Event('scroll')));
		set(C, { last: T0 + 10 * MIN }); await feed();
		ok((await drawn())[0] !== C, `${name}: no move right after a scroll`);
		await sleep(1500);
		ok((await drawn())[0] === C, `${name}: the held move happens about 1.5 s later`);
	}
	await ctx.close();
}
await run('desktop', { viewport: { width: 1280, height: 900 } });
await run('phone', { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
await b.close();
console.log(fail ? `${fail} failed` : 'all passed'); process.exitCode = fail ? 1 : 0;
