// Stubbed-page check of reading up while a reply streams, on a phone, no server: node test/stream-scroll-stub.mjs
// (Ben, 2026-12-06: "fix being able to swipe up while chat is streaming without jittering or it snapping back to bottom"). Real touch
// input over CDP on the transcript while a long reply streams in (a delta every 40 ms). A drag that reads up moves the view with the
// finger on every step (never back towards the end), it stays where it was let go while the reply keeps streaming, a short drag that
// starts at the end on the streaming reply itself (redrawn every 70 ms under the finger) also stays, a drag back down to the end follows the reply again, the ↓
// button follows again, and a tap at the end keeps following.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-eeeeeeeeeeee';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Streaming chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Streaming chat', firstPrompt: 'Streaming chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const EVENTS = `/api/sessions/${A}/events`;
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const para = (i) => `Paragraph ${i}: ${'a few words that wrap over more than one line on a phone, '.repeat(3)}end.`;
const history = [];
for (let i = 0; i < 8; i++) { history.push({ t: 'user', uuid: `u${i}`, seq: 2 * i + 1, text: `Question ${i}` }); history.push({ t: 'assistant', uuid: `a${i}`, seq: 2 * i + 2, blocks: [{ type: 'text', text: [para(1), para(2), para(3)].join('\n\n') }] }); }

const browser = await launch();
let errors = [];
try {
	const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [row] },
			[`/api/sessions/${A}`]: { status },
			[`/api/sessions/${A}/older`]: { events: [], older: 0 },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
			'/api/accounts': { accounts: ['personal'], default: 'personal' },
			'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
			'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, ...history, { t: 'caughtup' }] },
	});
	const cdp = await c.newCDPSession(page);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	const view = () => page.evaluate(() => { const l = document.getElementById('log'); return { top: Math.round(l.scrollTop), fromEnd: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), jump: !document.getElementById('jump').hidden }; });
	// the next frame: CDP acknowledges a touch on a passive listener before the page has it, and the page gets it at the start of the next
	// frame, so on a busy box a read right after the send can come before the page saw the finger move (2026-12-19: one 22 px follow)
	const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
	// a drag on the transcript by dy (finger down = reading up), `step` px a step; the scroll position after every step
	const drag = async (dy, { x = 200, y0, step = 6 } = {}) => {
		const r = await page.locator('#log').boundingBox(); const y = y0 ?? r.y + r.height * (dy > 0 ? 0.3 : 0.7), tops = [];
		await touch('touchStart', x, y); await frame(); const n = Math.max(1, Math.round(Math.abs(dy) / step));
		for (let k = 1; k <= n; k++) { await touch('touchMove', x, y + dy * k / n); await frame(); tops.push((await view()).top); }
		await sleep(60); tops.push((await view()).top); await touch('touchEnd', 0, 0); await sleep(120); return tops;
	};

	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .user').count().then((n) => n >= 8));
	await page.waitForSelector('#input:not([disabled])');
	await sleep(500);

	// a long reply streams in the background: a delta every 40 ms until stopped
	let streaming = true, k = 0;
	await stub.push(EVENTS, { t: 'status', status: { ...status, state: 'running' } });
	await stub.push(EVENTS, { t: 'user', uuid: 'u99', text: 'a long answer please' });
	const words = Array.from({ length: 400 }, (_, i) => (i % 40 === 39 ? `word${i}.\n\n` : `word${i} `)).join('');
	const pump = (async () => { while (streaming) { await stub.push(EVENTS, { t: 'delta', kind: 'text', text: words.slice(k % words.length, (k % words.length) + 14) }); k += 14; await sleep(40); } })();
	await sleep(1200);
	const v0 = await view();
	check('while it streams, the view follows the end', v0.fromEnd < 4 && !v0.jump, JSON.stringify(v0));

	// 1. a drag that reads up: with the finger on every step, never back towards the end
	const tops = await drag(150);
	const back = tops.map((t, i) => (i ? t - tops[i - 1] : 0)).filter((d) => d > 2);
	check('a drag up while it streams moves the view with the finger, never back towards the end', back.length === 0 && tops[0] - tops[tops.length - 1] > 60, `steps back: ${back.join(',')} · tops ${tops.join(',')}`);
	const v1 = await view();
	check('let go, the view is off the end and the ↓ button shows', v1.fromEnd > 60 && v1.jump, JSON.stringify(v1));
	await sleep(1500);
	const v2 = await view();
	check('1.5 s more of streaming: the view stays where it was let go (no snap back)', Math.abs(v2.top - v1.top) <= 2 && v2.jump, `${JSON.stringify(v1)} -> ${JSON.stringify(v2)}`);

	// 2. back to the end with the ↓ button, then a short drag that starts at the end (under 32 px)
	await page.locator('#jump').tap(); await sleep(900);
	const v3 = await view();
	check('↓ follows the end again', v3.fromEnd < 4 && !v3.jump, JSON.stringify(v3));
	// the finger lands on the streaming reply itself, which is redrawn every 70 ms: its touchmove and touchend go to the old, detached element
	const onLive = await page.evaluate(() => { const r = document.querySelector('#log > .prose.live')?.getBoundingClientRect(), l = document.getElementById('log').getBoundingClientRect(); return r ? Math.max(l.top + 10, Math.min(r.top + r.height / 2, l.bottom - 60)) : null; });
	check('the streaming reply is on screen to start the next drag on', onLive != null);
	const short = await drag(40, { y0: onLive });
	const v4 = await view(); await sleep(1200); const v5 = await view();
	check('a short drag up from the end, started on the streaming reply, stays up while it streams', v4.fromEnd > 8 && v5.jump && Math.abs(v5.top - v4.top) <= 2, `${JSON.stringify(v4)} -> ${JSON.stringify(v5)} · tops ${short.join(',')}`);
	await page.locator('#jump').tap(); await sleep(900);
	const v4b = await view();
	check('after that drag, ↓ follows the end again (the lift off the redrawn reply was heard)', v4b.fromEnd < 4 && !v4b.jump, JSON.stringify(v4b));

	// 3. a drag back down to the end follows again
	await drag(150);
	for (let i = 0; i < 4; i++) { const v = await view(); if (v.fromEnd < 30 || !v.jump) break; await drag(-(v.fromEnd + 300), { step: 40 }); } // past the end in 40 px steps; CDP takes ~50 ms an event, so the reply can outgrow one drag
	await sleep(1000);
	const v6 = await view();
	check('a drag back down to the end follows the reply again', v6.fromEnd < 4 && !v6.jump, JSON.stringify(v6));

	// 4. a tap at the end keeps following (from a known start: ↓)
	if (await page.locator('#jump').isVisible()) { await page.locator('#jump').tap(); await sleep(600); }
	{ const r = await page.locator('#log').boundingBox(); await touch('touchStart', 200, r.y + r.height / 2); await sleep(60); await touch('touchEnd', 0, 0); }
	await sleep(1000);
	const v7 = await view();
	check('a tap on the transcript at the end keeps following', v7.fromEnd < 4 && !v7.jump, JSON.stringify(v7));

	streaming = false; await pump;
	errors = stub.errors;
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
