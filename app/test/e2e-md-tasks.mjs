// node test/e2e-md-tasks.mjs [port] — Markdown task lists ("- [ ]" / "- [x]") draw their boxes outside edit mode (Ben, 2026-12-23:
// "md checkmarks not rendered properly in non edit mode"). marked draws them as a disabled <input>, which md()'s sanitizer drops, so
// md() turns each into a drawn box (span[data-task], js/markdown.js taskBoxes; the share page's copy does the same). Checks, in a chat
// reply and in the file viewer's preview, desktop and phone: one box per task item (tight, nested, ordered, loose lists), ticked ones
// filled, no bullet on a task item, a task item's text lines up with a plain item's, no form control left, the box is announced
// (role img + Done / Not done). Scripted backend like e2e-md-zoom.mjs.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const FILE = '/tmp/mdt/plan.md';
const MD = '# Plan\n\n- [ ] open item\n- [x] done item\n  - [ ] nested open\n  - [X] nested done\n- plain bullet\n\n1. [x] ordered done\n2. ordered plain\n\n- [ ] loose one\n\n- [x] loose two\n\n`- [ ] in code stays text`\n';
const BOXES = 7, TICKED = 4;
const status = { id: SID, cwd: '/tmp/mdt', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Tasks' };
let seq = 0; const subs = new Set(); const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };
const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Mdt', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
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
		if (url.searchParams.get('raw')) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(MD); }
		return json(200, { path: FILE, name: 'plan.md', size: MD.length, mtime: 1, kind: 'markdown', text: MD });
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

// the share page draws Markdown with its own copy of md() (public/share/share.js): its copy of the regex must not drift from md()'s
// (a text guard only; e2e-share-items.mjs checks the public page really draws the boxes)
const SHARE = readFileSync(path.join(PUBLIC, 'share', 'share.js'), 'utf8'), MDJS = readFileSync(path.join(PUBLIC, 'js', 'markdown.js'), 'utf8');
const rx = /\.replace\((\/<input [^\n]*?<\/span>`)\)/;
check('the share page has the same task-box regex as md()', rx.exec(SHARE)?.[1] && rx.exec(SHARE)[1] === rx.exec(MDJS)?.[1], rx.exec(SHARE)?.[1]?.slice(0, 60));

const errors = [];
const look = (page, scope) => page.evaluate((sc) => {
	const root = document.querySelector(sc); if (!root) return null;
	const boxes = [...root.querySelectorAll('[data-task]')];
	const textX = (li) => { const r = document.createRange(), tw = document.createTreeWalker(li, NodeFilter.SHOW_TEXT); let t; while ((t = tw.nextNode()) && !t.data.trim()); if (!t) return null; r.setStart(t, t.data.search(/\S/)); r.setEnd(t, t.data.search(/\S/) + 1); return r.getBoundingClientRect().left; };
	const lis = [...root.querySelectorAll('li')];
	const open = lis.find((li) => /^open item/.test(li.textContent.trim())), plain = lis.find((li) => li.textContent.trim() === 'plain bullet');
	const ticked = boxes.filter((b) => b.dataset.task === '1');
	const tb = ticked[0] && getComputedStyle(ticked[0]), ob = boxes[0] && getComputedStyle(boxes[0]);
	return {
		boxes: boxes.length, ticked: ticked.length, inputs: root.querySelectorAll('input').length,
		sized: boxes.every((b) => { const r = b.getBoundingClientRect(); return r.width >= 9 && r.height >= 9 && Math.abs(r.width - r.height) < 1; }),
		filled: tb && tb.backgroundColor !== ob.backgroundColor && tb.backgroundColor !== 'rgba(0, 0, 0, 0)',
		tick: ticked[0] ? getComputedStyle(ticked[0], '::after').content : null,
		bullets: boxes.filter((b) => b.closest('li').parentElement.tagName === 'UL').map((b) => getComputedStyle(b.closest('li')).listStyleType),
		numbered: (() => { const b = boxes.find((x) => x.closest('ol')); if (!b) return null; const li = b.closest('li'); return getComputedStyle(li).listStyleType === 'decimal' && b.getBoundingClientRect().left >= li.getBoundingClientRect().left - 0.5; })(),
		plainBullet: plain ? getComputedStyle(plain).listStyleType : null,
		align: open && plain ? Math.abs(textX(open) - textX(plain)) : null,
		boxLeftOfText: open ? boxes[0].getBoundingClientRect().right <= textX(open) : null,
		labels: [...new Set(boxes.map((b) => b.getAttribute('role') + ':' + b.getAttribute('aria-label')))].sort().join(','),
		code: [...root.querySelectorAll('code')].some((c) => c.textContent.includes('- [ ] in code')),
	};
}, scope);
const judge = (label, g) => {
	check(`${label}: one drawn box per task item`, g && g.boxes === BOXES && g.ticked === TICKED, g && `${g.boxes} boxes, ${g.ticked} ticked`);
	check(`${label}: no form control left`, g && g.inputs === 0);
	check(`${label}: boxes are square and visible, ticked ones filled with a tick`, g && g.sized && g.filled && g.tick && g.tick !== 'none', JSON.stringify(g && { sized: g.sized, filled: g.filled, tick: g.tick }));
	check(`${label}: no bullet on a bulleted task item, a plain item keeps its bullet`, g && g.bullets.every((b) => b === 'none') && g.plainBullet === 'disc', JSON.stringify(g && [g.bullets, g.plainBullet]));
	check(`${label}: a numbered task item keeps its number, the box after it`, g && g.numbered);
	check(`${label}: a task item's text lines up with a plain item's, the box before it`, g && g.align != null && g.align < 3 && g.boxLeftOfText, g && `off by ${g.align}px`);
	check(`${label}: boxes say Done / Not done`, g && g.labels === 'img:Done,img:Not done', g?.labels);
	check(`${label}: a task in code stays text`, g && g.code);
};
async function run(browser, label, viewport, extra = {}) {
	const context = await browser.newContext({ viewport, ...extra });
	const page = await context.newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) { push({ t: 'user', uuid: 'u1', text: 'the plan' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `The plan \`${FILE}\`:\n\n${MD}` }] }); push({ t: 'result', uuid: 'r1' }); }
	await page.waitForSelector('#log [data-task]', { state: 'attached', timeout: 8000 });
	await sleep(300);
	judge(`${label} chat`, await look(page, '#log'));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdtasks-${label}-chat.png` });
	await page.locator(`#log code.fileref[data-fp="${FILE}"]`).first().click();
	await page.waitForSelector('#viewer .vmd [data-task]', { state: 'attached', timeout: 5000 });
	await sleep(300);
	judge(`${label} viewer`, await look(page, '#viewer .vmd'));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdtasks-${label}-viewer.png` });
	await context.close();
}
const browser = await launch();
try {
	await run(browser, 'desktop', { width: 1300, height: 900 });
	await run(browser, 'phone', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
} finally { await browser.close(); server.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
