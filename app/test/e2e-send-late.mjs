// node test/e2e-send-late.mjs [port] — a send that fails on the way (the network drops) puts its text back in the box (#114); when the message
// reaches the chat after all (its user event carries the send's id), that text comes out of the box again, leaving what was typed since.
// Against a SCRIPTED backend (the harness of e2e-questions.mjs): the real public/ files, a fake API and an event stream this script writes.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3996;
const SID = '11111111-2222-4333-8444-555555555555';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
let onConnect = { status: status(), partial: null }; // what `hello` says to a page that (re)connects
const responses = [], sends = []; let mode = 'drop';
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
	if (p === `/api/sessions/${SID}/messages` && req.method === 'POST') { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const m = JSON.parse(b); sends.push(m); if (mode === 'drop') return req.socket.destroy(); json(202, {}); }); return; }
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
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
const box = () => page.locator('#input').inputValue();
const until = async (f, t = 5000) => { const d = Date.now() + t; for (;;) { const v = await f(); if (v || Date.now() > d) return v; await sleep(80); } };
const send = async (text) => { await page.locator('#input').fill(text); await page.locator('#send').tap(); };
try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100); await sleep(600);
	/* 1. the send fails on the way: the text is back in the box */
	await send('turn the porch light on');
	check('a send that fails on the way puts the text back in the box', await until(async () => (await box()) === 'turn the porch light on'), await box());
	const cid = sends.at(-1)?.cid;
	/* 2. it reached the chat after all: its user event carries the id, and the text comes out of the box */
	push({ t: 'user', uuid: 'u-late', cid, text: 'turn the porch light on' });
	check('when it arrives after all, the box is empty again', await until(async () => (await box()) === ''), JSON.stringify(await box()));
	check('…and the bubble is in the chat once', (await page.locator('.user .bubble', { hasText: 'turn the porch light on' }).count()) === 1);
	check('…and a toast says so', await until(() => page.locator('.toast', { hasText: 'went through after all' }).count()));
	/* 3. text typed after the put-back stays */
	await send('and the garage one');
	await until(async () => (await box()) === 'and the garage one');
	await page.locator('#input').fill('and the garage one\n\nalso lock the door');
	push({ t: 'user', uuid: 'u-late2', cid: sends.at(-1)?.cid, text: 'and the garage one' });
	check('only the put-back text leaves the box; what was typed since stays', await until(async () => (await box()) === 'also lock the door'), JSON.stringify(await box()));
	/* 4. another send's event (another id, or none) leaves the box alone */
	await page.locator('#input').fill('');
	await send('a third one');
	await until(async () => (await box()) === 'a third one');
	push({ t: 'user', uuid: 'u-other', cid: 'someoneelse12345', text: 'a third one' });
	push({ t: 'user', uuid: 'u-none', text: 'a third one' });
	await sleep(600);
	check('an event with another id, or none, leaves the put-back text in the box', (await box()) === 'a third one', JSON.stringify(await box()));
	/* 5. a send that goes out normally: nothing to take back, the box stays as typed after it */
	mode = 'ok'; await page.locator('#input').fill(''); await send('a normal one'); await sleep(400);
	await page.locator('#input').fill('typed next');
	push({ t: 'user', uuid: 'u-ok', cid: sends.at(-1)?.cid, text: 'a normal one' }); await sleep(600);
	check('a send that went out normally leaves the next words in the box', (await box()) === 'typed next', JSON.stringify(await box()));
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0); /* not process.exit(): see lib/end.mjs */
