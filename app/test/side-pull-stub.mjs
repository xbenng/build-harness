// The wide layout's sidebar follows a swipe, as the phone's drawer does (Ben, 2026-12-24: "swipe left on the sidebar should also animate the
// side bar shade swing away o proportional to swipe position on web and ipad", "mobile already does this"), no server:
// node test/side-pull-stub.mjs [--shots]
// Touch (iPad upright 970 and landscape 1194) and a trackpad's two fingers (desktop 1280): mid-stroke the sidebar's edge is where the finger
// has it and the chat's column goes half as far; past the line or on a flick it goes and the page is laid out once, short of it or cancelled
// it is back with nothing left on it; from the left edge it comes back the same way; a scroll, a swipe right and a row's own swipe are not it.
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-000000000010', CWD = '/tmp/fside';
const NAMES = ['notes.md', 'plan.txt', 'data.csv'];
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}, long enough to fill the line and give the finger something to land on.`).join('\n\n');
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Side', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fside', title: 'Side', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }, ...Array.from({ length: 30 }, (_, i) => ({ id: `bbbbbbbb-1d1d-4333-8444-0000000001${String(i).padStart(2, '0')}`, cwd: CWD, account: 'personal', project: 'fside', title: `Chat ${i}`, firstPrompt: 'a', last: now - i * 60000, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }))] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fside', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fside', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };


const SHOTS = process.argv.includes('--shots');
const st = (page) => page.evaluate(() => {
	const a = document.getElementById('app'), d = document.getElementById('drawer'), c = document.getElementById('chat'), r = d.getBoundingClientRect();
	const x = (e) => { const t = getComputedStyle(e).transform; return t === 'none' ? 0 : Math.round(new DOMMatrix(t).e); };
	return { hidden: a.classList.contains('side-hidden'), pull: a.classList.contains('sbpull') || a.classList.contains('sbset'), right: Math.round(r.right), d: x(d), c: x(c), cw: Math.round(c.offsetWidth), left: [d, c, document.getElementById('viewer')].filter((e) => e?.style.transform).length };
});
const rest = (s, hidden) => s.hidden === hidden && !s.pull && !s.left;
const near = (a, b, by = 3) => Math.abs(a - b) <= by;
const browser = await launch();
try {
	for (const [name, vp, mobile] of [['iPad upright', { width: 970, height: 1408 }, true], ['iPad landscape', { width: 1194, height: 834 }, true]]) {
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, screen: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: mobile });
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length)); await page.waitForSelector('#sessions .srow'); await sleep(500);
		let ts = Date.now() / 1000;
		const T = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [], timestamp: ts });
		// a finger from (x, y) by (dx, dy), still down at the end; ms: how long the stroke takes
		const hold = async (x, y, dx, dy = 0, ms = 320) => { ts = Date.now() / 1000; await T('touchStart', [x, y]); for (let i = 1; i <= 20; i++) { ts += ms / 20000; await T('touchMove', [x + (dx * i) / 20, y + (dy * i) / 20]); await sleep(16); } await sleep(40); };
		const lift = async (type = 'touchEnd', wait = 0.2) => { ts += wait; await T(type); await sleep(450); };
		const W0 = vp.width - 320, side = async (on) => { if ((await st(page)).hidden === on) { await page.keyboard.press('Control+BracketLeft'); await sleep(250); } };

		await hold(280, 400, -114); let s = await st(page);
		check(`${name}: 114 px left on the sidebar: its edge is 100 px in (14 to tell a swipe), the chat's column half as far, nothing laid out again`, near(s.d, -100) && near(s.right, 220) && near(s.c, -50) && s.cw === W0 && !s.hidden, JSON.stringify(s));
		if (SHOTS) await page.screenshot({ path: `/tmp/side-${mobile ? vp.width : 'd'}-hide.png` });
		await lift(); s = await st(page);
		check(`${name}: let go there it goes, the chat takes the whole width, nothing left`, rest(s, true) && s.cw === vp.width, JSON.stringify(s));

		await hold(8, 500, 174); s = await st(page);
		check(`${name}: from the left edge it comes in under the finger over the page`, near(s.right, 160) && near(s.c, 80) && s.hidden && s.cw === vp.width, JSON.stringify(s));
		if (SHOTS) await page.screenshot({ path: `/tmp/side-${mobile ? vp.width : 'd'}-show.png` });
		await lift(); s = await st(page);
		check(`${name}: let go there it is back beside the chat`, rest(s, false) && s.cw === W0 && s.right === 320, JSON.stringify(s));

		await hold(280, 400, -50); s = await st(page); const out = s.d; await lift(); s = await st(page);
		check(`${name}: a short slow swipe follows, then springs back`, near(out, -36) && rest(s, false) && s.cw === W0, JSON.stringify({ out, s }));
		await hold(280, 400, -50, 0, 60); await lift('touchEnd', 0.005); s = await st(page);
		check(`${name}: a short flick hides it`, rest(s, true), JSON.stringify(s));
		await side(false); await hold(8, 500, 50, 0, 60); await lift('touchEnd', 0.005); s = await st(page);
		check(`${name}: a short flick from the edge brings it back`, rest(s, false), JSON.stringify(s));

		await side(true); await hold(280, 400, -200); await lift('touchCancel'); s = await st(page);
		check(`${name}: a cancelled touch puts it back`, rest(s, false) && s.cw === W0, JSON.stringify(s));
		await hold(280, 400, -200); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await sleep(400); s = await st(page);
		check(`${name}: the window losing focus mid-swipe puts it back`, rest(s, false), JSON.stringify(s)); await lift();
		await hold(280, 400, -200); await page.keyboard.press('Control+BracketLeft'); await sleep(50); await T('touchMove', [70, 400]); await sleep(300); s = await st(page);
		check(`${name}: ⌃[ mid-swipe wins, nothing left`, rest(s, true), JSON.stringify(s)); await lift();
		await page.keyboard.press('Control+BracketLeft'); await sleep(300);

		await side(true); await hold(280, 400, -200); ts += 0.016; await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 80, y: 400, id: 0 }, { x: 600, y: 500, id: 1 }], timestamp: ts }); await sleep(400); s = await st(page);
		check(`${name}: a second finger puts it back`, rest(s, false), JSON.stringify(s)); await lift();
		await page.locator('#input').focus(); await hold(280, 400, -200); await lift(); s = await st(page);
		check(`${name}: the message box keeps its focus`, rest(s, true) && await page.evaluate(() => document.activeElement?.id === 'input')); await side(true);

		await hold(200, 700, -60, -260); s = await st(page); check(`${name}: a scroll with some sideways drift does not move it`, s.d === 0 && !s.pull, JSON.stringify(s)); await lift();
		await hold(100, 400, 120); s = await st(page); check(`${name}: a swipe right on it does not move it`, s.d === 0 && !s.pull && !s.hidden, JSON.stringify(s)); await lift();
		await sleep(400); await page.keyboard.press('Escape'); await sleep(200);

		// a new swipe during the settle: the settle ends at once, the new one starts from there
		await side(true);
		await hold(280, 400, -114); ts += 0.2; await T('touchEnd'); await hold(8, 500, 174); s = await st(page);
		check(`${name}: caught again while it settles, it follows the new stroke`, s.hidden && near(s.right, 160), JSON.stringify(s)); await lift(); s = await st(page);
		check(`${name}: and lands`, rest(s, false), JSON.stringify(s));

		// a slow hide out and most of the way back, let go moving back: it stays
		await side(true); await hold(280, 400, -160); for (let i = 1; i <= 10; i++) { ts += 0.016; await T('touchMove', [120 + i * 9, 400]); await sleep(16); } await lift('touchEnd', 0.005); s = await st(page);
		check(`${name}: flicked back the other way before letting go, it stays`, rest(s, false), JSON.stringify(s));

		// with a file open: beside the chat the file stays put; over the chat's column (upright) the chat is what the sidebar uncovers
		await side(true); await page.locator('#log .prose a[data-fp]').first().tap(); await waitFor(() => page.locator('#viewer:not([hidden])').count()); await sleep(500);
		const vx = await page.evaluate(() => Math.round(document.getElementById('viewer').getBoundingClientRect().x));
		await hold(280, 400, -114); s = await st(page); const vx1 = await page.evaluate(() => Math.round(document.getElementById('viewer').getBoundingClientRect().x));
		check(`${name}: with a file open the file does not move under the swipe`, vx1 === vx && near(s.d, -100) && near(s.c, vp.width === 970 ? -100 : -50), JSON.stringify({ vx, vx1, s }));
		if (SHOTS) await page.screenshot({ path: `/tmp/side-${vp.width}-file.png` });
		await lift(); s = await st(page); check(`${name}: and it goes`, rest(s, true), JSON.stringify(s));
		await hold(8, 500, 174); s = await st(page); check(`${name}: and comes back, the chat half as far`, near(s.right, 160) && near(s.c, 80), JSON.stringify(s)); await lift(); s = await st(page); check(`${name}: and lands`, rest(s, false), JSON.stringify(s));
		check(`${name}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	for (const reduce of [false, true]) {
		const name = reduce ? 'trackpad, reduced motion' : 'trackpad', vp = { width: 1280, height: 800 };
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, reducedMotion: reduce ? 'reduce' : 'no-preference' });
		const page = await c.newPage(); const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length)); await page.waitForSelector('#sessions .srow'); await sleep(500);
		// wheel events under the pointer; the state is read while they still run (the fingers are on the pad)
		const roll = async (dx, n, dy = 0) => { for (let i = 0; i < n; i++) { await page.mouse.wheel(dx, dy); await sleep(12); } return st(page); };
		await page.mouse.move(150, 400);
		let s = await roll(10, 10);
		check(`${name}: 100 px of two fingers left over the sidebar: it follows (24 to tell), the chat half as far`, near(s.d, -76, 11) && near(s.c, s.d / 2, 2) && !s.hidden, JSON.stringify(s));
		await sleep(450); s = await st(page); check(`${name}: the fingers off short of 120 px: it springs back`, rest(s, false), JSON.stringify(s));
		s = await roll(10, 20); if (SHOTS && !reduce) await page.screenshot({ path: '/tmp/side-desk-hide.png' }); await sleep(500); s = await st(page);
		check(`${name}: past 120 px it goes`, rest(s, true) && s.cw === 1280, JSON.stringify(s));
		await page.mouse.move(700, 400); s = await roll(-10, 20);
		check(`${name}: two fingers right anywhere bring it in, following`, s.hidden && near(s.right, 176, 11), JSON.stringify(s));
		await sleep(500); s = await st(page); check(`${name}: and it stays`, rest(s, false) && s.right === 320, JSON.stringify(s));
		await page.mouse.move(150, 400); s = await roll(25, 40); await sleep(400); s = await st(page);
		check(`${name}: a long swipe with its momentum hides it once, and the tail does nothing else`, rest(s, true) && await page.evaluate(() => document.getElementById('viewer')?.hidden !== false), JSON.stringify(s));
		await page.keyboard.press('Control+BracketLeft'); await sleep(400);
		s = await roll(3, 30, 20); check(`${name}: scrolling the list with some drift does not move it`, s.d === 0 && !s.pull && !s.hidden, JSON.stringify(s));
		await sleep(400); await roll(30, 1, 5); await roll(3, 50, 40); await sleep(400); s = await st(page);
		check(`${name}: a scroll that only began sideways does not take it away`, rest(s, false), JSON.stringify(s));
		await roll(10, 8); s = await roll(-10, 20); const row = await page.evaluate(() => Boolean(document.querySelector('.srow-wrap.sw, .srow-wrap.armed'))); await sleep(500); s = await st(page);
		check(`${name}: taken back the other way it stays, and no row starts its swipe to archive`, !row && rest(s, false) && !(await page.evaluate(() => document.querySelector('.srow-wrap.sw, .srow-wrap.armed'))), JSON.stringify({ row, s }));
		await roll(-12, 12); check(`${name}: the next swipe right on a row is the row's again`, await page.evaluate(() => Boolean(document.querySelector('.srow-wrap.sw')))); await sleep(700);
		await page.mouse.wheel(120, 0); await sleep(500); s = await st(page); check(`${name}: one 120 px notch sideways still hides it`, rest(s, true), JSON.stringify(s)); await page.keyboard.press('Control+BracketLeft'); await sleep(400);
		if (!reduce) { await roll(10, 20); await page.waitForFunction(() => document.getElementById('app').classList.contains('sbset'), null, { polling: 'raf' }); await page.setViewportSize({ width: 700, height: 800 }); await sleep(400); check(`${name}: the window made narrow while it settles does not pop the phone's drawer open`, await page.evaluate(() => { const a = document.getElementById('app').classList; return !a.contains('drawer-open') && !a.contains('sbpull'); }));
			await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(400); await roll(-12, 12); check(`${name}: and there a row still takes a swipe right`, await page.evaluate(() => Boolean(document.querySelector('.srow-wrap.sw')))); await sleep(700); await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await page.setViewportSize(vp); await sleep(400); await page.evaluate(() => { if (document.getElementById('app').classList.contains('side-hidden')) document.getElementById('menu').click(); }); await sleep(300); }
		await page.mouse.move(700, 400); await roll(20, 10); await sleep(500);
		check(`${name}: two fingers left over the chat still open the files pane`, await page.evaluate(() => document.getElementById('viewer')?.hidden === false) && rest(await st(page), false));
		check(`${name}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
