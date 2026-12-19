// node test/e2e-tool-hl.mjs [port] — syntax colours on tool steps (Ben, 2026-11-17), against a SCRIPTED backend like
// e2e-render.mjs: a Bash command, an Edit diff whose string spans lines, a Write, a Read with its line numbers, a script
// and a plain tool's JSON input. Each must come out coloured (.hl with hljs spans), keep its text exactly, and a
// multi-line string must stay one colour on both lines of the diff. Costs nothing, leaves nothing behind but a screenshot in /tmp.
// nothing of the real app, costs no tokens, leaves nothing behind.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const PORT = Number(process.argv[2]) || 3994;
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
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/jobs') return json(200, { jobs: [] });
	if (p === '/api/board') return json(200, { cards: [], accounts: [], now: Date.now() });
	if (p.startsWith('/api/')) return json(200, {});
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js' }; // as server.mjs serves them
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? [path.join(PUBLIC, '..', 'node_modules'), path.join(process.env.HOME, '.local/opt/build/app/node_modules')].map((d) => path.join(d, VENDOR[vendor[1]])).find(existsSync) || 'missing' : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || SHELL_EXE });
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack.split('\n').slice(0, 3).join(' / ')));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const wl = () => page.locator('.working .wl').innerText().catch(() => '');
const MEM = '/home/x/.claude/projects/-home-x-projects-p/memory';

try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await page.waitForFunction(() => /ready/.test(document.getElementById('sub').textContent), null, { timeout: 10_000 });

	const OLD = "const a = 1;\nconst s = `two\nlines`;\n// done", NEW = "const a = 2;\nconst s = `two\nlines`;\n// done";
	push({ t: 'user', uuid: 'u1', text: 'go' });
	pushStatus({ state: 'running', since: Date.now() });
	push({ t: 'assistant', uuid: 'a1', blocks: [
		{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'for f in *.js; do echo "$f" | grep -v x; done' } },
		{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/tmp/x/app.mjs', old_string: OLD, new_string: NEW } },
		{ type: 'tool_use', id: 't3', name: 'Write', input: { file_path: '/tmp/x/a.py', content: 'def f(x):\n    return "hi"  # c' } },
		{ type: 'tool_use', id: 't4', name: 'Read', input: { file_path: '/tmp/x/b.py' } },
		{ type: 'tool_use', id: 't5', name: 'mcp__build__run_script', input: { code: 'const r = await tools.bash("ls");\nreturn r;' } },
		{ type: 'tool_use', id: 't6', name: 'Glob', input: { pattern: '**/*.js', limit: 3 } },
		{ type: 'tool_use', id: 't7', name: 'Write', input: { file_path: '/tmp/x/notes.weird', content: 'plain <b>text</b>' } },
	] });
	for (const [id, text] of [['t1', 'a.js'], ['t2', 'ok'], ['t3', 'ok'], ['t4', '1\timport os\n2\tdef g():\n3\t    return 1 < 2'], ['t5', 'ok'], ['t6', 'a.js'], ['t7', 'ok']]) push({ t: 'tool_result', uuid: 'r' + id, id, parent: null, isError: false, text, images: 0 });
	await sleep(500);
	const steps = page.locator('.group .step');
	if (!(await page.locator('.group .steps').first().isVisible())) await page.locator('.group .gchip').first().click();
	const n = await steps.count();
	for (let i = 0; i < n; i++) { await steps.nth(i).locator('.shead').click(); }
	await sleep(200);
	const det = (i) => steps.nth(i).locator('.detail');
	const info = (i, sel) => det(i).locator(sel).first().evaluate((el) => ({ hl: el.classList.contains('hl'), spans: el.querySelectorAll('[class^="hljs-"]').length, text: el.textContent }));
	const bash = await info(0, 'pre');
	check('Bash command is coloured as shell', bash.hl && bash.spans > 0, JSON.stringify(bash));
	check('and its text is unchanged', bash.text === 'for f in *.js; do echo "$f" | grep -v x; done', bash.text);
	const ed = await info(1, '.diff');
	check('Edit diff is coloured', ed.hl && ed.spans > 0, JSON.stringify(ed));
	const rows = await det(1).locator('.diff-in > div').evaluateAll((ds) => ds.map((d) => ({ k: d.className, t: d.textContent, str: !!d.querySelector('.hljs-string') })));
	check('diff rows keep their text and +/- marks', rows.map((r) => r.t).join('|') === '- const a = 1;|+ const a = 2;|  const s = `two|  lines`;|  // done', rows.map((r) => r.t).join('|'));
	check('a string spanning two lines is coloured on both rows', rows[2]?.str && rows[3]?.str, JSON.stringify(rows.slice(2, 4)));
	const wr = await info(2, '.diff');
	check('Write is coloured by its extension (.py)', wr.hl && wr.spans > 0, JSON.stringify(wr));
	const rd = await info(3, 'pre.rd');
	check('Read output is coloured with a number gutter', rd.hl && rd.spans > 0 && (await det(3).locator('.rdn').count()) === 3, JSON.stringify(rd));
	check('Read output text keeps its numbers', rd.text === '1  import os\n2  def g():\n3      return 1 < 2', JSON.stringify(rd.text));
	const sc = await info(4, 'pre');
	check('run_script code is coloured as JavaScript', sc.hl && sc.spans > 0, JSON.stringify(sc));
	const gl = await info(5, 'pre');
	check('other tool input is coloured as JSON', gl.hl && gl.spans > 0, JSON.stringify(gl));
	const pl = await info(6, '.diff');
	check('an unknown extension stays plain, text escaped', !pl.hl && pl.text === '+ plain <b>text</b>', JSON.stringify(pl));
	await page.screenshot({ path: '/tmp/e2e-tool-hl.png', fullPage: true });
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
