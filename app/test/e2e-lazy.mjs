// Usage: node app/test/e2e-lazy.mjs <throwaway base>
// Lazy history and the cache of opened chats (Ben, 2026-11-17). Phone layout, throttled like a phone over VPN (150 ms, 200 KB/s):
//  1. a long chat opens with only its latest stretch, at the end; scrolling up loads the rest a stretch at a time while the lines under
//     the reader stay put, until the chat's first message; the messages drawn then match the full history;
//  2. reopening a chat shows its cached copy at once (well before the server could answer), at the end;
//  3. after a reload the copy comes from IndexedDB;
//  4. a cached copy the server no longer recognises (its log was rebuilt) stays on screen until the fresh copy replaces it, never blank;
//  6. (2026-11-19) left alone, an open chat keeps only its latest stretch (the background fill is gone: Safari reloaded build for
//     using too much memory), yet the files pane lists every file of the whole chat (the part not drawn comes from GET …/refs), the
//     same list as with the whole chat drawn, also after a chat switch with the pane open;
//  7. (2026-11-19) a big tool step of a finished turn lets go of its details: opening it asks GET …/step and shows its whole output.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2];
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const full = async (id) => { // the whole history, read up to `caughtup` (the stream itself stays open)
	const ac = new AbortController(), r = await fetch(`${base}/api/sessions/${id}/events`, { signal: ac.signal }), rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
	for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); if (buf.includes('"t":"caughtup"')) break; }
	ac.abort(); return buf.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))).filter((e) => e.seq); };
const rows = (await (await fetch(base + '/api/sessions')).json()).sessions.filter((r) => r.state !== 'running' && Date.now() - (r.last || r.lastMessageAt || 0) > 10 * 60_000).slice(0, 20); // chats nobody is adding to while it runs
// the biggest one that read or edited files (a voice-only chat has nothing for the files pane, 6., or a big step, 7.)
const touches = (evs) => evs.some((e) => e.t === 'assistant' && e.blocks?.some((b) => b.type === 'tool_use' && ['Read', 'Edit', 'Write'].includes(b.name)));
let big = null, bigN = 0; for (const r of rows) { const evs = await full(r.id), n = evs.length; if (n > bigN && touches(evs)) { big = r; bigN = n; } }
const other = rows.find((r) => r.id !== big.id);
if (!big || bigN < 300) { console.log(`FAIL needs a chat with 300+ events among the 20 newest quiet ones (best ${bigN})`); process.exit(1); }
const users = (await full(big.id)).filter((e) => e.t === 'user').length;
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const cdp = await ctx.newCDPSession(p); await cdp.send('Network.enable');
const slow = () => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200 * 1024, uploadThroughput: 100 * 1024 });
const atEnd = () => p.evaluate(() => { const L = document.getElementById('log'); return L.scrollHeight - L.clientHeight - L.scrollTop < 3; });
const nUsers = () => p.evaluate(() => document.querySelectorAll('#log .user').length);
const watch = (ms) => p.evaluate((ms) => new Promise((res) => { const L = document.getElementById('log'), out = [], t0 = performance.now();
	const tick = () => { out.push({ t: Math.round(performance.now() - t0), op: Number(getComputedStyle(L).opacity), n: L.children.length, end: L.scrollHeight - L.clientHeight - L.scrollTop }); if (performance.now() - t0 < ms) requestAnimationFrame(tick); else res(out); }; requestAnimationFrame(tick); }), ms);
const open = (id) => p.evaluate((id) => { location.hash = '#/s/' + id; }, id);
await p.goto(`${base}/#/s/${other.id}`); await p.evaluate(() => localStorage.setItem('history-fill', '0')); // 1-5 test loading on scroll and the cache; 6 turns the fill back on
await p.waitForTimeout(2000); await slow();
// 1. first open: the latest stretch
await open(big.id); await p.waitForFunction(() => !document.getElementById('log').classList.contains('loading'), null, { timeout: 15000 });
const first = await nUsers(); // right as it shows: the rest follows by itself (6.), so count before it does
ok(first > 0 && first < users, `opens with its latest stretch only (${first} of ${users} messages)`);
ok(await atEnd(), 'at the end');
ok(await p.evaluate(() => document.getElementById('log').classList.contains('has-older')), 'knows there is more above');
await p.evaluate(() => { const L = document.getElementById('log'); L.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 })); L.scrollTop = Math.max(0, L.scrollHeight - L.clientHeight - 1500); L.dispatchEvent(new Event('scroll')); });
// scroll up: older stretches arrive above, the lines under the reader stay put
let steady = true, hops = 0;
for (let i = 0; i < 20 && (await p.evaluate(() => document.getElementById('log').classList.contains('has-older'))); i++) {
	const before = await p.evaluate(() => { const L = document.getElementById('log'); L.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 })); L.scrollTop = 200; L.dispatchEvent(new Event("scroll")); /* a reader scrolling up: a gesture un-sticks the view */ const el = [...L.querySelectorAll('.user')][0]; window.__anchor = el; return el.getBoundingClientRect().top; });
	await p.waitForTimeout(1800); hops++;
	const after = await p.evaluate(() => window.__anchor.getBoundingClientRect().top);
	if (Math.abs(after - before) > 2) { steady = false; console.log(`      anchor moved ${Math.round(before)} -> ${Math.round(after)}`); }
}
ok(!(await p.evaluate(() => document.getElementById('log').classList.contains('has-older'))), `scrolling up reached the first message (${hops} stretches)`);
ok(steady, 'the lines under the reader stayed put as each stretch arrived');
ok(await nUsers() === users, `all ${users} messages drawn, in full (${await nUsers()})`);
ok(await p.evaluate(() => { const u = document.querySelector('#log .user .bubble'); return !!u; }), 'the first message is there');
// 2. reopen from the in-memory copy (back at the end first: a chat reopens where it was left, 2026-11-25, and 2-4 are about the cache)
await p.locator('#jump').click(); await p.waitForTimeout(800);
await open(other.id); await p.waitForTimeout(2500);
let f = await (async () => { const w = watch(1500); await open(big.id); return w; })();
let vis = f.find((x) => x.op > 0.5 && x.n > 3);
ok(vis && vis.t < 120 && vis.end < 3, `reopening shows the cached copy at once (${vis?.t} ms, at the end: ${vis && vis.end < 3})`);
await p.waitForTimeout(2500);
ok(await atEnd(), 'still at the end once the server caught up');
// 3. after a reload: from IndexedDB
await open(other.id); await p.waitForTimeout(2500); await p.reload(); await p.waitForTimeout(2500); await slow();
f = await (async () => { const w = watch(1500); await open(big.id); return w; })();
vis = f.find((x) => x.op > 0.5 && x.n > 3);
ok(vis && vis.t < 200, `after a reload the copy comes from this device (${vis?.t} ms)`);
await p.waitForTimeout(2500);
// 4. a copy the server will not continue (its log was rebuilt; or the copy was cut inside one huge turn): shown, then replaced, never blank
for (const [why, mut] of [['rebuilt log', ['epoch', 'stale000']], ['cut inside a turn', ['mid', true]]]) {
	await open(other.id); await p.waitForTimeout(2500);
	await p.evaluate(([id, mut]) => new Promise((res) => { const r = indexedDB.open('build-history', 1); r.onsuccess = () => { const st = r.result.transaction('chats', 'readwrite').objectStore('chats'); const g = st.get(id); g.onsuccess = () => { const rec = g.result; rec[mut[0]] = mut[1]; st.put(rec).onsuccess = () => res(); }; }; }), [big.id, mut]);
	await p.reload(); await p.waitForTimeout(2500); await slow();
	f = await (async () => { const w = watch(5000); await open(big.id); return w; })();
	const hid = Math.max(0, f.findIndex((x) => x.op < 0.01)); // the switch itself hides the pane for a moment: count from there, not from the chat being left
	const firstVis = f.findIndex((x, i) => i >= hid && x.op > 0.5 && x.n > 0), later = f.slice(Math.max(0, firstVis));
	ok(firstVis >= 0 && f[firstVis].t < 200, `${why}: copy shown at once (${f[firstVis]?.t} ms)`);
	ok(later.every((x) => x.n > 0 && x.op > 0.5), `${why}: never blank while the fresh copy replaced it (${later.filter((x) => !(x.n > 0 && x.op > 0.5)).length} empty or hidden frames)`);
	await p.waitForTimeout(1500);
	ok(await atEnd(), `${why}: ends at the end`);
	ok(await nUsers() === first, `${why}: the fresh copy replaced it (${await nUsers()} messages, a fresh open had ${first})`);
}
// 5. ⌃F finds in the whole chat: opening it brings in the rest
await p.keyboard.press('Control+f'); await p.waitForTimeout(8000);
ok(!(await p.evaluate(() => document.getElementById('log').classList.contains('has-older'))) && (await nUsers()) === users, `⌃F loads the rest of the chat (${await nUsers()} of ${users} messages)`);
// the files pane of the whole chat drawn (after ⌃F): the list every later check compares with
await p.keyboard.press('Escape'); await p.waitForTimeout(300);
const pane = () => p.evaluate(() => { const v = document.querySelector('.fsec[data-sec="files"]'); return v ? [...v.querySelectorAll('[data-fp]')].map((r) => r.dataset.fp).sort().join('|') : null; });
const paneIs = (want) => p.waitForFunction((want) => { const v = document.querySelector('.fsec[data-sec="files"]'); return v && [...v.querySelectorAll('[data-fp]')].map((r) => r.dataset.fp).sort().join('|') === want; }, want, { timeout: 30000 }).catch(() => {});
await p.keyboard.press('Control+e'); await p.waitForTimeout(1500);
const fullFiles = await pane(); const nFull = (fullFiles || '').split('|').filter(Boolean).length;
ok(nFull > 0, `the fully drawn chat lists its files (${nFull})`);
await p.keyboard.press('Control+e'); await p.waitForTimeout(300); // closes the pane
// 6. left alone: only the latest stretch stays; the pane still lists the whole chat's files
await open(other.id); await p.waitForTimeout(2500);
await p.evaluate(() => { localStorage.removeItem('history-fill'); localStorage.setItem('prefetch', '0'); indexedDB.deleteDatabase('build-history'); localStorage.removeItem('hc-index'); localStorage.removeItem('scroll-pos'); }); await p.reload(); await p.waitForTimeout(2500); await slow();
await open(big.id); await p.waitForTimeout(8000);
const left = await nUsers();
ok(left < users && await p.evaluate(() => document.getElementById('log').classList.contains('has-older')), `left alone, the chat keeps only its latest stretch (${left} of ${users} messages after 8 s)`);
ok(await atEnd(), 'and the view stayed at the end');
await p.keyboard.press('Control+e'); await paneIs(fullFiles);
let got = await pane();
ok(got === fullFiles, `the files pane lists every file of the whole chat without drawing it (${(got || '').split('|').filter(Boolean).length} of ${nFull})`);
if (got !== fullFiles) { const a = new Set((got || '').split('|')), b = new Set(fullFiles.split('|')); console.log('     missing:', [...b].filter((x) => !a.has(x)).slice(0, 8).join(' '), '\n     extra:', [...a].filter((x) => !b.has(x)).slice(0, 8).join(' ')); }
ok(await nUsers() === left, `and opening the pane drew nothing more (${await nUsers()} messages)`);
// pane open while switching chats, no cached copy
await open(other.id); await p.waitForTimeout(2500);
await p.evaluate(() => { indexedDB.deleteDatabase('build-history'); localStorage.removeItem('hc-index'); });
await p.reload(); await p.waitForTimeout(2500); await slow();
await p.keyboard.press('Control+e'); await p.waitForTimeout(800); // the pane is open on the other chat
await open(big.id); await paneIs(fullFiles);
got = await pane();
ok(got === fullFiles, `files pane open across a switch lists every file of the whole chat (${(got || '').split('|').filter(Boolean).length} of ${nFull})`);
await open(other.id); await p.waitForTimeout(1500); await open(big.id); await paneIs(fullFiles);
got = await pane();
ok(got === fullFiles, `and again after switching away and back, from the cache (${(got || '').split('|').filter(Boolean).length} of ${nFull})`);
await p.keyboard.press('Control+e'); await p.waitForTimeout(300);
// 7. a big step of a finished turn: its details come back from the server when it is opened
const evs = await full(big.id), bigRes = new Map();
const names = new Map(); for (const e of evs) if (e.t === 'assistant') for (const b of e.blocks || []) if (b.type === 'tool_use') names.set(b.id, b.name);
for (const e of evs) if (e.t === 'tool_result' && !e.parent && !e.isError && (e.text || '').length >= 2400 && !['Read', 'Agent', 'Task', 'TodoWrite', 'mcp__build__run_script'].includes(names.get(e.id))) bigRes.set(e.id, e.text); // shown as plain output
const sid = await p.evaluate((ids) => ids.find((id) => { const el = document.querySelector(`#log .step[data-step="${id}"]`); return el && !el.closest('.group.running'); }) || null, [...bigRes.keys()]);
if (!sid) console.log('skip 7: no big finished step in the drawn stretch');
else {
	const asked = []; p.on('request', (r) => { if (/\/step\?id=/.test(r.url())) asked.push(r.url()); });
	await p.evaluate((id) => { const el = document.querySelector(`#log .step[data-step="${id}"]`), g = el.closest('.group'); if (g && !g.classList.contains('open')) g.querySelector('.gchip').click(); el.scrollIntoView({ block: 'center' }); }, sid);
	await p.waitForTimeout(300);
	await p.click(`#log .step[data-step="${sid}"] > .shead`);
	const tail = bigRes.get(sid).slice(2000, 2060).trim().split('\n')[0].slice(0, 30);
	const shown = await p.waitForFunction(([id, t]) => (document.querySelector(`#log .step[data-step="${id}"] .detail`)?.textContent || '').includes(t), [sid, tail], { timeout: 15000 }).then(() => true, () => false);
	ok(asked.some((u) => u.includes(encodeURIComponent(sid))), `opening a big finished step asks the server for its details (${asked.length} request${asked.length === 1 ? '' : 's'})`);
	ok(shown, 'and shows its whole output, past the part kept on the page');
	await p.click(`#log .step[data-step="${sid}"] > .shead`); await p.waitForTimeout(200);
	ok(await p.evaluate((id) => document.querySelector(`#log .step[data-step="${id}"] .detail`).childElementCount === 0, sid), 'folded, it lets go of what it drew');
	await p.click(`#log .step[data-step="${sid}"] > .shead`);
	const again = await p.waitForFunction(([id, t]) => (document.querySelector(`#log .step[data-step="${id}"] .detail`)?.textContent || '').includes(t), [sid, tail], { timeout: 15000 }).then(() => true, () => false);
	ok(again, 'folded and opened again, it shows it again');
}
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await b.close();
