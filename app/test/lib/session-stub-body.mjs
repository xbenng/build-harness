// Stubbed-page check of the open chat's session code, no server: node test/session-<kind>-stub.mjs [--record] (the two entry files set the viewport; this is their shared body)
// 2026-12-21: golden re-recorded: "status: queue, asks and a secret" renames A ('A chat' -> 'A renamed') and the header now shows the new name at once (js/session.js setStatus adopts a status title that changed); the old recording had the header keep the list's old name until a list reload. Nothing else changed.
// Covers what moves out of app.js into public/js/history.js, scroll-memory.js and session.js (app.js split, wave 3): opening a chat (hello with
// reset, then caughtup), status frames (the header chips, the model through shortModel, the mode, busy, the tab title, the queue and the
// waiting-asks chips), scrolling to the top (the older stretches, one request each), find (loadAllOlder), a stream that errors and comes back
// (backoff, the auth state asked, a hello or beat with another version marks the page stale, the lock screen), a new chat's welcome, suggestions
// (painted, expanded, edited, dismissed, cleared by a stream frame), branches (bar, inline ‹ ›, branchNav), seen, Stop, the secret chip (jumpTo to a
// form in the transcript), a chat opened while its turn runs (the step group, thinking and partial reply resume), a chat that is gone (404), a second open drawn from the
// history cache before the stream answers, prefetch (the top rows, abort when that chat is opened), scroll memory (scrolled up in A, B, back:
// the same block at the same offset; new messages while away; left at the end; a spot in an older stretch than the one drawn, dug back in by
// spDig on the way back and again after a reconnect with a rebuilt log). The DOM outline of the chat, the header texts and every request
// sent are compared with the recorded run (session-stub.golden.json). Written on the single-file app.js; --record rewrites the golden file.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { launch, ctx, check, summary, waitFor, sleep } from './browser.mjs';
import { installStub } from '../page-stub.mjs';

const GOLDEN = new URL('../session-stub.golden.json', import.meta.url).pathname;
const RECORD = process.argv.includes('--record');
// the viewports this run covers: set by the entry file (globalThis.STUB_KINDS), both when this file is run on its own
const KINDS = globalThis.STUB_KINDS || ['phone', 'desktop'];
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};
// --record of one viewport keeps the other viewport's recorded keys (one golden file, shared by both halves)
const mergeGolden = (mine) => { const prev = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {}; for (const k of Object.keys(prev)) if (KINDS.some((x) => k.startsWith(x + ':'))) delete prev[k]; return { ...prev, ...mine }; };
const uid = (n) => `11111111-2222-4333-8444-${n.toString(16).padStart(12, '0')}`;
const A = uid(0xa), B = uid(0xb), C = uid(0xc), D = uid(0xd), E = uid(0xe5), P1 = uid(0xe1), P2 = uid(0xe2), P3 = uid(0xe3), P4 = uid(0xe4);
const NAMES = { [A]: 'A', [B]: 'B', [C]: 'C', [D]: 'D', [E]: 'E', [P1]: 'P1', [P2]: 'P2', [P3]: 'P3', [P4]: 'P4' };
const norm = (s) => { for (const [k, v] of Object.entries(NAMES)) s = s.replaceAll(k, v); return s; };
const FIXED = Date.UTC(2026, 10, 27, 12, 0, 0);
const MIN = 60_000;
const EV = (id) => `/api/sessions/${id}/events`;
const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.';

// turns [from, to) of a chat: user, assistant, result; ts counts up from t0 (minutes before FIXED), seq from s0
const turns = (tag, from, to, t0, s0) => {
	const out = []; let s = s0;
	for (let i = from; i < to; i++) {
		const ts = FIXED - (t0 - (i - from) * 3) * MIN;
		out.push({ t: 'user', uuid: `${tag}u${i}`, seq: s++, ts, text: `Question ${tag}${i}: tell me more` });
		out.push({ t: 'assistant', uuid: `${tag}a${i}`, seq: s++, ts: ts + MIN, blocks: [{ type: 'text', text: `Answer ${tag}${i}. ${LOREM}\n\n${LOREM}\n\n${LOREM}` }] });
		out.push({ t: 'result', seq: s++, ts: ts + 2 * MIN });
	}
	return out;
};
const status = (id, extra = {}) => ({ id, cwd: '/tmp/sess', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: NAMES[id] + ' chat', since: null, activity: null, follows: [], account: 'personal', ...extra });
const row = (id, title, last, extra = {}) => ({ id, cwd: '/tmp/sess', account: 'personal', project: 'sess', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '', ...extra });
const MODELS = [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus', resolvedModel: 'claude-opus-4-5-20251101' }, { value: 'claude-haiku-4-5-20251001', name: 'Haiku' }]; // the rows GET /api/models gives (name, as lib/chat.mjs maps them)
const HELLO = (id, extra = {}) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(id), partial: null, project: 'sess', models: MODELS, ...extra });

// chats: A has two older stretches (before=100, before=50), D the same for find; B is short; C is new
const A_NEW = turns('a', 12, 26, 90, 101), A_P1 = turns('a', 6, 12, 140, 51), A_P0 = turns('a', 0, 6, 180, 1);
const D_NEW = turns('d', 6, 12, 80, 101), D_P1 = turns('d', 3, 6, 100, 51), D_P0 = turns('d', 0, 3, 120, 1);
const B_HIST = turns('b', 0, 10, 60, 1);
const B_MORE = turns('b', 10, 14, 20, 31); // new messages while away
const OLDER = { [A]: { 100: { events: A_P1, older: 50 }, 50: { events: A_P0, older: 0 } }, [D]: { 100: { events: D_P1, older: 50 }, 50: { events: D_P0, older: 0 } } };
const streamOf = (id, evs, extra = {}) => [HELLO(id, extra), ...evs, { t: 'caughtup' }];
const SUGG = [{ id: 's1', name: 'Pat', at: FIXED - 5 * MIN, text: 'short suggestion' }, { id: 's2', name: 'Lee', at: FIXED - 4 * MIN, text: Array.from({ length: 9 }, (_, i) => `line ${i}`).join('\n') }];
const BRANCHES = { here: A, points: [{ uuid: 'au13', k: 3, members: [{ id: A, title: 'A chat' }, { id: B, title: 'B chat' }] }] };

// what the page serialises: one line per top-level block of the transcript (tag, classes, first words), and the header texts
const OUTLINE = (sel) => [...document.querySelector(sel).children].map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].filter((c) => c !== 'enter').join('.')}${el.dataset.at ? '@' : ''}${el.dataset.uuid ? '#' + el.dataset.uuid : ''} ${(el.textContent || '').replace(/\s+/g, ' ').replace(/\b\d+h \d{2}m\b|\b\d+m \d{2}s\b|\b\d+s\b/g, '#').trim().slice(0, 36)}`);
const HEAD = () => {
	const t = (id) => (document.getElementById(id)?.textContent || '').replace(/\s+/g, ' ').trim();
	return { title: t('title'), sub: t('sub'), meta: t('meta'), mchip: t('mchip'), tab: document.title, busy: document.documentElement.classList.contains('chatbusy'), send: document.getElementById('send').className, hasOlder: document.getElementById('log').classList.contains('has-older'), loading: document.getElementById('log').classList.contains('loading'), queue: [...document.getElementById('queue').children].map((c) => c.className + '|' + c.textContent.replace(/\s+/g, ' ').trim()), jump: document.getElementById('jump').className + '|' + document.getElementById('jump').hidden, suggests: document.getElementById('suggests').hidden, brbar: document.getElementById('brbar').hidden };
};
const SHEET = () => [...document.querySelectorAll('#sheet .optc, #sheet h2, #sheet .stitle')].map((e) => e.className + ':' + e.textContent.replace(/\s+/g, ' ').trim().slice(0, 50));

const browser = await launch();
try {
	for (const kind of KINDS) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' })).newPage();
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript((fixed) => {
			const Real = Date, t0 = Real.now();
			class D extends Real { constructor(...a) { if (a.length) super(...a); else super(fixed + (Real.now() - t0)); } static now() { return fixed + (Real.now() - t0); } }
			window.Date = D;
			try { localStorage.setItem('prefetch', '0'); } catch {} // the main run has no prefetch of its own (its own page below)
		}, FIXED);
		let authLocked = false;
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'A chat', FIXED), row(B, 'B chat', FIXED - 1), row(C, 'New chat', FIXED - 2), row(D, 'D chat', FIXED - 3)] },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'/api/auth/state': () => (authLocked ? { hasPasskeys: true, unlocked: false, passkeys: [] } : { hasPasskeys: false, unlocked: true, passkeys: [] }),
				[`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${B}`]: { status: status(B) }, [`/api/sessions/${C}`]: { status: status(C) }, [`/api/sessions/${D}`]: { status: status(D) },
				[`/api/sessions/${E}`]: { status: 404, body: { error: 'no such session' } }, // E's chat is gone: its stream's error ends at home
				[`/api/sessions/${A}/older`]: (r) => OLDER[A][r.url.searchParams.get('before')] || { events: [], older: 0 },
				[`/api/sessions/${D}/older`]: (r) => OLDER[D][r.url.searchParams.get('before')] || { events: [], older: 0 },
				[`/api/sessions/${B}/older`]: { events: [], older: 0 },
				[`GET /api/sessions/${A}/suggestions`]: { items: SUGG }, [`GET /api/sessions/${A}/branches`]: BRANCHES,
				'GET /api/board': { now: FIXED, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/models': { models: MODELS },
				'GET /api/share': { enabled: false, links: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [{ id: 's1', name: 'Be brief', text: 'Short.' }], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'x', segments: ['s1'], lead: 'Hi' }] },
			},
		});
		const FEED = { '/api/feed': [{ t: 'version', version: 'test' }], [EV(A)]: streamOf(A, A_NEW, { older: 100 }), [EV(B)]: streamOf(B, B_HIST), [EV(C)]: streamOf(C, []), [EV(D)]: streamOf(D, D_NEW, { older: 100 }) };
		// our own streams on top of the fake EventSource: mutable between visits (window.__feed), emitted a few ms after the open
		await page.addInitScript((feed) => {
			window.__feed = feed;
			const Base = window.EventSource;
			window.EventSource = class extends Base { constructor(u) { super(u); const k = Object.keys(window.__feed).find((x) => this.url.includes(x)); const evs = k ? window.__feed[k] : []; setTimeout(() => { for (const ev of evs) this._emit(ev); }, 5); } };
		}, FEED);
		const setFeed = (id, evs) => page.evaluate(([k, e]) => { window.__feed[k] = e; }, [EV(id), evs]);
		const push = (id, ev) => stub.push(EV(id), ev);
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET').map((c) => norm(`${c.method} ${c.path} ${c.body || ''}`.trim()));
		const gets = (from, re) => stub.calls.slice(from).filter((c) => c.method === 'GET' && re.test(c.path)).map((c) => norm(c.path.replace(/epoch=.*/, '')));
		const mark = () => stub.calls.length;
		const same = (name, value) => {
			const key = `${kind}:${name}`; got[key] = value;
			if (RECORD) return check(`recorded ${key}`, true, Array.isArray(value) ? `${value.length} lines` : '');
			const ok = JSON.stringify(value) === JSON.stringify(golden[key]);
			let detail = '';
			if (!ok && Array.isArray(value) && Array.isArray(golden[key])) { const g = golden[key]; const i = value.findIndex((l, n) => l !== g[n]); detail = `first difference at line ${i}\n   got:  ${value[i]}\n   want: ${g[i]}`; } else if (!ok) detail = `${JSON.stringify(value)}\n   != ${JSON.stringify(golden[key])}`;
			check(`${kind}: ${name} matches the recorded run`, ok, detail);
		};
		const outline = (name, sel = '#log') => page.evaluate(OUTLINE, sel).then((v) => same(name, v));
		const head = (name) => page.evaluate(HEAD).then((v) => same(name, v));
		const settle = (ms = 300) => sleep(ms);
		const open = async (id) => { await page.evaluate((i) => { location.hash = `#/s/${i}`; }, id); };
		const spot = () => page.evaluate(() => { const l = document.getElementById('log'), lt = l.getBoundingClientRect().top; for (const el of l.querySelectorAll('[data-at]')) { const r = el.getBoundingClientRect(); if (r.height && r.bottom > lt + 1) return { at: +el.dataset.at, off: Math.round(r.top - lt) }; } return null; });
		const readUp = (uuid) => page.evaluate((u) => { const l = document.getElementById('log'), el = l.querySelector(`[data-uuid="${u}"]`); l.scrollTop += el.getBoundingClientRect().top - l.getBoundingClientRect().top - 100; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); }, uuid);
		const streams = () => page.evaluate(() => window.__stubES.map((e) => e.url.replace(/^.*\/api\//, '/api/') + (e.readyState === 2 ? ' (closed)' : '')));
		const drawn = (n) => waitFor(() => page.evaluate((k) => document.querySelectorAll('#log .user').length >= k && !document.getElementById('log').classList.contains('loading'), n), { timeout: 8000 });

		// ---- opening a chat: hello with reset, the history, caughtup
		let m = mark();
		await page.goto(stub.url(`#/s/${A}`));
		await drawn(10); await settle(900);
		check(`${kind}: the history is drawn`, (await page.locator('#log .user').count()) >= 10);
		await outline('open: the transcript'); await head('open: the header');
		same('open: the requests', [...new Set(gets(m, /\/api\/(sessions\/[\w-]+\/(suggestions|branches)|models)/))].sort().concat(sent(m).filter((s) => /seen/.test(s))));
		same('open: the streams', await streams());
		same('open: scrolled to the end', await page.evaluate(() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 4; }));

		// ---- scrolling to the top: the older stretches, one request each (before=100 on the first scroll up; the lines under the reader
		// stay in place, so the second stretch, before=50, comes on the next scroll to the top)
		m = mark();
		const toTop = () => page.evaluate(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); });
		await toTop();
		await waitFor(() => page.evaluate(() => /Answer a6\./.test(document.getElementById('log').textContent)), { timeout: 8000 }); await settle(500);
		await toTop();
		await waitFor(() => page.evaluate(() => /Answer a0\./.test(document.getElementById('log').textContent)), { timeout: 8000 }); await settle(700);
		same('older: the requests', gets(m, /\/older/));
		await outline('older: the transcript'); await head('older: the header');

		// ---- status frames: the header chips, the model, the mode, busy, the tab title, the queue and the asks
		await push(A, { t: 'status', status: status(A, { state: 'running', since: Date.now(), model: 'claude-opus-4-5-20251101', chosen: 'opus', effort: 'high', mode: 'plan', context: { used: 160000, max: 200000, percent: 80 }, payer: 'spare1', payerKind: 'spare' }) }); await settle(300);
		await head('status: running on opus in plan mode');
		await push(A, { t: 'status', status: status(A, { state: 'running', since: Date.now(), mode: 'acceptEdits', context: { used: 190000, max: 200000, percent: 95 }, ultracode: true, model: 'claude-sonnet-4-5-20250929', queued: [{ id: 'q1', text: 'next one', reason: 'after' }, { id: 'q2', text: 'a held one', reason: 'held' }, { id: 'q3', text: '', reason: 'slot', images: 1 }], asks: 2, secrets: 1, title: 'A renamed' }) }); await settle(300);
		await head('status: queue, asks and a secret');
		m = mark(); await page.locator('#queue .qitem:not(.qasks)').first().locator('button').last().click(); await settle(250);
		same('status: removing a queued message', sent(m));
		await push(A, { t: 'status', status: status(A, { state: 'requires_action', mode: 'default' }) }); await settle(250);
		await head('status: waiting for him');
		await push(A, { t: 'status', status: status(A, { state: 'idle', mode: 'auto', model: 'opus' }) }); await settle(250);
		await head('status: idle in auto mode');
		await page.locator('#titlebox').click(); await settle(400);
		same('status: the chat settings sheet (modes, picked model)', await page.evaluate(SHEET));
		await page.keyboard.press('Escape'); await settle(200);

		// ---- the secret chip: the form is in the transcript, not the dock, so a tap slides to it (jumpTo) and focuses its field
		await push(A, { t: 'secret', reqId: 'sk1', label: 'Stub key', path: '/tmp/stub-key' }); await settle(300);
		await toTop(); await settle(400);
		await push(A, { t: 'status', status: status(A, { state: 'idle', mode: 'auto', model: 'opus', asks: 1, secrets: 1, askIds: ['sk1'] }) }); await settle(300);
		await page.locator('#queue .qitem.qasks').first().click(); await settle(1000);
		same('chips: the secret chip brings its form up', await page.evaluate(() => { const l = document.getElementById('log'), c = l.querySelector('.scard'), lr = l.getBoundingClientRect(), r = c?.getBoundingClientRect(); return [Boolean(c), Boolean(r) && r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1, Boolean(document.activeElement?.closest?.('.scard')), l.scrollTop > 0]; }));
		await push(A, { t: 'status', status: status(A, { state: 'idle', mode: 'auto', model: 'opus' }) }); await settle(200);

		// ---- Stop on a busy chat
		await push(A, { t: 'status', status: status(A, { state: 'running', since: Date.now() }) }); await settle(250);
		m = mark(); await page.locator('#send').click(); await settle(300);
		same('Stop posts an interrupt', sent(m));
		await push(A, { t: 'status', status: status(A, { state: 'idle' }) }); await settle(150);

		// ---- suggestions: painted, expanded, edited, dismissed, cleared
		await outline('suggestions: painted', '#suggests');
		await page.locator('#suggests .sugg').nth(1).locator('button', { hasText: 'show all' }).click(); await settle(150);
		await page.locator('#suggests .sugg').nth(1).locator('button', { hasText: 'Edit' }).click(); await settle(200);
		same('suggestions: expanded and edited', await page.evaluate(() => [...document.querySelectorAll('#suggests .sugg')].map((c) => c.className + '|' + [...c.querySelectorAll('button')].map((b) => b.textContent + (b.disabled ? '!' : '')).join(',') + '|' + (c.querySelector('textarea')?.hidden ?? 'x'))));
		m = mark(); await page.locator('#suggests .sugg').first().locator('button', { hasText: 'Dismiss' }).click(); await settle(300);
		same('suggestions: dismissed one', [sent(m), await page.evaluate(() => document.querySelectorAll('#suggests .sugg').length)]);
		await push(A, { t: 'suggest', items: [] }); await settle(200);
		same('suggestions: cleared by the stream', await page.evaluate(() => document.getElementById('suggests').hidden));
		await push(A, { t: 'suggest', items: [SUGG[0]] }); await settle(200);
		same('suggestions: one more by the stream', await page.evaluate(() => document.querySelectorAll('#suggests .sugg').length));
		await push(A, { t: 'suggest', items: [] }); await settle(100);

		// ---- branches: the bar, the inline control, branchNav
		same('branches: the bar', await page.evaluate(() => [document.getElementById('brbar').hidden, [...document.querySelectorAll('#brbar .brrow')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()), [...document.querySelectorAll('#log .brnav.inl')].map((n) => n.parentElement.dataset.uuid + '|' + n.textContent)]));

		// ---- branch navigation to B (the inline control of the message)
		await page.locator('#log .brnav.inl button').last().click({ force: true }); await settle(300);
		same('branches: › goes to the next branch', norm(await page.evaluate(() => location.hash)));
		await drawn(5); await settle(500);

		// ---- a new chat's welcome
		m = mark();
		await open(C); await waitFor(() => page.evaluate(() => !!document.querySelector('#log .welcome')), { timeout: 5000 }); await settle(400);
		await outline('welcome'); await head('welcome: the header');
		same('welcome: the requests', [...new Set(gets(m, /suggestions|branches/))].sort().concat(sent(m).filter((s) => /seen/.test(s))));

		// ---- no chat: the empty welcome
		await open(''); await settle(400);
		await outline('no chat'); await head('no chat: the header');

		// ---- a stream whose chat is gone (404): the page says so and goes home
		await open(E); await settle(500);
		await page.evaluate(() => { const es = window.__stubES.filter((e) => e.readyState !== 2 && e.url.includes('/events')).pop(); es?.onerror?.(new Event('error')); }); await settle(800);
		same('gone: the chat no longer exists', [await page.evaluate(() => document.getElementById('toast')?.textContent || ''), norm(await page.evaluate(() => location.hash))]);

		// ---- scroll memory: scrolled up in A, B, back to A: the same block at the same offset
		await open(A); await drawn(10); await settle(800);
		await readUp('au20'); await settle(500);
		const s1 = await spot(); same('memory: the spot in A', s1?.at);
		await open(B); await drawn(5); await settle(700);
		m = mark(); await open(A); await drawn(10); await settle(1400);
		const s2 = await spot();
		same('memory: the spot in A after B', s2?.at);
		check(`${kind}: back in A, the same block at the same offset`, !!s1 && !!s2 && s1.at === s2.at && Math.abs(s1.off - s2.off) <= 2, JSON.stringify([s1, s2]));
		same('memory: the requests going back', sent(m).filter((s) => /seen/.test(s)));

		// ---- a second open paints from the history cache before the stream answers
		await open(B); await drawn(5); await settle(600);
		await setFeed(A, []);
		await open(A); await settle(700);
		same('cache: A drawn before the stream answered', [await page.evaluate(() => document.querySelectorAll('#log .user').length), await page.evaluate(() => document.getElementById('log').classList.contains('loading'))]);
		await outline('cache: the transcript');
		await setFeed(A, streamOf(A, A_NEW, { older: 100 }));

		// ---- scroll memory: new messages while away, scrolled up (the spot is kept, the jump button glows)
		await open(B); await drawn(5); await settle(500);
		await readUp('bu4'); await settle(500);
		const b1 = await spot();
		await open(D); await drawn(3); await settle(600);
		await setFeed(B, streamOf(B, [...B_HIST, ...B_MORE]));
		await open(B); await drawn(5); await settle(1500);
		const b2 = await spot();
		same('memory: scrolled up, new messages came in', [b1?.at, b2?.at, await page.evaluate(() => document.getElementById('jump').className)]);
		check(`${kind}: the spot is kept while new messages came in`, !!b1 && !!b2 && b1.at === b2.at && Math.abs(b1.off - b2.off) <= 2, JSON.stringify([b1, b2]));
		// left at the end, new messages: opens at the first new block
		await setFeed(B, streamOf(B, B_HIST));
		await open(D); await drawn(3); await settle(500);
		await open(B); await drawn(5); await settle(800);
		await page.evaluate(() => { const l = document.getElementById('log'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 })); l.scrollTop = l.scrollHeight; }); await settle(400); // his own wheel first: it ends spPlace's 2.5 s hold, which would put the restored spot back
		await open(D); await drawn(3); await settle(600);
		await setFeed(B, streamOf(B, [...B_HIST, ...B_MORE]));
		await open(B); await drawn(5); await settle(1500);
		same('memory: left at the end, new messages came in', [(await spot())?.at, await page.evaluate(() => document.getElementById('jump').className), await page.evaluate(() => { const l = document.getElementById('log'); return Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) > 50; })]);
		await setFeed(B, streamOf(B, B_HIST));

		// ---- find loads every older stretch (loadAllOlder)
		await open(D); await drawn(3); await settle(900);
		same('find: before', await page.evaluate(() => [document.getElementById('log').classList.contains('has-older'), document.querySelectorAll('#log .user').length]));
		m = mark(); await page.keyboard.press('Control+f'); await settle(200);
		await waitFor(() => page.evaluate(() => !document.getElementById('log').classList.contains('has-older')), { timeout: 10000 }); await settle(500);
		same('find: the requests', gets(m, /\/older/));
		same('find: after', await page.evaluate(() => [document.getElementById('log').classList.contains('has-older'), document.querySelectorAll('#log .user').length]));
		await page.keyboard.press('Escape'); await settle(200);

		// ---- a chat opened while a turn runs: its open step group unfolds, the thinking in flight and the partial reply resume (caughtup)
		await setFeed(C, [HELLO(C, { status: status(C, { state: 'running', since: FIXED - 60_000 }), partial: { thinking: 'Weighing the two options', tokens: 42, since: FIXED - 30_000, text: 'A partial answer so far' } }),
			{ t: 'user', uuid: 'cu0', seq: 1, ts: FIXED - 2 * MIN, text: 'Question c0: run it' }, { t: 'assistant', uuid: 'ca0', seq: 2, ts: FIXED - MIN, blocks: [{ type: 'tool_use', id: 'tc1', name: 'Bash', input: { command: 'echo partial-turn' } }] }, { t: 'caughtup' }]);
		await open(C); await waitFor(() => page.evaluate(() => !!document.querySelector('#log .user') && !document.getElementById('log').classList.contains('loading')), { timeout: 5000 }); await settle(700);
		const untimed = (v) => JSON.parse(JSON.stringify(v).replace(/\d+h \d{2}m|\d+m \d{2}s|\d+s/g, '#')); // the working line's and the thinking step's clocks run in real time
		same('running: the transcript', untimed(await page.evaluate(OUTLINE, '#log')));
		same('running: the step group', untimed(await page.evaluate(() => [...document.querySelectorAll('#log .group')].map((g) => g.className + '|' + g.textContent.replace(/\s+/g, ' ').trim().slice(0, 160)))));
		await head('running: the header');
		await setFeed(C, streamOf(C, []));

		// ---- a stream that errors and comes back: backoff, the auth state asked, a version change marks the page stale
		await open(A); await drawn(10); await settle(900);
		await push(A, { t: 'assistant', uuid: 'live1', seq: 9000, ts: FIXED, blocks: [{ type: 'text', text: 'a live line' }] }); await settle(200);
		await setFeed(A, []);
		m = mark();
		await page.evaluate(() => { const es = window.__stubES.filter((e) => e.readyState !== 2).pop(); es.onerror?.(new Event('error')); });
		await settle(1100);
		await page.evaluate(() => { const es = window.__stubES.filter((e) => e.readyState !== 2 && e.url.includes('/events')).pop(); es.onerror?.(new Event('error')); });
		await settle(300);
		same('stream: the second error shows reconnecting', await page.evaluate(() => document.getElementById('sub').textContent));
		await setFeed(A, [{ t: 'hello', version: 'test', epoch: 'ep1', reset: false, older: 100, status: status(A), partial: null, project: 'sess', models: MODELS }, { t: 'caughtup' }]);
		await settle(1400);
		same('stream: the requests while it came back', [sent(m), gets(m, /auth\/state|\/api\/sessions\/[\w-]+$/)]);
		same('stream: the urls it reconnected with', (await streams()).filter((u) => u.includes('/events')).slice(-4).map((u) => norm(u.replace(/before=.*/, ''))));
		await head('stream: the header after reconnecting');
		await outline('stream: the transcript after reconnecting');
		await page.locator('#input').fill('half a message'); await settle(200);
		await page.evaluate(() => { window.BUILD_VERSION = 'v1'; });
		await push(A, { t: 'beat', version: 'v2' }); await settle(300);
		same('stale: a beat with another version shows the pill', await page.evaluate(() => document.getElementById('update-pill')?.textContent ?? null));
		await page.evaluate(() => document.getElementById('update-pill')?.remove());
		await push(A, { t: 'hello', version: 'v3', epoch: 'ep1', reset: false, older: 100, status: status(A), partial: null, project: 'sess', models: MODELS }); await push(A, { t: 'caughtup' }); await settle(300);
		same('stale: a hello with another version shows it again', await page.evaluate(() => document.getElementById('update-pill')?.textContent ?? null));

		// ---- locked out: the stream dies and the auth state says locked
		authLocked = true; m = mark();
		await page.evaluate(() => { const es = window.__stubES.filter((e) => e.readyState !== 2 && e.url.includes('/events')).pop(); es?.onerror?.(new Event('error')); });
		await settle(700);
		same('locked: the lock screen', [await page.evaluate(() => [document.getElementById('lock').hidden, document.getElementById('lock-msg').textContent]), gets(m, /auth\/state/)]);
		await settle(900);
		same('locked: no reconnect', (await streams()).filter((u) => u.includes('/events') && !u.includes('(closed)')).length);
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}

	// ---- prefetch, on a page of its own: the top rows fetched ahead, a slow one aborted when that chat is opened
	for (const kind of KINDS) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' })).newPage();
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		const hist = (tag) => turns(tag, 0, 3, 30, 1);
		const slow = { [P4]: true };
		const stub = await installStub(page, {
			api: {
				'GET /api/board': { now: FIXED, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/sessions': { sessions: [row(P4, 'P4 slow', FIXED), row(P1, 'P1 chat', FIXED - 1), row(P2, 'P2 chat', FIXED - 2), row(P3, 'P3 running', FIXED - 3, { state: 'running' })] },
				...Object.fromEntries([P1, P2, P3, P4].flatMap((id) => [[`GET /api/sessions/${id}`, async () => { if (slow[id]) await sleep(2500); return { status: status(id) }; }], [`GET /api/sessions/${id}/older`, () => ({ events: hist(NAMES[id].toLowerCase()), older: 0 })]])),
			},
		});
		await page.addInitScript(() => {
			const Base = window.EventSource;
			window.EventSource = class extends Base { constructor(u) { super(u); setTimeout(() => { if (this.url.includes('/events')) { const id = /sessions\/([\w-]+)\//.exec(this.url)[1]; this._emit({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: { id, epoch: 'ep1', state: 'idle', queued: [], asks: 0, bgTasks: [], model: 'x', mode: 'default', title: 'x', follows: [] }, partial: null, project: 'sess', models: [] }); this._emit({ t: 'caughtup' }); } }, 5); } };
		});
		const same = (name, value) => {
			const key = `${kind}:${name}`; got[key] = value;
			if (RECORD) return check(`recorded ${key}`, true, '');
			const ok = JSON.stringify(value) === JSON.stringify(golden[key]);
			check(`${kind}: ${name} matches the recorded run`, ok, ok ? '' : `${JSON.stringify(value)}\n   != ${JSON.stringify(golden[key])}`);
		};
		const pf = (from) => stub.calls.slice(from).filter((c) => c.method === 'GET' && /\/api\/sessions\/[\w-]+(\/older)?(\?|$)/.test(c.path)).map((c) => norm(c.path.replace(/epoch=.*/, ''))).sort();
		await page.goto(stub.url('#/'));
		await waitFor(() => page.evaluate(() => document.querySelectorAll('#sessions .srow').length >= 4), { timeout: 8000 });
		const m = stub.calls.length;
		await sleep(2100); // the slow row's fetch is in flight
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, P4);
		await sleep(4500);
		const idx = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('hc-index') || '{}')));
		same('prefetch: requests (P3 runs, P4 aborted when opened)', pf(m));
		same('prefetch: the chats with a copy', idx.map(norm).sort());
		check(`${kind}: no page errors (prefetch)`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}

	// ---- scroll memory: a spot further up than what is drawn (spDig, spOldest), on a page of its own. In A he reads up into the older
	// stretch, then opens B. Back in A, the cached copy (the latest stretch only) shows from its top, and caughtup digs the older stretch
	// back in (one request) and puts his block back at the same height. Then the stream errors and comes back with a rebuilt log (a
	// hello with reset, the latest stretch only), and that dig runs again.
	for (const kind of KINDS) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' })).newPage();
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript((fixed) => {
			const Real = Date, t0 = Real.now();
			class D extends Real { constructor(...a) { if (a.length) super(...a); else super(fixed + (Real.now() - t0)); } static now() { return fixed + (Real.now() - t0); } }
			window.Date = D;
			try { localStorage.setItem('prefetch', '0'); } catch {}
		}, FIXED);
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'A chat', FIXED), row(B, 'B chat', FIXED - 1)] },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				[`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${B}`]: { status: status(B) },
				[`/api/sessions/${A}/older`]: (r) => OLDER[A][r.url.searchParams.get('before')] || { events: [], older: 0 },
				[`/api/sessions/${B}/older`]: { events: [], older: 0 },
				'GET /api/board': { now: FIXED, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/models': { models: MODELS },
			},
		});
		await page.addInitScript((feed) => {
			const Base = window.EventSource;
			window.EventSource = class extends Base { constructor(u) { super(u); const k = Object.keys(feed).find((x) => this.url.includes(x)); const evs = k ? feed[k] : []; setTimeout(() => { for (const ev of evs) this._emit(ev); }, 5); } };
		}, { '/api/feed': [{ t: 'version', version: 'test' }], [EV(A)]: streamOf(A, A_NEW, { older: 100 }), [EV(B)]: streamOf(B, B_HIST) });
		const same = (name, value) => {
			const key = `${kind}:${name}`; got[key] = value;
			if (RECORD) return check(`recorded ${key}`, true, '');
			const ok = JSON.stringify(value) === JSON.stringify(golden[key]);
			check(`${kind}: ${name} matches the recorded run`, ok, ok ? '' : `${JSON.stringify(value).slice(0, 600)}\n   != ${JSON.stringify(golden[key]).slice(0, 600)}`);
		};
		const open = (id) => page.evaluate((i) => { location.hash = `#/s/${i}`; }, id);
		const drawn = (n) => waitFor(() => page.evaluate((k) => document.querySelectorAll('#log .user').length >= k && !document.getElementById('log').classList.contains('loading'), n), { timeout: 8000 });
		const spot = () => page.evaluate(() => { const l = document.getElementById('log'), lt = l.getBoundingClientRect().top; for (const el of l.querySelectorAll('[data-at]')) { const r = el.getBoundingClientRect(); if (r.height && r.bottom > lt + 1) return { at: +el.dataset.at, off: Math.round(r.top - lt) }; } return null; });
		const older = (from) => stub.calls.slice(from).filter((c) => c.method === 'GET' && /\/older/.test(c.path)).map((c) => norm(c.path.replace(/epoch=.*/, '')));
		const shows = (re) => page.evaluate((s) => new RegExp(s).test(document.getElementById('log').textContent), re.source);
		await page.goto(stub.url(`#/s/${A}`));
		await drawn(10); await sleep(900);
		// the first older stretch (before=100), then up into it: au11, its last turn, far enough below its top that the next one is not asked for
		await page.evaluate(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); });
		await waitFor(() => shows(/Answer a6\./), { timeout: 8000 }); await sleep(500);
		await page.evaluate(() => { const l = document.getElementById('log'), el = l.querySelector('[data-uuid="au11"]'); l.scrollTop += el.getBoundingClientRect().top - l.getBoundingClientRect().top - 100; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); });
		await sleep(600);
		const d1 = await spot();
		same('dig: the spot, up in the older stretch', d1?.at);
		check(`${kind}: the spot is in the older stretch`, !!d1 && d1.at < A_NEW[0].ts, JSON.stringify(d1));
		await open(B); await drawn(5); await sleep(700);
		let m = stub.calls.length;
		await open(A);
		await waitFor(() => older(m).length > 0, { timeout: 8000 }); await waitFor(() => shows(/Answer a11\./), { timeout: 8000 }); await sleep(1200);
		const d2 = await spot();
		same('dig: back in A (the spot, the older requests)', [d2?.at, older(m)]);
		check(`${kind}: back in A, the older stretch is dug back in and the block is at the same offset`, !!d1 && !!d2 && d1.at === d2.at && Math.abs(d1.off - d2.off) <= 2, JSON.stringify([d1, d2]));
		// the stream errors and comes back with a rebuilt log: only the latest stretch is drawn, and the dig brings his spot back
		m = stub.calls.length;
		await page.evaluate(() => { const es = window.__stubES.filter((e) => e.readyState !== 2 && e.url.includes('/events')).pop(); es?.onerror?.(new Event('error')); });
		await waitFor(() => older(m).length > 0, { timeout: 8000 }); await waitFor(() => shows(/Answer a11\./), { timeout: 8000 }); await sleep(1200);
		const d3 = await spot();
		same('dig: after a rebuilt log (the spot, the older requests)', [d3?.at, older(m)]);
		check(`${kind}: after a rebuilt log, the same block at the same offset`, !!d1 && !!d3 && d1.at === d3.at && Math.abs(d1.off - d3.off) <= 2, JSON.stringify([d1, d3]));
		same('dig: the transcript', await page.evaluate(OUTLINE, '#log'));
		check(`${kind}: no page errors (dig)`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} finally { await browser.close(); }
if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(mergeGolden(got), null, 0).replace(/\],"/g, '],\n"') + '\n'); console.log(`wrote ${GOLDEN}`); }
summary();
