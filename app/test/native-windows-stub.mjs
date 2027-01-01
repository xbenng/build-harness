// Stubbed-page check, no server: node test/native-windows-stub.mjs. Windows in the iPad app (Ben, 2026-12-24; js/native-windows.js and
// winOpen in js/shell.js): with buildNative.windows set by the app, a touch screen gets the pop-out button and the "Open in a new
// window" menu items, and they send the app {t:'window'} instead of calling window.open; the page says what a finger went down on
// ({t:'grab'}) and opens it when the app says it was let go at the edge (buildNative.dropped()). Without the flag (Safari on an iPad,
// the iPhone app, an older iPad app) nothing of it shows.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = 'aaaaaaaa-2222-4333-8444-000000000001', B = 'bbbbbbbb-2222-4333-8444-000000000002', CWD = '/tmp/popchat', now = Date.now();
const row = (id, title) => ({ id, cwd: CWD, account: 'personal', project: 'popchat', title, firstPrompt: title, last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Chat A', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [row(A, 'Chat A'), row(B, 'Chat B')] },
	'/api/file': { path: `${CWD}/a.mjs`, name: 'a.mjs', size: 6, kind: 'text', lang: 'javascript', text: 'let a;\n', line: 0, end: 0, mtime: 1 },
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const text = `Code in [a.mjs](a.mjs), the [other chat](/#/s/${B}) and [a site](https://example.com/x).`;
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'popchat', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text }] }] };

const browser = await launch(), errs = [];
async function open(flag, hash = `#/s/${A}`, viewport = { width: 1194, height: 834 }) {
	const c = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block' }); // an iPad: wide, coarse pointer
	await c.addInitScript((flag) => {
		window.__posts = []; window.__opened = [];
		window.webkit = { messageHandlers: { build: { postMessage: (m) => { if (m.t === 'windowready') window.__ready = true; window.__posts.push(m); } } } };
		if (flag) window.buildNative = { ...window.buildNative, windows: true };
		window.open = (u) => { window.__opened.push(u); return null; };
	}, flag);
	const p = await c.newPage(), stub = await installStub(p, { api, streams });
	await p.goto(stub.url(hash));
	await waitFor(() => p.locator('#log .prose a').count().then((n) => n >= 3)); await sleep(400);
	return { c, p, done: async () => { errs.push(...stub.errors); await c.close(); } };
}
const posts = (p, t) => p.evaluate((t) => window.__posts.filter((m) => m.t === t), t);
const clear = (p) => p.evaluate(() => { window.__posts = []; });
// a real finger (CDP), so the page's own touch gestures run
const finger = async (c, p) => { const s = await c.newCDPSession(p); return (type, x, y) => s.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] }); };
const mid = async (p, sel) => { const b = await p.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const sheet = (p) => p.evaluate(() => (document.getElementById('sheet').hidden ? null : [...document.querySelectorAll('#sheet button, #sheet [role="option"]')].map((x) => x.textContent)));
const pick = (p, name) => p.locator('#sheet').getByText(name, { exact: true }).first().tap();
const FILE = '#log .prose a[data-fp="a.mjs"]', CHAT = `#log .prose a[href*="${B}"], #log .prose a[data-route*="${B}"]`, ROW = `.srow[data-id="${B}"]`;

async function inApp() {
	const { c, p, done } = await open(true), touch = await finger(c, p);
	check('the pop-out button shows', await p.locator('#popwin').isVisible());
	await clear(p); await p.locator('#popwin').tap(); await sleep(200);
	check('it asks the app for the chat\'s window', (await posts(p, 'window'))[0]?.path === `/?pop=1#/s/${A}`, JSON.stringify(await posts(p, 'window')));
	check('and window.open is not called', (await p.evaluate(() => window.__opened.length)) === 0);

	// iPadOS's window buttons over the top left corner: the bars there make room, and give it back in full screen
	check('the page asks the app about the window buttons', (await p.evaluate(() => window.__ready)) === true);
	const top = () => p.evaluate(() => [getComputedStyle(document.getElementById('drawer')).paddingTop, getComputedStyle(document.getElementById('top')).paddingLeft].join(' '));
	const was = await top(); await p.evaluate(() => window.buildNative.lights(78)); const lit = await top(); await p.evaluate(() => window.buildNative.lights(0));
	check('room for the window buttons above the sidebar, none in full screen', lit.startsWith('40px ') && (await top()) === was, `${was} -> ${lit}`);

	// a file: the viewer's own button
	await p.locator(FILE).tap(); await waitFor(() => p.locator('#viewer .vtab').count().then((n) => n > 0));
	await clear(p); await p.locator('#viewer .vtab').tap(); await sleep(200);
	const f = (await posts(p, 'window'))[0]?.path || ''; check('the viewer\'s button asks for the file\'s window', f.startsWith('/#/view?p=') && decodeURIComponent(f).includes('a.mjs'), f);

	// what the finger holds
	const down = async (sel) => { await clear(p); const [x, y] = await mid(p, sel); await touch('touchStart', x, y); await sleep(40); await touch('touchCancel'); return (await posts(p, 'grab'))[0]?.title; };
	check('a finger on a row names its chat', (await down(ROW)) === 'Chat B'); check('on the header, the open chat', (await down('#titlebox')) === 'Chat A');
	check('on a file link, the file', (await down(FILE)) === 'a.mjs'); check('on the viewer\'s path, the file', (await down('#viewer .vpath')) === 'a.mjs');
	check('on a web link, nothing', (await down('#log .prose a[href^="https://example.com"]')) === null); check('on the message box, nothing', (await down('#input')) === null);

	// a row held (its menu or its lift), dragged to the edge
	await clear(p); let [x, y] = await mid(p, ROW); await touch('touchStart', x, y); await sleep(600); await touch('touchMove', x + 90, y);
	await p.evaluate(() => window.buildNative.grabbed()); await sleep(250);
	check('dragging sideways ends the row\'s own hold', (await sheet(p)) === null && (await p.locator('.srow-wrap.held').count()) === 0, JSON.stringify(await sheet(p)));
	await touch('touchMove', 1180, y); await p.evaluate(() => window.buildNative.dropped()); await touch('touchEnd'); await sleep(300);
	check('letting go opens the row\'s chat, once', JSON.stringify((await posts(p, 'window')).map((m) => m.path)) === JSON.stringify([`/?pop=1#/s/${B}`]), JSON.stringify(await posts(p, 'window')));
	check('and this window stays on its chat', (await p.evaluate(() => location.hash)) === `#/s/${A}`);

	// the row's menu
	[x, y] = await mid(p, ROW); await touch('touchStart', x, y); await sleep(600); await touch('touchEnd'); await waitFor(async () => (await sheet(p))?.length);
	await clear(p); await pick(p, 'Open in a new window'); await sleep(300);
	check('the row\'s menu opens a window', (await posts(p, 'window'))[0]?.path === `/?pop=1#/s/${B}`);

	// a link held: build's menu, and the hold is not also a tap
	for (const [sel, want, what] of [[FILE, /^\/#\/view\?p=.*a\.mjs/, 'a file link'], [CHAT, new RegExp(`^/\\?pop=1#/s/${B}`), 'a chat link']]) {
		const hash = await p.evaluate(() => location.hash);
		[x, y] = await mid(p, sel); await touch('touchStart', x, y); await sleep(650); await touch('touchEnd'); await waitFor(async () => (await sheet(p))?.length); await sleep(150);
		check(`${what} held shows its menu, and stays put`, (await sheet(p)).some((t) => /Open in a new window/.test(t)) && (await p.evaluate(() => location.hash)) === hash, JSON.stringify(await sheet(p)));
		await clear(p); await pick(p, 'Open in a new window'); await sleep(300);
		check(`${what}: Open in a new window`, want.test((await posts(p, 'window'))[0]?.path || ''), JSON.stringify(await posts(p, 'window')));
	}
	// a file named in a message bubble: its menu alone, not the message's sheet over it (that one comes at 600 ms)
	await p.evaluate(() => { document.querySelector('#log .user .bubble').innerHTML = '<code class="fileref" data-fp="a.mjs">a.mjs</code>'; });
	[x, y] = await mid(p, '#log .user .bubble [data-fp]'); await touch('touchStart', x, y); await sleep(900); await touch('touchEnd'); await sleep(200);
	check('a file held in a message: one menu, the file\'s', (await sheet(p))?.some((t) => /Open in a new window/.test(t)) && !(await sheet(p)).some((t) => /Rewind|Fork/i.test(t)), JSON.stringify(await sheet(p)));
	await done();
}

// a double-tap on a row (js/row-double.js) opens the chat's window and leaves this one on its chat; upright, the first tap slides the
// sidebar away, so the second lands on the chat under it
const taps = async (touch, x, y, gap) => { for (let i = 0; i < 2; i++) { if (i) await sleep(gap); await touch('touchStart', x, y); await sleep(30); await touch('touchEnd'); } };
async function doubled() {
	for (const [name, size] of [['on its side', { width: 1194, height: 834 }], ['upright', { width: 834, height: 1194 }]]) {
		const { c, p, done } = await open(true, undefined, size), touch = await finger(c, p), at = () => p.evaluate(() => location.hash);
		const show = async () => { if (size.width < 900) { await p.locator('#menu').tap(); await sleep(500); } };
		await show(); await clear(p); let [x, y] = await mid(p, ROW); await taps(touch, x, y, 120); await sleep(500);
		check(`${name}: a double-tap opens the chat's window, once`, JSON.stringify((await posts(p, 'window')).map((m) => m.path)) === JSON.stringify([`/?pop=1#/s/${B}`]), JSON.stringify(await posts(p, 'window')));
		check(`${name}: and this window stays on its chat`, (await at()) === `#/s/${A}`, await at());
		await sleep(400); await show(); await clear(p); [x, y] = await mid(p, ROW); await touch('touchStart', x, y); await sleep(30); await touch('touchEnd'); await sleep(700);
		check(`${name}: one tap opens the chat here, no window`, (await at()) === `#/s/${B}` && (await posts(p, 'window')).length === 0, await at());
		await done();
	}
}

async function popped() { // a popped-out chat's own window: nothing pops out of its header, and archiving closes it through the app
	const { p, done } = await open(true, `?pop=1#/s/${A}`);
	check('a popped-out chat has no pop-out button', !(await p.locator('#popwin').isVisible()) && !(await p.locator('#drawer').isVisible()));
	await p.evaluate(() => window.buildNative.lights(78));
	check('its header leaves room for the window buttons', (await p.evaluate(() => getComputedStyle(document.getElementById('top')).paddingLeft)) === '78px');
	await done();
}

async function plain() {
	const { c, p, done } = await open(false), touch = await finger(c, p);
	check('without the flag: no pop-out button', !(await p.locator('#popwin').isVisible()));
	const [x, y] = await mid(p, ROW); await touch('touchStart', x, y); await sleep(600); await touch('touchEnd'); await waitFor(async () => (await sheet(p))?.length);
	check('without the flag: no menu item', !(await sheet(p)).some((t) => /new window/.test(t)));
	await p.keyboard.press('Escape'); await sleep(600); await taps(touch, x, y, 120); await sleep(400); check('without the flag: a double-tap is a tap', (await p.evaluate(() => [location.hash, window.__opened.length].join())) === `#/s/${B},0`);
	check('without the flag: the page reports no touches, asks for no window', (await posts(p, 'grab')).length === 0 && (await posts(p, 'window')).length === 0 && !(await p.evaluate(() => 'dropped' in (window.buildNative || {}))));
	await done();
}

const r = await Promise.allSettled([inApp(), doubled(), popped(), plain()]);
for (const x of r) if (x.status === 'rejected') check('threw', false, String(x.reason?.stack || x.reason).slice(0, 600));
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
await browser.close();
summary();
