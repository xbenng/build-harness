// node test/e2e-not-from-ben.mjs [port] — build's own messages in a chat are never drawn as his (Ben, 2026-12-11, task board: "for status
// update from build, show 'not from ben'"; public/js/injected.js, js/sysmsg.js). Every kind (a status update tagged by the server and an
// older one told by its text, a wake-up, a cjob run, a Jobs-panel run, "build restarted", the meeting's summary request, an update on
// followed work) is one compact folded row with its label, "not from Ben", the chat that changed (a link that opens it in place) and its
// state; a tap, a click or Enter opens the full text; his own messages and his quick thoughts stay bubbles; another chat's message with no
// header of its own is a peer card. Phone and desktop, Obsidian and Classic, screenshots in $SHOTS. Scripted backend (real public/ files,
// fake API, as e2e-peer-colors.mjs). VENDOR_MODULES=~/.local/opt/build/app/node_modules when the NAS copy lacks them.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { end } from './lib/end.mjs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/e2e-not-from-ben';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const TITLES = { [A]: 'Plan the week', [B]: 'Fix the sidebar order' };
const status = (id) => ({ id, cwd: '/tmp/nfb', epoch: 'ep-' + id, awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null });
const TELL = '[Tell Ben what came of it in one or two plain spoken sentences. Do not start any work because of this note.]';
const events = {
	[A]: [
		{ t: 'user', uuid: 'u1', text: 'What is on the list today?' },
		{ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Two chats are working.' }] },
		// tagged by the server (lib/chat.mjs): the chat ids come with it
		{ t: 'user', uuid: 's1', src: 'status', srcChats: [B, null], text: `[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Fix the sidebar order" (build-harness): done. Its final answer:\n    Merged and deployed: sidebar-order into master, live abc1234\n- "Order cables" (Home): waiting for Ben's answer, asking: Which length?\n${TELL}` },
		// an older transcript: no tag, told by its lead; the chat only by title (the page finds it in the list)
		{ t: 'user', uuid: 's2', text: `[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Fix the sidebar order" (build-harness): failed: the process exited\n[Tell Ben briefly in plain spoken sentences (one or two).]` },
		{ t: 'user', uuid: 'w1', text: '[Wake-up f9bc35f6 from build: the 30 min you set have passed]\nCheck the perf run and merge if it passed.' },
		{ t: 'user', uuid: 'j1', src: 'job', text: '[Scheduled job "nightly-report" (cjob) via build tools; ask abcdefghij. Your reply to it is recorded as that job\'s result, so answer it in full in your reply.]\nWrite the nightly report.' },
		{ t: 'user', uuid: 'j2', text: '(Scheduled job "backup-check" from build\'s Jobs panel; nobody is watching this chat live. Do the task, then end with a one-line summary of the outcome.)\n\nCheck the backups.' },
		{ t: 'user', uuid: 'r1', src: 'restart', text: '(build restarted while you were working on this. Carry on from where you left off; check what is already done first.)' },
		{ t: 'user', uuid: 'm1', src: 'meeting', text: 'The meeting has ended and its minutes are written: read /tmp/m.md. Do NOT write your own write-up.' },
		{ t: 'follow', items: [{ title: 'Fix the sidebar order', project: 'build-harness', chat: B, text: 'finished. Done: rows keep their place' }] },
		{ t: 'user', uuid: 'q1', text: '[Quick thought from Ben, typed in the Quick thought sheet]\nremember the dentist' },
		{ t: 'user', uuid: 'c1', src: 'chat', text: 'Review the branch sidebar-order and say if it can merge.' },
		{ t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'Noted.' }] },
	],
	[B]: [{ t: 'user', uuid: 'b1', text: 'hello from B' }, { t: 'assistant', uuid: 'b2', blocks: [{ type: 'text', text: 'hi' }] }],
};
const row = (id) => ({ id, title: TITLES[id], cwd: '/tmp/nfb', project: 'Not from Ben', account: 'personal', state: 'idle', last: Date.now(), archived: false, pinned: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	const ev = /^\/api\/sessions\/([0-9a-f-]{36})\/events$/.exec(p);
	if (ev && events[ev[1]]) {
		const id = ev[1]; let seq = 0;
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep-' + id, reset: true, status: status(id), partial: null, project: 'Not from Ben', models: [] })}\n\n`);
		for (const e of events[id]) res.write(`id: ${++seq}\ndata: ${JSON.stringify({ ...e, seq })}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n'); return;
	}
	const ss = /^\/api\/sessions\/([0-9a-f-]{36})$/.exec(p);
	if (ss && events[ss[1]] && req.method === 'GET') return json(200, { status: status(ss[1]) });
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return new Promise((r) => setTimeout(r, 300)).then(() => json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30, site: { userName: 'Ben' } })); // late on purpose: rows drawn before it learn the name after
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [row(A), row(B)] });
	if (p === '/api/board' && req.method === 'GET') return json(200, { cards: [] });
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
const exe = SHELL_EXE;
const browser = await chromium.launch(existsSync(exe) ? { executablePath: exe } : {});
const errors = [];
mkdirSync(SHOTS, { recursive: true });
const KINDS = { s1: 'status', s2: 'status', w1: 'wake', j1: 'job', j2: 'job', r1: 'restart', m1: 'meeting' };
for (const [label, viewport, theme] of [['desktop', { width: 1300, height: 1300 }, 'obsidian'], ['phone', { width: 390, height: 1700 }, 'obsidian'], ['phone-classic', { width: 390, height: 1700 }, 'classic'], ['desktop-classic', { width: 1300, height: 1300 }, 'classic']]) {
	const touch = label.startsWith('phone');
	const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/s/${A}`);
	await page.waitForSelector('#log .sysmsg', { timeout: 8000 });
	if (theme === 'classic') await page.evaluate(() => { document.documentElement.dataset.theme = 'classic'; document.documentElement.classList.remove('shine'); });
	await page.waitForTimeout(400);
	const r = await page.evaluate(() => {
		const rows = [...document.querySelectorAll('#log .sysmsg')].map((el) => {
			const d = el.querySelector('details'), body = el.querySelector('.smbody'), sum = el.querySelector('summary');
			const cs = getComputedStyle(d), box = sum.getBoundingClientRect(), log = document.querySelector('#log').getBoundingClientRect();
			return { uuid: el.dataset.uuid || null, src: el.dataset.src, label: el.querySelector('.smlab')?.textContent.trim(), line: el.querySelector('.smline')?.textContent.trim(),
				link: el.querySelector('.smline a.smchat')?.dataset.route || null, st: el.querySelector('.smline .smst')?.className || null, open: d.open, bodyShown: body.checkVisibility(),
				radius: cs.borderTopLeftRadius, border: cs.borderTopStyle, h: Math.round(box.height), w: Math.round(box.width), logW: Math.round(log.width), ico: Boolean(el.querySelector('.smico svg')),
				oneLine: getComputedStyle(el.querySelector('.smline')).whiteSpace === 'nowrap' };
		});
		const users = [...document.querySelectorAll('#log .user')].map((u) => ({ uuid: u.dataset.uuid, peer: u.classList.contains('fromchat'), who: u.querySelector('.who b')?.textContent || null, nf: u.querySelector('.who .smnf')?.textContent || null, text: u.querySelector('.bubble')?.innerText.trim() }));
		return { rows, users };
	});
	const by = Object.fromEntries(r.rows.filter((x) => x.uuid).map((x) => [x.uuid, x]));
	const fol = r.rows.find((x) => x.src === 'follow');
	check(`${label}: eight build rows (7 messages + 1 follow update)`, r.rows.length === 8, JSON.stringify(r.rows.map((x) => x.src)));
	check(`${label}: each kind drawn as its kind`, Object.entries(KINDS).every(([u, k]) => by[u]?.src === k), JSON.stringify(Object.keys(by)));
	check(`${label}: every row says "not from Ben" with its label and icon`, r.rows.every((x) => /· not from Ben$/.test(x.label) && x.ico), JSON.stringify(r.rows.map((x) => x.label)));
	check(`${label}: labels`, by.s1.label.startsWith('Build update') && by.w1.label.startsWith('Wake-up') && by.j1.label.startsWith('Scheduled job') && by.r1.label.startsWith('Build restarted') && by.m1.label.startsWith('Meeting ended') && fol.label.startsWith('Build update'));
	check(`${label}: none of them is a message of his`, !r.users.some((u) => /Status update|Wake-up|Scheduled job|build restarted|meeting has ended/i.test(u.text || '')) && r.users.every((u) => !KINDS[u.uuid]), JSON.stringify(r.users.map((u) => u.uuid)));
	check(`${label}: tagged status update: the chat (linked, its current title), finished, +1 more`, by.s1.line === 'Fix the sidebar orderfinished+1 more' && by.s1.link === '#/s/' + B && /\bok\b/.test(by.s1.st), JSON.stringify(by.s1));
	check(`${label}: older status update found its chat by title, failed in red`, by.s2.link === '#/s/' + B && /failed/.test(by.s2.line) && /\bbad\b/.test(by.s2.st), JSON.stringify(by.s2));
	check(`${label}: wake-up line is its reason, job line its name`, by.w1.line === 'the 30 min you set have passed' && by.j1.line === 'nightly-report' && by.j2.line === 'backup-check', JSON.stringify([by.w1.line, by.j1.line, by.j2.line]));
	check(`${label}: follow update: the chat linked and finished`, fol.link === '#/s/' + B && /finished/.test(fol.line), JSON.stringify(fol));
	check(`${label}: folded by default, full text hidden`, r.rows.every((x) => !x.open && !x.bodyShown));
	check(`${label}: compact: 8 px corners, dashed, one-line summary, at least 44 px to tap, the transcript's width`, r.rows.every((x) => x.radius === '8px' && x.border === 'dashed' && x.oneLine && x.h >= 44 && x.h <= 64 && x.w >= Math.min(x.logW, 760) * 0.9 && x.w <= 762), JSON.stringify(r.rows.map((x) => [x.radius, x.border, x.h, x.w, x.logW])));
	const q = r.users.find((u) => u.uuid === 'q1'), c = r.users.find((u) => u.uuid === 'c1');
	check(`${label}: his quick thought stays his message, his words only (the wrapper hidden since 2026-12-13, public/js/injected.js quickThought)`, q && !q.peer && !q.nf && q.text === 'remember the dentist', JSON.stringify(q));
	check(`${label}: another chat's message without a header is a peer card, not his`, c && c.peer && c.who === 'From another chat' && c.nf === '· not from Ben', JSON.stringify(c));
	await page.screenshot({ path: `${SHOTS}/${label}.png`, fullPage: true });
	// open: tap on the phone, click on the desktop; then Enter on the focused row folds it again (keyboard)
	const sel = '#log .sysmsg[data-uuid="s1"] summary .smlab';
	if (touch) await page.tap(sel); else await page.click(sel);
	const opened = await page.evaluate(() => { const el = document.querySelector('#log .sysmsg[data-uuid="s1"]'); return { open: el.querySelector('details').open, text: el.querySelector('.smbody').innerText }; });
	check(`${label}: ${touch ? 'a tap' : 'a click'} opens the full text: each chat, its state and what it said; not Claude's instruction`, opened.open && /Merged and deployed: sidebar-order/.test(opened.text) && /Order cables/.test(opened.text) && /waiting for you/.test(opened.text) && !/Tell Ben/.test(opened.text), JSON.stringify(opened));
	await page.locator('#log .sysmsg[data-uuid="s1"]').screenshot({ path: `${SHOTS}/${label}-open.png` });
	if (touch) await page.tap('#log .sysmsg[data-uuid="w1"] summary .smlab'); else await page.click('#log .sysmsg[data-uuid="w1"] summary .smlab');
	check(`${label}: an opened wake-up shows its message`, await page.evaluate(() => /Check the perf run/.test(document.querySelector('#log .sysmsg[data-uuid="w1"] .smbody').innerText) && document.querySelector('#log .sysmsg[data-uuid="w1"] .smbody').checkVisibility()));
	await page.focus('#log .sysmsg[data-uuid="s1"] summary'); await page.keyboard.press('Enter');
	check(`${label}: Enter on the focused row folds it`, await page.evaluate(() => !document.querySelector('#log .sysmsg[data-uuid="s1"] details').open));
	await page.keyboard.press('Space');
	check(`${label}: Space opens it again`, await page.evaluate(() => document.querySelector('#log .sysmsg[data-uuid="s1"] details').open));
	// the chat link opens that chat in place, and does not fold the row on the way
	await page.evaluate(() => { window.__noReload = true; document.querySelector('#log .sysmsg[data-uuid="s2"] details').open = false; });
	if (touch) await page.tap('#log .sysmsg[data-uuid="s2"] a.smchat'); else await page.click('#log .sysmsg[data-uuid="s2"] a.smchat');
	const went = await page.waitForFunction((w) => location.hash === '#/s/' + w, B, { timeout: 4000 }).then(() => true, () => false);
	check(`${label}: the chat link opens that chat, in place`, went && await page.evaluate(() => window.__noReload === true), page.url());
	await ctx.close();
}
check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
end(failed ? 1 : 0);
