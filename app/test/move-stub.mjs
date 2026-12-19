// Stubbed-page checks of the Move sheet, no server: node test/move-stub.mjs. Merged 2026-12-19 from move-sheet-stub (one page boot per
// viewport) and move-queued-stub (own context, desktop).
// PART 1 (Ben, 2026-12-16: "move dialogue should show 2 different fields -- profile and project"): with two profiles the profile chips sit
// above the project box in ONE sheet: the chat's own profile is on, ←→ switch it, ⇧Tab from the box reaches them, a click switches and
// returns to the box; the move carries the chosen profile, and typing in the box is kept while the profile changes.
// PART 2 (Ben, 2026-12-02: "Move when idle should also queue for all other move chat ops"): a row with a planned move says "→ project
// after this turn" on its tag line (and "(work)" for an account change), its menu offers Cancel move, the settings sheet shows the plan with
// Cancel move, and picking a folder for a busy chat toasts "Moves to … after this turn" with Undo (a cancel) instead of an error; an idle
// chat's move toasts "Moved to …" with Undo (move back).
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', now = Date.now();
const status1 = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null, account: 'personal' };
const row1 = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Smoke chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' };
const HELLO1 = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status1, partial: null, project: 'smoke', models: [] };
const PROJECTS1 = [{ name: 'smoke', path: '/tmp/smoke', hint: '' }, { name: 'other', path: '/tmp/other', hint: '' }];


const C = '33333333-4444-4555-8666-cccccccccccc', D = '44444444-5555-4666-8777-dddddddddddd';
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }];
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'running', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title: 'Busy chat', since: null, activity: null, account: 'personal', pendingMove: { project: 'other', cwd: '/tmp/other', account: 'personal' } };
const row = (id, title, last, o = {}) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '', ...o });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: MODELS };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: '' }, { name: 'other', path: '/tmp/other', hint: '' }];
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const context = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context.newPage();
		const stub = await installStub(page, {
			api: {
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/sessions': { sessions: [row1] }, [`/api/sessions/${A}`]: { status: status1 }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/projects': { projects: PROJECTS1, root: '/ws', nested: [] }, // asked with ?nested=1
				[`POST /api/sessions/${A}/move`]: { moved: true, cwd: '/tmp/other', account: 'work', project: 'other' },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO1, { t: 'caughtup' }] },
		});
		const moves = () => stub.calls.filter((c) => c.method === 'POST' && /\/move$/.test(c.path)).map((c) => c.body);
		const key = async (k) => { await page.keyboard.press(k); await sleep(120); };
		const on = () => page.locator('#sheet .mv-chips .btn-chip.on').innerText().catch(() => '');
		const open = async () => { await page.keyboard.press('Control+m'); await sleep(200); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await waitFor(() => page.locator('#sheet .mv-chips').count().then((n) => n === 1), { timeout: 3000 }); await sleep(250); };
		await page.goto(stub.url(`#/s/${A}`)); await sleep(1200);
		await open();
		const labels = await page.locator('#sheet .mv-label').allInnerTexts();
		check(`${kind}: one sheet with a Profile field and a Project field`, labels.map((t) => t.toLowerCase()).join(',') === 'profile,project' && (await page.locator('#sheet .mv-chips .btn-chip').count()) === 2, JSON.stringify(labels));
		check(`${kind}: the chat's own profile is on and marked now; the project box has focus`, /^personal · now$/.test(await on()) && await page.evaluate(() => document.activeElement?.matches('#sheet input.kfilter')), await on());
		await page.keyboard.type('oth'); await sleep(150);
		await key('Shift+Tab');
		check(`${kind}: ⇧Tab from the project box reaches the profile chips`, await page.evaluate(() => Boolean(document.activeElement?.closest('.mv-chips'))));
		await key('ArrowRight');
		check(`${kind}: → switches the profile`, /^work$/.test(await on()), await on());
		await key('Enter');
		check(`${kind}: Enter on a chip returns to the project box with the typing kept`, await page.evaluate(() => document.activeElement?.matches('#sheet input.kfilter')) && (await page.locator('#sheet input.kfilter').inputValue()) === 'oth');
		await key('Enter'); await sleep(300);
		check(`${kind}: the move carries the chosen profile and project`, moves().at(-1) === JSON.stringify({ cwd: '/tmp/other', account: 'work' }), JSON.stringify(moves()));
		await sleep(300); if (await page.locator('#sheet:not([hidden])').count()) await key('Escape');
		await open();
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'personal' }).click(); await sleep(150); // it is in work now (the first move)
		check(`${kind}: reopened after the move, the profile it moved to is the one marked now`, /^personal$/.test(await on()) && (await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'work · now' }).count()) === 1, await on());
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'work' }).click(); await sleep(150);
		check(`${kind}: a tap on a chip switches the profile${kind === 'desktop' ? ' and goes back to the project box' : ' (the phone keyboard stays down)'}`, /^work/.test(await on()) && (await page.evaluate(() => Boolean(document.activeElement?.matches('#sheet input.kfilter')))) === (kind === 'desktop'), await on());
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'personal' }).click(); await sleep(150);
		await page.locator('#sheet .optc', { hasText: 'smoke' }).click(); await sleep(300);
		check(`${kind}: the same folder in another profile is a move, not "already there"`, moves().at(-1) === JSON.stringify({ cwd: '/tmp/smoke', account: 'personal' }), JSON.stringify(moves()));
		await context.close();
	}
	{ // part 2: queued moves
		const context = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
		const page = await context.newPage();
		let reply = { cwd: '/tmp/other', account: 'personal', project: 'other', moved: false, pending: true };
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Busy chat', now, { state: 'running', pendingMove: status.pendingMove }), row(C, 'Account chat', now - 1e3, { pendingMove: { project: 'other', cwd: '/tmp/other', account: 'work' } }), row(D, 'Plain chat', now - 2e3)] },
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/share': { enabled: true, links: [] }, 'GET /api/prompts': { segments: [{ id: 's1', name: 'Seg one', text: 'text' }], kinds: [{ id: 'chat', name: 'Normal chats', segments: ['s1'] }] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/projects': { projects: PROJECTS, root: '/ws' },
				[`POST /api/sessions/${A}/move`]: () => reply,
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO] },
		});
		const calls = (from) => stub.calls.slice(from).filter((c) => c.method === 'POST' && /\/move$/.test(c.path)).map((c) => c.body);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 3));
		const rowOf = (t) => page.locator('#sessions .srow', { hasText: t });
		check('the row with a planned move says where, on its tag line', /→ other after this turn/.test(await rowOf('Busy chat').locator('.l3').innerText()), await rowOf('Busy chat').locator('.l3').innerText());
		check('an account change says which account', /→ other \(work\) after this turn/.test(await rowOf('Account chat').locator('.l3').innerText()));
		check('a plain row says nothing', !/after this turn/.test(await rowOf('Plain chat').locator('.l3').innerText()));
		await rowOf('Plain chat').dispatchEvent('contextmenu'); await sleep(250);
		check('no Cancel move without a plan', !/Cancel move/.test(await page.locator('#sheet').innerText()));
		await page.keyboard.press('Escape'); await sleep(250);
		await rowOf('Busy chat').dispatchEvent('contextmenu'); await sleep(250);
		check('the row menu offers Cancel move', /Cancel move/.test(await page.locator('#sheet').innerText()));
		let m = stub.calls.length;
		await page.locator('#sheet .optc', { hasText: 'Cancel move' }).click(); await sleep(300);
		check('Cancel move posts a cancel', JSON.stringify(calls(m)) === JSON.stringify(['{"cancel":true}']), JSON.stringify(calls(m)));
		// the settings sheet: the plan and its button, then a new pick on a busy chat
		await waitFor(() => page.locator('#log .user, #log .assistant, #title').count().then((c) => c >= 1)); await sleep(300);
		await page.keyboard.press('Control+m'); await sleep(400);
		check('the settings sheet shows the plan with a Cancel move button', /→ other after this turn/.test(await page.locator('#sheet').innerText()) && (await page.locator('#sheet .btn', { hasText: 'Cancel move' }).count()) === 1);
		await page.locator('#sheet .btn', { hasText: 'Move' }).first().click(); await sleep(400);
		await page.locator('#sheet .optc', { hasText: 'other' }).first().click(); await sleep(400);
		const t = await page.locator('#toast').innerText();
		check('a busy chat toasts the plan with Undo, no error', /Moves to other after this turn/.test(t) && /Undo/.test(t), t);
		m = stub.calls.length; await page.locator('#toast button').click(); await sleep(300);
		check('Undo cancels the plan', JSON.stringify(calls(m)) === JSON.stringify(['{"cancel":true}']), JSON.stringify(calls(m)));
		// an idle chat moves at once: "Moved to", Undo moves back
		reply = { cwd: '/tmp/other', account: 'personal', project: 'other', moved: true };
		await page.keyboard.press('Control+m'); await sleep(400);
		await page.locator('#sheet .btn', { hasText: 'Move' }).first().click(); await sleep(400);
		await page.locator('#sheet .optc', { hasText: 'other' }).first().click(); await sleep(400);
		const t2 = await page.locator('#toast').innerText();
		check('an idle chat toasts "Moved to" with Undo', /Moved to other/.test(t2) && /Undo/.test(t2), t2);
		m = stub.calls.length; await page.locator('#toast button').click(); await sleep(300);
		check('Undo moves it back to where it was', JSON.stringify(calls(m)) === JSON.stringify(['{"cwd":"/tmp/smoke","account":"personal"}']), JSON.stringify(calls(m)));
		check('no console or page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await context.close();
	}
} finally { await browser.close(); }
summary();
