// Stubbed-page check of build on an iPad (Ben, 2026-12-22, task board, on an 11-inch iPad Pro in the iOS app: "the file explorer view
// is partly hidden behind the top bar, and it doesn't open with a swipe gesture"), no server: node test/ipad-stub.mjs
// The iOS app draws the page under the status bar (WKWebView, contentInsetAdjustmentBehavior .never; the page pads itself with
// env(safe-area-inset-*)), simulated here with a 24 px top inset and a 20 px bottom one (an iPad's).
// - Landscape (1194 x 834, touch, the wide layout from 900 px): nothing that takes a tap sits under the status bar, neither on the chat
//   nor in the files pane beside it (its header kept 6 px of padding at this width, so ✕ sat under the clock and battery);
//   a touch swipe left on the chat opens the files pane (only the phone layout and a trackpad did); a short one, a vertical scroll, a
//   diagonal stroke and a swipe over a code block that still scrolls left do not; a swipe right on the pane closes it again; the
//   sidebar's own swipes (hide it with a swipe left on it, bring it back from the left edge) still work.
// - Portrait (834 x 1194: the phone layout): the leftward swipe opens the files pane, its header is below the status bar.
// - Every transcript block has a compositing layer of its own on both (Ben, 2026-12-23: the chat's right side went blank while a finger
//   scrolled it: app.css "iPad: the chat's right side went blank"), and not on a phone (390 x 844).
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-000000000001', CWD = '/tmp/fipad';
const NAMES = ['notes.md', 'plan.txt', 'data.csv'];
const CODE = '```\n' + 'const a_very_long_line_that_scrolls_sideways = ' + 'x'.repeat(400) + ';\n```';
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1} of the reply, long enough to fill the line and give the finger something to land on.`).join('\n\n') + '\n\n' + CODE + '\n\nThe end.';
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'iPad', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fipad', title: 'iPad', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fipad', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	[`POST /api/sessions/${ID}/messages`]: {}, 'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fipad', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };

const TOP = 24, BOTTOM = 20;
const line = (x0, y0, x1, y1, n = 12) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
const touch = async (cdp, pts) => { const s = (t, p) => cdp.send('Input.dispatchTouchEvent', { type: t, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] }); await s('touchStart', pts[0]); for (const p of pts.slice(1)) { await s('touchMove', p); await sleep(16); } await s('touchEnd'); };
// a stroke held mid-way: start, the moves, then probe() while the finger is still down, a pause (0: lifts at speed, a flick), the lift
// Each event carries its own timestamp, `step` ms apart (headless Chromium would space its touchmoves ~50 ms apart, too slow for a flick)
const drag = async (cdp, pts, { probe = null, pause = 250, step = 16 } = {}) => {
	let ts = Date.now() / 1000;
	const s = (t, p) => cdp.send('Input.dispatchTouchEvent', { type: t, touchPoints: p ? [{ x: p[0], y: p[1] }] : [], timestamp: ts });
	await s('touchStart', pts[0]); for (const p of pts.slice(1)) { if (typeof p === 'number') { ts += p / 1000; await sleep(p); continue; } ts += step / 1000; await s('touchMove', p); await sleep(step); } // a number: the finger rests that many ms
	const seen = probe ? (await sleep(60), await probe()) : null; if (pause) await sleep(pause);
	ts = pause || probe ? Date.now() / 1000 : ts + step / 1000; await s('touchEnd'); return seen;
};
// where the pane is while a finger holds it: its left edge on screen, whether it lies over the chat (#app.vpull), the chat's width
const paneAt = (page) => page.evaluate(() => { const v = document.getElementById('viewer'), r = v?.getBoundingClientRect(); return { shown: Boolean(v && !v.hidden), left: r ? Math.round(r.left) : null, w: r ? Math.round(r.width) : 0, over: document.getElementById('app').classList.contains('vpull'), chat: Math.round(document.getElementById('chat').getBoundingClientRect().width) }; });
const settled = (page) => waitFor(() => page.evaluate(() => { const v = document.getElementById('viewer'); return !v || v.hidden || !v.classList.contains('vsettle') && !v.classList.contains('vpulling'); }), { timeout: 2000 });
const filesOpen = (page) => page.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.querySelector('.vfiles')); });
// every button, link or field whose box reaches into the status bar's strip (what a finger cannot reach there)
const underBar = (page, sel) => page.evaluate(([sel, top]) => [...document.querySelectorAll(`${sel} :is(button, a[href], input, textarea, select, [role=button])`)]
	.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.offsetParent !== null && r.top < top && r.bottom > 0; })
	.map((e) => `${e.id || e.className || e.tagName} @${Math.round(e.getBoundingClientRect().top)}`), [sel, TOP]);

const ownLayers = (page) => page.evaluate(() => { const k = [...document.getElementById('log').children]; return { n: k.length, own: k.filter((e) => getComputedStyle(e).willChange === 'opacity').length }; }); // app.css: one layer per transcript block on an iPad
const browser = await launch();
try {
	// ---------- landscape: the wide layout ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1194, height: 834 }, screen: { width: 1194, height: 834 }, deviceScaleFactor: 2, hasTouch: true });
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, bottom: BOTTOM } });
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await sleep(300);
		check('landscape: no viewer element yet right after load', await page.evaluate(() => !document.getElementById('viewer')));
		await sleep(2400);
		check('landscape: the viewer\'s element is made ahead, hidden, on a touch screen', await page.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && v.hidden); }));
		const shut = async () => { if (await filesOpen(page)) { await page.keyboard.press('Control+e'); await waitFor(async () => !(await filesOpen(page)), { timeout: 2000 }); } await sleep(250); };
		check('landscape: the wide layout (sidebar beside the chat)', await page.evaluate(() => matchMedia('(min-width: 900px)').matches && getComputedStyle(document.getElementById('drawer')).position !== 'absolute'));
		{ const L = await ownLayers(page); check('landscape: every transcript block has a layer of its own (no blank right side while scrolling)', L.n >= 2 && L.own === L.n, `${L.own} of ${L.n}`); }
		const chatBad = await underBar(page, '#app');
		check(`landscape: nothing tappable under a ${TOP} px status bar on the chat`, chatBad.length === 0, chatBad.join(', '));

		const log = await page.locator('#log').boundingBox();
		const y = Math.round(log.y + 120), xr = Math.round(log.x + log.width - 60), xl = Math.round(log.x + 80);
		await touch(cdp, line(xr, y, xr - 40, y)); await sleep(500);
		check('landscape: a short swipe left does not open the files pane', !(await filesOpen(page)));
		await touch(cdp, line(xr, y, xr - 10, y + 300)); await sleep(500);
		check('landscape: a vertical scroll does not open it', !(await filesOpen(page)));
		await touch(cdp, line(xr, y, xr - 150, y + 140)); await sleep(500);
		check('landscape: a diagonal stroke does not open it', !(await filesOpen(page)));
		const code = await page.locator('#log .prose pre').first().boundingBox();
		if (code) {
			const cy = Math.round(code.y + code.height - 16); // the code's line, below the Copy button
			if (cy > log.y && cy < log.y + log.height) { await touch(cdp, line(Math.round(code.x + code.width / 2 + 150), cy, Math.round(code.x + 30), cy)); await sleep(500); check('landscape: a swipe left over a code block that scrolls sideways is the block\'s', !(await filesOpen(page))); await page.evaluate(() => document.querySelectorAll('#log pre').forEach((p) => { p.scrollLeft = 0; })); }
		}
		await touch(cdp, line(xr, y, xl, y)); await sleep(600);
		check('landscape: a touch swipe left on the chat opens the files pane', await filesOpen(page));
		if (!(await filesOpen(page))) await page.locator('#files').click(); // the header checks below stand on their own
		await waitFor(() => page.locator('#viewer .vfiles .frow').count().then((n) => n > 0), { timeout: 3000 });
		const vclose = await page.locator('#viewer .view-head .vclose').boundingBox({ timeout: 3000 }).catch(() => null);
		check(`landscape: the files pane's ✕ is below the status bar`, vclose && vclose.y >= TOP, vclose ? `top ${Math.round(vclose.y)}` : 'no ✕');
		const paneBad = await underBar(page, '#viewer');
		check('landscape: nothing in the files pane is under the status bar', paneBad.length === 0, paneBad.join(', '));
		const heads = await page.evaluate(() => [document.getElementById('top'), document.querySelector('#viewer .view-head')].map((e) => Math.round(e.getBoundingClientRect().bottom)));
		check('landscape: the pane\'s header lines up with the chat\'s top bar', Math.abs(heads[0] - heads[1]) <= 1, heads.join(' vs '));
		await page.screenshot({ path: '/tmp/ipad-landscape-files.png' });
		const vb = await page.locator('#viewer .view-body').boundingBox();
		await touch(cdp, line(Math.round(vb.x + 40), Math.round(vb.y + 200), Math.round(vb.x + 320), Math.round(vb.y + 200))); await sleep(700);
		check('landscape: a swipe right on the pane closes it', !(await filesOpen(page)));
		await shut();

		// the pane follows the finger (Ben, 2026-12-23: "animate pulling out the pane when swiping left"), then settles by distance and flick
		const chatW = Math.round((await page.locator('#chat').boundingBox()).width), iw = await page.evaluate(() => innerWidth);
		// smooth (Ben, 12-23: "still jittery"): the viewer's element was made while idle (a touch screen), and while the finger holds the pane
		// nothing is fetched or rebuilt: the frame only; its list is filled once it has settled open
		const calls0 = stub.calls.length; await page.evaluate(() => document.querySelector('#viewer .frow')?.setAttribute('data-keep', '1')); // the chat's last list (an earlier open): reused, not rebuilt
		let mid = await drag(cdp, line(xr, y, xr - 200, y), { probe: async () => ({ ...(await paneAt(page)), fetched: stub.calls.slice(calls0).filter((c) => /\/api\/(file|files\/check|meetings)/.test(c.path)).map((c) => c.path.slice(0, 40)), rows: await page.locator('#viewer .vfiles .frow').count(), kept: await page.locator('#viewer .vfiles .frow[data-keep]').count() }) }); await settled(page);
		check('landscape pull: nothing fetched or rebuilt while the finger holds the pane (its frame, with the chat\'s last list)', mid.fetched.length === 0 && (mid.rows === 0 || mid.kept === 1), JSON.stringify({ fetched: mid.fetched, rows: mid.rows, kept: mid.kept }));
		check('landscape pull: settled open, its list is filled', await waitFor(() => page.locator('#viewer .vfiles .frow').count().then((n) => n > 0), { timeout: 3000 }));
		check('landscape pull: mid-stroke the pane is out by as far as the finger went', mid.shown && mid.left >= iw - 200 && mid.left <= iw - 200 + 34, JSON.stringify(mid));
		check('landscape pull: ...lying over the chat, which keeps its width', mid.over && Math.abs(mid.chat - chatW) <= 1, `chat ${chatW} -> ${mid.chat}`);
		check('landscape pull: let go slowly past 30% of the pane: it settles open', await filesOpen(page));
		const after = await paneAt(page);
		check('landscape pull: settled open, the pane sits beside the chat again', !after.over && after.left >= iw - after.w - 1 && after.chat < chatW, JSON.stringify(after));
		await shut();
		const far = await drag(cdp, line(xr, y, xr - 800, y, 20), { probe: () => paneAt(page) }); await settled(page);
		check('landscape pull: dragged further than the pane is wide, it stops at its resting place', far.shown && far.left >= iw - far.w - 1, JSON.stringify(far));
		await shut();
		await drag(cdp, line(xr, y, xr - 90, y)); await settled(page);
		check('landscape pull: let go slowly short of 30%: it goes back and closes', !(await filesOpen(page)) && !(await paneAt(page)).over);
		await drag(cdp, line(xr, y, xr - 80, y, 8), { pause: 0, step: 8 }); await settled(page);
		check('landscape pull: a quick flick a short way opens it', await filesOpen(page));
		await shut();
		await drag(cdp, [...line(xr, y, xr - 300, y), 200, ...line(xr - 300, y, xr - 220, y, 8).slice(1)], { pause: 0, step: 8 }); await settled(page);
		check('landscape pull: past 30% but flicked back right: it closes', !(await filesOpen(page)));
		await shut();

		// the sidebar's swipes are unchanged: a swipe left on it hides it, one in from the left edge brings it back
		const dr = await page.locator('#drawer').boundingBox();
		await touch(cdp, line(Math.round(dr.x + dr.width - 30), 420, Math.round(dr.x + 20), 420)); await sleep(500);
		check('landscape: a swipe left on the sidebar still hides it', await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden')));
		check('landscape: ...and not the files pane', !(await filesOpen(page)));
		await touch(cdp, line(6, 420, 260, 420)); await sleep(500);
		check('landscape: a swipe in from the left edge brings it back', await page.evaluate(() => !document.getElementById('app').classList.contains('side-hidden')));
		check('landscape: ...and does not open the files pane', !(await filesOpen(page)));
		// a hardware keyboard on the iPad: no mouse, so not `fine` and ↵ stays a new line, but ⌘↵ sends (it did nothing)
		const sent = () => stub.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/messages')).map((c) => JSON.parse(c.body).text);
		await page.locator('#input').tap(); await page.keyboard.type('hello');
		await page.keyboard.press('Enter'); await sleep(200);
		check('landscape, keyboard: ↵ is a new line on a touch screen', sent().length === 0 && /hello\n/.test(await page.locator('#input').inputValue()));
		await page.keyboard.press('Meta+Enter'); await waitFor(() => sent().length > 0, { timeout: 2000 });
		check('landscape, keyboard: ⌘↵ sends the message', sent()[0]?.trim() === 'hello', JSON.stringify(sent()));
		check('landscape: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- portrait: the phone layout ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 834, height: 1194 }, screen: { width: 834, height: 1194 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, bottom: BOTTOM } });
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(400);
		{ const L = await ownLayers(page); check('portrait: every transcript block has a layer of its own', L.n >= 2 && L.own === L.n, `${L.own} of ${L.n}`); }
		await touch(cdp, line(700, 400, 300, 400)); await sleep(700);
		check('portrait: a swipe left on the chat opens the files pane', await filesOpen(page));
		await page.keyboard.press('Control+e'); await waitFor(async () => !(await filesOpen(page)), { timeout: 2000 }); await sleep(300);
		const pmid = await drag(cdp, line(700, 400, 450, 400), { probe: () => paneAt(page) }); await settled(page);
		check('portrait pull: mid-stroke the pane is out by as far as the finger went', pmid.shown && pmid.left >= 834 - 250 && pmid.left <= 834 - 250 + 40, JSON.stringify(pmid));
		check('portrait pull: let go slowly past 30%: open', await filesOpen(page));
		await page.keyboard.press('Control+e'); await waitFor(async () => !(await filesOpen(page)), { timeout: 2000 }); await sleep(300);
		await drag(cdp, line(700, 400, 560, 400)); await settled(page);
		check('portrait pull: let go slowly short of 30%: closed', !(await filesOpen(page)));
		await drag(cdp, line(700, 400, 600, 400, 8), { pause: 0, step: 8 }); await settled(page);
		check('portrait pull: a quick flick a short way opens it', await filesOpen(page));
		if (!(await filesOpen(page))) await page.locator('#files').click();
		// a tablet in portrait opens the viewer split, so it can be resized (Ben, 2026-12-23, in the app: "It doesn't resize"): the file on
		// top below the status bar, the chat under it, the shade's foot drags its height; its ✕ is there (the header is hidden in split)
		check('portrait: the viewer opens split on a tablet (nothing saved)', await page.evaluate(() => document.getElementById('app').classList.contains('vsplit')));
		const v0 = await page.locator('#viewer').boundingBox(), body = await page.locator('#viewer .view-body').boundingBox();
		check('portrait: the split shade starts below the status bar', body && body.y >= TOP, body ? `top ${Math.round(body.y)}` : 'no body');
		const gr = await page.locator('#viewer .vshade-grip').boundingBox({ timeout: 3000 }).catch(() => null);
		// on a tablet the shade keeps the viewer's header (Ben, 12-23: "iPad can't scroll header buttons in portrait mode on side page"): all its buttons, ✕ below the status bar; the foot is only the drag strip
		const hd = await page.evaluate(() => { const h = document.querySelector('#viewer .view-head'), r = h?.getBoundingClientRect(), x = h?.querySelector('.vclose')?.getBoundingClientRect(); return { shown: Boolean(h && h.offsetParent && r.height > 0), n: h ? [...h.querySelectorAll('button')].filter((b) => b.offsetParent).length : 0, closeTop: x ? Math.round(x.top) : null, foot: [...document.querySelectorAll('#viewer .vshade-grip .vsbtn')].filter((b) => b.offsetParent).length }; });
		check('portrait split: the viewer\'s header is there with its buttons, ✕ below the status bar', hd.shown && hd.n >= 4 && hd.closeTop >= TOP, JSON.stringify(hd));
		check('portrait split: the shade\'s foot is only the drag strip (its buttons are the header\'s)', hd.foot === 0, JSON.stringify(hd));
		const vsc = hd.shown ? { y: hd.closeTop } : null;
		check('portrait: the split viewer has ✕ to tap', Boolean(vsc), vsc ? `top ${Math.round(vsc.y)}` : 'no ✕');
		if (gr) {
			const gx = Math.round(gr.x + gr.width / 2), gy = Math.round(gr.y + gr.height / 2);
			await drag(cdp, line(gx, gy, gx, gy + 240));
			const v1 = await page.locator('#viewer').boundingBox();
			check('portrait: dragging the shade\'s foot down makes the file taller', v1.height > v0.height + 150, `${Math.round(v0.height)} -> ${Math.round(v1.height)}`);
			const gr2 = await page.locator('#viewer .vshade-grip').boundingBox(), gy2 = Math.round(gr2.y + gr2.height / 2);
			await drag(cdp, line(gx, gy2, gx, gy2 - 200));
			const v2 = await page.locator('#viewer').boundingBox();
			check('portrait: ...and dragging it up shorter', v2.height < v1.height - 120, `${Math.round(v1.height)} -> ${Math.round(v2.height)}`);
		} else check('portrait: the shade has a foot to drag', false);
		await page.screenshot({ path: '/tmp/ipad-portrait-files.png' });
		check('portrait: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- the wide iPad with a split saved by the phone layout, and this chat's old record with split on (no layout tag): neither
	// splits it (Ben, 2026-12-23: "seeing vertical split on ipad"); upright it covers the chat's column, turned it is beside the chat ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 970, height: 1408 }, screen: { width: 970, height: 1408 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
		await c.addInitScript(([id, p]) => { try { if (localStorage.getItem('t-seeded')) return; localStorage.setItem('t-seeded', '1'); localStorage.setItem('viewer-split', '1'); localStorage.setItem('viewer-chats2', JSON.stringify({ [id]: { p, split: true, at: Date.now() } })); } catch {} }, [ID, `${CWD}/${NAMES[0]}`]);
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 4000 }).catch(() => {}); await sleep(500);
		const st = () => page.evaluate(() => { const v = document.getElementById('viewer'), d = document.getElementById('drawer'); const r = v && !v.hidden ? v.getBoundingClientRect() : null; return { open: Boolean(r), split: document.getElementById('app').classList.contains('vsplit'), x: r && Math.round(r.x), side: Math.round(d.getBoundingClientRect().right), h: r && Math.round(r.height) }; });
		let S = await st();
		check('wide iPad portrait, the phone layout\'s split saved and an old record of this chat split: the file comes back covering the chat\'s column, not split', S.open && !S.split && Math.abs(S.x - S.side) <= 1 && S.h === 1408, JSON.stringify(S));
		await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1408, height: 970, deviceScaleFactor: 2, mobile: true, screenWidth: 1408, screenHeight: 970, screenOrientation: { type: 'landscapePrimary', angle: 90 } }); await sleep(500); S = await st();
		check('wide iPad turned to landscape with those saved: beside the chat, not split', S.open && !S.split, JSON.stringify(S));
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(400); S = await st();
		check('wide iPad: its own button still splits, saved for the wide layout only', S.split && await page.evaluate(() => localStorage.getItem('viewer-split-wide') === '1' && localStorage.getItem('viewer-split') === '1'), JSON.stringify(S));
		await page.reload(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 4000 }).catch(() => {}); await sleep(500); S = await st();
		check('wide iPad, reloaded: this chat comes back split, as it was left in this layout', S.open && S.split, JSON.stringify(S));
		await c.close();
	}
	// ---------- an iPad at Display Zoom "More Space" (Ben's): 970 x 1408 in portrait is the wide layout, and it splits too ----------
	// (Ben, 2026-12-23: "why can't we do split horizontal on ipad. we should be able to")
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 970, height: 1408 }, screen: { width: 970, height: 1408 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, bottom: BOTTOM } });
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.locator('#log .prose a[data-fp]').first().tap(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 }); await sleep(400);
		const box = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e || !e.offsetParent && getComputedStyle(e).position !== 'fixed') return null; const r = e.getBoundingClientRect(); return r.width ? { x: Math.round(r.x), y: Math.round(r.y), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) } : null; }, sel);
		const lay = async () => ({ split: await page.evaluate(() => document.getElementById('app').classList.contains('vsplit')), side: await box('#drawer'), chat: await box('#chat'), v: await box('#viewer'), grip: await box('#viewer .vshade-grip'), rz: await box('#viewer .view-resize'), btn: await box('#viewer .vsplitbtn'), x: await box('#viewer .view-head .vclose') });
		let L = await lay();
		// upright with the sidebar out it acts like an iPhone held upright (Ben, 12-23: "the ipad chat pane should pretty much act like iphone
		// vertical when the side bar is out"; his picks: the file covers the chat's column, the button splits; portrait only)
		check('wide iPad portrait, sidebar out: the file covers the chat\'s column (nothing saved), the sidebar beside it', await page.evaluate(() => matchMedia('(min-width: 900px)').matches) && !L.split && L.v && L.side && Math.abs(L.v.x - L.side.r) <= 1 && L.v.r === 970 && L.v.y === 0 && L.v.h === 1408 && L.side.x === 0, JSON.stringify(L));
		check('wide iPad portrait cover: no side grip, its header keeps ✕ and the split button below the status bar', !L.rz && L.btn && L.x && L.x.y >= TOP, JSON.stringify(L));
		check('wide iPad portrait cover: the button offers the split', await page.evaluate(() => /Split screen/.test(document.querySelector('#viewer .vsplitbtn')?.title || '')));
		await page.keyboard.press('Control+BracketLeft'); await sleep(400); L = await lay();
		check('wide iPad portrait, sidebar hidden: the file goes beside the chat, with its side grip', !L.split && L.v && L.chat && L.v.x >= L.chat.r - 2 && L.rz && L.chat.w > 200, JSON.stringify(L));
		await page.keyboard.press('Control+BracketLeft'); await sleep(400); L = await lay();
		check('wide iPad portrait, sidebar back: the file covers the chat\'s column again', !L.split && L.v && L.side && Math.abs(L.v.x - L.side.r) <= 1 && L.v.r === 970, JSON.stringify(L));
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(500); L = await lay();
		check('wide iPad portrait: the split button splits the chat\'s column', L.split && await page.evaluate(() => localStorage.getItem('viewer-split-wide') === '1'), JSON.stringify(L));
		check('wide iPad portrait split: the sidebar stays beside it, full height', L.side && L.side.x === 0 && L.side.h > 1300, JSON.stringify(L.side));
		check('wide iPad portrait split: the file on top of the chat\'s column, the chat below it', L.v && L.chat && Math.abs(L.v.x - L.chat.x) <= 1 && Math.abs(L.v.r - L.chat.r) <= 1 && L.v.y === 0 && L.chat.y >= L.v.b - 2 && L.chat.h > 300, JSON.stringify([L.v, L.chat]));
		check('wide iPad portrait split: the chat\'s header under the shade has no status-bar gap', await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('top')).paddingTop) <= 8));
		check('wide iPad portrait split: its header keeps ✕ and the split button below the status bar; no side grip', L.x && L.x.y >= TOP && L.btn && !L.rz, JSON.stringify(L));
		if (L.grip) {
			const gx = Math.round(L.grip.x + L.grip.w / 2), gy = Math.round(L.grip.y + L.grip.h / 2);
			await drag(cdp, line(gx, gy, gx, gy + 240)); const v1 = await box('#viewer');
			check('wide iPad portrait split: dragging the foot down makes the file taller', v1.h > L.v.h + 150, `${L.v.h} -> ${v1.h}`);
		} else check('wide iPad portrait split: the shade has a foot to drag', false, JSON.stringify(L));
		await page.screenshot({ path: '/tmp/ipad-wide-portrait-split.png' });
		// the keyboard shrinks only the window's height (iOS): the split stays (the reviewer's catch, 12-23); turning the iPad changes the screen's orientation
		const metrics = (w, hh, land) => cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: hh, deviceScaleFactor: 2, mobile: true, screenWidth: land ? 1408 : 970, screenHeight: land ? 970 : 1408, screenOrientation: land ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
		await metrics(970, 960, false); await sleep(400); L = await lay();
		check('wide iPad portrait split: the keyboard up (the window 960 tall) keeps the split', L.split && L.v && L.chat && L.chat.y >= L.v.b - 2 && Math.abs(L.v.x - L.chat.x) <= 1, JSON.stringify([L.v, L.chat]));
		await metrics(970, 1408, false); await sleep(300);
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(500); L = await lay();
		check('wide iPad portrait split: the button (Full screen) covers the chat\'s column again', !L.split && L.v && L.side && Math.abs(L.v.x - L.side.r) <= 1 && await page.evaluate(() => localStorage.getItem('viewer-split-wide') === '0'), JSON.stringify(L));
		await metrics(1408, 970, true); await sleep(500); L = await lay();
		check('wide iPad turned to landscape: the file goes beside the chat (landscape unchanged)', !L.split && L.v && L.chat && L.v.x >= L.chat.r - 2 && L.rz, JSON.stringify(L));
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(400); L = await lay();
		check('wide iPad landscape: the split button splits it there too, and keeps the choice', L.split && L.v && L.chat && Math.abs(L.v.x - L.chat.x) <= 1 && L.chat.y >= L.v.b - 2 && await page.evaluate(() => localStorage.getItem('viewer-split-wide') === '1'), JSON.stringify(L));
		await metrics(1408, 540, true); await sleep(400); L = await lay();
		check('wide iPad landscape split: the keyboard up (540 tall) keeps the split layout', L.split && L.v && L.chat && L.chat.y >= L.v.b - 2 && Math.abs(L.v.x - L.chat.x) <= 1, JSON.stringify([L.v, L.chat]));
		await metrics(1408, 970, true); await sleep(300);
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(400); L = await lay();
		check('wide iPad landscape: tapped again, the file is back beside the chat', !L.split && L.v.x >= L.chat.r - 2, JSON.stringify(L));
		check('wide iPad: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- a desktop browser at the same width: no split button (a mouse; the pane beside the chat) ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1408, height: 970 } });
		const page = await c.newPage(); const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.locator('#log .prose a[data-fp]').first().click(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 });
		check('desktop browser: no split button on a wide screen, the viewer beside the chat', await page.evaluate(() => { const b = document.querySelector('#viewer .vsplitbtn'); return !document.getElementById('app').classList.contains('vsplit') && !(b && b.offsetParent); }));
		check('desktop browser: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- a phone: no extra layers ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
		const page = await c.newPage();
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		const L = await ownLayers(page);
		check('phone: transcript blocks keep the shared layer (only iPads get one each)', L.n >= 2 && L.own === 0, `${L.own} of ${L.n}`);
		await c.close();
	}
	// ---------- a desktop window narrowed below 900 px: a big screen, but a mouse, so still full screen ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 800, height: 900 }, screen: { width: 1920, height: 1080 } });
		const page = await c.newPage(); const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(300);
		await sleep(2500); check('narrow desktop window: no viewer element made ahead (a mouse, no pull)', await page.evaluate(() => !document.getElementById('viewer')));
		await page.locator('#log .prose a[data-fp]').first().click(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 });
		check('narrow desktop window: the viewer still opens full screen (nothing saved)', !(await page.evaluate(() => document.getElementById('app').classList.contains('vsplit'))));
		check('narrow desktop window: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- a phone: the viewer still opens full screen when nothing is saved ----------
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
		const page = await c.newPage(); const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(300);
		await page.locator('#log .prose a[data-fp]').first().tap(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 });
		check('phone: the viewer still opens full screen (nothing saved)', !(await page.evaluate(() => document.getElementById('app').classList.contains('vsplit'))));
		await page.locator('#viewer .vsplitbtn').tap(); await sleep(200);
		check('phone: the split button still splits it', await page.evaluate(() => document.getElementById('app').classList.contains('vsplit') && localStorage.getItem('viewer-split') === '1'));
		await sleep(400);
		check('phone split: still no header in the shade, its foot carries ✕ (Ben\'s pick of 11-30)', await page.evaluate(() => { const h = document.querySelector('#viewer .view-head'); return Boolean(h && !h.offsetParent && document.querySelector('#viewer .vshade-grip .vsclose')?.offsetParent); }));
		check('phone: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
