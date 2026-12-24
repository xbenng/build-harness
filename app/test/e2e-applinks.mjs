// node test/e2e-applinks.mjs [port] — links to build itself in a reply (https://build.example.test/#/s/<id>, this origin's
// APPLINKS_QS=?win=1 (or ?pop=1) runs it in an app/popout window, where "#/…" links must stay in-app too
// #/board, a bare #/jobs, the home page) switch inside the page: no new tab, no reload. Other links (another site, /voice/,
// /api/…) still open a new tab, and a ⌃/⌘-click on an in-app link is left to the browser. Scripted backend (real public/
// files, fake API, as in e2e-inline.mjs). VENDOR_MODULES=<an installed app's node_modules> when the checkout lacks them.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const BASE = `http://127.0.0.1:${PORT}`;
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const REPLY = [
	`Chat: [the other chat](https://build.example.test/#/s/${B}), board: [board](${BASE}/#/board), [jobs](#/jobs), [home](https://build.example.test/).`,
	`Not ours: [ext](https://example.com/#/board), [voice](https://build.example.test/voice/), [api](https://build.example.test/api/status), [query](https://build.example.test/?x=1#/board).`,
	`Bare: https://build.example.test/#/board`,
	`Files: [index.html](index.html), [anchor](#), [preview](https://build.example.test/#/view?p=%2Ftmp%2Fapplinks%2Fnote.txt).`,
].join('\n\n');
const status = (id) => ({ id, cwd: '/tmp/applinks', epoch: 'ep-' + id, awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: id === A ? 'Chat A' : 'Chat B', since: null, activity: null });
const events = { [A]: [{ t: 'user', uuid: 'u1', text: 'links please' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }], [B]: [{ t: 'user', uuid: 'u2', text: 'hello from B' }, { t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: `back to [chat A](https://build.example.test/#/s/${A})` }] }] };
const row = (id) => ({ id, title: status(id).title, cwd: '/tmp/applinks', project: 'Links', account: 'personal', state: 'idle', last: Date.now(), archived: false, pinned: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	const ev = /^\/api\/sessions\/([0-9a-f-]{36})\/events$/.exec(p);
	if (ev && events[ev[1]]) {
		const id = ev[1]; let seq = 0;
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep-' + id, reset: true, status: status(id), partial: null, project: 'Links', models: [] })}\n\n`);
		for (const e of events[id]) res.write(`id: ${++seq}\ndata: ${JSON.stringify({ ...e, seq })}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n'); return;
	}
	const ss = /^\/api\/sessions\/([0-9a-f-]{36})$/.exec(p);
	if (ss && events[ss[1]] && req.method === 'GET') return json(200, { status: status(ss[1]) });
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30, site: { origin: 'https://build.example.test', userName: 'Ben', hostLabel: 'srv100', hostmon: null, vscodeTunnel: null } }); // live's settings
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [row(A), row(B)] });
	if (p === '/api/board' && req.method === 'GET') return json(200, { now: Date.now(), accounts: ['personal'], cards: [] }); // as the server's: paintBoard() reads accounts when the answer lands while the board is open
	if (p === '/api/jobs' && req.method === 'GET') return json(200, { jobs: [] });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p === '/api/file') return json(200, { path: url.searchParams.get('path'), name: 'note.txt', size: 5, kind: 'text', lang: 'plaintext', text: 'hello\n', line: 0, end: 0 });
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await launch();
const errors = [];
for (const [label, viewport] of [['desktop', { width: 1400, height: 900 }], ['phone', { width: 390, height: 800 }]]) {
	const ctx = await browser.newContext({ viewport, hasTouch: label === 'phone' });
	const tabs = []; ctx.on('page', (pg) => tabs.push(pg));
	const page = await ctx.newPage(); tabs.length = 0;
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	let loads = 0; page.on('load', () => loads++);
	await page.goto(`${BASE}/${process.env.APPLINKS_QS || ""}#/s/${A}`);
	await page.waitForSelector('#log .prose a', { timeout: 8000 });
	const links = await page.$$eval('#log .prose a', (as) => as.map((a) => ({ t: a.textContent, href: a.getAttribute('href'), target: a.target, route: a.dataset.route ?? null })));
	const by = (t) => links.find((l) => l.t === t) || {};
	check(`${label}: chat link is in-app, no target`, by('the other chat').route === `#/s/${B}` && !by('the other chat').target && by('the other chat').href === `/#/s/${B}`, JSON.stringify(by('the other chat')));
	check(`${label}: own-origin board, bare #/jobs, home and autolinked URL are in-app`, by('board').route === '#/board' && by('jobs').route === '#/jobs' && by('home').route === '' && by('https://build.example.test/#/board').route === '#/board');
	for (const t of ['ext', 'voice', 'api', 'query']) check(`${label}: ${t} link still opens a new tab`, by(t).route === null && by(t).target === '_blank', JSON.stringify(by(t)));
	check(`${label}: a relative index.html is still a file link, not home`, by('index.html').route === null && by('index.html').href?.startsWith('/api/file'), JSON.stringify(by('index.html')));
	check(`${label}: a bare # is not taken as home`, by('anchor').route === null, JSON.stringify(by('anchor')));
	const loads0 = loads;
	await page.click('#log a:text("preview")');
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 });
	check(`${label}: a #/view link opens the viewer over the chat, address stays on the chat`, page.url().endsWith(`#/s/${A}`) && loads === loads0 && tabs.length === 0 && /note\.txt/.test(await page.locator('#viewer').innerText()), page.url());
	await page.keyboard.press('Escape'); await page.waitForSelector('#viewer[hidden]', { state: 'attached', timeout: 3000 }).catch(() => {});
	if (await page.locator('#viewer:not([hidden])').count()) await page.locator('#viewer .vclose, #viewer [aria-label="Close"]').first().click().catch(() => {});

	await page.click('#log a:text("the other chat")');
	await page.waitForFunction((b) => location.hash === `#/s/${b}`, B, { timeout: 5000 });
	await page.waitForSelector('#log .prose a:text("chat A")', { timeout: 5000 });
	check(`${label}: chat link opens chat B in place`, loads === loads0 && tabs.length === 0, `loads ${loads - loads0}, tabs ${tabs.length}`);
	await page.click('#log a:text("chat A")');
	await page.waitForSelector('#log a:text("the other chat")', { timeout: 5000 });
	check(`${label}: and back to chat A`, page.url().endsWith(`#/s/${A}`) && loads === loads0);
	await page.click('#log a:text("board")');
	await page.waitForFunction(() => location.hash === '#/board' && !document.getElementById('board').hidden, null, { timeout: 5000 });
	check(`${label}: board link opens the board in place`, loads === loads0 && tabs.length === 0);
	await page.goto(`${BASE}/${process.env.APPLINKS_QS || ""}#/s/${A}`); await page.waitForSelector('#log a:text("the other chat")'); const l1 = loads;
	// ⌃-click (⌘ on a Mac) is left to the browser: it opens a tab and the page stays put
	await page.click('#log a:text("the other chat")', { modifiers: ['Control'] }); await sleep(800);
	check(`${label}: a ⌃-click is not taken over`, page.url().endsWith(`#/s/${A}`) && loads === l1, `${page.url()} · tabs ${tabs.length}`);
	await ctx.close();
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
summary();
