// The desktop stream stays up, and comes back without a blank flash (Ben, 2026-11-30: the viewer kept disconnecting and
// reconnecting on the Mac and in the app). Real browsers on a throwaway instance:
//   node app/test/e2e-desk-keepalive.mjs <base> <server.log> [seconds=60] [chromium|webkit|chromium,webkit]
// 1. Watches one connection for the given time (60 s = two of lib/wsbridge.mjs's 25 s pings; the browser's pong once closed the
//    socket, so every viewer was cut 25 s in), with the page faked into the background for 25 s of it (it dropped the stream after
//    15 s hidden; now 5 min): fails on any "[desktop] viewer left" line, a second "viewer on", or a new canvas.
// 2. The frame hiding and showing again (the app's hide/show messages): the last picture stays up as .stale until the new stream is
//    in, and the screen is never blank in between (sampled every animation frame).
// 3. The socket dying under it (closed from the page, as a phone back from the lock screen finds it): the picture stays up and a
//    connection that was up 5 s+ reconnects at once (no 1 s backoff plus a wait for the 2.5 s poll), with no "Connection lost" note.
// 4. A drop within 5 s of connecting (a server that accepts and closes) waits for the backoff: one reconnect, no loop, never blank.
// Slow by design (it waits out real pings), so not part of smoke.
import { chromium, webkit } from 'playwright';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
// WebKit needs Playwright's own WebKit build (not on the maintainer's server as of 2026-11-30), so Chromium unless asked
const [BASE, LOG, SECS = '60', WHICH = 'chromium'] = process.argv.slice(2);
if (!BASE || !LOG) { console.error('usage: e2e-desk-keepalive.mjs <base> <server.log> [seconds] [chromium|webkit|chromium,webkit]'); process.exitCode = 2; }
else {
	let fails = 0;
	const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
	const lines = (what) => readFileSync(LOG, 'utf8').split('\n').filter((l) => l.includes(`[desktop] viewer ${what}`));
	const waitLog = async (what, n, ms = 8000) => { const t = Date.now(); while (lines(what).length < n) { if (Date.now() - t > ms) return false; await sleep(50); } return true; };
	const EXE = { chromium: SHELL_EXE };
	const types = { chromium, webkit };
	// before the page's own scripts: a visibilityState the test can set, and a list of the page's WebSockets
	const init = () => {
		window.__vis = 'visible';
		window.__live = () => document.querySelector('#screen > div:not(.stale):not(.empty) canvas'); // the live stream's canvas
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__vis !== 'visible' });
		const W = window.WebSocket; window.__ws = [];
		// a real WebSocket comes back (noVNC checks the methods on the object's own prototype, so a subclass fails its check)
		const F = function (...a) { const w = new W(...a); window.__ws.push(w); return w; };
		F.prototype = W.prototype; Object.assign(F, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
		window.WebSocket = F;
	};
	const setVis = (page, v) => page.evaluate((v) => { window.__vis = v; document.dispatchEvent(new Event('visibilitychange')); }, v);
	// samples every animation frame: blank = no stale picture and no live canvas with a size
	const sampler = (page) => page.evaluate(() => {
		window.__blank = 0; window.__staleSeen = 0; window.__samples = 0; window.__sampling = true;
		const step = () => {
			if (!window.__sampling) return;
			const st = document.querySelector('#screen > .stale canvas'), lv = window.__live();
			window.__samples++; if (st && st.width > 0) window.__staleSeen++; else if (!(lv && lv.width > 0)) window.__blank++;
			requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	});
	const sampled = (page) => page.evaluate(() => { window.__sampling = false; return { blank: window.__blank, stale: window.__staleSeen, n: window.__samples }; });
	// back on a fresh stream: a new live canvas with a size, the .stale one gone
	const fresh = (page, ms = 8000) => page.waitForFunction(() => { const c = window.__live(); return c && c !== window.__canvas && c.width > 0 && !document.querySelector('#screen > .stale'); }, null, { timeout: ms }).then(() => true, () => false);

	const start = await api('POST', '/api/desktop', { label: 'e2e keepalive', width: 800, height: 600 });
	ok(start.status === 201, `desktop started (${start.status} ${start.error || ''})`);
	const id = start.desktop?.id;
	const browsers = [];
	if (!id) { console.log('1 failed'); process.exitCode = 1; } else try {
		const views = [];
		for (const name of WHICH.split(',')) {
			const b = await types[name].launch(EXE[name] ? { executablePath: EXE[name] } : {}); browsers.push(b);
			const ctx = await b.newContext({ viewport: { width: 1100, height: 760 } });
			await ctx.addInitScript(init);
			const page = await ctx.newPage();
			page.on('pageerror', (e) => { console.log(`${name} pageerror ${e.message}`); fails++; });
			await page.goto(`${BASE}/desktop/?id=${id}`); // the desktop page on its own, as the pop-out window and the frame load it
			await page.waitForFunction(() => { const c = document.querySelector('#screen canvas'); return c && c.width > 0 && !document.querySelector('#ctl').hidden; }, null, { timeout: 20000 });
			await page.evaluate(() => { window.__canvas = window.__live(); }); // a reconnect makes a new RFB and a new canvas
			views.push({ name, page });
			ok(true, `${name}: connected`);
		}

		// ---------- 1. one connection through the pings and a spell in the background ----------
		const on0 = lines('on').length;
		ok(lines('left').length === 0, 'no viewer left while connecting');
		console.log(`watching for ${SECS} s (in the background from 3 s to 28 s)…`);
		const t0 = Date.now();
		await sleep(3000); for (const v of views) await setVis(v.page, 'hidden');
		await sleep(25_000); for (const v of views) await setVis(v.page, 'visible');
		await sleep(Math.max(0, Number(SECS) * 1000 - (Date.now() - t0)));
		for (const v of views) {
			const same = await v.page.evaluate(() => window.__live() === window.__canvas && !document.querySelector('#note:not([hidden])'));
			ok(same, `${v.name}: still on its first connection after ${SECS} s, 25 s of it in the background`);
		}
		const l = lines('left');
		ok(l.length === 0, `no "[desktop] viewer left" in the log${l.length ? `: ${l.map((x) => x.replace(/.*viewer left/, '')).join(' | ')}` : ''}`);
		ok(lines('on').length === on0, 'no new viewer (no reconnect) while watching');

		for (const v of views) {
			const { page, name } = v;
			// ---------- 2. hidden and shown again: the picture stays up ----------
			let nl = lines('left').length, no = lines('on').length;
			await page.evaluate(() => window.postMessage({ t: 'desk', a: 'hide' }, location.origin));
			ok(await waitLog('left', nl + 1), `${name}: hide drops the stream`);
			ok(await page.evaluate(() => document.querySelector('#screen > .stale canvas') === window.__canvas && window.__canvas.width > 0), `${name}: the last picture is kept (.stale, the same canvas)`);
			await sampler(page);
			await page.evaluate(() => window.postMessage({ t: 'desk', a: 'show' }, location.origin));
			ok(await waitLog('on', no + 1), `${name}: show reconnects`);
			ok(await fresh(page), `${name}: a new live canvas, and the stale picture gone`);
			let s = await sampled(page);
			ok(s.blank === 0 && s.stale > 0, `${name}: never blank while it came back (${s.n} frames: ${s.stale} on the old picture, ${s.blank} blank)`);
			await page.evaluate(() => { window.__canvas = window.__live(); });

			// ---------- 3. the socket dies under a connection that was up 5 s+: picture kept, back at once ----------
			const killWs = () => page.evaluate(() => { const ws = window.__ws.filter((w) => /\/ws\?/.test(w.url) && w.readyState === 1).at(-1); ws.close(); });
			await sleep(5500);
			nl = lines('left').length; no = lines('on').length;
			await sampler(page);
			let t1 = Date.now();
			await killWs();
			ok(await waitLog('left', nl + 1), `${name}: the socket closed`);
			ok(await waitLog('on', no + 1, 4000), `${name}: reconnected`);
			let back = Date.now() - t1;
			ok(await fresh(page), `${name}: a new live canvas, and the stale picture gone`);
			s = await sampled(page);
			ok(back < 2000, `${name}: back in ${back} ms (a working connection's drop does not wait for the backoff and the poll)`);
			// only the 'connect' handler focuses the canvas (the poll never does): proves that handler ran in full (a scripted edit once
			// left touchShow/soundStart/focus behind a // comment on that line)
			ok(await page.evaluate(() => document.activeElement === window.__live()), `${name}: the new canvas has the keyboard (the connect handler ran in full)`);
			ok(s.blank === 0 && s.stale > 0, `${name}: never blank while it came back (${s.n} frames: ${s.stale} on the old picture, ${s.blank} blank)`);
			ok(!(await page.evaluate(() => /Connection lost/.test(document.querySelector('#note:not([hidden])')?.textContent || ''))), `${name}: no "Connection lost" note for it`);
			await page.evaluate(() => { window.__canvas = window.__live(); });

			// ---------- 4. a drop within 5 s of connecting (a flapping server) backs off: never a tight loop ----------
			nl = lines('left').length; no = lines('on').length;
			await sampler(page);
			t1 = Date.now();
			await killWs();
			ok(await waitLog('left', nl + 1), `${name}: the young socket closed`);
			ok(await waitLog('on', no + 1, 6000), `${name}: reconnected after the backoff`);
			back = Date.now() - t1;
			ok(await fresh(page), `${name}: a new live canvas, and the stale picture gone`);
			s = await sampled(page);
			ok(back >= 1000, `${name}: waited ${back} ms (the 1 s backoff at least, not at once)`);
			ok(s.blank === 0 && s.stale > 0, `${name}: still never blank (${s.n} frames: ${s.stale} on the old picture, ${s.blank} blank)`);
			ok(lines('on').length === no + 1, `${name}: one reconnect, no loop`);
		}
	} catch (e) {
		ok(false, `stopped: ${e.message.split('\n')[0]}`); // a timeout or a page that never connected is a failure, never "all ok"
	} finally {
		for (const b of browsers) await b.close().catch(() => {});
		await api('DELETE', `/api/desktop/${id}`).catch(() => {});
		console.log(fails ? `${fails} failed` : 'all ok');
		process.exitCode = fails ? 1 : 0;
	}
}
