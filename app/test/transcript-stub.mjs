// Stubbed-page check of the transcript renderer, no server: node test/transcript-stub.mjs [--record]
// A scripted event stream goes through every event type renderEv handles, on a phone and on a desktop: user messages (plain, with pictures and
// files, sent while Claude was working, from another build chat, a build status note, a wake-up), assistant text (streamed, then final, with
// the read-aloud button), thinking (live, redacted, with text), tool steps of every kind (Bash, Read of a picture and of code, Edit with a diff,
// a slimmed Edit, MultiEdit, Write, TodoWrite, a subagent with its own steps, a build script, a dispatch with its Follow pill, memories,
// results that fail, are blocked, run in the background or launch a subagent), a group folding, the working line in every phase, a question
// card, a permission card with its analysis, a plan, a secret, compaction, notes, errors, a take-over card, a follow row, the sign-in card, an
// older stretch loaded on scrolling up, a chat reopened from its history cache, and the message times. Interactions follow (fold, open a
// step, the rail, the Follow pill, read aloud, Stop, scroll up and the jump button, the sheet of a message, the times on hover or tap).
// The DOM of the open chat (tags, classes, text, data-* attributes, with times and clocks normalised) and every request sent are compared
// with the recorded run (transcript-stub.golden.json). Written on the single-file app.js and kept as the characterisation test while the
// Re-recorded 2026-12-10 (public sharing, additions only): each reply's ⋯ button (button.mmore) and the message sheet's three link actions (div.msglinks: Copy link to this message, Copy public link to it, Share public link…).
// render pipeline moves out of it into public/js/transcript.js. --record rewrites the golden file. (2026-12-21: re-recorded for the data-mark / data-mark-c attributes on chat marks drawn before their mark is known (js/marks.js repaints them when it arrives); with those attributes stripped the recording is identical.) (2026-12-14: re-recorded for labels off a Mac, js/keys.js kl(): "(Ctrl+E)", "(Ctrl+D)", "Send (Ctrl+Enter)"; nothing else changed.) (2026-12-11: build's status note, wake-up and
// follow update became build rows, .sysmsg, folded, "not from Ben": js/sysmsg.js; re-recorded, the diff is those three rows only.) (2026-12-10: the wake header's ⏰ became the clock icon, design guide: no emoji as icons.)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const GOLDEN = new URL('./transcript-stub.golden.json', import.meta.url).pathname;
const RECORD = process.argv.includes('--record');
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb', PEER = '22222222-2222-4222-8222-222222222222', TARGET = '33333333-3333-4333-8333-333333333333';
const FIXED = Date.UTC(2026, 10, 27, 12, 0, 0); // the page's clock is held here (and keeps running) so the times read the same every day
const T = (h) => FIXED - h * 3600e3;
const status = (id, extra = {}) => ({ id, cwd: '/tmp/tr', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Transcript chat', since: null, activity: null,
	follows: [{ id: 'abcd1234', on: true, ended: false, target: TARGET, title: 'The job', tool: 'dispatch', last: { text: 'started' } }], ...extra });
const row = (id, title, last) => ({ id, cwd: '/tmp/tr', account: 'personal', project: 'tr', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = (id, extra = {}) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 2, status: status(id), partial: null, project: 'tr', models: [], ...extra });
const EV = (id) => `/api/sessions/${id}/events`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const BIG = (c) => c.repeat(2500);
const tu = (id, name, input, extra = {}) => ({ t: 'assistant', uuid: 'tu-' + id, blocks: [{ type: 'tool_use', id, name, input }], ...extra });
const tr = (id, text, extra = {}) => ({ t: 'tool_result', id, text, ...extra });

// the history, drawn while the page is catching up
const HISTORY = [
	{ t: 'init', commands: [{ name: 'compact', description: 'x' }] }, { t: 'models', models: [{ value: 'claude-haiku-4-5-20251001', label: 'Haiku' }] },
	{ t: 'user', uuid: 'u1', ts: T(30), text: 'Hello there, please look at things' },
	{ t: 'user', uuid: 'u2', ts: T(29), text: `[Message sent from another build chat ${PEER} via build tools]\nplease check the thing` },
	{ t: 'user', uuid: 'u3', ts: T(28), text: '[Status update from build, not from Ben. For your information.]\nThe merge finished\n[Tell Ben briefly what happened.]' },
	{ t: 'user', uuid: 'u4', ts: T(27), text: '[Wake-up abcd1234 from build: after the next restart]\nI am back' },
	{ t: 'assistant', uuid: 'a1', ts: T(26), blocks: [{ type: 'thinking', text: 'Let me think it over', took: 4000, tokens: 120 }, { type: 'thinking', text: '', took: 900, tokens: 50 }, { type: 'text', text: 'Here is **bold** text with [a file](app/x.js) and `code`.' }] },
	{ t: 'user', uuid: 'u5', ts: T(3), text: 'now run things' },
	tu('tuBash', 'Bash', { command: 'ls -la /tmp && echo "done"', description: 'list' }, { ts: T(2.9) }), tr('tuBash', 'a\nb\nc'),
	tu('tuPic', 'Read', { file_path: '/tmp/pic.png' }), tr('tuPic', '(1 image)', { images: 1 }),
	tu('tuRd', 'Read', { file_path: '/tmp/x.js' }), tr('tuRd', '     1\tconst a = 1;\n     2\tconst b = "two";'),
	tu('tuEd', 'Edit', { file_path: '/tmp/x.js', old_string: 'const a = 1;', new_string: 'const a = 2;\nconst c = 3;' }), tr('tuEd', 'edited'),
	tu('tuBig', 'Edit', { file_path: '/tmp/big.js', old_string: BIG('a'), new_string: BIG('b') }), tr('tuBig', 'ok'),
	tu('tuMulti', 'MultiEdit', { file_path: '/tmp/m.py', edits: [{ old_string: 'x = 1', new_string: 'x = 2' }, { old_string: 'y', new_string: 'z' }] }), tr('tuMulti', 'ok'),
	tu('tuWr', 'Write', { file_path: '/tmp/new.sh', content: 'echo hi\necho there' }), tr('tuWr', 'written'),
	tu('tuTodo', 'TodoWrite', { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }, { content: 'three', status: 'pending' }] }), tr('tuTodo', 'ok'),
	tu('tuGrep', 'Grep', { pattern: 'needle' }), tr('tuGrep', 'x.js:1'),
	tu('tuWeb', 'WebFetch', { url: 'https://example.com/page' }), tr('tuWeb', 'page text'),
	tu('tuMcp', 'mcp__srv__tool', { arg: 'value' }), tr('tuMcp', 'mcp out'),
	tu('tuMem', 'Read', { file_path: '/home/user/.claude/projects/p/memory/foo.md' }), tr('tuMem', 'memory text'),
	tu('tuBad', 'Bash', { command: 'false' }), tr('tuBad', 'exit 1', { isError: true }),
	tu('tuDeny', 'Bash', { command: 'rm x' }), tr('tuDeny', "The user doesn't want to proceed with this tool use.", { isError: true }),
	tu('tuBgc', 'Bash', { command: 'sleep 300', run_in_background: true }), tr('tuBgc', 'Command running in background with ID: b1'),
	tu('tuAg', 'Task', { description: 'Look around', prompt: 'Explore the tree' }),
	{ t: 'assistant', parent: 'tuAg', blocks: [{ type: 'tool_use', id: 'sub1', name: 'Bash', input: { command: 'ls' } }, { type: 'text', text: 'I am looking at the files' }] }, { t: 'tool_result', parent: 'tuAg', id: 'sub1', text: 'x', isError: true },
	{ t: 'task', toolUseId: 'tuAg', kind: 'task_progress', summary: 'Halfway through the tree' }, { t: 'task', kind: 'task_notification', status: 'completed' }, tr('tuAg', 'The tree has three folders'),
	tu('tuAs', 'Agent', { description: 'In the background', prompt: 'Do it later' }), tr('tuAs', 'Async agent launched with id 1'),
	tu('tuScr', 'mcp__build__run_script', { description: 'many calls', code: 'const a = await tools.read("x");\nprint(a);' }),
	{ t: 'assistant', parent: 'tuScr', blocks: [{ type: 'tool_use', id: 'sc1', name: 'Read', input: { file_path: '/tmp/a' } }] }, tr('tuScr', 'script output'),
	tu('tuDis', 'mcp__buildctl__dispatch', { message: 'do it' }), tr('tuDis', `{"chat":"${TARGET}","title":"The job","follow":{"id":"abcd1234","on":true}}`),
	{ t: 'memory', memories: [{ name: 'mem-a', content: 'about a' }, { name: 'mem-b', content: '' }] },
	{ t: 'result', ts: T(2.5) },
	{ t: 'assistant', uuid: 'a2', ts: T(2), blocks: [{ type: 'text', text: 'All done.\n\n```js\nconst z = 1;\n```\n\nSecond paragraph.' }] },
	{ t: 'compact', preTokens: 180000 }, { t: 'compact', text: 'The summary of the conversation so far.' },
	{ t: 'taskdone', status: 'failed', summary: 'a job', result: 'it failed with oops', taskId: 't1' },
	{ t: 'peer', from: 'zz', text: 'a peer text' }, { t: 'note', text: 'a pre note', pre: true }, { t: 'note', text: 'a bad note', bad: true }, { t: 'error', text: 'a hard error' },
	{ t: 'assistant', synthetic: true, blocks: [{ type: 'text', text: 'Rate limit reached' }] },
	{ t: 'follow', items: [{ chat: PEER, title: 'Peer chat', project: 'tr', text: 'finished the work' }] },
	{ t: 'takeover', text: 'A background copy is running.' },
	{ t: 'suggest', items: [{ id: 's1', text: 'try this' }] },
	{ t: 'user', uuid: 'u6', ts: T(1), text: 'sent while busy', midTurn: true },
	{ t: 'result', isError: true, text: 'The run failed badly', errors: [] },
	{ t: 'result', errors: ['one problem', 'another'] },
];
const OLDER = { events: [
	{ t: 'user', uuid: 'o1', ts: T(60), text: 'An older message' }, { t: 'assistant', uuid: 'o2', ts: T(59), blocks: [{ type: 'text', text: 'An older reply' }, { type: 'tool_use', id: 'oT', name: 'Bash', input: { command: 'echo old' } }] }, tr('oT', 'old'),
	{ t: 'result' }, { t: 'compact', preTokens: 1000 }, { t: 'init', commands: [{ name: 'old' }] }, { t: 'permission', reqId: 'oldp', tool: 'Bash', input: { command: 'x' } }, { t: 'resolved', reqId: 'oldp', decision: 'allow' },
], older: 0 };

// what the page serialises: structure, classes, text and data-* attributes, with the volatile bits (times, clocks, ids in urls) normalised
const SNAP = (sel) => {
	const root = document.querySelector(sel); if (!root) return ['(missing)'];
	const out = [];
	const txt = (s) => s.replace(/\s+/g, ' ').replace(/\b\d+h \d{2}m\b|\b\d+m \d{2}s\b|\b\d+s\b/g, '#').trim();
	const val = (n, v) => (/^data-(at|ts|ts1)$/.test(n) ? '@' : /^(src|href)$/.test(n) ? v.replace(/session=[\w-]*&?/g, '').replace(/^data:.*/, 'data:') : n === 'style' ? (/--pc:[^;]*/.exec(v) || [''])[0] : v);
	const walk = (el, d) => {
		const at = [...el.attributes].filter((a) => /^(class|data-.*|role|aria-.*|hidden|href|src|alt|title|type|open|disabled|target)$/.test(a.name) || (a.name === 'style' && /--pc/.test(a.value))).map((a) => `${a.name}=${a.name === 'class' ? a.value.split(/\s+/).filter((c) => c && c !== 'enter').join(' ') : val(a.name, a.value)}`).filter((s) => !/^(aria-expanded=|title=)?$/.test(s) || true);
		const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => txt(n.textContent)).filter(Boolean).join(' | ');
		out.push(`${'  '.repeat(d)}${el.tagName.toLowerCase()}${at.length ? ` [${at.join(' ')}]` : ''}${own ? ` "${own}"` : ''}`);
		if (el.tagName === 'svg') return;
		for (const k of el.children) walk(k, d + 1);
	};
	for (const k of root.children) walk(k, 0);
	return out;
};

const browser = await launch();
try {
	for (const kind of ['phone', 'desktop']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' })).newPage();
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript((fixed) => {
			const Real = Date, t0 = Real.now(); let shift = 0;
			class D extends Real { constructor(...a) { if (a.length) super(...a); else super(fixed + (Real.now() - t0) + shift); } static now() { return fixed + (Real.now() - t0) + shift; } }
			window.Date = D; window.__shiftDays = (n) => { shift += n * 864e5; };
		}, FIXED);
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Transcript chat', FIXED), row(B, 'Other chat', FIXED - 1), row(PEER, 'Peer chat', FIXED - 2), row(TARGET, 'The job', FIXED - 3)] },
				[`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${B}`]: { status: status(B, { title: 'Other chat', follows: [] }) },
				[`/api/sessions/${A}/older`]: OLDER, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
				[`/api/sessions/${A}/step`]: { input: { file_path: '/tmp/big.js', old_string: BIG('a'), new_string: BIG('b') }, result: 'ok' },
				'PATCH /api/follows/abcd1234': { id: 'abcd1234', on: false, ended: false, target: TARGET, title: 'The job' },
				'GET /api/board': { now: FIXED, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, '/api/accounts': { accounts: ['personal'], default: 'personal' },
				'GET /api/share': { enabled: false, links: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [{ id: 's1', name: 'Be brief', text: 'Short.' }], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'x', segments: ['s1'], lead: 'Hi' }] },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV(A)]: [HELLO(A), ...HISTORY, { t: 'caughtup' }], [EV(B)]: [HELLO(B, { older: 0 }), { t: 'user', uuid: 'b1', text: 'in chat b' }, { t: 'assistant', uuid: 'b2', blocks: [{ type: 'text', text: 'chat b reply' }] }, { t: 'caughtup' }] },
		});
		await page.route('**/tmp/pic.png*', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
		const push = (ev) => stub.push(EV(A), ev);
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' || /\/step\?/.test(c.path)).map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim().replaceAll(A, 'A').replaceAll(B, 'B'));
		const mark = () => stub.calls.length;
		const same = (name, value) => {
			const key = `${kind}:${name}`; got[key] = value;
			if (RECORD) return check(`recorded ${key}`, true, Array.isArray(value) ? `${value.length} lines` : '');
			const ok = JSON.stringify(value) === JSON.stringify(golden[key]);
			let detail = '';
			if (!ok && Array.isArray(value) && Array.isArray(golden[key])) { const g = golden[key]; const i = value.findIndex((l, n) => l !== g[n]); detail = `first difference at line ${i}\n   got:  ${value[i]}\n   want: ${g[i]}`; } else if (!ok) detail = `${JSON.stringify(value)}\n   != ${JSON.stringify(golden[key])}`;
			check(`${kind}: ${name} matches the recorded run`, ok, detail);
		};
		const snap = (name, sel = '#log') => page.evaluate(SNAP, sel).then((v) => same(name, v));
		const settle = async (ms = 300) => { await sleep(ms); };

		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .user').count().then((c) => c >= 3), { timeout: 10000 });
		await settle(900);
		check(`${kind}: the history is drawn`, (await page.locator('#log .group').count()) >= 3 && (await page.locator('#log .user').count()) >= 4 && (await page.locator('#log .sysmsg').count()) >= 3); // build's status note, wake-up and follow update are build rows (js/sysmsg.js), not his messages
		check(`${kind}: build's own messages are build rows, not his`, (await page.locator('#log .sysmsg[data-uuid="u3"][data-src="status"]').count()) === 1 && (await page.locator('#log .sysmsg[data-uuid="u4"][data-src="wake"]').count()) === 1 && (await page.locator('#log .user[data-uuid="u3"], #log .user[data-uuid="u4"]').count()) === 0);
		await snap('history');

		// ---- the message times
		// scrolling to the top asks for the older stretch, which lands a moment later and shifts everything: wait for it, then for the scroll to settle
		await page.evaluate(() => { document.getElementById('log').scrollTop = 0; });
		await waitFor(() => page.evaluate(() => /An older message/.test(document.getElementById('log').textContent)), { timeout: 5000 });
		await settle(600);
		await page.evaluate(() => { document.getElementById('log').scrollTop = 0; }); await settle(250);
		const ts = await page.evaluate(() => [...document.querySelectorAll('#log [data-at]')].slice(0, 12).map((e) => `${e.className.split(' ')[0]}:${e.dataset.ts1}`));
		same('times', ts);
		if (kind === 'desktop') {
			await page.locator('#log .user').first().scrollIntoViewIfNeeded(); await settle(250);
			const box = await page.locator('#log .user').first().boundingBox(), lb = await page.locator('#log').boundingBox();
			check('desktop: the first message is on screen for the hover', box.y > 0 && box.y < 700, `y=${box.y}`);
			await page.mouse.move(lb.x + 200, box.y + 5); await page.mouse.move(lb.x + 30, box.y + 5, { steps: 4 });
			await waitFor(() => page.evaluate(() => document.getElementById('log').classList.contains('ts-all')), { timeout: 2000 }).catch(() => {});
			check('desktop: hovering the margin shows every time', await page.evaluate(() => document.getElementById('log').classList.contains('ts-all')));
			await page.mouse.move(640, 5, { steps: 3 }); await waitFor(() => page.evaluate(() => !document.getElementById('log').classList.contains('ts-all')), { timeout: 2000 }).catch(() => {});
			check('desktop: leaving the margin hides them again', await page.evaluate(() => !document.getElementById('log').classList.contains('ts-all')));
		} else {
			await page.locator('#log .user .bubble').first().tap(); await settle(150);
			const pill = page.locator('.ts-pill');
			same('times pill', [await pill.isVisible(), await pill.textContent()]);
			await pill.tap(); await settle(150);
			same('times pinned', await page.evaluate(() => document.getElementById('log').className));
			await page.locator('#log .user .bubble').first().tap(); await settle(150);
			same('times unpinned', await page.evaluate(() => document.getElementById('log').className));
		}
		await page.evaluate(() => { window.__shiftDays(1); document.dispatchEvent(new Event('visibilitychange')); }); await settle(150);
		same('times a day later', await page.evaluate(() => [...document.querySelectorAll('#log [data-at]')].slice(0, 12).map((e) => e.dataset.ts1)));
		await page.evaluate(() => window.__shiftDays(-1)); // (the next repaint is five minutes away; the later checks do not read times)

		// ---- folding: the chip of a turn, a step, a thought, the rail, the compaction summary, a task report
		const m0 = mark();
		const chip = page.locator('#log .group').nth(1).locator('.gchip');
		await chip.scrollIntoViewIfNeeded(); await chip.click(); await settle(150);
		same('a turn opened', await page.evaluate(() => document.querySelectorAll('#log .group')[1].className));
		await page.locator('#log .group').nth(1).locator('.shead').first().click(); await settle(150);
		same('a step opened', await page.evaluate(() => [...document.querySelectorAll('#log .group')[1].querySelectorAll('.step')].slice(0, 3).map((s) => s.querySelector('.detail').hidden)));
		const big = page.locator('#log .step[data-step=tuBig]');
		await big.evaluate((e) => e.closest('.group').querySelector('.gchip').click()).catch(() => {});
		await settle(100);
		if (await page.locator('#log .step[data-step=tuBig] .detail').evaluate((e) => e.closest('.steps').hidden).catch(() => true)) await page.locator('#log .step[data-step=tuBig]').evaluate((e) => e.closest('.group').querySelector('.gchip').click());
		await settle(100);
		await page.locator('#log .step[data-step=tuBig] .shead').click(); await settle(400);
		same('a slim step asks for the rest', sent(m0));
		same('a slim step opened', await page.evaluate(() => [...document.querySelector('#log .step[data-step=tuBig]').querySelectorAll('.lbl, .diff .a, .diff .d')].slice(0, 4).map((e) => e.className + ':' + e.textContent.slice(0, 8))));
		await page.locator('#log .step[data-step=tuBig] .shead').click(); await settle(150);
		await page.evaluate(() => { const g = document.querySelectorAll('#log .group')[1]; g.querySelector('.steps .rail')?.click(); }); await settle(150);
		same('the rail folds the turn', await page.evaluate(() => document.querySelectorAll('#log .group')[1].className));
		await page.locator('#log .compaction', { hasText: 'at 180k' }).locator('summary').click(); await page.locator('#log .note .tapword').first().click(); await settle(100);
		await page.locator('#log .group').nth(0).locator('.gchip').click(); await settle(100);
		await page.locator('#log .group').nth(0).locator('.step .shead').first().click(); await settle(100);
		await page.evaluate(() => { for (const b of document.querySelectorAll('#log .step[data-step] .shead')) if (b.nextElementSibling.hidden && b.closest('.step').dataset.step !== 'tuBig') b.click(); }); await settle(400); // every kind of step opened: its detail is drawn
		await snap('folds');

		// ---- the follow pill, the read-aloud button, a message's sheet
		let m = mark();
		await page.locator('.fpill[data-follow]').first().click({ force: true }); await settle(300);
		same('the follow pill toggles', sent(m));
		same('the follow pill after', await page.evaluate(() => [...document.querySelectorAll('.fpill')].map((b) => b.className + '|' + b.textContent)));
		// on a phone (hover: none) the read-aloud button shows only on the tapped reply (Ben, 2026-11-30): tap one first
		const GEO = () => page.evaluate(() => [...document.querySelectorAll('#log .prose.hasspeak')].map((p) => { const r = p.getBoundingClientRect(), g = getComputedStyle(p); return [r.x, Math.round((r.y - document.querySelector('#log .prose.hasspeak').getBoundingClientRect().y) * 4), r.width, r.height, g.paddingRight].join(','); }));
		const geo0 = await GEO();
		if (await page.evaluate(() => matchMedia('(hover: none)').matches)) await page.evaluate(() => { const p = document.querySelector('#log .prose.hasspeak'); p.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); p.click(); });
		await settle(100);
		m = mark(); await page.locator('#log .speak').first().click({ force: true }); await settle(400);
		check('tapping a reply leaves the replies width, wrapping and position as they were', JSON.stringify(await GEO()) === JSON.stringify(geo0), JSON.stringify(geo0.slice(0, 2)) + ' vs ' + JSON.stringify((await GEO()).slice(0, 2)));
		same('read aloud asks for the speech', sent(m));
		same('the read-aloud button', await page.evaluate(() => [...document.querySelectorAll('#log .speak')].map((b) => b.className + '|' + b.getAttribute('aria-pressed') + '|' + b.title)));
		await page.evaluate(() => document.querySelector('#log .prose.showact')?.classList.remove('showact')); // the tap's mark must not leak into the later snapshots
		await page.keyboard.press('Control+.'); await settle(300);
		same('ctrl-period reads or stops', await page.evaluate(() => [...document.querySelectorAll('#log .speak')].map((b) => b.className + '|' + b.getAttribute('aria-pressed'))));
		await page.evaluate(() => document.querySelector('#log .speak.on')?.click()); await settle(200);
		await page.locator('#log .user .bubble').first().dispatchEvent('contextmenu'); await settle(300);
		same('a message sheet', await page.evaluate(SNAP, '#sheet'));
		await page.keyboard.press('Escape'); await settle(200);
		await page.locator('#titlebox').click(); await settle(300);
		same('the settings sheet lists what the chat follows', await page.evaluate(() => [...document.querySelectorAll('#sheet .following .opt')].map((o) => o.textContent)));
		await page.keyboard.press('Escape'); await settle(200);

		// ---- the live turn: a message, the working line in every phase, thinking, streamed text, a subagent, the cards
		await push({ t: 'user', uuid: 'u7', seq: 1, ts: T(0.5), text: 'look at these', images: ['/tmp/pic.png'], files: [{ name: 'a.pdf', url: '/f/a.pdf', pages: 3 }, { name: 'n.txt' }] });
		await settle(250);
		await snap('a live message with attachments');
		await push({ t: 'status', status: status(A, { state: 'running', since: Date.now() }) }); await settle(300);
		same('the working line', await page.evaluate(SNAP, '#log .working').then((v) => v));
		for (const a of [{ kind: 'retry', attempt: 2, max: 5, delayMs: 8000, since: Date.now(), error: 'rate_limit', status: 429 }, { kind: 'hook', name: 'pre-commit', since: Date.now() }, { kind: 'compacting', since: Date.now() }, { kind: 'requesting', since: Date.now() }, { kind: null }]) {
			await push({ t: 'activity', ...a }); await settle(80);
			same('working: ' + (a.kind || 'none'), (await page.evaluate(SNAP, '#log .working'))[1] ?? null);
		}
		await push({ t: 'delta', kind: 'thinking', text: '' }); await push({ t: 'delta', kind: 'thinking', text: 'pondering the problem' }); await push({ t: 'thinking_tokens', tokens: 40 }); await settle(300);
		await snap('thinking live');
		await push({ t: 'delta', kind: 'text', text: 'Streaming ' }); await push({ t: 'delta', kind: 'text', text: 'some **words**\n\nand a second paragraph' }); await settle(130);
		// the redrawn live reply carries the running glide and fx animations of the one it replaces (timing-bound, so checked, not recorded)
		await page.evaluate(() => document.documentElement.classList.add('shine'));
		await push({ t: 'delta', kind: 'text', text: ' more' }); await settle(200);
		const anims = await page.evaluate(() => [...new Set([...document.querySelectorAll('#log *')].flatMap((e) => e.getAnimations().map((a) => a.id)))].sort());
		check(`${kind}: a redrawn live reply carries a running glide and an fx animation`, anims.includes('glide') && anims.includes('fx'), JSON.stringify(anims));
		await settle(300);
		await snap('streamed text live');
		check('screen readers: the transcript is busy while a reply streams', await page.evaluate(() => document.getElementById('log').getAttribute('aria-busy')) === 'true');
		await page.evaluate(() => { window.__said = []; const r = document.getElementById('sr-say'); new MutationObserver(() => { if (r.textContent) window.__said.push(r.textContent); }).observe(r, { childList: true, characterData: true, subtree: true }); });
		await push({ t: 'assistant', uuid: 'a9', seq: 2, ts: T(0.4), blocks: [{ type: 'thinking', text: 'Let me think it over', took: 2000, tokens: 90 }, { type: 'text', text: 'Streaming some **words**\n\nand a second paragraph' }] }); await settle(300);
		await snap('streamed text final');
		check('screen readers: not busy once the reply is final', await page.evaluate(() => !document.getElementById('log').hasAttribute('aria-busy')));
		await push({ t: 'assistant', uuid: 'a10', seq: 3, blocks: [{ type: 'tool_use', id: 'tuL', name: 'Task', input: { description: 'live agent', prompt: 'go' } }] }); await settle(250);
		await push({ t: 'delta', parent: 'tuL', kind: 'text', text: 'agent is saying things' }); await push({ t: 'assistant', parent: 'tuL', blocks: [{ type: 'tool_use', id: 'lsub', name: 'Read', input: { file_path: '/tmp/q' } }] });
		await push({ t: 'progress', seconds: 12 }); await settle(350);
		await snap('a live subagent');
		await push({ t: 'tool_result', id: 'tuL', text: 'agent done' }); await settle(200);
		await push({ t: 'assistant', uuid: 'a11', seq: 4, blocks: [{ type: 'tool_use', id: 'tuP', name: 'Bash', input: { command: 'rm -rf /tmp/x' } }] }); await settle(150);
		await push({ t: 'permission', reqId: 'p1', tool: 'Bash', input: { command: 'rm -rf /tmp/x' }, canAlways: true, analysis: true }); await settle(200);
		await push({ t: 'permission_analysis', reqId: 'p1', analysis: { risk: 'high', summary: 'Deletes a folder', does: 'removes x', risks: 'loss', reversible: 'no' } });
		await push({ t: 'question', reqId: 'q1', questions: [{ question: 'Which one?', header: 'One', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] });
		await push({ t: 'plan', reqId: 'pl1', plan: '## The plan\n\n1. Do it' }); await push({ t: 'secret', reqId: 's1', label: 'A key', path: '/tmp/key' }); await settle(500);
		await snap('cards');
		{ const said = await page.evaluate(() => window.__said.join(' | ')); check('screen readers: each new card is said', ['Claude is asking for approval: Running rm -rf /tmp/x', 'Claude is asking: Which one?', 'Claude is asking you to approve its plan.', 'Claude is asking for a secret: A key'].every((x) => said.includes(x)), said); }
		await push({ t: 'resolved', reqId: 'p1', decision: 'allow' }); await push({ t: 'resolved', reqId: 'q1', answers: { 'Which one?': 'A' } }); await push({ t: 'resolved', reqId: 'pl1', decision: 'allow' }); await push({ t: 'resolved', reqId: 's1', secret: 'saved', path: '/tmp/key' }); await settle(400);
		await push({ t: 'tool_result', id: 'tuP', text: 'removed' });
		await push({ t: 'assistant', uuid: 'a12', seq: 5, needsLogin: true, blocks: [] }); await settle(300);
		await snap('the sign-in card and the settled cards');
		await push({ t: 'result', seq: 6 }); await push({ t: 'status', status: status(A, { state: 'idle' }) }); await settle(300);
		await snap('the turn is over');
		{ const said = await page.evaluate(() => window.__said); check('screen readers: the finished turn is said once, with its first sentence', said.filter((x) => /Claude replied/.test(x)).length === 1 && said.at(-1) === 'Claude replied: Streaming some words and a second paragraph', JSON.stringify(said)); }

		// ---- Stop on the working line
		await push({ t: 'status', status: status(A, { state: 'running', since: Date.now() }) }); await settle(250);
		m = mark(); await page.locator('#log .working .stop').click(); await settle(250);
		same('Stop sends an interrupt', sent(m));
		await push({ t: 'status', status: status(A, { state: 'idle' }) }); await settle(150);

		// ---- scrolled up: a new message flashes the jump button; the button follows again
		await page.evaluate(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); }); await settle(250);
		same('scrolled up: the jump button', await page.evaluate(() => { const j = document.getElementById('jump'); return [j.hidden, j.className]; }));
		await push({ t: 'assistant', uuid: 'a13', seq: 7, blocks: [{ type: 'text', text: 'A message while he reads above' }] }); await settle(300);
		same('a message while scrolled up glows the button', await page.evaluate(() => { const j = document.getElementById('jump'); return [j.hidden, j.className]; }));
		await page.locator('#jump').click(); await settle(500);
		same('the jump button follows the end', await page.evaluate(() => { const l = document.getElementById('log'); return [document.getElementById('jump').hidden, l.scrollHeight - l.scrollTop - l.clientHeight < 4]; }));

		// ---- an older stretch loaded by scrolling to the top
		await page.evaluate(() => { document.getElementById('log').scrollTop = 0; }); await settle(900);
		// (chat B's prefetch of its own stretch arrives in no fixed order, so only A's calls are recorded, sorted; A's stretch is fetched twice: once for the cache, once for scrolling up)
		same("chat A's older stretch requests", stub.calls.filter((c) => /\/older/.test(c.path) && c.path.includes(A)).map((c) => c.path.replace(/epoch=.*/, '').replaceAll(A, 'A')).sort());
		await snap('with the older stretch');

		// ---- reopened from the history cache
		await page.evaluate((b) => { location.hash = `#/s/${b}`; }, B); await waitFor(() => page.locator('#log .user').count().then((c) => c === 1), { timeout: 5000 }); await settle(500);
		await snap('another chat');
		await page.evaluate((a) => { location.hash = `#/s/${a}`; }, A); await settle(1200);
		await snap('the first chat again from the cache');
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} finally { await browser.close(); }
if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(got, null, 0).replace(/\],"/g, '],\n"') + '\n'); console.log(`wrote ${GOLDEN}`); }
summary();
