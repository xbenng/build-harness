// node test/e2e-tool-thumbs.mjs [port] — media a tool step read shows as tiles under the turn's chip (picture, video frame,
// PDF page, audio badge), a tile or a step's file name opens the file viewer. Scripted backend like e2e-inline.mjs.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;

const SID = '11111111-2222-4333-8444-777777777777';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const WEBM = readFileSync(path.join(import.meta.dirname, 'fixtures', 'tiny.webm'));
const asked = [];
const status = { id: SID, cwd: '/tmp/thumbs-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Thumbs test', since: null, activity: null };
let seq = 0; const subs = new Set();
const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Inline', models: [] })}\n\n`);
		for (const l of sent) res.write(l); // a page that connects later gets the conversation so far
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/file') {
		const raw = url.searchParams.get('path'), bytes = url.searchParams.get('raw') || url.searchParams.get('page'); asked.push(raw + (bytes ? ' raw' : ''));
		const name = path.basename(raw);
		if (name.startsWith('missing')) return json(404, { error: 'not found' });
		const kind = /\.png$/.test(name) ? 'image' : /\.pdf$/.test(name) ? 'pdf' : /\.webm$/.test(name) ? 'video' : /\.mp3$/.test(name) ? 'audio' : 'text';
		if (bytes) {
			if (kind === 'video') { res.writeHead(200, { 'content-type': 'video/webm' }); return res.end(WEBM); }
			if (kind === 'audio') { res.writeHead(404); return res.end(); }
			res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG);
		}
		if (kind === 'text') return json(200, { path: raw, name, size: 20, kind: 'text', lang: 'javascript', text: 'const a = 1;\n' });
		return json(200, { path: raw, name, size: 100, kind, pages: kind === 'pdf' ? 1 : undefined });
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

const exe = SHELL_EXE;
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {});
const errors = [];
const D = '/tmp/thumbs-test/';
const READS = ['shot.png', 'clip.webm', 'doc.pdf', 'song.mp3', 'missing.png', 'missing.mp3', 'app/thing.mjs', 'shot.png'];

function script() {
	push({ t: 'user', uuid: 'u1', text: 'look at these' });
	const blocks = READS.map((f, i) => ({ type: 'tool_use', id: 'r' + i, name: 'Read', input: { file_path: D + f } }));
	blocks.push({ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: D + 'app/other.mjs', old_string: 'a', new_string: 'b' } });
	push({ t: 'assistant', uuid: 'a1', blocks });
	READS.forEach((f, i) => push({ t: 'tool_result', id: 'r' + i, text: /png|pdf/.test(f) ? '' : 'ok', images: /png/.test(f) ? 1 : 0, isError: f.startsWith('missing') }));
	push({ t: 'tool_result', id: 'e1', text: 'edited' });
	push({ t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'Done looking.' }] });
	push({ t: 'result', uuid: 'res1' });
	// a second turn with ONE step: its chip shows the step's label, and a tap on it must fold it open, not open the viewer
	push({ t: 'user', uuid: 'u2', text: 'and this one' });
	push({ t: 'assistant', uuid: 'a3', blocks: [{ type: 'tool_use', id: 'r9', name: 'Read', input: { file_path: D + 'app/solo.mjs' } }] });
	push({ t: 'tool_result', id: 'r9', text: '1\tconst a = 1;' });
	push({ t: 'assistant', uuid: 'a4', blocks: [{ type: 'text', text: 'Read it.' }] });
	push({ t: 'result', uuid: 'res2' });
}

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message} ${(e.stack || '').split('\n').slice(1, 3).join(' ')}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) script();
	await page.waitForSelector('#log .gthumbs .gthumb', { timeout: 6000 });
	await sleep(1200); // media load or fail
	const tiles = await page.$$eval('#log .group:first-of-type .gthumbs .gthumb, #log .gthumbs .gthumb', (ts) => ts.map((t) => [t.className.replace('gthumb ', ''), t.querySelector('.gcap')?.textContent, Boolean(t.querySelector('img')?.naturalWidth), t.querySelector('video')?.readyState >= 1]));
	check(`${label}: one tile per media file read (picture, video, PDF, audio), the missing one dropped, no repeat`, JSON.stringify(tiles.map((t) => t.slice(0, 2))) === JSON.stringify([['k-image', 'shot.png'], ['k-video', 'clip.webm'], ['k-pdf', 'doc.pdf'], ['k-audio', 'song.mp3']]), JSON.stringify(tiles));
	check(`${label}: the picture and the PDF page are drawn, the video has its first frame`, tiles[0]?.[2] && tiles[2]?.[2] && tiles[1]?.[3], JSON.stringify(tiles));
	const vis = await page.evaluate(() => { const g = document.querySelector('#log .group'); return { open: g.classList.contains('open'), shown: !g.querySelector('.gthumbs').hidden && g.querySelector('.gthumbs').getBoundingClientRect().height > 40 }; });
	check(`${label}: the strip shows with the turn folded`, !vis.open && vis.shown, JSON.stringify(vis));
	await page.screenshot({ path: `/tmp/thumbs-${label}-strip.png` });
	check(`${label}: no tile for a code file`, !(await page.$$eval('#log .gthumb .gcap', (c) => c.map((x) => x.textContent))).includes('thing.mjs'));
	await page.locator('#log .gthumb.k-image').click();
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 });
	check(`${label}: a tile opens the file viewer`, /shot\.png/.test(await page.locator('#viewer').innerText()));
	await page.keyboard.press('Escape'); await sleep(300);
	if (!(await page.locator('#viewer').isHidden())) { await page.locator('#viewer .vclose').click().catch(() => {}); await sleep(300); }
	// open the steps, then a file name on a step
	await page.locator('#log .gchip').first().click(); await sleep(200);
	const names = await page.$$eval('#log .step .sfp', (s) => s.map((x) => x.textContent));
	check(`${label}: Read and Edit steps name their file as a link`, names.includes('thing.mjs') && names.includes('other.mjs') && names.includes('shot.png'), names.join(','));
	const step = page.locator('#log .step', { has: page.locator('.sfp', { hasText: 'thing.mjs' }) });
	await step.locator('.sfp').click();
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 });
	check(`${label}: the name opens the viewer`, /thing\.mjs/.test(await page.locator('#viewer').innerText()));
	check(`${label}: and does not fold the step open`, await step.locator('.detail').isHidden());
	await page.screenshot({ path: `/tmp/thumbs-${label}.png` });
	const solo = page.locator('#log .group').nth(1);
	await page.keyboard.press('Escape'); await sleep(300);
	if (!(await page.locator('#viewer').isHidden())) { await page.locator('#viewer .vclose').click().catch(() => {}); await sleep(300); }
	check(`${label}: a one-step turn's chip names the file as plain text`, /solo\.mjs/.test(await solo.locator('.gchip').innerText()) && (await solo.locator('.gchip [data-fp]').count()) === 0);
	await solo.locator('.gchip .gsum').click(); await sleep(250);
	check(`${label}: and a tap on it folds the turn open`, (await solo.evaluate((g) => g.classList.contains('open'))) && await page.locator('#viewer').isHidden());
	await page.keyboard.press('Escape'); await sleep(300);
	if (!(await page.locator('#viewer').isHidden())) { await page.locator('#viewer .vclose').click().catch(() => {}); await sleep(300); }
	await step.locator('.shead').click({ position: { x: 5, y: 5 } }); await sleep(200);
	check(`${label}: the rest of the step row still folds it open`, await step.locator('.detail').isVisible());
	await page.close();
}

try {
	await run('desktop', { width: 1300, height: 900 });
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { failed++; console.log(`FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
