// The files pane pulled in by a finger while the split is on comes in from the top right into its docked box, and the chat's header and
// transcript move with it (Ben, 2026-12-23: "can we make the swipe in animation from right file view better for when it comes in as
// horizontal split. it should respond to the same input, but show the pane coming in from top/right and move the transcript accordingly
// proportional to the gesture movement"), no server: node test/split-pull-stub.mjs
// On a phone (390 x 844), an iPad at "More Space" upright (970 x 1408: the wide split) and in landscape (1194 x 834), with the split on:
// held half way, the pane is in its docked box, off to the top right, the layout not yet changed; the transcript text stays put when
// the chat is at its end (the split keeps the end in view) and otherwise moves by the finger's share of the split's own shift; the wide
// layout's chat header moves down with it; let go, the split's layout takes over with nothing jumping; a pull let go early goes back and
// leaves no transform behind. A narrow pop-out (?pop=1) keeps its chat header under the shade, so it moves too. js/viewer-split.js initFilesPull, app.css "the files pane pulled in by a finger while the split is on".
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-00000000000d', CWD = '/tmp/fsplit';
const NAMES = ['notes.md', 'plan.txt', 'data.csv'];
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}, long enough to fill the line and give the finger something to land on.`).join('\n\n');
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Split', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fsplit', title: 'Split', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fsplit', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fsplit', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };


const browser = await launch();
try {
	for (const [name, vp, mobile, up, pop] of [['phone', { width: 390, height: 844 }, true, false], ['phone, scrolled up', { width: 390, height: 844 }, true, true], ['iPad upright 970', { width: 970, height: 1408 }, true, false], ['iPad upright 970, scrolled up', { width: 970, height: 1408 }, true, true], ['iPad landscape', { width: 1194, height: 834 }, false, false], ['pop-out', { width: 600, height: 844 }, true, false, true], ['pop-out, scrolled up', { width: 600, height: 844 }, true, true, true]]) {
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, screen: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: mobile });
		await c.addInitScript(() => { try { localStorage.setItem('viewer-split', '1'); localStorage.setItem('viewer-split-wide', '1'); } catch {} }); // each layout keeps its own choice
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`${pop ? '?pop=1' : ''}#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(600);
		if (up) { const lb = await page.locator('#log').boundingBox(); await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: lb.x + 100, y: lb.y + 200, deltaX: 0, deltaY: -300 }); await sleep(600); }
		const log = await page.locator('#log').boundingBox(), y = Math.round(log.y + log.height - 150), x0 = Math.round(log.x + log.width - 30), W = log.width, wide = vp.width >= 900;
		const T = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
		const snap = () => page.evaluate(() => { const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; }; const ps = [...document.querySelectorAll('#log .prose p')]; const a = document.getElementById('app'); return { v: r(document.getElementById('viewer')), top: r(document.getElementById('top')), ref: r(ps[ps.length - 3]), vpull: a.classList.contains('vpull'), split: a.classList.contains('vsplit'), tf: [document.getElementById('log').style.transform, document.getElementById('top').style.transform].join('|') }; });
		const before = await snap();
		await T('touchStart', [x0, y]); for (let i = 1; i <= 16; i++) { await T('touchMove', [x0 - (W * 0.5 * i) / 16, y]); await sleep(16); } await sleep(150);
		const mid = await snap();
		const boxOnTop = await page.evaluate(() => { const c = document.getElementById('composer').getBoundingClientRect(); const e = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2); return Boolean(e && document.getElementById('composer').contains(e)); });
		check(`${name}: held half way, the message box stays on top of the transcript`, boxOnTop);
		for (let i = 1; i <= 10; i++) { await T('touchMove', [x0 - W * 0.5 - (W * 0.6 * i) / 10, y]); await sleep(16); } await sleep(150);
		const full = await snap();
		await T('touchEnd'); await sleep(700);
		const after = await snap();
		const S = JSON.stringify;
		check(`${name}: held half way, the pane is in its docked box coming from the top right, the layout not yet changed`, mid.vpull && mid.v && mid.v.x > log.x + 40 && mid.v.y < -40 && Math.abs(mid.v.w - after.v.w) <= 1 && Math.abs(mid.v.h - after.v.h) <= 1, S({ mid: mid.v, after: after.v }));
		check(`${name}: pulled all the way, the pane sits where the split puts it`, full.v && after.v && Math.abs(full.v.x - after.v.x) <= 1 && Math.abs(full.v.y - after.v.y) <= 1 && after.split && !after.vpull, S({ full: full.v, after: after.v }));
		if (up) {
			check(`${name}: away from the end, the transcript moves with the finger`, mid.ref.y > before.ref.y + 40 && mid.ref.y < full.ref.y - 40, S([before.ref.y, mid.ref.y, full.ref.y]));
			check(`${name}: ...and lands where the split leaves it`, Math.abs(full.ref.y - after.ref.y) <= 2, S([full.ref.y, after.ref.y]));
		} else check(`${name}: at the end, the transcript text stays put the whole way (the split keeps the end in view)`, [mid, full, after].every((q) => Math.abs(q.ref.y - before.ref.y) <= 2), S([before.ref.y, mid.ref.y, full.ref.y, after.ref.y]));
		if (wide || pop) check(`${name}: the chat header moves down with the shade and lands under it`, mid.top.y > 40 && mid.top.y < full.top.y - 40 && Math.abs(full.top.y - after.top.y) <= 2 && after.top.y >= after.v.y + after.v.h - 2, S([mid.top, full.top, after.top]));
		check(`${name}: once settled no transform is left on the transcript or the header`, after.tf === '|', after.tf);
		// a short pull let go: back out, nothing left behind
		await page.keyboard.press('Control+e'); await sleep(500);
		await T('touchStart', [x0, y]); for (let i = 1; i <= 6; i++) { await T('touchMove', [x0 - (60 * i) / 6, y]); await sleep(16); } await sleep(150); await T('touchEnd'); await sleep(600);
		const back = await snap();
		check(`${name}: a short pull let go goes back: closed, no transform, the layout as before`, (!back.v || back.v.w === 0 || !(await page.evaluate(() => !document.getElementById('viewer').hidden))) && back.tf === '|' && !back.vpull && Math.abs(back.ref.y - before.ref.y) <= 2, S(back));
		check(`${name}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
