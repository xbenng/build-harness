// A files-pane pull (or a sidebar drag) cut short always settles open or closed (Ben, 2026-12-23: "sometimes file explorer swipe pane
// gets stuck"), no server: node test/pull-interrupt-stub.mjs
// While a finger holds the pane half out, the stroke is interrupted: the system cancels the touch (touchcancel), the lift is lost and
// the next touch starts (a one-finger touchstart with the stroke still on), the window loses focus, or the viewer closes under it
// (Ctrl+E). After each, the pane is open or closed with no drag state left: no .vpulling / .vsettle, no inline transform, no #app.vpull,
// and the next open shows it whole. The same when the line under the finger is redrawn mid-pull (its touch events stop bubbling). On an iPad in portrait (834 x 1194, the phone layout: app.js's swipe) and landscape (1194 x 834,
// the wide layout: js/viewer-split.js initWideFilesSwipe). The phone drawer's drag with a lost lift is not left half drawn either.
import { launch, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const ID = 'aaaaaaaa-1d1d-4333-8444-00000000000b', CWD = '/tmp/fpint';
const NAMES = ['notes.md', 'plan.txt', 'data.csv'];
const REPLY = 'Notes: ' + NAMES.map((n) => `[${n}](${n})`).join(', ') + '.\n\n' + Array.from({ length: 10 }, (_, i) => `Paragraph ${i + 1}, long enough to fill the line and give the finger something to land on.`).join('\n\n');
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Pull', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fpint', title: 'Pull', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'fpint', kind: 'dir', entries: NAMES.map((name) => ({ name, dir: false, size: 9 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fpint', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };

// the pane's state once things have had time to settle
const state = (page) => page.evaluate(() => { const v = document.getElementById('viewer'); return { open: Boolean(v && !v.hidden), drag: v ? [...v.classList].filter((c) => /^(vpulling|vsettle)$/.test(c)) : [], tf: v?.style.transform || '', vpull: document.getElementById('app').classList.contains('vpull') }; });
const clean = (s) => s.drag.length === 0 && !s.tf && !s.vpull;
const browser = await launch();
try {
	for (const [name, vp, mobile] of [['portrait', { width: 834, height: 1194 }, true], ['landscape', { width: 1194, height: 834 }, false]]) {
		const c = await browser.newContext({ serviceWorkers: 'block', viewport: vp, screen: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: mobile });
		await c.addInitScript(() => { try { localStorage.setItem('viewer-split', '0'); } catch {} }); // the pane, not the split shade: the same pull either way
		const page = await c.newPage(); const cdp = await c.newCDPSession(page);
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === NAMES.length));
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(400);
		const log = await page.locator('#log').boundingBox(), y = Math.round(log.y + 200), x0 = Math.round(log.x + log.width - 40);
		const T = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
		// a finger down on the chat, moved left by `by` px, still down
		const hold = async (by) => { await T('touchStart', [x0, y]); for (let i = 1; i <= 16; i++) { await T('touchMove', [x0 - (by * i) / 16, y]); await sleep(16); } await sleep(80); };
		const shut = async () => { if ((await state(page)).open) { await page.keyboard.press('Control+e'); await waitFor(async () => !(await state(page)).open, { timeout: 2000 }).catch(() => {}); } await sleep(300); };
		const mid = async () => page.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.classList.contains('vpulling') && v.style.transform); });

		await hold(400); check(`${name}: held mid-pull, the pane is out under the finger`, await mid());
		await T('touchCancel'); await sleep(500); let s = await state(page);
		check(`${name}: the system cancels the touch past the open line: the pane settles open, nothing left`, s.open && clean(s), JSON.stringify(s));
		await shut();

		await hold(60); await T('touchCancel'); await sleep(500); s = await state(page);
		check(`${name}: cancelled a short way in: it settles closed, nothing left`, !s.open && clean(s), JSON.stringify(s));
		await shut();

		// the lift is lost: the next one-finger touchstart arrives with the stroke still on (a synthetic one: CDP has one touch sequence)
		await hold(400);
		await page.evaluate(([x, yy]) => { const t = document.elementFromPoint(x, yy) || document.body; t.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [new Touch({ identifier: 77, target: t, clientX: x, clientY: yy })], changedTouches: [new Touch({ identifier: 77, target: t, clientX: x, clientY: yy })] })); }, [200, y]);
		await sleep(500); s = await state(page);
		check(`${name}: a lost lift (the next touch starts with the stroke still on): the pane settles, nothing left`, s.open && clean(s), JSON.stringify(s));
		await T('touchEnd'); await sleep(200); await shut();

		await hold(400); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await sleep(500); s = await state(page);
		check(`${name}: the window loses focus mid-pull (app switch, Stage Manager): the pane settles, nothing left`, s.open && clean(s), JSON.stringify(s));
		await T('touchEnd'); await sleep(200); await shut();

		await hold(400); await page.keyboard.press('Control+e'); await sleep(300); await T('touchEnd'); await sleep(400); s = await state(page);
		check(`${name}: the viewer closed under the finger: closed, nothing left on it`, !s.open && clean(s), JSON.stringify(s));
		await page.keyboard.press('Control+e'); await waitFor(async () => (await state(page)).open, { timeout: 2000 }).catch(() => {}); await sleep(400); s = await state(page);
		const whole = await page.evaluate(() => { const r = document.getElementById('viewer').getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= 0 && r.width > 200; });
		check(`${name}: opened again, the pane is whole (no leftover position)`, s.open && clean(s) && whole, JSON.stringify(s));
		await shut();

		await hold(400); await T('touchEnd'); await sleep(500); s = await state(page);
		check(`${name}: after all that a plain pull still opens it`, s.open && clean(s), JSON.stringify(s));
		await shut();

		// the line under the finger is redrawn mid-pull (a streamed reply is replaced every 70 ms): the touch's later events go to the old,
		// detached element and no longer bubble to the document (Ben, 12-23: "still sometimes gets stuck on swipe"). Synthetic touches,
		// dispatched on that element as iOS does; past the open line it opens, and nothing is left on it
		const pulled = await page.evaluate(async ([x, yy]) => {
			const t = document.elementFromPoint(x, yy); if (!t || !t.closest('#log')) return 'not on the chat: ' + (t?.className || t?.tagName);
			const fire = (type, px) => { const tt = new Touch({ identifier: 9, target: t, clientX: px, clientY: yy }); t.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [tt], targetTouches: type === 'touchend' ? [] : [tt], changedTouches: [tt] })); };
			fire('touchstart', x);
			for (let i = 1; i <= 40; i++) { fire('touchmove', x - i * 10); if (i === 12) t.replaceWith(t.cloneNode(true)); await new Promise((r) => setTimeout(r, 16)); }
			fire('touchend', x - 400); return t.isConnected ? 'still on the page' : 'ok';
		}, [x0, y]);
		await sleep(600); s = await state(page);
		check(`${name}: the touched line redrawn mid-pull: the pane still follows and settles open, nothing left`, pulled === 'ok' && s.open && clean(s), `${pulled} ${JSON.stringify(s)}`);
		await shut();

		if (name === 'portrait') { // the phone drawer: a drag from the left edge whose lift is lost is not left half drawn
			await T('touchStart', [6, y]); for (let i = 1; i <= 12; i++) { await T('touchMove', [6 + i * 12, y]); await sleep(16); } await sleep(80);
			const half = await page.evaluate(() => document.getElementById('drawer').style.transform);
			await page.evaluate(([x, yy]) => { const t = document.elementFromPoint(x, yy) || document.body; t.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [new Touch({ identifier: 78, target: t, clientX: x, clientY: yy })], changedTouches: [new Touch({ identifier: 78, target: t, clientX: x, clientY: yy })] })); }, [500, y]);
			await sleep(400); const d = await page.evaluate(() => ({ tf: document.getElementById('drawer').style.transform, drag: document.getElementById('drawer').classList.contains('dragging') }));
			check('portrait: a sidebar drag whose lift is lost is not left half drawn', Boolean(half) && !d.tf && !d.drag, JSON.stringify({ half, ...d }));
			await T('touchEnd'); await sleep(300);
		}
		check(`${name}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
