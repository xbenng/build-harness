// Stubbed-page check of the ↓ (jump to latest) button while the transcript still coasts from a flick, no server: node test/coast-tap-stub.mjs
// (Ben, 2026-12-23, task board: "Pressing the jump to bottom in the transcript on build harness chats doesn't scroll to the bottom or jump to the
// bottom on mobile while the chat has scroll momentum"). WebKit (iPhone, iPad, the iOS app) drops the click of a tap that stops a scroll's coast,
// and Chrome on Android drops the tap that stops a fling; the touch events still arrive. Here a real touch fling (CDP, momentum on) reads up,
// the page's click on #jump is swallowed as WebKit would, and a tap on ↓ in mid-coast must still land at the end and follow again
// (js/gesture.js). Also: a touch that moves off the button is no tap, a tap with the click delivered runs once, and a mouse click still works.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-cccccccccccc';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Long chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Long chat', firstPrompt: 'Long chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const EVENTS = `/api/sessions/${A}/events`;
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const para = (i) => `Paragraph ${i}: ${'a few words that wrap over more than one line on a phone, '.repeat(4)}end.`;
const history = [];
for (let i = 0; i < 30; i++) { history.push({ t: 'user', uuid: `u${i}`, seq: 2 * i + 1, text: `Question ${i}` }); history.push({ t: 'assistant', uuid: `a${i}`, seq: 2 * i + 2, blocks: [{ type: 'text', text: [para(1), para(2), para(3)].join('\n\n') }] }); }
const api = {
	'GET /api/sessions': { sessions: [row] },
	[`/api/sessions/${A}`]: { status },
	[`/api/sessions/${A}/older`]: { events: [], older: 0 },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
	'/api/accounts': { accounts: ['personal'], default: 'personal' },
	'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
	'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, ...history, { t: 'caughtup' }] };

const browser = await launch();
let errors = [];
try {
	const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, { api, streams });
	const cdp = await c.newCDPSession(page);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	const view = () => page.evaluate(() => { const l = document.getElementById('log'); return { top: Math.round(l.scrollTop), fromEnd: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), jump: !document.getElementById('jump').hidden, halt: l.classList.contains('coast-stop') }; });
	const center = async () => { const r = await page.locator('#jump').boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
	// a fast flick down the transcript (reading up) with the browser's own momentum after the lift; resolves at the lift, not when the coast ends
	const flick = async () => { const r = await page.locator('#log').boundingBox(), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height * 0.15); await touch('touchStart', x, y); for (let k = 1; k <= 6; k++) await touch('touchMove', x, y + k * 90); await touch('touchEnd', 0, 0); }; // CDP's synthesizeScrollGesture never flings in the headless shell; fast touch moves do
	const moving = async () => { const a = (await view()).top; await sleep(50); return Math.abs((await view()).top - a) > 1; };

	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .user').count().then((n) => n >= 30));
	await page.waitForSelector('#input:not([disabled])');
	await sleep(600);
	const v0 = await view();
	check('an open chat starts at the end', v0.fromEnd < 4 && !v0.jump, JSON.stringify(v0));

	// WebKit's behaviour: the tap that stops the coast gets no click. Swallow every click on ↓ before the button sees it.
	await page.evaluate(() => { window.__eat = true; document.addEventListener('click', (e) => { if (window.__eat && e.target.closest?.('#jump')) { e.stopImmediatePropagation(); e.preventDefault(); } }, true); });

	// 1. flick up, tap ↓ while it still coasts
	await flick();
	const coasting = await moving();
	const v1 = await view();
	check('after the flick the view is off the end, ↓ shows', v1.fromEnd > 200 && v1.jump, JSON.stringify(v1));
	check('the transcript is still coasting when ↓ is tapped (momentum on)', coasting, JSON.stringify(v1));
	{ const p = await center(); await touch('touchStart', p.x, p.y); await sleep(40); await touch('touchEnd', 0, 0); }
	await sleep(700);
	const v2 = await view();
	check('a tap on ↓ mid-coast lands at the end even with its click dropped', v2.fromEnd < 4, JSON.stringify(v2));
	check('… and follows again (↓ hidden), with the coast halt cleared', !v2.jump && !v2.halt, JSON.stringify(v2));

	// 2. a touch that starts on ↓ and moves off is a drag, not a tap
	await flick(); await sleep(1500);
	const v3 = await view();
	check('read up again, settled', v3.fromEnd > 200 && v3.jump, JSON.stringify(v3));
	{ const p = await center(); await touch('touchStart', p.x, p.y); await sleep(30); await touch('touchMove', p.x, p.y - 30); await sleep(30); await touch('touchEnd', 0, 0); }
	await sleep(500);
	const v4 = await view();
	check('a touch that moved 30 px off ↓ does not jump', v4.fromEnd > 200 && v4.jump, JSON.stringify(v4));

	// 3. with the click delivered (a tap at rest on any browser), the tap still jumps, and the jump runs once
	await page.evaluate(() => { window.__eat = false; window.__runs = 0; const l = document.getElementById('log'); new MutationObserver((m) => { for (const r of m) if (r.attributeName === 'class' && l.classList.contains('coast-stop')) window.__runs++; }).observe(l, { attributes: true, attributeFilter: ['class'] }); });
	await page.locator('#jump').tap(); await sleep(600);
	const v5 = await view(), runs = await page.evaluate(() => window.__runs);
	check('a tap at rest jumps to the end', v5.fromEnd < 4 && !v5.jump, JSON.stringify(v5));
	check('… once: its own click after the touch does not run it again', runs === 1, `coast halts: ${runs}`);
	errors = [...stub.errors];

	// 4. desktop: a mouse click on ↓ still jumps
	const d = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
	const dp = await d.newPage();
	const dstub = await installStub(dp, { api, streams });
	await dp.goto(dstub.url(`#/s/${A}`));
	await waitFor(() => dp.locator('#log .user').count().then((n) => n >= 30));
	await sleep(600);
	await dp.evaluate(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); });
	await sleep(300);
	await dp.locator('#jump').click(); await sleep(600);
	const dv = await dp.evaluate(() => { const l = document.getElementById('log'); return { fromEnd: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), jump: !document.getElementById('jump').hidden, halt: l.classList.contains('coast-stop') }; });
	check('desktop: a mouse click on ↓ jumps to the end (no coast halt with a mouse)', dv.fromEnd < 4 && !dv.jump && !dv.halt, JSON.stringify(dv));
	errors.push(...dstub.errors);
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
