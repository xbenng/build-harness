// Usage: node app/test/e2e-prefetch.mjs <throwaway base>
// Prefetch (Ben, 2026-11-17: "preemptive load and caching"): a few seconds after the list loads, the top rows' latest stretches are in the
// device's cache, one request at a time and only for the top rows; a chat never opened in this browser then shows at once on a phone-speed
// link; rows scrolled into view are fetched once; nothing is fetched with Save-Data.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2];
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const older = []; let live = 0, peak = 0;
p.on('request', (r) => { if (/\/older\?/.test(r.url())) { older.push(r.url().match(/sessions\/([0-9a-f-]+)/)[1]); live++; peak = Math.max(peak, live); } });
p.on('requestfinished', (r) => { if (/\/older\?/.test(r.url())) live--; });
const cdp = await ctx.newCDPSession(p); await cdp.send('Network.enable');
await p.goto(base); await p.waitForTimeout(9000);
const top = await p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].slice(0, 12).map((r) => r.dataset.id || r.getAttribute('data-id')));
const cached = await p.evaluate(() => new Promise((res) => { const r = indexedDB.open('build-history', 1); r.onsuccess = () => { const q = r.result.transaction('chats').objectStore('chats').getAll(); q.onsuccess = () => res(q.result.map((x) => ({ id: x.id, n: x.events.length, first: x.events[0].t }))); }; }));
ok(cached.length >= 6 && cached.length <= 8, `the top rows are in the cache after a few seconds (${cached.length})`);
ok(cached.every((c) => c.first === 'user'), 'each copy starts at a turn');
ok(new Set(older).size <= 8 && peak === 1, `only the top rows were asked for, one at a time (${new Set(older).size} chats, ${peak} at once)`);
if (top[0]) ok(cached.some((c) => c.id === top[0]) && !cached.some((c) => c.id === top[10]), 'the first row is there, the eleventh is not');
// a first open on a phone-speed link
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200 * 1024, uploadThroughput: 100 * 1024 });
const target = cached.filter((c) => c.n > 3)[1] || cached[0];
const w = p.evaluate(() => new Promise((res) => { const L = document.getElementById('log'), out = [], t0 = performance.now(); const tick = () => { out.push({ t: Math.round(performance.now() - t0), op: Number(getComputedStyle(L).opacity), n: L.querySelectorAll('.user').length, end: L.scrollHeight - L.clientHeight - L.scrollTop }); if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else res(out); }; requestAnimationFrame(tick); }));
await p.evaluate((id) => { location.hash = '#/s/' + id; }, target.id); const f = await w;
const vis = f.find((x) => x.op > 0.5 && x.n > 0);
ok(vis && vis.t < 250 && vis.end < 3, `a chat never opened here shows at once, at the end (${vis?.t} ms)`);
await p.waitForTimeout(2500);
ok(await p.evaluate(() => { const L = document.getElementById('log'); return L.scrollHeight - L.clientHeight - L.scrollTop < 3 && L.querySelectorAll('.user').length > 0; }), 'and is still right once the server caught up');
// rows in view after scrolling the list are fetched (Ben: "should work on mobile for convos in view in sidebar")
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
if (!(await p.locator('#app.drawer-open').count())) { await p.click('#menu'); await p.waitForTimeout(600); }
const seenBefore = new Set(older);
const inView = await p.evaluate(() => { const L = document.getElementById('sessions'); L.scrollTop = 84 * 14; return new Promise((res) => setTimeout(() => { const b = L.getBoundingClientRect(); res([...L.querySelectorAll('.srow')].filter((r) => { const x = r.getBoundingClientRect(); return x.top >= b.top && x.bottom <= b.bottom; }).map((r) => r.dataset.id)); }, 300)); });
await p.waitForTimeout(5000);
const got = inView.filter((id) => older.includes(id));
ok(inView.length >= 3 && got.length === inView.length && inView.some((id) => !seenBefore.has(id)), `rows scrolled into view in the sidebar are fetched (${got.length} of ${inView.length} in view)`);
ok(peak === 1, `still one request at a time (${peak})`);
// a second look at the same rows fetches nothing again: a copy, however old, is continued by the stream
const n0 = older.length; await p.evaluate(() => { const L = document.getElementById('sessions'); L.scrollTop = 0; }); await p.waitForTimeout(3500);
await p.evaluate(() => { const L = document.getElementById('sessions'); L.scrollTop = 84 * 14; }); await p.waitForTimeout(3500);
ok(older.length === n0, `rows already in the cache are not fetched again (${older.length - n0} more requests)`);
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await ctx.close();
// Save-Data: nothing is fetched ahead
const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await ctx2.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true }));
const q = await ctx2.newPage(); let n2 = 0; q.on('request', (r) => { if (/\/older\?/.test(r.url())) n2++; }); await q.goto(base); await q.waitForTimeout(6000);
ok(n2 === 0, `nothing fetched ahead with Save-Data (${n2})`);
await b.close();
