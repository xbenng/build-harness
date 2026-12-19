// node test/e2e-lazy-busy.mjs [port] — older stretches loaded while Claude is working (review finding, 2026-11-17), against a SCRIPTED backend
// (the real public/ files, a fake API as in e2e-glide.mjs; status says running): each older stretch must not bring its own "working" row, and an
// older stretch's init must not replace the current slash commands. VENDOR_MODULES as in e2e-inline.mjs.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3995;
const SID = '11111111-2222-4333-8444-888888888888';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const SRC = Array.from({ length: 120 }, (_, i) => (i === 41 ? 'export function answer() { return 42; }' : `const v${i + 1} = ${i + 1}; // line ${i + 1}`)).join('\n') + '\n';
const FILES = { 'app/lib/thing.mjs': { lang: 'javascript', text: SRC }, 'deploy/run.sh': { lang: 'bash', text: '#!/bin/sh\necho one\necho two\n' }, 'notes/plan.md': { lang: 'markdown', text: '# Plan\n\none\ntwo\nthree\n' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked = [];

const status = { id: SID, cwd: '/tmp/inline-test', epoch: 'ep1', awake: true, state: 'running', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Inline test', since: null, activity: null };
let seq = 0; const subs = new Set();
const sent = [];
const evs = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); evs.push({ ...ev, seq }); for (const res of subs) res.write(line); };

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		const start = url.searchParams.get('tail') ? evs.length - 4 : 0; // the server's tail, as HISTORY_TAIL=4 would cut it (turns are 2 events)
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: start > 0 ? evs[start].seq : 0, status, partial: null, project: 'Lazy', models: [] })}\n\n`);
		for (const l of sent.slice(start)) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === `/api/sessions/${SID}/older`) { const before = Number(url.searchParams.get('before')), stop = evs.findIndex((e) => e.seq >= before), start = Math.max(0, stop - 6); return json(200, { events: evs.slice(start, stop), older: start > 0 ? evs[start].seq : 0 }); }
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/file') { // the shape server.mjs answers: a trailing :N, :N-M or #LN becomes line/end
		const raw = url.searchParams.get('path'); asked.push(raw + (url.searchParams.get('raw') ? ' raw' : ''));
		const m = /(?::(\d+)(?:-(\d+))?|#L(\d+))$/.exec(raw), name = m ? raw.slice(0, m.index) : raw;
		if (name.endsWith('.png')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
		const f = FILES[name]; if (!f) return json(404, { error: 'not found' });
		return json(200, { path: '/tmp/inline-test/' + name, name: path.basename(name), size: f.text.length, kind: name.endsWith('.md') ? 'markdown' : 'text', lang: f.lang, text: f.text, line: m ? Number(m[1] || m[3]) : 0, end: m && m[2] ? Number(m[2]) : 0 });
	}
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});

await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
for (let i = 1; i <= 12; i++) { push({ t: 'user', uuid: 'u' + i, text: 'question ' + i }); if (i === 1) push({ t: 'init', commands: ['oldcmd'] }); else push({ t: 'assistant', uuid: 'a' + i, blocks: [{ type: 'text', text: 'answer ' + i + ' '.repeat(1) + 'lorem ipsum '.repeat(30) }] }); }
push({ t: 'init', commands: ['newcmd'] }); push({ t: 'user', uuid: 'u13', text: 'now' });
const browser = await chromium.launch({ executablePath: SHELL_EXE });
const p = await (await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true })).newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.addInitScript(() => localStorage.setItem('history-fill', '0')); // this tests loading on scroll, not the background fill
await p.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
// sampled as it first shows: since 2026-11-18 the rest of the chat follows by itself a moment later
await p.waitForFunction(() => { const L = document.getElementById('log'); return L && !L.classList.contains('loading') && L.querySelector('.user'); }, null, { timeout: 10000 }).catch(() => {});
check('opened on the tail with more above', await p.evaluate(() => document.getElementById('log').classList.contains('has-older') || document.querySelectorAll('#log .user').length < 13));
await sleep(1800);
for (let i = 0; i < 8; i++) { await p.evaluate(() => { const L = document.getElementById('log'); L.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 })); L.scrollTop = 0; L.dispatchEvent(new Event('scroll')); }); await sleep(400); }
const r = await p.evaluate(() => ({ more: document.getElementById('log').classList.contains('has-older'), users: document.querySelectorAll('#log .user').length, working: document.querySelectorAll('#log .working').length }));
check('scrolled up to the first message', !r.more && r.users === 13, `${r.users} messages`);
check('one working row while Claude works', r.working === 1, `${r.working}`);
await p.click('#input'); await p.keyboard.type('/'); await sleep(300);
const slash = await p.evaluate(() => document.body.innerText);
check('the slash list is the current process\'s', /newcmd/.test(slash) && !/oldcmd/.test(slash));
check('no page errors', !errs.length, errs.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
