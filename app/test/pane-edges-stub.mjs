// The sidebar's and the file viewer's edges can be dragged by touch (Ben, 2026-12-23, iPad: "still can't expand the viewer pane",
// "meaning in vertical split"; "it's just difficult to resize actually"; "apply the dragging to the sidebar as well"), no server:
// node test/pane-edges-stub.mjs. On an iPad (970 x 1408 portrait at Display Zoom "More Space", 1194 x 834 landscape: both the wide
// layout) each edge is a 44 px strip with a handle shown, below the headers; a finger drag widens and narrows the pane, a release near
// half the room snaps there, a double tap resets; a tap alone does not hide the sidebar. With a mouse (a desktop browser) the drag, the
// viewer's double click and the sidebar edge's click-to-hide still work. Shared code: js/gesture.js dragEdge.
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-00000000000c', CWD = '/tmp/fedge';
const NAMES = ['notes.md', 'plan.txt', 'data.csv'];
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}, long enough to fill the line and give the finger something to land on.`).join('\n\n');
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Edges', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fedge', title: 'Edges', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fedge', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fedge', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };

const browser = await launch();
const box = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 } : null; }, sel);
try {
	for (const [name, vp, mobile] of [['iPad portrait 970', { width: 970, height: 1408 }, true], ['iPad landscape', { width: 1194, height: 834 }, false]]) {
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, screen: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: mobile });
		await c.addInitScript(() => { try { localStorage.setItem('viewer-split', '0'); } catch {} }); // the pane beside the chat
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.locator('#log .prose a[data-fp]').first().tap(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 }); await sleep(400);
		// upright with the sidebar out the file covers the chat's column (no side pane, no edge: ipad-stub checks that); with the sidebar
		// hidden it is the pane beside the chat again, whose edge is tested here
		const hid = name.includes('portrait'); if (hid) { await page.keyboard.press('Control+BracketLeft'); await sleep(400); }
		let ts = Date.now() / 1000;
		const T = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [], timestamp: ts });
		const drag = async (x, y, dx) => { ts = Date.now() / 1000; await T('touchStart', [x, y]); for (let i = 1; i <= 12; i++) { ts += 0.016; await T('touchMove', [x + (dx * i) / 12, y]); await sleep(16); } await sleep(60); ts += 0.06; await T('touchEnd'); await sleep(250); };
		const tap2 = async (x, y) => { for (let k = 0; k < 2; k++) { ts = Date.now() / 1000; await T('touchStart', [x, y]); ts += 0.05; await sleep(50); await T('touchEnd'); await sleep(120); } await sleep(250); };
		const vw = async () => Math.round((await box(page, '#viewer')).w), sw = async () => Math.round((await box(page, '#drawer')).w);
		const g = await box(page, '#viewer .view-resize'), head = await box(page, '#viewer .view-head');
		const handle = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('#viewer .view-resize'), '::after'); return { op: +c.opacity, h: parseFloat(c.height) }; });
		check(`${name}: the viewer's edge is a strip a finger can find (44 px), below its header, with a handle shown`, g && g.w >= 44 && g.y >= head.y + head.h - 1 && handle.op > 0.2 && handle.h >= 40, JSON.stringify({ g, handle }));
		// each handle sits at the middle of its whole divider (the strip starts below the headers) and is one solid colour (Ben, 12-23)
		const mids = await page.evaluate(() => [['#drawer-resize', '#drawer'], ['#viewer .view-resize', '#viewer']].map(([g, pane]) => {
			const e = document.querySelector(g), p = document.querySelector(pane); if (!e || !p || !e.offsetWidth) return { g, off: true };
			const c = getComputedStyle(e, '::after'), r = e.getBoundingClientRect(), pr = p.getBoundingClientRect();
			const rgba = c.backgroundColor.match(/[\d.]+/g) || [], alpha = c.backgroundColor.startsWith('rgba') || c.backgroundColor.includes('/') ? +rgba[3] : 1;
			return { g, mid: Math.round(r.top + parseFloat(c.top)), want: Math.round(pr.top + pr.height / 2), op: +c.opacity, alpha, bg: c.backgroundColor };
		}));
		for (const m of mids) if (!m.off) check(`${name}: ${m.g}'s handle is centred on the divider and solid`, Math.abs(m.mid - m.want) <= 2 && m.op === 1 && m.alpha === 1, JSON.stringify(m));
		const w0 = await vw(), atMost = await page.evaluate((h) => innerWidth - (h ? 0 : 320) - 340, hid);
		check(`${name}: with the sidebar shown the pane opens no wider than leaves the chat 340 px`, w0 <= atMost + 1, `${w0} vs ${atMost}`);
		await drag(Math.round(g.cx), Math.round(g.cy), -200); const w1 = await vw();
		const gone = await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'));
		check(`${name}: a finger drag left widens the pane (past the widest, the sidebar is pushed away to make room)`, w1 >= Math.min(w0 + 150, atMost - 1) && (w0 + 200 <= atMost || gone), `${w0} -> ${w1}, sidebar hidden ${gone}`);
		if (gone && !hid) { await page.keyboard.press('Control+BracketLeft'); await sleep(300); const wb = await vw(); check(`${name}: the sidebar back, the pane gives the room back (the chat keeps 340 px)`, wb <= atMost + 1 && !(await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'))), `${w1} -> ${wb}`); }
		if (!hid && (await vw()) >= atMost - 1) { await page.keyboard.press('Control+BracketLeft'); await sleep(300); } // at its widest beside the sidebar (portrait): the steps below need room, so the sidebar goes
		const w1b = await vw();
		await drag(Math.round((await box(page, '#viewer .view-resize')).cx), Math.round(g.cy), 80); const w2 = await vw();
		check(`${name}: and a drag right narrows it`, w2 <= w1b - 60, `${w1b} -> ${w2}`);
		const half = await page.evaluate(() => Math.round((innerWidth - document.getElementById('drawer').getBoundingClientRect().width) / 2));
		const gx = Math.round((await box(page, '#viewer .view-resize')).cx);
		await drag(gx, Math.round(g.cy), -(half - w2) + 15); const w3 = await vw();
		check(`${name}: let go near half the room and it snaps to half`, Math.abs(w3 - half) <= 1, `${w3} vs half ${half}`);
		await tap2(Math.round((await box(page, '#viewer .view-resize')).cx), Math.round(g.cy)); const w4 = await vw();
		check(`${name}: a double tap resets it`, Math.abs(w4 - Math.min(560, w4)) <= 1 && w4 !== w3, `${w3} -> ${w4}`);
		check(`${name}: the width is kept`, await page.evaluate((w) => Number(localStorage.getItem('viewer-width')) === w, w4));
		if (await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'))) { await page.keyboard.press('Control+BracketLeft'); await sleep(300); }
		// the sidebar's edge
		const sg = await box(page, '#drawer-resize'), s0 = await sw();
		check(`${name}: the sidebar's edge is a 44 px strip too`, sg && sg.w >= 44, JSON.stringify(sg));
		await drag(Math.round(sg.cx), Math.round(sg.cy), 60); const s1 = await sw();
		check(`${name}: a finger drag right widens the sidebar`, s1 >= s0 + 45, `${s0} -> ${s1}`);
		await tap2(Math.round((await box(page, '#drawer-resize')).cx), Math.round(sg.cy)); const s2 = await sw();
		check(`${name}: a double tap resets the sidebar, and the taps do not hide it`, s2 === 320 && !(await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'))), `${s1} -> ${s2}`);
		ts = Date.now() / 1000; await T('touchStart', [Math.round(sg.cx), Math.round(sg.cy)]); ts += 0.05; await sleep(50); await T('touchEnd'); await sleep(500);
		check(`${name}: a single tap on the sidebar's edge does not hide it`, !(await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'))));
		const hb = await page.evaluate(() => { const r = document.querySelector('#drawer-resize').getBoundingClientRect(), s = document.querySelector('#drawer .sqwrap')?.getBoundingClientRect(); return !s || r.top >= s.bottom - 1; });
		check(`${name}: the sidebar's strip starts below its search box`, hb);
		check(`${name}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// a mouse: the strip stays thin, the drag, the viewer's double click and the sidebar edge's click-to-hide still work
	{
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1400, height: 900 } });
		const page = await c.newPage(); const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.locator('#log .prose a[data-fp]').first().click(); await waitFor(() => page.locator('#viewer:not([hidden])').count(), { timeout: 3000 }); await sleep(300);
		const g = await box(page, '#viewer .view-resize'), w0 = Math.round((await box(page, '#viewer')).w);
		check('mouse: the viewer\'s edge stays a thin strip', g && g.w <= 12, JSON.stringify(g));
		await page.mouse.move(g.cx, g.cy + 100); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(g.cx - i * 10, g.cy + 100); await page.mouse.up(); await sleep(150);
		const w1 = Math.round((await box(page, '#viewer')).w);
		check('mouse: dragging the viewer\'s edge widens it', w1 >= w0 + 90, `${w0} -> ${w1}`);
		const g2 = await box(page, '#viewer .view-resize'); await page.mouse.dblclick(g2.cx, g2.cy + 100); await sleep(150);
		check('mouse: a double click resets it', Math.round((await box(page, '#viewer')).w) === 560);
		const sg = await box(page, '#drawer-resize'); await page.mouse.click(sg.cx, sg.cy + 100); await sleep(200);
		check('mouse: a click on the sidebar\'s edge still hides it', await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden')));
		check('mouse: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
