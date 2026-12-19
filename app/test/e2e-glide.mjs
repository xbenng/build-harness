// node test/e2e-glide.mjs [port] — the transcript glide and the chat-switch reveal (Ben, 2026-11-17), against a SCRIPTED backend
// (the real public/ files, a fake API as in e2e-inline.mjs): opening a chat shows it only once its history is in and pinned, with no
// glide during the history; a streamed reply pushes the lines up through running glide animations, consecutive lines never overlap
// on any sampled frame, the view ends at the bottom; Reduce Motion has no glide. VENDOR_MODULES as in e2e-inline.mjs. Section 4: at phone width a long streamed reply and a live turn move without snapping (2026-11-26).
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-777777777777';

const SRC = Array.from({ length: 120 }, (_, i) => (i === 41 ? 'export function answer() { return 42; }' : `const v${i + 1} = ${i + 1}; // line ${i + 1}`)).join('\n') + '\n';
const FILES = { 'app/lib/thing.mjs': { lang: 'javascript', text: SRC }, 'deploy/run.sh': { lang: 'bash', text: '#!/bin/sh\necho one\necho two\n' }, 'notes/plan.md': { lang: 'markdown', text: '# Plan\n\none\ntwo\nthree\n' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked = [];

const status = { id: SID, cwd: '/tmp/inline-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Inline test', since: null, activity: null };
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
const LONG = (i) => `Paragraph ${i}: ` + 'the quick brown fox jumps over the lazy dog. '.repeat(3 + (i % 4));
for (let i = 1; i <= 24; i++) { push({ t: 'user', uuid: 'u' + i, text: 'question ' + i }); push({ t: 'assistant', uuid: 'a' + i, blocks: [{ type: 'text', text: LONG(i) + '\n\n' + LONG(i + 1) }] }); }
const browser = await launch();
async function run(label, ctxOpts, init) {
	const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, ...ctxOpts });
	if (init) await ctx.addInitScript(init);
	await ctx.addInitScript(() => { // record the pane's classes and glide animations while the page loads
		window.__sw = []; window.__glideDuringLoad = 0;
		new MutationObserver(() => { const l = document.getElementById('log'); if (l) window.__sw.push(l.classList.contains('loading')); }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
	});
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`); await sleep(2200);
	return { p, ctx, errs };
}
// per frame, where each block on screen is drawn; a block is followed by identity (a redrawn streamed reply by its data-at). A snap
// is a sudden change of speed: a slide stopped short or a jump with no slide (springs start and stop at rest, so a glide never does)
const watch = (p, n) => p.evaluate((n) => { window.__mv = { acc: [], back: [], settle: [], why: [], frames: 0, glides: 0, dts: [], skipped: 0 }; const L = document.getElementById('log'); let prev = new Map();
	const key = (el) => (el.classList.contains('prose') && el.dataset.at ? 'r' + el.dataset.at : el);
	const tick = () => { const lr = L.getBoundingClientRect(), now = new Map(), t = performance.now(), dt = window.__mv.pt == null ? 16.7 : t - window.__mv.pt; window.__mv.pt = t; window.__mv.dts.push(dt);
		window.__mv.glides = Math.max(window.__mv.glides, document.getAnimations().filter((a) => a.id === 'glide').length);
		for (const el of L.children) { const r = el.getBoundingClientRect(); if (r.bottom < lr.top || r.top > lr.bottom || !r.height) continue; if (el.getAnimations().some((y) => y.animationName)) continue; // entering
			now.set(key(el), { y: r.top - lr.top, h: r.height, el }); }
		for (const [k, v] of now) { const o = prev.get(k); if (!o || Math.abs(v.h - o.h) > 0.5 && v.el.matches('.working, .qdock')) continue; // the end changing size moves its own top
			const d = v.y - o.y; v.d = d; v.dt = dt; const judged = o.d != null && dt <= 25 && o.dt <= 25, a = judged ? d - o.d : 0; if (judged) window.__mv.acc.push(Math.abs(a)); else if (o.d != null) window.__mv.skipped++;
			if (d > 1.5) (window.__mv.settleOk ? window.__mv.settle : window.__mv.back).push(`${v.el.className} +${d.toFixed(1)}`); // settleOk: the test says the reply is done; then the end getting shorter glides down (Ben, 2026-11-27: "Glide down")
			if (Math.abs(a) > 6 && window.__mv.why.length < 10) window.__mv.why.push(`f${window.__mv.frames} dt${dt.toFixed(0)} ${v.el.className} ${o.d?.toFixed(1)}→${d.toFixed(1)} g${v.el.getAnimations().filter((x) => x.id === 'glide').length} st${L.scrollTop - (window.__mv.pst ?? 0)} ch${L.clientHeight - (window.__mv.pch ?? 0)} top${(lr.top - (window.__mv.ptop ?? 0)).toFixed(1)} sh${L.scrollHeight - (window.__mv.psh ?? 0)} ` + v.el.getAnimations().filter((x) => x.id === 'glide').map((x) => `[${x.playState} s${Math.round(x.startTime)} c${Math.round(x.currentTime)} ${x.effect.getKeyframes()[0].transform}]`).join('') + ' prev:' + (window.__mv.pan || '')); }
		prev = now; window.__mv.frames++; Object.assign(window.__mv, { pan: (() => { const r = [...L.querySelectorAll(':scope > .reply')].pop(); return r ? r.className + r.getAnimations().filter((x) => x.id === 'glide').map((x) => `[s${Math.round(x.startTime)} c${Math.round(x.currentTime)} ${x.effect.getKeyframes()[0].transform}]`).join('') : ''; })(), pst: L.scrollTop, pch: L.clientHeight, ptop: lr.top, psh: L.scrollHeight }); };
	// measured after the frame's own callbacks and layout, just before paint (a ResizeObserver on a probe resized every frame): the
	// page's stay-at-the-end check runs in a requestAnimationFrame too, and a probe there could run before it and see a frame never drawn
	const probe = document.body.appendChild(Object.assign(document.createElement('div'), { style: 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0' }));
	new ResizeObserver(() => { if (window.__mv.frames < n) tick(); else probe.remove(); }).observe(probe);
	const flip = () => { probe.style.width = probe.style.width === '1px' ? '2px' : '1px'; if (window.__mv.frames < n && probe.isConnected) requestAnimationFrame(flip); }; requestAnimationFrame(flip); }, n);
const measure = (p) => p.evaluate(() => { const s = window.__mv.acc.slice().sort((a, b) => a - b); return { maxSnap: s.length ? +s[s.length - 1].toFixed(1) : -1, snaps: s.filter((x) => x > 6).length, why: window.__mv.why, back: window.__mv.back.slice(0, 6), nBack: window.__mv.back.length, settle: window.__mv.settle.length, skipped: window.__mv.skipped, judged: window.__mv.acc.length, long: window.__mv.dts.filter((d) => d > 25).length, maxDt: Math.round(Math.max(...window.__mv.dts)), frames: window.__mv.frames, glides: window.__mv.glides, bottom: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }; });
// A stretch measured frame by frame: watch n frames while act(attempt) streams, then judge it. Speed changes are only judged between frames
// drawn on time (a frame over 25 ms means the box was busy: across it a steady glide reads as a jump). When it still finds snaps and the box
// dropped frames during it, the stretch runs once more and the second run is judged; on a box that kept time a snap fails at once, and a real
// one (a redraw that drops its glide) shows on every run (2026-12-19: the nightly failed by 1-2 px at load 19-30, passing alone)
const verdict = async (p, label, n, act) => {
	let m;
	for (let attempt = 0; attempt < 2; attempt++) {
		await watch(p, n); await act(attempt); m = await measure(p);
		console.log(`   ${label}${attempt ? ' (again)' : ''}: ${JSON.stringify(m)}`);
		const few = m.skipped > 0.2 * (m.judged + m.skipped); // over a fifth of the pairs straddled a late frame: too little was judged
		if (!few && (!m.snaps || !m.long)) break;
		if (!attempt) console.log(`   ${label}: ${m.snaps} snaps, ${m.skipped} of ${m.judged + m.skipped} frame pairs not judged (${m.long} of ${m.frames} frames late): measured once more`);
	}
	check(`${label}: most frames came on time, so the motion was judged (under a fifth of the frame pairs skipped)`, m.skipped <= 0.2 * (m.judged + m.skipped), `${m.skipped} of ${m.judged + m.skipped} skipped, ${m.long} of ${m.frames} frames late`);
	check(`${label}: the lines glide up`, m.glides > 0, `max running ${m.glides}`);
	check(`${label}: nothing on screen snaps (speed changes under 6 px/frame between frames drawn on time)`, m.snaps === 0, `${m.snaps} snaps of ${m.judged} judged frame pairs (${m.long} frames late), worst ${m.maxSnap}px: ${m.why.join(' | ')}`);
	check(`${label}: nothing moves back down while it streams`, m.nBack === 0, `${m.nBack}: ${m.back.join(' ')}`);
	check(`${label}: the view ends at the bottom`, m.bottom < 2, String(m.bottom));
	return m;
};
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null, part = (n) => !ONLY || ONLY.includes(String(n));
// 1. Shine: open, then stream
if (part(1)) {
	const { p, ctx, errs } = await run('shine');
	const st = await p.evaluate(() => ({ was: window.__sw.includes(true), now: document.getElementById('log').classList.contains('loading'), op: getComputedStyle(document.getElementById('log')).opacity, glide: document.getAnimations().filter((a) => a.id === 'glide').length, bottom: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }));
	check('opening a chat hides the pane while its history loads', st.was);
	check('then shows it, pinned to the end', !st.now && st.op === '1' && st.bottom < 2, JSON.stringify(st));
	check('no glide ran for the history', st.glide === 0);
	// sample frames while a reply streams. Lines must never be drawn into each other, nor apart, except for a moment under a block sliding down (2026-11-27): when the
	// turn's steps fold as the reply starts, they and what is above them slide down to meet the reply, which does not move
	await p.evaluate(() => { window.__frames = []; window.__glides = 0; window.__overlap = []; const L = document.getElementById('log');
		const tick = () => { const kids = [...L.children].slice(-8); window.__glides = Math.max(window.__glides, document.getAnimations().filter((a) => a.id === 'glide').length);
			for (let i = 1; i < kids.length; i++) { const A = kids[i - 1], B = kids[i], a = A.getBoundingClientRect(), b = B.getBoundingClientRect(); const off = (b.top - a.bottom) - (B.offsetTop - A.offsetTop - A.offsetHeight); const R0 = L.getBoundingClientRect(), onScreen = (r) => r.bottom > R0.top && r.top < R0.bottom; if (!onScreen(a) || !onScreen(b)) continue; const entering = [A, B].some((x) => x.getAnimations().some((y) => y.animationName)); const closing = A.getAnimations().some((y) => y.id === 'glide' && y.playState === 'running' && /translateY\(-/.test(y.effect.getKeyframes()[0].transform)); if (!entering && a.height && b.height && (off < -1.5 || off > 1.5 && !closing)) window.__overlap.push(`${A.className}/${B.className} ${Math.round(off)}`); }
			window.__frames.push(L.scrollTop); if (window.__frames.length < 400) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
	// Cascade (Ben, 2026-11-25): paragraphs of the streamed reply lift in and keep lifting across its 70 ms redraws (no restart)
	await p.evaluate(() => { window.__fx = 0; window.__drop = []; let prev = []; const tick = () => { const live = document.querySelector('#log > .prose.live');
		window.__fx = Math.max(window.__fx, document.getAnimations().filter((a) => a.id === 'fx').length);
		const now = live ? [...live.children].map((c) => +getComputedStyle(c).opacity) : [];
		now.forEach((o, i) => { if (prev[i] != null && prev[i] - o > 0.3) window.__drop.push(`p${i} ${prev[i].toFixed(2)}→${o.toFixed(2)}`); }); prev = now;
		if (window.__frames.length < 400) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
	push({ t: 'user', uuid: 'u99', text: 'and now a long streamed answer please' }); await sleep(60);
	check('your message grows in from its corner', await p.evaluate(() => { const u = [...document.querySelectorAll('#log > .user')].pop(); return u.getAnimations().some((a) => a.animationName === 'shine-grow') && getComputedStyle(u).transformOrigin.startsWith(getComputedStyle(u).width); }));
	await sleep(90);
	push({ t: 'assistant', uuid: 'a98', blocks: [{ type: 'tool_use', id: 'tg1', name: 'Bash', input: { command: 'echo hi' } }] }); await sleep(60);
	check('a tool step slides in off the rail', await p.evaluate(() => [...document.querySelectorAll('#log .step')].pop()?.getAnimations().some((a) => a.id === 'fx')));
	push({ t: 'tool_result', uuid: 'r98', id: 'tg1', parent: null, isError: false, text: 'hi', images: 0 }); await sleep(100);
	const reply = Array.from({ length: 6 }, (_, i) => LONG(30 + i)).join('\n\n');
	for (let k = 0; k < reply.length; k += 24) { push({ t: 'delta', kind: 'text', text: reply.slice(k, k + 24) }); await sleep(30); }
	push({ t: 'assistant', uuid: 'a99', blocks: [{ type: 'text', text: reply }] }); await sleep(700);
	const r = await p.evaluate(() => ({ glides: window.__glides, overlap: window.__overlap.slice(0, 5), n: window.__overlap.length, bottom: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }));
	check('a streamed reply pushes the lines up with glide animations', r.glides > 0, `max running ${r.glides}`);
	check('consecutive lines keep their spacing on every frame (a gap only closing from above)', r.n === 0, r.overlap.join(' | '));
	check('the view ends at the bottom', r.bottom < 2, String(r.bottom));
	const fx = await p.evaluate(() => ({ n: window.__fx, drop: window.__drop.slice(0, 5) }));
	check('new paragraphs of the streamed reply lift in', fx.n > 0, `max running ${fx.n}`);
	check('a paragraph lifting in is not restarted by the 70 ms redraw', !fx.drop.length, fx.drop.join(' | '));
	// scrolled up: no glide
	await p.evaluate(() => { const l = document.getElementById('log'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 })); l.scrollTop -= 600; });
	await sleep(200); push({ t: 'user', uuid: 'u100', text: 'one more' }); await sleep(100);
	check('no glide while scrolled up reading', await p.evaluate(() => document.getAnimations().filter((a) => a.id === 'glide').length === 0));
	check('no page errors (shine)', !errs.length, errs.join(' | '));
	await ctx.close();
}
// 3. An open question card pinned at the bottom (Ben, 2026-11-24: "the scroll glide makes the bottom jitter as new responses come in"):
//    while Claude works and streams above it, the card and the working line stay where they are on screen on every frame, and what
//    is above still glides up
if (part(3)) {
	const { p, ctx, errs } = await run('docked card');
	push({ t: 'user', uuid: 'u200', text: 'ask me something and keep going' });
	push({ t: 'status', status: { ...status, state: 'running', since: Date.now() } });
	push({ t: 'question', reqId: 'qj', async: true, questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: ['Red', 'Green', 'Blue'].map((label) => ({ label, description: 'Pick ' + label })) }] });
	await sleep(900);
	const pre = await p.evaluate(() => ({ dock: !!document.querySelector('#log > .qdock > .qcard'), last: document.getElementById('log').lastElementChild?.className, working: !!document.querySelector('#log > .working') }));
	check('the card sits in the dock at the end, under the working line', pre.dock && pre.last === 'qdock' && pre.working, JSON.stringify(pre));
	await p.evaluate(() => { window.__jit = { card: [], work: [], glides: 0 }; const L = document.getElementById('log');
		const tick = () => { const lr = L.getBoundingClientRect(), c = L.querySelector('.qdock'), w = L.querySelector(':scope > .working');
			window.__jit.glides = Math.max(window.__jit.glides, document.getAnimations().filter((a) => a.id === 'glide').length);
			if (c) window.__jit.card.push(Math.round((c.getBoundingClientRect().top - lr.top) * 10) / 10); if (w) window.__jit.work.push(Math.round((w.getBoundingClientRect().top - lr.top) * 10) / 10);
			if (window.__jit.card.length < 500) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
	const reply = Array.from({ length: 5 }, (_, i) => LONG(50 + i)).join('\n\n');
	for (let k = 0; k < reply.length; k += 24) { push({ t: 'delta', kind: 'text', text: reply.slice(k, k + 24) }); await sleep(30); }
	push({ t: 'assistant', uuid: 'a200', blocks: [{ type: 'text', text: reply }] }); await sleep(600);
	const j = await p.evaluate(() => { const s = (a) => a.length ? Math.max(...a) - Math.min(...a) : -1; return { card: s(window.__jit.card), work: s(window.__jit.work), n: window.__jit.card.length, glides: window.__jit.glides, bottom: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; })() }; });
	check('the docked card does not move while a reply streams above it', j.card >= 0 && j.card <= 1, `moved ${j.card}px over ${j.n} frames`);
	check('nor does the working line', j.work >= 0 && j.work <= 1, `moved ${j.work}px`);
	check('the lines above still glide', j.glides > 0, `max running ${j.glides}`);
	check('the view ends at the bottom (card)', j.bottom < 2, String(j.bottom));
	// Claude carrying on without the answer is said on the card and at its marker (paintCarry)
	const line = () => p.evaluate(() => { const c = document.querySelector('.qdock > .qcard[data-req="qj"]'), l = c?.querySelector('.qheld'), m = document.querySelector('.qmark[data-req="qj"]'); return { text: l && !l.hidden ? l.textContent : '', go: l?.classList.contains('qgo'), mark: m?.querySelector('.qmgo')?.textContent, carried: m?.classList.contains('carried') }; });
	let c1 = await line();
	await p.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/qj-carry.png` });
	check('while Claude works, the card says it is carrying on without the answer', /carrying on without your answer/.test(c1.text) && c1.go, JSON.stringify(c1));
	check('and its marker says Claude carried on', c1.carried && /Claude carried on/.test(c1.mark || ''), JSON.stringify(c1));
	push({ t: 'status', status: { ...status, state: 'idle', askIds: ['qj'] } }); await sleep(200);
	c1 = await line();
	check('once the turn is over, the card says Claude finished without it', /finished without your answer/.test(c1.text), JSON.stringify(c1));
	push({ t: 'status', status: { ...status, state: 'requires_action', askIds: [], pending: ['qj'], asksHeld: [{ id: 'qj', until: null }] } }); await sleep(200);
	c1 = await line();
	check('a card Claude waits on says it is waiting instead', /waiting for your answer/.test(c1.text) && !c1.go && !c1.carried, JSON.stringify(c1));
	push({ t: 'status', status: { ...status, state: 'running', askIds: ['qj'], asksHeld: [] } }); await sleep(200);
	c1 = await line();
	check('the wait over, it is back to carrying on', /carrying on/.test(c1.text) && c1.go, JSON.stringify(c1));
	// a second card joining the dock: the dock grew, so it and what is above it slide (no jump)
	await p.evaluate(() => { window.__g2 = 0; const t0 = performance.now(); const tick = () => { window.__g2 = Math.max(window.__g2, document.querySelector('#log > .qdock')?.getAnimations().filter((a) => a.id === 'glide').length || 0); if (performance.now() - t0 < 400) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
	push({ t: 'question', reqId: 'qj2', async: true, questions: [{ question: 'Which size?', header: 'Size', multiSelect: false, options: ['S', 'M'].map((label) => ({ label, description: 'Pick ' + label })) }] });
	await sleep(500);
	check('a card added to the dock slides the dock up with the rest', await p.evaluate(() => window.__g2 > 0));
	check('no page errors (docked card)', !errs.length, errs.join(' | '));
	await ctx.close();
}
// 4. Phone width, a long message (Ben, 2026-11-26: "long messages keep resetting the glide scroll on every line, and the transcript
//    jitters badly"): a streamed reply taller than the pane is the oldest thing on screen, so it had no element above it to take the
//    running glide from when its 70 ms redraw replaced it; every redraw dropped what was left of the slide and the text snapped up. What
//    is on screen must move smoothly: no element jumps more than a few px between two frames, and nothing moves back down.
if (part(4)) {
	const { p, ctx, errs } = await run('phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	// (a) one long reply, streamed a few words at a time, ~3 screens tall at phone width
	await verdict(p, 'phone, long message', 420, async (n) => {
		push({ t: 'user', uuid: `u300${n}`, text: 'write me something long' }); await sleep(120);
		const long = Array.from({ length: 14 }, (_, i) => LONG(60 + i)).join('\n\n');
		for (let k = 0; k < long.length; k += 18) { push({ t: 'delta', kind: 'text', text: long.slice(k, k + 18) }); await sleep(25); }
		push({ t: 'assistant', uuid: `a300${n}`, blocks: [{ type: 'text', text: long }] }); await sleep(700);
	});
	check('phone: the long reply is taller than the pane', await p.evaluate(() => { const l = document.getElementById('log'), r = [...l.querySelectorAll(':scope > .reply')].pop(); return r && r.offsetHeight > l.clientHeight * 1.5; }));
	// (b) a live transcript: Claude works (the working line), runs tools, streams a long reply between them, then another
	await verdict(p, 'phone, live transcript', 520, async (n) => {
		push({ t: 'user', uuid: `u301${n}`, text: 'now do some work and tell me as you go' });
		push({ t: 'status', status: { ...status, state: 'running', since: Date.now() } }); await sleep(120);
		for (let turn = 0; turn < 2; turn++) {
			push({ t: 'assistant', uuid: `a31${turn}${n}`, blocks: [{ type: 'tool_use', id: `tl${turn}${n}`, name: 'Bash', input: { command: `echo step ${turn}` } }] }); await sleep(80);
			push({ t: 'tool_result', uuid: `r31${turn}${n}`, id: `tl${turn}${n}`, parent: null, isError: false, text: `step ${turn}`, images: 0 }); await sleep(80);
			const txt = Array.from({ length: 8 }, (_, i) => LONG(80 + i + turn * 8)).join('\n\n');
			for (let k = 0; k < txt.length; k += 18) { push({ t: 'delta', kind: 'text', text: txt.slice(k, k + 18) }); await sleep(25); }
			push({ t: 'assistant', uuid: `a32${turn}${n}`, blocks: [{ type: 'text', text: txt }] }); await sleep(150);
		}
		push({ t: 'status', status: { ...status, state: 'idle' } }); await sleep(700);
	});
	// (c) scrolled up into a long reply while it keeps streaming (and Claude keeps working): what he reads stays where it is
	push({ t: 'user', uuid: 'u302', text: 'one more long one' });
	push({ t: 'status', status: { ...status, state: 'running', since: Date.now() } }); await sleep(120);
	const more = Array.from({ length: 16 }, (_, i) => LONG(100 + i)).join('\n\n');
	let k = 0; for (; k < more.length / 2; k += 18) { push({ t: 'delta', kind: 'text', text: more.slice(k, k + 18) }); await sleep(25); }
	await sleep(600);
	await p.evaluate(() => { const l = document.getElementById('log'); l.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 })); l.scrollTop -= 500; });
	await sleep(300);
	await p.evaluate(() => { window.__rd = []; const L = document.getElementById('log'), t0 = performance.now(); const tick = () => { const r = L.querySelector(':scope > .prose.live') || [...L.querySelectorAll(':scope > .reply')].pop(); window.__rd.push(Math.round((r.getBoundingClientRect().top - L.getBoundingClientRect().top) * 10) / 10); if (performance.now() - t0 < 2500) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
	for (; k < more.length; k += 18) { push({ t: 'delta', kind: 'text', text: more.slice(k, k + 18) }); await sleep(25); }
	push({ t: 'assistant', uuid: 'a302', blocks: [{ type: 'text', text: more }] }); await sleep(500);
	const rd = await p.evaluate(() => ({ span: Math.max(...window.__rd) - Math.min(...window.__rd), n: window.__rd.length }));
	console.log(`   phone, reading up in a streaming reply: ${JSON.stringify(rd)}`);
	check('phone, reading up in a streaming reply: the text he reads does not move', rd.n > 10 && rd.span <= 1, `moved ${rd.span}px over ${rd.n} frames`);
	push({ t: 'status', status: { ...status, state: 'idle' } }); await sleep(200);
	check('no page errors (phone)', !errs.length, errs.join(' | '));
	await ctx.close();
}
// 5. A real reply, on a desktop and on a phone (Ben, 2026-11-27: "still quite jumpy on both web and mobile ... it sometimes jumps up and
//    then glides down"): the earlier sections stream plain paragraphs a few letters at a time on a steady clock. A real reply is
//    markdown (headings, lists, a code block, a table, a rule) and comes in uneven bursts, and while it streams its half-written last
//    line is drawn as whatever markdown it looks like so far: a table's header row is a paragraph until its |---| line arrives, a line
//    of text with "---" or "-" under it is a heading for a moment, a list item's "-" alone is an empty bullet. Each of those draws the
//    reply SHORTER for a redraw or two. What is on screen must still only ever move up, without snapping.
const REAL = `## What I found

The glide runs on every redraw of the streamed reply, which happens **every 70 ms** while text arrives. Three things decide how it looks:

- how far the view moved since the last frame,
- whether a slide is still running on the element above, and
- whether the reply got *shorter* than it was.

### The numbers

| Case | Before | After |
|------|-------:|------:|
| Plain paragraphs | 0 snaps | 0 snaps |
| Lists and tables | 14 snaps | 0 snaps |
| Code blocks | 6 snaps | 0 snaps |
| Headings | 3 snaps | 0 snaps |

Then the code that does it:

\`\`\`js
function follow() {
	const from = endFrom();
	$log.scrollTop = $log.scrollHeight;
	END.top = $log.scrollTop;
	END.h = $log.scrollHeight;
	glide(END.top - from);
}
\`\`\`

1. The end of the chat is kept in view.
2. What was on screen is drawn where it was.
3. It slides up to where it now is.

---

Setext heading next
-------------------

A closing paragraph that runs on for a while so it wraps onto several lines, the quick brown fox jumps over the lazy dog, again and again, until it is long enough to wrap at a phone's width more than once.

- one more list
- with two items

| A | B |
|---|---|
| 1 | 2 |

Done.`;
const rnd = (() => { let x = 20261127; return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648); })();
async function streamReal(uuid, text) { // uneven bursts: 2-40 letters, 10-110 ms apart, now and then a 250 ms pause
	for (let k = 0; k < text.length;) { const n = 2 + Math.floor(rnd() * 38); push({ t: 'delta', kind: 'text', text: text.slice(k, k + n) }); k += n; await sleep(rnd() < 0.06 ? 250 : 10 + rnd() * 100); }
	push({ t: 'assistant', uuid, blocks: [{ type: 'text', text }] });
}
if (part(5)) for (const [label, opts] of [['desktop', {}], ['phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]]) {
	const { p, ctx, errs } = await run('real ' + label, opts);
	for (let i = 0; i < 2; i++) { // twice: once on its own, once in a live turn (the working line under it)
		await p.evaluate(() => { window.__sh = []; const L = document.getElementById('log'), end = () => { const e = L.lastElementChild; return e ? e.offsetTop + e.offsetHeight : 0; }; let last = end(); new MutationObserver(() => { const h = end(); if (h < last - 0.5) window.__sh.push(Math.round(last - h) + (L.querySelector(':scope > .prose.live') ? '' : '(after)')); last = h; }).observe(L, { childList: true, subtree: true, characterData: true }); }); // where the last block ends as laid out (transforms do not count)
		await verdict(p, `real reply, ${label}${i ? ', live turn' : ''}`, 900, async (n) => {
			await p.evaluate(() => { window.__sh = []; });
			push({ t: 'user', uuid: `u5${label}${i}${n}`, text: 'tell me what you found' });
			if (i) push({ t: 'status', status: { ...status, state: 'running', since: Date.now() } });
			await sleep(150);
			await streamReal(`a5${label}${i}${n}`, REAL);
			await p.evaluate(() => { window.__mv.settleOk = true; }); // done: its cursor line and the working line go, and that glides down
			if (i) push({ t: 'status', status: { ...status, state: 'idle' } });
			await sleep(900);
			const sh = await p.evaluate(() => window.__sh);
			console.log(`   real ${label} ${i ? 'live' : 'alone'}: the transcript got shorter ${sh.length} times: ${sh.slice(0, 20).join(' ')}`);
		});
	}
	check(`no page errors (real ${label})`, !errs.length, errs.join(' | '));
	await ctx.close();
}
// 2. Reduce Motion: nothing moves, the pane is never hidden (Flat was dropped 2026-11-18)
for (const [label, opts, init] of part(2) ? [['reduce motion', { reducedMotion: 'reduce' }, null]] : []) {
	const { p, ctx, errs } = await run(label, opts, init);
	const was = await p.evaluate(() => window.__sw.includes(true));
	push({ t: 'user', uuid: 'f' + label, text: 'ping ' + label }); await sleep(60);
	const g = await p.evaluate(() => document.getAnimations().filter((a) => a.id === 'glide').length);
	check(`${label}: pane hidden while the history loads (every look)`, was);
	check(`${label}: no glide`, g === 0);
	const fade = await p.evaluate(() => { const u = [...document.querySelectorAll("#log > .user")].pop(); return { cls: u.className, an: u.getAnimations().map((x) => x.animationName || x.id), css: getComputedStyle(u).animationName }; });
	check(`${label}: a new message only fades in`, fade.an.length > 0 && fade.an.every((x) => x === "shine-fade"), JSON.stringify(fade));
	push({ t: 'assistant', uuid: 'fa' + label, blocks: [{ type: 'tool_use', id: 'tf1', name: 'Bash', input: { command: 'echo hi' } }] }); await sleep(60);
	check(`${label}: a tool step fades, it does not slide`, await p.evaluate(() => { const a = [...document.querySelectorAll('#log .step')].pop()?.getAnimations().filter((x) => x.id === 'fx') || []; return a.length > 0 && a.every((x) => x.effect.getKeyframes().every((k) => !k.translate && !k.scale)); }));
	check(`no page errors (${label})`, !errs.length, errs.join(' | '));
	await ctx.close();
}
await browser.close(); server.close();
summary();
