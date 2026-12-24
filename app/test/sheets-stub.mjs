// Stubbed-page check of the sheet framework and the chat's own sheets, no server: node test/sheets-stub.mjs
// Opens each sheet on phone and desktop, works its keyboard (arrows, Enter, 1-9, Esc, Backspace) and records the requests sent: the row
// menu (keyList) and Rename, the chat's settings sheet (rename, pin, Move with its folder list, public link, model and permission radio
// lists, the system prompt box, Fork, Sleep, Archive), New chat (project list, typing goes to Quick thought), Quick thought, the
// message sheet, the Archive sheet and the shortcuts sheet, plus Esc, the scrim and (phone) a swipe down closing the sheet. Written on the
// single-file app.js and kept as the characterisation test while the sheets move out of it (public/js/sheets.js, public/js/chat-sheets.js).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }, { value: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high'] }, { value: 'haiku', name: 'Haiku', noEffort: true }];
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null, account: 'personal' };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: MODELS };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: 'the smoke folder' }, { name: 'other', path: '/tmp/other', hint: 'another folder' }, { name: 'third', path: '/tmp/third', hint: '' }];

const fold = (show) => ({ name: show.split('/').pop(), path: show.replace('~', '/home/t'), show });
const FOLDERS = { '~/slow': { delay: 600, dir: '/home/t', base: '/home/t/slow', exists: false, items: [fold('~/slowdir')] }, '~/code/new/': { dir: '/home/t/code/new', base: '/home/t/code/new', exists: false, items: [] }, '~/co': { dir: '/home/t', base: '/home/t/co', exists: false, items: [fold('~/code'), fold('~/conf')] }, '~/code/': { dir: '/home/t/code', base: '/home/t/code', exists: true, items: [fold('~/code/app')] }, 'other/deepone/': { dir: '/tmp/other/deepone', base: '/tmp/other/deepone', exists: true, items: [] } };
const browser = await launch();
try {
	await Promise.all(['desktop', 'phone'].map(async (kind) => {
		const context = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context.newPage();
		page.on('dialog', (d) => d.accept());
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => (/scope=archive/.test(r.url) ? { sessions: [row(B, 'Old archived chat', now - 1e6)] } : { sessions: [row(A, 'Smoke chat', now)] }),
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/projects': { projects: PROJECTS, root: '/ws', nested: [{ name: 'other/deepone', path: '/tmp/other/deepone', parent: 'other' }] },
				'GET /api/folders': async (r) => { const q = r.url.searchParams.get('q'); if (!FOLDERS[q]) await sleep(500); else if (FOLDERS[q].delay) await sleep(FOLDERS[q].delay); return FOLDERS[q] || { dir: '/', base: '/x', exists: false, items: [] }; }, // unknown text answers late: stale rows must not be pickable 'GET /api/models': { models: MODELS },
				'GET /api/share': { enabled: true, links: [] }, 'GET /api/prompts': { segments: [{ id: 's1', name: 'Seg one', text: 'text of seg one' }], kinds: [{ id: 'chat', name: 'Normal chats', segments: ['s1'] }] },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'POST /api/concierge/thought': { to: 'concierge', queued: false },
				'POST /api/sessions': { id: B }, [`POST /api/sessions/${A}/autoname`]: { title: 'Named by Haiku' }, [`POST /api/sessions/${A}/move`]: { cwd: '/tmp/other', account: 'personal', project: 'other' },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u0', text: 'the first message' }, { t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: 'ok' }] }, { t: 'user', uuid: 'u1', text: 'a message to rewind' }, { t: 'caughtup' }] },
		});
		const mark = () => stub.calls.length;
		const sent = (from) => stub.calls.slice(from).filter((c) => !/\/seen$|\/api\/previews$/.test(c.path)).filter((c) => c.method !== 'GET' || /scope=archive|\/api\/projects|\/api\/share|\/api\/prompts/.test(c.path + (c.query || ''))).map((c) => `${c.method} ${c.path}${c.query || ''} ${c.body || ''}`.trim());
		const same = async (name, from, want) => { await waitFor(() => sent(from).length >= want.length, { timeout: 2500, every: 40 }); await sleep(want.length ? 80 : 250); const got = sent(from); check(`${kind}: ${name} sends ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got)); };
		const isOpen = () => page.locator('#sheet:not([hidden])').count().then((n) => n === 1);
		const closed = () => waitFor(() => isOpen().then((o) => !o), { timeout: 2000 });
		const opened = async () => { const o = await waitFor(isOpen, { timeout: 3000 }); await sleep(250); return o; }; // the sheet's own focus lands a frame later
		const hl = () => page.locator('#sheet .optc.hl').first().innerText().catch(() => '');
		const sheetText = () => page.locator('#sheet').innerText().catch(() => '');
		const focusIs = (sel) => page.evaluate((s) => Boolean(document.activeElement?.matches(s)), sel);
		const key = async (k) => { await page.keyboard.press(k); await sleep(120); };
		const type = async (t) => { await page.keyboard.type(t); await sleep(120); };
		const menu = async () => { if (kind === 'phone') await page.locator('#menu').click(); await sleep(150); }; // the drawer button is only there on a phone
		const closeIt = async () => { if (await isOpen()) { await key('Escape'); await closed(); } };

		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 1));
		await waitFor(() => page.locator('#log .user').count().then((c) => c >= 1));
		await sleep(250);
		let m;

		// ---- the row menu (keyList: no filter, 1-9 and arrows) and Rename
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu');
		check(`${kind}: the row menu opens as a sheet with a key list`, Boolean(await opened()) && (await page.locator('#sheet .keylist.rowmenu .optc').count()) >= 3);
		check(`${kind}: the first row is highlighted and numbered`, /Pin/.test(await hl()) && (await page.locator('#sheet .optc kbd.kn').count()) >= 3);
		await key('ArrowDown'); check(`${kind}: ArrowDown moves the highlight`, /Pin project/.test(await hl()), await hl());
		await key('ArrowUp'); await key('ArrowUp'); check(`${kind}: ArrowUp wraps to the last row`, /Archive/.test(await hl()), await hl());
		await key('Escape'); check(`${kind}: Esc closes the sheet`, Boolean(await closed()));
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened();
		await sleep(150); m = mark(); await key('1'); await sleep(150);
		await same('the digit 1 on the row menu (Pin)', m, [`PATCH /api/sessions/${A} {"pinned":true}`]);
		check(`${kind}: picking closes the sheet`, Boolean(await closed()));
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened();
		await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowUp'); await key('Enter'); await sleep(200); // Pin, Pin project, Move to section…, Rename
		check(`${kind}: Enter on Rename opens the rename sheet with the name selected and focused`, Boolean(await opened()) && /Rename/.test(await sheetText()) && await focusIs('#sheet input.field'));
		await page.keyboard.press('Control+a'); await type('Renamed chat'); m = mark(); await key('Enter'); await sleep(200);
		await same('Enter in the rename box', m, [`PATCH /api/sessions/${A} {"title":"Renamed chat"}`]);
		check(`${kind}: it closes after saving`, Boolean(await closed()));
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened(); await key('4'); await opened(); /* 4 = Rename (Pin, Pin project, Move to section…, Rename) */
		m = mark(); await key('Enter'); await sleep(200);
		await same('Enter on an unchanged name', m, []);
		check(`${kind}: an unchanged name just closes`, Boolean(await closed()));
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened(); await key('4'); await opened(); /* Rename */
		await page.locator('#sheet .namerow input').fill('By the button'); m = mark(); await page.locator('#sheet .namerow .btn', { hasText: 'Save' }).click(); await sleep(200);
		await same('the Save button', m, [`PATCH /api/sessions/${A} {"title":"By the button"}`]);
		await closed();

		// ---- the scrim closes a sheet; the close button too
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened();
		await page.locator('#sheet .sheet-close').click(); check(`${kind}: the close button closes the sheet`, Boolean(await closed()));
		await page.locator('#sessions .srow').first().dispatchEvent('contextmenu'); await opened();
		await page.locator('#sheet-scrim').click({ position: { x: 5, y: 5 }, force: true }); check(`${kind}: the scrim closes the sheet`, Boolean(await closed()));
		check(`${kind}: the page is no longer inert`, await page.evaluate(() => !document.getElementById('app').inert));

		// ---- the chat's settings sheet
		await page.keyboard.press('Control+m'); await sleep(150);
		check(`${kind}: Ctrl+M opens the settings sheet focused on the current model`, Boolean(await opened()) && /This chat/.test(await sheetText()) && await focusIs('#sheet [data-value]'));
		check(`${kind}: it holds the public link row, the model and permission lists, the closed Mark row and the system prompt`, (await waitFor(() => page.locator('#sheet .sharelist #share-link').count().then((c) => c === 1)) !== false) && (await page.locator('#sheet [role=radiogroup]').count()) === 2 && (await page.locator('#sheet #mark-row[aria-expanded=false]').count()) === 1 && (await page.locator('#chat-prompt').count()) === 1, String(await page.locator('#sheet [role=radiogroup]').count()));
		await waitFor(() => page.locator('#share-link .mstate').innerText().then((t) => t === 'Off'));
		await page.locator('#share-link').click(); // its own row, opened with a tap (js/share-sheet.js)
		await waitFor(() => page.locator('#share-make').count().then((c) => c === 1));
		m = mark(); await page.locator('#share-make').click(); await sleep(120);
		await same('Make a public link', m, [`POST /api/sessions/${A}/share {"on":true}`]);
		await page.locator('#chat-prompt').fill('Answer in Spanish'); m = mark(); await page.locator('#sheet .btn.go', { hasText: 'Save' }).click(); await sleep(120);
		await same('saving the chat prompt', m, [`PATCH /api/sessions/${A} {"systemPrompt":"Answer in Spanish"}`]);
		await page.locator('#sheet .pseg-name').first().click(); await sleep(100);
		check(`${kind}: a shared segment unfolds to read`, /text of seg one/.test(await sheetText()));
		await page.locator('#sheet .optc[data-value=opus]').focus(); await sleep(150);
		check(`${kind}: focusing a model row moves the pending model (the slider follows)`, (await page.locator('#sheet .effstop').count()) === 4);
		await key('ArrowRight'); await key('ArrowRight');
		m = mark(); await key('Enter'); await sleep(120);
		await same('Enter applies the pending model and effort', m, [`PATCH /api/sessions/${A} {"model":"opus","effort":"medium"}`]);
		check(`${kind}: and closes the sheet`, Boolean(await closed()));
		await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .optc[data-value=haiku]').click(); await sleep(120);
		await same('a click on a model row', m, [`PATCH /api/sessions/${A} {"model":"haiku"}`]);
		await closed(); await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet [role=radiogroup][aria-label="Permission level"] .optc').first().click(); await sleep(120);
		check(`${kind}: a click on a permission level sends the mode`, sent(m).length === 1 && /^PATCH .* \{"mode":"/.test(sent(m)[0]), JSON.stringify(sent(m)));
		await closed(); await page.keyboard.press('Control+m'); await sleep(150);
		// the name has a row of its own, the buttons the rows under it (Ben, 2026-11-27)
		const lay = await page.evaluate(() => { const n = document.querySelector('#sheet .namerow'), f = n?.querySelector('input.field'), b = document.querySelector('#sheet .chatbtns'); if (!n || !f || !b) return null; const fr = f.getBoundingClientRect(), nr = n.getBoundingClientRect(), br = b.getBoundingClientRect(); return { kids: n.children.length, full: fr.width >= nr.width - 60, below: br.top >= fr.bottom, btns: [...document.querySelectorAll('#sheet .chatbtns .btn')].map((x) => x.textContent) }; });
		check(`${kind}: the settings sheet's name field shares its row only with the Auto-rename icon, the buttons below it`, lay?.kids === 2 && lay.full && lay.below, JSON.stringify(lay));
		check(`${kind}: the button rows are Organise (Pin, Move, Pin project, Section, Archive) and Open (Fork, Files, Terminal, Desktop, Meeting, Secrets, Notifications)`, JSON.stringify(lay?.btns) === JSON.stringify(['Pin', 'Move', 'Pin project', 'Section', 'Archive', 'Fork', 'Files', 'Terminal', 'Desktop', 'Meeting', 'Secrets', 'Notifications']), JSON.stringify(lay?.btns));
		m = mark(); await page.locator('#sheet .namerow .autoname').click(); await sleep(150);
		await same('Auto-rename (the /rename path)', m, [`POST /api/sessions/${A}/autoname`]);
		check(`${kind}: Auto-rename closes the sheet and toasts the new name`, Boolean(await closed()) && Boolean(await waitFor(() => page.evaluate(() => document.getElementById('toast').textContent.includes('Named by Haiku')), { timeout: 2000 })));
		await page.keyboard.press('Control+m'); await sleep(150);
		await page.locator('#sheet .namerow input.field').first().fill('Via settings'); m = mark();
		await page.keyboard.press('Enter'); await sleep(120);
		await same('Enter in the settings sheet name field', m, [`PATCH /api/sessions/${A} {"title":"Via settings"}`]);
		await closed(); await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .chatbtns .btn', { hasText: /^Pin$/ }).click(); await sleep(120);
		await same('Pin in the settings sheet', m, [`PATCH /api/sessions/${A} {"pinned":true}`]);
		await closed(); await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .btn', { hasText: 'Fork' }).click(); await sleep(150);
		await same('Fork', m, [`POST /api/sessions/${A}/fork {}`]);
		await closed(); await closeIt(); await page.goto(stub.url(`#/s/${A}`)); await sleep(800);
		await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .btn', { hasText: 'Sleep now' }).click(); await sleep(150);
		await same('Sleep now', m, [`POST /api/sessions/${A}/sleep {}`]);
		await closed(); await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .btn', { hasText: /^Archive$/ }).click(); await sleep(150);
		check(`${kind}: Archive in the settings sheet closes it and asks the server`, Boolean(await closed()) && sent(m).some((s) => /^PATCH .*archived/.test(s)), JSON.stringify(sent(m)));
		await page.goto(stub.url(`#/s/${A}`)); await sleep(1000); await page.reload(); await sleep(1200);
		await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet #compact-now').evaluate((b) => b.click()); await sleep(150); // js/compaction.js: loads with the sheet
		check(`${kind}: Compact now closes the sheet and asks build to compact (after the turn)`, Boolean(await closed()) && sent(m).some((s) => /^POST \/api\/sessions\/[^/]+\/compact \{"note":false\}/.test(s)), JSON.stringify(sent(m)));
		// the title and the meta line open the same sheet
		await page.locator('#titlebox').click(); await sleep(150);
		check(`${kind}: a tap on the title opens the settings sheet`, Boolean(await opened()) && /This chat/.test(await sheetText()));
		await closeIt();

		// ---- Move (folder list, filter, Backspace back)
		await page.keyboard.press('Control+m'); await sleep(150);
		m = mark(); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		check(`${kind}: Move lists the folders in a filter list, on the chat's own folder (nested ones hidden until typed)`, /Move chat/.test(await sheetText()) && /Project/i.test(await sheetText()) && (await page.locator('#sheet .optc').count()) === 4 && /smoke/.test(await hl()) && await focusIs('#sheet input.kfilter'), `${await sheetText()} | ${await page.locator('#sheet .optc').count()} | ${await hl()}`);
		check(`${kind}: Move's first row is New folder`, /New folder/.test(await page.locator('#sheet .optc').first().innerText()));
		await type('oth'); check(`${kind}: typing filters the folders (New folder stays)`, (await page.locator('#sheet .optc').count()) === 2 && /other/.test(await hl()));
		await same('opening the Move list', m, [`GET /api/projects?nested=1`]);
		m = mark(); await key('Enter'); await sleep(150);
		await same('Enter on a folder', m, [`POST /api/sessions/${A}/move {"cwd":"/tmp/other","account":"personal"}`]);
		await closeIt();
		// any folder (2026-11-30): a name matching nothing leaves the New folder row, which says where it goes; Enter moves with create
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		await type('brandnew');
		check(`${kind}: a new name leaves only New folder, highlighted, naming the workspace folder`, (await page.locator('#sheet .optc').count()) === 1 && /New folder[\s\S]*\/ws\/brandnew/.test(await hl()), await hl());
		m = mark(); await key('Enter'); await sleep(150);
		await same('Enter on New folder', m, [`POST /api/sessions/${A}/move {"cwd":"brandnew","account":"personal","create":true}`]);
		await closeIt();
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		await type('~/code/x');
		check(`${kind}: a ~ path is shown as typed`, /~\/code\/x/.test(await hl()), await hl());
		await closeIt();
		// path completion and fuzzy matching (2026-11-30)
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		await type('thr'); check(`${kind}: a fuzzy filter finds a folder by letters in order (thr -> third)`, /third/.test(await hl()), await hl());
		await page.keyboard.press('Control+a'); await key('Backspace');
		await type('~/co'); await sleep(250);
		check(`${kind}: a path lists the folders that complete it, the first highlighted`, (await page.locator('#sheet .optc').count()) === 3 && /^~\/code/.test(await hl()), await sheetText());
		if (kind === 'desktop') { await key('Tab'); } else { await page.locator('#sheet .optc.hl .kfill').click(); }
		await sleep(300);
		check(`${kind}: ${kind === 'desktop' ? 'Tab' : 'the › button'} completes into that folder and lists it first, then what is inside it`, (await page.locator('#sheet input.kfilter').inputValue()) === '~/code/' && /^~\/code\s+this folder/.test(await hl()) && (await page.locator('#sheet .optc', { hasText: '~/code/app' }).count()) === 1, await sheetText());
		await key('ArrowDown'); check(`${kind}: ↓ reaches the folder inside`, /^~\/code\/app/.test(await hl()), await hl());
		m = mark(); await key('Enter'); await sleep(150);
		await same('Enter on a completed folder', m, [`POST /api/sessions/${A}/move {"cwd":"/home/t/code/app","account":"personal"}`]);
		await closeIt();
		// nested projects (Ben, 2026-12-16): found by their own name once typed; Tab on a project row completes it into the box
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		await type('deepo'); check(`${kind}: a nested project shows once typed, matched on its own name`, /^other\/deepone/.test(await hl()) && /inside other/.test(await hl()), await sheetText());
		if (kind === 'desktop') { await key('Tab'); } else { await page.locator('#sheet .optc.hl .kfill').click(); }
		await sleep(300);
		check(`${kind}: Tab on a project row puts it in the box as a folder, itself first`, (await page.locator('#sheet input.kfilter').inputValue()) === 'other/deepone/' && /this folder/.test(await hl()), await sheetText());
		m = mark(); await key('Enter'); await sleep(150);
		await same('Enter on the completed nested project', m, [`POST /api/sessions/${A}/move {"cwd":"/tmp/other/deepone","account":"personal"}`]);
		await closeIt();
		// races (review): rows for an older text are not shown or picked; Enter before the answer waits for it
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		await type('~/co'); await sleep(250); await type('x');
		check(`${kind}: typing on dims the older text's rows at once; none of them is highlighted or pickable`, (await page.locator('#sheet .optc.stale', { hasText: '~/code' }).count()) === 1 && (await page.locator('#sheet .optc:not(.stale)', { hasText: '~/code' }).count()) === 0 && !/~\/code/.test(await hl()), await page.locator('#sheet .optlist').innerHTML());
		m = mark(); await key('Enter'); await sleep(80); check(`${kind}: Enter on dimmed rows waits (nothing sent)`, sent(m).length === 0, JSON.stringify(sent(m)));
		await page.keyboard.press('Control+a'); await key('Backspace');
		m = mark(); await page.keyboard.type('~/slow'); await key('Enter'); await sleep(100);
		check(`${kind}: Enter before the folders came sends nothing yet`, sent(m).length === 0, JSON.stringify(sent(m)));
		await same('the held Enter, once the folders came', m, [`POST /api/sessions/${A}/move {"cwd":"/home/t/slowdir","account":"personal"}`]);
		await closeIt();
		await page.keyboard.press('Control+m'); await sleep(150); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await sleep(150);
		m = mark(); await key('Enter'); await sleep(120);
		check(`${kind}: the folder it is already in is refused with a toast`, sent(m).length === 0 && Boolean(await closed()));
		await closeIt();

		// ---- New: the Quick thought box first (Ben's board, 2026-12-06); ⌃N in it opens the project list (the chip is gone since 2026-12-11)
		// (quick thought row, filter-less digits), where typing goes back to Quick thought
		const newList = async () => { await menu(); await page.locator('#new').click(); await opened(); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await opened(); await waitFor(() => sheetText().then((t) => /New chat in/.test(t)), { timeout: 3000 }); };
		await menu();
		m = mark(); await page.locator('#new').click(); await sleep(200);
		check(`${kind}: New opens the Quick thought box, focused`, Boolean(await opened()) && (await page.locator('#sheet .thoughtsheet').count()) === 1 && await focusIs('#sheet textarea.thought'), await sheetText());
		check(`${kind}: the box no longer shows "New chat in a project" (Ben, 2026-12-11)`, !/New chat in a project/.test(await sheetText()) && (await page.locator('#sheet #thought-chat').count()) === 0, await sheetText());
		await same('opening New', m, []);
		await type('draft from the box');
		m = mark(); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await sleep(200);
		check(`${kind}: ⌃N opens the folder list with Quick thought first`, Boolean(await opened()) && /New chat in/.test(await sheetText()) && /Quick thought/.test(await page.locator('#sheet .optc').first().innerText()), await sheetText());
		await same('⌃N', m, [`GET /api/projects`]);
		await key('Backspace'); await sleep(150);
		check(`${kind}: Backspace on the folder list goes back to the box with the text`, (await page.locator('#sheet textarea.thought').inputValue().catch(() => '')) === 'draft from the box' && await focusIs('#sheet textarea.thought'), await sheetText());
		m = mark(); await page.keyboard.press(kind === 'phone' ? 'Alt+n' : 'Control+n'); await sleep(250);
		check(`${kind}: ${kind === 'phone' ? '⌥N' : '⌃N'} in the box opens the folder list too`, /New chat in/.test(await sheetText()), await sheetText());
		await same('the key', m, [`GET /api/projects`]);
		check(`${kind}: the highlight starts on the most recent folder, after Quick thought`, /smoke|other|third/.test(await hl()), await hl());
		if (kind === 'desktop') check(`desktop: the hint line names the keys`, /↑↓ choose/.test(await sheetText()));
		await key('ArrowDown'); await key('ArrowUp');
		m = mark(); await key('Enter'); await sleep(350);
		check(`${kind}: Enter on the highlighted folder starts a chat there`, sent(m).length >= 1 && /^POST \/api\/sessions \{"cwd":"\/tmp\/(smoke|other|third)","account":"personal"\}$/.test(sent(m)[0]) && sent(m).slice(1).every((x) => /\/seen /.test(x)), JSON.stringify(sent(m)));
		check(`${kind}: and the page opens it`, /#\/s\//.test(await page.evaluate(() => location.hash)));
		check(`${kind}: what was typed in the box is the new chat's draft, not sent`, await page.evaluate(() => { const id = location.hash.slice(4); return localStorage.getItem(`draft:${id}`) === 'draft from the box' && document.getElementById('input').value === 'draft from the box'; }), await page.evaluate(() => document.getElementById('input').value));
		await closeIt(); await page.goto(stub.url(`#/s/${A}`)); await sleep(800);
		await newList();
		await type('thi'); check(`${kind}: typing filters, the matching folder stays highlighted`, (await page.locator('#sheet .optc').count()) === 2 && /third/.test(await hl()), await hl());
		await page.keyboard.press('Control+a'); await key('Backspace');
		await type('~/co'); await sleep(250);
		check(`${kind}: New: a path lists completing folders and a New folder row for the typed one; no Quick thought row for a path`, (await page.locator('#sheet .optc').count()) === 3 && /^~\/code/.test(await hl()) && /New folder \/home\/t\/co/.test(await sheetText()) && !/Quick thought/.test(await page.locator('#sheet .optlist').innerText()), await page.locator('#sheet .optlist').innerText());
		await key('ArrowDown'); await key('ArrowDown');
		m = mark(); await key('Enter'); await sleep(350);
		check(`${kind}: New folder starts a chat there, asking for the folder to be made`, sent(m)[0] === 'POST /api/sessions {"cwd":"/home/t/co","account":"personal","create":true}', JSON.stringify(sent(m)));
		await closeIt(); await page.goto(stub.url(`#/s/${A}`)); await sleep(800);
		await newList();
		await type('~/code/new/'); await sleep(250);
		check(`${kind}: New: a missing folder typed with a trailing slash offers New folder`, /New folder \/home\/t\/code\/new/.test(await hl()), await hl());
		await page.keyboard.press('Control+a'); await key('Backspace');
		await type('hello there'); await sleep(200);
		check(`${kind}: a typed sentence with no folder match moves into the Quick thought box with the text`, /Quick thought/.test(await sheetText()) && (await page.locator('#sheet textarea.thought').inputValue()) === 'hello there', await sheetText());
		check(`${kind}: the box has the focus`, await focusIs('#sheet textarea.thought'));
		m = mark(); await key('Enter'); await sleep(150);
		await same('Enter in the Quick thought box', m, [`POST /api/concierge/thought {"text":"hello there","images":[],"files":[]}`]);
		check(`${kind}: it closes`, Boolean(await closed()));
		await newList();
		await sleep(150); await key('ArrowUp'); await key('Enter'); await sleep(120);
		check(`${kind}: ArrowUp then Enter on the folder list picks Quick thought`, /Quick thought/.test(await sheetText()) && (await page.locator('#sheet textarea.thought').count()) === 1, await sheetText());
		await key('Backspace'); await sleep(120);
		check(`${kind}: Backspace in the emptied box goes back to the folder list`, /New chat in/.test(await sheetText()));
		await closeIt();

		// ---- Quick thought from the keyboard anywhere (Ctrl+K; ⌃⇧N is a new window since 2026-12-17): the key reopens the box; Enter on empty only refocuses
		await page.keyboard.press('Control+KeyK'); await sleep(150);
		check(`${kind}: Ctrl+K opens Quick thought`, Boolean(await opened()) && (await page.locator('#sheet .thoughtsheet').count()) === 1 && await focusIs('#sheet textarea.thought'));
		check(`${kind}: its send arrow is disabled while empty`, await page.locator('#sheet .tbox .send').isDisabled());
		m = mark(); await key('Enter'); await same('Enter on an empty box', m, []);
		await type('note to self'); check(`${kind}: typing enables the arrow`, await page.locator('#sheet .tbox .send').isEnabled());
		m = mark(); await page.locator('#sheet .tbox .send').click(); await sleep(150);
		await same('the send arrow', m, [`POST /api/concierge/thought {"text":"note to self","images":[],"files":[]}`]);
		await closed();
		await page.route('**/api/concierge/thought', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ to: 'board' }) }));
		m = mark(); await page.keyboard.press('Control+KeyK'); await sleep(120); await type('to the board'); await key('Enter'); await sleep(300);
		const toast = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
		check(`${kind}: a thought the concierge could not take goes to the board, says so and reloads it`, Boolean(await closed()) && /The concierge could not take it, so it went on the board\./.test(toast) && stub.calls.slice(m).some((c) => c.method === 'GET' && c.path === '/api/board'), toast);
		await page.unroute('**/api/concierge/thought');

		// ---- the message sheet (right-click on the user's message)
		await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#log .user .bubble').count().then((c) => c >= 2)); await sleep(250);
		await page.locator('#log .user .bubble').last().dispatchEvent('contextmenu'); await opened();
		check(`${kind}: right-click on a message opens its sheet with the actions`, /Your message/.test(await sheetText()) && /Rewind to here/.test(await sheetText()) && /Fork from here/.test(await sheetText()) && /Copy/.test(await sheetText()));
		m = mark(); await page.locator('#sheet .opt', { hasText: 'Fork from here' }).click(); await sleep(150);
		await same('Fork from here', m, [`POST /api/sessions/${A}/fork {"userUuid":"u1"}`]);
		await closeIt(); await page.goto(stub.url('#/s/' + A)); await page.reload(); await waitFor(() => page.locator('#log .user .bubble').count().then((c) => c >= 2)); await sleep(250);
		await page.locator('#log .user .bubble').last().dispatchEvent('contextmenu'); await opened();
		m = mark(); await page.locator('#sheet .opt', { hasText: /^Copy$/ }).click(); await sleep(200);
		await same('Copy', m, []); check(`${kind}: Copy closes the sheet`, Boolean(await closed()));
		await page.locator('#log .user .bubble').last().dispatchEvent('contextmenu'); await opened();
		m = mark(); await page.locator('#sheet .opt', { hasText: 'Rewind to here' }).click(); await sleep(150);
		await same('Rewind to here', m, [`POST /api/sessions/${A}/rewind {"userUuid":"u1"}`]);
		await closeIt();

		// ---- the Archive sheet is gone (2026-11-29: archived chats are a fold in the sidebar, test/e2e-archived.mjs)
		check(`${kind}: no archive button next to the search box`, !(await page.locator('#open-archive').count()));
		await page.goto(stub.url(`#/s/${A}`)); await sleep(800); // the steps below start from a fresh page, as they did after the Archive sheet's step

		// ---- the shortcuts sheet
		await page.locator('#log').click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.evaluate(() => document.activeElement?.blur?.());
		await page.keyboard.press('?'); await sleep(150);
		check(`${kind}: ? opens the shortcuts sheet`, kind === 'phone' ? true : Boolean(await opened()) && /Keyboard shortcuts/.test(await sheetText()) && (await page.locator('#sheet .krow').count()) > 10);
		if (await isOpen()) { await page.locator('#sheet .sheet-close').click(); check(`${kind}: its close button closes it`, Boolean(await closed())); } // a filterable list since 2026-12-14 (js/shortcuts.js): the sheet's own ✕, no Close row

		// ---- opening a second sheet replaces the first; ownership and the Esc flag
		await page.keyboard.press('Control+m'); await sleep(150);
		check(`${kind}: a sheet takes the focus itself or a control in it`, await page.evaluate(() => document.getElementById('sheet').contains(document.activeElement) || document.activeElement === document.getElementById('sheet')));
		check(`${kind}: the page behind is inert while a sheet is open`, await page.evaluate(() => document.getElementById('app').inert));
		await key('Escape'); await closed();
		check(`${kind}: focus returns to where it was`, await page.evaluate(() => document.activeElement !== document.getElementById('sheet')));

		// ---- phone: the swipe down (real touch input through CDP)
		if (kind === 'phone') {
			const cdp = await context.newCDPSession(page);
			const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
			const stroke = async (x, y0, y1, quick) => { await touch('touchStart', x, y0); const n = Math.max(1, Math.round(Math.abs(y1 - y0) / 8)); for (let k = 1; k <= n; k++) { await touch('touchMove', x, y0 + (y1 - y0) * k / n); await sleep(16); } await sleep(80); await touch('touchEnd'); if (!quick) await sleep(250); };
			await page.keyboard.press('Control+m'); await opened(); await sleep(200);
			const box = await page.locator('#sheet').boundingBox();
			await stroke(200, box.y + 60, box.y + 90); check(`phone: a short pull snaps the sheet back`, await isOpen() && (await page.evaluate(() => document.getElementById('sheet').style.transform)) === '');
			await stroke(200, box.y + 60, box.y + 260); check(`phone: a long pull down closes the sheet`, !(await isOpen()));
			await page.keyboard.press('Control+m'); await opened(); await sleep(200);
			await stroke(200, box.y + 60, box.y + 260, true); await page.keyboard.press('Control+KeyK'); await sleep(600);
			check(`phone: a sheet opened right after a swipe-close stays open`, await isOpen() && (await page.locator('#sheet .thoughtsheet').count()) === 1);
			await closeIt();
		}
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await context.close();
	}));
} finally { await browser.close(); }
summary();
