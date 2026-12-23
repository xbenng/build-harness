// Second stubbed-page check of the moved conversation/meeting/iPhone-bridge paths convo-stub.mjs does not reach: node test/convo-extra-stub.mjs
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const status = (id, extra = {}) => ({ id, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: id === A ? 'Smoke chat' : 'Other chat', since: null, activity: null, account: 'personal', ...extra });
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const hello = (id) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(id), partial: null, project: 'smoke', models: [] });
const EV = (id) => `/api/sessions/${id}/events`;
const API = () => ({
	'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now), row(B, 'Other chat', now - 1000)] }, [`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${B}`]: { status: status(B) },
	[`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
	'/api/accounts': { accounts: ['personal'], default: 'personal' },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/share': { enabled: false, links: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [{ id: 'chat', name: 'Normal chats', segments: [] }] },
});
const STREAMS = { '/api/feed': [{ t: 'version', version: 'test' }], [EV(A)]: [hello(A), { t: 'caughtup' }], [EV(B)]: [hello(B), { t: 'caughtup' }] };
const ERR = /app\.js|\/js\/|ReferenceError|is not defined|is not a function|before initialization|TypeError|Cannot read/;
const long = (i) => `Paragraph ${i}. ` + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. '.repeat(6);

const browser = await launch();
let seq = 10;
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: API(), streams: STREAMS });
		page.on('pageerror', (e) => console.log('STACK', kind, String(e.stack).split('\n').slice(0, 4).join(' <- ')));
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !/\/seen$/.test(c.path)).map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim());
		const mark = () => stub.calls.length;
		const n = (sel) => page.locator(sel).count();
		const fromFrame = (sel, data, origin) => page.evaluate(([sel, data, origin]) => { const f = document.querySelector(sel); window.dispatchEvent(new MessageEvent('message', { data, origin: origin || location.origin, source: f ? f.contentWindow : null })); }, [sel, data, origin || null]);
		const atEnd = () => page.evaluate(() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 40; });
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 1)); await sleep(300);
		const ms = '#meeting iframe';
		const startMeet = async () => { await page.locator('#titlebox').click(); await page.locator('#sheet button', { hasText: /^Meeting$/ }).click(); }; // a phone's top bar has no start icon: the chat's sheet has Meeting (2026-11-30)
		// a meeting in A, then a long log
		let m = mark(); await startMeet(); await sleep(500);
		check(`${kind}: meeting started`, (await n(ms)) === 1, JSON.stringify(sent(m)));
		for (let i = 0; i < 25; i++) await stub.push(EV(A), { t: 'assistant', uuid: `a${seq}`, seq: seq++, blocks: [{ type: 'text', text: long(i) }] });
		await sleep(900);
		check(`${kind}: the log follows the end at first`, await atEnd());
		// scroll up: no longer stuck to the end
		if (kind === 'desktop') { const b = await page.locator('#log').boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.wheel(0, -4000); }
		else await page.evaluate(() => { const l = document.getElementById('log'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: -500 })); l.scrollTop = 0; });
		await sleep(600);
		await stub.push(EV(A), { t: 'assistant', uuid: `a${seq}`, seq: seq++, blocks: [{ type: 'text', text: long(99) }] }); await sleep(700);
		check(`${kind}: scrolled up, new text does not pull the log to the end (control)`, !(await atEnd()));
		// meeting-ask with send: stuck = true through the setter, then sendText
		m = mark(); await fromFrame(ms, { t: 'meeting-ask', text: 'decide now', send: true }); await sleep(500);
		check(`${kind}: meeting-ask send posts the message`, /^POST \/api\/sessions\/[^/]+\/messages \{"text":"decide now","images":\[\],"files":\[\],"when":"now","cid":"[A-Za-z0-9_-]{8,64}"\}$/.test(sent(m)[0] || '') && sent(m).length === 1 && sent(m)[0].includes(A), JSON.stringify(sent(m))); // with its message id (#114)
		await stub.push(EV(A), { t: 'assistant', uuid: `a${seq}`, seq: seq++, blocks: [{ type: 'text', text: long(100) }] }); await sleep(900);
		check(`${kind}: after meeting-ask send the log follows the end again (stuck set through ctx)`, await atEnd());
		// meeting-ask from the wrong origin
		m = mark(); await fromFrame(ms, { t: 'meeting-ask', text: 'nope', send: true }, 'http://evil.test'); await sleep(300);
		check(`${kind}: meeting-ask from a wrong origin sends nothing`, sent(m).length === 0);
		// beforeunload and checkVersion while a meeting listens
		const unload = () => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
		check(`${kind}: beforeunload not held while the meeting is not listening`, (await unload()) === false);
		await fromFrame(ms, { t: 'meeting-state', on: true, talk: false, err: '', screens: 0 }); await sleep(150);
		check(`${kind}: beforeunload held while the meeting listens`, (await unload()) === true);
		await fromFrame(ms, { t: 'meeting-state', on: false, talk: false, err: '', screens: 0 }); await sleep(150);
		check(`${kind}: beforeunload let go once it stops`, (await unload()) === false);
		// voice-read-stop from the voice frame (and a wrong origin)
		m = mark(); await page.locator('#convo-btn').click(); await sleep(400);
		await fromFrame('#convo iframe', { t: 'voice-read-stop' }, 'http://evil.test'); await fromFrame('#convo iframe', { t: 'voice-read-stop' }); await sleep(200);
		check(`${kind}: voice-read-stop from the voice frame runs readStop without errors`, !stub.errors.some((e) => ERR.test(e)), stub.errors.slice(0, 3).join(' | '));
		await page.locator('#convo-btn').click(); await sleep(400);
		// meeting-off from a background frame: A's meeting while B is open
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(700);
		check(`${kind}: A's meeting frame runs in the background in B`, (await n(ms)) === 1 && /Meeting · /.test(await page.locator('#meetpill .ml').innerText()));
		m = mark(); await fromFrame(ms, { t: 'meeting-off' }); await sleep(600);
		check(`${kind}: meeting-off from a background frame drops it and switches A's meeting off`, (await n(ms)) === 0 && sent(m).includes(`PATCH /api/sessions/${A} {"meeting":false}`), JSON.stringify(sent(m)));
		// meetSweep: a background meeting the list says is off is dropped after 8 s
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(700);
		m = mark(); await startMeet(); await sleep(400);
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(700);
		await stub.push('/api/feed', { t: 'changed' }); await sleep(600);
		check(`${kind}: a young background frame survives a list that says off`, (await n(ms)) === 1);
		await sleep(8000);
		await stub.push('/api/feed', { t: 'changed' }); await sleep(800);
		check(`${kind}: meetSweep drops the old background frame the list says is off`, (await n(ms)) === 0 && await page.locator('#meeting').isHidden());
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(700);
		if (kind === 'desktop') {
			// ⌃J toggles conversation mode; ⌃M's sheet has the meeting button; a popped-out chat takes its meeting along
			m = mark(); await page.locator('#input').focus(); await page.keyboard.press('Control+KeyJ'); await sleep(400);
			check('desktop: ⌃J switches conversation mode on', JSON.stringify(sent(m)) === JSON.stringify([`PATCH /api/sessions/${A} {"convo":true}`]), JSON.stringify(sent(m)));
			await page.keyboard.press('Control+KeyJ'); await sleep(400);
			m = mark(); await page.keyboard.press('Control+KeyM'); await sleep(500);
			const mb = page.locator('#sheet button:has-text("Meeting")').first();
			check('desktop: the chat sheet has a Meeting button', (await mb.count()) === 1);
			if (await mb.count()) { await mb.click(); await sleep(500); }
			check('desktop: the sheet\'s Meeting button starts the meeting', sent(m).includes(`PATCH /api/sessions/${A} {"meeting":true}`) && (await n(ms)) === 1, JSON.stringify(sent(m)));
			await page.keyboard.press('Escape'); await sleep(200);
			await stub.push(EV(A), { t: 'status', status: status(A, { meeting: true }) }); await sleep(300);
			const pop = page.waitForEvent('popup', { timeout: 4000 }).catch(() => null);
			await page.locator(`#sessions .srow[data-id="${A}"]`).first().click({ button: 'middle' }).catch(async () => { await page.locator('#sessions .srow').first().click({ button: 'middle' }); });
			const pw = await pop; await sleep(500);
			check('desktop: popping the chat out drops its meeting frame here (meetDrop from app.js)', Boolean(pw) && (await n(ms)) === 0, `popup ${Boolean(pw)}, frames ${await n(ms)}`);
			if (pw) await pw.close().catch(() => {});
		}
		// checkVersion's meetBusy(): a new version waits behind a listening meeting, and reloads once it stops
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(700);
		if (!(await n(ms))) { await startMeet(); await sleep(500); }
		await fromFrame(ms, { t: 'meeting-state', on: true, talk: false, err: '', screens: 0 }); await sleep(150);
		await page.evaluate(() => { window.__noReload = 1; window.BUILD_VERSION = 'test'; });
		await stub.push('/api/feed', { t: 'version', version: 'newer' }); await sleep(800);
		check(`${kind}: a new version waits behind a listening meeting (update pill, no reload)`, (await page.evaluate(() => window.__noReload)) === 1 && (await n('#update-pill')) === 1);
		const errsBefore = stub.errors.filter((e) => ERR.test(e)).slice(0, 4).join(' | ');
		await fromFrame(ms, { t: 'meeting-state', on: false, talk: false, err: '', screens: 0 });
		const reloaded = await waitFor(() => page.evaluate(() => window.__noReload === undefined).catch(() => false), { timeout: 8000 });
		check(`${kind}: once the meeting stops listening the page reloads to the new version`, Boolean(reloaded));
		check(`${kind}: no console or page errors`, !errsBefore, errsBefore);
		await page.context().close();
	}

	// the iPhone app: open(), the cross when the app is idle (nativeOff), the mute report (nativeMute), the swipe down
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		const page = await c.newPage();
		await page.addInitScript(() => { window.__native = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__native.push(JSON.stringify(m)) } } }; });
		const stub = await installStub(page, { api: API(), streams: STREAMS });
		page.on('pageerror', (e) => console.log('STACK app', String(e.stack).split('\n').slice(0, 4).join(' <- ')));
		const sent = (from) => stub.calls.slice(from).filter((x) => x.method !== 'GET' && !/\/seen$/.test(x.path)).map((x) => `${x.method} ${x.path} ${x.body || ''}`.trim());
		const mark = () => stub.calls.length;
		const nat = () => page.evaluate(() => window.__native.splice(0));
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((x) => x >= 1)); await sleep(300); await nat();
		await page.evaluate(() => window.buildNative.open({ id: 'not-an-id' })); await sleep(200);
		check('app: open() with a bad id does nothing', page.url().includes(A));
		await page.evaluate((id) => window.buildNative.open({ id }), B); await sleep(700);
		check('app: open() moves to that chat', page.url().includes(B), page.url());
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(700);
		// conversation mode on in the chat while the app is idle: the cross switches it off through the page (nativeOff)
		await stub.push(EV(A), { t: 'status', status: status(A, { convo: true }) }); await sleep(300);
		check('app: an idle app with convo on draws the bar', (await page.locator('#convo .nbar').count()) === 1);
		let m = mark(); await page.locator('#convo .nend').click(); await sleep(400);
		check('app: the cross with the app idle PATCHes convo off (nativeOff)', JSON.stringify(sent(m)) === JSON.stringify([`PATCH /api/sessions/${A} {"convo":false}`]), JSON.stringify(sent(m)));
		// the app is muted but the server lists its mic unmuted: the page reports it (nativeMute)
		m = mark();
		await page.evaluate((id) => window.buildNative.state({ phase: 'listening', id, title: 'Smoke chat', look: 'muted', canStop: false, muted: true, text: '' }), A); await sleep(100);
		await stub.push(EV(A), { t: 'status', status: status(A, { convo: true, mics: [{ kind: 'convo', device: 'iPhone app', muted: false }] }) }); await sleep(400);
		check('app: the mute is reported for the other devices (nativeMute)', sent(m).includes(`POST /api/mics {"session":"${A}","kind":"convo","app":true,"muted":true}`), JSON.stringify(sent(m)));
		// a swipe down on the bar while the app talks: end
		await nat();
		const cdp = await c.newCDPSession(page);
		const box = await page.locator('#convo .nbar .nlabel').boundingBox();
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
		for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + i * 10 }] }); await sleep(16); }
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(300);
		check('app: a swipe down on the bar asks the app to end', (await nat()).includes('{"t":"end"}'));
		// the app idle again, convo still on in the chat: a swipe down switches it off through the page
		await page.evaluate(() => window.buildNative.state({ phase: 'off', id: '', look: 'off', muted: false })); await sleep(100);
		await stub.push(EV(A), { t: 'status', status: status(A, { convo: true }) }); await sleep(400);
		const b2 = await page.locator('#convo .nbar .nlabel').boundingBox();
		m = mark();
		if (b2) {
			const x2 = b2.x + b2.width / 2, y2 = b2.y + b2.height / 2;
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x2, y: y2 }] });
			for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x2, y: y2 + i * 10 }] }); await sleep(16); }
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500);
		}
		check('app: a swipe down with the app idle PATCHes convo off', Boolean(b2) && sent(m).includes(`PATCH /api/sessions/${A} {"convo":false}`), JSON.stringify(sent(m)));
		check('app: no console or page errors', !stub.errors.some((e) => ERR.test(e)), stub.errors.slice(0, 4).join(' | '));
		await c.close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
