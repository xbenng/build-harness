// Stubbed-page check of the effort slider in the chat's model sheet (js/chat-sheets.js), with real touch input (CDP Input.dispatchTouchEvent,
// so the browser scrolls natively and fires pointercancel itself). Audit finding DPGE-1 (2026-12-23): a scroll or a swipe down that began on
// the slider set the effort under the finger on lift, and a failed save left the knob on the unsaved stop.
//   phone:   a scroll that starts on the slider scrolls the sheet and saves nothing; a pull down from it at the top closes the sheet and saves
//            nothing, also after scrolling first in the same stroke; a sideways drag saves the stop it ends on, also when the finger first drifts down a pixel or two; a tap saves that stop;
//            a failed save puts the knob back on the saved stop.
//   desktop: a mouse drag and a click save; a mostly vertical mouse drag still drags (a mouse cannot scroll by dragging); ←→ stay pending.
// node test/effort-slider-stub.mjs
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaeff';
const now = Date.now();
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }, { value: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, { value: 'haiku', name: 'Haiku', noEffort: true }];
const status = { id: A, cwd: '/tmp/effstub', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-opus-4-1', chosen: 'opus', effort: 'default', mode: 'bypassPermissions', context: null, title: 'Effort chat', account: 'personal', pins: [] };
const row = { id: A, cwd: '/tmp/effstub', account: 'personal', project: 'effstub', title: 'Effort chat', firstPrompt: 'Effort chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'effstub', models: MODELS };

const browser = await launch();
async function setup(kind) {
	const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
	const errs = []; page.on('pageerror', (e) => errs.push(process.env.STACK ? e.stack : e.message));
	const patches = []; let failNext = false;
	const stub = await installStub(page, {
		api: {
			[`PATCH /api/sessions/${A}`]: (r) => { const b = JSON.parse(r.body || '{}'); if (failNext) { failNext = false; return { status: 500, body: { error: 'save failed (test)' } }; } patches.push(b); if (b.effort) status.effort = b.effort; return { ok: true }; },
			'GET /api/sessions': { sessions: [row] },
			[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
			[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
			'GET /api/models': { models: MODELS }, 'GET /api/share': { enabled: true, links: [] }, 'GET /api/prompts': { segments: [], kinds: [{ id: 'chat', name: 'Normal chats', segments: [] }] },
			'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/me': { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 }, 'GET /api/auth/state': { hasPasskeys: false, unlocked: true, passkeys: [] }, 'GET /api/push/state': { devices: [] },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
			'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Hello.' }] }, { t: 'caughtup' }] },
	});
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .prose').count().then((n) => n >= 1));
	await sleep(300);
	const cdp = kind === 'phone' ? await page.context().newCDPSession(page) : null;
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	// one finger through the given points, 16 ms per 4 px step (slow enough that a slow start is seen pixel by pixel)
	const stroke = async (pts, step = 4) => {
		await touch('touchStart', ...pts[0]); await sleep(30);
		for (let i = 1; i < pts.length; i++) {
			const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
			for (let k = 1; k <= n; k++) { await touch('touchMove', ax + (bx - ax) * k / n, ay + (by - ay) * k / n); await sleep(16); }
		}
		await sleep(40); await touch('touchEnd'); await sleep(500);
	};
	const open = async () => {
		if (await page.locator('#sheet:not([hidden])').count()) return;
		await page.keyboard.press('Control+m'); await page.waitForSelector('#sheet:not([hidden]) .effslider'); await sleep(400);
	};
	const sheetOpen = () => page.locator('#sheet:not([hidden])').count().then((n) => n > 0);
	const label = () => page.locator('#sheet .efflabels span.on').innerText();
	// the slider's stops on screen, and the sheet's own scroller (the nearest scrolled ancestor of the slider)
	const stops = () => page.locator('#sheet .effstop').evaluateAll((els) => els.map((b) => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
	const scroller = () => page.evaluate(() => { for (let n = document.querySelector('#sheet .effslider'); n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return { top: n.scrollTop, max: n.scrollHeight - n.clientHeight }; return null; });
	const scrollTo = (y) => page.evaluate((y) => { for (let n = document.querySelector('#sheet .effslider'); n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) { n.scrollTop = y; return; } }, y);
	// bring the slider into view near the bottom of the screen, so a scroll stroke upward has room
	const sliderLow = async () => { await page.evaluate(() => document.querySelector('#sheet .effslider').scrollIntoView({ block: 'end' })); await sleep(200); };
	return { page, errs, patches, fail: () => { failNext = true; }, stroke, open, sheetOpen, label, stops, scroller, scrollTo, sliderLow };
}

try {
	// ---------- phone: real touches ----------
	{
		const t = await setup('phone'); const { page } = t;
		await t.open();
		check('phone: the sheet opens on Default effort', (await t.label()) === 'Default', await t.label());
		// 1. a scroll (finger moving up) that starts on the slider
		await t.sliderLow();
		let s = await t.stops(), sc0 = await t.scroller();
		const mid = s[3];
		await t.stroke([mid, [mid[0] + 3, mid[1] - 220]]);
		const sc1 = await t.scroller();
		check('phone: a scroll starting on the slider saves nothing', t.patches.length === 0 && (await t.label()) === 'Default', JSON.stringify(t.patches));
		check('phone: …and scrolls the sheet', Boolean(sc0 && sc1) && sc1.top > sc0.top + 40, `${sc0?.top} -> ${sc1?.top} (max ${sc0?.max})`);
		check('phone: …and the sheet stays open', await t.sheetOpen());
		// 2. a pull down from the slider with the sheet at the top: the sheet closes, the effort is not set
		await t.scrollTo(0); await sleep(200); s = await t.stops();
		const top0 = await t.scroller();
		const far = s.at(-1);
		await t.stroke([far, [far[0] - 2, far[1] + 260]]);
		check('phone: a pull down starting on the slider (sheet at the top) saves nothing', t.patches.length === 0, JSON.stringify(t.patches));
		check('phone: …and closes the sheet', !(await t.sheetOpen()), `scrollTop before ${top0?.top}`);
		// 2b. one stroke from the slider: a scroll down the sheet, back up to the top and on into a pull: the sheet closes, nothing saved
		await t.open(); await t.scrollTo(0); await sleep(200); s = await t.stops();
		await t.stroke([s[2], [s[2][0] + 2, s[2][1] - 120], [s[2][0] + 4, s[2][1] + 260]]);
		check('phone: a scroll from the slider that comes back to the top and pulls on closes the sheet, saving nothing', t.patches.length === 0 && !(await t.sheetOpen()), JSON.stringify(t.patches));
		// 3. a sideways drag from Default to the last stop saves Max
		await t.open(); await t.sliderLow(); s = await t.stops();
		await t.stroke([s[0], s.at(-1)]);
		check('phone: a sideways drag saves the stop it ends on (Max)', t.patches.length === 1 && t.patches[0].effort === 'max' && (await t.label()) === 'Max', JSON.stringify(t.patches));
		check('phone: …and the sheet stays open', await t.sheetOpen());
		// 4. a sideways drag whose first pixels drift down still drags the slider (it is not taken for a pull down)
		await t.scrollTo(0); await sleep(200); s = await t.stops();
		await t.stroke([s.at(-1), [s.at(-1)[0], s.at(-1)[1] + 2], [s[2][0], s[2][1] + 3]], 2);
		check('phone: a sideways drag that drifts down first still saves its stop (Medium)', t.patches.length === 2 && t.patches[1].effort === 'medium' && await t.sheetOpen(), JSON.stringify(t.patches));
		// 5. a tap on a stop saves it
		s = await t.stops();
		await t.stroke([s[1]]);
		check('phone: a tap on Low saves Low', t.patches.length === 3 && t.patches[2].effort === 'low' && (await t.label()) === 'Low', JSON.stringify(t.patches));
		// 6. a failed save puts the knob back
		t.fail(); s = await t.stops();
		await t.stroke([s[3]]); await sleep(300);
		check('phone: a failed save puts the knob back on the saved stop', t.patches.length === 3 && (await t.label()) === 'Low' && (await page.locator('#sheet .effstop.on').count()) === 1 && (await page.locator('#sheet .effstop').nth(1).evaluate((b) => b.classList.contains('on'))), await t.label());
		check('phone: no page errors', !t.errs.length, t.errs.join(' | '));
		await page.context().close();
	}
	// ---------- desktop: mouse and keys ----------
	{
		status.effort = 'default';
		const t = await setup('desktop'); const { page } = t;
		await t.open();
		let s = await t.stops();
		await page.mouse.move(...s[0]); await page.mouse.down(); for (let i = 1; i <= 8; i++) { await page.mouse.move(s[0][0] + (s[3][0] - s[0][0]) * i / 8, s[0][1]); await sleep(16); } await page.mouse.up(); await sleep(400);
		check('desktop: a mouse drag saves the stop it ends on (High)', t.patches.length === 1 && t.patches[0].effort === 'high' && (await t.label()) === 'High', JSON.stringify(t.patches));
		s = await t.stops();
		await page.mouse.click(...s[1]); await sleep(400);
		check('desktop: a click on Low saves Low, once', t.patches.length === 2 && t.patches[1].effort === 'low', JSON.stringify(t.patches));
		await page.locator('#sheet .effslider').focus(); await page.keyboard.press('ArrowRight'); await sleep(150);
		check('desktop: → moves the slider and stays pending', (await t.label()) === 'Medium' && t.patches.length === 2, await t.label());
		await page.keyboard.press('Escape'); await sleep(300);
		check('desktop: no page errors', !t.errs.length, t.errs.join(' | '));
		await page.context().close();
	}
} finally {
	await browser.close();
}
summary();
