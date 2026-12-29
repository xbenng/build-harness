// node test/e2e-render.mjs [port] — the page against a SCRIPTED backend: the real public/ files, a fake API and an
// event stream this script writes. For what Claude is doing between replies (Sean, 2026-10-22) on paths a Haiku
// run cannot be made to take on purpose: thinking text streaming in and redacted thinking, an API retry, a hook,
// compaction with its clock, memory recall and saves, a subagent's live detail, a reconnect mid-thought. Boots
// nothing of the real app, costs no tokens, leaves nothing behind.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-555555555555';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
let onConnect = { status: status(), partial: null }; // what `hello` says to a page that (re)connects
let seq = 0; const subs = new Set();
const push = (ev, { store = true } = {}) => { const line = store ? `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n` : `data: ${JSON.stringify(ev)}\n\n`; for (const res of subs) res.write(line); };
const pushStatus = (over) => push({ t: 'status', status: status(over) }, { store: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status: onConnect.status, partial: onConnect.partial, project: 'Render', models: [] })}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status: onConnect.status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p.startsWith('/api/')) return json(200, {});
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js' }; // as server.mjs serves them
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(PUBLIC, '..', 'node_modules', VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const wl = () => page.locator('.working .wl').innerText().catch(() => '');
const MEM = '/home/x/.claude/projects/-home-x-projects-p/memory';

try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await page.waitForFunction(() => /ready/.test(document.getElementById('sub').textContent), null, { timeout: 10_000 });

	/* 1. a turn under way: waiting on the API, the turn's own clock at the right */
	push({ t: 'user', uuid: 'u1', text: 'do the thing' });
	pushStatus({ state: 'running', since: Date.now() - 65_000, activity: { kind: 'requesting', since: Date.now() - 3000 } });
	await sleep(300);
	check('waiting on the API, with its clock', /^Waiting for Claude · \d+s$/.test(await wl()), await wl());
	check('the turn clock at the right reads minutes', /^1m 0\ds$/.test(await page.locator('.working .wt').innerText()), await page.locator('.working .wt').innerText());

	/* 2. redacted thinking: a token estimate is all that arrives, and the block ends with no text */
	push({ t: 'activity', kind: null }, { store: false });
	push({ t: 'thinking_tokens', tokens: 1200 }, { store: false });
	await sleep(1200);
	check('redacted thinking shows the token estimate and a clock', /^Thinking · ~1\.2k tokens · \d+s$/.test(await wl()), await wl());
	const firstLabel = await page.locator('.group.open .step .sl').first().innerText().catch(() => '');
	check('the thinking step is on screen while it runs: the group opened itself', /^Thinking · ~1\.2k tokens/.test(firstLabel), firstLabel);
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi' } }] });
	await sleep(200);
	const thought = page.locator('.step').first();
	check('a redacted block folds to "Thought briefly" with its tokens and cannot be opened', /^Thought (briefly|for \d+s) · ~1\.2k tokens$/.test(await thought.locator('.sl').innerText()) && await thought.evaluate((el) => el.classList.contains('plain')), await thought.locator('.sl').innerText());
	check('the running command is the working line now', /^Running echo hi$/.test(await wl()), await wl());
	push({ t: 'progress', toolUseId: 't1', tool: 'Bash', seconds: 12, parent: null }, { store: false });
	await sleep(100);
	check('tool progress seconds on the working line', /· 12s$/.test(await wl()), await wl());
	push({ t: 'tool_result', uuid: 'r1', id: 't1', parent: null, isError: false, text: 'hi', images: 0 });

	/* 3. thinking with text: streams into an open block, folds with how long it took, opens on a tap */
	push({ t: 'activity', kind: 'requesting', since: Date.now() }, { store: false });
	push({ t: 'activity', kind: null }, { store: false });
	for (const w of ['The user wants ', 'the thing done. ', 'First I check ', 'the file.']) { push({ t: 'delta', kind: 'thinking', text: w }, { store: false }); await sleep(60); }
	await sleep(200);
	check('thinking text streams into an open block', /First I check the file\.$/.test(await page.locator('.think.live > div').innerText().catch(() => '')), await page.locator('.think.live > div').innerText().catch(() => '(none)'));
	// the block grows with the thought (Sean, 2026-10-23: a clamp to the last lines read as "cut off until the message finishes")
	const before = await page.locator('.think.live').evaluate((el) => el.getBoundingClientRect().height);
	for (let i = 1; i <= 12; i++) push({ t: 'delta', kind: 'thinking', text: `\nLine ${i} of a longer thought that keeps going.` }, { store: false });
	await sleep(250);
	const grown = await page.locator('.think.live').evaluate((el) => ({ h: el.getBoundingClientRect().height, clipped: el.scrollHeight > el.clientHeight + 1, maxH: getComputedStyle(el).maxHeight }));
	check('a long thought grows the block instead of clipping it', grown.h > before * 3 && !grown.clipped && grown.maxH === 'none', JSON.stringify({ before: Math.round(before), ...grown, h: Math.round(grown.h) }));
	await sleep(1600);
	push({ t: 'assistant', uuid: 'a2', blocks: [{ type: 'thinking', text: 'The user wants the thing done. First I check the file.' }] });
	await sleep(150);
	const think2 = page.locator('.step').nth(2);
	check('the block ends saying how long it took, and the thought stays readable', /^Thought for \d+s$/.test(await think2.locator('.sl').innerText()) && (await think2.locator('.detail').isVisible()) && /First I check the file/.test(await think2.locator('.detail').innerText()), await think2.locator('.sl').innerText());
	await think2.locator('.shead').click();
	check('tapping it folds the thought', await think2.locator('.detail').isHidden());

	/* 4. memory: a recall step, a saved memory, the index */
	push({ t: 'memory', mode: 'select', memories: [{ path: `${MEM}/box-facts.md`, scope: 'personal', name: 'box-facts', content: 'The box has 32 GB.' }, { path: `${MEM}/sean-likes.md`, scope: 'personal', name: 'sean-likes', content: 'Short replies.' }] });
	push({ t: 'assistant', uuid: 'a3', blocks: [{ type: 'tool_use', id: 't2', name: 'Write', input: { file_path: `${MEM}/new-fact.md`, content: '---\nname: new-fact\n---\nhello' } }] });
	push({ t: 'tool_result', uuid: 'r2', id: 't2', parent: null, isError: false, text: 'File created successfully', images: 0 });
	push({ t: 'assistant', uuid: 'a4', blocks: [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: `${MEM}/MEMORY.md`, old_string: 'a', new_string: 'a\n- new' } }] });
	push({ t: 'tool_result', uuid: 'r3', id: 't3', parent: null, isError: false, text: 'ok', images: 0 });
	await sleep(200);
	const labels = await page.locator('.group.open .step .sl').allInnerTexts();
	check('memory recall is a step naming the memories', labels.some((l) => /^Recalled 2 memories: box-facts, sean-likes$/.test(l)), labels.join(' | '));
	check('a write under the memory folder is "Saved a memory"', labels.some((l) => /^Saved a memory: new-fact$/.test(l)));
	check('an edit of MEMORY.md is "Updated the memory index"', labels.some((l) => /^Updated the memory index$/.test(l)));
	await page.locator('.step .shead', { hasText: 'Recalled 2 memories' }).click();
	check('the recall opens to the memory texts', /The box has 32 GB/.test(await page.locator('.step', { hasText: 'Recalled 2 memories' }).locator('.detail').innerText()));

	/* 5. a subagent: opens itself, follows its actions and its words, folds when done */
	push({ t: 'assistant', uuid: 'a5', blocks: [{ type: 'tool_use', id: 'sub1', name: 'Agent', input: { description: 'Find the config loader', prompt: 'Search the repo for where config is loaded and report the file.', subagent_type: 'Explore' } }] });
	await sleep(150);
	const sub = page.locator('.step', { hasText: 'Find the config loader' }); // its label changes from working to finished
	check('a running subagent opens its detail by itself', await sub.locator('.detail').isVisible());
	push({ t: 'assistant', uuid: 's1', parent: 'sub1', blocks: [{ type: 'tool_use', id: 'x1', name: 'Grep', input: { pattern: 'loadConfig' } }] });
	push({ t: 'assistant', uuid: 's2', parent: 'sub1', blocks: [{ type: 'tool_use', id: 'x2', name: 'Read', input: { file_path: '/repo/src/config.ts' } }] });
	push({ t: 'task', kind: 'task_progress', toolUseId: 'sub1', summary: 'Reading the config module', taskId: 'k1' }, { store: false });
	for (const w of ['The loader is ', 'in src/config.ts']) { push({ t: 'delta', kind: 'text', text: w, parent: 'sub1' }, { store: false }); await sleep(60); }
	await sleep(400);
	check('its label carries the step count and its latest action', /^Subagent working: Find the config loader · 2 steps · read config\.ts$/.test(await sub.locator('.sl').innerText()), await sub.locator('.sl').innerText());
	const subDetail = await sub.locator('.detail').innerText();
	check('its detail lists what it is doing, what it is saying, and the CLI summary', /What it is doing \(2 steps\)/i.test(subDetail) && /Searched for loadConfig/.test(subDetail) && /in src\/config\.ts/.test(subDetail) && /Reading the config module/.test(subDetail), subDetail.replace(/\n/g, ' | ').slice(0, 260)); // labels are uppercased by CSS, innerText keeps that
	check('the working line follows the subagent', /^Subagent working: Find the config loader · 2 steps · read config\.ts$/.test(await wl()), await wl());
	push({ t: 'assistant', uuid: 's3', parent: 'sub1', blocks: [{ type: 'text', text: 'The loader is in src/config.ts' }] });
	push({ t: 'tool_result', uuid: 'r4', id: 'sub1', parent: null, isError: false, text: 'The loader is in src/config.ts', images: 0 });
	await sleep(150);
	check('a finished subagent folds its detail', (await sub.locator('.detail').isHidden()) && /^Subagent finished: Find the config loader · 2 steps$/.test(await sub.locator('.sl').innerText()), await sub.locator('.sl').innerText());

	/* 6. the working line between tokens: retry, hook, compaction, a failed compaction */
	push({ t: 'activity', kind: 'retry', since: Date.now(), attempt: 2, max: 10, delayMs: 8000, status: 529, error: 'overloaded' }, { store: false });
	await sleep(100);
	check('an API retry says so, with the countdown and the reason', /^Retrying in [78]s, attempt 2 of 10 \(Anthropic is overloaded, HTTP 529\)$/.test(await wl()), await wl());
	push({ t: 'activity', kind: 'hook', since: Date.now(), name: 'lint', event: 'PostToolUse' }, { store: false });
	await sleep(100);
	check('a running hook is named', /^Running hook: lint · \d+s$/.test(await wl()), await wl());
	push({ t: 'activity', kind: 'compacting', since: Date.now() - 40_000 }, { store: false });
	await sleep(100);
	check('compaction shows with how long it has been going', /^Compacting the chat · 40s$/.test(await wl()), await wl());
	push({ t: 'note', text: 'Compacting the conversation failed: context too large.', bad: true });
	await sleep(100);
	check('a failed compaction is a red note', await page.locator('.note.bad', { hasText: 'Compacting the conversation failed' }).isVisible());
	push({ t: 'activity', kind: null }, { store: false });

	/* 7. the turn ends: steps fold, the summary counts memories, the working line goes */
	push({ t: 'delta', kind: 'text', text: 'All done.' }, { store: false });
	push({ t: 'assistant', uuid: 'a6', blocks: [{ type: 'text', text: 'All done.' }] });
	push({ t: 'result', subtype: 'success', isError: false, durationMs: 1000, turns: 1, cost: 0 });
	pushStatus({ state: 'idle' });
	await sleep(300);
	check('steps fold away when the turn ends', await page.locator('.group .steps').first().isHidden());
	const sum = await page.locator('.group .gsum').first().innerText();
	check('the summary line counts the command, the subagent and the memories', /ran 1 command/i.test(sum) && /1 subagent/.test(sum) && /saved 2 memories/.test(sum) && /recalled memories/.test(sum), sum);
	check('the working line is gone', (await page.locator('.working').count()) === 0);

	/* 8. a chip tapped while the turn runs is Sean's choice and stays as he left it */
	push({ t: 'user', uuid: 'u2', text: 'again' }); pushStatus({ state: 'running', since: Date.now() });
	push({ t: 'assistant', uuid: 'a7', blocks: [{ type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'ls' } }] });
	await sleep(150);
	const chip = page.locator('.group').last().locator('.gchip');
	await chip.click(); await chip.click(); // closed it, then opened it by hand
	push({ t: 'tool_result', uuid: 'r9', id: 't9', parent: null, isError: false, text: 'a b', images: 0 });
	push({ t: 'assistant', uuid: 'a8', blocks: [{ type: 'text', text: 'Listed.' }] });
	push({ t: 'result', subtype: 'success', isError: false }); pushStatus({ state: 'idle' });
	await sleep(200);
	check('a chip opened by hand while running stays open after the turn', await page.locator('.group').last().locator('.steps').isVisible());

	/* 8b. what the CLI writes for Sean that used to be dropped (2026-10-23), and a running tool outranking "waiting" */
	push({ t: 'user', uuid: 'u2b', text: 'more' }); pushStatus({ state: 'running', since: Date.now() });
	push({ t: 'assistant', uuid: 'a9', blocks: [{ type: 'tool_use', id: 't10', name: 'Bash', input: { command: 'sleep 5' } }] });
	push({ t: 'activity', kind: 'requesting', since: Date.now() }, { store: false });
	await sleep(150);
	check('a tool still running outranks "Waiting for Claude" (that is a subagent\'s API call)', /^Running sleep 5$/.test(await wl()), await wl());
	push({ t: 'tool_result', uuid: 'r10', id: 't10', parent: null, isError: false, text: '', images: 0 });
	push({ t: 'peer', from: 'wedding-site-6b', text: 'Migration 0004 is applied on both D1s.' });
	push({ t: 'taskdone', taskId: 'k9', status: 'completed', summary: 'Agent "Survey sites" finished', result: 'Research is complete: 25 fetches.' });
	push({ t: 'assistant', uuid: 'a10', synthetic: true, blocks: [{ type: 'text', text: 'You\'ve hit your session limit · resets 7pm (UTC)' }] });
	push({ t: 'compact', trigger: 'auto', preTokens: 140000 });
	push({ t: 'compact', trigger: 'summary', text: 'This session is being continued from a previous conversation. Summary: 1. Primary request: the probe.' });
	push({ t: 'result', subtype: 'success', isError: false, errors: ['Tool output was truncated at 32k'] }); pushStatus({ state: 'idle' });
	await sleep(300);
	check('a message from another session shows who sent it', /From chat wedding-site-6b/.test(await page.locator('.peer').innerText()) && /Migration 0004/.test(await page.locator('.peer .bubble').innerText()));
	const td = page.locator('.note', { hasText: 'In the background' });
	check('a background task reporting back is a line in the log', /Agent "Survey sites" finished/.test(await td.innerText()), await td.innerText().catch(() => '(none)'));
	await td.locator('button').click();
	check('with what it reported a tap away', (await td.locator('.think').isVisible()) && /25 fetches/.test(await td.innerText()));
	check('a stand-in reply (rate limit) reads as an error, not as Claude', (await page.locator('.note.bad', { hasText: 'session limit' }).count()) === 1 && (await page.locator('.prose', { hasText: 'session limit' }).count()) === 0);
	const cd = page.locator('.compaction');
	check('one folded row for a compaction\'s boundary and its summary, with the token count', (await cd.count()) === 1 && /Context compacted/.test(await cd.innerText()) && /140k tokens/.test(await cd.innerText()), await cd.innerText().catch(() => ''));
	await cd.locator('summary').click();
	check('the compaction summary opens on a tap', (await cd.locator('.think').isVisible()) && /Primary request/.test(await cd.innerText()));
	// build's own /compact (idle compaction, Compact now): the compaction's row, filled in by the boundary; never a bubble on his side
	push({ t: 'user', uuid: 'u2c', text: '/compact Keep a short handoff note at the top of the summary: open tasks.' });
	await sleep(150);
	const ic = page.locator('.compaction').last();
	check('a /compact message is a "Compacting the context" row, not his bubble', (await page.locator('.user .bubble', { hasText: '/compact' }).count()) === 0 && /Compacting the context/.test(await ic.innerText()), await ic.innerText().catch(() => ''));
	push({ t: 'compact', trigger: 'idle', preTokens: 302000, postTokens: 14000 });
	await sleep(150);
	check('the compaction fills in that same row: why first, then the sizes, no "not from"', (await page.locator('.compaction').count()) === 2 && /Context compacted/.test(await ic.innerText()) && /While idle · 302k → 14k tokens/.test(await ic.innerText()) && !/not from/.test(await ic.innerText()), await ic.innerText().catch(() => ''));
	if (process.env.SHOT_COMPACT) { await ic.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT_COMPACT + '-folded.png' }); }
	await ic.locator('summary').click();
	if (process.env.SHOT_COMPACT) await page.screenshot({ path: process.env.SHOT_COMPACT + '-open.png' });
	check('opened, it says why and keeps the instructions', /nearly an hour idle/.test(await ic.innerText()) && /Instructions for the summary: Keep a short handoff note/.test(await ic.innerText()));
	check('errors on the result show as a note', (await page.locator('.note.bad', { hasText: 'truncated at 32k' }).count()) === 1);

	/* 8b. a question once answered or dismissed folds into one line and opens to the questions as asked (2026-10-23) */
	const Q = (question, header, labels) => ({ question, header, multiSelect: false, options: labels.map((label) => ({ label, description: `about ${label}` })) });
	push({ t: 'question', reqId: 'q1', questions: [Q('Tea or coffee?', 'Drink', ['Tea', 'Coffee'])] });
	push({ t: 'resolved', reqId: 'q1', answers: { 'Tea or coffee?': 'Coffee' }, notes: { 'Tea or coffee?': 'black, no sugar' }, note: 'thanks' });
	push({ t: 'question', reqId: 'q2', questions: [Q('Deploy now?', 'Deploy', ['Yes', 'No'])] });
	push({ t: 'resolved', reqId: 'q2', cancelled: true });
	push({ t: 'question', reqId: 'q3', questions: [Q('A?', 'One', ['x', 'y']), Q('B?', 'Two', ['p', 'q']), Q('C?', 'Three', ['m', 'n'])] });
	push({ t: 'resolved', reqId: 'q3', answers: { 'A?': 'y', 'B?': 'my own words', 'C?': 'm' } });
	await sleep(300);
	const qd = page.locator('.group.qdone');
	check('answered and dismissed questions are folded lines, no cards left', (await qd.count()) === 3 && (await page.locator('.card .qopts').count()) === 0, String(await qd.count()));
	check('the folded line says question and answer', /Tea or coffee\? → Coffee/.test(await qd.nth(0).innerText()) && /Dismissed: Deploy now\?/.test(await qd.nth(1).innerText()) && /Answered 3 questions/.test(await qd.nth(2).innerText()));
	check('folded by default', await qd.nth(0).locator('.qrecord').isHidden());
	await qd.nth(0).locator('.gchip').click();
	const r0 = await qd.nth(0).locator('.qrecord').innerText();
	check('opens to the question, its options, the pick marked, the notes', /Tea or coffee\?/.test(r0) && /about Tea/.test(r0) && /✓ Coffee/.test(r0) && /black, no sugar/.test(r0) && /thanks/.test(r0) && (await qd.nth(0).locator('.qopt.on').count()) === 1, r0.replace(/\n/g, ' | '));
	await qd.nth(1).locator('.gchip').click();
	check('a dismissed question still shows what was asked', /Deploy now\?/.test(await qd.nth(1).locator('.qrecord').innerText()) && (await qd.nth(1).locator('.qopt.on').count()) === 0);
	await qd.nth(2).locator('.gchip').click();
	const r2 = await qd.nth(2).locator('.qrecord').innerText();
	check('a batch shows every question, and a typed answer as written', /A\?/.test(r2) && /C\?/.test(r2) && /my own words/.test(r2) && (await qd.nth(2).locator('.qopt.on').count()) === 2, r2.replace(/\n/g, ' | '));
	await page.screenshot({ path: process.env.SHOT || '/tmp/qdone.png', fullPage: false });

	/* 8c. a question that comes straight after a thought carries that thought (2026-10-24: "commit and push it?" with the
	   answer to "what hasn't been pushed?" only in the thinking, folded away above the card) */
	push({ t: 'user', uuid: 'u4', text: "wait what hasn't been pushed?" });
	push({ t: 'assistant', uuid: 'a10', blocks: [{ type: 'thinking', text: 'Checking git status first.', took: 2000, tokens: 40 }, { type: 'tool_use', id: 't10', name: 'Bash', input: { command: 'git status -sb' } }] });
	push({ t: 'tool_result', id: 't10', text: ' M Watch/ExerciseView.swift' });
	push({ t: 'assistant', uuid: 'a11', blocks: [{ type: 'thinking', text: 'The only outstanding item is the 8-line swap-reseed fix in ExerciseView.swift.', took: 3000, tokens: 90 }] });
	push({ t: 'assistant', uuid: 'a12', blocks: [{ type: 'thinking', text: 'Pushing starts an Xcode Cloud build.', took: 1000, tokens: 20 }, { type: 'tool_use', id: 't11', name: 'AskUserQuestion', input: {} }] });
	push({ t: 'question', reqId: 'q4', questions: [Q('Commit and push the swap-reseed fix now?', 'Watch fix', ['Yes', 'Leave it'])] });
	await sleep(300);
	const why = await page.locator('.card .qwhy').innerText().catch(() => '(none)');
	check('a bare question carries the thoughts since the last action', /swap-reseed fix in ExerciseView\.swift/.test(why) && /Xcode Cloud build/.test(why), why.replace(/\n/g, ' | '));
	check('but not a thought from before that action', !/Checking git status/.test(why));
	await page.locator('.card .qwhy').scrollIntoViewIfNeeded();
	await page.screenshot({ path: process.env.SHOT_WHY || '/tmp/qwhy.png', fullPage: false });
	push({ t: 'resolved', reqId: 'q4', answers: { 'Commit and push the swap-reseed fix now?': 'Yes' } });
	push({ t: 'assistant', uuid: 'a13', blocks: [{ type: 'thinking', text: 'He wants it pushed; asking which branch.', took: 1000, tokens: 20 }, { type: 'text', text: 'Pushing to main or to a branch?' }] });
	push({ t: 'question', reqId: 'q5', questions: [Q('Which branch?', 'Branch', ['main', 'new'])] });
	await sleep(300);
	check('a question after Claude has written something carries no thought', (await page.locator('.card .qwhy').count()) === 0, String(await page.locator('.card .qwhy').count()));
	push({ t: 'resolved', reqId: 'q5', cancelled: true });
	push({ t: 'user', uuid: 'u5', text: 'and now?' });
	push({ t: 'delta', kind: 'thinking', text: 'Streaming thought that ends in a question.' }, { store: false });
	await sleep(150);
	push({ t: 'question', reqId: 'q6', questions: [Q('Go ahead?', 'Go', ['Yes', 'No'])] });
	await sleep(300);
	check('a thought still streaming when the question lands is carried too', /Streaming thought that ends in a question/.test(await page.locator('.card .qwhy').innerText().catch(() => '')));
	push({ t: 'resolved', reqId: 'q6', cancelled: true });
	push({ t: 'result' });

	/* 9. a page that connects mid-thought picks the thought up: the server's partial and status carry it */
	onConnect = { status: status({ state: 'running', since: Date.now() - 20_000, activity: null }), partial: { text: '', thinking: 'half a thought so far', tokens: 300, since: Date.now() - 5000 } };
	push({ t: 'user', uuid: 'u3', text: 'think about it' });
	await page.reload();
	await page.waitForSelector('.working', { timeout: 10_000 });
	await sleep(400);
	check('after a reconnect the thinking in flight is on screen', /half a thought so far/.test(await page.locator('.think.live > div').innerText().catch(() => '')), await page.locator('.think.live > div').innerText().catch(() => '(none)'));
	check('and the working line has its clock and tokens', /^Thinking · ~300 tokens · [5-7]s$/.test(await wl()), await wl());
	check('the turn clock came from status', /^2\ds$/.test(await page.locator('.working .wt').innerText()), await page.locator('.working .wt').innerText());
	check('the group a reconnect lands in is open', await page.locator('.group.open .steps').last().isVisible());
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
