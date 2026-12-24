// Stubbed-page check of a workflow's per-agent detail under its activity row, no server: node test/workflow-stub.mjs
// Folded by default; opens and closes; the state is remembered per run; phases and agent rows; the quiet mark; a tap on an agent
// sends the subagent request with run and agentId and opens the sheet; keyboard (the toggle is a button).
// Also (merged from e2e-wake-panel.mjs) the same panel with wake rows and progress bars, at the phone's 390 px width: the header title
// and the start of each wake label are visible, the cancel buttons are inside the panel, a clock (not the working spinner) when only wake
// rows are there, the spinner back with a progress bar, a later day shows its date, and no stray "null" text in any bar combination.
// (The "2 wake-ups" header, two rows and "by HH:MM" are also asserted by activity-stub.mjs.)
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const wfd = { run: 'wf_aaaa1111-b2', more: 5, moreRunning: 2, moreFinished: 3,
	phases: [{ title: 'Plan', total: 5, running: 2, done: 3, failed: 0 }, { title: 'Review', total: 2, running: 0, done: 1, failed: 1 }],
	agents: [
		{ id: 'a1abcdef', label: 'impl:<b>one</b>', phase: 'Plan', state: 'running', startedAt: now - 90e3, lastTool: 'Bash', quietMin: 12 },
		{ id: 'a2abcdef', label: 'impl:two', phase: 'Plan', state: 'running', startedAt: now - 30e3, lastTool: 'Read', quietMin: 1 },
		{ id: 'a3abcdef', label: 'rev:one', phase: 'Review', state: 'done', startedAt: now - 300e3, endedAt: now - 60e3 },
		{ id: 'a4abcdef', label: 'rev:two', phase: 'Review', state: 'failed', startedAt: now - 300e3, endedAt: now - 120e3 },
	] };
const wfd2 = { ...wfd, run: 'wf_bbbb2222-c3', more: 0, moreRunning: 0, moreFinished: 0 };
const task = { id: 'wf1', type: 'local_workflow', background: true, description: 'A workflow', since: now - 400e3, summary: 'step two', workflow: wfd };
const plain = { id: 'wf0', type: 'local_workflow', background: true, description: 'No detail yet', since: now - 5e3, workflow: undefined };
const bigOf = (run) => ({ ...wfd, run, agents: Array.from({ length: 30 }, (_, i) => ({ id: `b${i}abcdef`, label: `big agent ${i}`, phase: 'Plan', state: 'running', startedAt: now - 1e3 * i })) });
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], tasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Wf chat', since: null, activity: null };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Wf chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: { ...status, tasks: [{ ...task, workflow: bigOf('wf_aaaa1111-b2') }] }, partial: null, project: 'smoke', models: [] };
const B = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const EV = `/api/sessions/${A}/events`, EVB = `/api/sessions/${B}/events`;
const rowB = { ...row, id: B, title: 'Other chat' }, statusB = { ...status, id: B, title: 'Other chat' };
const HELLOB = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: { ...statusB, tasks: [{ ...task, workflow: bigOf('wf_cccc3333-d4') }] }, partial: null, project: 'smoke', models: [] };
const subEvents = { events: [{ t: 'user', text: 'The agent task' }, { t: 'assistant', blocks: [{ type: 'text', text: 'Working' }] }], running: true };

const wakes = [
	{ id: 'aaaaaaaa', label: 'after the next restart (commit 1234abcde) or at 23:59', due: Date.now() + 3600e3 },
	{ id: 'bbbbbbbb', label: 'when /srv/projects/build-harness/some/long/path/file.json changes', due: Date.now() + 7200e3 },
];
const wbars = {
	full: { id: 'main', label: 'Copying', n: 3, total: 10, frac: 0.3, eta: 40, done: false },
	bare: { id: 'main' }, // no label, no n, no frac, no eta
	nolabel: { id: 'x', n: 5 },
	done: { id: 'main', label: 'Build', frac: 1, done: true, ok: true },
};
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', ...(kind === 'phone' ? { viewport: { width: 360, height: 780 } } : {}) })).newPage();
		const stub = await installStub(page, {
			api: { 'GET /api/sessions': { sessions: [row, rowB] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${B}`]: { status: statusB }, [`/api/sessions/${B}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, '/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/share': { enabled: false, links: [] },
				[`/api/sessions/${A}/subagent`]: subEvents },
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, { t: 'caughtup' }], [EVB]: [HELLOB, { t: 'caughtup' }] },
		});
		let seq = 0;
		// the fixtures' times are relative to script start: re-base them to now, as activity-stub does, so the age text (1m 3\ds) holds however long the script has run
		const rebase = (tasks) => { const d = Date.now() - now; return JSON.parse(JSON.stringify(tasks), (k, v) => (typeof v === 'number' && (k === 'startedAt' || k === 'endedAt' || k === 'since') ? v + d : v)); };
		const paint = async (tasks) => { await stub.push(EV, { t: 'status', status: { ...status, tasks: rebase(tasks), id: A, since: ++seq } }); await sleep(200); };
		const n = (sel) => page.locator(sel).count();
		const text = (sel) => page.locator(sel).first().innerText().catch(() => '');
		await page.goto(stub.url(`#/s/${A}`));
		await page.evaluate(() => { localStorage.setItem('tasks-folded', '0'); localStorage.removeItem('wf-open:wf_aaaa1111-b2'); });
		await waitFor(async () => (await stub.streams()).some((u) => u.includes(EV)), { timeout: 8000 });
		await sleep(400);

		await paint([task, plain]);
		check(`${kind}: the workflow row keeps its line`, /Workflow\s+A workflow\s+6m \d\ds\s+step two/i.test(await text('#bgbar .twf .trow')), await text('#bgbar .twf .trow'));
		check(`${kind}: a workflow without detail has no toggle`, (await n('#bgbar .twfx')) === 1 && (await n('#bgbar .trow')) === 2);
		check(`${kind}: folded by default`, (await n('#bgbar .wfd')) === 0 && (await page.locator('#bgbar .twfx').getAttribute('aria-expanded')) === 'false' && /▸/.test(await text('#bgbar .twfx')));

		await page.locator('#bgbar .twfx').click(); await sleep(150);
		check(`${kind}: the toggle opens it and remembers per run`, (await n('#bgbar .wfd')) === 1 && (await page.evaluate(() => localStorage.getItem('wf-open:wf_aaaa1111-b2'))) === '1' && (await page.locator('#bgbar .twfx').getAttribute('aria-expanded')) === 'true');
		const phases = await page.evaluate(() => [...document.querySelectorAll('#bgbar .wfph')].map((e) => e.innerText.replace(/\s+/g, ' ')));
		check(`${kind}: one line per phase with counts`, phases.length === 2 && /Plan.*3\/5 done · 2 running/.test(phases[0]) && /Review.*1\/2 done · 1 failed/.test(phases[1]) && !/0 running/.test(phases[1]), JSON.stringify(phases));
		const ag = await page.evaluate(() => [...document.querySelectorAll('#bgbar .wfa')].map((e) => e.innerText.replace(/\s+/g, ' ')));
		check(`${kind}: one row per agent: label, phase, last tool, time`, ag.length === 4 && /impl:<b>one<\/b>.*1m 3\ds.*Plan · using Bash/.test(ag[0]) && /rev:one.*4m 00s.*Review/.test(ag[2]), JSON.stringify(ag));
		check(`${kind}: labels are text, not HTML`, (await n('#bgbar .wfa b')) === 0);
		check(`${kind}: the quiet mark only from 10 minutes`, /quiet 12 min/.test(ag[0]) && !/quiet/.test(ag[1]) && (await n('#bgbar .wfq')) === 1);
		check(`${kind}: spinner, tick and cross`, (await n('#bgbar .wfa.running .tspin')) === 2 && (await n('#bgbar .wfa.done .wfi.ok')) === 1 && (await n('#bgbar .wfa.failed .wfi.bad')) === 1);
		check(`${kind}: the cap note counts running and finished apart`, /\+2 more running · \+3 more finished/.test(await text('#bgbar .wfmore')), await text('#bgbar .wfmore'));
		check(`${kind}: the rows fit the width`, await page.evaluate(() => { const b = document.getElementById('bgbar'); return b.scrollWidth <= b.clientWidth + 1 && [...b.querySelectorAll('.wfa')].every((e) => e.scrollWidth <= e.clientWidth + 1); }));
		const t0 = await text('#bgbar .wfa .tel');
		check(`${kind}: a running agent's time ticks`, (await waitFor(async () => (await text('#bgbar .wfa .tel')) !== t0 ? true : null, { timeout: 3000, every: 100 })) === true, t0);

		// a status frame while open keeps it open; another run starts folded
		await paint([{ ...task, summary: 'step three' }, plain]);
		check(`${kind}: a new status keeps it open`, (await n('#bgbar .wfd')) === 1);
		// a long agent list keeps its scroll position across status frames
		const big = { ...wfd, agents: Array.from({ length: 30 }, (_, i) => ({ id: `b${i}abcdef`, label: `big agent ${i}`, phase: 'Plan', state: 'running', startedAt: now - 1e3 * i })) };
		await paint([{ ...task, workflow: big }]);
		const top1 = await page.evaluate(() => { const l = document.querySelector('#bgbar .tlist'); l.scrollTop = 150; return l.scrollTop; });
		check(`${kind}: the long list scrolls`, top1 > 50, String(top1));
		await paint([{ ...task, workflow: big, summary: 'step four' }]);
		check(`${kind}: a status frame keeps the list scrolled`, (await page.evaluate(() => document.querySelector('#bgbar .tlist').scrollTop)) === top1);
		// switching chat: the other chat's list starts at the top, whatever the old list was scrolled to
		await page.evaluate(() => localStorage.setItem('wf-open:wf_cccc3333-d4', '1'));
		await page.evaluate((b) => { location.hash = `#/s/${b}`; }, B);
		await waitFor(async () => (await stub.streams()).some((u) => u.includes(EVB)), { timeout: 8000 });
		await sleep(400);
		const topB = await page.evaluate(() => document.querySelector('#bgbar .tlist')?.scrollTop);
		check(`${kind}: another chat's list starts at the top (its hello paints its own open workflow)`, topB === 0, String(topB));
		await stub.push(EVB, { t: 'status', status: { ...statusB, tasks: [{ ...task, workflow: bigOf('wf_cccc3333-d4') }], since: ++seq } }); await sleep(250);
		check(`${kind}: and stays at the top on its next status`, (await page.evaluate(() => document.querySelector('#bgbar .tlist')?.scrollTop)) === 0);
		const topB2 = await page.evaluate(() => { const l = document.querySelector('#bgbar .tlist'); l.scrollTop = 90; return l.scrollTop; });
		check(`${kind}: the other chat's list scrolls on its own`, topB2 > 50 && topB2 !== top1, String(topB2));
		await page.evaluate((a) => { location.hash = `#/s/${a}`; }, A);
		await waitFor(async () => (await stub.streams()).some((u) => u.includes(EV)), { timeout: 8000 });
		await sleep(400);
		const topA = await page.evaluate(() => document.querySelector('#bgbar .tlist')?.scrollTop);
		check(`${kind}: back in the first chat its list is there, at the top or its own place, never the other chat's`, (topA === 0 || topA === top1) && topA !== topB2, `${topA} (other chat had ${topB2})`);
		await paint([task]);
		await paint([{ ...task, workflow: wfd2 }]);
		check(`${kind}: another run starts folded`, (await n('#bgbar .wfd')) === 0);
		await paint([task]);
		check(`${kind}: the first run is still open`, (await n('#bgbar .wfd')) === 1);

		// keyboard: Enter on the toggle folds it
		await page.locator('#bgbar .twfx').focus(); await page.keyboard.press('Enter'); await sleep(150);
		check(`${kind}: Enter folds it again, focus stays on the toggle`, (await n('#bgbar .wfd')) === 0 && (await page.evaluate(() => document.activeElement?.classList.contains('twfx'))));
		await page.keyboard.press('Space'); await sleep(150);
		check(`${kind}: Space opens it`, (await n('#bgbar .wfd')) === 1);

		// a tap on an agent sends run and agentId
		const m = stub.calls.length;
		await page.locator('#bgbar .wfa').nth(2).click(); await sleep(400);
		const sent = stub.calls.slice(m).filter((c) => c.path.endsWith('/subagent')).map((c) => c.body);
		check(`${kind}: tapping an agent asks for its transcript with the run`, sent.length >= 1 && sent[0] === JSON.stringify({ agentId: 'a3abcdef', run: 'wf_aaaa1111-b2' }), JSON.stringify(sent));
		check(`${kind}: it opens in the subagent sheet, with no message box`, (await n('#sheet .subview')) === 1 && /The agent task/.test(await text('#sheet')) && (await page.locator('#sheet .subsaybox').isHidden()));
		// a long phase title shrinks with an ellipsis and keeps its counts whole
		await paint([{ ...task, workflow: { ...wfd, phases: [{ title: 'A very long phase title that goes on and on for sixty chars', total: 5, running: 2, done: 3, failed: 1 }, wfd.phases[1]] } }]);
		const ph = await page.evaluate(() => { const e = document.querySelector('#bgbar .wfph'), sp = e.querySelector('span'), b = e.querySelector('b'); const r = e.getBoundingClientRect(), s = sp.getBoundingClientRect(); return { fits: s.right <= r.right + 1, cut: b.scrollWidth > b.clientWidth, txt: sp.textContent, sw: sp.scrollWidth <= sp.clientWidth + 1 }; });
		check(`${kind}: a long phase title is cut, its counts stay whole`, ph.fits && ph.sw && (kind === 'desktop' || ph.cut) && /1 failed/.test(ph.txt), JSON.stringify(ph));

		// ---- wake rows and progress bars in the same panel (merged from e2e-wake-panel.mjs); close the sheet, use the phone's own width
		await page.keyboard.press('Escape'); await sleep(300);
		if (kind === 'phone') await page.setViewportSize({ width: 390, height: 844 });
		const wpaint = async (st) => {
			await stub.push(EV, { t: 'status', status: { ...status, ...st, id: A, since: ++seq } });
			await sleep(200);
			return page.evaluate(() => { const b = document.getElementById('bgbar'); return { text: b.innerText, hidden: b.hidden, head: b.querySelector('.thead b')?.getBoundingClientRect().width || 0, rows: [...b.querySelectorAll('.wlab')].map((e) => { const r = e.getBoundingClientRect(), p = b.getBoundingClientRect(); return { l: r.left - p.left, w: r.width, txt: e.textContent }; }), x: [...b.querySelectorAll('.wx')].map((e) => e.getBoundingClientRect().right - b.getBoundingClientRect().right) }; });
		};
		let r = await wpaint({ wakes, progress: [], tasks: [] });
		check(`${kind}: wake panel: header title has width`, r.head > 20, JSON.stringify(r.text.slice(0, 60)) + ' w' + r.head);
		check(`${kind}: wake labels start inside the panel and show their start`, r.rows.every((x) => x.l >= 0 && x.w > 40) && /Wakes/.test(r.text), JSON.stringify(r.rows));
		check(`${kind}: cancel buttons inside the panel`, r.x.every((d) => d <= 0.5), JSON.stringify(r.x));
		const hd = await page.evaluate(() => ({ spin: Boolean(document.querySelector('#bgbar .thead .tspin')), clock: Boolean(document.querySelector('#bgbar .thead .tclock')) }));
		check(`${kind}: wake rows only: a clock, not the working spinner`, !hd.spin && hd.clock, JSON.stringify(hd));
		const later = Date.now() + 2 * 86400e3;
		await wpaint({ wakes: [{ id: 'dddddddd', label: 'in 2 days', due: later }], progress: [], tasks: [] });
		const dd = await page.evaluate((ms) => ({ text: document.querySelector('#bgbar .wdue')?.textContent || '', date: new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' }) }), later);
		check(`${kind}: a later day shows its date`, dd.text.startsWith(`by ${dd.date} `) && /\d{1,2}[:.]\d\d/.test(dd.text.slice(`by ${dd.date} `.length)), JSON.stringify(dd));
		await wpaint({ wakes, progress: [wbars.full], tasks: [] });
		check(`${kind}: with a progress bar the spinner is back`, await page.evaluate(() => Boolean(document.querySelector('#bgbar .thead .tspin'))));
		for (const [name, b] of Object.entries(wbars)) for (const withWake of [false, true]) {
			r = await wpaint({ wakes: withWake ? wakes : [], progress: [b], tasks: [] });
			check(`${kind}: no stray null (${name}${withWake ? ' + wakes' : ''})`, !/null|undefined|NaN/.test(r.text), JSON.stringify(r.text));
		}
		r = await wpaint({ wakes, progress: [wbars.full], tasks: [{ id: 't1', type: 'local_bash', background: true, description: 'sleep', since: Date.now() - 5000 }] });
		check(`${kind}: no stray null with a task`, !/null|undefined|NaN/.test(r.text), JSON.stringify(r.text));
		r = await wpaint({ wakes: [], progress: [], tasks: [{ id: 't1', type: 'local_bash', background: true, description: 'sleep', since: Date.now() - 5000 }] });
		check(`${kind}: no stray null, task only`, !/null|undefined|NaN/.test(r.text), JSON.stringify(r.text));
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
