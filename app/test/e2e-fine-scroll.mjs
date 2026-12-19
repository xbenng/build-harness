// node test/e2e-fine-scroll.mjs <base> <scratch dir> — ⇧↑ / ⇧↓ scroll the transcript a little at a time, ⌘↓ goes to its end (Ben, 2026-11-30, task board:
// "shift up and down should allow for fine scrolling through transcript"). Against a THROWAWAY instance started with
// PROJECTS_DIR=<scratch dir> RESTRICT_CWD=<scratch dir> (eval "$(app/test/instance.sh start PROJECTS_DIR=$X RESTRICT_CWD=$X)").
// Plants one long conversation under ~/.claude/projects/<scratch>-* (instance.sh stop / cleanup.mjs removes it).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.argv[2], D = process.argv[3] && fs.realpathSync(process.argv[3]);
if (!BASE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-fine-scroll.mjs <base> <scratch dir under /tmp>'); process.exitCode = 2; }
else {
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cwd = path.join(D, 'fine'), SID = randomUUID(); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(proj, { recursive: true });
const file = path.join(proj, SID + '.jsonl'); let parent = null, t = Date.now() - 15 * 60_000;
const add = (type, text) => { const uuid = randomUUID(); const message = type === 'user' ? { role: 'user', content: [{ type: 'text', text }] } : { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text }] };
	fs.appendFileSync(file, JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString() }) + '\n'); parent = uuid; };
for (let i = 0; i < 20; i++) { add('user', `Q${i} question ${i}`); add('assistant', Array.from({ length: 8 }, (_, k) => `Paragraph ${k} of answer ${i}, long enough to make the chat tall so it scrolls through several screens.`).join('\n\n')); }
for (let i = 0; i < 40; i++) { const r = await fetch(`${BASE}/api/sessions/${SID}`, { headers: { origin: BASE } }); if (r.status === 200) break; await sleep(500); }

const b = await chromium.launch({ executablePath: exe });
try {
	const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
	await ctx.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${BASE}/#/s/${SID}`);
	await p.waitForFunction(() => { const L = document.getElementById('log'); return !L.classList.contains('loading') && L.querySelectorAll('.user').length > 3; }, null, { timeout: 15000 });
	await sleep(1500);
	const st = () => p.evaluate(() => { const L = document.getElementById('log'), i = document.getElementById('input'); return { top: Math.round(L.scrollTop), fromEnd: Math.round(L.scrollHeight - L.scrollTop - L.clientHeight), jump: !document.getElementById('jump').hidden, a: i.selectionStart, b: i.selectionEnd, focus: document.activeElement?.id || document.activeElement?.tagName }; });
	await p.locator('#input').focus();
	const s0 = await st(); check('opens at the end', s0.fromEnd < 3, JSON.stringify(s0));
	await p.keyboard.press('Shift+ArrowUp'); await sleep(600);
	const s1 = await st(); const d1 = s0.top - s1.top;
	check('⇧↑ in the empty box scrolls up a little', d1 > 20 && d1 < 120, `moved ${d1}px`);
	check('…and stops following (↓ button shows)', s1.jump, JSON.stringify(s1));
	check('…focus stays in the message box', s1.focus === 'input', s1.focus);
	for (let i = 0; i < 3; i++) { await p.keyboard.press('Shift+ArrowUp'); await sleep(80); }
	await sleep(600); const s2 = await st(); const d2 = s1.top - s2.top;
	check('three quick ⇧↑ go three steps further', d2 > 3 * 20 && d2 < 3 * 120, `moved ${d2}px`);
	await p.keyboard.press('Shift+ArrowDown'); await sleep(600);
	const s3 = await st(); const d3 = s3.top - s2.top; check('⇧↓ scrolls down a little', d3 > 20 && d3 < 120, `moved ${d3}px`);
	// with text in the box ⇧↑ selects first; only once the selection reaches the start does it scroll
	await p.keyboard.type('hello there');
	const before = await st(); await p.keyboard.press('Shift+ArrowUp'); await sleep(400);
	const s4 = await st(); check('⇧↑ with text selects it instead of scrolling', s4.top === before.top && s4.a === 0 && s4.b === 11, JSON.stringify(s4));
	await p.keyboard.press('Shift+ArrowUp'); await sleep(600);
	const s5 = await st(); check('…and the next ⇧↑ scrolls, keeping the selection', s4.top - s5.top > 20 && s5.a === 0 && s5.b === 11, JSON.stringify(s5));
	await p.keyboard.press('Shift+ArrowDown'); await sleep(400);
	const s6 = await st(); check('⇧↓ from a backward selection shrinks it, no scroll', s6.top === s5.top && s6.a === 11 && s6.b === 11, JSON.stringify(s6));
	await p.keyboard.press('Shift+ArrowDown'); await sleep(600);
	const s7 = await st(); check('⇧↓ at the end of the text scrolls down', s7.top - s6.top > 20, JSON.stringify(s7));
	await p.locator('#input').fill('');
	// outside a text field (focus on the page)
	await p.evaluate(() => document.activeElement.blur()); await sleep(100);
	const s8 = await st(); await p.keyboard.press('Shift+ArrowUp'); await sleep(600);
	const s9 = await st(); check('⇧↑ with nothing focused scrolls too', s8.top - s9.top > 20 && s8.top - s9.top < 120, `${s8.top}→${s9.top}`);
	// plain ↑ still snaps to the previous message of his (a bigger jump)
	await p.locator('#input').focus(); const s10 = await st(); await p.keyboard.press('ArrowUp'); await sleep(900);
	const s11 = await st(); const snapped = await p.evaluate(() => { const L = document.getElementById('log'), lt = L.getBoundingClientRect().top; return [...L.querySelectorAll(':scope > .user')].some((el) => Math.abs(el.getBoundingClientRect().top - lt - 8) < 4) || L.scrollTop === 0; });
	check('plain ↑ still snaps to a message of his', snapped && s11.top < s10.top, `${s10.top}→${s11.top}`);
	// held ⇧↓ runs to the end and follows again
	for (let i = 0; i < 400 && (await st()).fromEnd > 2; i++) await p.keyboard.press('Shift+ArrowDown');
	await sleep(800); const s12 = await st(); check('⇧↓ down to the end follows again (↓ button gone)', s12.fromEnd < 3 && !s12.jump, JSON.stringify(s12));
	// at the very top ⇧↑ does nothing and leaves the state alone
	await p.evaluate(() => document.getElementById('log').scrollTo({ top: 0 })); await sleep(300);
	const dp = await p.evaluate(() => { const ev = new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true, cancelable: true }); document.getElementById('input').dispatchEvent(ev); return ev.defaultPrevented; });
	check('⇧↑ at the top is left to the browser', !dp);
	// ⌘↓ from part way up: straight to the end, following again; from the message box with text too
	for (let i = 0; i < 6; i++) { await p.keyboard.press('Shift+ArrowUp'); await sleep(60); }
	await p.keyboard.type('draft'); await p.keyboard.press('Home'); await sleep(500);
	const m0 = await st(); await p.keyboard.press('Meta+ArrowDown'); await sleep(1200);
	const m1 = await st(); check('⌘↓ in the message box goes to the end and follows', m0.fromEnd > 100 && m1.fromEnd < 3 && !m1.jump, `${m0.fromEnd}→${m1.fromEnd}`);
	await p.locator('#input').fill('');
	for (let i = 0; i < 6; i++) { await p.keyboard.press('Shift+ArrowUp'); await sleep(60); }
	await p.evaluate(() => document.activeElement.blur()); await sleep(500);
	const m2 = await st(); await p.keyboard.press('Meta+ArrowDown'); await sleep(1200);
	const m3 = await st(); check('⌘↓ with nothing focused goes to the end too', m2.fromEnd > 100 && m3.fromEnd < 3 && !m3.jump, `${m2.fromEnd}→${m3.fromEnd}`);
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally { await b.close(); }
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exitCode = failed ? 1 : 0;
}
