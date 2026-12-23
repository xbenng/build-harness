// A performance check of THIS tree against budgets (test/perf/budgets.json): proves a change did not cost speed.
//   cd app && node test/perf/run.mjs [--calibrate] [--runs=5] [--only=api|page] [--quick] [--vs=master] [--json=file] [--no-retry] [--test-quick-inflate=N] [--wait] [--force]
// --only=api|page judges only that group (a change under app/lib, app/routes, app/server.mjs: api; under app/public: page; both: no --only):
// the other group's metrics are neither measured nor judged, and the last line names the group(s) that were.
// --quick (routine changes, about 1 minute per group): 3 samples, the page group on the phone (CPU x4) only, the same limits. All within limits:
// exit 0, "quick mode". Any metric OVER (or not measured) in a quick pass: that group is measured again in FULL (5 samples, both devices, and
// the usual re-measure that counts only if OVER twice) and only that full result fails, so quick never fails what the full check would pass.
// Use the full run (no --quick) for a refactor of the request path or page boot, a quick number within 10% of a limit, or when a reviewer asks.
// About 5 minutes on a quiet box (294 s measured); every group that is OVER is measured again, so up to about 10 minutes (api +90 s,
// page +210 s). Run it in the BACKGROUND and poll its log (a foreground tool call may stop at 2 to 10 minutes). One run at a time on the
// box: a lock file (/tmp/build-perf.lock) refuses a second one with exit 2. Times in the log are local time.
// Exit 0 = every metric within its limit, 1 = at least one OVER or a metric with too few samples to judge (NOT MEASURED), 2 = not judged
// (box busy before or during the runs, no memory, another run going, set-up failed, --force). --wait polls up to 10 minutes for a quiet box.
// --no-retry judges the first pass only (no re-measure of what is OVER).
// Counts and bytes (requests, bytes on the wire, script bytes, the list's size) come out the same in every sample. One that is OVER in
// EVERY sample of a pass is final: it is not measured again in full or re-measured, since another pass cannot change it (2026-12-01; a
// quick page run on an over-budget master took 416 s for a verdict its first 62 s already held). Only timings are re-measured.
// Every judged run of a clean tree saves its medians to /tmp/build-perf-results/<commit>.json; --vs=<rev> (e.g. --vs=master) prints this
// run's medians beside that commit's saved ones, so a branch is compared with master without running master again. No saved run for
// that commit: it says so (run perf once in a worktree of it; the saved file is reused by every later comparison until master moves).
// What it does: makes (or reuses) a synthetic fixture of ~600 chats and one 30 MB chat under /tmp (test/perf/fixture.mjs, seeded, never real
// transcripts), starts throwaway instances of this tree on it with test/instance.sh (background timers off), and measures
//   api  (a fresh instance per run): start to /healthz, the sidebar list cold / in its cache / after the cache expired, its size as sent
//        (br), the longest /healthz delay (probe in a separate process, test/perf/probe.mjs) during a list after expiry and during 5
//        concurrent callers, their wall time, the big chat's server-side open;
//   page (one instance, headless Chromium, a fresh context per run): desktop and a phone (390x844, CPU x4): requests, bytes on the wire,
//        DOMContentLoaded, first sidebar row on screen, script time; the warm reload (its request count leaves out what the browser's
//        cache answered: the round trips, 2026-12-23); the big chat opened in the page.
// --calibrate measures TWO full passes (about 10 minutes, in the background, on a quiet box) and rewrites the baselines and limits in
// budgets.json: do it on purpose, after a change that is accepted to cost time, say why in the commit, and put the budgets.json diff next to
// master's numbers (a recalibration on the same branch absorbs any regression). Limits: time = max(baseline x 1.25, baseline + 10 ms, the
// higher pass median x 1.15), never over baseline x 1.5; bytes = baseline + 5%; requests = baseline + 3. The compared figure is the median
// of the runs; the worst is shown beside it.
// Method notes (scratch/perf-2026-11-28): BOARD_SUMMARIES=0 (the board's timer would pre-warm the list cache), the first browser run pays
// for starting the browser (one untimed warm-up), the probe is its own process.
import { execFile, fork } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import path from 'node:path';
import { ensureFixture } from './fixture.mjs';
import { end } from '../lib/end.mjs';

const HERE = import.meta.dirname, APP = path.join(HERE, '..', '..'), BUDGETS = path.join(HERE, 'budgets.json');
const argv = process.argv.slice(2), has = (k) => argv.includes(`--${k}`), val = (k, d) => (argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] ?? d;
const CALIBRATE = has('calibrate'), FULL_RUNS = Number(val('runs', 5)), QUICK = has('quick'), ONLY = val('only', 'api,page').split(','), JSON_OUT = val('json', ''), FORCE = has('force'), WAIT = has('wait'), VS = val('vs', '');
let RUNS = FULL_RUNS, DEVICES = ['desktop', 'phone'];   // a quick pass sets 3 runs and the phone only (pass())
const QUICK_RUNS = 3;
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB'), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the instances keep the sidebar list cached LIST_CACHE ms (live: 4 s), so waiting out the cache costs CACHE_WAIT instead of 4.6 s; the 20-call burst
// (about 150 ms) still fits inside one cache window
const LIST_CACHE = 1000, CACHE_WAIT = LIST_CACHE + 100;
const now = () => performance.now();
const epoch = () => performance.timeOrigin + performance.now();
const med = (a) => { const s = a.filter((x) => x != null && !Number.isNaN(x)).sort((p, q) => p - q); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const worst = (a) => { const s = a.filter((x) => x != null && !Number.isNaN(x)); return s.length ? Math.max(...s) : null; };
// ---- the metrics: key -> [label, unit]. The table prints them in this order. ----
const M = {
	start_ms: ['server start to the first /healthz 200 (instance.sh start)', 'ms'],
	list_cold_ms: ['sessions list, first call after start', 'ms'],
	list_warm_ms: ['sessions list inside its cache', 'ms'],
	list_burst_ms: ['20 sequential sessions lists inside the cache (a lost cache shows as a multiple)', 'ms'],
	list_expired_ms: ['sessions list after its cache expired', 'ms'],
	list_bytes: ['sessions list as sent (Accept-Encoding br)', 'bytes'],
	stall_expired_ms: ['longest /healthz delay during a list after expiry', 'ms'],
	conc5_ms: ['5 concurrent list callers, wall time', 'ms'],
	stall_conc5_ms: ['longest /healthz delay during the 5 callers', 'ms'],
	bigchat_open_ms: ['big chat (30 MB), server-side open (events tail=1 to caughtup)', 'ms'],
	stall_bigchat_ms: ['longest /healthz delay while the big chat opens', 'ms']
};
for (const k of ['desktop', 'phone']) {
	const n = k === 'desktop' ? 'desktop' : 'phone x4';
	Object.assign(M, {
		[`${k}_load_requests`]: [`page load ${n}: requests`, 'count'], [`${k}_load_bytes`]: [`page load ${n}: bytes on the wire`, 'bytes'], [`${k}_load_js_bytes`]: [`page load ${n}: script bytes on the wire (own budget)`, 'bytes'],
		[`${k}_load_dcl_ms`]: [`page load ${n}: DOMContentLoaded`, 'ms'], [`${k}_load_rows_ms`]: [`page load ${n}: first sidebar row on screen`, 'ms'],
		[`${k}_load_script_ms`]: [`page load ${n}: script time`, 'ms'],
		[`${k}_warm_requests`]: [`warm reload ${n}: requests (cache hits left out)`, 'count'], [`${k}_warm_bytes`]: [`warm reload ${n}: bytes on the wire`, 'bytes'],
		[`${k}_warm_dcl_ms`]: [`warm reload ${n}: DOMContentLoaded`, 'ms'], [`${k}_warm_rows_ms`]: [`warm reload ${n}: first sidebar row on screen`, 'ms'],
		[`${k}_open_big_ms`]: [`big chat opened in the page ${n}: tap to last message on screen`, 'ms']
	});
}
const samples = Object.fromEntries(Object.keys(M).map((k) => [k, []]));
const push = (k, v) => { if (v != null && !Number.isNaN(v)) samples[k].push(v); };

// ---- the box ----
const availMB = () => { const m = /MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8')); return m ? Math.round(Number(m[1]) / 1024) : 0; };
const cpu = () => { const f = readFileSync('/proc/stat', 'utf8').split('\n')[0].split(/\s+/).slice(1).map(Number); return { idle: f[3] + (f[4] || 0), total: f.reduce((a, x) => a + x, 0) }; };
const idleBetween = (a, b) => (b.total > a.total ? (b.idle - a.idle) / (b.total - a.total) : 1);   // share of all CPUs idle between two cpu() reads
const QUIET = 0.75, BUSY_RUN = 0.6;   // idle share needed to start; below it during a run, that run was taken on a busy box
async function idleNow(ms = 2000) { const a = cpu(); await sleep(ms); return idleBetween(a, cpu()); }
let busyRuns = 0;   // runs of the current pass that overlapped a busy box
const timed = async (fn) => { const a = cpu(); try { return await fn(); } finally { if (idleBetween(a, cpu()) < BUSY_RUN) busyRuns++; } };
const LOCK = '/tmp/build-perf.lock';
function takeLock() {
	for (let i = 0; i < 2; i++) {
		try { writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch {}
		let pid = 0; try { pid = Number(readFileSync(LOCK, 'utf8')); } catch {}
		let alive = false; if (pid) { try { process.kill(pid, 0); alive = true; } catch {} }
		if (alive) return false;
		try { unlinkSync(LOCK); } catch {}   // a stale lock of a run that is gone
	}
	return false;
}
const dropLock = () => { try { if (Number(readFileSync(LOCK, 'utf8')) === process.pid) unlinkSync(LOCK); } catch {} };

// ---- instances: only through test/instance.sh ----
const active = new Set();
const sh = (args, opts = {}) => new Promise((resolve) => execFile('bash', args, { encoding: 'utf8', timeout: 90000, ...opts }, (err, so, se) => resolve({ err, so, se })));
async function startInstance(fx) {
	const env = [`ACCOUNTS=personal:${fx.configDir}`, `RESTRICT_CWD=${fx.dir}`, 'BOARD_SUMMARIES=0', `LIST_CACHE_MS=${LIST_CACHE}`, 'SEARCH_WARM=0', 'VIZ_LEDGER_MS=3600000', 'GIT_OPTIONAL_LOCKS=0', 'UV_THREADPOOL_SIZE=16', 'LANG=C.UTF-8'];
	const t0 = now(); const r = await sh([path.join(APP, 'test/instance.sh'), 'start', ...env]); const startMs = now() - t0;
	const m = /^BASE=(\S+)\nD=(\/tmp\/build-test-[A-Za-z0-9]+)\nPORT=(\d+)/m.exec(r.so || '');
	if (r.err || !m) throw new Error(`instance did not start: ${(r.se || '').slice(-400)}`);
	active.add(m[2]);
	return { base: m[1], D: m[2], port: Number(m[3]), startMs };
}
async function stopInstance(inst) {
	if (!inst || !/^\/tmp\/build-test-[A-Za-z0-9]+$/.test(inst.D)) return;
	await sh([path.join(APP, 'test/instance.sh'), 'stop', inst.D], { timeout: 60000 }); active.delete(inst.D);
}
async function stopAll() { for (const D of [...active]) await stopInstance({ D }); }
const probes = new Set();   // forked probes: a signal must stop them too (they also end when their parent goes away)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { for (const c of probes) try { c.kill('SIGKILL'); } catch {} dropLock(); stopAll().finally(() => process.kill(process.pid, 'SIGKILL')); });

// ---- http ----
function get(base, p, { enc = null, agent = false, timeout = 60000 } = {}) {
	return new Promise((resolve, reject) => {
		const t0 = now(), u = new URL(p, base);
		const req = http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search, agent, headers: enc ? { 'accept-encoding': enc } : {}, timeout }, (res) => {
			const chunks = []; res.on('data', (c) => chunks.push(c));
			res.on('end', () => { const wire = Buffer.concat(chunks), ce = res.headers['content-encoding'] || null; let body = wire; try { if (ce === 'br') body = zlib.brotliDecompressSync(wire); else if (ce === 'gzip') body = zlib.gunzipSync(wire); } catch {} resolve({ status: res.statusCode, ms: now() - t0, wire: wire.length, body, e0: epoch() - (now() - t0), e1: epoch() }); });
			res.on('error', reject);
		});
		req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
	});
}
function startProbe(base) {
	const child = fork(path.join(HERE, 'probe.mjs'), [base], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
	probes.add(child);
	const waits = new Map(); let q = 0;
	child.on('message', (m) => { if (m.q != null) { waits.get(m.q)?.(m); waits.delete(m.q); } });
	const ready = new Promise((r) => child.once('message', (m) => m.ready && r()));
	const exited = new Promise((r) => child.once('exit', () => { probes.delete(child); r(); }));
	return { ready, stall: (a, b) => new Promise((r) => { const id = ++q; waits.set(id, r); child.send({ q: id, a, b }); }), stop: async () => { try { child.send({ stop: true }); } catch {} await exited; } };
}
const stallOf = (r) => (r.n ? r.max : null);   // no round trip overlapped the window: not measured (push() drops null), never 0 ms
const BR = 'br';
const LIST = '/api/sessions?scope=main&limit=400&jobs=300'; // what the page asks (public/app.js)
const BROWSER_AE = 'gzip, deflate, br, zstd';
function openChat(base, id) { // the page's way into a chat it has no copy of: the event stream with tail=1, until "caughtup"
	return new Promise((resolve, reject) => {
		const t0 = now(); let buf = '', done = false, timer = null;
		const req = http.get({ host: '127.0.0.1', port: new URL(base).port, path: `/api/sessions/${id}/events?after=0&epoch=&tail=1`, headers: { accept: 'text/event-stream', 'accept-encoding': BROWSER_AE }, agent: false }, (res) => {
			if (res.statusCode !== 200) { res.resume(); return reject(new Error(`events ${res.statusCode}`)); }
			res.on('data', (c) => { if (done) return; buf += c.toString('utf8'); if (buf.includes('data: {"t":"caughtup"}')) { done = true; clearTimeout(timer); const ms = now() - t0; req.destroy(); resolve({ ms, e0: epoch() - ms, e1: epoch() }); } });
			res.on('error', () => {});
		});
		req.on('error', (e) => { clearTimeout(timer); if (!done) reject(e); });
		timer = setTimeout(() => { if (!done) { req.destroy(); reject(new Error('events timeout')); } }, 60000);
	});
}

// ---- api runs ----
async function apiRun(fx, i) {
	const inst = await startInstance(fx);
	const probe = startProbe(inst.base);
	try {
		await probe.ready; push('start_ms', inst.startMs);
		await sleep(1200); // the boot's own model-list claude (warmModels) is done by now
		let r = await get(inst.base, LIST, { enc: BROWSER_AE }); push('list_cold_ms', r.ms);
		const rows = JSON.parse(r.body).sessions.length; if (rows < 100) throw new Error(`the list has ${rows} rows: the fixture is not being read`);
		let lastEnd = now();
		r = await get(inst.base, LIST, { enc: BROWSER_AE }); push('list_warm_ms', r.ms);
		r = await get(inst.base, LIST, { enc: BR }); push('list_bytes', r.wire);
		{ const tb = now(); for (let k = 0; k < 20; k++) await get(inst.base, LIST, { enc: BROWSER_AE }); push('list_burst_ms', now() - tb); }
		for (let k = 0; k < 2; k++) { // after the 4 s cache ran out
			await sleep(Math.max(0, lastEnd + CACHE_WAIT - now()));
			r = await get(inst.base, LIST, { enc: BROWSER_AE }); lastEnd = now();
			push('list_expired_ms', r.ms); push('stall_expired_ms', stallOf(await probe.stall(r.e0, r.e1)));
		}
		await sleep(Math.max(0, lastEnd + CACHE_WAIT - now()));
		const e0 = epoch(), t0 = now(); await Promise.all(Array.from({ length: 5 }, () => get(inst.base, LIST, { enc: BROWSER_AE }))); const wall = now() - t0, e1 = epoch();
		push('conc5_ms', wall); push('stall_conc5_ms', stallOf(await probe.stall(e0, e1)));
		const o = await openChat(inst.base, fx.big.id); push('bigchat_open_ms', o.ms); push('stall_bigchat_ms', stallOf(await probe.stall(o.e0, o.e1)));
		log(`api ${i + 1}/${RUNS}: start ${Math.round(inst.startMs)} cold ${Math.round(samples.list_cold_ms.at(-1))} warm ${Math.round(samples.list_warm_ms.at(-1))} expired ${samples.list_expired_ms.slice(-2).map(Math.round)} stall ${samples.stall_expired_ms.slice(-2).map(Math.round)} conc5 ${Math.round(wall)}/${Math.round(samples.stall_conc5_ms.at(-1))} big ${Math.round(o.ms)}`);
	} finally { await probe.stop(); await stopInstance(inst); }
}

// ---- page runs ----
const CANNED = [ // GETs that would start a claude process: answered here
	[/^\/api\/usage(\?|$)/, () => ({ rows: [], why: 'perf check' })],
	[/^\/api\/claude-login(\/|\?|$)/, (u) => (u.searchParams.get('account') ? { account: u.searchParams.get('account'), known: true, loggedIn: true, email: null, plan: null, pending: null } : { accounts: [{ account: 'personal', dir: null, known: true, loggedIn: true }] })],
	[/^\/api\/viz(\/|\?|$)/, () => ({})]
];
const POLL = /\/api\/(viz|host|pulse)(\?|$)|\/healthz/; // the page's own polls, left out of the counts
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' };
const DESKTOP = { viewport: { width: 1280, height: 860 } };
const ROWS_INIT = () => {
	if (window !== window.top) return;
	window.__perf = { rowsVis: null };
	const t0 = performance.now();
	const chk = () => {
		const r = document.querySelector('#sessions .srow');
		if (r && window.__perf.rowsVis == null) { const b = r.getBoundingClientRect(); if (b.width > 0 && b.right > 0 && b.left < innerWidth && b.bottom > 0 && b.top < innerHeight && r.checkVisibility({ opacityProperty: true, visibilityProperty: true })) window.__perf.rowsVis = performance.now(); }
		if (window.__perf.rowsVis == null && performance.now() - t0 < 20000) requestAnimationFrame(chk);
	};
	requestAnimationFrame(chk);
};
async function preparePage(browser, kind) {
	const ctx = await browser.newContext(kind === 'phone' ? PHONE : DESKTOP);
	await ctx.addInitScript(ROWS_INIT);
	const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), reqs = new Map();
	cdp.on('Network.requestWillBeSent', (e) => { if (e.request.url.startsWith('data:') || reqs.has(e.requestId)) return; reqs.set(e.requestId, { url: e.request.url, method: e.request.method, type: e.type, t: now(), enc: 0, hdr: 0, stream: 0, done: false }); });
	cdp.on('Network.responseReceived', (e) => { const r = reqs.get(e.requestId); if (r) { r.status = e.response.status; r.hdr = e.response.encodedDataLength || 0; if (e.response.fromDiskCache || e.response.fromPrefetchCache) r.cached = true; } });
	cdp.on('Network.requestServedFromCache', (e) => { const r = reqs.get(e.requestId); if (r) r.cached = true; }); // the browser's own cache answered: no round trip (the warm reload's count)
	cdp.on('Network.dataReceived', (e) => { const r = reqs.get(e.requestId); if (r) r.stream += e.encodedDataLength || 0; });
	cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.enc = e.encodedDataLength; r.done = true; r.tEnd = now(); } });
	cdp.on('Network.loadingFailed', (e) => { const r = reqs.get(e.requestId); if (r) { r.done = true; r.tEnd = now(); } });
	await cdp.send('Network.enable'); await cdp.send('Performance.enable');
	cdp.on('Fetch.requestPaused', async (e) => { // every /api/ request stops here: nothing but GET goes to the server, and the claude-starting GETs are canned
		const u = new URL(e.request.url), m = e.request.method;
		try {
			let body = null;
			if (m !== 'GET' && m !== 'HEAD') body = {}; else for (const [re, fn] of CANNED) if (re.test(u.pathname + u.search)) { body = fn(u); break; }
			if (body) await cdp.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
			else await cdp.send('Fetch.continueRequest', { requestId: e.requestId });
		} catch { try { await cdp.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }); } catch {} }
	});
	await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
	if (kind === 'phone') await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
	return { ctx, page, cdp, reqs };
}
const counted = (reqs, since) => [...reqs.values()].filter((r) => r.t >= since && !POLL.test(r.url) && r.method !== 'HEAD');
const wireOf = (r) => (r.done ? r.enc : r.hdr + r.stream);
async function settle(reqs, since, { quietMs = 1000, minMs = 1500, capMs = 40000 } = {}) { // no request but the polls started or finished for quietMs, none open (event streams aside)
	const t0 = now();
	while (now() - t0 < capMs) {
		const list = counted(reqs, since), open = list.filter((r) => !r.done && r.method === 'GET' && r.type !== 'EventSource' && now() - r.t < 10000); // (a keepalive POST, answered by the stub, never reports finished)
		const last = Math.max(since, ...list.map((r) => Math.max(r.t, r.tEnd || 0)));
		if (now() - t0 >= minMs && !open.length && now() - last >= quietMs) return;
		await sleep(100);
	}
}
const metricsOf = async (cdp) => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
const navTiming = (page) => page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { dcl: n ? n.domContentLoadedEventEnd : null, rows: window.__perf?.rowsVis ?? null }; });
function openBig(page, id, snip) { // location.hash as a row tap does; until the chat's last message is on screen
	return page.evaluate(([cid, text]) => new Promise((resolve) => {
		const norm = (x) => x.replace(/\s+/g, ' '), t0 = performance.now();
		const chk = () => {
			const kids = document.getElementById('log')?.children || [];
			for (let i = kids.length - 1; i >= Math.max(0, kids.length - 10); i--) {
				const el = kids[i];
				if (norm(el.textContent).includes(text)) { const b = el.getBoundingClientRect(); if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && b.height > 0 && b.bottom > 0 && b.top < innerHeight) return resolve(performance.now() - t0); break; }
			}
			if (performance.now() - t0 > 60000) return resolve(null);
			requestAnimationFrame(chk);
		};
		location.hash = '#/s/' + cid; requestAnimationFrame(chk);
	}), [id, snip]);
}
async function pageRuns(fx, devices) {
	const { launch } = await import('../lib/browser.mjs');
	const inst = await startInstance(fx);
	let browser = null;
	try {
		await sleep(1500);
		await get(inst.base, LIST, { enc: BROWSER_AE });
		for (const c of [fx.big]) { const x = await get(inst.base, `/api/sessions/${c.id}`); if (x.status !== 200) throw new Error(`chat ${c.key} answered ${x.status}`); } // the server's view of the chat is loaded: this times the page, the api part times the read
		browser = await launch();
		{ const w = await preparePage(browser, 'desktop'); await w.page.goto(inst.base + '/#/', { waitUntil: 'commit' }); await settle(w.reqs, 0, { minMs: 2500 }); await w.ctx.close(); log('page: browser warmed up (not counted)'); }
		for (const kind of devices) for (let i = 0; i < RUNS; i++) {
			await sleep(CACHE_WAIT); // the list cache ran out: the load asks for a fresh list, as a phone opening the app does
			const { ctx, page, cdp, reqs } = await preparePage(browser, kind), c0 = cpu();
			try {
				let m0 = await metricsOf(cdp), t0 = now();
				await page.goto(inst.base + '/#/', { waitUntil: 'commit', timeout: 60000 });
				await settle(reqs, t0);
				let nt = await navTiming(page), m = await metricsOf(cdp), rs = counted(reqs, t0);
				push(`${kind}_load_requests`, rs.length); push(`${kind}_load_bytes`, rs.reduce((a, r) => a + wireOf(r), 0)); push(`${kind}_load_js_bytes`, rs.filter((r) => r.type === 'Script').reduce((a, r) => a + wireOf(r), 0)); push(`${kind}_load_dcl_ms`, nt.dcl); push(`${kind}_load_rows_ms`, nt.rows); push(`${kind}_load_script_ms`, (m.ScriptDuration - m0.ScriptDuration) * 1000);
				await sleep(800);
				m0 = await metricsOf(cdp); t0 = now();
				await page.reload({ waitUntil: 'commit', timeout: 60000 });
				await settle(reqs, t0);
				nt = await navTiming(page); rs = counted(reqs, t0);
				push(`${kind}_warm_requests`, rs.filter((r) => !r.cached).length); push(`${kind}_warm_bytes`, rs.reduce((a, r) => a + wireOf(r), 0)); push(`${kind}_warm_dcl_ms`, nt.dcl); push(`${kind}_warm_rows_ms`, nt.rows);
				await sleep(500);
				const ms = await openBig(page, fx.big.id, 'PERF-END-big'); if (ms == null) throw new Error('the big chat never reached the screen'); push(`${kind}_open_big_ms`, ms);
				log(`page ${kind} ${i + 1}/${RUNS}: load ${samples[`${kind}_load_requests`].at(-1)} req ${(samples[`${kind}_load_bytes`].at(-1) / 1024).toFixed(0)} KB dcl ${Math.round(nt.dcl)} rows ${Math.round(samples[`${kind}_load_rows_ms`].at(-1))} script ${Math.round(samples[`${kind}_load_script_ms`].at(-1))} | warm ${samples[`${kind}_warm_requests`].at(-1)} req rows ${Math.round(samples[`${kind}_warm_rows_ms`].at(-1))} | open big ${Math.round(ms)}`);
			} finally { if (idleBetween(c0, cpu()) < BUSY_RUN) busyRuns++; await ctx.close(); }
		}
	} finally { await browser?.close().catch(() => {}); await stopInstance(inst); }
}

// ---- budgets, table ----
const groupOf = (k) => (/^(desktop|phone)_/.test(k) ? 'page' : 'api');
function limitFor(unit, base, passMedians) {   // passMedians: the median of each calibration pass
	if (unit === 'ms') return Math.round(Math.max(base + 10, Math.min(base * 1.5, Math.max(base * 1.25, Math.max(...passMedians) * 1.15))));
	if (unit === 'bytes') return Math.ceil(base * 1.05);
	return base + 3;
}
const MIN_SAMPLES = () => Math.min(3, RUNS);
const missing = (k) => samples[k].length < MIN_SAMPLES();   // a budgeted metric that was not measured is not "fine": it is OVER
const overOf = (k, bd) => missing(k) || med(samples[k]) > bd.limit;
// a count or a size that is over its limit in every sample: final, another pass cannot change it (only timings are measured again)
const fixedOver = (k, bd) => M[k][1] !== 'ms' && !missing(k) && Math.min(...samples[k]) > bd.limit;
const RESULTS = '/tmp/build-perf-results';
const git = (...a) => new Promise((r) => execFile('git', ['-C', APP, ...a], (e, so) => r(e ? '' : (so || '').trim())));
async function saveResult(keys, modeOf) { // the medians of a judged run of a clean tree, by commit, for --vs comparisons
	if ((await git('status', '--porcelain')) !== '') return;
	const sha = await git('rev-parse', 'HEAD'); if (!sha) return;
	let old = {}; try { old = JSON.parse(readFileSync(path.join(RESULTS, `${sha}.json`), 'utf8')); } catch {}
	const medians = { ...(old.medians || {}) }, groups = { ...(old.groups || {}) }; for (const k of keys) { const m = med(samples[k]); if (m != null) medians[k] = Math.round(m * 10) / 10; }
	for (const g of new Set(keys.map(groupOf))) groups[g] = { mode: modeOf(g), at: new Date().toISOString(), busy: busyRuns > 0 }; // each group's medians come from its own latest run
	try { mkdirSync(RESULTS, { recursive: true }); writeFileSync(path.join(RESULTS, `${sha}.json`), JSON.stringify({ commit: sha, groups, medians }, null, 1) + '\n'); } catch {}
}
async function compareWith(rev, keys) {
	const sha = await git('rev-parse', '--verify', '--quiet', `${rev}^{commit}`);
	if (!sha) { console.log(`\n--vs=${rev}: no such commit`); return; }
	let saved = null; try { saved = JSON.parse(readFileSync(path.join(RESULTS, `${sha}.json`), 'utf8')); } catch {}
	if (!saved) { console.log(`\n--vs=${rev}: no saved run for ${sha.slice(0, 7)} in ${RESULTS}. Run node test/perf/run.mjs once in a clean worktree of it (it saves its medians), then compare again.`); return; }
	const rows = [['metric', 'this run', `${rev} ${sha.slice(0, 7)}`, 'change']];
	for (const k of keys) { const a = med(samples[k]), b = saved.medians[k]; if (a == null || b == null) continue; const [label, unit] = M[k]; rows.push([label, fmt(unit, a), fmt(unit, b), b ? `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(1)}%` : '-']); }
	const runs = Object.entries(saved.groups || {}).map(([g, r]) => `${g}: ${r.mode} run ${r.at}${r.busy ? ', on a busy box' : ''}`).join('; ');
	console.log(`\ncompared with ${rev} ${sha.slice(0, 7)} (its saved runs: ${runs}):`);
	const wd = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
	for (const r of rows) console.log(r.map((x, c) => (c === 0 ? String(x).padEnd(wd[c]) : String(x).padStart(wd[c]))).join('  ').trimEnd());
}
const fmt = (unit, v) => (v == null ? '-' : unit === 'bytes' ? `${(v / 1024).toFixed(1)} KB` : unit === 'count' ? String(Math.round(v)) : `${Math.round(v * 10) / 10} ms`);
const RULE = 'time: max(baseline x 1.25, baseline + 10 ms, higher pass median x 1.15), at most baseline x 1.5; bytes: baseline + 5%; requests: baseline + 3';

async function main() {
	if (!takeLock()) { console.log(`Another perf run is going (lock ${LOCK}): one at a time on the box. Not run.`); return 2; }
	log(`box: ${availMB()} MB available`);
	let idle = await idleNow();
	if (idle < QUIET && WAIT) { log(`waiting for a quiet box (idle ${(idle * 100).toFixed(0)}%, need ${QUIET * 100}%), up to 10 minutes`); for (let i = 0; i < 60 && idle < QUIET; i++) { await sleep(5000); idle = await idleNow(); } }
	if (idle < QUIET && !FORCE) { console.log(`The box is busy (CPU ${(idle * 100).toFixed(0)}% idle over 2 s, need ${QUIET * 100}%): the timings would be unreliable, so nothing was measured or judged. Retry when it is quiet, or use --wait (--force measures anyway, but never trust its verdict and it exits 2).`); return 2; }
	for (let i = 0; availMB() < 2500; i++) { if (i > 24) { console.log(`Only ${availMB()} MB available (under 2500): not run.`); return 2; } if (!i) log('waiting for memory (2500 MB)'); await sleep(5000); }
	const t0 = Date.now();
	const fx = ensureFixture({ log });
	log(`fixture: ${fx.count} chats, ${(fx.totalBytes / 1048576).toFixed(0)} MB, big chat ${(fx.big.bytes / 1048576).toFixed(1)} MB (${fx.dir})`);
	const pass = async (groups, quick = false) => { busyRuns = 0; RUNS = quick ? QUICK_RUNS : FULL_RUNS; DEVICES = quick ? ['phone'] : ['desktop', 'phone']; if (groups.includes('api')) for (let i = 0; i < RUNS; i++) await timed(() => apiRun(fx, i)); if (groups.includes('page')) await pageRuns(fx, DEVICES); };
	const reset = (groups) => { for (const k of Object.keys(M)) if (groups.includes(groupOf(k))) samples[k] = []; };
	if (CALIBRATE && QUICK) { console.log('--calibrate needs full passes: not with --quick.'); return 2; }
	if (CALIBRATE) {
		const keysAll = Object.keys(M).filter((k) => ONLY.includes(groupOf(k))), passMed = Object.fromEntries(keysAll.map((k) => [k, []])), all = Object.fromEntries(keysAll.map((k) => [k, []]));
		try { for (let p = 1; p <= 2; p++) { reset(ONLY); log(`calibration pass ${p}/2`); await pass(ONLY); for (const k of keysAll) { passMed[k].push(med(samples[k])); all[k].push(...samples[k]); } if (busyRuns) console.log(`note: ${busyRuns} run(s) of pass ${p} overlapped a busy box; calibrate again on a quiet one.`); } }
		catch (e) { console.log(`Set-up failed: ${e?.stack || e}`); await stopAll(); return 2; } finally { await stopAll(); }
		const metrics = {};
		for (const k of keysAll) { if (passMed[k].some((x) => x == null)) { console.log(`calibration: ${k} was not measured in a pass`); return 2; } const b = med(all[k]); metrics[k] = { unit: M[k][1], baseline: Math.round(b * 10) / 10, limit: limitFor(M[k][1], b, passMed[k]), worst: Math.round(worst(all[k]) * 10) / 10 }; samples[k] = all[k]; }
		const head = await new Promise((r) => execFile('git', ['-C', APP, 'rev-parse', '--short', 'HEAD'], (e, so) => r((so || '').trim() || 'unknown')));
		const old = existsSync(BUDGETS) ? JSON.parse(readFileSync(BUDGETS, 'utf8')) : {};
		const next = { measuredOn: head, fixtureVersion: fx.version, runs: RUNS, passes: 2, rule: RULE, metrics: { ...(ONLY.length < 2 ? old.metrics : {}), ...metrics } };
		writeFileSync(BUDGETS, JSON.stringify(next, null, 1) + '\n');
		console.log(`Calibrated ${keysAll.length} metrics on ${head} into ${path.relative(process.cwd(), BUDGETS)} (${Math.round((Date.now() - t0) / 1000)} s). Commit the diff with the reason and master's old numbers.`); table(keysAll, next.metrics, false); return 0;
	}
	if (!existsSync(BUDGETS)) { console.log('No budgets.json: run with --calibrate first.'); return 2; }
	const b = JSON.parse(readFileSync(BUDGETS, 'utf8'));
	if (b.fixtureVersion !== fx.version) { console.log(`budgets.json is for fixture v${b.fixtureVersion}, this is v${fx.version}: run --calibrate.`); return 2; }
	let fullGroups = ONLY, mode = 'full', retried = false, over = 0, busy = false, carried = [];
	if (QUICK) { // 3 samples, the page group on the phone only; a group with any metric OVER goes on to the full check below, and only that decides
		mode = 'quick';
		reset(ONLY);
		try { await pass(ONLY, true); } catch (e) { console.log(`Set-up failed: ${e?.stack || e}`); await stopAll(); return 2; } finally { await stopAll(); }
		const qkeys = Object.keys(M).filter((k) => ONLY.includes(groupOf(k)) && !(k.startsWith('desktop_')));
		const inflate = Number(val('test-quick-inflate', 1)); if (inflate !== 1) for (const k of qkeys) if (M[k][1] === 'ms') samples[k] = samples[k].map((x) => x * inflate); // test hook: makes the quick pass look slower so the full re-measure path can be shown (timings only: an inflated count would be final, see fixedOver)
		if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(Object.fromEntries(qkeys.map((k) => [k, samples[k]])), null, 1));
		log(`quick pass (${QUICK_RUNS} samples${ONLY.includes('page') ? ', page on the phone only' : ''}), judging: ${ONLY.join(' and ')}`);
		const qover = table(qkeys, b.metrics, true), badQ = qkeys.filter((k) => b.metrics[k] && overOf(k, b.metrics[k]));
		const fixedQ = badQ.filter((k) => fixedOver(k, b.metrics[k])), timeQ = badQ.filter((k) => !fixedQ.includes(k));
		fullGroups = [...new Set(timeQ.map(groupOf))]; busy = busyRuns > 0;
		carried = fixedQ.filter((k) => !fullGroups.includes(groupOf(k))); // final, in a group the full pass does not measure again: still counts
		if (fixedQ.length) console.log(`\nOVER in every sample (counts and sizes do not change between passes, so this is final): ${fixedQ.map((k) => M[k][0]).join('; ')}`);
		if (!fullGroups.length) over = qover;
		else { mode = `quick, then full for ${fullGroups.join(' and ')}`; console.log(`\nQuick pass: ${badQ.length} metric(s) OVER (${badQ.map((k) => M[k][0]).join('; ')}): measuring ${fullGroups.join(' and ')} in FULL (${FULL_RUNS} samples${fullGroups.includes('page') ? ', both devices' : ''}); only the full pass can fail`); }
	}
	if (fullGroups.length) {
		reset(fullGroups);
		try { await pass(fullGroups); }
		catch (e) { console.log(`Set-up failed: ${e?.stack || e}`); await stopAll(); return 2; }
		finally { await stopAll(); }
		// every metric of the groups judged is judged, measured or not
		const keys = Object.keys(M).filter((k) => fullGroups.includes(groupOf(k)));
		if (JSON_OUT && !QUICK) writeFileSync(JSON_OUT, JSON.stringify(Object.fromEntries(keys.map((k) => [k, samples[k]])), null, 1)); // the first pass
		over = table(keys, b.metrics, true); busy = busyRuns > 0;
		if (over && !has('no-retry')) { // a metric OVER once is measured again (its group only); it counts as OVER when it is over both times, so one noisy pass on a shared box does not fail a change
			const bad = keys.filter((k) => b.metrics[k] && overOf(k, b.metrics[k]));
			const fixed = bad.filter((k) => fixedOver(k, b.metrics[k])), retry = bad.filter((k) => !fixed.includes(k)), groups = [...new Set(retry.map(groupOf))];
			if (fixed.length) console.log(`\nOVER in every sample (counts and sizes do not change between passes, so this is final): ${fixed.map((k) => M[k][0]).join('; ')}`);
			if (groups.length) {
				console.log(`\n${retry.length} timing(s) OVER: measuring ${groups.join(' and ')} again (counts only if over twice)`);
				const first = new Set(retry), kept = Object.fromEntries(fixed.map((k) => [k, samples[k]]));
				reset(groups);
				try { await pass(groups); } catch (e) { console.log(`Set-up failed: ${e?.stack || e}`); await stopAll(); return 2; } finally { await stopAll(); }
				busy = busyRuns > 0; retried = true;
				for (const k of fixed) samples[k] = kept[k]; // judged final on the first pass
				table(keys.filter((k) => groups.includes(groupOf(k))), b.metrics, true);
				const both = retry.filter((k) => first.has(k) && overOf(k, b.metrics[k]));
				over = fixed.length + both.length;
				if (both.length) console.log('\nOVER both times: ' + both.map((k) => M[k][0]).join('; '));
			} else over = fixed.length;
		}
	}
	if (fullGroups.length && carried.length) { over += carried.length; console.log(`\nStill OVER from the quick pass (final): ${carried.map((k) => M[k][0]).join('; ')}`); }
	const judgedKeys = Object.keys(M).filter((k) => ONLY.includes(groupOf(k)) && samples[k].length);
	if (VS) await compareWith(VS, judgedKeys); // before saving: a run of the commit it compares with must not compare with itself
	if (!FORCE && !(over && busy)) await saveResult(judgedKeys, (g) => (mode !== 'quick' && fullGroups.includes(g) ? 'full' : 'quick')); // a group judged on its quick pass alone is saved as quick
	const idleEnd = await idleNow(1000);
	console.log(`\n${over ? `${over} metric(s) OVER their limit` : 'all within budget'}${retried && !over ? ' (after one re-measure)' : ''} (budgets from ${b.measuredOn}; judged: ${mode === 'quick' || mode === 'full' ? `${mode} mode` : mode}, group${ONLY.length > 1 ? 's' : ''} ${ONLY.join(' and ')}, ${mode === 'quick' ? QUICK_RUNS : FULL_RUNS} runs; ${Math.round((Date.now() - t0) / 1000)} s${busy ? `; ${busyRuns} run(s) overlapped a busy box` : ''}, CPU ${(idleEnd * 100).toFixed(0)}% idle at the end)`);
	if (FORCE) { console.log('--force: the box was not checked, so nothing here is judged (exit 2).'); return 2; }
	if (over && busy) { console.log('Not judged: the failing metric(s) were measured while the box was busy (CPU under 60% idle during a run). Retry when it is quiet (--wait).'); return 2; }
	return over ? 1 : 0;
}
function table(keys, budget, judge) {
	const rows = [['metric', 'baseline', 'limit', 'median', 'worst', '']]; let over = 0;
	for (const k of keys) {
		const [label, unit] = M[k], bd = budget[k], md = med(samples[k]), w = worst(samples[k]);
		let flag = '';
		if (judge) { if (!bd) flag = 'no budget'; else if (missing(k)) { flag = `NOT MEASURED (${samples[k].length} samples)`; over++; } else if (overOf(k, bd)) { flag = 'OVER'; over++; } else flag = 'ok'; }
		rows.push([label, fmt(unit, bd?.baseline), fmt(unit, bd?.limit), fmt(unit, md), fmt(unit, w), flag]);
	}
	const wd = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
	for (const r of rows) console.log(r.map((x, c) => (c === 0 ? String(x).padEnd(wd[c]) : String(x).padStart(wd[c]))).join('  ').trimEnd());
	return over;
}

const BAD_ONLY = ONLY.filter((g) => g !== 'api' && g !== 'page');
let code = 2;
try { if (BAD_ONLY.length) console.log(`--only takes api, page or api,page (got ${BAD_ONLY.join(',')})`); else code = await main(); } catch (e) { console.log(`perf check failed: ${e?.stack || e}`); await stopAll(); code = 2; }
dropLock();
end(code);
