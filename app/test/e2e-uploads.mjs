// node test/e2e-uploads.mjs [port] — big attachments (issue #169) against a SCRIPTED backend (the harness of e2e-questions.mjs): the
// real public/ files and a fake API. A file that is not a picture goes up at once as the raw body of POST /uploads, with its percent,
// bytes and a bar on the tile; Send while it goes up waits and sends by itself when it is stored, naming it { upload } (no base64 in
// the message); the tile's ✕ cancels the upload; a refusal (over the server's limit) takes the tile away with the reason.
// The backend reads the upload body slowly so the progress can be seen. Costs no tokens, leaves nothing behind.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3996;
const SID = '11111111-2222-4333-8444-555555555555';
const SHOTS = process.env.SMOKE_TMP || '/tmp';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const until = async (fn, ms = 10_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); } return false; };

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
const subs = new Set();
const messages = [], uploads = []; // what the page sent: /messages bodies; each upload { name, type, got, done, aborted, res }
let gate = Promise.resolve(); // the backend reads an upload body only while this is settled (a pause, to look at the tile)
let hold = () => {}; const pause = () => { gate = new Promise((r) => { hold = r; }); }; const resume = () => hold();

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(), partial: null, project: 'Render', models: [] })}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === `/api/sessions/${SID}/uploads` && req.method === 'POST') {
		const u = { name: url.searchParams.get('name'), type: url.searchParams.get('type'), got: 0, done: false, aborted: false };
		uploads.push(u);
		if (u.name === 'huge.bin') { req.resume(); return json(413, { error: 'huge.bin is over 4 GB.' }); }
		req.on('aborted', () => { u.aborted = true; }); req.on('close', () => { if (!u.done) u.aborted = true; });
		req.pause();
		// about 8 MB a second, in 512 KB steps, waiting while paused
		try { for await (const c of req) { u.got += c.length; if (u.got % (512 << 10) < c.length) { await sleep(60); await gate; } } } catch { u.aborted = true; return; } // cancelled: the page cut it off
		u.done = true;
		return json(201, { upload: `${Date.now().toString(36)}-1-${u.name}`, name: u.name, mediaType: u.type, size: u.got, url: `/uploads/${SID}/x` });
	}
	if (p === `/api/sessions/${SID}/messages` && req.method === 'POST') { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { messages.push(JSON.parse(b)); json(202, { queued: false }); }); return; }
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status: status() });
	if (p === `/api/sessions/${SID}/older`) return json(200, { events: [], older: 0 });
	if (p === '/api/projects') return json(200, { projects: [] });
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
const page = await (await ctx(browser, 'phone', { colorScheme: 'dark' })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const tile = () => page.locator('#thumbs .thumb.file').first();
const note = () => tile().locator('small').innerText().catch(() => '');
const toastText = () => page.locator('#toast').allInnerTexts().then((t) => t.join(' | ')).catch(() => '');
const MB = 1 << 20;
try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await until(() => subs.size > 0); await sleep(600);

	/* 1. a 40 MB file goes up at once, its progress on the tile */
	pause();
	await page.setInputFiles('#file', { name: 'site-survey.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(40 * MB, 1) });
	check('the file goes up at once as its own request', await until(() => uploads.length === 1 && uploads[0].got > 0), JSON.stringify(uploads.map((u) => ({ ...u, res: undefined }))));
	check('…named, with its type', uploads[0]?.name === 'site-survey.mp4' && uploads[0]?.type === 'video/mp4');
	resume(); await until(() => uploads[0].got > 6 * MB); pause();
	check('the tile shows percent and bytes while it goes up', await until(async () => /^\d+% · [\d.]+ (KB|MB) of 40\.0 MB$/.test(await note()) && !/^0%/.test(await note())), await note());
	const bar = await tile().evaluate((t) => ({ up: t.classList.contains('up'), w: t.querySelector('.fbar i').getBoundingClientRect().width, tw: t.getBoundingClientRect().width, h: t.querySelector('.fbar').getBoundingClientRect().height, role: t.getAttribute('role'), now: t.getAttribute('aria-valuenow') }));
	check('…and a 4 px bar along its bottom, part filled, as a progressbar', bar.up && bar.h === 4 && bar.w > 0 && bar.w < bar.tw && bar.role === 'progressbar' && Number(bar.now) > 0, JSON.stringify(bar));
	check('the ✕ says it cancels the upload', /^Cancel uploading site-survey\.mp4$/.test(await tile().locator('button').getAttribute('aria-label')));

	/* 2. Send while it goes up: waits, then sends by itself, naming the stored file */
	await page.fill('#input', 'Here is the survey video');
	await page.click('#send');
	await sleep(400);
	check('Send while a file goes up sends nothing yet', messages.length === 0);
	check('…the button says it is waiting, with a toast', (await page.locator('#send.wait').count()) === 1 && /Sends when the uploads finish/.test(await toastText()) && (await page.locator('#send').getAttribute('aria-label')) === 'Sends when the uploads finish', await toastText());
	check('…the text and the tile stay in the box meanwhile', (await page.inputValue('#input')) === 'Here is the survey video' && (await tile().count()) === 1);
	await page.screenshot({ path: `${SHOTS}/upload-progress-phone.png` });
	resume();
	check('when the upload is stored the message goes out by itself', await until(() => messages.length === 1, 20_000), `uploads ${JSON.stringify(uploads.map((u) => ({ ...u, res: undefined })))}`);
	const m = messages[0] || {};
	check('…naming the stored file, with no bytes in the message', m.text === 'Here is the survey video' && m.files?.length === 1 && /-1-site-survey\.mp4$/.test(m.files[0].upload || '') && m.files[0].data === undefined && m.files[0].name === 'site-survey.mp4', JSON.stringify(m).slice(0, 300));
	check('…and the box is empty again, the button back to Send', await until(async () => (await page.inputValue('#input')) === '' && (await page.locator('#thumbs .thumb').count()) === 0 && (await page.locator('#send.wait').count()) === 0));

	/* 3. the ✕ cancels an upload in flight */
	pause();
	await page.setInputFiles('#file', { name: 'raw-logs.tar', mimeType: 'application/x-tar', buffer: Buffer.alloc(12 * MB, 2) });
	await until(() => uploads.length === 2 && uploads[1].got > 0);
	await tile().locator('button').click();
	check('✕ takes the tile away', await until(async () => (await page.locator('#thumbs .thumb').count()) === 0));
	resume();
	check('…and the upload is stopped (the request is cut off)', await until(() => uploads[1].aborted), JSON.stringify({ ...uploads[1], res: undefined }));
	check('…nothing was sent', messages.length === 1);

	/* 4. refused by the server: the tile goes, the reason is said */
	await page.setInputFiles('#file', { name: 'huge.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(64 << 10, 3) });
	check('a refused upload takes its tile away and says why', await until(async () => (await page.locator('#thumbs .thumb').count()) === 0 && /huge\.bin is over 4 GB/.test(await toastText())), await toastText());

	/* 5. a finished upload shows its size, and Send then sends at once */
	await page.setInputFiles('#file', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
	check('a small file finishes and shows its size', await until(async () => (await note()) === '1 KB' && (await page.locator('#thumbs .thumb.file.up').count()) === 0), await note());
	await page.click('#send');
	check('…and Send sends it straight away', await until(() => messages.length === 2) && messages[1].files?.[0]?.name === 'notes.txt' && Boolean(messages[1].files[0].upload));
} catch (e) { failed++; console.log(`FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0); /* not process.exit(): see lib/end.mjs */
