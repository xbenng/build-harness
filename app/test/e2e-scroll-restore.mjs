// node test/e2e-scroll-restore.mjs <base> <scratch dir> — each chat keeps its scroll spot (2026-11-25, task board: "chats should resume
// at the same scroll spot when Ben switches away and back, not jump to the bottom"). Against a THROWAWAY instance started with
// PROJECTS_DIR=<scratch dir> RESTRICT_CWD=<scratch dir> (eval "$(app/test/instance.sh start PROJECTS_DIR=$X RESTRICT_CWD=$X)").
// It plants two conversations under ~/.claude/projects/<scratch>-* (instance.sh stop / cleanup.mjs removes them) and appends to one
// of them to stand in for messages that arrive while Ben is in the other chat. Desktop (mouse wheel, sidebar clicks) and phone (touch
// scroll gestures, the drawer). Shots: /tmp/scroll-restore-*.png.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.argv[2], D = process.argv[3] && fs.realpathSync(process.argv[3]);
if (!BASE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-scroll-restore.mjs <base> <scratch dir under /tmp>'); process.exit(2); }
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ----- fixtures: a long chat (older stretches not drawn at first) and a short one ----- */
const chats = {};
function plant(name, pairs) {
	const cwd = path.join(D, name), SID = randomUUID(); fs.mkdirSync(cwd, { recursive: true });
	const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(proj, { recursive: true });
	const c = { SID, cwd, file: path.join(proj, SID + '.jsonl'), parent: null, t: Date.now() - 15 * 60_000, n: 0 };
	c.add = (type, text) => {
		const uuid = randomUUID();
		const message = type === 'user' ? { role: 'user', content: [{ type: 'text', text }] } : { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text }] };
		fs.appendFileSync(c.file, JSON.stringify({ parentUuid: c.parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(c.t += 1000).toISOString() }) + '\n');
		c.parent = uuid; return uuid;
	};
	c.pair = (q, a) => { c.add('user', q); c.add('assistant', a); };
	for (let i = 0; i < pairs; i++) c.pair(`${name}Q${i} question number ${i}`, `${name}A${i} first paragraph of answer ${i}.\n\nSecond paragraph of answer ${i}, a little longer so the chat is tall enough to scroll through properly on a phone.\n\n- a list item\n- another item`);
	chats[name] = c; return c;
}
const A = plant('alpha', 300), B = plant('bravo', 4);
const api = async (p) => { const r = await fetch(BASE + p, { headers: { origin: BASE } }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
for (const c of [A, B]) for (let i = 0; i < 40 && (await api(`/api/sessions/${c.SID}`)).status !== 200; i++) await sleep(500);

const b = await chromium.launch({ executablePath: exe });
// the block at the top of the chat pane: its text and how far below the pane's top it sits
const spot = (p) => p.evaluate(() => {
	const L = document.getElementById('log'), lt = L.getBoundingClientRect().top;
	for (const el of L.querySelectorAll(':scope > .user, :scope > .prose')) { const r = el.getBoundingClientRect(); if (r.bottom > lt + 1) return { key: el.textContent.trim().slice(0, 14), off: Math.round(r.top - lt), fromEnd: Math.round(L.scrollHeight - L.scrollTop - L.clientHeight), jump: !document.getElementById('jump').hidden, glow: document.getElementById('jump').classList.contains('glow'), shown: !L.classList.contains('loading') }; }
	return null;
});
const atEnd = (p) => p.evaluate(() => { const L = document.getElementById('log'); return L.scrollHeight - L.scrollTop - L.clientHeight < 3; });
const ready = async (p, id) => { await p.waitForFunction((id) => { const L = document.getElementById('log'); return location.hash.endsWith(id) && !L.classList.contains('loading') && L.querySelector('.user'); }, id, { timeout: 15000 }); await sleep(1800); };
// every frame for a while after a switch: the visible frames must show the restored spot, never the end first
const frames = (p, ms) => p.evaluate((ms) => new Promise((res) => { const L = document.getElementById('log'), out = [], t0 = performance.now();
	const tick = () => { const lt = L.getBoundingClientRect().top; let key = null; for (const el of L.querySelectorAll(':scope > .user, :scope > .prose')) { const r = el.getBoundingClientRect(); if (r.bottom > lt + 1) { key = el.textContent.trim().slice(0, 14) + '@' + Math.round(r.top - lt); break; } }
		out.push({ h: location.hash, vis: !L.classList.contains('loading') && L.querySelector('.user') != null, key, end: L.scrollHeight - L.scrollTop - L.clientHeight < 3 }); if (performance.now() - t0 < ms) requestAnimationFrame(tick); else res(out); };
	requestAnimationFrame(tick); }), ms);

for (const phone of [false, true]) {
	const tag = phone ? 'phone' : 'desktop';
	const ctx = await b.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 860 } });
	await ctx.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	const cdp = await ctx.newCDPSession(p);
	const scrollUp = async (px) => { // his own gesture: a wheel on desktop, a finger dragging down on the phone
		if (phone) { // finger strokes down the chat (CDP touch events, so the browser scrolls natively), 300 px each, slow enough not to fling
			const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }] });
			for (let left = px; left > 0; left -= 300) { const d = Math.min(300, left); await touch('touchStart', 250); for (let y = 250; y <= 250 + d; y += 15) { await touch('touchMove', y); await sleep(16); } await sleep(120); await touch('touchEnd'); await sleep(80); }
		}
		else { await p.mouse.move(800, 400); for (let left = px; left > 0; left -= 200) { await p.mouse.wheel(0, -Math.min(200, left)); await sleep(30); } }
		await sleep(700);
	};
	const tapRow = async (c) => { // the drawer, the row scrolled into the drawer's list, a tap on it
		await p.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(600); // as e2e-row-gestures does: an emulated tap on ☰ does not open it in the headless shell
		const r = await p.evaluate((id) => { const el = document.querySelector(`#sessions .srow[data-id="${id}"]`); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + Math.min(120, b.width / 2), y: b.top + b.height / 2, w: innerWidth, h: innerHeight, open: document.getElementById('app').classList.contains('drawer-open') }; }, c.SID);
		await sleep(250);
		if (!r || r.y < 0 || r.y > r.h) throw new Error('row not on screen ' + JSON.stringify(r));
		await p.touchscreen.tap(r.x, r.y);
	};
	const open = async (c) => { // the way he switches: a sidebar row (the drawer first on a phone)
		if (phone) await tapRow(c);
		else await p.locator(`#sessions .srow[data-id="${c.SID}"]`).first().click();
		await ready(p, c.SID);
	};
	await p.goto(`${BASE}/#/s/${A.SID}`); await ready(p, A.SID);
	check(`${tag}: a chat never opened before opens at its end`, await atEnd(p));

	// 1. scrolled up, away and back
	await scrollUp(1500); const s1 = await spot(p);
	check(`${tag}: scrolled up into the chat`, s1 && s1.fromEnd > 900, JSON.stringify(s1));
	await open(B); check(`${tag}: the other chat opens at its end`, await atEnd(p));
	const fw = frames(p, 2500); await (phone ? tapRow(A) : p.locator(`#sessions .srow[data-id="${A.SID}"]`).first().click());
	const f1 = await fw, vis = f1.filter((x) => x.vis && x.h.endsWith(A.SID)), want = `${s1.key}@${s1.off}`;
	check(`${tag}: back in it, every visible frame shows the same spot (never the end first)`, vis.length > 10 && vis.every((x) => { const [k, o] = (x.key || '').split('@'); return k === s1.key && Math.abs(+o - s1.off) <= 3; }), `${want} vs ${[...new Set(vis.map((x) => x.key))].slice(0, 4).join(', ')}`);
	await sleep(400); const s1b = await spot(p);
	check(`${tag}: settled at the same block and height`, s1b?.key === s1.key && Math.abs(s1b.off - s1.off) <= 3 && !s1b.glow, `${JSON.stringify(s1)} → ${JSON.stringify(s1b)}`);
	await p.screenshot({ path: `/tmp/scroll-restore-${tag}-back.png` });

	// 2. a reload keeps it
	await p.reload(); await ready(p, A.SID); const s2 = await spot(p);
	check(`${tag}: a reload keeps the spot`, s2?.key === s1.key && Math.abs(s2.off - s1.off) <= 3, JSON.stringify(s2));

	// 3. a stream reconnect (phone back from the background) keeps it
	await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
	await sleep(2500); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); await sleep(4000); const s3 = await spot(p);
	check(`${tag}: a reconnect of the chat's stream keeps the spot`, s3?.key === s1.key && Math.abs(s3.off - s1.off) <= 3, JSON.stringify(s3));

	// 4. far up, beyond what is drawn when the chat opens: older stretches are fetched to find it
	for (let i = 0; i < 40; i++) { await scrollUp(4000); if (await p.evaluate(() => document.getElementById('log').scrollTop < 5 && /alphaQ0 /.test(document.querySelector('#log > .user')?.textContent || ''))) break; }
	await scrollUp(10); await p.mouse.wheel(0, 0); const s4 = await spot(p);
	check(`${tag}: scrolled to the very first message`, /^alphaQ0 /.test(s4?.key || ''), JSON.stringify(s4));
	await open(B); await open(A); const s4b = await spot(p);
	check(`${tag}: back to the first message, older stretches loaded to reach it`, s4b?.key === s4.key && Math.abs(s4b.off - s4.off) <= 3, `${JSON.stringify(s4)} → ${JSON.stringify(s4b)}`);

	// 5. new messages while away, scrolled up: same spot, the ↓ button shows something came
	await p.locator('#jump').click(); await sleep(900); await scrollUp(1200); const s5 = await spot(p);
	await open(B); A.pair(`NEWQ1-${tag} a question that came while away`, `NEWA1-${tag} an answer that came while away.`); await sleep(800);
	await p.evaluate(() => { const j = document.getElementById('jump'); delete j.dataset.glowed; new MutationObserver(() => { if (j.classList.contains('glow')) j.dataset.glowed = '1'; }).observe(j, { attributes: true, attributeFilter: ['class'] }); }); // the glow is a 1.6 s pulse
	await open(A); const s5b = await spot(p), glowed = await p.evaluate(() => document.getElementById('jump').dataset.glowed === '1');
	check(`${tag}: new messages while scrolled up: the spot is kept`, s5b?.key === s5.key && Math.abs(s5b.off - s5.off) <= 3, `${JSON.stringify(s5)} → ${JSON.stringify(s5b)}`);
	check(`${tag}: … and ↓ shows, with a glow`, s5b?.jump && glowed, JSON.stringify(s5b));
	check(`${tag}: … and the new messages are in the chat`, await p.evaluate((t) => document.getElementById('log').textContent.includes(t), `NEWA1-${tag}`));

	// 6. left at the end, a lot came while away: opens at the first new message, near the top
	await p.locator('#jump').click(); await sleep(600); check(`${tag}: ↓ goes back to the end`, await atEnd(p));
	await open(B); for (let i = 0; i < 6; i++) A.pair(`NEWQ2-${tag}-${i} another question`, `NEWA2-${tag}-${i} a long answer.\n\nMore of it.\n\nAnd more of it, so that all of this does not fit on one screen.`); await sleep(800);
	await open(A); const s6 = await p.evaluate((t) => { const L = document.getElementById('log'), el = [...L.querySelectorAll(':scope > .user')].find((u) => u.textContent.includes(t)); if (!el) return null; return { key: el.textContent.trim().slice(0, 14), off: Math.round(el.getBoundingClientRect().top - L.getBoundingClientRect().top), fromEnd: Math.round(L.scrollHeight - L.scrollTop - L.clientHeight), jump: !document.getElementById('jump').hidden }; }, `NEWQ2-${tag}-0`);
	check(`${tag}: left at the end, much new: opens at the first new message near the top`, s6 != null && s6.off >= 0 && s6.off < 140, JSON.stringify(s6));
	check(`${tag}: … with a little of what was read above it`, s6 && s6.off > 0 && s6.off <= 120, JSON.stringify(s6));
	check(`${tag}: … not at the end, ↓ shows`, s6 && s6.fromEnd > 200 && s6.jump, JSON.stringify(s6));
	await p.screenshot({ path: `/tmp/scroll-restore-${tag}-new.png` });

	// 7. left at the end, one short message came: just the end
	await p.locator('#jump').click(); await sleep(600);
	await open(B); A.pair(`NEWQ3-${tag} short`, `NEWA3-${tag} short.`); await sleep(800);
	await open(A); check(`${tag}: left at the end, a little new: opens at the end`, await atEnd(p), JSON.stringify(await spot(p)));
	check(`${tag}: … and follows the end (no ↓)`, await p.evaluate(() => document.getElementById('jump').hidden));

	// 8. left at the end, nothing new: the end, as before
	await open(B); await open(A); check(`${tag}: left at the end, nothing new: the end`, await atEnd(p) && await p.evaluate(() => document.getElementById('jump').hidden));

	// 9. the board and back (desktop: the chat pane is hidden, not reopened)
	if (!phone) {
		await scrollUp(1000); const s9 = await spot(p);
		await p.keyboard.press('Control+b'); await sleep(800); await p.keyboard.press('Control+b'); await sleep(1200); const s9b = await spot(p);
		check(`${tag}: the board and back keeps the spot`, s9b?.key === s9.key && Math.abs(s9b.off - s9.off) <= 3, `${JSON.stringify(s9)} → ${JSON.stringify(s9b)}`);
	}
	// 10. he scrolls after the cached copy is shown and before the server has caught up (a slow link): the late restore leaves him be
	if (!phone) {
		await scrollUp(800); await open(B);
		await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: -1, uploadThroughput: -1 });
		await p.locator(`#sessions .srow[data-id="${A.SID}"]`).first().click();
		await p.waitForFunction(() => !document.getElementById('log').classList.contains('loading'), null, { timeout: 8000 });
		const s10 = await spot(p); await p.mouse.move(800, 400); for (let i = 0; i < 3; i++) { await p.mouse.wheel(0, -200); await sleep(30); }
		const s10a = await spot(p); await sleep(5000); const s10b = await spot(p);
		await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
		check(`${tag}: slow link: shown from the cache at the spot before the server answered`, s10 && s10.shown, JSON.stringify(s10));
		check(`${tag}: … and a scroll made meanwhile is not undone when it catches up`, s10a && s10b && s10a.key === s10b.key && Math.abs(s10a.off - s10b.off) <= 3 && s10a.key + s10a.off !== s10.key + s10.off, `${JSON.stringify(s10)} → ${JSON.stringify(s10a)} → ${JSON.stringify(s10b)}`);
	}
	// 11. left at the end, much came while away, and he types in the message box while the server catches up (slow link): typing is
	// not taking over the view, so it still opens at the first new message
	if (!phone) {
		await p.locator('#jump').click(); await sleep(600); await open(B);
		for (let i = 0; i < 6; i++) A.pair(`NEWQ4-${i} typed-while-loading question`, `NEWA4-${i} a long answer.\n\nMore of it.\n\nAnd more, so it does not fit.`); await sleep(800);
		await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: -1, uploadThroughput: -1 });
		await p.locator(`#sessions .srow[data-id="${A.SID}"]`).first().click();
		await p.waitForFunction(() => !document.getElementById('log').classList.contains('loading'), null, { timeout: 8000 });
		await p.locator('#input').focus(); await p.keyboard.type('x'); await sleep(5000);
		await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
		const s11 = await p.evaluate(() => { const L = document.getElementById('log'), el = [...L.querySelectorAll(':scope > .user')].find((u) => u.textContent.includes('NEWQ4-0')); return el ? { off: Math.round(el.getBoundingClientRect().top - L.getBoundingClientRect().top), fromEnd: Math.round(L.scrollHeight - L.scrollTop - L.clientHeight) } : null; });
		check(`${tag}: typing while it loads does not stop it opening at the first new message`, s11 && s11.off >= 0 && s11.off < 140, JSON.stringify(s11));
		await p.keyboard.press('Backspace');
	}
	check(`${tag}: no page errors`, !errs.length, errs.join(' | '));
	await ctx.close();
}
await b.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
