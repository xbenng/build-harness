// Stubbed-page check of the in-app toast cards (js/notices.js + js/swipe-away.js; Ben, 2026-12-04), no server: node test/notice-swipe-stub.mjs
// A notice for another chat arrives on the feed. Desktop (mouse): it wears that chat's identicon colour; a short drag springs back; a long
// drag right, left or down removes it (sliding off that way) without opening the chat; an upward drag leaves it; a tap still opens the
// chat; the X still closes; a two-finger trackpad swipe (wheel deltaX either way, or fingers down) removes it, a mouse wheel does not;
// a mouse drag in the transcript still selects text. Phone (touch through CDP): a swipe right, left or down removes it, an upward move
// does not. Reduce Motion: a swipe still removes it, at once, without flying off. (Ben, 2026-12-18: "toasts should be able to swiped down
// and both left / right".)
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', title: 'Smoke chat', since: null, activity: null, account: 'personal', meeting: false };
const row = (id, title) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'build', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const NOTICE = { t: 'notice', items: [{ sid: B, kind: 'ask', title: 'Other chat', body: 'Needs you: Red or blue?', url: `/#/s/${B}` }] };

const browser = await launch();
try {
	await Promise.all([['desktop', 'no-preference'], ['phone', 'no-preference'], ['desktop', 'reduce']].map(async ([kind, motion]) => {
		const tag = motion === 'reduce' ? `${kind} (reduce motion)` : kind;
		const context = await ctx(browser, kind, { serviceWorkers: 'block', reducedMotion: motion });
		const page = await context.newPage();
		page.on('pageerror', (e) => console.log(`PAGEERROR ${tag} ${(e.stack || e.message).split('\n').slice(0, 4).join(' / ')}`));
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => (/scope=archive/.test(r.url) ? { sessions: [] } : { sessions: [row(A, 'Smoke chat'), row(B, 'Other chat')] }),
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				[`/api/sessions/${B}`]: { status: { ...status, id: B, title: 'Other chat' } }, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/push/state': { devices: [], settings: { level: 'asks' } }, 'GET /api/projects': { projects: [{ name: 'smoke', path: '/tmp/smoke' }] },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u0', text: 'first message with some words to select' }, { t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: 'a reply with several more words in it' }] }, { t: 'caughtup' }], [`/api/sessions/${B}/events`]: [{ ...HELLO, status: { ...status, id: B } }, { t: 'caughtup' }] },
		});
		const card = page.locator(`#notices .notice[data-sid="${B}"]`);
		const count = () => card.count();
		// the card's transform read now, or `none` when it is gone (a locator would wait 30 s for a card that has left)
		const tf = (none) => page.evaluate(([sel, none]) => { const el = document.querySelector(sel); return el ? el.style.transform : none; }, [`#notices .notice[data-sid="${B}"]`, none]);
		const home = async () => { if (!page.url().endsWith(`#/s/${A}`)) await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#log .user').count().then((c) => c >= 1)); await sleep(300); };
		const show = async () => { await card.evaluateAll((els) => els.forEach((e) => e.remove())); stub.push('/api/feed', NOTICE); const ok = await waitFor(() => count().then((n) => n === 1), { timeout: 3000 }); await sleep(250); return ok; };
		const box = () => card.boundingBox();
		const gone = (ms = 1500) => waitFor(() => count().then((n) => n === 0), { timeout: ms });
		const onA = () => page.url().endsWith(`#/s/${A}`);
		await home();

		if (kind === 'desktop' && motion !== 'reduce') {
			check(`${tag}: a notice for another chat shows`, await show());
			// the chat's colour
			const col = await page.evaluate(async (id) => (await import('/js/marks.js')).identColor(id), B);
			const st = await card.evaluate((el) => { const cs = getComputedStyle(el); return { nc: el.style.getPropertyValue('--nc'), left: getComputedStyle(el, '::before').backgroundColor, /* the kind's bar is a straight ::before since 2026-12-10 (design guide §9) */ bg: cs.backgroundColor, kind: getComputedStyle(el.querySelector('.nkind')).color, surface: getComputedStyle(document.documentElement).getPropertyValue('--surface') }; });
			const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
			check(`${tag}: the card wears its chat's identicon colour`, st.nc === col && st.left === rgb(col) && st.kind !== st.left, JSON.stringify({ col, ...st }));
			check(`${tag}: its background is a wash of that colour, not the plain surface`, st.bg !== 'rgba(0, 0, 0, 0)' && !/^rgb\(255, 255, 255\)$/.test(st.bg), st.bg);
			// a short drag springs back
			let b = await box();
			await page.mouse.move(b.x + 60, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + 80, b.y + b.height / 2, { steps: 4 }); await page.mouse.move(b.x + 110, b.y + b.height / 2, { steps: 4 });
			await sleep(150); const mid = await card.evaluate((el) => el.style.transform);
			await page.mouse.up(); await sleep(400); // held still first: not a flick
			check(`${tag}: the card follows a mouse drag`, /^translate\((4\d|50)px, 0px\)$/.test(mid), mid);
			check(`${tag}: a short drag springs back and opens nothing`, (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '' && onA(), page.url());
			// an upward drag leaves it; a short drag down springs back
			b = await box();
			await page.mouse.move(b.x + 60, b.y + b.height - 6); await page.mouse.down(); await page.mouse.move(b.x + 62, b.y - 70, { steps: 6 }); await page.mouse.up(); await sleep(300);
			check(`${tag}: an upward drag does not dismiss`, (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '' && onA(), page.url());
			await page.mouse.move(b.x + 60, b.y + 10); await page.mouse.down(); await page.mouse.move(b.x + 61, b.y + 34, { steps: 6 }); await sleep(150);
			const dmid = await card.evaluate((el) => el.style.transform); await page.mouse.up(); await sleep(400);
			check(`${tag}: a short drag down follows the pointer down, then springs back`, /^translate\(0px, 2\dpx\)$/.test(dmid) && (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '' && onA(), dmid);
			// long drags left, down and right remove it, sliding off that way, without opening the chat
			const offWay = async (x0, y0, x1, y1, re, name) => {
				await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 12 }); await page.mouse.up();
				const t = await tf('');
				check(`${tag}: a long mouse drag ${name} slides it off ${name}`, re.test(t), t);
				check(`${tag}: ...and removes it`, await gone()); await sleep(100);
				check(`${tag}: ...without opening the chat`, onA(), page.url());
			};
			await offWay(b.x + 300, b.y + b.height / 2, b.x + 20, b.y + b.height / 2, /^translate\(-\d{3}px, 0px\)$/, 'left');
			await show(); b = await box();
			await offWay(b.x + 100, b.y + 10, b.x + 104, b.y + 150, /^translate\(0px, \d{3}(\.\d+)?px\)$/, 'down');
			await show(); b = await box();
			await offWay(b.x + 40, b.y + b.height / 2, b.x + 300, b.y + b.height / 2, /^translate\(\d{3}px, 0px\)$/, 'right');
			await sleep(100); check(`${tag}: each swipe away told build (3 dismissals)`, stub.calls.filter((c) => c.method === 'POST' && c.path === '/api/push/dismiss').length === 3, String(stub.calls.filter((c) => c.path === '/api/push/dismiss').length));
			// a tap still opens the chat
			await show(); await card.locator('.nmain').click(); await sleep(400);
			check(`${tag}: a tap still opens the chat`, page.url().endsWith(`#/s/${B}`) && (await count()) === 0, page.url());
			await page.goto(stub.url(`#/s/${A}`)); await home();
			// the X still closes it, and tells build, which clears it everywhere else (Ben, 2026-12-21: "Dismissing a notification should dismiss it everywhere else")
			const dismissals = () => stub.calls.filter((c) => c.method === 'POST' && c.path === '/api/push/dismiss').map((c) => JSON.parse(c.body || '{}').sid);
			const d0 = dismissals().length;
			await show(); await card.locator('.nclose').click();
			check(`${tag}: the X still closes it`, await gone(500) && onA());
			await sleep(100); check(`${tag}: ...and tells build it was dismissed`, dismissals().length === d0 + 1 && dismissals().at(-1) === B, JSON.stringify(dismissals()));
			// dismissed on another page or device: build's notice-gone takes it off this page too; another chat's leaves it
			await show(); stub.push('/api/feed', { t: 'notice-gone', sid: A }); await sleep(200);
			check(`${tag}: another chat's dismissal leaves it`, (await count()) === 1);
			const d1 = dismissals().length; stub.push('/api/feed', { t: 'notice-gone', sid: B });
			check(`${tag}: dismissed elsewhere, it goes from this page`, await gone(1000));
			check(`${tag}: ...without this page reporting a dismissal of its own`, dismissals().length === d1, JSON.stringify(dismissals()));
			// a two-finger trackpad swipe: wheel deltaX (fingers right = negative deltaX with natural scrolling)
			await show(); b = await box(); await page.mouse.move(b.x + 100, b.y + b.height / 2);
			for (let i = 0; i < 4; i++) { await page.mouse.wheel(-25, 0); await sleep(16); }
			await sleep(60);
			const wmid = await tf('gone');
			await sleep(400);
			check(`${tag}: a small trackpad swipe moves it and springs back`, /^translate\(/.test(wmid) && (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '', wmid);
			for (let i = 0; i < 12; i++) { await page.mouse.wheel(-30, 0); await sleep(16); }
			check(`${tag}: a long trackpad swipe right removes it`, await gone());
			check(`${tag}: ...and the page did not navigate`, onA(), page.url());
			// trackpad: fingers left (deltaX > 0) and fingers down (deltaY < 0) remove it too
			await show(); b = await box(); await page.mouse.move(b.x + b.width - 40, b.y + b.height / 2);
			for (let i = 0; i < 12; i++) { await page.mouse.wheel(30, 0); await sleep(16); }
			check(`${tag}: a long trackpad swipe left removes it`, await gone() && onA(), page.url());
			await show(); b = await box(); await page.mouse.move(b.x + 100, b.y + 10);
			for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -12); await sleep(16); }
			await sleep(40); const wdown = await tf('gone');
			for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, -12); await sleep(16); }
			check(`${tag}: a trackpad swipe down moves it down`, /^translate\(0px, \d+px\)$/.test(wdown), wdown);
			check(`${tag}: ...and removes it`, await gone() && onA(), page.url());
			// a mouse wheel (big steps) is never a swipe, either way; nor is scrolling the other way (fingers up)
			await show(); b = await box(); await page.mouse.move(b.x + 100, b.y + b.height / 2);
			await page.mouse.wheel(0, 120); await sleep(300); await page.mouse.wheel(0, -120); await sleep(300);
			for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 15); await sleep(16); } await sleep(300);
			check(`${tag}: a mouse wheel or an upward trackpad scroll does not move it`, (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '');
			// text selection elsewhere still works with a toast up
			const u = await page.locator('#log .user').first().boundingBox();
			await page.mouse.move(u.x + 4, u.y + u.height / 2); await page.mouse.down(); await page.mouse.move(u.x + u.width - 4, u.y + u.height / 2, { steps: 8 }); await page.mouse.up();
			const sel = await page.evaluate(() => String(getSelection()));
			check(`${tag}: a mouse drag in the transcript still selects text`, sel.trim().length > 5, JSON.stringify(sel));
		}

		if (kind === 'phone') {
			const cdp = await context.newCDPSession(page);
			const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
			const drag = async (x0, y0, x1, y1, n = 10) => { await touch('touchStart', x0, y0); for (let i = 1; i <= n; i++) { await touch('touchMove', x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n); await sleep(12); } await touch('touchEnd'); };
			check(`${tag}: a notice for another chat shows`, await show());
			let b = await box();
			await drag(b.x + 40, b.y + b.height - 6, b.x + 46, b.y - 100); await sleep(300);
			check(`${tag}: an upward touch move does not dismiss`, (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '');
			await touch('touchStart', b.x + 40, b.y + b.height / 2); for (let i = 1; i <= 4; i++) { await touch('touchMove', b.x + 40 + i * 10, b.y + b.height / 2); await sleep(12); } await sleep(150); await touch('touchEnd'); await sleep(400); // held still: not a flick
			check(`${tag}: a short swipe springs back`, (await count()) === 1 && (await card.evaluate((el) => el.style.transform)) === '' && onA());
			await drag(b.x + 30, b.y + b.height / 2, b.x + 330, b.y + b.height / 2);
			check(`${tag}: a swipe right removes it`, await gone());
			check(`${tag}: ...without opening the chat`, onA(), page.url());
			await show(); b = await box();
			await drag(b.x + b.width - 30, b.y + b.height / 2, b.x + b.width - 330, b.y + b.height / 2);
			check(`${tag}: a swipe left removes it`, await gone() && onA(), page.url());
			await show(); b = await box();
			await drag(b.x + 100, b.y + 10, b.x + 104, b.y + 160);
			check(`${tag}: a swipe down removes it`, await gone() && onA(), page.url());
			await show(); b = await box();
			await touch('touchStart', b.x + 60, b.y + b.height / 2); await touch('touchEnd'); await sleep(400);
			check(`${tag}: a tap still opens the chat`, page.url().endsWith(`#/s/${B}`), page.url());
		}

		if (motion === 'reduce') {
			check(`${tag}: a notice shows`, await show());
			const b = await box();
			await page.mouse.move(b.x + 40, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + 300, b.y + b.height / 2, { steps: 12 }); await page.mouse.up();
			const t = await tf(null);
			check(`${tag}: released, it goes at once without flying off`, t === null || !/translate\((3[5-9]\d|4\d\d)px/.test(t), String(t));
			check(`${tag}: ...and is removed`, await gone(150) && onA());
		}
		if (stub.errors.length) check(`${tag}: no page errors`, false, stub.errors.slice(0, 3).join(' | '));
		await context.close();
	}));
} finally { await browser.close(); }
summary();
