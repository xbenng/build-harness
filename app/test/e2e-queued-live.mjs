// Queued messages show live (2026-11-23, task board: "some messages still aren't displayed after being queued, and the chat only
// shows new ones after a manual refresh"). Cause: requests that arrived together for a chat not in memory (after a restart, or once
// an idle chat's view was let go) each made their own View in ChatManager.view(), and a page whose event stream got one that was
// not kept heard nothing more from that chat until it reloaded. This starts its OWN throwaway instance (temp data dir, a scratch
// folder under /tmp, the real personal login so one real Haiku chat runs), restarts it so the chat is cold, opens the chat in a
// headless browser while three more requests for it arrive at once (what the page's own requests, the sidebar and prefetch do),
// then makes the chat busy and checks, WITHOUT a reload, that the page shows a queued ("after") message when it is delivered,
// plus a mid-turn message and its chip while it waits. Since 2026-12-05 also the delivery state (lib/msg-delivery.mjs): the chip reads
// "Sent after this reply", and the mid-turn message's flag goes from "queued, waiting for next step" to "seen by Claude" live,
// on the desktop page and on a phone-sized page opened beside it.
// node app/test/e2e-queued-live.mjs   (CHROME_EXE overrides the browser; KEEP=1 keeps the temp folder)
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const D = mkdtempSync('/tmp/build-test-qlive-'); mkdirSync(`${D}/data`); mkdirSync(`${D}/scratch`);
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const PORT = await freePort(), base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'PUBLIC_ORIGIN']) delete env[k];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv = null;
const kill = () => { if (srv) { try { process.kill(-srv.pid, 'SIGKILL'); } catch {} srv = null; } };
process.on('exit', () => { kill(); if (!process.env.KEEP) rmSync(D, { recursive: true, force: true }); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
async function start() {
	srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: D, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, SHARE_PORT: String(await freePort()), SEARCH_WARM: '0', THOUGHT_CONCIERGE: '0', VOICE_NOTIFY: '0', CONCIERGE_PUSH: '0' }, stdio: 'ignore', detached: true });
	for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/healthz')).ok) return; } catch {} await sleep(250); }
	throw new Error('the throwaway instance did not start');
}
async function api(M, p, b) {
	const r = await fetch(base + p, { method: M, headers: { 'content-type': 'application/json', origin: base }, body: b ? JSON.stringify(b) : undefined });
	const t = await r.text(); if (!r.ok) throw new Error(`${M} ${p}: ${r.status} ${t}`); return t ? JSON.parse(t) : {};
}
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
const until = async (what, fn, ms) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(300); } };
let fail = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };

await start();
const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
await api('PATCH', `/api/sessions/${id}`, { model: 'claude-haiku-5-5' });
await api('POST', `/api/sessions/${id}/messages`, { text: 'Reply with the single word READY.' });
await until('the first reply', async () => { const s = await status(id); return s.state === 'idle' && !s.queued.length; }, 90_000);
// a restart: the chat is no longer in memory, so the next requests for it race to load it
kill(); await sleep(800); await start();

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || SHELL_EXE });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
// no prefetch: on Ben's devices it skips chats the device already has a copy of, so those are still cold when he opens them
await ctx.addInitScript(() => localStorage.setItem('prefetch', '0'));
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
// the page's own requests on opening a cold chat (suggestions, branches, its event stream, seen) arrive together; two more for
// the same chat a moment after the stream (the sidebar, prefetch on another device) make the overlap certain
await page.route(`**/api/sessions/${id}/events*`, async (route) => { await route.continue(); if (page._raced) return; page._raced = true; await sleep(5); for (let i = 0; i < 2; i++) fetch(`${base}/api/sessions/${id}`).catch(() => {}); });
// opened from the sidebar a while after the page loaded, as Ben does: the server's chat list (cached 4 s) is stale by then, so
// every request for the chat reads it again and they overlap for that long
await page.goto(`${base}/#/`); await sleep(5000);
await page.evaluate((id) => { location.hash = `#/s/${id}`; }, id);
await until('the history on the page', () => page.evaluate(() => document.querySelectorAll('#log .user').length > 0), 20_000);
// a phone-sized page on the same chat (touch, narrow layout), opened once the chat is warm
const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 })).newPage();
phone.on('pageerror', (e) => errors.push('phone: ' + e.message));
await phone.addInitScript(() => localStorage.setItem('prefetch', '0'));
await phone.goto(`${base}/#/s/${id}`);
await until('the history on the phone', () => phone.evaluate(() => document.querySelectorAll('#log .user').length > 0), 20_000);
// the flag under a message's bubble (js/transcript.js deliveryFlag), '' when it has none
const flagOf = (pg, tag) => pg.evaluate((t) => [...document.querySelectorAll('#log .user')].find((e) => e.textContent.includes(t))?.querySelector(':scope > .flag')?.textContent || '', tag);
const flagIs = (pg, tag, re, ms) => until(`flag ${re}`, async () => re.test(await flagOf(pg, tag)), ms).then(() => true, () => false);
const shownAt = async (tag, ms) => { const t0 = Date.now(); for (;;) { if (await page.evaluate((t) => [...document.querySelectorAll('#log .user')].some((e) => e.textContent.includes(t)), tag)) return Date.now() - t0; if (Date.now() - t0 > ms) return null; await sleep(250); } };

// busy: one foreground wait, so the turn is still running when the next messages arrive
await api('POST', `/api/sessions/${id}/messages`, { text: 'Run the shell command `sleep 20` with the Bash tool (foreground, exactly that), then reply with the single word DONE.' });
check((await shownAt('sleep 20', 5000)) != null, 'the message that starts the busy turn shows without a reload');
await until('the turn to be running', async () => (await status(id)).state === 'running', 30_000);
await sleep(2000);
const q = await api('POST', `/api/sessions/${id}/messages`, { text: 'QUEUED-PROBE: reply with the single word QUEUED.', when: 'after' });
check(q.queued === true, `the message was queued behind the busy turn: ${JSON.stringify(q)}`);
const chip = await until('the queued chip', () => page.evaluate(() => /Sent after this reply: QUEUED-PROBE/.test(document.getElementById('queue')?.textContent || '')), 5000).catch(() => false);
check(chip, 'its chip shows while the chat is busy and says it is sent after this reply');
const m = await api('POST', `/api/sessions/${id}/messages`, { text: 'MIDTURN-PROBE: also say MID.', when: 'now' });
check(m.queued === false && (await shownAt('MIDTURN-PROBE', 5000)) != null, 'a message sent into the running turn shows at once');
check((await status(id)).queued.length === 1, 'the queued one is still waiting while the turn runs');
check(await flagIs(page, 'MIDTURN-PROBE', /^queued, waiting for next step$/, 4000), `its flag says it waits for Claude's next step (desktop: "${await flagOf(page, 'MIDTURN-PROBE')}")`);
check(await flagIs(phone, 'MIDTURN-PROBE', /^queued, waiting for next step$/, 4000), `… and on the phone ("${await flagOf(phone, 'MIDTURN-PROBE')}")`);
// the sleep ends, the CLI folds the message into the turn with the tool result: `started` -> seen, no reload
check(await flagIs(page, 'MIDTURN-PROBE', /^seen by Claude$/, 60_000), `it turns to "seen by Claude" once the turn takes it in (desktop: "${await flagOf(page, 'MIDTURN-PROBE')}")`);
check(await flagIs(phone, 'MIDTURN-PROBE', /^seen by Claude$/, 5000), `… and on the phone ("${await flagOf(phone, 'MIDTURN-PROBE')}")`);
const t0 = Date.now();
await until('the queued message to go out', async () => !(await status(id)).queued.length, 120_000);
const sentAfter = Date.now() - t0;
const lag = await shownAt('QUEUED-PROBE', 5000);
check(lag != null, `the queued message shows when it is delivered, without a reload (went out ${Math.round(sentAfter / 1000)} s after queuing; on the page ${lag ?? 'never'} ms later)`);
const chipGone = await page.evaluate(() => !/QUEUED-PROBE/.test(document.getElementById('queue')?.textContent || ''));
check(chipGone, 'its chip is gone once it is delivered');
await until('the reply to the queued message', async () => (await status(id)).state === 'idle', 90_000).catch(() => null);
const reply = await until('the reply on the page', () => page.evaluate(() => /\bQUEUED\b/.test([...document.querySelectorAll('#log .prose')].map((e) => e.textContent).join(' '))), 15_000).catch(() => false);
check(reply, "Claude's reply to it shows too, without a reload");
check(await flagOf(page, 'QUEUED-PROBE') === '', 'a queued message that started its own turn carries no flag');
// a fresh load reads the state off the stored event
await phone.reload(); await until('the history after a reload', () => phone.evaluate(() => document.querySelectorAll('#log .user').length > 0), 20_000);
check(await flagIs(phone, 'MIDTURN-PROBE', /^seen by Claude$/, 10_000), `after a reload the flag still says seen ("${await flagOf(phone, 'MIDTURN-PROBE')}")`);
check(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
console.log(fail ? `${fail} FAILED` : 'all ok', id);
process.exit(fail ? 1 : 0);
