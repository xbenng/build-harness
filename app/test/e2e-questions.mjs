// node test/e2e-questions.mjs [port] — Claude's question cards as a carousel (Ben, 2026-11-19), against a SCRIPTED backend
// (the harness of e2e-render.mjs): the real public/ files, a fake API and an
// event stream this script writes. For what Claude is doing between replies (Sean, 2026-10-22) on paths a Haiku
// run cannot be made to take on purpose: thinking text streaming in and redacted thinking, an API retry, a hook,
// compaction with its clock, memory recall and saves, a subagent's live detail, a reconnect mid-thought. Boots
// nothing of the real app, costs no tokens, leaves nothing behind.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-555555555555';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
let onConnect = { status: status(), partial: null }; // what `hello` says to a page that (re)connects
const responses = [];
let seq = 0; const subs = new Set();
const push = (ev, { store = true } = {}) => { const line = store ? `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n` : `data: ${JSON.stringify(ev)}\n\n`; for (const res of subs) res.write(line); };
const pushStatus = (over) => push({ t: 'status', status: status(over) }, { store: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: onConnect.older || 0, status: onConnect.status, partial: onConnect.partial, project: 'Render', models: [] })}\n\n`);
		for (const ev of onConnect.history || []) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`); // the newest stretch of the history
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status: onConnect.status });
	if (p === `/api/sessions/${SID}/older`) return json(200, { events: onConnect.olderEvents || [], older: 0 }); // the stretch before it
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === `/api/sessions/${SID}/respond`) { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { responses.push(JSON.parse(b)); json(200, {}); }); return; }
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' }; // as server.mjs serves them
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); } // a folder (/viz/, prefetched by the page) is not a file
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await launch();
const page = await (await ctx(browser, 'phone')).newPage();
const desk = await (await ctx(browser, 'desktop')).newPage();
const errors = [];
for (const pg of [page, desk]) pg.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const wl = () => page.locator('.working .wl').innerText().catch(() => '');
const MEM = '/home/x/.claude/projects/-home-x-projects-p/memory';


const Q = (question, header, labels, multiSelect = false) => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: `A longer line about why you might pick ${label}, as Claude writes them.` })) });
const card = (pg) => pg.locator('.card.qcard').last();
const counter = (pg) => card(pg).locator('.qcount').innerText().catch(() => '');
const inertMap = (pg) => card(pg).locator('.qblock').evaluateAll((bs) => bs.map((b) => (b.inert ? 1 : 0)).join(''));
try {
	/* 1. phone: three questions are one card on screen at a time */
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100); await sleep(600);
	push({ t: 'user', uuid: 'u1', text: 'set it up' });
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'thinking', text: 'Line one of the thought.\nLine two.\nLine three.\nLine four.\nLine five.\nLine six, the reason for asking.', took: 1000, tokens: 50 }, { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: {} }] });
	push({ t: 'question', reqId: 'q1', questions: [Q('Which database?', 'Database', ['Postgres', 'SQLite', 'MySQL', 'DuckDB']), Q('Which features?', 'Features', ['Auth', 'Search', 'Export', 'Billing'], true), Q('Deploy where?', 'Hosting', ['Server', 'Pi', 'Cloud', 'Nowhere'])] });
	await sleep(500);
	check('a batch is answered right in the chat, no "Answer them" sheet', (await card(page).locator('.qform').count()) === 1 && (await page.locator('button', { hasText: 'Answer them' }).count()) === 0);
	check('one dot per question and a counter', (await card(page).locator('.qdot').count()) === 3 && (await counter(page)) === '1 / 3', await counter(page));
	check('only the card on screen can be reached (the others are inert)', (await inertMap(page)) === '011', await inertMap(page));
	const geo = await card(page).evaluate((c) => { const t = c.querySelector('.qtrack'), b = c.querySelectorAll('.qblock'); return { track: t.getBoundingClientRect().height, b0: b[0].offsetHeight, w: t.clientWidth, b0w: b[0].offsetWidth, card: c.getBoundingClientRect().height, sw: t.scrollWidth }; });
	check('the track is as tall as the card on screen and one card wide (plus 4 px of room for focus rings)', Math.abs(geo.track - geo.b0 - 8) < 2 && Math.abs(geo.w - geo.b0w - 8) < 2 && geo.sw > geo.w * 2.5, JSON.stringify(geo));
	console.log(`${ms()}      card height on a phone with 3 questions x 4 options: ${Math.round(geo.card)} px`);
	check('the thought is clamped with Show all', (await card(page).locator('.think.qclamp').count()) === 1 && (await card(page).locator('.qwmore').isVisible()));
	await card(page).locator('.qwmore').click();
	check('Show all opens it', (await card(page).locator('.think.qclamp').count()) === 0 && /reason for asking/.test(await card(page).locator('.qwhy').innerText()));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-phone-1.png` });
	// every description is there in full, wrapped (Thomas, 2026-12-19; it was one line with an ellipsis, and a long press for the rest)
	const desc = await card(page).locator('.qblock').nth(0).locator('.qopt span').evaluateAll((sps) => sps.map((sp) => ({ ws: getComputedStyle(sp).whiteSpace, cut: sp.scrollWidth > sp.clientWidth + 1 || sp.scrollHeight > sp.clientHeight + 1, lines: Math.round(sp.getBoundingClientRect().height / (parseFloat(getComputedStyle(sp).lineHeight) || 20)) })));
	check('on a phone an option\'s description wraps, none of it cut', desc.length === 4 && desc.every((d) => d.ws !== 'nowrap' && !d.cut) && desc.some((d) => d.lines > 1), JSON.stringify(desc));
	check('Send waits for every answer, and says how many are left', (await card(page).locator('.qsend').isDisabled()) && /3 to answer/.test(await card(page).locator('.qleft').innerText()));
	await card(page).locator('.qblock').nth(0).locator('.qopt', { hasText: 'SQLite' }).tap();
	await sleep(800);
	check('a single-choice pick slides on to the next question', (await counter(page)) === '2 / 3' && (await inertMap(page)) === '101', `${await counter(page)} ${await inertMap(page)}`);
	const sl = await card(page).locator('.qtrack').evaluate((t) => [t.scrollLeft, t.querySelectorAll('.qblock')[1].offsetLeft - t.querySelectorAll('.qblock')[0].offsetLeft]);
	check('and the track scrolled to it', Math.abs(sl[0] - sl[1]) < 2, JSON.stringify(sl));
	check('the first dot is filled', await card(page).locator('.qdot').nth(0).evaluate((d) => d.classList.contains('done')));
	await card(page).locator('.qblock').nth(1).locator('.qopt', { hasText: 'Auth' }).tap();
	await card(page).locator('.qblock').nth(1).locator('.qopt', { hasText: 'Export' }).tap();
	await sleep(500);
	check('a multi-select pick stays on its question', (await counter(page)) === '2 / 3');
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-phone-2.png` });
	// a swipe: the track scrolled sideways by the finger, as a user would; it lands on the third card
	const box = await card(page).locator('.qtrack').boundingBox();
	const cdp = await page.context().newCDPSession(page);
	{
		const y = Math.round(box.y + 40), x0 = Math.round(box.x + box.width * 0.9);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
		for (let k = 1; k <= 10; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - k * 22, y }] }); await sleep(16); }
		await sleep(60);
		const mid = await counter(page);
		check('the counter and dots follow a swipe while the finger is still down', mid === '3 / 3' && await card(page).locator('.qdot').nth(2).evaluate((d) => d.classList.contains('on')), mid);
		for (let k = 9; k >= 0; k--) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - k * 22, y }] }); await sleep(40); }
		await sleep(200); // still, so letting go is no fling
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(900);
		check('and back when it goes back', (await counter(page)) === '2 / 3', await counter(page));
	}
	const y = Math.round(box.y + 40), x0 = Math.round(box.x + box.width * 0.85);
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
	for (let k = 1; k <= 12; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - k * 20, y }] }); await sleep(16); }
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	console.log(`${ms()}      after the swipe: scrollLeft ${await card(page).locator('.qtrack').evaluate((t) => t.scrollLeft)}, files pane ${await page.locator('.viewer:not([hidden])').count()}`);
	await sleep(900);
	check('a swipe left lands on the next card', (await counter(page)) === '3 / 3' && (await inertMap(page)) === '110', `${await counter(page)} ${await inertMap(page)}`);
	await card(page).locator('.qblock').nth(2).locator('input.qother').fill('my own box');
	await sleep(100);
	check('typing under "Something else" counts as an answer', !(await card(page).locator('.qsend').isDisabled()));
	await card(page).locator('.qdot').nth(0).tap();
	await sleep(700);
	check('a dot goes straight to its question', (await counter(page)) === '1 / 3');
	await card(page).locator('.qfoot .linkish', { hasText: 'Add a note' }).tap();
	await card(page).locator('.qoverall').fill('thanks');
	await card(page).locator('.qsend').tap();
	await sleep(400);
	const r1 = responses.at(-1);
	check('the answers go out as before', r1?.reqId === 'q1' && r1.answers['Which database?'] === 'SQLite' && r1.answers['Which features?'] === 'Auth, Export' && r1.answers['Deploy where?'] === 'my own box' && r1.note === 'thanks', JSON.stringify(r1));
	push({ t: 'resolved', reqId: 'q1', answers: r1.answers, note: 'thanks' });
	await sleep(300);
	const qd = page.locator('.group.qdone').last();
	await qd.locator('.gchip').click();
	const rec = await qd.locator('.qrecord').evaluate((r) => ({ multi: r.classList.contains('multi'), sw: r.scrollWidth, w: r.clientWidth, n: r.querySelectorAll('.qr').length }));
	check('the record of a batch sits side by side too', rec.multi && rec.sw > rec.w * 1.5 && rec.n === 4, JSON.stringify(rec));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-phone-3.png` });

	/* 2. a single question: no dots, no arrows */
	push({ t: 'question', reqId: 'q2', questions: [Q('Merge it?', 'Merge', ['Yes', 'No'])] });
	await sleep(300);
	check('one question has no carousel controls', (await card(page).locator('.qnav').count()) === 0 && (await card(page).locator('.qblock').evaluate((b) => !b.inert)));
	await card(page).locator('.qopt', { hasText: 'Yes' }).tap();
	await card(page).locator('.qsend').tap();
	await sleep(300);
	check('and sends', responses.at(-1)?.answers?.['Merge it?'] === 'Yes', JSON.stringify(responses.at(-1)));
	push({ t: 'resolved', reqId: 'q2', answers: { 'Merge it?': 'Yes' } });

	/* 2b. a note written before the pick stays (it was lost when the option was tapped after it) */
	push({ t: 'question', reqId: 'q2n', questions: [Q('Ship it?', 'Ship', ['Now', 'Later'])] });
	await sleep(300);
	await card(page).locator('.qmore .linkish', { hasText: 'Add a note' }).tap();
	await card(page).locator('.qnote').fill('after the tests');
	await card(page).locator('.qfoot .linkish', { hasText: 'Add a note' }).tap();
	await card(page).locator('.qoverall').fill('thanks for asking');
	await card(page).locator('.qopt', { hasText: 'Later' }).tap();
	await sleep(1500);
	check('notes written before the pick stay in the card', (await card(page).locator('.qnote').inputValue()) === 'after the tests' && (await card(page).locator('.qoverall').inputValue()) === 'thanks for asking' && await card(page).locator('.qnote').isVisible(), `${await card(page).locator('.qnote').inputValue()} | ${await card(page).locator('.qoverall').inputValue()}`);
	await card(page).locator('.qsend').tap();
	await sleep(300);
	{ const r = responses.at(-1); check('…and go out with the answer', r?.answers?.['Ship it?'] === 'Later' && r.notes?.['Ship it?'] === 'after the tests' && r.note === 'thanks for asking', JSON.stringify(r)); }
	push({ t: 'resolved', reqId: 'q2n', answers: { 'Ship it?': 'Later' } });

	/* 3. desktop, by keyboard */
	await desk.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	{ const n = subs.size; for (let i = 0; i < 100 && subs.size <= n; i++) await sleep(100); await sleep(600); }
	await sleep(300);
	push({ t: 'question', reqId: 'q3', questions: [Q('Tabs or spaces?', 'Indent', ['Tabs', 'Spaces', 'Both']), Q('Which tests?', 'Tests', ['Unit', 'E2E'], true)] });
	await sleep(600);
	const foc = () => desk.evaluate(() => { const a = document.activeElement; return a?.classList?.contains('qopt') ? 'opt:' + a.dataset.l : a?.className || a?.tagName; });
	check('the card takes the keyboard on its first option', (await foc()) === 'opt:Tabs', await foc());
	const cols = await card(desk).locator('.qblock').nth(0).locator('.qopts').evaluate((o) => getComputedStyle(o).gridTemplateColumns.split(' ').length);
	check('options sit side by side on a wide screen', cols >= 2, String(cols));
	check('the options show their number keys', /^1/.test(await card(desk).locator('.qopt').first().locator('.qkey').innerText()));
	await desk.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-desk-1.png` });
	await desk.keyboard.press('2');
	await sleep(700);
	check('a number picks and moves to the next question, focus with it', (await counter(desk)) === '2 / 2' && (await foc()) === 'opt:Unit', `${await counter(desk)} ${await foc()}`);
	await desk.keyboard.press('ArrowLeft');
	await sleep(300);
	check('← walks the options, not the questions (Ben, 2026-11-19: "arrows should navigate selections")', (await counter(desk)) === '2 / 2' && /^opt:/.test(await foc()), `${await counter(desk)} ${await foc()}`);
	await card(desk).locator('.qblock').nth(1).locator('.qopt').first().focus();
	await desk.keyboard.press('Shift+Tab');
	await sleep(600);
	check('⇧Tab goes back a question, to the option picked there', (await counter(desk)) === '1 / 2' && (await foc()) === 'opt:Spaces', `${await counter(desk)} ${await foc()}`);
	await desk.keyboard.press('ArrowLeft');
	await sleep(100);
	check('in a single-choice question the pick follows the arrows', (await card(desk).locator('.qblock').nth(0).locator('.qopt.on').getAttribute('data-l')) === 'Tabs' && (await counter(desk)) === '1 / 2', `${await card(desk).locator('.qblock').nth(0).locator('.qopt.on').getAttribute('data-l')} ${await counter(desk)}`);
	await desk.keyboard.press('ArrowRight');
	await sleep(100);
	await desk.keyboard.press('Space');
	await sleep(600);
	check('Space goes on to the next question, keeping the pick', (await counter(desk)) === '2 / 2' && (await card(desk).locator('.qblock').nth(0).locator('.qopt.on').getAttribute('data-l')) === 'Spaces', await counter(desk));
	await desk.keyboard.press('1'); await desk.keyboard.press('ArrowDown'); await desk.keyboard.press('Space');
	await sleep(200);
	check('↓ walks the options of the card on screen', (await foc()) === 'opt:E2E', await foc());
	await desk.keyboard.press('Control+Enter');
	await sleep(400);
	const r3 = responses.at(-1);
	check('⌃↵ sends', r3?.reqId === 'q3' && r3.answers['Tabs or spaces?'] === 'Spaces' && r3.answers['Which tests?'] === 'Unit, E2E', JSON.stringify(r3));
	push({ t: 'resolved', reqId: 'q3', answers: r3?.answers || {} });
	await sleep(300);
	/* 3b. a whole batch by keyboard alone, from the message box (Ben, 2026-11-19) */
	push({ t: 'question', reqId: 'q5', questions: [Q('Pick a colour?', 'Colour', ['Red', 'Blue']), Q('Which sizes?', 'Sizes', ['S', 'M', 'L'], true), Q('Where to?', 'Place', ['Home', 'Work'])] });
	await sleep(600);
	await desk.locator('#input').focus();
	check('Esc and the message box: the card is not in the way', (await desk.evaluate(() => document.activeElement.id)) === 'input');
	await desk.keyboard.press('ArrowUp');
	check('↑ in the empty message box goes into the waiting card', (await foc()) === 'opt:Red', await foc());
	await desk.keyboard.press('ArrowDown'); await desk.keyboard.press('Enter');
	await sleep(600);
	check('Enter picks and slides on', (await counter(desk)) === '2 / 3' && (await foc()) === 'opt:S', `${await counter(desk)} ${await foc()}`);
	await desk.keyboard.press('Space'); await desk.keyboard.press('3');
	await sleep(300);
	check('Space and a number toggle in a multi-select, staying there', (await counter(desk)) === '2 / 3', await counter(desk));
	// on to the "Add a note" link of this card, open it, write
	for (let k = 0; k < 6 && !/linkish/.test(await foc()); k++) await desk.keyboard.press('ArrowDown');
	await desk.keyboard.press('Enter'); await desk.keyboard.type('only if cheap');
	await desk.keyboard.press('Escape');
	check('Esc in a note goes back to the message box', (await desk.evaluate(() => document.activeElement.id)) === 'input');
	await desk.keyboard.press('ArrowUp');
	check('and ↑ comes back to the same card', (await counter(desk)) === '2 / 3' && /^opt:/.test(await foc()), `${await counter(desk)} ${await foc()}`);
	await desk.keyboard.press('Tab');
	await sleep(600);
	for (let k = 0; k < 6 && !/qother/.test(await foc()); k++) await desk.keyboard.press('ArrowDown');
	await desk.keyboard.type('the lab');
	await desk.keyboard.press('Enter');
	await sleep(300);
	check('Enter in "Something else" on the last question goes to Send', /qsend/.test(await foc()), await foc());
	await desk.keyboard.press('Enter');
	await sleep(400);
	const r5 = responses.at(-1);
	check('every answer went out, typed by keyboard alone', r5?.reqId === 'q5' && r5.answers['Pick a colour?'] === 'Blue' && r5.answers['Which sizes?'] === 'S, L' && r5.answers['Where to?'] === 'the lab' && r5.notes['Which sizes?'] === 'only if cheap', JSON.stringify(r5));
	push({ t: 'resolved', reqId: 'q5', answers: r5?.answers || {} });
	await sleep(300);

	/* 4. a trackpad's sideways scroll keeps the keyboard in the card; a click into a text box stops the slide after a pick */
	push({ t: 'question', reqId: 'q4', questions: [Q('First?', 'One', ['a', 'b']), Q('Second?', 'Two', ['c', 'd'])] });
	await sleep(600);
	const tb = await card(desk).locator('.qtrack').boundingBox();
	await desk.mouse.move(tb.x + tb.width / 2, tb.y + 30);
	await desk.mouse.wheel(tb.width * 0.8, 0);
	await sleep(900);
	check('a sideways scroll moves to the next card and the focus follows', (await counter(desk)) === '2 / 2' && (await foc()) === 'opt:c', `${await counter(desk)} ${await foc()}`);
	await card(desk).locator('.qarrow').first().click();
	await sleep(600);
	await card(desk).locator('.qblock').nth(0).locator('.qopt[data-l="b"]').click();
	await card(desk).locator('.qblock').nth(0).locator('input.qother').click();
	await sleep(600);
	check('clicking into the box right after a pick keeps the card', (await counter(desk)) === '1 / 2' && /qother/.test(await foc()), `${await counter(desk)} ${await foc()}`);
	await card(desk).locator('.qblock').nth(0).locator('.qopt[data-l="a"]').click();
	await sleep(700);
	check('a pick on its own still slides on', (await counter(desk)) === '2 / 2', await counter(desk));

	/* 6. a card that does not hold the chat (Ben, 2026-11-19): Decline and Dismiss, and a chip by the message box that finds it */
	push({ t: 'resolved', reqId: 'q4', cancelled: true });
	push({ t: 'question', reqId: 'qa', async: true, questions: [Q('Later?', 'Later', ['Yes', 'No'])] });
	pushStatus({ asks: 1, state: 'running' });
	await sleep(600);
	check('only the card that does not block has Dismiss', (await desk.locator('.qcard .qdismiss').count()) === 1);
	check('every open card has Decline', (await card(desk).locator('.qdecline').count()) === 1);
	/* the dock (Ben, 2026-11-19: "question cards should stick to the bottom of the chat, and also show the spot in the chat where each
	   one was added"; he chose "shrink to a bar" and "jump to the card") */
	for (let k = 0; k < 14; k++) push({ t: 'assistant', uuid: 'later' + k, blocks: [{ type: 'text', text: `Later message ${k}: ` + 'more words to fill the chat. '.repeat(12) }] });
	await sleep(700);
	const order = await desk.evaluate(() => { const kids = [...document.querySelector('#log').children]; const d = kids.findIndex((k) => k.classList.contains('qdock')), m = kids.findIndex((k) => k.matches('.qmark[data-req="qa"]')), l = kids.findIndex((k) => /Later message 13/.test(k.textContent)); return { d, m, l, n: kids.length, inDock: !!document.querySelector('.qdock > .qcard[data-req="qa"]') }; });
	check('the open card waits in the dock, after the newest messages', order.inDock && order.d === order.n - 1 - (order.n - 1 - order.d) && order.d > order.l, JSON.stringify(order));
	check('a marker stays where it was asked, before the later messages', order.m >= 0 && order.m < order.l, JSON.stringify(order));
	check('the marker names the question', /Asked here: Later\?/.test(await desk.locator('.qmark[data-req="qa"]').innerText()));
	check('at the bottom no bar and no chip: the card is on screen', (await desk.locator('#qbar').isHidden()) && (await desk.locator('#queue .qasks').count()) === 0);
	const up = async (pg) => { const b = await pg.locator('#log').boundingBox(); await pg.mouse.move(b.x + b.width / 2, b.y + 100); for (let k = 0; k < 6; k++) await pg.mouse.wheel(0, -1500); await sleep(600); };
	await up(desk);
	check('scrolled up, a bar above the message box stands in for the card', (await desk.locator('#qbar').isVisible()) && /Later\?/.test(await desk.locator('#qbar').innerText()) && /Answer/.test(await desk.locator('#qbar').innerText()), (await desk.locator('#qbar').innerText().catch(() => '')).replace(/\n/g, ' '));
	await desk.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-desk-bar.png` });
	await up(page);
	check('…on a phone too', await page.locator('#qbar').isVisible(), JSON.stringify(await page.locator('#log').evaluate((l) => ({ st: l.scrollTop, sh: l.scrollHeight, ch: l.clientHeight, cards: l.querySelectorAll('.qdock > .qcard').length }))));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-phone-bar.png` });
	await desk.locator('#qbar .qbar').click(); await sleep(1500);
	const inView = () => desk.evaluate(() => { const c = document.querySelector('.qdock > .qcard'), l = document.querySelector('#log').getBoundingClientRect(), r = c.getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom + 1; });
	const rects = () => desk.evaluate(() => { const c = document.querySelector('.qdock > .qcard'), lg = document.querySelector('#log'), l = lg.getBoundingClientRect(), r = c.getBoundingClientRect(); return JSON.stringify({ lt: l.top, lb: l.bottom, ct: r.top, cb: r.bottom, st: lg.scrollTop, sh: lg.scrollHeight }); });
	check('tapping the bar brings the card up, and the bar goes', (await inView()) && (await desk.locator('#qbar').isHidden()), await rects());
	await up(desk);
	await desk.locator('.qmark[data-req="qa"]').scrollIntoViewIfNeeded(); await desk.locator('.qmark[data-req="qa"]').click(); await sleep(1500);
	check('tapping the marker jumps to the card', await inView(), await rects());
	pushStatus({ asks: 1, state: 'running' });
	await sleep(300);
	check('the working line stays above the dock', await desk.evaluate(() => { const w = document.querySelector('#log > .working'), d = document.querySelector('#log > .qdock'); return !!w && !!d && (w.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING) > 0; }));
	push({ t: 'assistant', uuid: 'later-x', blocks: [{ type: 'text', text: 'One more while it waits.' }] });
	await sleep(300);
	check('a new message goes above the working line and the dock', await desk.evaluate(() => { const kids = [...document.querySelector('#log').children]; const i = kids.findIndex((k) => /One more while it waits/.test(k.textContent)); return i >= 0 && i < kids.findIndex((k) => k.classList.contains('qdock')) && kids.at(-1).classList.contains('qdock'); }));
	await card(desk).locator('.qdismiss').click();
	await sleep(400);
	let last = responses.at(-1);
	check('Dismiss sends {dismiss: true} for that card', last?.reqId === 'qa' && last?.dismiss === true, JSON.stringify(last));
	pushStatus({ asks: 0 });
	await sleep(400);
	check('the chip goes when no card is waiting', (await desk.locator('#queue .qasks').count()) === 0);
	push({ t: 'resolved', reqId: 'qa', cancelled: true });
	await sleep(300);
	check('once settled the record takes the marker\'s place and the dock goes', await desk.evaluate(() => !document.querySelector('.qmark[data-req="qa"]') && !document.querySelector('.qdock') && [...document.querySelectorAll('#log .qdone .gsum')].some((g) => /Dismissed: Later\?/.test(g.textContent))));
	check('…in the spot where it was asked, before the later messages', await desk.evaluate(() => { const kids = [...document.querySelector('#log').children]; const r = kids.findIndex((k) => /Dismissed: Later\?/.test(k.textContent)), l = kids.findIndex((k) => /Later message 0/.test(k.textContent)); return r >= 0 && r < l; }));

	/* 7. Decline with a reason, and the records of declined / withdrawn cards */
	push({ t: 'resolved', reqId: 'qa', cancelled: true });
	push({ t: 'question', reqId: 'qb', async: true, questions: [Q('Ship it?', 'Ship', ['Yes', 'No'])] });
	await sleep(500);
	await card(desk).locator('.qfoot .linkish', { hasText: 'Add a note' }).click();
	await card(desk).locator('.qoverall').fill('not my call');
	await card(desk).locator('.qdecline').click();
	await sleep(400);
	last = responses.at(-1);
	check('Decline sends {decline: true} with the note as the reason', last?.reqId === 'qb' && last?.decline === true && last?.note === 'not my call', JSON.stringify(last));
	push({ t: 'resolved', reqId: 'qb', cancelled: true, declined: true, note: 'not my call' });
	await sleep(300);
	check('a declined card folds to "Declined: …"', /^Declined: Ship it\?/.test(await desk.locator('.qdone.declined .gsum').last().innerText().catch(() => '')), await desk.locator('.qdone .gsum').last().innerText().catch(() => ''));
	push({ t: 'question', reqId: 'qc', async: true, questions: [Q('Colour?', 'Colour', ['Red', 'Blue'])] });
	await sleep(300);
	push({ t: 'resolved', reqId: 'qc', cancelled: true, withdrawn: true, reason: 'found it myself' });
	await sleep(300);
	check('a withdrawn card folds to "Withdrawn by Claude: …"', /^Withdrawn by Claude: Colour\?/.test(await desk.locator('.qdone.withdrawn .gsum').last().innerText().catch(() => '')));

	/* 8. Claude waiting on a card (wait_for_answer): a line on the card, with a countdown on a timer */
	push({ t: 'question', reqId: 'qd', async: true, questions: [Q('Which port?', 'Port', ['80', '443', '8080'])] });
	await sleep(300);
	pushStatus({ asks: 1, state: 'requires_action', asksHeld: [{ id: 'qd', until: Date.now() + 95_000 }] });
	await sleep(400);
	const held = await card(desk).locator('.qheld').innerText().catch(() => '');
	check('the card says Claude is waiting, with the time left', /Claude is waiting for your answer · 1:3\d left/.test(held), held);
	pushStatus({ asks: 1, state: 'requires_action', asksHeld: [{ id: 'qd', until: null }] });
	await sleep(300);
	check('…and with no timer, no countdown', /before it goes on/.test(await card(desk).locator('.qheld').innerText().catch(() => '')));
	await desk.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-desk-held.png` });
	await card(page).scrollIntoViewIfNeeded().catch(() => {}); await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-phone-held.png` });
	const ft = await card(page).locator('.qfoot').evaluate((f) => ({ w: f.scrollWidth, cw: f.clientWidth }));
	check('on a phone the card\'s footer fits its width', ft.w <= ft.cw + 1, JSON.stringify(ft));
	pushStatus({ asks: 1, state: 'running', asksHeld: [] });
	await sleep(300);
	{ const t = await card(desk).locator('.qheld').innerText().catch(() => ''); // 2026-11-24: it now says Claude carries on without the answer (paintCarry)
		check('when Claude stops waiting, the line says it carries on without the answer', /carrying on without your answer/.test(t), t); }

	/* 9. keys (Ben, 2026-11-19: type to answer, card keys from the message box, Enter/Tab move on) */
	const foc2 = () => desk.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) + (a.dataset?.l ? ':' + a.dataset.l : '') : ''; });
	await desk.locator('#input').focus();
	await desk.keyboard.press('2');
	await sleep(300);
	last = responses.at(-1);
	check('a digit in the empty message box picks on the card in view', (await card(desk).locator('.qopt.on').getAttribute('data-l').catch(() => '')) === '443' && (await desk.locator('#input').inputValue()) === '', await foc2());
	await card(desk).locator('.qopt[data-l="80"]').focus();
	await desk.keyboard.press('p');
	await sleep(200);
	check('a letter on an option starts "Something else" with it', (await card(desk).locator('input.qother').inputValue()) === 'p' && /qother/.test(await foc2()), await foc2());
	await desk.keyboard.type('ort 22');
	check('…and typing goes on there, the pick cleared', (await card(desk).locator('input.qother').inputValue()) === 'port 22' && (await card(desk).locator('.qopt.on').count()) === 0);
	await card(desk).locator('input.qother').fill('');
	await card(desk).locator('input.qother').dispatchEvent('input');
	await card(desk).locator('.qopt[data-l="80"]').focus();
	await desk.keyboard.press('0');
	check('0 goes to "Something else" and types nothing', /qother/.test(await foc2()) && (await card(desk).locator('input.qother').inputValue()) === '');
	await card(desk).locator('.qopt[data-l="80"]').click();
	await card(desk).locator('.qopt[data-l="80"]').focus();
	await desk.keyboard.press('Backspace');
	check('Backspace on an option clears the pick', (await card(desk).locator('.qopt.on').count()) === 0);
	await desk.locator('#input').focus();
	await desk.keyboard.press('Control+d');
	await sleep(300);
	last = responses.at(-1);
	check('⌃D in the empty message box declines the card', last?.reqId === 'qd' && last?.decline === true, JSON.stringify(last));
	push({ t: 'resolved', reqId: 'qd', cancelled: true, declined: true });
	await sleep(300);
	await desk.locator('#input').focus();
	await desk.keyboard.press('3');
	check('with no card waiting, a digit types into the message box', (await desk.locator('#input').inputValue()) === '3');
	await desk.locator('#input').fill('');
	// Tab / ⇧Tab between questions, Enter on a picked pick-any option moves on
	push({ t: 'question', reqId: 'qe', async: true, questions: [Q('First?', 'One', ['a', 'b']), Q('Toppings?', 'Two', ['x', 'y', 'z'], true), Q('Third?', 'Three', ['m', 'n'])] });
	await sleep(700);
	await card(desk).locator('.qblock').nth(0).locator('.qopt').first().focus();
	await desk.keyboard.press('Tab'); await sleep(600);
	check('Tab goes to the next question', (await counter(desk)) === '2 / 3' && /qopt/.test(await foc2()), `${await counter(desk)} ${await foc2()}`);
	await desk.keyboard.press('Shift+Tab'); await sleep(600);
	check('⇧Tab goes back', (await counter(desk)) === '1 / 3', await counter(desk));
	await desk.keyboard.press('Tab'); await sleep(600);
	await desk.keyboard.press('2'); await sleep(200);
	check('a digit on a pick-any question picks and stays', (await counter(desk)) === '2 / 3' && (await card(desk).locator('.qblock').nth(1).locator('.qopt.on').count()) === 1);
	await card(desk).locator('.qblock').nth(1).locator('.qopt[data-l="y"]').focus();
	await desk.keyboard.press('Enter'); await sleep(600);
	check('Enter on a picked pick-any option moves on', (await counter(desk)) === '3 / 3' && (await card(desk).locator('.qblock').nth(1).locator('.qopt.on').count()) === 1, `${await counter(desk)}`);
	await desk.keyboard.press('Tab'); await sleep(300);
	check('Tab from the last question goes on past the cards', !/qopt/.test(await foc2()), await foc2());
	await card(desk).locator('.qblock').nth(2).locator('.qopt').first().focus();
	await desk.keyboard.press('Control+d'); await sleep(300);
	last = responses.at(-1);
	check('⌃D inside the card declines it', last?.reqId === 'qe' && last?.decline === true, JSON.stringify(last));
	await desk.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-desk-keys.png` });

	/* 10. no pile-up in the dock (Ben, 2026-11-19: "answered, declined, cancelled, and stale ones should clear out of the view") */
	push({ t: 'resolved', reqId: 'qe', cancelled: true, declined: true });
	await sleep(300);
	const docked = () => desk.evaluate(() => [...document.querySelectorAll('#log .qdock > .qcard')].map((c) => c.dataset.req).join(','));
	check('settled cards leave the dock', (await docked()) === '', await docked());
	// an answer drawn BEFORE its card (a newer stretch of history comes in first): the card is drawn folded, not docked
	push({ t: 'resolved', reqId: 'qf', answers: { 'Early?': 'Yes' } });
	push({ t: 'question', reqId: 'qf', async: true, questions: [Q('Early?', 'Early', ['Yes', 'No'])] });
	await sleep(300);
	check('a card whose answer came first is drawn folded', (await docked()) === '' && /Early\? → Yes/.test(await desk.locator('.qdone .gsum').last().innerText()), `${await docked()} ${await desk.locator('.qdone .gsum').last().innerText()}`);
	// stale cards: the server's list of open ones (askIds + pending) is the judge, once a status newer than the card has come
	push({ t: 'question', reqId: 'qg', questions: [Q('Cut off?', 'Old', ['Yes', 'No'])] });
	push({ t: 'question', reqId: 'qh', async: true, questions: [Q('Still waiting?', 'Open', ['Yes', 'No'])] });
	push({ t: 'question', reqId: 'qi', questions: [Q('Blocking now?', 'Live', ['Yes', 'No'])] });
	await sleep(300);
	check('three cards in the dock', (await docked()) === 'qg,qh,qi', await docked());
	pushStatus({ asks: 0, state: 'idle' }); // no askIds: an older server, nothing is judged
	await sleep(300);
	check('a status without askIds leaves the cards alone', (await docked()) === 'qg,qh,qi', await docked());
	pushStatus({ asks: 1, askIds: ['qh'], pending: ['qi'], state: 'requires_action' });
	await sleep(300);
	check('a card the server no longer has open folds; open and pending ones stay', (await docked()) === 'qh,qi', await docked());
	check('…as "No longer waiting"', /No longer waiting: Cut off\?/.test(await desk.evaluate(() => [...document.querySelectorAll('#log .qdone .gsum')].map((g) => g.textContent).join('|'))));
	check('…in its own spot (no marker left for it)', (await desk.locator('.qmark[data-req="qg"]').count()) === 0 && (await desk.locator('.qmark[data-req="qh"]').count()) === 1);
	// a brand-new card is not judged by a status sent before it
	push({ t: 'question', reqId: 'qj', async: true, questions: [Q('Brand new?', 'New', ['Yes', 'No'])] });
	await sleep(200);
	check('a card newer than the last status stays', (await docked()).includes('qj'), await docked());
	pushStatus({ asks: 2, askIds: ['qh', 'qj'], pending: [], state: 'idle' });
	await sleep(300);
	check('the next status keeps the open ones and folds the one no longer pending', (await docked()) === 'qh,qj', await docked());
	pushStatus({ asks: 0, askIds: [], pending: [], state: 'idle' });
	await sleep(300);
	check('with nothing open the dock is gone', (await desk.locator('#log .qdock').count()) === 0);

	/* 11. history built out of view (Ben, 2026-11-19: a screenshot of answered records piled under the newest reply): a card answered
	   in an older stretch, or in the fresh copy built behind a cached chat, folds in its own spot, never at the bottom */
	{
		let hs = 9000; const H = (ev) => ({ ...ev, seq: ++hs });
		const recs = (pg) => pg.evaluate(() => { const kids = [...document.querySelector('#log').children]; const at = (re) => kids.findIndex((k) => re.test(k.textContent)); return { inDock: [...document.querySelectorAll('.qdock > *')].map((c) => c.className.split(' ').slice(0, 2).join('.') + ':' + (c.dataset.req || '')), old: at(/Old one\? → Yes/), newest: at(/The newest reply/), late: at(/Late one\? → No/), last: kids.at(-1)?.className || '' }; });
		onConnect = { status: status({ askIds: ['qo2'], asks: 1 }), partial: null, older: 1,
			history: [H({ t: 'assistant', uuid: 'hn1', blocks: [{ type: 'text', text: 'The newest reply.' }] })],
			olderEvents: [H({ t: 'user', uuid: 'ho1', text: 'old work' }), H({ t: 'question', reqId: 'qo1', async: true, questions: [Q('Old one?', 'Old', ['Yes', 'No'])] }), H({ t: 'assistant', uuid: 'ho2', blocks: [{ type: 'text', text: 'Carrying on meanwhile.' }] }), H({ t: 'resolved', reqId: 'qo1', answers: { 'Old one?': 'Yes' } }), H({ t: 'question', reqId: 'qo2', async: true, questions: [Q('Still open?', 'Open', ['Yes', 'No'])] })] };
		const hp = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
		hp.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
		await hp.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
		for (let i = 0; i < 60 && !(await hp.evaluate(() => /Old one/.test(document.querySelector('#log')?.textContent || ''))); i++) await sleep(250);
		await sleep(500);
		let r = await recs(hp);
		check('an older stretch: the answered card folds in its own spot, above the newer reply', r.old >= 0 && r.old < r.newest, JSON.stringify(r));
		check('…and nothing but the open card is at the bottom', JSON.stringify(r.inDock) === '["card.qcard:qo2"]' && /qdock/.test(r.last), JSON.stringify(r));
		// the stream drops and comes back: the fresh copy is built off screen behind the one on show, then swapped in
		onConnect.history = [...onConnect.olderEvents, H({ t: 'question', reqId: 'qo3', async: true, questions: [Q('Late one?', 'Late', ['Yes', 'No'])] }), H({ t: 'resolved', reqId: 'qo3', answers: { 'Late one?': 'No' } }), ...onConnect.history];
		onConnect.older = 0; onConnect.olderEvents = [];
		for (const res of subs) res.end();
		for (let i = 0; i < 60 && !(await hp.evaluate(() => /Late one/.test(document.querySelector('#log')?.textContent || ''))); i++) await sleep(250);
		await sleep(600);
		r = await recs(hp);
		check('a rebuild behind the cached copy: answered cards fold in their spots', r.old >= 0 && r.late >= 0 && r.late < r.newest && r.old < r.newest, JSON.stringify(r));
		check('…and the bottom holds only the open card', JSON.stringify(r.inDock) === '["card.qcard:qo2"]', JSON.stringify(r));
		await hp.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qc-history.png` });
		await hp.close();
	}
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0); /* not process.exit(): see lib/end.mjs */
