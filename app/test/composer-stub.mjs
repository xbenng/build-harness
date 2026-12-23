// Stubbed-page check of the message box, no server: node test/composer-stub.mjs
// Characterisation test for the composer while it moves out of app.js (grow, paintComposer, sendText, submit, /rename, /clear,
// /model, pushQueued, the shared drafts, the slash list, attachments, the Esc Esc rewind picker and a message's action sheet).
// It types and sends a message, sends with attachments (file input, paste and drop), walks the slash list by keyboard, restores a
// draft from the prefs the server holds (at boot and from a feed event), opens the rewind picker and a message's sheet, and
// records every request the controls send. The expected lists were written against the single-file app.js.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', account: 'personal' };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const EVENTS = `/api/sessions/${A}/events`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4 test');
const TXT = Buffer.from('plain words');

const B = (o) => JSON.stringify(o);
const EXPECT = {
	plain: ['POST /api/sessions/A/messages {"text":"hello world","images":[],"files":[],"when":"now","cid":"CID"}', 'PUT /api/prefs {"draft":{"id":"A","text":""},"tab":"TAB"}'],
	attach: ['POST /api/sessions/A/messages {"text":"look","images":[{"mediaType":"image/png","data":"PNG"}],"files":[{"name":"a.pdf","mediaType":"application/pdf","data":"PDF"},{"name":"n.txt","mediaType":"text/plain","data":"TXT"}],"when":"now","cid":"CID"}', 'PUT /api/prefs {"draft":{"id":"A","text":""},"tab":"TAB"}'],
	draftTyped: ['PUT /api/prefs {"draft":{"id":"A","text":"half a thought"},"tab":"TAB"}'],
	slashPinned: ['PUT /api/prefs {"draft":{"id":"A","text":""},"tab":"TAB"}', 'POST /api/sessions/A/compact {"note":false}'], // /compact goes through build, after the turn (lib/compaction.mjs, 2026-12-13)
	rename: ['PUT /api/prefs {"draft":{"id":"A","text":""},"tab":"TAB"}', 'PATCH /api/sessions/A {"title":"new name"}'],
	clear: ['POST /api/sessions {"cwd":"/tmp/smoke","account":"personal"}'],
	rewindHere: ['POST /api/sessions/A/rewind {"userUuid":"u2"}'],
	rewindInPlace: ['POST /api/sessions/A/rewind {"userUuid":"u2","branch":false}'],
	fork: ['POST /api/sessions/A/fork {"userUuid":"u2"}'],
	firstMsg: ['POST /api/sessions/A/rewind {"userUuid":"u1","branch":false}'],
};
const clean = (s) => s.replace(/"tab":"[a-z0-9]+"/, '"tab":"TAB"').replace(/"cid":"[A-Za-z0-9_-]{8,64}"/, '"cid":"CID"') /* each send's message id (#114) */.replaceAll(A, 'A').replaceAll(PNG.toString('base64'), 'PNG').replaceAll(PDF.toString('base64'), 'PDF').replaceAll(TXT.toString('base64'), 'TXT');

const browser = await launch();
try {
	for (const run of ['desktop', 'phone']) {
		const kind = run;
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
		page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 3).join(' <- ')));
		let prefs = { drafts: { [A]: { text: 'restored draft', at: now + 5000 } } };
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
				[`/api/sessions/${A}`]: { status },
				[`GET /api/sessions/${A}/commands`]: { commands: [{ name: 'review', desc: 'Review the changes' }, { name: 'productivity:memory-notes', desc: 'Keep notes' }] }, // what an asleep chat's folder last had (lib/commands.mjs)
				[`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [{ id: 'chat', name: 'Normal chats', desc: '', segments: [] }] },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/prefs': () => prefs,
				'PUT /api/prefs': (r) => ({ at: now + 6000 }),
				[`POST /api/sessions/${A}/messages`]: {},
				[`PATCH /api/sessions/${A}`]: {},
				'POST /api/sessions': { id: A },
				[`POST /api/sessions/${A}/rewind`]: { id: A, text: 'the old words' },
				[`POST /api/sessions/${A}/fork`]: { id: A, text: 'the old words' },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }],
				[EVENTS]: [HELLO, { t: 'init', commands: ['review', 'cost', 'compact'] },
					{ t: 'user', uuid: 'u1', seq: 1, text: 'first words' }, { t: 'assistant', uuid: 'a1', seq: 2, blocks: [{ type: 'text', text: 'ok one' }] },
					{ t: 'user', uuid: 'u2', seq: 3, text: 'second words' }, { t: 'assistant', uuid: 'a2', seq: 4, blocks: [{ type: 'text', text: 'ok two' }] }, { t: 'caughtup' }] },
		});
		const mark = () => stub.calls.length;
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !/\/seen$/.test(c.path)).map((c) => clean(`${c.method} ${c.path} ${c.body || ''}`).trim());
		/* rename fires its draft-clear PUT and its PATCH at once: the order they reach the stub is the network's, so that one is compared as a set */
		const UNORDERED = new Set(['rename']), asSet = (a) => B([...a].sort());
		const same = (name, from) => { const got = sent(from); check(`${run}: ${name} sends ${B(EXPECT[name])}`, UNORDERED.has(name) ? asSet(got) === asSet(EXPECT[name]) : B(got) === B(EXPECT[name]), B(got)); };
		const val = () => page.evaluate(() => document.getElementById('input').value);
		const slash = () => page.evaluate(() => { const b = document.getElementById('slash'); return { hidden: b.hidden, items: [...b.querySelectorAll('.slitem')].map((x) => x.textContent), on: [...b.children].findIndex((x) => x.classList.contains('on')) }; });
		const draftPuts = (from) => stub.calls.slice(from).filter((c) => c.method === 'PUT' && c.path === '/api/prefs' && /"draft"/.test(c.body || ''));
		/* the draft is pushed 1.2 s after the last key: wait for that PUT to be recorded (soft: an unchanged draft sends none) instead of a fixed sleep */
		const drained = (from, text) => waitFor(() => draftPuts(from).some((c) => text === undefined || JSON.parse(c.body).draft.text === text), { timeout: 4000 });
		const clearBox = async () => { const f = mark(); await page.fill('#input', ''); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input'))); await drained(f, ''); };
		const typeIn = async (t) => { await page.fill('#input', ''); await page.focus('#input'); await page.keyboard.type(t); };
		const sendBtn = () => page.evaluate(() => { const b = document.getElementById('send'); return { text: b.dataset.mode === 'stop' ? '■' : '↑', disabled: b.disabled, label: b.getAttribute('aria-label') }; });

		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .user').count().then((n) => n >= 2));
		await page.waitForSelector('#input:not([disabled])');
		// a draft the server holds replaces the empty box at boot
		check(`${run}: the draft from the server's prefs fills the box`, Boolean(await waitFor(async () => (await val()) === 'restored draft')), await val());
		check(`${run}: with text in the box the button says Send`, B(await sendBtn()) === B({ text: '↑', disabled: false, label: 'Send' }), B(await sendBtn()));
		// a draft from another browser, by the feed
		await stub.push('/api/feed', { t: 'prefs', tab: 'other', draft: { id: A, text: 'typed elsewhere', at: now + 9000 } });
		check(`${run}: a draft from another browser (feed) replaces the box`, Boolean(await waitFor(async () => (await val()) === 'typed elsewhere')), await val());
		await clearBox();
		check(`${run}: empty box: the button is disabled`, (await sendBtn()).disabled === true);

		// grow: many lines make the box taller
		const h1 = await page.evaluate(() => document.getElementById('input').offsetHeight);
		await page.fill('#input', 'a\nb\nc\nd\ne\nf'); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input')));
		const h2 = await page.evaluate(() => document.getElementById('input').offsetHeight);
		check(`${run}: the box grows with its lines`, h2 > h1, `${h1} -> ${h2}`);
		await clearBox();

		// the draft is pushed 1.2 s after the last key
		let m = mark(); await typeIn('half a thought'); check(`${run}: the typed draft is pushed`, Boolean(await drained(m, 'half a thought')), B(draftPuts(m).map((c) => c.body))); same('draftTyped', m);
		await clearBox();

		// type and send (desktop: Enter; phone: the button)
		m = mark(); await typeIn('hello world');
		if (kind === 'desktop') await page.keyboard.press('Enter'); else await page.locator('#send').click();
		await sleep(500); same('plain', m);
		check(`${run}: the box is empty after a send`, (await val()) === '');

		// attachments: the + file input (an image, a PDF and another file), then a text
		m = mark();
		await page.setInputFiles('#file', [{ name: 'p.png', mimeType: 'image/png', buffer: PNG }, { name: 'a.pdf', mimeType: 'application/pdf', buffer: PDF }, { name: 'n.txt', mimeType: 'text/plain', buffer: TXT }]);
		check(`${run}: three thumbnails after picking three files`, Boolean(await waitFor(() => page.locator('#thumbs .thumb').count().then((n) => n === 3))), String(await page.locator('#thumbs .thumb').count()));
		check(`${run}: file chips carry their extension tag and size`, (await page.locator('#thumbs .thumb.file .fi').allTextContents()).join() === 'PDF,TXT' && /KB/.test(await page.locator('#thumbs .thumb.file small').first().textContent()));
		check(`${run}: attachments alone enable Send`, (await sendBtn()).disabled === false);
		await page.locator('#thumbs .thumb').nth(2).locator('button').click();
		check(`${run}: × removes one`, (await page.locator('#thumbs .thumb').count()) === 2);
		await page.setInputFiles('#file', [{ name: 'n.txt', mimeType: 'text/plain', buffer: TXT }]);
		await waitFor(() => page.locator('#thumbs .thumb').count().then((n) => n === 3));
		await typeIn('look');
		if (kind === 'desktop') await page.keyboard.press('Enter'); else await page.locator('#send').click();
		await sleep(500); same('attach', m);
		check(`${run}: the thumbnails clear after a send`, (await page.locator('#thumbs .thumb').count()) === 0);
		// paste and drop add files too
		await page.focus('#input');
		await page.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'pasted.txt', { type: 'text/plain' })); document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
		check(`${run}: paste adds a file`, Boolean(await waitFor(() => page.locator('#thumbs .thumb').count().then((n) => n === 1))));
		await page.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['y'], 'dropped.txt', { type: 'text/plain' })); document.getElementById('chat').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); });
		check(`${run}: drop adds a file`, Boolean(await waitFor(() => page.locator('#thumbs .thumb').count().then((n) => n === 2))));
		await page.locator('#thumbs .thumb button').first().click(); await page.locator('#thumbs .thumb button').first().click();
		await sleep(200);

		if (kind === 'desktop') {
			// the slash list by keyboard
			await typeIn('/'); let s = await slash();
			check('desktop: "/" lists the pinned, rename and the session commands, nothing highlighted', B(s.items.map((x) => x.split(/[a-z ]{0,}/)[0] || x).length) !== '0' && s.items[0].startsWith('/compact') && s.items.some((x) => x.startsWith('/rename')) && s.items.some((x) => x.startsWith('/review')) && s.on === -1 && !s.hidden, B(s));
			await page.keyboard.press('ArrowDown'); s = await slash(); check('desktop: ↓ highlights the first', s.on === 0, B(s));
			await page.keyboard.press('ArrowDown'); s = await slash(); check('desktop: ↓ again goes to the second', s.on === 1);
			await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); s = await slash(); check('desktop: ↑ from the first wraps to the last', s.on === s.items.length - 1);
			await page.keyboard.press('Escape'); s = await slash(); check('desktop: Esc closes the list and keeps the text', s.hidden && (await val()) === '/');
			await typeIn('/co'); s = await slash(); check('desktop: typing filters', s.items.length === 3 && s.items.every((x) => /^\/co/.test(x)), B(s)); // /compact, /compact-note (build's own, 2026-12-13), /cost
			await page.keyboard.press('Tab'); check('desktop: Tab completes the first row into the box and does not send', (await val()) === '/compact ' && (await slash()).hidden);
			await typeIn('/cos'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
			check('desktop: Enter on a highlighted row picks it (not pinned: only completes)', (await val()) === '/cost ' && (await slash()).hidden);
			m = mark(); await typeIn('/compact'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(500); same('slashPinned', m);
			// a tap on a row completes it too
			await typeIn('/mem'); check('desktop: a skill the chat\'s stream did not name is listed, found by a later word, with its description', Boolean(await waitFor(async () => B((await slash()).items) === B(['/productivity:memory-notesKeep notes']))), B(await slash()));
			await typeIn('/rev'); await page.locator('#slash .slitem').first().click(); check('desktop: a tap on a row completes it', (await val()) === '/review ');
			// /rename with a name
			m = mark(); await typeIn('/rename new name'); await page.keyboard.press('Enter'); await sleep(500); same('rename', m);
			check('desktop: /rename empties the box', (await val()) === '');
			// /clear starts a new chat in the same project
			m = mark(); await typeIn('/clear'); await page.keyboard.press('Enter'); await sleep(500); same('clear', m);
			// /model opens the settings sheet
			await typeIn('/model'); await page.keyboard.press('Enter');
			check('desktop: /model opens a sheet and empties the box', Boolean(await waitFor(() => page.locator('#sheet:not([hidden])').count().then((n) => n > 0))) && (await val()) === '');
			await page.keyboard.press('Escape'); await waitFor(() => page.locator('#sheet:not([hidden])').count().then((n) => n === 0));
			await page.fill('#input', ''); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input'))); await page.locator('#log').click({ position: { x: 5, y: 5 } }).catch(() => {});
		}

		// the Esc Esc picker
		await page.focus('#input'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
		check(`${run}: Esc Esc opens the rewind picker with the messages, the newest chosen`, Boolean(await waitFor(() => page.locator('#slash .rwitem').count().then((n) => n === 2))) && (await page.locator('#slash .rwitem.on .rwt').textContent()) === 'second words' && (await page.locator('#log .user.rw-target').count()) === 1);
		await page.keyboard.press('ArrowUp'); check(`${run}: ↑ chooses the older message`, (await page.locator('#slash .rwitem.on .rwt').textContent()) === 'first words');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		const labels = await page.locator('#slash .rwitem b').allTextContents();
		check(`${run}: Enter shows that message's options`, B(labels) === B(['Rewind to here', 'Rewind and restore files', 'Rewind in place', 'Fork from here', 'Pin message', 'Copy']), B(labels));
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
		check(`${run}: ↓ walks the options`, (await page.locator('#slash .rwitem.on b').textContent()) === 'Rewind in place');
		await page.keyboard.press('Escape'); check(`${run}: Esc steps back to the list`, (await page.locator('#slash .rwitem').count()) === 2);
		await page.keyboard.press('Escape'); check(`${run}: Esc again closes it and clears the mark`, (await page.locator('#slash').evaluate((e) => e.hidden)) && (await page.locator('#log .user.rw-target').count()) === 0);
		// pick from the picker: ArrowLeft goes back, a tap on an option runs it
		await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForSelector('#slash .rwitem');
		await page.keyboard.press('Enter'); await page.keyboard.press('ArrowLeft'); check(`${run}: ← steps back too`, (await page.locator('#slash .rwitem').count()) === 2);
		m = mark(); await page.locator('#slash .rwitem').nth(1).click(); await page.locator('#slash .rwitem b', { hasText: 'Rewind in place' }).click(); await sleep(600); same('rewindInPlace', m);
		check(`${run}: rewinding puts the old words back in the box`, Boolean(await waitFor(async () => (await val()) === 'the old words')), await val());
		await clearBox();
		// the first message has no Fork
		await page.focus('#input'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForSelector('#slash .rwitem');
		await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
		check(`${run}: the first message's options have no Fork`, B(await page.locator('#slash .rwitem b').allTextContents()) === B(['Rewind to here', 'Rewind and restore files', 'Rewind in place', 'Pin message', 'Copy']));
		m = mark(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(600); same('firstMsg', m);
		await clearBox();

		// a message's action sheet (right click on the bubble)
		await page.locator('#log .user .bubble', { hasText: 'second words' }).click({ button: 'right' });
		// the six options of the message come at once; the three link options (js/item-links.js) are added a moment later, so 6 is only a passing state
		const sheetLabels = () => page.locator('#sheet:not([hidden]) .opt b').allTextContents();
		const BASE6 = ['Rewind to here', 'Rewind and restore files', 'Rewind in place', 'Fork from here', 'Pin message', 'Copy'];
		const actLabels = () => page.evaluate(() => [...document.querySelectorAll('#sheet:not([hidden]) .opt b')].filter((b) => !b.closest('.msglinks')).map((b) => b.textContent)); // the message's own actions: exactly these six (its link options come after, in .msglinks)
		const sixOpts = () => waitFor(async () => (await sheetLabels()).length >= 6, { timeout: 10000 });
		check(`${run}: right-clicking a message opens its sheet with the options`, Boolean(await sixOpts()) && B((await sheetLabels()).slice(0, 6)) === B(BASE6) && B(await actLabels()) === B(BASE6) && /Your message/.test(await page.locator('#sheet').innerText()), B(await sheetLabels()));
		m = mark(); await page.locator('#sheet .opt', { hasText: 'Fork from here' }).click(); await sleep(600); same('fork', m);
		check(`${run}: fork closes the sheet and refills the box`, (await page.locator('#sheet:not([hidden])').count()) === 0 && Boolean(await waitFor(async () => (await val()) === 'the old words')));
		await clearBox();
		await page.locator('#log .user .bubble', { hasText: 'second words' }).click({ button: 'right' });
		await sixOpts();
		m = mark(); await page.locator('#sheet .opt', { hasText: 'Rewind to here' }).click(); await sleep(800); same('rewindHere', m);
		await clearBox();
		await page.locator('#log .user .bubble', { hasText: 'second words' }).click({ button: 'right' });
		await sixOpts();
		await page.locator('#sheet .opt', { hasText: /^Copy$/ }).click(); await sleep(200); // the message's text (the sheet also lists Copy link…, js/item-links.js)
		check(`${run}: Copy closes the sheet and toasts`, (await page.locator('#sheet:not([hidden])').count()) === 0);
		check(`${run}: no console or page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.context().close();
	}
	// Accessor and busy paths: stuck / ACCENT accessors in initComposer's ctx, pushQueued, Stop / Send now, /rename alone, first-run accent push
	{
		const long = (i) => `reply ${i} ` + 'words that take up room in the transcript so it scrolls. '.repeat(12);
		const history = [];
		for (let i = 1; i <= 24; i++) { history.push({ t: 'user', uuid: `u${i}`, seq: i * 2 - 1, text: `message ${i}` }); history.push({ t: 'assistant', uuid: `a${i}`, seq: i * 2, blocks: [{ type: 'text', text: long(i) }] }); }
		
			const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
			page.on('pageerror', (e) => console.log('   pageerror stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
			await page.addInitScript(() => { try { if (!sessionStorage.getItem('probe')) { localStorage.setItem('accent', '#3366ff'); sessionStorage.setItem('probe', '1'); } } catch {} });
			const stub = await installStub(page, {
				api: {
					'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
					[`/api/sessions/${A}`]: { status },
					[`/api/sessions/${A}/older`]: { events: [], older: 0 },
					'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
					'GET /api/prefs': { drafts: {} },
					'PUT /api/prefs': () => ({ at: now + 6000 }),
					[`POST /api/sessions/${A}/messages`]: {},
					[`POST /api/sessions/${A}/push`]: { sent: false, reason: 'slot' },
					[`POST /api/sessions/${A}/autoname`]: { title: 'Auto title' },
				},
				streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, ...history, { t: 'caughtup' }] },
			});
			const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !/\/seen$/.test(c.path)).map((c) => `${c.method} ${c.path.replaceAll(A, 'A')} ${(c.body || '').replace(/"tab":"[a-z0-9]+"/, '"tab":"TAB"').replace(/"cid":"[A-Za-z0-9_-]{8,64}"/, '"cid":"CID"').replaceAll(A, 'A')}`.trim());
			await page.goto(stub.url(`#/s/${A}`));
			await waitFor(() => page.locator('#log .user').count().then((n) => n >= 24));
			await page.waitForSelector('#input:not([disabled])'); await sleep(800);
		
			// ACCENT getter: first run (the server has no accent): this browser's colour becomes the shared one
			const boot = sent(0);
			check('prefsSync pushes this browser\'s accent on first run (st.ACCENT getter)', boot.includes('PUT /api/prefs {"accent":"#3366ff","tab":"TAB"}'), JSON.stringify(boot));
		
			// stuck: read up (wheel), send, then a reply arrives: the view follows the end again (submit sets stuck)
			const box = await page.locator('#log').boundingBox();
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -1500); await sleep(400);
			const up = await page.evaluate(() => ({ jump: document.getElementById('jump').hidden, gap: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }));
			check('precondition: reading up shows the jump button', up.jump === false && up.gap > 200, JSON.stringify(up));
			let m = stub.calls.length;
			await page.focus('#input'); await page.keyboard.type('hi'); await page.keyboard.press('Enter'); await sleep(400);
			check('the send went out', sent(m)[0] === 'POST /api/sessions/A/messages {"text":"hi","images":[],"files":[],"when":"now","cid":"CID"}', JSON.stringify(sent(m)));
			await stub.push(EVENTS, { t: 'assistant', uuid: 'a99', seq: 99, blocks: [{ type: 'text', text: 'a new reply after the send' }] }); await sleep(900);
			const down = await page.evaluate(() => ({ jump: document.getElementById('jump').hidden, gap: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }));
			check('after his send the next reply pulls the view to the end (st.stuck setter)', down.jump === true && down.gap < 40, JSON.stringify(down));
		
			// busy: Stop / Send now, and Enter on an empty box pushes the oldest queued message
			await stub.push(EVENTS, { t: 'status', status: { ...status, state: 'running', queued: [{ id: 'q1', text: 'later words', at: now }] } }); await sleep(400);
			const btn = () => page.evaluate(() => { const b = document.getElementById('send'); return { text: b.dataset.mode === 'stop' ? '■' : '↑', label: b.getAttribute('aria-label'), disabled: b.disabled, ph: document.getElementById('input').placeholder }; });
			let b = await btn(); check('busy and empty: the button is Stop', b.text === '■' && b.label === 'Stop' && !b.disabled && b.ph === 'Add a message', JSON.stringify(b));
			m = stub.calls.length; await page.focus('#input'); await page.keyboard.press('Enter'); await sleep(500);
			check('Enter on an empty box while busy pushes the queued message', JSON.stringify(sent(m)) === JSON.stringify(['POST /api/sessions/A/push {"id":"q1"}']), JSON.stringify(sent(m)));
			check('the push toast says it waits for a slot', /Moved to the front\. It goes out when a slot frees\./.test(await page.locator('#toast, .toast').allTextContents().then((t) => t.join(' | '))), await page.locator('#toast, .toast').allTextContents().then((t) => t.join(' | ')));
			await page.keyboard.type('more'); b = await btn(); check('busy with text: the button is Send now', b.text === '↑' && b.label === 'Send now', JSON.stringify(b));
			await page.fill('#input', ''); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input'))); await sleep(1500);
			await stub.push(EVENTS, { t: 'status', status }); await sleep(300);
		
			// /rename alone: Haiku names the chat
			m = stub.calls.length; await page.focus('#input'); await page.keyboard.type('/rename'); await page.keyboard.press('Enter'); await sleep(700);
			check('/rename alone asks for a name (autoname)', JSON.stringify(sent(m).sort()) === JSON.stringify(['POST /api/sessions/A/autoname', 'PUT /api/prefs {"draft":{"id":"A","text":""},"tab":"TAB"}']), JSON.stringify(sent(m)));
			check('…and toasts the new name', /Renamed: Auto title/.test(await page.locator('#toast, .toast').allTextContents().then((t) => t.join(' | '))));
		
			// ACCENT setter: another browser's accent (feed) is kept in app.js's ACCENT, so the board repaints with it
			await stub.push('/api/feed', { t: 'prefs', tab: 'other', accent: { v: '#ff0000', at: now + 10000 } }); await sleep(400);
			await page.evaluate(() => { location.hash = '#/board'; }); await sleep(800);
			const acc = await page.evaluate(() => ({ accent: document.documentElement.style.getPropertyValue('--accent'), base: document.documentElement.style.getPropertyValue('--accent-base'), ls: localStorage.getItem('accent'), hash: location.hash }));
			check('a feed accent becomes the page accent and survives a route change (st.ACCENT setter)', acc.accent === '#ff0000' && acc.base === '#ff0000' && acc.ls === '#ff0000', JSON.stringify(acc));
			check('no console or page errors', stub.errors.length === 0, stub.errors.join(' | '));
			await page.context().close();
	}
} finally { await browser.close(); }
summary();
