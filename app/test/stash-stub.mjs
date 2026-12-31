// Stubbed-page check of stashed messages (js/stash.js), no server: node test/stash-stub.mjs
// (Ben, 2026-11-30). Desktop: ⌃S pushes the box's text onto this chat's stack and empties the box, ⌃⇧S pops the newest back (after
// text already in the box), an empty box stashes nothing, the stack survives a reload and is per chat. Chips: one per stashed message,
// newest last; each ↑ sends ITS message (not only the top), a tap on the text puts it back, ✕ removes it with Undo.
// Phone: holding ↑ (real touch over CDP) stashes and sends nothing; a quick tap still sends; a hold on an empty box does nothing.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', Bid = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const now = Date.now();
const status = (id) => ({ id, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Stash chat', account: 'personal' });
const row = (id, title) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const hello = (id) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(id), partial: null, project: 'smoke', models: [] });
const stubFor = (page) => installStub(page, {
	api: {
		'GET /api/sessions': { sessions: [row(A, 'Stash chat'), row(Bid, 'Other chat')] },
		[`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${Bid}`]: { status: status(Bid) },
		[`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${Bid}/older`]: { events: [], older: 0 },
		'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
		'/api/accounts': { accounts: ['personal'], default: 'personal' },
		'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
		[`POST /api/sessions/${A}/messages`]: {}, [`POST /api/sessions/${A}/interrupt`]: {},
		'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
	},
	streams: { '/api/feed': [{ t: 'version', version: 'test' }],
		[`/api/sessions/${A}/events`]: [hello(A), { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }],
		[`/api/sessions/${Bid}/events`]: [hello(Bid), { t: 'user', uuid: 'v1', seq: 1, text: 'other' }, { t: 'caughtup' }] },
});
const B = JSON.stringify;
const browser = await launch();
let errors = [];
try {
	/* ---------- desktop ---------- */
	{
		const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
		const stub = await stubFor(page);
		const posts = (from) => stub.calls.slice(from).filter((x) => x.method === 'POST' && x.path.endsWith('/messages')).map((x) => JSON.parse(x.body).text);
		const val = () => page.evaluate(() => document.getElementById('input').value);
		const chips = () => page.locator('#stash .qitem .stext').allTextContents();
		const typeIn = async (t) => { await page.fill('#input', t); await page.focus('#input'); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input'))); };
		await page.goto(stub.url(`#/s/${A}`));
		await page.waitForSelector('#input:not([disabled])');
		check('desktop: no stash chips at first', (await chips()).length === 0);
		let m = stub.calls.length;
		await typeIn('first idea'); await page.keyboard.press('Control+s');
		check('desktop: ⌃S empties the box', (await val()) === '', await val());
		check('desktop: ⌃S shows a stash chip', B(await chips()) === B(['Stashed: first idea']), B(await chips()));
		check('desktop: ⌃S sends nothing', posts(m).length === 0);
		await typeIn('second\nidea'); await page.keyboard.press('Control+s');
		await typeIn('third idea'); await page.keyboard.press('Control+s');
		check('desktop: three chips, oldest first, lines folded', B(await chips()) === B(['Stashed: first idea', 'Stashed: second idea', 'Stashed: third idea']), B(await chips()));
		// the side chat button has its own picture (a chat with a smaller one beside it), not the one that means "fork this chat"
		const pics = await page.evaluate(async () => { const { ICONS } = await import('/js/icons.js'), path = (html) => { const t = document.createElement('svg'); t.innerHTML = `<svg viewBox="0 0 24 24">${html}</svg>`; return t.firstChild.innerHTML; }; return { shown: [...document.querySelectorAll('#stash .qitem .sside svg')].map((x) => x.innerHTML), side: path(ICONS.sideChat?.body || ''), fork: path(ICONS.fork.body) }; });
		check('desktop: each chip has the side chat button with the side chat icon, not fork', pics.shown.length === 3 && pics.side && pics.shown.every((x) => x === pics.side && x !== pics.fork), B(pics.shown[0]));
		await typeIn(''); await page.keyboard.press('Control+s');
		check('desktop: ⌃S on an empty box stashes nothing', (await chips()).length === 3);
		await page.keyboard.press('Control+Shift+S');
		check('desktop: ⌃⇧S pops the newest into the box', (await val()) === 'third idea' && (await chips()).length === 2, `${await val()} / ${B(await chips())}`);
		await page.keyboard.press('Control+Shift+S');
		check('desktop: ⌃⇧S with text in the box adds after it (nothing lost)', (await val()) === 'third idea\n\nsecond\nidea' && B(await chips()) === B(['Stashed: first idea']), B(await val()));
		await page.keyboard.press('Control+s');
		check('desktop: stashing the combined text', (await chips()).length === 2 && (await val()) === '');
		// the stack is kept across a reload, and per chat
		await page.reload(); await page.waitForSelector('#input:not([disabled])');
		check('desktop: the stash survives a reload', Boolean(await waitFor(() => chips().then((c) => c.length === 2))), B(await chips()));
		await page.goto(stub.url(`#/s/${Bid}`)); await waitFor(() => page.locator('#log .user', { hasText: 'other' }).count().then((n) => n === 1));
		check('desktop: another chat has its own (empty) stash', Boolean(await waitFor(() => chips().then((c) => c.length === 0))), B(await chips()));
		await page.goto(stub.url(`#/s/${A}`)); await page.waitForSelector('#input:not([disabled])');
		await waitFor(() => chips().then((c) => c.length === 2));
		// any chip's ↑ sends that message (here the OLDER one, not the top)
		m = stub.calls.length;
		await page.locator('#stash .qitem').nth(0).locator('.ssend').click(); await waitFor(() => posts(m).length > 0 && chips().then((c) => c.length === 1));
		check('desktop: an older chip\'s ↑ sends that one', B(posts(m)) === B(['first idea']), B(posts(m)));
		check('desktop: and it leaves the stash; the other stays', B(await chips()) === B(['Stashed: third idea second idea']), B(await chips()));
		// ✕ removes, Undo brings it back
		await page.locator('#stash .qitem button[aria-label="Remove from the stash"]').click();
		check('desktop: ✕ removes it', (await chips()).length === 0);
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		check('desktop: Undo brings it back', (await chips()).length === 1);
		// a tap on the text puts it back in the box
		await typeIn(''); await page.locator('#stash .stext').click();
		check('desktop: a tap on its text puts it in the box', (await val()) === 'third idea\n\nsecond\nidea' && (await chips()).length === 0, B(await val()));
		// ⌃S from no particular focus (the box not focused) still works; inside another field it does not
		await page.locator('#log').click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.evaluate(() => document.activeElement?.blur());
		await page.keyboard.press('Control+s');
		check('desktop: ⌃S with nothing focused stashes the box', (await chips()).length === 1 && (await val()) === '');
		await page.evaluate(() => { document.activeElement?.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true, bubbles: true, cancelable: true })); }); // from the page, not the box (the page may have put the focus back in it)
		check('desktop: the shortcut list names ⌃S and ⌃⇧S', Boolean(await waitFor(() => page.locator('#sheet:not([hidden]) .krow', { hasText: /⌃⇧S|Ctrl\+Shift\+S/ }).count().then((n) => n === 1))));
		await page.keyboard.press('Escape');
		errors.push(...stub.errors);
		await page.context().close();
	}
	/* ---------- phone ---------- */
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		const page = await c.newPage();
		const stub = await stubFor(page);
		const cdp = await c.newCDPSession(page);
		const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
		const centre = async (sel) => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
		const posts = (from) => stub.calls.slice(from).filter((x) => x.method === 'POST' && x.path.endsWith('/messages')).map((x) => JSON.parse(x.body).text);
		const val = () => page.evaluate(() => document.getElementById('input').value);
		const chips = () => page.locator('#stash .qitem .stext').allTextContents();
		const typeIn = async (t) => { await page.fill('#input', t); await page.focus('#input'); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input'))); await sleep(80); };
		await page.goto(stub.url(`#/s/${A}`));
		await page.waitForSelector('#input:not([disabled])');
		await typeIn('held words');
		let m = stub.calls.length;
		{ const [x, y] = await centre('#send'); await touch('touchStart', x, y); await waitFor(() => chips().then((c) => c.length === 1)); await touch('touchEnd', x, y); await sleep(300);
			// the click a browser may synthesise after the hold is swallowed
			await page.evaluate(() => document.getElementById('send').click()); await sleep(200); }
		check('phone: holding ↑ stashes the text', B(await chips()) === B(['Stashed: held words']) && (await val()) === '', `${B(await chips())} / ${await val()}`);
		check('phone: and sends nothing', posts(m).length === 0, B(posts(m)));
		check('phone: ↑ is back to normal after the hold', await page.evaluate(() => !document.getElementById('send').classList.contains('holding')));
		await sleep(1600);
		// a plain tap still sends
		await typeIn('tapped'); m = stub.calls.length;
		await page.locator('#send').tap(); await waitFor(() => posts(m).length > 0);
		check('phone: a tap on ↑ still sends', B(posts(m)) === B(['tapped']), B(posts(m)));
		// a hold that moves away is no hold
		await typeIn('moved'); m = stub.calls.length;
		{ const [x, y] = await centre('#send'); await touch('touchStart', x, y); await touch('touchMove', x - 30, y); await sleep(900); await touch('touchEnd', x - 30, y); await sleep(200); }
		check('phone: a finger that slides off does not stash', (await chips()).length === 1 && (await val()) === 'moved', B(await chips()));
		// the stashed chip's own ↑ sends it
		m = stub.calls.length;
		await page.locator('#stash .ssend').first().tap(); await waitFor(() => posts(m).length > 0 && chips().then((c) => c.length === 0));
		check('phone: the chip\'s ↑ sends the stashed message', B(posts(m)) === B(['held words']) && (await chips()).length === 0, B(posts(m)));
		// a stashed /command goes back to the box (submit() runs commands), it is not sent as text
		await typeIn('/clear'); { const [x, y] = await centre('#send'); await touch('touchStart', x, y); await waitFor(() => chips().then((c) => c.length === 1)); await touch('touchEnd', x, y); await sleep(500); }
		m = stub.calls.length; await typeIn('');
		await page.locator('#stash .ssend').first().tap(); await sleep(300);
		check('phone: a stashed /command goes back to the box, unsent', posts(m).length === 0 && (await val()) === '/clear' && (await chips()).length === 0, `${B(posts(m))} / ${await val()}`);
		await typeIn(''); await sleep(500);
		// while Claude works: a LONG hold (2 s) stashes, and the lift's click never reaches the (now Stop) button
		await stub.push(`/api/sessions/${A}/events`, { t: 'status', status: { ...status(A), state: 'running' } });
		await waitFor(() => page.evaluate(() => document.getElementById('send').getAttribute('aria-label') === 'Stop'));
		await typeIn('busy words'); m = stub.calls.length;
		{ const [x, y] = await centre('#send'); await touch('touchStart', x, y); await waitFor(() => chips().then((c) => c.length === 1)); await sleep(1500); await touch('touchEnd', x, y);
			await page.evaluate(() => document.getElementById('send').click()); await sleep(300); }
		const stops = stub.calls.slice(m).filter((x) => x.path.endsWith('/interrupt')).length;
		check('phone, Claude working: a 2 s hold stashes and does not stop Claude', B(await chips()) === B(['Stashed: busy words']) && stops === 0 && posts(m).length === 0, `${B(await chips())} stops ${stops}`);
		// another tab of this browser empties the stash: this one repaints (storage event)
		await page.evaluate((id) => { const k = `stash:${id}`, old = localStorage.getItem(k); localStorage.removeItem(k); dispatchEvent(new StorageEvent('storage', { key: k, oldValue: old, newValue: null })); }, A);
		check('phone: a change from another tab repaints the chips', Boolean(await waitFor(() => chips().then((c) => c.length === 0))), B(await chips()));
		errors.push(...stub.errors);
	}
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
