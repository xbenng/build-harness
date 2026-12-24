// Stubbed-page check of swipe up to send on a phone, no server: node test/swipe-send-stub.mjs
// Also covers (merged from thought-swipe-stub.mjs, Ben 2026-11-30, "Swiping up for a quick thought should also send. Don't default the
// quick thought box to two lines."): the Quick thought sheet's box starts one line tall and grows; a swipe up on it (and on the board's
// capture box) sends like ↑; a short swipe, a swipe after a long rest, and an empty box send nothing. Its strokes use the same helper
// (synthetic event times) as the chat box.
// (Ben, 2026-11-28, "Approve as proposed"; less throw 2026-11-30: the line is 32 px, and a quick flick of 16 px or more sends;
// 2026-12-23: a late first move already far up counts, and a stroke at least as far up as sideways counts). Real touch input over CDP on the message box row. It sends what is in the box like
// tapping ↑; it does nothing with an empty box (never Stop, also while Claude works), with the keyboard down, with text selected,
// after a long-press, with the slash list open, for a short, sideways or dragged-back stroke, or in a long draft that can still
// scroll down. While the stroke is on, ↑ rises with the finger and is lit past the line; no click on ↑ follows a stroke.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Swipe chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Swipe chat', firstPrompt: 'Swipe chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const EVENTS = `/api/sessions/${A}/events`;
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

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
			[`POST /api/sessions/${A}/messages`]: {}, [`POST /api/sessions/${A}/interrupt`]: {},
			'POST /api/concierge/thought': { to: 'concierge', queued: false }, 'POST /api/board': {},
			'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, { t: 'init', commands: ['compact', 'cost'] }, { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }] },
	});
	const cdp = await c.newCDPSession(page);
	// ts: the event's own time in seconds (the handler times strokes by e.timeStamp; CDP itself takes 30-60 ms per event, too slow for a flick)
	const touch = (type, x, y, ts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }], ...(ts ? { timestamp: ts } : {}) });
	// a stroke from [x, y] by (dx, dy) in 6 px steps, 16 ms apart; rest = ms the finger stays still first; midway(k, n) runs after each step
	// step px every ms ms of event time (6 px / 16 ms = 0.375 px/ms; 6 px / 40 ms is a slow drag); hold = ms still before lifting.
	// Event times run on a clock of their own (T, seconds); the real sleeps only pace the page.
	const stroke = async ([x, y], dx, dy, { rest = 0, back = 0, midway, step = 6, ms = 16, hold = 0 } = {}) => {
		let T = Date.now() / 1000; const at = (d) => (T += d / 1000);
		await touch('touchStart', x, y, at(0)); if (rest) await sleep(rest); at(rest);
		const n = Math.max(1, Math.round(Math.hypot(dx, dy) / step));
		for (let k = 1; k <= n; k++) { await touch('touchMove', x + dx * k / n, y + dy * k / n, at(ms)); await sleep(Math.min(ms, 16)); if (midway) await midway(k, n); }
		if (back) { const m = Math.round(back / 6); for (let k = 1; k <= m; k++) { await touch('touchMove', x + dx, y + dy + back * k / m, at(16)); await sleep(16); } }
		if (hold) await sleep(hold);
		await touch('touchEnd', 0, 0, at(hold + 4)); await sleep(250);
	};
	const centre = async (sel) => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
	const posts = (from, what = '/messages') => stub.calls.slice(from).filter((x) => x.method === 'POST' && x.path.endsWith(what));
	const val = () => page.evaluate(() => document.getElementById('input').value);
	const typeIn = async (t) => { await page.fill('#input', t); await page.focus('#input'); await page.evaluate(() => { const i = document.getElementById('input'); i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input')); }); await sleep(80); };
	const sendBtn = () => page.evaluate(() => { const b = document.getElementById('send'); return { t: b.style.transform, armed: b.classList.contains('armed'), text: b.dataset.mode === 'stop' ? '■' : '↑' }; });

	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .user').count().then((n) => n >= 1));
	await page.waitForSelector('#input:not([disabled])');

	// 1. the plain case, finger on the text, with ↑ following it and lit past the line
	await typeIn('hello swipe');
	let m = stub.calls.length, seen = [];
	await stroke(await centre('#input'), 0, -90, { midway: async (k, n) => { if (k === 3 || k === n) seen.push(await sendBtn()); } });
	check('a swipe up from the text sends the message', posts(m).length === 1 && JSON.parse(posts(m)[0].body).text === 'hello swipe', JSON.stringify(posts(m).map((x) => x.body)));
	check('the box is empty after it', (await val()) === '');
	check('↑ rises with the finger, unlit below the line', /translateY\(-\d/.test(seen[0]?.t) && !seen[0]?.armed, JSON.stringify(seen[0]));
	check('↑ is lit past the line', seen[1]?.armed === true, JSON.stringify(seen[1]));
	check('↑ is back in place after the stroke', (await sendBtn()).t === '' && !(await sendBtn()).armed, JSON.stringify(await sendBtn()));
	check('the box keeps focus (keyboard stays up)', await page.evaluate(() => document.activeElement?.id === 'input'));

	// 2. from the ＋ button, the ↑ button: anywhere on the row
	await typeIn('from plus'); m = stub.calls.length;
	await stroke(await centre('#attach'), 0, -80);
	check('a swipe up from ＋ sends', posts(m).length === 1, String(posts(m).length));
	check('and does not open the file picker', await page.evaluate(() => !document.getElementById('sheet') || document.getElementById('sheet').hidden));
	await typeIn('from send'); m = stub.calls.length;
	await stroke(await centre('#send'), 0, -80);
	check('a swipe up from ↑ sends once', posts(m).length === 1, String(posts(m).length));

	// 2b. less throw (2026-11-30): a slow 36 px stroke passes the 32 px line; a quick 20 px flick (about 0.8 px/ms) sends too
	await typeIn('slow past the line'); m = stub.calls.length;
	await stroke(await centre('#input'), 0, -36, { ms: 40 });
	check('a slow 36 px stroke (past the 32 px line) sends', posts(m).length === 1, String(posts(m).length));
	await typeIn('quick flick'); m = stub.calls.length;
	await stroke(await centre('#input'), 0, -20, { step: 10, ms: 10 });
	check('a quick 20 px flick (about 0.8 px/ms) sends', posts(m).length === 1, String(posts(m).length));

	// 3. strokes that must not send
	const none = async (name, fn) => { const m0 = stub.calls.length; const before = await val(); await fn(); check(name, posts(m0).length === 0 && (await val()) === before, `posts ${posts(m0).length}, box "${await val()}"`); check(`${name}: ↑ back in place`, (await sendBtn()).t === ''); };
	await typeIn('not yet');
	await none('a slow short stroke (24 px at 0.15 px/ms, under the 32 px line) sends nothing', async () => stroke(await centre('#input'), 0, -24, { ms: 40 }));
	await none('a quick flick that stops before lifting sends nothing', async () => stroke(await centre('#input'), 0, -24, { step: 12, ms: 8, hold: 300 }));
	await none('a quick flick that veers sideways at the end sends nothing', async () => { // claimed as upward at 20 px, then 26 up / 50 left at release
		const [x, y] = await centre('#input'); let T = Date.now() / 1000;
		await touch('touchStart', x, y, T); await touch('touchMove', x, y - 20, (T += 0.01)); await sleep(16); await touch('touchMove', x - 50, y - 26, (T += 0.01)); await sleep(16);
		await touch('touchEnd', 0, 0, (T += 0.004)); await sleep(250); });
	// 2026-12-23 (Ben: "doesn't work if tapping over text"): iOS 27 holds a stroke's first moves back over the text, so the first touchmove
	// can come after the 300 ms rest, already far up. That is a swipe, not a long-press; a late first move that has barely moved still is one.
	await typeIn('held back'); m = stub.calls.length;
	{ const [x, y] = await centre('#input'); let T = Date.now() / 1000;
		await touch('touchStart', x, y, T); await sleep(16); await touch('touchMove', x, y - 40, (T += 0.35)); await sleep(16); await touch('touchMove', x, y - 48, (T += 0.016)); await sleep(16);
		await touch('touchEnd', 0, 0, (T += 0.004)); await sleep(250); }
	check('a first move held back past 300 ms but already 40 px up sends', posts(m).length === 1, String(posts(m).length));
	const raw = async (moves, endAfter = 0.004) => { const [x, y] = await centre('#input'); let T = Date.now() / 1000; await touch('touchStart', x, y, T);
		for (const [dt, dx, dy] of moves) { await sleep(16); await touch('touchMove', x + dx, y + dy, (T += dt)); } await sleep(16); await touch('touchEnd', 0, 0, (T += endAfter)); await sleep(250); };
	await typeIn('short held flick'); m = stub.calls.length;
	await raw([[0.2, 0, -28]], 0.01); // held back 200 ms (under the rest), 28 px, lifted at once: under the 32 px line, so only a flick sends it
	check('a held-back first move of 28 px lifted at once sends (the flick is timed from that move)', posts(m).length === 1, String(posts(m).length));
	await typeIn('not yet');
	await none('a late first move only 20 px away is still a long-press', async () => raw([[0.35, 0, -20], [0.016, 0, -40], [0.016, 0, -60]]));
	await none('a late first move more sideways than up sends nothing', async () => raw([[0.35, -40, -30], [0.016, -50, -40]]));
	await none('just past 1:1 sideways (60 up, 70 across) sends nothing', async () => stroke(await centre('#input'), -70, -60));
	await typeIn('thumb arc'); m = stub.calls.length;
	await stroke(await centre('#input'), 60, -78);
	check('a thumb\'s arc (78 px up, 60 px sideways) sends', posts(m).length === 1, String(posts(m).length));
	await typeIn('not yet');
	await none('a mostly sideways stroke (44 px up, 100 px sideways) sends nothing', async () => stroke(await centre('#input'), -100, -44));
	await none('a quick flick of 12 px (under 16) sends nothing', async () => stroke(await centre('#input'), 0, -12, { step: 12, ms: 8 }));
	await none('dragged past the line and back sends nothing', async () => stroke(await centre('#input'), 0, -90, { back: 60 }));
	await none('a sideways stroke sends nothing', async () => stroke(await centre('#input'), -90, -40)); // leftward: a rightward one anywhere opens the sidebar
	check('no sidebar or files pane opened', await page.evaluate(() => !document.getElementById('app').classList.contains('drawer-open') && !document.querySelector('.viewer:not([hidden])')));
	await none('a long-press then a swipe sends nothing', async () => stroke(await centre('#input'), 0, -90, { rest: 450 }));
	await page.evaluate(() => document.getElementById('input').setSelectionRange(0, 3));
	await none('with text selected it sends nothing', async () => stroke(await centre('#input'), 0, -90));
	await typeIn('keyboard down'); await page.evaluate(() => document.getElementById('input').blur());
	await none('with the keyboard down (box not focused) it sends nothing', async () => stroke(await centre('#input'), 0, -90));
	await typeIn('/co');
	check('the slash list is open for /co', await waitFor(() => page.evaluate(() => !document.getElementById('slash').hidden), { timeout: 2000 }));
	await none('with the slash list open it sends nothing', async () => stroke(await centre('#input'), 0, -90));
	await page.keyboard.press('Escape');

	// 4. a long draft: scrolls first, sends once at its bottom
	await typeIn(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
	const scroll = await page.evaluate(() => { const i = document.getElementById('input'); i.scrollTop = 0; return { sh: i.scrollHeight, ch: i.clientHeight }; });
	check('the long draft scrolls in its box', scroll.sh > scroll.ch + 20, JSON.stringify(scroll));
	await none('a long draft not at its bottom: the swipe scrolls it, sends nothing', async () => stroke(await centre('#input'), 0, -90));
	await page.evaluate(() => { const i = document.getElementById('input'); i.scrollTop = i.scrollHeight; });
	m = stub.calls.length; await stroke(await centre('#input'), 0, -90);
	check('a long draft at its bottom: the swipe sends it', posts(m).length === 1, String(posts(m).length));

	// 5. empty box: nothing, idle or working; never Stop
	await typeIn('');
	await none('an empty box: a swipe does nothing', async () => stroke(await centre('#input'), 0, -90));
	await stub.push(EVENTS, { t: 'status', status: { ...status, state: 'running' } });
	check('while Claude works the empty box\'s button is Stop', await waitFor(() => page.evaluate(() => document.getElementById('send').dataset.mode === 'stop'), { timeout: 2000 }));
	m = stub.calls.length;
	await stroke(await centre('#send'), 0, -90);
	check('working, empty box: a swipe from ■ neither sends nor stops', posts(m).length === 0 && posts(m, '/interrupt').length === 0, JSON.stringify(stub.calls.slice(m).map((x) => x.path)));
	// working, with text: the swipe from ↑ sends now, and no click follows on the (now Stop) button
	await typeIn('mid turn'); m = stub.calls.length;
	await stroke(await centre('#send'), 0, -90); await sleep(300);
	check('working, with text: a swipe from ↑ sends it', posts(m).length === 1 && JSON.parse(posts(m)[0].body).when === 'now', JSON.stringify(posts(m).map((x) => x.body)));
	check('and does not stop Claude after', posts(m, '/interrupt').length === 0);
	// a click on ↑ right after a stroke (the one iOS may synthesise) is swallowed; a click elsewhere on the bar is not
	await typeIn(''); m = stub.calls.length;
	await typeIn('x'); await stroke(await centre('#send'), 0, -90); // sends, box empty, ↑ is Stop again
	const late = await page.evaluate(() => { let got = 0; const f = () => got++; document.getElementById('attach').addEventListener('click', f); document.getElementById('send').click(); document.getElementById('attach').click(); document.getElementById('attach').removeEventListener('click', f); return got; });
	await sleep(100);
	check('a click on ■ just after a swipe-send is swallowed (no stop)', posts(m, '/interrupt').length === 0, JSON.stringify(stub.calls.slice(m).map((x) => x.path)));
	check('a click on ＋ just after it still goes through', late === 1, String(late));
	await page.keyboard.press('Escape').catch(() => {}); await sleep(450);
	// a cancelled touch (iOS: a call, a system gesture) sends nothing, even past the line
	await typeIn('cancelled'); m = stub.calls.length;
	{ const [x, y] = await centre('#input'); await touch('touchStart', x, y); for (let k = 1; k <= 15; k++) { await touch('touchMove', x, y - 6 * k); await sleep(16); }
		const lit = (await sendBtn()).armed; await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }); await sleep(250);
		check('a cancelled touch past the line sends nothing', lit && posts(m).length === 0 && (await val()) === 'cancelled' && (await sendBtn()).t === '', `lit ${lit}, posts ${posts(m).length}`); }
	// a tap still works as before
	await typeIn('tapped'); m = stub.calls.length;
	await page.locator('#send').tap(); await sleep(200);
	check('a plain tap on ↑ still sends', posts(m).length === 1, String(posts(m).length));

	// 6. the Quick thought sheet and the board's capture box (merged from thought-swipe-stub.mjs)
	const tposts = (from, path) => stub.calls.slice(from).filter((x) => x.method === 'POST' && x.path === path);
	const openThought = async () => { await page.evaluate(() => { location.hash = '#/quick-thought'; }); await page.waitForSelector('#sheet textarea.thought', { timeout: 5000 }); };
	await page.evaluate(() => { location.hash = '#/'; }); await page.waitForSelector('#input'); await sleep(800);
	await openThought();
	const h1 = await page.evaluate(() => { const t = document.querySelector('#sheet textarea.thought'); return { h: t.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(t).lineHeight), rows: t.rows }; });
	check('the Quick thought box starts one line tall', h1.rows === 1 && h1.h < h1.lh * 2 + 16, JSON.stringify(h1));
	await page.fill('#sheet textarea.thought', 'a\nb\nc\nd');
	await page.evaluate(() => document.querySelector('#sheet textarea.thought').dispatchEvent(new Event('input')));
	const h4 = await page.evaluate(() => document.querySelector('#sheet textarea.thought').getBoundingClientRect().height);
	check('and grows with the text', h4 > h1.h + 20, `${h1.h} -> ${h4}`);
	await page.fill('#sheet textarea.thought', 'swiped thought');
	await page.evaluate(() => { const t = document.querySelector('#sheet textarea.thought'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.dispatchEvent(new Event('input')); });
	m = stub.calls.length;
	await stroke(await centre('#sheet textarea.thought'), 0, -20, { ms: 40 }); // slow on purpose and under the 32 px line: a quick 20 px flick sends since 2026-11-30 (checked on the chat's box above); thought-swipe-stub's untimed stroke was slow by accident
	check('a short swipe up sends nothing', tposts(m, '/api/concierge/thought').length === 0);
	await stroke(await centre('#sheet textarea.thought'), 0, -90, { rest: 400 });
	check('a swipe after a long rest sends nothing', tposts(m, '/api/concierge/thought').length === 0);
	await stroke(await centre('#sheet textarea.thought'), 0, -90);
	const tp = tposts(m, '/api/concierge/thought');
	check('a swipe up on the sheet box sends the thought', tp.length === 1 && JSON.parse(tp[0].body).text === 'swiped thought', JSON.stringify(tp.map((x) => x.body)));
	check('and the sheet closes', await waitFor(() => page.evaluate(() => document.getElementById('sheet').hidden || !document.querySelector('#sheet .thoughtsheet')), { timeout: 2000 }));
	await openThought();
	m = stub.calls.length; await stroke(await centre('#sheet textarea.thought'), 0, -90);
	check('an empty Quick thought box: a swipe does nothing', tposts(m, '/api/concierge/thought').length === 0);
	await page.keyboard.press('Escape'); await sleep(450);
	await page.goto(stub.url('#/board')); await page.waitForSelector('#bd-input', { state: 'visible' });
	await page.evaluate(() => { const i = document.getElementById('bd-input'); i.focus(); i.value = 'board swipe'; i.dispatchEvent(new Event('input')); });
	m = stub.calls.length;
	await stroke(await centre('#bd-input'), 0, -90);
	const bp = tposts(m, '/api/board');
	check('a swipe up on the board box sends it', bp.length === 1 && JSON.parse(bp[0].body).text === 'board swipe', JSON.stringify(bp.map((x) => x.body)));
	errors = stub.errors;
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
