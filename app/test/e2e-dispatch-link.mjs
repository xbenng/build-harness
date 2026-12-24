// The send to "auto" call (dispatch before 2026-12-11) in a transcript links to the chat it started (Ben, 2026-11-29), end to end on a THROWAWAY instance with real
// Haiku turns: a chat calls buildctl dispatch; its result carries started {id, title, link} beside the old fields; the page shows a
// link (the chat's mark and title, in its colour) under that turn's chip (folded), and tapping it opens the started chat in place.
// Usage: eval "$(app/test/instance.sh start)"; node app/test/e2e-dispatch-link.mjs "$BASE"; app/test/instance.sh stop "$D"
// (shots /tmp/e2e-dispatch-link-{a,b}.png)
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import os from 'node:os';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-dispatch-link.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return r.json().catch(() => null); };
// the stored events of a chat, from its stream (the replay is everything up to caughtup)
async function events(id) {
	const ac = new AbortController(); const r = await fetch(`${base}/api/sessions/${id}/events`, { signal: ac.signal });
	const rd = r.body.getReader(); let buf = ''; const out = []; const end = Date.now() + 8000;
	while (Date.now() < end) {
		const { value, done } = await Promise.race([rd.read(), sleep(3000).then(() => ({ done: true }))]); if (done) break;
		buf += new TextDecoder().decode(value);
		let i; while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: ')); buf = buf.slice(i + 2); if (d) { try { out.push(JSON.parse(d.slice(6))); } catch {} } }
		if (out.some((e) => e.t === 'caughtup')) break;
	}
	ac.abort(); return out;
}

const ORIGIN = (await req('GET', '/api/site')).origin; // the instance's own public origin: the link names it
check('the instance has a public origin (the links below are compared with it)', /^https?:\/\/[^/]+$/.test(String(ORIGIN)), String(ORIGIN));
const cwd = (await req('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch')?.path;
const A = (await req('POST', '/api/sessions', { cwd })).id;
await req('POST', `/api/sessions/${A}/messages`, { text: 'Automated test. Call the buildctl send tool (mcp__buildctl__send; load it with ToolSearch first) exactly once, with to "auto" and text: "Automated test from another chat: reply with exactly one line: Answered: ok". Leave every other argument out. Then reply with one line: the value of "chat" in its result.' });
// A's turn: done when it is idle again with a result after the dispatch
const end = Date.now() + 240_000; let ev = [];
for (;;) {
	await sleep(2000);
	const st = (await req('GET', `/api/sessions/${A}`))?.status || {};
	if (st.state === 'idle' || st.state === 'asleep') { ev = await events(A); if (ev.some((e) => e.t === 'result')) break; }
	if (Date.now() > end) { check('the dispatching chat finished its turn', false, st.state); process.exit(1); }
}
const use = ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks || []).find((b) => b.type === 'tool_use' && b.name === 'mcp__buildctl__send');
check('the chat called send to "auto"', Boolean(use) && use.input?.to === 'auto');
const res = use && ev.find((e) => e.t === 'tool_result' && e.id === use.id);
let r = {}; try { r = JSON.parse(res?.text || '{}'); } catch {}
console.log('dispatch result:', JSON.stringify(r));
check('outcome started', r.outcome === 'started', r.outcome);
check('the old fields are all still there', ['card', 'title', 'project', 'account', 'where', 'chat', 'newChat', 'url'].every((k) => k in r));
const B = r.started?.id;
check('started: the chat\'s id, title and web link', B && B === r.chat && typeof r.started.title === 'string' && r.started.title.length > 0 && r.started.link === `${ORIGIN}/#/s/${B}`, JSON.stringify(r.started));
const bRow = B && (await req('GET', `/api/sessions/${B}`));
check('that chat exists', Boolean(bRow?.status), bRow?.status?.state);

const browser = await chromium.launch({ executablePath: SHELL_EXE });
for (const vp of [{ width: 1300, height: 850, tag: 'a' }, { width: 390, height: 844, tag: 'b' }]) {
	const page = await browser.newPage({ viewport: vp });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(`${base}/#/s/${A}`);
	await page.waitForSelector(`a.startedchat[data-chat="${B}"]`, { timeout: 20000 }).catch(() => {});
	await page.waitForTimeout(800);
	const got = await page.evaluate((B) => {
		const a = document.querySelector(`a.startedchat[data-chat="${B}"]`); if (!a) return null;
		const box = a.getBoundingClientRect(), g = a.closest('.group');
		return { pc: a.style.getPropertyValue('--pc'), col: getComputedStyle(a).color, fg: getComputedStyle(a.closest('.group') || document.body).color, words: Boolean(a.querySelector('.chev')) || /Open chat/.test(a.textContent), href: a.getAttribute('href'), route: a.dataset.route, text: a.textContent, visible: box.width > 0 && box.height > 0, folded: g ? !g.classList.contains('open') : null, n: document.querySelectorAll('a.startedchat').length };
	}, B);
	check(`${vp.width}px: the dispatch turn shows a link to the chat`, got && got.href === `/#/s/${B}` && got.route === `#/s/${B}` && got.n === 1, JSON.stringify(got));
	check(`${vp.width}px: visible with the turn folded, naming the chat`, got?.visible && got.folded === true && got.text.includes(r.started.title.slice(0, 20)), got && `${got.text} folded=${got.folded}`);
	check(`${vp.width}px: the pill is just the mark and title, in that chat's colour`, got && /^#[0-9a-f]{6}$/.test(got.pc) && got.col !== got.fg && !got.words, got && JSON.stringify({ pc: got.pc, col: got.col, fg: got.fg, words: got.words }));
	await page.locator(`a.startedchat[data-chat="${B}"]`).scrollIntoViewIfNeeded().catch(() => {});
	await page.screenshot({ path: `/tmp/e2e-dispatch-link-${vp.tag}.png` });
	await page.locator(`a.startedchat[data-chat="${B}"]`).click().catch((e) => console.log('click failed:', e.message));
	const opened = await page.waitForFunction((B) => location.hash === `#/s/${B}`, B, { timeout: 10000 }).then(() => true, () => false);
	await page.waitForTimeout(800);
	const loads = await page.evaluate(() => performance.getEntriesByType('navigation').length);
	check(`${vp.width}px: tapping it opens that chat in place`, opened && loads === 1, await page.evaluate(() => location.hash));
	await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
