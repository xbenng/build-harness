// Stubbed-page check, no server: node test/popout-chat-stub.mjs. Popping a chat out (the top bar's ↗, js/shell.js popOut) while its
// viewer shows a file: the new window opens that file at the same line (Ben, 2026-12-09, task board: "Pop out file view should keep
// scroll pos"). The main window is not hidden by a pop-up, so nothing recorded the chat's viewer before; beforePop (js/viewer.js)
// now records it (viewer-chats2) and hands the file's place over (file-handoff, js/file-places.js). The pop-up itself is a second
// page of the same browser at /?pop=1#/s/<id>, as popOut opens (window.open is stubbed in the first page).
// Then the files pane in a popped-out chat, below and above 900 px: the header's Files button shows and opens it, a touch swipe left and
// a trackpad swipe left open it, a swipe right (from the edge too), a scroll or a trackpad swipe right opens nothing, and there is no sidebar. A
// main window below 900 px still has no Files button in its header.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = 'aaaaaaaa-2222-4333-8444-000000000001', CWD = '/tmp/popchat', now = Date.now();
const SRC = Array.from({ length: 300 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`).join('\n') + '\n';
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Chat A', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: A, cwd: CWD, account: 'personal', project: 'popchat', title: 'Chat A', firstPrompt: 'A', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '', abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'popchat', kind: 'dir', entries: [{ name: 'a.mjs', dir: false, size: 9 }] };
		if (abs !== `${CWD}/a.mjs`) return { status: 404, body: { error: 'not found' } };
		return { path: abs, name: 'a.mjs', size: SRC.length, kind: 'text', lang: 'javascript', text: SRC, line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'popchat', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Code: [a.mjs](a.mjs).' }] }, { t: 'caughtup' }] };
const lineAt = (p) => p.evaluate(() => { const b = document.querySelector('#viewer .view-body'), pre = b?.querySelector('pre.vsrc'); if (!pre) return null; const lh = parseFloat(getComputedStyle(pre).lineHeight), y = b.getBoundingClientRect().top - pre.getBoundingClientRect().top; return pre.textContent.split('\n')[Math.floor(y / lh)]; });

const browser = await launch();
const errs = [];
try {
	const c = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, { api, streams });
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n > 0));
	await page.locator('#log .prose a[data-fp="a.mjs"]').click();
	await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0)); await sleep(300);
	await page.locator('#viewer .view-body').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); el.scrollTop = 2400; }); await sleep(200);
	const before = await lineAt(page);
	await page.evaluate(() => { window.__opened = []; window.open = (url, name) => { const w = { closed: false, focus() {}, location: { href: 'about:blank', hash: '' } }; window.__opened.push({ url, name, w }); return w; }; });
	await page.locator('#popwin').click(); await sleep(300);
	const st = await page.evaluate((a) => ({ rec: JSON.parse(localStorage.getItem('viewer-chats2') || '{}')[a], hand: JSON.parse(localStorage.getItem('file-handoff') || 'null'), href: window.__opened[0]?.w.location.href }), A);
	check('↗ pops the chat out (window.open, /?pop=1)', /pop=1#\/s\//.test(st.href || ''), JSON.stringify(st.href));
	check("the chat's viewer is recorded for the new window", st.rec?.p === `${CWD}/a.mjs`, JSON.stringify(st.rec));
	check("the file's place is handed over", st.hand?.k === `${CWD}/a.mjs` && st.hand.pl?.src, JSON.stringify(st.hand).slice(0, 160));
	errs.push(...stub.errors);

	const pop = await c.newPage(); const s2 = await installStub(pop, { api, streams });
	await pop.goto(s2.url(`?pop=1#/s/${A}`));
	const shown = await waitFor(() => pop.locator('#viewer:not([hidden]) .vsrc').count().then((n) => n > 0), { timeout: 6000 }); await sleep(500);
	const after = shown ? await lineAt(pop) : null;
	check('the popped-out window opens the same file at the same line', Boolean(shown) && after === before && /line 1\d\d/.test(before || ''), JSON.stringify([before, after]));
	check('the handoff is taken once', (await pop.evaluate(() => localStorage.getItem('file-handoff'))) == null);
	errs.push(...s2.errors);

	const line = (x0, y0, x1, y1, n = 12) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + (x1 - x0) * i / n, y: y0 + (y1 - y0) * i / n }));
	for (const width of [600, 1000]) {
		const c2 = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 800 }, hasTouch: true });
		const p = await c2.newPage(), cdp = await c2.newCDPSession(p), s3 = await installStub(p, { api, streams });
		await p.goto(s3.url(`?pop=1#/s/${A}`)); await waitFor(() => p.locator('#log .prose a[data-fp]').count().then((n) => n > 0)); await sleep(300);
		const open = () => p.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.querySelector('.vfiles')); });
		const drawer = () => p.evaluate(() => { const a = document.getElementById('app'); return a.classList.contains('drawer-open') || !a.classList.contains('side-hidden') || getComputedStyle(document.getElementById('drawer')).display !== 'none'; });
		const shut = async () => { if (await open()) await p.keyboard.press('Control+e'); await waitFor(async () => !(await open()), { timeout: 2000 }); await sleep(300); };
		const swipe = async (pts) => { const s = (type, q) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: q ? [q] : [] }); await s('touchStart', pts[0]); for (const q of pts.slice(1)) { await s('touchMove', q); await sleep(16); } await s('touchEnd'); await sleep(500); };
		const wheel = async (dx) => { await p.mouse.move(xr, y); for (let i = 0; i < 10; i++) { await p.mouse.wheel(dx, 0); await sleep(16); } await sleep(600); };
		const log = await p.locator('#log').boundingBox(), y = Math.round(log.y + log.height / 2), xr = Math.round(log.x + log.width - 60), xl = Math.round(log.x + 80);
		const btn = await p.locator('#files').isVisible();
		check(`pop-out at ${width} px: the header has its Files button`, btn);
		if (btn) { await p.locator('#files').click(); check(`pop-out at ${width} px: the button opens the files pane`, Boolean(await waitFor(open, { timeout: 2000 }))); }
		await shut(); await swipe(line(xl, y, xr, y)); await swipe(line(4, y, xr, y)); await swipe(line(xr, y, xr - 10, y - 250));
		check(`pop-out at ${width} px: a swipe right or a scroll opens nothing`, !(await open()) && !(await drawer()));
		await swipe(line(xr, y, xl, y)); check(`pop-out at ${width} px: a touch swipe left opens the files pane`, await open());
		await shut(); await wheel(-30); check(`pop-out at ${width} px: a trackpad swipe right opens nothing`, !(await open()) && !(await drawer()));
		await wheel(30); check(`pop-out at ${width} px: a trackpad swipe left opens the files pane`, await open());
		await shut();
		if (process.env.SHOTS) for (const theme of ['light', 'dark']) { await p.emulateMedia({ colorScheme: theme }); await p.evaluate((t) => { document.documentElement.dataset.theme = t === 'dark' ? 'obsidian' : 'light'; }, theme); await p.screenshot({ path: `${process.env.SHOTS}/popout-files-${width}-${theme}.png` }); }
		errs.push(...s3.errors); await c2.close();
	}
	const c3 = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 600, height: 800 } }), m = await c3.newPage(), s4 = await installStub(m, { api, streams });
	await m.goto(s4.url(`#/s/${A}`)); await waitFor(() => m.locator('#log .prose a[data-fp]').count().then((n) => n > 0));
	check('a main window at 600 px has no Files button in its header (it is in the chat\'s sheet)', !(await m.locator('#files').isVisible()));
	errs.push(...s4.errors); await c3.close();
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
await browser.close();
summary();
