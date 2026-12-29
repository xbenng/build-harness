// Stubbed-page check of the turn's checklist fold (js/turn-cards.js; Ben, 2026-12-19: "task list card should be collapsible"), no server:
// node test/turnplan-fold-stub.mjs. On a desktop and a phone, a live update_plan docks the checklist above the message box; its title
// is a button (aria-expanded, aria-controls the list, the fold chevron) that folds the card to one line, "1 of 3 done · now: <step>",
// and opens it again, by click and by Enter / Space with the focus kept across the next update. The fold is remembered per device
// (localStorage turnplan-folded): the card settles into the transcript folded, and a reload draws the chat's checklist folded.
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-cccccccccccc';
const status = (extra = {}) => ({ id: A, cwd: '/tmp/tp', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Plan chat', since: null, activity: null, follows: [], ...extra });
const row = { id: A, cwd: '/tmp/tp', account: 'personal', project: 'tp', title: 'Plan chat', firstPrompt: 'Plan chat', last: Date.now(), createdAt: Date.now(), state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(), partial: null, project: 'tp', models: [] };
const EV = `/api/sessions/${A}/events`;
const LONG = 'Write the stubbed page check for the fold with a step name long enough to need an ellipsis on a phone screen';
const items = (n) => ['Read the card code', LONG, 'Ship it'].map((content, i) => ({ content, status: i < n ? 'completed' : i === n ? 'in_progress' : 'pending' }));
// live: the chat's own TodoWrite (issue #99); the reload's history: build's old update_plan, which older chats still have
const plan = (id, n) => ({ t: 'assistant', uuid: 'p-' + id, blocks: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos: items(n).map((x) => ({ ...x, activeForm: x.content })) } }] });
const planRes = (id) => ({ t: 'tool_result', id, text: 'Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress.' });
const oldPlan = (id, n, intro) => ({ t: 'assistant', uuid: 'p-' + id, blocks: [{ type: 'tool_use', id, name: 'mcp__build__update_plan', input: { ...(intro ? { intro } : {}), items: items(n) } }] });
const oldRes = (id, n) => ({ t: 'tool_result', id, text: `Checklist updated.\n<plan>${JSON.stringify({ intro: 'Fold the checklist', items: items(n) })}</plan>` });
const HISTORY = [{ t: 'user', uuid: 'u1', text: 'make the checklist fold' }, oldPlan('t1', 0, 'Fold the checklist'), oldRes('t1', 0), oldPlan('t2', 1), oldRes('t2', 1), { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Done.' }] }, { t: 'result' }];

const look = (page) => page.evaluate(() => {
	const cards = [...document.querySelectorAll('.card.turnplan')], c = cards[0]; if (!c) return null;
	const b = c.querySelector('.tp-t'), list = c.querySelector('ul.todo'), sum = c.querySelector('.tp-sum'), r = c.getBoundingClientRect(), br = b.getBoundingClientRect();
	return { n: cards.length, docked: Boolean(c.closest('#planbar')), inLog: Boolean(c.closest('#log')), folded: c.classList.contains('folded'), exp: b.getAttribute('aria-expanded'), ctl: b.getAttribute('aria-controls'), listId: list?.id,
		listShown: list ? getComputedStyle(list).display !== 'none' : false, sum: sum && getComputedStyle(sum).display !== 'none' ? sum.textContent : null, chev: Boolean(b.querySelector('.fchev svg')), tag: b.tagName,
		h: Math.round(r.height), btnH: Math.round(br.height), over: c.scrollWidth > c.clientWidth + 1 || r.right > innerWidth + 1, focus: document.activeElement === b, saved: localStorage.getItem('turnplan-folded'), items: list ? list.children.length : 0 };
});

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const context = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context.newPage();
		const api = { 'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status: status() }, [`/api/sessions/${A}/older`]: { events: [], older: 0 } };
		const stub = await installStub(page, { api, streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, { t: 'user', uuid: 'u1', text: 'make the checklist fold' }, { t: 'caughtup' }] } });
		await page.goto(stub.url(`#/s/${A}`));
		await page.waitForFunction(() => document.querySelector('#log'), null, { timeout: 8000 });
		await sleep(300);
		stub.push(EV, plan('t1', 0));
		await page.waitForFunction(() => document.querySelector('#planbar .card.turnplan'), null, { timeout: 8000 });
		let s = await look(page);
		check(`${kind}: a live checklist docks above the message box, open`, s?.docked && !s.folded && s.exp === 'true' && s.listShown && s.items === 3 && s.sum === null, JSON.stringify(s));
		check(`${kind}: its title is a button with the fold chevron, controlling the list`, s?.tag === 'BUTTON' && s.chev && s.ctl && s.ctl === s.listId, JSON.stringify(s));
		check(`${kind}: the title row takes the tap out to the card's edges`, s?.btnH >= 36, `${s?.btnH} px`);
		const openH = s?.h;
		await page.click('#planbar .tp-t');
		s = await look(page);
		check(`${kind}: a click folds it to one line`, s?.folded && s.exp === 'false' && !s.listShown && s.sum === `0 of 3 done · now: Read the card code` && s.h < openH && s.h <= 50, JSON.stringify(s));
		check(`${kind}: the fold is saved per device`, s?.saved === '1');
		stub.push(EV, planRes('t1')); stub.push(EV, plan('t2', 1)); await sleep(150);
		s = await look(page);
		check(`${kind}: folded, an update changes the one line`, s?.folded && s.sum === `1 of 3 done · now: ${LONG}`, s?.sum);
		check(`${kind}: a long step ellipsizes, nothing spills sideways`, s && !s.over && s.h < 64, JSON.stringify(s));
		// keys: focus the title, Enter opens, an update keeps the focus on it, Space folds again
		await page.focus('#planbar .tp-t'); await page.keyboard.press('Enter'); await sleep(50);
		s = await look(page);
		check(`${kind}: Enter opens it`, s && !s.folded && s.exp === 'true' && s.listShown && s.saved === '0', JSON.stringify(s));
		stub.push(EV, planRes('t2')); await sleep(150);
		s = await look(page);
		check(`${kind}: the focus stays on the title through an update`, s?.focus, JSON.stringify(s));
		await page.keyboard.press('Space'); await sleep(50);
		s = await look(page);
		check(`${kind}: Space folds it`, s?.folded && s.exp === 'false' && s.saved === '1', JSON.stringify(s));
		check(`${kind}: folded, the card is one 44 px-ish line`, s && s.h <= 50 && s.btnH >= 44, `${s?.h} / ${s?.btnH} px`);
		await page.screenshot({ path: `/tmp/turnplan-fold-${kind}-folded.png` });
		// the turn ends: the card settles into the transcript, still folded
		stub.push(EV, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Done.' }] }); stub.push(EV, { t: 'result' }); await sleep(200);
		s = await look(page);
		check(`${kind}: the finished checklist settles into the transcript folded`, s?.inLog && !s.docked && s.folded && s.n === 1, JSON.stringify(s));
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		// a reload (the same device): the chat's checklist is drawn folded from the history
		const page2 = await context.newPage();
		const stub2 = await installStub(page2, { api, streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, ...HISTORY, { t: 'caughtup' }] } });
		await page2.goto(stub2.url(`#/s/${A}`));
		await page2.waitForFunction(() => document.querySelector('#log .card.turnplan'), null, { timeout: 8000 });
		await sleep(200);
		s = await look(page2);
		check(`${kind}: after a reload the checklist is folded, with its summary`, s?.inLog && s.folded && s.sum === `1 of 3 done · now: ${LONG}`, JSON.stringify(s));
		await page2.click('#log .tp-t'); s = await look(page2);
		check(`${kind}: and opens from the transcript`, s && !s.folded && s.listShown && s.saved === '0', JSON.stringify(s));
		await sleep(300); await page2.screenshot({ path: `/tmp/turnplan-fold-${kind}.png` });
		check(`${kind}: no page errors after the reload`, stub2.errors.length === 0, stub2.errors.join(' | '));
		// the task tools: TaskCreate adds (its result names the number), TaskUpdate changes by that number; one card for the turn
		const page3 = await context.newPage();
		const stub3 = await installStub(page3, { api, streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, { t: 'user', uuid: 'u1', text: 'tasks' }, { t: 'caughtup' }] } });
		await page3.goto(stub3.url(`#/s/${A}`)); await page3.waitForFunction(() => document.querySelector('#log'), null, { timeout: 8000 }); await sleep(200);
		const use = (id, name, input) => ({ t: 'assistant', uuid: 'k-' + id, blocks: [{ type: 'tool_use', id, name, input }] });
		['Read the card code', LONG, 'Ship it'].forEach((subject, i) => { stub3.push(EV, use(`c${i}`, 'TaskCreate', { subject, description: subject })); stub3.push(EV, { t: 'tool_result', id: `c${i}`, text: `Task #${i + 1} created successfully: ${subject}` }); });
		stub3.push(EV, use('u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' })); stub3.push(EV, { t: 'tool_result', id: 'u1', text: 'Updated task #1 status' });
		await page3.waitForFunction(() => document.querySelector('#planbar .card.turnplan'), null, { timeout: 8000 }); await sleep(150);
		await page3.evaluate(() => localStorage.setItem('turnplan-folded', '1'));
		s = await look(page3);
		check(`${kind}: task tools draw one docked card with their three items`, s?.n === 1 && s.docked && s.items === 3, JSON.stringify(s));
		stub3.push(EV, use('u2', 'TaskUpdate', { taskId: '1', status: 'completed' })); stub3.push(EV, use('u3', 'TaskUpdate', { taskId: '2', status: 'in_progress' })); await sleep(150);
		s = await look(page3);
		check(`${kind}: TaskUpdate by number moves the card on`, s?.sum === `1 of 3 done · now: ${LONG}` || (s && !s.folded && s.items === 3), JSON.stringify(s));
		const marks = await page3.evaluate(() => [...document.querySelectorAll('#planbar ul.todo li')].map((li) => li.className).join());
		check(`${kind}: the items' states are the tasks' states`, marks === 'completed,in_progress,pending', marks);
		check(`${kind}: no task-tool steps are drawn as plain steps`, await page3.evaluate(() => !document.querySelector('#log .step')?.textContent?.includes('plan')), '');
		check(`${kind}: no page errors with the task tools`, stub3.errors.length === 0, stub3.errors.join(' | '));
		// a message typed into the running turn (midTurn) is not a new turn: the card stays docked and goes on updating; a new turn settles it
		stub3.push(EV, { t: 'user', uuid: 'm1', text: 'also look at this', midTurn: true }); await sleep(150);
		const oldNote = () => page3.evaluate(() => { const o = document.querySelector('#planbar .tp-old'); return o && !o.hidden && o.textContent; });
		await page3.evaluate(() => localStorage.setItem('turnplan-folded', '0')); await page3.evaluate(() => document.querySelectorAll('.card.turnplan').forEach((c) => c.classList.remove('folded')));
		check(`${kind}: after a mid-turn message the docked card says it is from before it`, (await oldNote()) === 'From before your last message', String(await oldNote()));
		if (kind === 'phone') await page3.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/plan-before-last.png` });
		stub3.push(EV, use('u4', 'TaskCreate', { subject: 'A fourth step', description: 'x' })); stub3.push(EV, { t: 'tool_result', id: 'u4', text: 'Task #4 created successfully: A fourth step' }); await sleep(150);
		s = await look(page3);
		check(`${kind}: the next update clears that`, !(await oldNote()));
		check(`${kind}: a message sent mid-turn leaves the card docked, and it takes the next update`, s?.n === 1 && s.docked && !s.inLog && s.items === 4, JSON.stringify(s));
		stub3.push(EV, { t: 'user', uuid: 'n1', text: 'a new turn' }); await sleep(150);
		s = await look(page3);
		check(`${kind}: a new turn's message settles it into the transcript`, s?.inLog && !s.docked, JSON.stringify(s));
		await context.close();
	}
} finally { await browser.close(); }
summary();
