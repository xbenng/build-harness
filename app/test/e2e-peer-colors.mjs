// node test/e2e-peer-colors.mjs [port] — who wrote each message (Ben, 2026-11-19; picked on docs/prototypes/peer-colors.html):
// his own messages keep HIS accent (not the open chat's colour), a message another build chat sent (send_message,
// send_message_with_reply, a background reply) shows the sender's mark and title instead of its raw header line, in a dashed
// panel in the SENDER's identicon colour, and Claude's replies carry a thin rail in the open chat's colour. Scripted backend
// (real public/ files, fake API, as in e2e-applinks.mjs). VENDOR_MODULES=~/.local/opt/build/app/node_modules when the NAS copy lacks them.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS || '/tmp/e2e-peer-colors';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '11111111-2222-4333-8444-bbbbbbbbbbbb', C = '11111111-2222-4333-8444-eeeeeeeeeeee';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const TITLES = { [A]: 'Fix the deploy timer', [B]: 'Agent viz captions' };
const status = (id) => ({ id, cwd: '/tmp/peer', epoch: 'ep-' + id, awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: TITLES[id] });
const events = {
	[A]: [
		{ t: 'user', uuid: 'u1', text: 'The delayed deploy sometimes fires twice.' },
		{ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Two units were scheduled **4 s** apart.' }] },
		{ t: 'user', uuid: 'u2', text: `[Message sent from another build chat ${B} via build tools]\nHeads up: I am about to deploy. Is your fix in?` },
		{ t: 'user', uuid: 'u3', text: `[Message sent from another build chat ${B} via build tools; ask abcdefghij. Your reply to it is returned to that chat, so answer it in full in your reply.]\nWhat branch are you on?` },
		{ t: 'user', uuid: 'u4', text: `[Background reply from build chat "Board: reuse chats" ${C} to the message you sent it with send_message_with_reply (ask id abcdefghij). status: replied]\nTests: **214** passed.\n\n| Suite | Result |\n|---|---|\n| unit | ok |\n\n- first\n- second\n\n\`\`\`sh\nnpm test\n\`\`\`` },
		{ t: 'user', uuid: 'u5', text: `[Background reply from build chat ${C} to the message you sent it with send_message_with_reply (ask id abcdefghik). status: failed]\nIt did not finish: the turn failed.` },
		{ t: 'user', uuid: 'u5b', text: `[Background reply from build chat ${C} to the message you sent it with send_message_with_reply (ask id abcdefghim). status: unknown]\nbuild can no longer find that message.` },
		// a reply whose chat narrated while it worked (lib/bgreply.mjs): the card shows the final answer, the narration folded (Ben, 2026-11-30)
		{ t: 'user', uuid: 'u4n', text: `[Background reply from build chat "Swipe send" ${C} to the message you sent it with send_message_with_reply (ask id abcdefghin). status: replied]\n[What it wrote while it worked, before its final answer (137 characters):]\nI'll start from the newest master.\n\nIt splits at\n[Its final answer:]\nwhen quoted.\n\nFixing it so the flick also has to be mostly vertical.\n[Its final answer:]\nThe flick now sends at **16 px**.\n\nMerged: swipe into master` },
		{ t: 'user', uuid: 'u6', text: '[Message sent from another build chat without an id] looks like a header but is **mine**' },
		{ t: 'user', uuid: 'u7', text: '[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Check the Pi" (Home): done. Its reply began: Merged: no repository\n[Tell Ben briefly in plain spoken sentences (one or two), unless he is mid-sentence on something else, in which case work it in after answering him. Do not start any work because of this note.]' },
		{ t: 'peer', from: 'side-task', text: 'The other chat is done.' }, // drawn as .peer, not .user
		{ t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'Merged.' }] },
		{ t: 'delta', kind: 'text', text: 'Still streaming this **reply**' }, // a reply still being written keeps its rail after the 70 ms redraw
	],
	[B]: [{ t: 'user', uuid: 'b1', text: 'hello from B' }, { t: 'assistant', uuid: 'b2', blocks: [{ type: 'text', text: 'hi' }] }],
};
// the identicon's colour, as js/marks.js computes it (identHash, IDENT_HUES, hslHex(hue, .72, .66))
const HUES = [4, 28, 46, 78, 140, 168, 190, 212, 238, 268, 300, 334];
const hash = (id) => { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
function hslHex(hue, S, L) { const a = S * Math.min(L, 1 - L); const f = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return `#${f(0)}${f(8)}${f(4)}`; }
const identColor = (id) => hslHex(HUES[hash(id) % HUES.length], .72, .66);
const row = (id) => ({ id, title: TITLES[id], cwd: '/tmp/peer', project: 'Peer', account: 'personal', state: 'idle', last: Date.now(), archived: false, pinned: false });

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
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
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
const { mkdirSync } = await import('node:fs'); mkdirSync(SHOTS, { recursive: true });
for (const [label, viewport] of [['desktop', { width: 1300, height: 1000 }], ['phone', { width: 390, height: 1400 }]]) {
	const ctx = await browser.newContext({ viewport, hasTouch: label === 'phone' });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/s/${A}`);
	await page.waitForSelector('#log .user.fromchat', { timeout: 8000 });
	await page.waitForTimeout(400);
	const r = await page.evaluate(({ idA, idB, idC }) => {
		const users = [...document.querySelectorAll('#log .user')];
		const css = (el, k) => el && getComputedStyle(el)[k];
		const one = (u) => ({ from: u.classList.contains('fromchat'), fromb: u.classList.contains('fromb'), text: u.querySelector('.bubble')?.textContent.trim(), who: u.querySelector('.who b')?.textContent || null,
			what: u.querySelector('.who small')?.textContent || null, open: u.querySelector('.who .pi')?.dataset.route || null, openT: u.querySelector('.who .pt')?.dataset.route || null, oldLink: Boolean(u.querySelector('.who .open')) || /Open chat/.test(u.querySelector('.who')?.textContent || ''), piBox: (() => { const b = u.querySelector('.who .pi')?.getBoundingClientRect(); return b ? Math.round(Math.min(b.width, b.height)) : 0; })(), pc: u.style.getPropertyValue('--pc'),
			border: css(u.querySelector('.bubble'), 'borderTopStyle'), md: ['strong', 'table td', 'ul li', 'pre code'].filter((s) => u.querySelector('.bubble ' + s)).join(','), ws: css(u.querySelector('.bubble'), 'whiteSpace'), left: css(u.querySelector('.bubble'), 'borderLeftColor'),
			final: u.querySelector('.bubble > .prose')?.innerText.trim() ?? null, fold: u.querySelector('.bubble details.peerearly') ? (u.querySelector('.bubble details.peerearly').open ? 'open' : 'closed') : null,
			foldSum: u.querySelector('.bubble details.peerearly > summary')?.textContent || null, foldVisible: u.querySelector('.bubble details.peerearly .prose') ? u.querySelector('.bubble details.peerearly .prose').checkVisibility() : null,
			seen: u.querySelector('.bubble')?.innerText.trim() ?? null });

		const probe = (c) => { const d = document.createElement('div'); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; };
		const root = getComputedStyle(document.documentElement);
		const replies = [...document.querySelectorAll('#log .prose.reply')];
		return { users: users.map(one), sys: document.querySelectorAll('#log .sysmsg[data-src="status"]').length, base: probe(root.getPropertyValue('--accent-base').trim()), accent: root.getPropertyValue('--accent').trim(),
			idA, idB, idC,
			live: document.querySelectorAll('#log .prose.live.reply').length, replies: replies.map((p) => ({ w: css(p, 'borderLeftWidth'), c: css(p, 'borderLeftColor') })) };
	}, { idA: identColor(A), idB: identColor(B), idC: identColor(C) });
	const [u1, u2, u3, u4, u5, u5b, u4n, u6] = r.users;
	check(`${label}: eight user messages drawn (build's status update is not one of them: e2e-not-from-ben)`, r.users.length === 8, String(r.users.length));
	check(`${label}: a narrated reply shows only its final answer, the narration folded under it`, u4n.from && u4n.what === 'replied' && u4n.final === 'The flick now sends at 16 px.\n\nMerged: swipe into master' && u4n.fold === 'closed' && /^What it wrote while it worked/.test(u4n.foldSum) && u4n.foldVisible === false && !/\[Its final answer|\[What it wrote|start from the newest master/.test(u4n.seen), JSON.stringify(u4n));
	check(`${label}: (the test's two senders have different colours)`, r.idB !== r.idC && r.idB !== r.idA);
	check(`${label}: the open chat's accent is its identicon colour`, r.accent.toLowerCase() === r.idA.toLowerCase(), `${r.accent} vs ${r.idA}`);
	check(`${label}: his own message keeps HIS accent, not the chat's`, !u1.from && u1.left === r.base, `${u1.left} vs ${r.base}`);
	check(`${label}: send_message from B: header gone, B named, B's colour, dashed`, u2.from && u2.text === 'Heads up: I am about to deploy. Is your fix in?' && u2.who === TITLES[B] && u2.what === 'sent a message' && u2.pc === r.idB && u2.border === 'dashed' && u2.open === '#/s/' + B, JSON.stringify(u2));
	check(`${label}: identicon and title both link to the sender's chat, no separate Open chat link`, u2.open === '#/s/' + B && u2.openT === '#/s/' + B && u3.open === '#/s/' + B && u4.open === '#/s/' + C && u4.openT === '#/s/' + C && u5.openT === '#/s/' + C && r.users.every((u) => !u.oldLink), JSON.stringify([u2, u4].map((u) => [u.open, u.openT, u.oldLink])));
	check(`${label}: the identicon's tap area is at least 28 px`, u2.piBox >= 28, String(u2.piBox));
	check(`${label}: send_message_with_reply from B is the same`, u3.from && u3.text === 'What branch are you on?' && u3.who === TITLES[B], JSON.stringify(u3));
	check(`${label}: background reply from a chat not in the list: title from its header`, u4.from && u4.who === 'Board: reuse chats' && u4.what === 'replied' && u4.pc === r.idC && u4.text.startsWith('Tests: 214 passed.'), JSON.stringify(u4));
	check(`${label}: a peer reply is Markdown like Claude's replies: bold, table, list, code block`, u4.md === 'strong,table td,ul li,pre code' && u4.ws === 'normal' && !/\*\*|\|---/.test(u4.text), JSON.stringify(u4));
	check(`${label}: his own messages stay plain text`, !u6.md && u6.text.includes('**mine**'), JSON.stringify(u6));
	check(`${label}: a failed background reply says so, untitled falls back`, u5.from && u5.who === 'Another chat' && /did not finish/.test(u5.what), JSON.stringify(u5));
	check(`${label}: a reply build lost track of is not called a failure`, u5b.from && u5b.what === 'about its reply', JSON.stringify(u5b));
	check(`${label}: a header with no chat id stays an ordinary message`, !u6.from && u6.text.startsWith('[Message sent'), JSON.stringify(u6));
	check(`${label}: a status update from build is build's row, not a message of his`, r.sys === 1 && !r.users.some((u) => /Status update from build/.test(u.text || '')), String(r.sys));
	check(`${label}: his own messages are not taken for status updates`, !u1.fromb && !u6.fromb);
	check(`${label}: Claude's replies have a 2 px rail, the streaming one too`, r.replies.length === 3 && r.live === 1 && r.replies.every((x) => x.w === '2px'), JSON.stringify(r.replies));
	// every row sits in the centred column (.log > *): a margin shorthand on a row's own class would undo its auto side margins
	const col = await page.evaluate(() => { const box = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right) }; }; return { peer: box('#log > .peer'), user: box('#log > .user'), log: box('#log') }; });
	check(`${label}: a "From chat" row lines up with the column`, col.peer.l === col.user.l && (label === 'phone' || col.peer.l - col.log.l > 40), JSON.stringify(col));
	await page.screenshot({ path: `${SHOTS}/${label}.png`, fullPage: label === 'phone' });
	await page.click('#log details.peerearly > summary');
	check(`${label}: tapping the fold shows the narration`, await page.evaluate(() => document.querySelector('#log details.peerearly .prose')?.checkVisibility() && /start from the newest master/.test(document.querySelector('#log details.peerearly').innerText)));
	await page.locator('#log details.peerearly').screenshot({ path: `${SHOTS}/${label}-fold-open.png` }).catch(() => {});
	// each link opens the right chat, in place (no reload): identicon and title of B's message, identicon and title of C's reply.
	// The phone taps (touch events), the desktop clicks.
	const hit = (sel) => label === 'phone' ? page.tap(sel) : page.click(sel);
	for (const [n, sel, want, name] of [[2, '.pi', B, 'B identicon'], [2, '.pt', B, 'B title'], [4, '.pi', C, 'C identicon'], [4, '.pt', C, 'C title']]) {
		if (!(await page.evaluate((A) => location.hash === '#/s/' + A, A))) { await page.evaluate((A) => { location.hash = '#/s/' + A; }, A); }
		await page.waitForSelector(`#log .user[data-uuid="u${n}"] .who ${sel}`, { timeout: 8000 });
		await page.evaluate(() => { window.__noReload = true; });
		await hit(`#log .user[data-uuid="u${n}"] .who ${sel}`);
		const ok = await page.waitForFunction((w) => location.hash === '#/s/' + w, want, { timeout: 4000 }).then(() => true, () => false);
		const inPlace = await page.evaluate(() => window.__noReload === true);
		check(`${label}: ${name} opens that chat, in place`, ok && inPlace, `${page.url()} inPlace=${inPlace}`);
	}
	await ctx.close();
}
check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
