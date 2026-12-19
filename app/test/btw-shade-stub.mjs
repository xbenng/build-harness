// Stubbed-page check of the side chat shade (js/btw.js), no server: node test/btw-shade-stub.mjs
// (Ben's task board, 2026-12-18: "sidechat should be a resizable shade from the bottom and hideable. should be able to hide and reopen
// from the file view sidebar"). Desktop: /btw shows the shade at its default share of the chat's height; a mouse drag on the grip makes it
// taller and the share is kept across a reload; ↑ Home End on the focused grip; the header's ⌄ hides it, kept hidden across a reload
// (the chat still remembers its side chat); ⌥⇧B shows and hides it; the files pane's Side chats heading has Show / Hide and marks the
// row on show; dragged down past its floor it hides. Phone: real CDP touches on the grip resize it and a drag down hides it; Show in the
// pane brings it back and closes the pane; with a short window (keyboard up) it leaves room for the message box.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', SIDE = '11111111-2222-4333-8444-cccccccccccc';
const now = Date.now();
const status = (id) => ({ id, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Shade chat', account: 'personal' });
const row = (id, title) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const hello = (id, st = status(id)) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: st, partial: null, project: 'smoke', models: [] });
const stubFor = (page) => installStub(page, {
	api: {
		'GET /api/sessions': { sessions: [row(A, 'Shade chat')] },
		[`/api/sessions/${A}`]: { status: status(A) },
		[`/api/sessions/${A}/older`]: { events: [], older: 0 },
		[`POST /api/sessions/${A}/side`]: { id: SIDE, sideAt: 1 },
		[`GET /api/sessions/${SIDE}/side`]: { parentId: A, question: 'what is the word', from: 3, state: 'idle', mode: 'bypassPermissions' },
		[`GET /api/sessions/${A}/sides`]: { sides: [{ id: SIDE, question: 'what is the word', at: now, last: now, state: 'idle', preview: 'PAPAYA' }] },
		'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
		'/api/accounts': { accounts: ['personal'], default: 'personal' },
		'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
		'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
	},
	streams: { '/api/feed': [{ t: 'version', version: 'test' }],
		[`/api/sessions/${A}/events`]: [hello(A), { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }],
		[`/api/sessions/${SIDE}/events`]: [hello(SIDE, { ...status(SIDE), state: 'idle' }), { t: 'user', uuid: 's1', seq: 3, text: 'what is the word' }, { t: 'assistant', uuid: 's2', seq: 4, blocks: [{ type: 'text', text: 'The word is **PAPAYA**.' }] }, { t: 'caughtup' }] },
});
const geo = (page) => page.evaluate(() => {
	const b = document.getElementById('btw'), c = document.getElementById('chat'), box = document.querySelector('#composer .box'), log = document.getElementById('log');
	const r = b.getBoundingClientRect();
	return { hidden: b.hidden, h: Math.round(r.height), top: Math.round(r.top), chat: c.clientHeight, boxTop: Math.round(box.getBoundingClientRect().top), log: Math.round(log.getBoundingClientRect().height), bottom: Math.round(r.bottom), f: localStorage.getItem('btw-h'), hid: localStorage.getItem('btw-hidden'), open: localStorage.getItem('btw-open') || '' };
});
const near = (a, b, tol = 4) => Math.abs(a - b) <= tol;
const browser = await launch();
let errors = [];
try {
	/* ---------- desktop ---------- */
	{
		const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
		const stub = await stubFor(page);
		await page.goto(stub.url(`#/s/${A}`));
		await page.waitForSelector('#input:not([disabled])');
		check('desktop: no shade at first', (await geo(page)).hidden);
		await page.fill('#input', '/btw what is the word'); await page.focus('#input'); await page.keyboard.press('Enter');
		check('desktop: /btw shows the shade with the answer', await waitFor(async () => /PAPAYA/.test(await page.locator('#btw .btw-body').textContent().catch(() => ''))));
		await sleep(400);
		let g = await geo(page);
		check('desktop: default height is 40% of the chat', near(g.h, Math.round(g.chat * 0.4), 3), JSON.stringify(g));
		check('desktop: the shade sits right above the message box', g.bottom <= g.boxTop && g.boxTop - g.bottom < 40, JSON.stringify(g));
		check('desktop: it has a grip (a separator) on its top edge', await page.locator('#btw > .btw-grip[role="separator"]').count() === 1);
		// a mouse drag on the grip
		const grip = await page.locator('#btw .btw-grip').boundingBox();
		const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
		await page.mouse.move(gx, gy); await page.mouse.down(); for (let k = 1; k <= 10; k++) { await page.mouse.move(gx, gy - 15 * k); await sleep(16); } await page.mouse.up(); await sleep(250);
		const g2 = await geo(page);
		check('desktop: dragging the grip up 150 px makes it 150 px taller', near(g2.h, g.h + 150, 4), `${g.h} -> ${g2.h}`);
		check('desktop: the new share is kept', near(Number(g2.f) * g2.chat, g2.h, 3), g2.f);
		// a drag on the header (not a button) resizes too
		const head = await page.locator('#btw .btw-head small').boundingBox();
		await page.mouse.move(head.x + 4, head.y + 4); await page.mouse.down(); for (let k = 1; k <= 5; k++) { await page.mouse.move(head.x + 4, head.y + 4 + 10 * k); await sleep(16); } await page.mouse.up(); await sleep(250);
		const g3 = await geo(page);
		check('desktop: a drag on the header resizes too', near(g3.h, g2.h - 50, 4), `${g2.h} -> ${g3.h}`);
		await page.reload(); await page.waitForSelector('#input:not([disabled])');
		check('desktop: a reload brings the shade back at the kept height', await waitFor(async () => { const x = await geo(page); return !x.hidden && near(x.h, g3.h, 4); }), JSON.stringify(await geo(page)));
		// keys on the grip
		await page.focus('#btw .btw-grip'); await page.keyboard.press('ArrowUp'); await sleep(200);
		const g4 = await geo(page);
		check('desktop: ↑ on the grip: 24 px taller', near(g4.h, g3.h + 24, 3), `${g3.h} -> ${g4.h}`);
		await page.keyboard.press('End'); await sleep(200);
		const g5 = await geo(page);
		check('desktop: End: as tall as it goes, leaving the box and a strip of chat', near(g5.h, g5.chat - 220, 3) && g5.log >= 60, JSON.stringify(g5));
		await page.keyboard.press('Home'); await sleep(200);
		check('desktop: Home: the floor (120 px)', near((await geo(page)).h, 120, 3));
		await page.keyboard.press('PageUp'); await sleep(200);
		// hide with the header button
		await page.click('#btw .btw-close'); await sleep(400);
		let gh = await geo(page);
		check('desktop: ⌄ hides it', gh.hidden && gh.hid === '1', JSON.stringify(gh));
		check('desktop: the chat still remembers its side chat', gh.open.includes(SIDE));
		await page.reload(); await page.waitForSelector('#input:not([disabled])'); await sleep(800);
		check('desktop: hidden stays hidden across a reload', (await geo(page)).hidden);
		// ⌥⇧B shows and hides
		await page.focus('#input'); await page.keyboard.press('Alt+Shift+KeyB');
		check('desktop: ⌥⇧B shows it again', await waitFor(async () => !(await geo(page)).hidden && /PAPAYA/.test(await page.locator('#btw .btw-body').textContent().catch(() => ''))));
		check('desktop: the focus stays in the message box', await page.evaluate(() => document.activeElement?.id === 'input'));
		await page.keyboard.press('Alt+Shift+KeyB'); await sleep(400);
		check('desktop: ⌥⇧B again hides it', (await geo(page)).hidden);
		check('desktop: ⌥⇧B is in the shortcuts list', await page.evaluate(async () => { const m = await import('/js/shortcuts.js'); return m.shortcutGroups(false).some((g) => g.rows.some((r) => r[2] === 'sidechat')); }));
		// the files pane's Side chats heading
		await page.keyboard.press('Control+e');
		const tog = page.locator('.fsec[data-sec="sides"] .fsidetog');
		check('desktop: the pane\'s Side chats heading has Show', await waitFor(async () => (await tog.count()) === 1 && /Show/.test(await tog.textContent())), await tog.count());
		await tog.click();
		check('desktop: Show brings the shade back', await waitFor(async () => !(await geo(page)).hidden));
		check('desktop: the button turns into Hide and the row says showing', await waitFor(async () => /Hide/.test(await tog.textContent().catch(() => '')) && /showing/.test(await page.locator('.fsec[data-sec="sides"] .fside[aria-current="true"]').textContent().catch(() => ''))));
		check('desktop: the pane stays open beside', await page.locator('.fsec[data-sec="sides"]').isVisible());
		await tog.click();
		check('desktop: Hide in the pane hides it', await waitFor(async () => (await geo(page)).hidden && /Show/.test(await tog.textContent().catch(() => ''))));
		await page.locator('.fsec[data-sec="sides"] .fside').first().click();
		check('desktop: a Side chats row shows it too', await waitFor(async () => !(await geo(page)).hidden && (await geo(page)).hid !== '1'));
		// dragged down past the floor: hidden
		await page.focus('#btw .btw-grip'); await page.keyboard.press('Home'); await sleep(200);
		const gr = await page.locator('#btw .btw-grip').boundingBox();
		await page.mouse.move(gr.x + 40, gr.y + 8); await page.mouse.down(); for (let k = 1; k <= 8; k++) { await page.mouse.move(gr.x + 40, gr.y + 8 + 12 * k); await sleep(16); } await page.mouse.up(); await sleep(400);
		const gd = await geo(page);
		check('desktop: dragged down past its floor it hides, the height kept', gd.hidden && gd.hid === '1' && near(Number(gd.f) * gd.chat, 120, 4), JSON.stringify(gd));
		await page.screenshot({ path: '/tmp/btw-shade-desktop.png' }).catch(() => {});
		errors = errors.concat(stub.errors);
	}
	/* ---------- phone ---------- */
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		await c.addInitScript(([a, s]) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('btw-open', JSON.stringify({ [a]: s })); } }, [A, SIDE]);
		const page = await c.newPage();
		const stub = await stubFor(page);
		const cdp = await c.newCDPSession(page);
		const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
		const stroke = async (x0, y0, x1, y1, n = 12) => { await touch('touchStart', x0, y0); for (let k = 1; k <= n; k++) { await touch('touchMove', x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n); await sleep(16); } await sleep(60); await touch('touchEnd'); await sleep(400); };
		await page.goto(stub.url(`#/s/${A}`));
		await page.waitForSelector('#input:not([disabled])');
		check('phone: a chat that showed a side chat opens with the shade', await waitFor(async () => /PAPAYA/.test(await page.locator('#btw .btw-body').textContent().catch(() => ''))));
		await sleep(400);
		const g = await geo(page);
		check('phone: default 40% of the chat, above the box', near(g.h, Math.round(g.chat * 0.4), 3) && g.bottom <= g.boxTop, JSON.stringify(g));
		const grip = await page.locator('#btw .btw-grip').boundingBox();
		await stroke(grip.x + grip.width / 2, grip.y + 8, grip.x + grip.width / 2, grip.y + 8 - 100);
		const g2 = await geo(page);
		check('phone: a touch drag on the grip makes it taller', near(g2.h, g.h + 100, 6), `${g.h} -> ${g2.h}`);
		check('phone: the drag opened no sidebar or files pane', await page.evaluate(() => !document.body.classList.contains('drawer-open') && !document.querySelector('.viewer:not([hidden])')));
		// a short window (the keyboard up): the shade gives the box room
		await page.setViewportSize({ width: 390, height: 460 }); await sleep(400);
		const gk = await geo(page);
		check('phone: a short window: the shade shrinks to leave the box and a strip of chat', gk.h <= Math.max(120, gk.chat - 220) + 2 && gk.bottom <= gk.boxTop, JSON.stringify(gk));
		await page.setViewportSize({ width: 390, height: 844 }); await sleep(400);
		check('phone: back to full height, the kept share again', near((await geo(page)).h, g2.h, 6), JSON.stringify(await geo(page)));
		// drag down to hide
		const gr = await page.locator('#btw .btw-grip').boundingBox();
		await stroke(gr.x + gr.width / 2, gr.y + 8, gr.x + gr.width / 2, gr.y + 8 + 500, 16);
		check('phone: a drag down past its floor hides it', (await geo(page)).hidden && (await geo(page)).hid === '1', JSON.stringify(await geo(page)));
		// Show from the files pane
		await page.evaluate(() => document.getElementById('files').click()); // on a phone the header's button sits in the chat sheet
		const tog = page.locator('.fsec[data-sec="sides"] .fsidetog');
		check('phone: the files pane has Show', await waitFor(async () => (await tog.count()) === 1 && /Show/.test(await tog.textContent())));
		const tb = await tog.boundingBox();
		check('phone: Show is a finger-sized target', tb && tb.height >= 28, JSON.stringify(tb));
		await tog.tap();
		check('phone: Show brings it back and the pane closes', await waitFor(async () => !(await geo(page)).hidden && !(await page.locator('.fsec[data-sec="sides"]').isVisible().catch(() => false))));
		check('phone: the header fits the width', await page.evaluate(() => { const b = document.querySelector('#btw .btw-head'); return b && b.scrollWidth <= b.clientWidth + 1 && [...b.querySelectorAll('button')].every((x) => x.getBoundingClientRect().right <= innerWidth); }));
		await sleep(600); await page.screenshot({ path: '/tmp/btw-shade-phone.png' }).catch(() => {});
		errors = errors.concat(stub.errors);
	}
	/* ---------- reduced motion: hide and show at once ---------- */
	{
		const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block', reducedMotion: 'reduce' })).newPage();
		const stub = await stubFor(page);
		await page.goto(stub.url(`#/s/${A}`)); await page.waitForSelector('#input:not([disabled])');
		await page.fill('#input', '/btw what is the word'); await page.focus('#input'); await page.keyboard.press('Enter');
		await waitFor(async () => !(await geo(page)).hidden);
		await page.click('#btw .btw-close');
		check('reduced motion: ⌄ hides it at once', (await geo(page)).hidden);
		errors = errors.concat(stub.errors);
	}
} finally { await browser.close(); }
check('no page errors', !errors.length, errors.join(' | ').slice(0, 400));
summary();
