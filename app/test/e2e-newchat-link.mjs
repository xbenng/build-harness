// The new_chat call in a transcript links to the chat it created (Ben, 2026-11-30; dispatch's twin is e2e-dispatch-link.mjs), end to end on a THROWAWAY instance with real
// Haiku turns: a chat calls buildctl new_chat with a first message; its result carries started {id, title, link} beside the old fields (a second turn: chat_status about it, linked {...}); the page shows a
// link (the chat's mark and title, in its colour) under that turn's chip (folded), and tapping it opens the started chat in place.
// Usage: eval "$(app/test/instance.sh start)"; node app/test/e2e-newchat-link.mjs "$BASE"; app/test/instance.sh stop "$D"
// (shots /tmp/e2e-newchat-link-{a,b}.png)
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import os from 'node:os';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-newchat-link.mjs <base>'); process.exit(2); }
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
await req('POST', `/api/sessions/${A}/messages`, { text: 'Automated test. Call the buildctl send tool (mcp__buildctl__send; load it with ToolSearch first) exactly once, with to "new", project "Scratch" and text "Automated test from another chat: reply with exactly one line: Answered: ok". Leave every other argument out. Then reply with one line: the value of "id" in its result.' });
// A's turn: done when it is idle again with `n` results
async function turn(n) {
	const end = Date.now() + 240_000;
	for (;;) {
		await sleep(2000);
		const st = (await req('GET', `/api/sessions/${A}`))?.status || {};
		if (st.state === 'idle' || st.state === 'asleep') { const ev = await events(A); if (ev.filter((e) => e.t === 'result').length >= n) return ev; }
		if (Date.now() > end) { check('the calling chat finished its turn', false, st.state); process.exit(1); }
	}
}
let ev = await turn(1);
const use = ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks || []).find((b) => b.type === 'tool_use' && b.name === 'mcp__buildctl__send');
check('the chat called send to "new"', Boolean(use) && use.input?.to === 'new');
const res = use && ev.find((e) => e.t === 'tool_result' && e.id === use.id);
let r = {}; try { r = JSON.parse(res?.text || '{}'); } catch { console.log('result text:', String(res?.text).slice(0, 600)); }
console.log('new_chat result:', JSON.stringify(r));
check('the old fields are all still there', ['id', 'project', 'url', 'state', 'account'].every((k) => k in r));
const B = r.started?.id;
check('started: the chat\'s id, title and web link', B && B === r.id && 'title' in r.started && r.started.link === `${ORIGIN}/#/s/${B}` && r.url === r.started.link, JSON.stringify(r.started));
const bRow = B && (await req('GET', `/api/sessions/${B}`));
check('that chat exists', Boolean(bRow?.status), bRow?.status?.state);
// 2026-11-30 ("make sure that most of the inter chat tools link the relevant chat"): a second turn asks chat_status about it;
// its result carries linked {id, title, link} and that turn gets its own link too
await req('POST', `/api/sessions/${A}/messages`, { text: `Automated test. Call the buildctl chat_status tool (mcp__buildctl__chat_status) exactly once, with chat "${B}". Then reply with two lines: its state, then a markdown link whose text is exactly the value of linked.link and whose target is that same link.` });
ev = await turn(2);
const use2 = ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks || []).find((b) => b.type === 'tool_use' && b.name === 'mcp__buildctl__chat_status');
let r2 = {}; try { r2 = JSON.parse(ev.find((e) => e.t === 'tool_result' && e.id === use2?.id)?.text || '{}'); } catch {}
check('chat_status about it carries linked {id, title, link}', r2.linked?.id === B && 'title' in r2.linked && r2.linked.link === `${ORIGIN}/#/s/${B}`, JSON.stringify(r2.linked));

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
		const all = [...document.querySelectorAll(`a.startedchat[data-chat="${B}"]`)];
		return { pc: a.style.getPropertyValue('--pc'), col: getComputedStyle(a).color, fg: getComputedStyle(a.closest('.group') || document.body).color, words: Boolean(a.querySelector('.chev')) || /Open chat/.test(a.textContent), href: a.getAttribute('href'), route: a.dataset.route, text: a.textContent, visible: box.width > 0 && box.height > 0, folded: g ? !g.classList.contains('open') : null, n: document.querySelectorAll('a.startedchat').length, groups: new Set(all.map((x) => x.closest('.group'))).size };
	}, B);
	check(`${vp.width}px: the new_chat turn and the chat_status turn each show a link to the chat`, got && got.href === `/#/s/${B}` && got.route === `#/s/${B}` && got.n === 2 && got.groups === 2, JSON.stringify(got));
	// 2026-11-30 ("make sure the links are nice and pretty. should have identicon and be formatted nicely"): in the replies, the bare id
	// and the link are chips (mark + title, no raw id or address); the steps' labels name the chat with its mark, never its id
	const pretty = await page.evaluate((B) => {
		const refs = [...document.querySelectorAll(`.prose a.chatref[data-chat="${B}"]`)];
		const labels = [...document.querySelectorAll('.gsum, .step')].map((x) => ({ text: x.textContent, ident: Boolean(x.querySelector('.ident')) }));
		return { refs: refs.map((a) => ({ ident: Boolean(a.querySelector('.ident')), text: a.textContent, route: a.dataset.route, h: Math.round(a.getBoundingClientRect().height) })),
			rawId: [...document.querySelectorAll('.prose')].some((p) => p.textContent.includes(B)), labels: labels.filter((l) => /chat_status|Checked on|Started a chat/.test(l.text)) };
	}, B);
	check(`${vp.width}px: the replies show the chat as chips (mark + title), no raw id or address`, pretty.refs.length >= 2 && pretty.refs.every((x) => x.ident && x.route === `#/s/${B}` && !x.text.includes(B) && !/https?:/.test(x.text) && x.h > 0 && x.h < 30) && !pretty.rawId, JSON.stringify(pretty.refs));
	check(`${vp.width}px: the chat_status step names the chat with its mark, not its id`, pretty.labels.some((l) => /Checked on/.test(l.text) && l.ident && !l.text.includes(B)) && pretty.labels.some((l) => /Started a chat in/.test(l.text)), JSON.stringify(pretty.labels).slice(0, 400));
	check(`${vp.width}px: visible with the turn folded, naming the chat`, got?.visible && got.folded === true && !got.text.includes('Open chat') && (!r.started.title || got.text.includes(r.started.title.slice(0, 20))), got && `${got.text} folded=${got.folded}`);
	check(`${vp.width}px: the pill is just the mark and title, in that chat's colour`, got && /^#[0-9a-f]{6}$/.test(got.pc) && got.col !== got.fg && !got.words, got && JSON.stringify({ pc: got.pc, col: got.col, fg: got.fg, words: got.words }));
	await page.locator(`a.startedchat[data-chat="${B}"]`).first().scrollIntoViewIfNeeded().catch(() => {});
	await page.screenshot({ path: `/tmp/e2e-newchat-link-${vp.tag}.png` });
	await page.locator(`a.startedchat[data-chat="${B}"]`).first().click().catch((e) => console.log('click failed:', e.message));
	const opened = await page.waitForFunction((B) => location.hash === `#/s/${B}`, B, { timeout: 10000 }).then(() => true, () => false);
	await page.waitForTimeout(800);
	const loads = await page.evaluate(() => performance.getEntriesByType('navigation').length);
	check(`${vp.width}px: tapping it opens that chat in place`, opened && loads === 1, await page.evaluate(() => location.hash));
	await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
