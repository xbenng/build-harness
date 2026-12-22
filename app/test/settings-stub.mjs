// Stubbed-page check of App Settings, no server: node test/settings-stub.mjs
// Opens App Settings (gear, ⌃, , the usage panel's "Open settings", the failover deep link) on a phone and a desktop viewport,
// checks every section renders, and records the requests its controls send (accent, profile colour, font, chats at once, the restart
// hold, follow, scratch, model for new chats, voice, shared prompt, a prompt segment edit, a tool switch, restart now). The expected
// list below was written against the single-file app.js and is kept as the characterisation test while App Settings moves out of it.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', account: 'personal' };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

const seg = (id, name, text, extra = {}) => ({ id, name, text, builtin: true, edited: false, ...extra });
const PROMPTS = { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [seg('s1', 'Be brief', 'Keep answers short.'), seg('s2', 'Voice notes', 'Speak plainly.')],
	kinds: [{ id: 'chat', name: 'Normal chats', desc: 'Every normal chat.', segments: ['s1'], lead: 'Hi' }, { id: 'convo', name: 'Conversation chats', desc: 'Voice.', segments: ['s2'] }] };
const server = (id, name, on = true) => ({ kind: 'server', id, name, on, status: on ? 'connected' : 'off', type: 'stdio', tools: 2, what: 'echo' });
const TOOLS = { editable: true, running: { personal: 0, work: 0 }, accounts: [
	{ name: 'personal', settingsFile: '/home/x/.claude/settings.json', servers: [server('echo', 'echo-ok')], plugins: [], connectors: [] },
	{ name: 'work', settingsFile: '/home/x/.claude-work/settings.json', servers: [server('wk', 'work-srv')], plugins: [], connectors: [] }] };
const VOICE = { voice: 'af_heart', voices: ['af_heart', 'am_adam'], speed: 1, engines: true };
const USAGE = { rows: [{ label: 'Current week (all models)', percent: 42, resetsAt: now + 3 * 864e5 }, { label: 'Current session', percent: 10, resetsAt: now + 3600e3 }] };

// what each control sends, in order; the tab id (random per page load) and nothing else is normalised
const EXPECT = {
	accent: ['PUT /api/prefs {"accent":"#2fc6b3","tab":"TAB"}'],
	acctColor: ['PUT /api/prefs {"acctColor":{"account":"work","color":"#5ecb7a"},"tab":"TAB"}'],
	font: ['POST /api/font {"link":"Outfit"}'],
	working: ['PUT /api/prefs {"working":5,"tab":"TAB"}'],
	restartHold: ['PUT /api/prefs {"restartHold":false,"tab":"TAB"}'],
	follow: ['PUT /api/prefs {"followDefault":true,"tab":"TAB"}'],
	scratch: ['PUT /api/prefs {"hideScratch":true,"tab":"TAB"}'],
	newModel: ['PUT /api/prefs {"newModel":"haiku","account":"personal","tab":"TAB"}'],
	voice: ['POST /api/voice/settings {"speed":1.5}'],
	shared: ['PUT /api/shared-prompt {"text":"hello world"}'],
	segment: ['PUT /api/prompts/segment {"id":"s1","name":"Be brief","text":"Keep answers very short."}'],
	tool: ['PUT /api/tools {"account":"personal","kind":"server","id":"echo","enabled":false}'],
	restartNow: ['POST /api/restart-now {}'],
};
const SECTIONS = ['Claude accounts', 'Shared prompt (every profile)', 'System prompts', 'Spare logins', 'Tools & connectors', 'Usage', 'Model for new chats', 'Chats working at once', 'Follow work a chat starts',
	'Voice', 'Accent colour (this browser)', 'Profile colours (all browsers)', 'Font (this browser)', 'Sidebar marks (this browser)', 'Chat background (this browser)', 'Scratch chats in the list',
	'Face ID lock', 'Notifications', 'Public links', 'Address and version', 'Messages while an update waits', 'Restart build'];

const browser = await launch();
try {
	// 'desktop-sw': a browser where service workers are blocked: push looks possible but navigator.serviceWorker.ready never settles
	for (const run of ['desktop', 'phone', 'desktop-sw']) {
		const blocked = run === 'desktop-sw', kind = blocked ? 'desktop' : run;
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		if (blocked) await page.addInitScript(() => { try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => ({ ready: new Promise(() => {}), register: () => Promise.resolve({}), addEventListener() {}, getRegistration: () => Promise.resolve(undefined) }), configurable: true }); } catch {} window.PushManager ||= function () {}; window.Notification ||= function () {}; });
		page.on('dialog', (d) => d.accept());
		page.on('pageerror', (e) => console.log('   pageerror stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		let prefs = { working: 0, restartHold: true, followDefault: false, hideScratch: false };
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
				[`/api/sessions/${A}`]: { status },
				[`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/prefs': () => prefs,
				'PUT /api/prefs': (r) => { prefs = { ...prefs, ...JSON.parse(r.body) }; return prefs; },
				'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }, { account: 'work', loggedIn: false }] },
				'GET /api/spares': { on: true, spares: [], limits: {} },
				'GET /api/usage': USAGE,
				'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true },
				'PUT /api/shared-prompt': (r) => ({ text: JSON.parse(r.body).text, max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true }),
				'GET /api/prompts': PROMPTS,
				'PUT /api/prompts/segment': PROMPTS,
				'GET /api/tools': TOOLS,
				'PUT /api/tools': (r) => ({ account: { ...TOOLS.accounts[0], servers: [server('echo', 'echo-ok', JSON.parse(r.body).enabled)] }, running: { personal: 0 } }),
				'GET /api/voice/state': VOICE, 'POST /api/voice/settings': VOICE,
				'GET /api/share': { enabled: false, links: [] },
				'GET /api/push/state': { devices: [] },
				'GET /api/restart': { pending: false },
				'POST /api/restart-now': { how: 'self' },
				'POST /api/font': { family: 'Outfit', css: '/userfonts/outfit/font.css' },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] },
		});
		const mark = () => stub.calls.length;
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path} ${(c.body || '').replace(/"tab":"[a-z0-9]+"/, '"tab":"TAB"')}`.trim());
		const sameSent = (name, from) => { const got = sent(from).filter((s) => !/\/api\/(me|auth|push)/.test(s)); check(`${run}: ${name} sends ${JSON.stringify(EXPECT[name])}`, JSON.stringify(got) === JSON.stringify(EXPECT[name]), JSON.stringify(got)); };
		const sheetOpen = () => page.locator('#sheet:not([hidden]) #app-settings').count().then((n) => n > 0);
		const close = async () => { await page.keyboard.press('Escape'); await waitFor(() => sheetOpen().then((o) => !o), { timeout: 2000 }); };
		const openBy = async (how) => {
			if (how === 'gear') { if (kind === 'phone') await page.locator('#menu').click().catch(() => {}); await page.locator('#open-settings').click(); }
			if (how === 'ctrl-comma') { await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.keyboard.press('Control+Comma'); }
			if (how === 'usage') { await page.evaluate(() => document.getElementById('usage').click()); await sleep(100); await page.evaluate(() => document.querySelector('#usage .usettings').click()); }
			if (how === 'failover') await page.evaluate(() => document.getElementById('failover').click());
			return Boolean(await waitFor(sheetOpen, { timeout: 4000 }));
		};
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1));
		await waitFor(() => page.locator('#usage .usettings').count().then((n) => n > 0), { timeout: 6000 });
		await sleep(200);

		check(`${run}: the sidebar's plan usage line is drawn`, (await page.locator('#usage .uline').count()) >= 1 && /42%/.test(await page.locator('#usage').textContent()));
		if (kind === 'desktop') check('desktop: the host meters are drawn', Boolean(await waitFor(() => page.locator('#hostbar .hm').count().then((n) => n === 3), { timeout: 6000 })));
		const ways = kind === 'desktop' ? ['gear', 'ctrl-comma', 'usage', 'failover'] : ['gear', 'usage', 'failover'];
		for (const how of ways) { check(`${run}: App Settings opens by ${how}`, await openBy(how)); if (how !== ways.at(-1)) await close(); }
		await waitFor(() => page.locator('#app-settings #prompt-summary .acct').count().then((n) => n > 0));
		await waitFor(() => page.locator('#app-settings #shared-prompt .acct').count().then((n) => n > 0));
		await waitFor(() => page.locator('#claude-usage .use').count().then((n) => n > 0));
		await waitFor(() => page.locator('#tools-summary .acct').count().then((n) => n > 0));
		await waitFor(() => page.locator('#voice-settings #voice-speed').count().then((n) => n > 0));
		await waitFor(() => page.locator('#share-settings .optc').count().then((n) => n > 0));
		// #52 (groups since Ben's 2026-12-02 design review P2-1): eight pages in order, Danger last. Desktop: a tree on the left, Chats open on
		// first use, one page at a time, the last page remembered. Phone: the page titles are the list, a tapped one opens alone with Back.
		const gnames = await page.locator('#app-settings .sgroup > summary .sgt').allTextContents();
		check(`${run}: the pages come in order`, JSON.stringify(gnames) === JSON.stringify(['Chats', 'Look', 'Voice & meetings', 'Notifications & security', 'Accounts & usage', 'Prompts', 'This device', 'Danger']), JSON.stringify(gnames));
		const opens = () => page.locator('#app-settings .sgroup').evaluateAll((l) => JSON.stringify(l.map((g) => g.open)));
		const shown = () => page.locator('#app-settings .sgroup').evaluateAll((l) => l.filter((g) => g.getClientRects().length).map((g) => g.dataset.g).join());
		const first = kind === 'desktop' ? [true, false, false, false, false, false, false, false] : [false, false, false, false, false, false, false, false];
		check(`${run}: ${kind === 'desktop' ? 'Chats is the open page' : 'the sheet opens at the list of pages'}`, (await opens()) === JSON.stringify(first), await opens());
		check(`${run}: no Safety or Sleep heading; the permission line sits under Chats`, (await page.locator('#app-settings h3', { hasText: /^(Safety|Sleep)$/ }).count()) === 0 && /Chats run without permission prompts\./.test(await page.locator('.sgroup[data-g=chats]').textContent()) && !/danger list/i.test(await page.locator('#app-settings').textContent()));
		check(`${run}: Danger is last and holds Restart`, (await page.locator('.sgroup').last().getAttribute('data-g')) === 'danger' && (await page.locator('.sgroup[data-g=danger] #restart-now').count()) === 1);
		if (kind === 'desktop') {
			check('desktop: the tree lists every page and marks Chats', (await page.locator('#app-settings .stree .stn').count()) === 8 && (await page.locator('.stn[aria-current=page]').textContent()) === 'Chats' && (await shown()) === 'chats');
			await page.locator('.stn', { hasText: 'Voice & meetings' }).click(); await sleep(100);
			check('desktop: a tree entry shows its page alone', (await shown()) === 'voice' && (await page.locator('.stn[aria-current=page]').textContent()) === 'Voice & meetings');
			await page.keyboard.press('ArrowDown'); await sleep(100);
			check('desktop: ↓ in the tree moves to the next page and shows it', (await shown()) === 'notify' && (await page.evaluate(() => document.activeElement?.dataset.g)) === 'notify');
			await page.keyboard.press('ArrowUp'); await sleep(100);
			await close(); await openBy('gear');
			check('desktop: the sheet opens again at the last page', (await shown()) === 'voice');
			await page.locator('.stn', { hasText: 'Chats' }).click(); await sleep(100);
		} else {
			check('phone: the list shows every page title and no tree', (await shown()).split(',').length === 8 && (await page.locator('#app-settings .stree').isVisible()) === false);
			await page.locator('.sgroup[data-g=voice] > summary').tap(); await sleep(150);
			check('phone: a tapped title opens that page alone, with Back', (await shown()) === 'voice' && (await page.locator('.sgroup[data-g=voice] .sgback').isVisible()) && (await page.locator('#voice-settings').count()) === 1);
			await page.locator('.sgroup[data-g=voice] > summary').tap(); await sleep(150);
			check('phone: Back returns to the list', (await opens()) === JSON.stringify(first) && (await shown()).split(',').length === 8);
		}
		if (process.env.SHOTS && !blocked) { if (kind === 'phone') { await page.locator('.sgroup[data-g=look] > summary').tap(); await sleep(150); await page.screenshot({ path: `${process.env.SHOTS}/settings-phone-page.jpg`, quality: 70 }); await page.locator('.sgroup[data-g=look] > summary').tap(); await sleep(150); } await page.screenshot({ path: `${process.env.SHOTS}/settings-${kind}.jpg`, quality: 70 }); }
		// the filter: matches across pages, a miss says so, Esc clears (and does not close the sheet)
		await page.locator('#settings-filter').fill('microphone');
		check(`${run}: filtering shows only the matching section, under its page title`, (await page.locator('#app-settings .sset:visible').count()) === 1 && (await page.locator('.sgroup[data-g=voice]').evaluate((g) => g.open && !g.hidden)) && (await page.locator('.sgroup[data-g=chats]').evaluate((g) => g.hidden)) && (await page.locator('.sgroup[data-g=voice] > summary .sgt').isVisible()));
		if (kind === 'desktop') check('desktop: the tree dims pages with no match', (await page.locator('.stn.none').count()) === 7 && (await page.locator('.stn[data-g=voice]:not(.none)').count()) === 1);
		await page.locator('#settings-filter').fill('zzqq');
		check(`${run}: a filter with no match says so`, await page.locator('.sset-none').isVisible());
		await page.locator('#settings-filter').press('Escape');
		check(`${run}: Esc clears the filter, keeps the sheet and brings the page back`, (await page.locator('#settings-filter').inputValue()) === '' && (await sheetOpen()) && (await opens()) === JSON.stringify(first), await opens());
		const openAll = () => page.evaluate(() => document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }));
		await openAll(); await sleep(150);
		const heads = await page.locator('#app-settings h3').allTextContents();
		for (const s of [...SECTIONS, ...(kind === 'desktop' ? ['Window', 'Keyboard shortcuts'] : [])]) check(`${run}: section "${s}" is drawn`, heads.some((t) => t.trim().startsWith(s.replace(/ \(.*/, ''))) || heads.includes(s), s);
		if (blocked) check('blocked service workers: the sheet opened and Notifications has no push controls', /Not available in this browser/.test(await page.locator('#app-settings').innerText()) && (await page.locator('#app-settings', { hasText: 'Turn on for this device' }).count()) === 0);
		if (blocked) { check('blocked service workers: no console or page errors', stub.errors.length === 0, stub.errors.join(' | ')); await page.context().close(); continue; }
		check(`${run}: Microphone sensitivity section is drawn`, heads.some((t) => /^Microphone sensitivity/.test(t)));
		check(`${run}: the accounts rows, spares, usage, shared prompt and public links fill in`, (await page.locator('#claude-account .acct').count()) === 2 && (await page.locator('#spare-logins').innerText()).includes('Switch to a spare') && (await page.locator('#claude-usage .use').count()) === 2 && /5 characters/.test(await page.locator('#shared-prompt').innerText()) && (await page.locator('#shared-text').count()) === 0 && (await page.locator('#share-settings').innerText()).includes('Off'));
		check(`${run}: the tools summary counts each profile`, (await page.locator('#tools-summary .acct').count()) === 2 && /1 of 1 on/.test(await page.locator('#tools-summary').innerText()));
		await page.locator('#prompts-edit').click(); await waitFor(() => page.locator('#prompt-segs .pseg').count().then((n) => n > 0));
		check(`${run}: the prompt tabs and first segment are drawn in their own sheet`, (await page.locator('#prompt-segs .pseg-tab').count()) === 2 && /Be brief/.test(await page.locator('#prompt-segs').innerText()) && (await page.locator('#app-settings').count()) === 0);
		await page.locator('#prompts-sheet .sheet-back').click(); await waitFor(() => page.locator('#app-settings #shared-prompt .acct').count().then((n) => n > 0)); await openAll(); await sleep(150);
		check(`${run}: the voice box shows voice and speed, no engine or OpenAI controls`, (await page.locator('#voice-pick option').count()) === 2 && (await page.locator('#voice-speed').inputValue()) === '1' && (await page.locator('#voice-settings .optlist, #voice-tone').count()) === 0 && !/OpenAI|Speech engine/.test(await page.locator('#voice-settings').innerText()));

		// accent: a swatch, then the debounced shared write
		let m = mark(); await page.locator('#app-settings .accbox:not(.sm) .accsw').nth(2).click(); await sleep(1700); sameSent('accent', m);
		check(`${run}: the accent shows on <html>`, /#2fc6b3/i.test(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent'))) || (await page.evaluate(() => document.documentElement.style.cssText)).length > 0);
		// a profile's colour
		m = mark(); await page.locator('#app-settings .acolrow').nth(1).locator('.accsw').nth(3).click(); await sleep(200); sameSent('acctColor', m);
		// font
		m = mark(); await page.locator('#app-settings .fontbox input').fill('Outfit'); await page.locator('#app-settings .fontbox .btn', { hasText: 'Use' }).click(); await sleep(300); sameSent('font', m);
		check(`${run}: the font note says which font is used`, /Outfit/.test(await page.locator('#app-settings .fontnote').first().textContent()), await page.locator('#app-settings .fontnote').first().textContent());
		// sidebar marks: local only
		m = mark(); await page.locator('#app-settings .markfx input').first().click(); await sleep(100); check(`${run}: a sidebar mark switch sends nothing`, sent(m).length === 0);
		// chats at once: the sheet repaints itself afterwards
		m = mark(); await page.locator('[aria-label="Chats working at once"] .optc', { hasText: /^5/ }).click(); await sleep(400); sameSent('working', m);
		check(`${run}: the sheet is still open after a repaint`, await sheetOpen());
		m = mark(); await page.locator('[aria-label="Messages while an update waits"] .optc', { hasText: 'Send at once' }).click(); await sleep(400); sameSent('restartHold', m);
		m = mark(); await page.locator('[aria-label="Follow work a chat starts"] .optc', { hasText: /^On/ }).click(); await sleep(400); sameSent('follow', m);
		m = mark(); await page.locator('[aria-label="Scratch chats in the list"] .optc', { hasText: 'Hide unless pinned' }).click(); await sleep(400); sameSent('scratch', m);
		// model for new chats: profile chips, then a model
		check(`${run}: the new-model chips list both profiles`, (await page.locator('.nmchips .chip-f').count()) === 2);
		m = mark(); await page.locator('[aria-label^="Model for new"] .optc', { hasText: 'Haiku' }).click(); await sleep(400); sameSent('newModel', m);
		await page.locator('.nmchips .chip-f', { hasText: 'work' }).click(); await sleep(300);
		check(`${run}: the profile chip switches whose list is shown`, /Model for new work chats/.test(await page.locator('#app-settings [role=radiogroup][aria-label^="Model for new"]').getAttribute('aria-label')));
		// voice speed
		m = mark(); await page.locator('#voice-speed').selectOption('1.5'); await sleep(300); sameSent('voice', m);
		// shared prompt
		await page.locator('#shared-edit-btn').click(); await waitFor(() => page.locator('#shared-text').count().then((n) => n > 0));
		check(`${run}: the shared prompt opens in a sub-sheet with its text`, (await page.locator('#shared-text').inputValue()) === 'hello');
		m = mark(); await page.locator('#shared-text').fill('hello world'); await page.locator('#shared-edit .btn.go').click(); await sleep(300); sameSent('shared', m);
		await page.locator('#shared-sheet .sheet-back').click(); await waitFor(() => page.locator('#app-settings #prompt-summary .acct').count().then((n) => n > 0)); await openAll(); await sleep(150);
		// a prompt segment: open, edit, save
		await page.locator('#prompts-edit').click(); await waitFor(() => page.locator('#prompt-segs .pseg-name').count().then((n) => n > 0));
		await page.locator('#prompt-segs .pseg-name').first().click(); await sleep(100);
		m = mark(); await page.locator('#prompt-segs .pseg-ed textarea').fill('Keep answers very short.'); await page.locator('#prompt-segs .pseg-ed .btn.go').click(); await sleep(300); sameSent('segment', m);
		await page.locator('#prompts-sheet .sheet-back').click(); await waitFor(() => page.locator('#app-settings #tools-summary .acct').count().then((n) => n > 0)); await openAll(); await sleep(150);
		// a tool switch from the Tools & connectors sheet
		await page.locator('#tools-summary .acct').first().getByRole('button', { name: 'Manage' }).click();
		check(`${run}: Manage opens the tools sheet`, Boolean(await waitFor(() => page.locator('#tools-sheet .tsrow').count().then((n) => n > 0))));
		m = mark(); await page.locator('#tools-sheet .tsrow .tsw').first().click(); await sleep(400); sameSent('tool', m);
		check(`${run}: the switch shows off after the answer`, (await page.locator('#tools-sheet .tsrow .tsw').first().getAttribute('aria-checked')) === 'false');
		await close();
		// back in App Settings: restart now
		await openBy('gear'); await waitFor(() => page.locator('#restart-now').count().then((n) => n > 0));
		m = mark(); await page.locator('#restart-now').click(); await page.click('#confirm-ok'); await sleep(400); sameSent('restartNow', m);
		check(`${run}: no console or page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
