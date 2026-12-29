// node test/e2e-card-drafts.mjs — partly answered question cards keep their picks and notes (Ben, 2026-12-03, task board: "the partial
// answers are lost when he comes back … keep their selections and typed notes per card, across chat switches, reloads, and the phone app,
// until he submits or the card is withdrawn. Same for the secret form fields … never save secret values anywhere but the form's own field").
// A SCRIPTED backend (like e2e-questions.mjs): the real public/ files, two chats, and a /api/prefs that runs the real lib/card-drafts.mjs
// and sends each change to the other pages on /api/feed. Desktop and phone are separate browser contexts (two devices: no shared storage).
//   1. desktop: pick, type and add notes on a 3-question card, leave one unanswered; the draft reaches the server
//   2. switch to the other chat and back: everything is as he left it, on the question he was on
//   3. reload: the same
//   4. the phone (another device) opens the chat: the same, from the server
//   5. the phone answers the last question while the desktop is typing in the card: its picks follow live, the box being typed in is kept
//   6. Send: the answers are all there, the draft is cleared on the server and on the phone
//   7. a card settled while away (its answer in the history) drops its draft
//   8. secret form: typed text survives a chat switch, is in no request, no storage, no prefs; a reload starts empty; Cancel empties it
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';
import { cardDraftPut } from '../lib/card-drafts.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const A = '11111111-2222-4333-8444-555555555555', B = '66666666-7777-4888-9999-000000000000';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const until = async (f, t = 4000) => { const d = Date.now() + t; for (;;) { const v = await f(); if (v || Date.now() > d) return v; await sleep(60); } };

const SECRET = 'hunter2-Zq9-not-a-real-key';
const status = (id) => ({ id, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: id === A ? 'Chat A' : 'Chat B', since: null, activity: null });
const Q = (question, header, labels, multiSelect = false) => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: `About ${label}.` })) });
const QS = [Q('Which database?', 'Database', ['Postgres', 'SQLite', 'MySQL']), Q('Which features?', 'Features', ['Auth', 'Search', 'Export'], true), Q('Deploy where?', 'Hosting', ['Server', 'Pi', 'Cloud'])];
let seq = 0; const H = (ev) => ({ ...ev, seq: ++seq });
const hist = {
	[A]: [H({ t: 'user', uuid: 'u1', text: 'set it up' }), H({ t: 'question', reqId: 'q1', async: true, questions: QS })],
	[B]: [H({ t: 'user', uuid: 'u2', text: 'the key' }), H({ t: 'secret', reqId: 's1', label: 'Test API key', path: '/tmp/never-written', state: 'open' })],
};
const subs = { [A]: new Set(), [B]: new Set() }, feeds = new Set();
const P = { drafts: {}, accent: null }; const bodies = []; const responses = []; const secrets = [];
const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	const read = (f) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push(b); f(b ? JSON.parse(b) : {}); }); };
	const m = /^\/api\/sessions\/([0-9a-f-]{36})(\/.*)?$/.exec(p); const sid = m?.[1], rest = m?.[2] || '';
	if (sid && rest === '/events') {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(sid), partial: null, project: 'Render', models: [] })}\n\n`);
		for (const ev of hist[sid] || []) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
		res.write('data: {"t":"caughtup"}\n\n');
		subs[sid]?.add(res); req.on('close', () => subs[sid]?.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); feeds.add(res); req.on('close', () => feeds.delete(res)); return; }
	if (p === '/api/prefs' && req.method === 'PUT') return read((b) => { const at = Date.now(), ev = { t: 'prefs', tab: b.tab || '' }; try { cardDraftPut(P, b, ev, at); } catch (e) { return json(e.status || 500, { error: e.message }); } if (b.draft) { P.drafts[b.draft.id] = { text: b.draft.text, at }; ev.draft = { ...b.draft, at }; } for (const f of feeds) f.write(`data: ${JSON.stringify(ev)}\n\n`); json(200, { ok: true, at: ev.card?.at || at }); });
	if (p === '/api/prefs') return json(200, P);
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (sid && !rest && req.method === 'GET') return json(200, { status: status(sid) });
	if (sid && rest === '/older') return json(200, { events: [], older: 0 });
	if (sid && rest === '/respond') return read((b) => { responses.push(b); json(200, {}); });
	if (sid && rest === '/secret') return read((b) => { secrets.push(b); json(200, {}); });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(Number(process.argv[2]) || 0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const KEY = `${A}:q1`;

const browser = await launch();
const desk = await (await ctx(browser, 'desktop')).newPage();
const phone = await (await ctx(browser, 'phone')).newPage();
const errors = [];
for (const pg of [desk, phone]) pg.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
// both devices keep window focus, as a Mac and a phone each do (headless Chromium otherwise gives it to one page at a time)
for (const pg of [desk, phone]) await (await pg.context().newCDPSession(pg)).send('Emulation.setFocusEmulationEnabled', { enabled: true });
const card = (pg) => pg.locator('.qdock .card.qcard').last();
const open = async (pg, sid) => { await pg.evaluate((s) => { location.hash = `#/s/${s}`; }, sid); await until(() => subs[sid].size && pg.locator(sid === A ? '.qdock .qcard .qblock' : '.scard .sfield').count()); await sleep(400); };
// what a card shows: picks per question, Something else, notes, the note to all, the counter
const shown = (pg) => card(pg).evaluate((c) => ({
	on: [...c.querySelectorAll('.qblock')].map((b) => [...b.querySelectorAll('.qopt.on')].map((o) => o.dataset.l).join('+')).join('|'),
	other: [...c.querySelectorAll('.qblock input.qother')].map((i) => i.value).join('|'),
	notes: [...c.querySelectorAll('.qblock .qnote')].map((t) => (t.hidden ? '-' : t.value)).join('|'),
	all: c.querySelector('.qoverall')?.hidden ? '-' : c.querySelector('.qoverall')?.value,
	count: c.querySelector('.qcount')?.textContent || '', done: [...c.querySelectorAll('.qdot.done')].length,
}));
const expect1 = { on: 'Postgres|Auth+Export|', other: '||', notes: '-|only for admins|-', all: 'ship it friday', done: 2 };
const same = (s, e) => Object.entries(e).every(([k, v]) => s[k] === v);
try {
	/* 1. desktop answers part of the card */
	await desk.goto(`${BASE}/#/s/${A}`); await until(() => subs[A].size); await until(() => card(desk).count()); await sleep(500);
	const blk = (i) => card(desk).locator('.qblock').nth(i);
	await blk(0).locator('.qopt', { hasText: 'Postgres' }).click(); await sleep(500); // slides on to question 2
	await blk(1).locator('.qopt', { hasText: 'Auth' }).click(); await blk(1).locator('.qopt', { hasText: 'Export' }).click();
	await blk(1).locator('.linkish', { hasText: 'Add a note' }).click(); await blk(1).locator('.qnote').fill('only for admins');
	await card(desk).locator('.qfoot .linkish', { hasText: 'Add a note to all' }).click(); await card(desk).locator('.qoverall').fill('ship it friday');
	let s = await shown(desk);
	check('desktop: picks, a note and the note to all are on the card, question 2 on screen', same(s, expect1) && s.count === '2 / 3', JSON.stringify(s));
	const onServer = await until(() => P.cards?.[KEY]?.v?.all === 'ship it friday' && P.cards[KEY].v);
	check('the draft reaches the server (prefs cards) within a couple of seconds', onServer && onServer.q[0].s.join() === 'Postgres' && onServer.q[1].s.join() === 'Auth,Export' && onServer.q[1].n === 'only for admins' && onServer.cur === 1, JSON.stringify(onServer));
	check('the draft is in this browser\'s localStorage too', await desk.evaluate((k) => !!localStorage.getItem(`qdraft:${k}`), KEY));

	/* 2. chat switch and back */
	await open(desk, B); await open(desk, A);
	s = await shown(desk);
	check('after switching chats and back, the card is as he left it, on question 2', same(s, expect1) && s.count === '2 / 3', JSON.stringify(s));
	const onQ2 = await card(desk).evaluate((c) => { const t = c.querySelector('.qtrack'), b = c.querySelectorAll('.qblock'); return Math.abs(t.scrollLeft - (b[1].offsetLeft - b[0].offsetLeft)) < 4 && !b[1].inert && b[0].inert; });
	check('…and the carousel shows question 2 (scrolled there, the others inert)', onQ2);

	/* 3. reload */
	await desk.reload(); await until(() => subs[A].size && card(desk).count()); await sleep(700);
	s = await shown(desk);
	check('after a reload, the same', same(s, expect1) && s.count === '2 / 3', JSON.stringify(s));

	/* 4. the phone, another device */
	await phone.goto(`${BASE}/#/s/${A}`); await until(() => card(phone).count()); await sleep(800);
	s = await shown(phone);
	check('phone (no shared storage): the same picks and notes, from the server', same(s, expect1) && s.count === '2 / 3', JSON.stringify(s));

	/* 5. phone answers the last question; the desktop follows live */
	// the desktop has the card focused (as it does whenever a card appears there) and is typing in the note to all
	await desk.bringToFront(); await card(desk).locator('.qoverall').focus(); await card(desk).locator('.qoverall').pressSequentially(' and', { delay: 20 });
	check('the desktop card has the focus, in the note to all', await desk.evaluate(() => document.activeElement?.classList.contains('qoverall')));
	await card(phone).locator('.qarrow[aria-label="Next question"]').click(); await sleep(500);
	await card(phone).locator('.qblock').nth(2).locator('.qopt', { hasText: 'Pi' }).click();
	const live = await until(async () => (await shown(desk)).on === 'Postgres|Auth+Export|Pi', 5000);
	s = await shown(desk);
	check('the desktop card takes the phone\'s pick live (feed) while focused, without moving its carousel', live && s.count === '2 / 3', JSON.stringify(s));
	check('…and the box he is typing in keeps what he typed', s.all === 'ship it friday and', s.all);
	await until(() => P.cards[KEY]?.v?.all === 'ship it friday and');
	check('the merged card (phone\'s pick + desktop\'s typing) is what the server holds', P.cards[KEY]?.v?.q[2].s.join() === 'Pi' && P.cards[KEY].v.all === 'ship it friday and', JSON.stringify(P.cards[KEY]?.v));
	await desk.evaluate(() => document.activeElement?.blur());
	await sleep(1500); const quiet0 = bodies.length; await sleep(2500);
	check('…and then both devices go quiet (no pushes back and forth)', !bodies.slice(quiet0).some((b) => b.includes('"card"')), bodies.slice(quiet0).join(' ').slice(0, 300));
	// 5b. both type in the SAME box at once (the review's case): no ping-pong, and nothing is stuck pushing
	await card(phone).locator('.qarrow[aria-label="Previous question"]').click(); await sleep(500);
	const dn = card(desk).locator('.qblock').nth(1).locator('.qnote'), pn = card(phone).locator('.qblock').nth(1).locator('.qnote');
	await dn.focus(); await pn.focus();
	await Promise.all([dn.pressSequentially(' xx', { delay: 120 }), pn.pressSequentially(' yy', { delay: 120 })]);
	await sleep(2500); const q1 = bodies.length; await sleep(3000);
	check('both typing in the same note: the pushes stop (no ping-pong)', !bodies.slice(q1).some((b) => b.includes('"card"')), `${bodies.length - q1} pushes in 3 s`);
	await desk.evaluate(() => document.activeElement?.blur()); await phone.evaluate(() => document.activeElement?.blur());
	const agree = await until(async () => { const d = await dn.inputValue(), p = await pn.inputValue(); return d === p && P.cards[KEY]?.v?.q[1].n === d && d; }, 4000);
	check('…once both leave the box, the two devices and the server agree on one text', !!agree, `${await dn.inputValue()} / ${await pn.inputValue()} / ${P.cards[KEY]?.v?.q[1].n}`);

	/* 6. Send on the desktop */
	const sendBtn = card(desk).locator('.qsend');
	check('Send is enabled once all three have an answer', await sendBtn.isEnabled());
	await sendBtn.click();
	const r = await until(() => responses.at(-1));
	check('the answers sent are all of them, with both notes', r && r.answers['Which database?'] === 'Postgres' && r.answers['Which features?'] === 'Auth, Export' && r.answers['Deploy where?'] === 'Pi' && /^only for admins/.test(r.notes['Which features?']) && r.note === 'ship it friday and', JSON.stringify(r));
	check('sending clears the draft on the server (a tombstone)', await until(() => P.cards[KEY] && P.cards[KEY].v === null), JSON.stringify(P.cards[KEY]));
	check('…in the desktop\'s storage', await until(() => desk.evaluate((k) => !localStorage.getItem(`qdraft:${k}`), KEY)));
	check('…and in the phone\'s (through the feed)', await until(() => phone.evaluate((k) => !localStorage.getItem(`qdraft:${k}`), KEY)));
	for (const res of subs[A]) res.write(`id: ${++seq}\ndata: ${JSON.stringify({ t: 'resolved', reqId: 'q1', answers: r.answers, notes: r.notes, seq })}\n\n`);
	check('the card folds to its record', await until(async () => (await desk.locator('.qdock .qcard').count()) === 0 && (await desk.locator('.qdone').count()) === 1));

	/* 7. a card answered elsewhere: a stale draft goes when the card is drawn folded */
	hist[A].push(H({ t: 'resolved', reqId: 'q1', answers: r.answers, seq: 0 }));
	await desk.evaluate((k) => localStorage.setItem(`qdraft:${k}`, JSON.stringify({ v: { q: [{ s: ['MySQL'], o: '', n: '' }], all: '', cur: 0 }, at: 1 })), KEY);
	await desk.reload(); await until(() => subs[A].size); await sleep(900);
	check('a draft for a card already answered is dropped when the chat is drawn', await desk.evaluate((k) => !localStorage.getItem(`qdraft:${k}`), KEY) && (await desk.locator('.qdock .qcard').count()) === 0);

	/* 8. secret form: in the field only */
	const n0 = bodies.length;
	await open(desk, B);
	await desk.locator('.scard .sfield').fill(SECRET);
	await open(desk, A); await open(desk, B);
	check('secret form: what was typed survives a chat switch', (await desk.locator('.scard .sfield').inputValue()) === SECRET);
	check('…only one secret field holds it on the page (the old drawing was emptied)', await desk.evaluate((v) => [...document.querySelectorAll('input, textarea')].filter((i) => i.value === v).length === 1, SECRET));
	const stores = await desk.evaluate(async (v) => { const ls = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }); let idb = ''; try { for (const d of await indexedDB.databases()) idb += d.name; } catch {} return ls.includes(v) || idb.includes(v); }, SECRET);
	check('…it is in no localStorage / sessionStorage', !stores);
	check('…it was sent in no request (prefs or anything else) and is not in prefs', !bodies.slice(n0).some((b) => b.includes(SECRET)) && !JSON.stringify(P).includes(SECRET));
	await desk.reload(); await until(() => subs[B].size && desk.locator('.scard .sfield').count()); await sleep(500);
	check('…a reload starts empty (nothing was stored)', (await desk.locator('.scard .sfield').inputValue()) === '');
	await desk.locator('.scard .sfield').fill(SECRET); await open(desk, A); await open(desk, B);
	await desk.locator('.scard .btn', { hasText: 'Save' }).click();
	check('…Save sends what was typed before the switch', (await until(() => secrets.at(-1)))?.value === SECRET);
	check('…and the field is emptied', await until(() => desk.evaluate(() => ![...document.querySelectorAll('.scard .sfield')].some((i) => i.value))));
	/* 9. a note written before the pick stays, on the device that wrote it and the other one */
	await open(desk, A); await open(phone, A);
	const QN = [Q('Ship it?', 'Ship', ['Now', 'Later'])];
	for (const [i, [pg, other, wait, which]] of [[phone, desk, 1200, 'qnote'], [phone, desk, 0, 'qnote'], [phone, desk, 1200, 'qoverall'], [phone, desk, 0, 'qoverall'], [desk, phone, 1200, 'qnote'], [desk, phone, 0, 'qoverall']].entries()) {
		const ev = H({ t: 'question', reqId: `qn${i}`, async: true, questions: QN }); hist[A].push(ev);
		for (const res of subs[A]) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
		await until(async () => (await card(pg).getAttribute('data-req')) === `qn${i}` && (await card(other).getAttribute('data-req')) === `qn${i}`); await sleep(300);
		const c = card(pg), tap = (l) => (pg === phone ? l.tap() : l.click());
		await tap(which === 'qnote' ? c.locator('.qmore .linkish') : c.locator('.qfoot .linkish', { hasText: 'Add a note' }));
		await c.locator('.' + which).pressSequentially('after the tests', { delay: 20 });
		await sleep(wait);
		await tap(c.locator('.qopt', { hasText: 'Later' }));
		await sleep(2500);
		const a = await shown(pg), b = await shown(other), want = which === 'qnote' ? { on: 'Later', notes: 'after the tests' } : { on: 'Later', all: 'after the tests' };
		check(`${pg === phone ? 'phone' : 'desktop'}, ${which === 'qnote' ? 'note' : 'note to all'}, pick ${wait ? 'a moment' : 'right'} after: the note stays here and there`, same(a, want) && same(b, want), JSON.stringify({ here: a, there: b }));
		const done = H({ t: 'resolved', reqId: `qn${i}`, answers: { 'Ship it?': 'Later' } }); hist[A].push(done);
		for (const res of subs[A]) res.write(`id: ${done.seq}\ndata: ${JSON.stringify(done)}\n\n`);
		await sleep(400);
	}
	/* 10. combinations of notes, picks, Something else, the note to all, chat switches and reloads, on either device: what the card
	   shows on both devices and what Send sends */
	const Q3 = [Q('Pick one?', 'One', ['A1', 'B1']), Q('Pick any?', 'Any', ['X', 'Y', 'Z'], true), Q('Pick last?', 'Last', ['C3', 'D3'])], Q1 = [Q('Only one?', 'Only', ['Yes', 'No'])];
	const COMBOS = [
		['single: note, then pick', Q1, [['note', 0, 'n0'], ['pick', 0, 'No']], { answers: { 'Only one?': 'No' }, notes: { 'Only one?': 'n0' } }],
		['single: pick, note, change the pick', Q1, [['pick', 0, 'Yes'], ['note', 0, 'n0'], ['pick', 0, 'No']], { answers: { 'Only one?': 'No' }, notes: { 'Only one?': 'n0' } }],
		['single: note to all, note, pick', Q1, [['all', 'every'], ['note', 0, 'n0'], ['pick', 0, 'Yes']], { answers: { 'Only one?': 'Yes' }, notes: { 'Only one?': 'n0' }, note: 'every' }],
		['single: Something else, note, then a pick: the typed text joins the note', Q1, [['other', 0, 'maybe'], ['note', 0, 'n0'], ['pick', 0, 'No']], { answers: { 'Only one?': 'No' }, notes: { 'Only one?': 'n0\nmaybe' } }],
		['single: Something else, an empty note opened, then a pick (the reported case)', Q1, [['other', 0, 'Some answer'], ['note', 0, ''], ['pick', 0, 'No']], { answers: { 'Only one?': 'No' }, notes: { 'Only one?': 'Some answer' } }],
		['single: Something else, then a pick, no note opened: it becomes the note', Q1, [['other', 0, 'Some answer'], ['pick', 0, 'Yes']], { answers: { 'Only one?': 'Yes' }, notes: { 'Only one?': 'Some answer' } }],
		['batch: Something else on 1, then a pick there (slides on), answer the rest', Q3, [['other', 0, 'typed'], ['pick', 0, 'A1'], ['pick', 1, 'Y'], ['pick', 2, 'C3']], { answers: { 'Pick one?': 'A1', 'Pick any?': 'Y', 'Pick last?': 'C3' }, notes: { 'Pick one?': 'typed' } }],
		['batch: Something else on a pick-any question stays beside its picks', Q3, [['pick', 0, 'B1'], ['pick', 1, 'X'], ['other', 1, 'W'], ['pick', 1, 'Z'], ['pick', 2, 'D3']], { answers: { 'Pick one?': 'B1', 'Pick any?': 'X, Z, W', 'Pick last?': 'D3' }, notes: {} }],
		['single: pick, then Something else replaces it, note kept', Q1, [['pick', 0, 'No'], ['note', 0, 'n0'], ['other', 0, 'maybe']], { answers: { 'Only one?': 'maybe' }, notes: { 'Only one?': 'n0' } }],
		['single: note, pick, chat switch, reload', Q1, [['note', 0, 'n0'], ['pick', 0, 'No'], ['switch'], ['reload']], { answers: { 'Only one?': 'No' }, notes: { 'Only one?': 'n0' } }],
		['batch: note on 1 then pick (slides on), answer the rest', Q3, [['note', 0, 'n1'], ['pick', 0, 'B1'], ['pick', 1, 'X'], ['pick', 1, 'Z'], ['pick', 2, 'C3']], { answers: { 'Pick one?': 'B1', 'Pick any?': 'X, Z', 'Pick last?': 'C3' }, notes: { 'Pick one?': 'n1' } }],
		['batch: notes on every question, each before its pick', Q3, [['note', 0, 'n1'], ['pick', 0, 'A1'], ['note', 1, 'n2'], ['pick', 1, 'Y'], ['note', 2, 'n3'], ['pick', 2, 'D3']], { answers: { 'Pick one?': 'A1', 'Pick any?': 'Y', 'Pick last?': 'D3' }, notes: { 'Pick one?': 'n1', 'Pick any?': 'n2', 'Pick last?': 'n3' } }],
		['batch: note to all, then picks that slide', Q3, [['all', 'about all'], ['pick', 0, 'A1'], ['pick', 1, 'X'], ['pick', 2, 'C3']], { answers: { 'Pick one?': 'A1', 'Pick any?': 'X', 'Pick last?': 'C3' }, notes: {}, note: 'about all' }],
		['batch: pick-any toggled off and on around a note', Q3, [['pick', 0, 'A1'], ['pick', 1, 'X'], ['note', 1, 'n2'], ['pick', 1, 'X'], ['pick', 1, 'Y'], ['pick', 2, 'D3']], { answers: { 'Pick one?': 'A1', 'Pick any?': 'Y', 'Pick last?': 'D3' }, notes: { 'Pick any?': 'n2' } }],
		['batch: a note on the last question first, then answer from the start, reload before Send', Q3, [['note', 2, 'n3'], ['pick', 0, 'B1'], ['pick', 1, 'Z'], ['pick', 2, 'C3'], ['reload']], { answers: { 'Pick one?': 'B1', 'Pick any?': 'Z', 'Pick last?': 'C3' }, notes: { 'Pick last?': 'n3' } }],
		['single: just a pick, no note', Q1, [['pick', 0, 'Yes']], { answers: { 'Only one?': 'Yes' }, notes: {} }],
	];
	let ci = 0;
	for (const [dev, odev] of [[phone, desk], [desk, phone]]) for (const [name, qs, steps, want] of COMBOS) {
		const id = `qc${ci++}`, ev = H({ t: 'question', reqId: id, async: true, questions: qs }); hist[A].push(ev);
		for (const res of subs[A]) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
		await until(async () => (await card(dev).getAttribute('data-req')) === id && (await card(odev).getAttribute('data-req')) === id); await sleep(300);
		const tap = (l) => (dev === phone ? l.tap() : l.click()), blk = (i) => card(dev).locator('.qblock').nth(i);
		const goQ = async (i) => { if (qs.length > 1 && (await card(dev).locator('.qcount').textContent()) !== `${i + 1} / ${qs.length}`) { await tap(card(dev).locator('.qdot').nth(i)); await sleep(500); } };
		for (const [k, a, b] of steps) {
			if (k === 'note') { await goQ(a); const nt = blk(a).locator('.qnote'); if (await nt.isHidden()) await tap(blk(a).locator('.qmore .linkish')); await nt.pressSequentially(b, { delay: 15 }); }
			else if (k === 'all') { const o = card(dev).locator('.qoverall'); if (await o.isHidden()) await tap(card(dev).locator('.qfoot .linkish', { hasText: 'Add a note' })); await o.pressSequentially(a, { delay: 15 }); }
			else if (k === 'pick') { await goQ(a); await tap(blk(a).locator('.qopt', { hasText: b })); await sleep(400); }
			else if (k === 'other') { await goQ(a); await blk(a).locator('input.qother').fill(''); await blk(a).locator('input.qother').pressSequentially(b, { delay: 15 }); }
			else if (k === 'switch') { await sleep(1000); await open(dev, B); await open(dev, A); }
			else if (k === 'reload') { await sleep(1000); await dev.reload(); await until(() => card(dev).getAttribute('data-req').then((r) => r === id).catch(() => false)); await sleep(600); }
		}
		await sleep(2000); // the push (0.8 s) and the other device's copy
		const view = (pg) => card(pg).evaluate((c) => [...c.querySelectorAll('.qblock')].map((b) => ({ on: [...b.querySelectorAll('.qopt.on')].map((o) => o.dataset.l), other: b.querySelector('input.qother')?.value || '', note: b.querySelector('.qnote')?.hidden ? null : b.querySelector('.qnote')?.value })).concat([{ all: c.querySelector('.qoverall')?.hidden ? null : c.querySelector('.qoverall')?.value }]));
		const exp = qs.map((q) => { const a = want.answers[q.question] || '', labels = q.options.map((o) => o.label), parts = a.split(', ').filter(Boolean); return { on: parts.filter((x) => labels.includes(x)), other: parts.filter((x) => !labels.includes(x)).join(', '), note: want.notes[q.question] ?? null }; }).concat([{ all: want.note ?? null }]);
		const here = await view(dev), there = await view(odev), dn = dev === phone ? 'phone' : 'desktop';
		check(`${dn}, ${name}: the card shows it`, JSON.stringify(here) === JSON.stringify(exp), JSON.stringify({ here, exp }));
		check(`${dn}, ${name}: the other device shows the same`, JSON.stringify(there) === JSON.stringify(exp), JSON.stringify(there));
		if (process.env.SMOKE_TMP && (ci === 5 || ci === 21)) await dev.screenshot({ path: `${process.env.SMOKE_TMP}/combo-${ci}.png` });
		const n0 = responses.length; await tap(card(dev).locator('.qsend')); const r = await until(() => responses.length > n0 && responses.at(-1));
		check(`${dn}, ${name}: Send sends it`, r && JSON.stringify(r.answers) === JSON.stringify(want.answers) && JSON.stringify(r.notes || {}) === JSON.stringify(want.notes) && (r.note || '') === (want.note || ''), JSON.stringify(r));
		const done = H({ t: 'resolved', reqId: id, answers: r?.answers || {}, ...(r?.notes && Object.keys(r.notes).length ? { notes: r.notes } : {}), ...(r?.note ? { note: r.note } : {}) }); hist[A].push(done);
		for (const res of subs[A]) res.write(`id: ${done.seq}\ndata: ${JSON.stringify(done)}\n\n`);
		await sleep(500);
		const rec = await dev.locator('.qdone').last().evaluate((e) => e.textContent).catch(() => ''); // folded: its body is hidden
		if (process.env.SMOKE_TMP && (ci === 5 || ci === 21)) { await dev.locator('.qdone').last().locator('.gchip').click(); await sleep(200); await dev.screenshot({ path: `${process.env.SMOKE_TMP}/combo-${ci}-done.png` }); }
		const line = await dev.locator('.qdone').last().locator('.gchip').innerText().catch(() => ''), noted = Object.keys(want.notes).length || want.note;
		check(`${dn}, ${name}: folded, the answer says whether it has a note`, /with a note/.test(line) === Boolean(noted), line);
		check(`${dn}, ${name}: the answered card shows the notes`, Object.values(want.notes).every((n) => rec.includes(`Note: ${n}`)) && (!want.note || rec.includes(want.note)), rec.replace(/\s+/g, ' ').slice(0, 200));
	}
	check('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) { failed++; console.log('FAIL (threw)', e.stack || e.message); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
await browser.close(); server.closeAllConnections?.(); server.close();
end(failed ? 1 : 0);
