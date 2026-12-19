// node test/e2e-quick-actions.mjs [port] — the iPhone app's home-screen quick actions (2026-11-25): buildapp://new-chat and
// buildapp://quick-thought reach the page as #/new-chat and #/quick-thought, which open the New chat dialog and the Quick thought
// sheet over what was open, and put the address back (the open chat, or home). Cold start on each route, then each one arriving
// (hashchange, as the app sets location.hash) while a chat is open. Scripted backend like e2e-tool-thumbs.mjs.
// VENDOR_MODULES=~/.local/opt/build/app/node_modules when the checkout has none.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3966;
const SID = '11111111-2222-4333-8444-999999999999';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const status = { id: SID, cwd: '/tmp/qa-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Quick action test', since: null, activity: null, account: 'personal' };
const row = { id: SID, title: 'Quick action test', cwd: '/tmp/qa-test', project: 'QA', account: 'personal', state: 'idle', last: Date.now(), lastMessageAt: Date.now() };

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'QA', models: [] })}\n\n`);
		res.write(`data: ${JSON.stringify({ t: 'user', uuid: 'u1', text: 'hello', seq: 1 })}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n'); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [row], accounts: ['personal', 'work'], defaultAccount: 'personal' });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [{ name: 'Home', path: '/tmp/qa-home' }, { name: 'QA', path: '/tmp/qa-test' }] });
	if (p === '/api/accounts') return json(200, { accounts: ['personal', 'work'], default: 'personal' }); // the real shape: names
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const exe = SHELL_EXE;
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {});
const errors = [];
const sheet = (page) => page.evaluate(() => { const s = document.getElementById('sheet'); return { open: !s.hidden, thought: Boolean(s.querySelector('.thoughtsheet textarea')), text: s.innerText.slice(0, 80), hash: location.hash, focus: document.activeElement?.className || '' }; });
async function run(label, viewport, extra = {}) {
	const ctx = await browser.newContext({ viewport, ...extra });
	for (const [route, want] of [['#/quick-thought', 'thought'], ['#/new-chat', 'new']]) {
		const page = await ctx.newPage();
		page.on('pageerror', (e) => errors.push(`${label} ${route}: ${e.message}`));
		await page.goto(`http://127.0.0.1:${PORT}/${route}`); await sleep(1500);
		const s = await sheet(page);
		check(`${label}: a cold start on ${route} opens ${want === 'thought' ? 'the Quick thought sheet' : 'the New chat dialog'}`, s.open && (want === 'thought' ? s.thought : /New chat as/.test(s.text)), JSON.stringify(s));
		check(`${label}: and the address goes back to home`, s.hash === '#/' || s.hash === '', s.hash);
		await page.close();
	}
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(`${label} warm: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`); await sleep(1500);
	for (const [route, want] of [['#/new-chat', 'new'], ['#/quick-thought', 'thought']]) {
		await page.evaluate((h) => { location.hash = h; }, route); await sleep(800); // what the app does (Shell.takePending)
		const s = await sheet(page);
		check(`${label}: ${route} with a chat open opens ${want === 'thought' ? 'the Quick thought sheet' : 'the New chat dialog'} over it`, s.open && (want === 'thought' ? s.thought : /New chat as/.test(s.text)), JSON.stringify(s));
		check(`${label}: and the address goes back to the chat, which stays open`, s.hash === `#/s/${SID}` && (await page.locator('#log .user').count()) > 0, s.hash);
		await page.keyboard.press('Escape'); await sleep(400);
		check(`${label}: Esc closes it`, !(await sheet(page)).open);
	}
	await page.evaluate(() => { location.hash = '#/quick-thought'; }); await sleep(500);
	await page.keyboard.press('Escape'); await sleep(300);
	await page.evaluate(() => { location.hash = '#/quick-thought'; }); await sleep(800);
	check(`${label}: the same quick action twice in a row opens it again`, (await sheet(page)).thought);
	await page.keyboard.press('Escape'); await sleep(300);
	// the board open: it stays open behind the dialog, and the address stays on it
	await page.evaluate(() => { location.hash = '#/board'; }); await sleep(800);
	await page.evaluate(() => { location.hash = '#/new-chat'; }); await sleep(800);
	const b = await page.evaluate(() => ({ hash: location.hash, board: !document.getElementById('board')?.hidden && document.getElementById('app').classList.contains('boarding') }));
	check(`${label}: with the board open, the dialog opens over it and the board stays`, (await sheet(page)).open && b.hash === '#/board' && b.board, JSON.stringify(b));
	await page.screenshot({ path: `/tmp/qa-${label}.png` });
	await ctx.close();
}
try {
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await run('desktop', { width: 1300, height: 900 });
} catch (e) { failed++; console.log(`FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
