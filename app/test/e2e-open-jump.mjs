// Usage: node app/test/e2e-open-jump.mjs <throwaway base>
// Opening a chat jumps to its end (Ben, 2026-11-17: "selecting new chat still scrolls through whole transcript on mobile"). On a phone-like
// connection (150 ms, 200 KB/s) the history arrives in pieces over about a second; the pane must stay hidden meanwhile, and every
// frame on which it is visible must already be at the end. Phone layout, a chat switch and a fresh load. (Flat was dropped 2026-11-18.)
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const base = process.argv[2];
const list = (await (await fetch(base + '/api/sessions')).json()).sessions;
if (list.length < 6) { console.log('FAIL needs an instance listing at least 6 conversations'); process.exit(1); }
const big = list.slice(0, 12)[3], other = list[5];
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const watch = (p, ms) => p.evaluate((ms) => new Promise((res) => { const L = document.getElementById('log'), out = [], t0 = performance.now();
	const tick = () => { out.push({ t: Math.round(performance.now() - t0), top: L.scrollTop, end: L.scrollHeight - L.clientHeight, op: Number(getComputedStyle(L).opacity), n: L.children.length }); if (performance.now() - t0 < ms) requestAnimationFrame(tick); else res(out); }; requestAnimationFrame(tick); }), ms);
for (const [label, init] of [['shine', null]]) { // Flat was dropped 2026-11-18
	const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	if (init) await ctx.addInitScript(init);
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	const cdp = await ctx.newCDPSession(p); await cdp.send('Network.enable');
	await p.goto(`${base}/#/s/${other.id}`); await p.waitForTimeout(2500);
	await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200 * 1024, uploadThroughput: 100 * 1024 });
	const w = watch(p, 11000); await p.evaluate((id) => { location.hash = '#/s/' + id; }, big.id); const f = await w;
	const hid = f.findIndex((x) => x.op <= 0.01), shown = f.slice(Math.max(0, hid)).filter((x) => x.op > 0.01 && x.n > 1), grew = new Set(f.filter((x) => x.op <= 0.01).map((x) => x.n)).size;
	ok(grew > 2, `${label}: the history arrived in pieces while the pane was hidden (${grew} sizes)`);
	ok(shown.length > 0 && shown.every((x) => x.end - x.top < 3), `${label}: every visible frame is at the end (${shown.filter((x) => x.end - x.top >= 3).length} were not)`);
	ok(shown.length && shown[0].t < 10500, `${label}: shown after ${shown[0]?.t} ms`);
	// a fresh load of the same chat
	const w2p = p.reload().then(() => watch(p, 11000)); const f2 = await w2p; const s2 = f2.filter((x) => x.op > 0.01 && x.n > 1);
	ok(s2.length > 0 && s2.every((x) => x.end - x.top < 3), `${label}: after a reload too (${s2.filter((x) => x.end - x.top >= 3).length} frames off the end)`);
	ok(!errs.length, `${label}: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
await b.close();
