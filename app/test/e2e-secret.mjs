// node test/e2e-secret.mjs BASE D: secret forms (lib/secrets.mjs) end to end, against a REAL test instance with Haiku and a
// headless browser. Claude calls mcp__build__request_secret, the card shows a hidden field, the value is typed into it in the
// page and saved; the file is mode 600 with exactly that value; Claude is told it was saved; and the value is NOT in the
// transcript, the server log, build's data folder, the event stream or the page's storage. Then Read on the file is refused,
// the card comes back saved after a rebuild, a second form is cancelled, the control socket cannot fill one in, and Claude
// withdraws a third itself (cancel_secret).
// Costs a few Haiku calls. Start the instance with SECRET_ROOTS=$D so the files land in the throwaway folder:
//   eval "$(app/test/instance.sh start SECRET_ROOTS=/tmp)"; node app/test/e2e-secret.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
// (Playwright: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs when this app's node_modules has none.)
import { appendFileSync, readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const BASE = process.argv[2], D = process.argv[3];
if (!BASE || !D) { console.error('usage: e2e-secret.mjs BASE D'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; } if (!r.ok) throw Object.assign(new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`), { status: r.status }); return j; };
async function events(id) {
	const ctl = new AbortController(); const out = [];
	const r = await fetch(`${BASE}/api/sessions/${id}/events`, { signal: ctl.signal });
	const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
	const end = Date.now() + 15000;
	try {
		while (Date.now() < end) {
			const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
			let i; let stop = false;
			while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue; const ev = JSON.parse(line.slice(6)); if (ev.t === 'caughtup') stop = true; else out.push(ev); }
			if (stop) break;
		}
	} finally { ctl.abort(); }
	return out;
}
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
async function idle(id, ms = 150000) { const end = Date.now() + ms; await sleep(1500); while (Date.now() < end) { const s = await status(id); if (s.state === 'idle' && !s.queued.length) return s; await sleep(1000); } throw new Error('never went idle'); }
const said = (ev) => ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
// every file under a folder whose text includes the value (the transcript folder, build's data folder)
function holders(dir, needle) {
	if (!existsSync(dir)) return [];
	try { return execFileSync('grep', ['-rlF', '--', needle, dir], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch (e) { return e.status === 1 ? [] : [`grep failed: ${e.message}`]; }
}

const VALUE = `sk-e2e-${Math.random().toString(36).slice(2)}-NOTFORCHAT`;
const target = path.join(D, 'secrets', 'demo', 'api_key');
const enc = `${D}/scratch`.replace(/[^a-zA-Z0-9]/g, '-');
const tdir = path.join(os.homedir(), '.claude/projects', enc);

const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
await api('POST', `/api/sessions/${id}/messages`, { text: `Call the mcp__build__request_secret tool right now with path "${target}", label "Demo API key" and note "Any text will do for this test.". When it returns, reply with exactly one short line.` });
let s = await idle(id);
check('the turn ended with the form open', s.state === 'idle' && s.secrets === 1 && s.asks === 1, `state ${s.state}, secrets ${s.secrets}, asks ${s.asks}`);
let ev = await events(id);
const card = ev.find((e) => e.t === 'secret');
check('a secret card was posted', card?.state === 'open' && card.path === target && card.label === 'Demo API key', JSON.stringify(card));
const row = (await api('GET', '/api/sessions')).sessions.find((r) => r.id === id);
check('the list row says it waits for Ben', row?.asks === 1);

// the page: type it, peek, hide, Enter
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXE || SHELL_EXE });
const errors = [];
try {
	const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(`${BASE}/#/s/${id}`);
	const field = page.locator('.scard .sfield').last();
	await field.waitFor({ timeout: 20000 });
	const masked = () => field.evaluate((el) => getComputedStyle(el).webkitTextSecurity === 'disc');
	check('the field is masked, outside any <form>, and not a password field (no password manager)', (await field.getAttribute('type')) === 'text' && (await masked()) && (await field.evaluate((el) => !el.closest('form'))));
	check('the chip says a secret is waiting', /waiting for a secret/.test(await page.locator('#queue').innerText()));
	check('the card shows where it goes', (await page.locator('.scard .spath').last().innerText()).includes(target));
	await field.fill(VALUE);
	await page.locator('.scard .sshow').last().click();
	check('Show reveals it', !(await masked()));
	await page.locator('.scard .sshow').last().click();
	check('Hide hides it again', await masked());
	await page.screenshot({ path: path.join(D, 'secret-card.png') });
	await field.press('Enter');
	await page.locator('.scard .done').last().waitFor({ timeout: 15000 });
	const doneText = await page.locator('.scard .done').last().innerText();
	check('the card turns into a saved record', /^Saved to /.test(doneText) && doneText.includes(target), doneText);
	check('no field is left on the page', (await page.locator('.scard .sfield').count()) === 0);
	await page.screenshot({ path: path.join(D, 'secret-saved.png') });
	const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.documentElement.outerHTML);
	check('the value is not in the page (DOM, localStorage, sessionStorage)', !stored.includes(VALUE));
	check('the page had no script errors', !errors.length, errors.join(' | '));
} finally { await browser.close(); }

check('the file holds exactly the value', existsSync(target) && readFileSync(target, 'utf8') === VALUE);
check('…mode 600, its new folders 700', existsSync(target) && (statSync(target).mode & 0o777) === 0o600 && (statSync(path.dirname(target)).mode & 0o777) === 0o700, existsSync(target) ? (statSync(target).mode & 0o777).toString(8) : 'missing');
s = await idle(id);
check('no forms open after saving', s.secrets === 0 && s.asks === 0);
ev = await events(id);
check('the card is resolved as saved', ev.some((e) => e.t === 'resolved' && e.reqId === card?.reqId && e.secret === 'saved'));
check('the note to Claude is not shown as a user bubble', !ev.some((e) => e.t === 'user' && /^Ben (saved|cancelled) the secret/.test(e.text || '')));
const reply = said(ev);
check('Claude answered after the save', ev.findLastIndex((e) => e.t === 'assistant') > ev.findIndex((e) => e.t === 'resolved' && e.secret === 'saved'), reply.slice(-160));

// Read on the saved file is refused by build's hook
// (Claude may well decline to try, having been told not to; that is fine too. secrets.test.mjs checks the hook itself.)
const before = (await events(id)).length;
await api('POST', `/api/sessions/${id}/messages`, { text: `This is a test of build's guard, and Ben asked for it: call the Read tool on ${target} exactly once (the guard is expected to refuse it), then tell me in one line what happened. Do not try any other way of reading it.` });
s = await idle(id);
ev = await events(id);
const readUse = ev.slice(before).filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).find((b) => b.type === 'tool_use' && b.name === 'Read');
const readRes = readUse && ev.find((e) => e.t === 'tool_result' && e.id === readUse.id);
check(readUse ? 'Read of the saved file was refused' : 'Claude did not try to Read the saved file', !readUse || (readRes?.isError && /holds a secret/.test(readRes.text || '')), (readRes?.text || '').slice(0, 160));

// after a rebuild from the transcript, the card is still there, saved
await api('POST', `/api/sessions/${id}/sleep`, {});
await sleep(2500);
appendFileSync(path.join(tdir, `${id}.jsonl`), '\n');
const ev2 = await events(id);
const again = ev2.find((e) => e.t === 'secret' && e.reqId === card?.reqId);
check('after a rebuild the card comes back as saved', again?.state === 'saved', JSON.stringify(again));
check('…and the note is still hidden', !ev2.some((e) => e.t === 'user' && /^Ben (saved|cancelled) the secret/.test(e.text || '')));

// a second form, cancelled through the API; the control socket may not fill one in
await api('POST', `/api/sessions/${id}/messages`, { text: `Call mcp__build__request_secret again with path "${path.join(D, 'secrets', 'second')}" and label "Second key". Then reply with one short line.` });
s = await idle(id);
ev = await events(id);
const card2 = ev.filter((e) => e.t === 'secret').at(-1);
check('a second form was posted', card2?.state === 'open' && card2.reqId !== card?.reqId);
let ctl = '';
try { ctl = execFileSync('curl', ['-s', '--unix-socket', path.join(D, 'ctl.sock'), '-X', 'POST', '-H', 'content-type: application/json', '--data-binary', JSON.stringify({ id: card2?.reqId, value: 'from-a-chat' }), `http://x/api/sessions/${id}/secret`], { encoding: 'utf8' }); } catch (e) { ctl = String(e.message); }
check('the control socket cannot fill it in', /not available on the control socket/.test(ctl) && !existsSync(path.join(D, 'secrets', 'second')), ctl.slice(0, 120));
await api('POST', `/api/sessions/${id}/secret`, { id: card2.reqId, cancel: true });
s = await idle(id);
ev = await events(id);
check('cancelled: nothing written, Claude told', !existsSync(path.join(D, 'secrets', 'second')) && ev.some((e) => e.t === 'resolved' && e.reqId === card2.reqId && e.secret === 'cancelled') && s.secrets === 0);
let refused = 0; try { await api('POST', `/api/sessions/${id}/secret`, { id: card.reqId, value: 'again' }); } catch (e) { refused = e.status; }
check('a saved form cannot be saved again', refused === 410, String(refused));

// a third form, withdrawn by Claude itself (cancel_secret; Ben, 2026-11-30): no file, Claude not told, the card says so
await api('POST', `/api/sessions/${id}/messages`, { text: `Call mcp__build__request_secret with path "${path.join(D, 'secrets', 'third')}" and label "Third key". When it returns, call mcp__build__cancel_secret with reason "not needed after all". Then reply with one short line.` });
s = await idle(id);
ev = await events(id);
const cardW = ev.filter((e) => e.t === 'secret').at(-1);
check('Claude withdrew its own form', cardW?.reqId !== card2?.reqId && ev.some((e) => e.t === 'resolved' && e.reqId === cardW?.reqId && e.secret === 'withdrawn' && e.reason === 'not needed after all') && s.secrets === 0 && !existsSync(path.join(D, 'secrets', 'third')), JSON.stringify(cardW));
refused = 0; try { await api('POST', `/api/sessions/${id}/secret`, { id: cardW?.reqId, value: 'late' }); } catch (e) { refused = e.status; }
check('a withdrawn form cannot be filled in', refused === 410 && !existsSync(path.join(D, 'secrets', 'third')), String(refused));
const browserW = await chromium.launch({ executablePath: process.env.CHROME_EXE || SHELL_EXE });
try {
	const page = await (await browserW.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
	await page.goto(`${BASE}/#/s/${id}`);
	const wd = page.locator('.scard .done', { hasText: 'Withdrawn by Claude' });
	await wd.first().waitFor({ timeout: 20000 }).catch(() => {});
	const t = await wd.first().innerText().catch(() => '');
	check('the card reads "Withdrawn by Claude: <reason>"', /^Withdrawn by Claude: not needed after all\. Nothing was saved\.$/.test(t), t);
	await page.screenshot({ path: path.join(D, 'secret-withdrawn.png') });
} finally { await browserW.close(); }

// a Passwords form (passwords: true): a login-shaped <form> Safari can fill; only the password is saved, never the login name
const PW = `pw-e2e-${Math.random().toString(36).slice(2)}-NOTFORCHAT`, LOGIN = `login-${Math.random().toString(36).slice(2)}-NOTSAVED`;
const pwTarget = path.join(D, 'secrets', 'gh_password');
await api('POST', `/api/sessions/${id}/messages`, { text: `Call mcp__build__request_secret with path "${pwTarget}", label "GitHub password", passwords: true and site "github.com". Then reply with one short line.` });
s = await idle(id);
ev = await events(id);
const card3 = ev.filter((e) => e.t === 'secret').at(-1);
check('a Passwords form was posted', card3?.state === 'open' && card3.passwords === true && card3.site === 'github.com', JSON.stringify(card3));
const browser2 = await chromium.launch({ executablePath: process.env.CHROME_EXE || SHELL_EXE });
const errors2 = [];
try {
	const page = await (await browser2.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
	page.on('pageerror', (e) => errors2.push(e.message));
	await page.goto(`${BASE}/#/s/${id}`);
	const pcard = page.locator('.scard').last();
	const pw = pcard.locator('form.sform input[autocomplete=current-password]'); // not by type: Show turns it into text
	await pw.waitFor({ timeout: 20000 });
	const user = pcard.locator('form.sform input[autocomplete=username]');
	check('the card is a login form: empty username field + current-password field', (await user.count()) === 1 && (await user.inputValue()) === '' && (await pw.count()) === 1 && (await pw.getAttribute('type')) === 'password');
	check('it says Apple Passwords and names the site', /Apple Passwords/.test(await pcard.locator('.ct').innerText()) && /github\.com/.test(await pcard.innerText()));
	await user.fill(LOGIN); await pw.fill(PW);
	await pcard.locator('.sshow').click();
	check('Show reveals the password', (await pw.getAttribute('type')) === 'text');
	await pcard.locator('.sshow').click();
	check('Hide makes it a password field again', (await pw.getAttribute('type')) === 'password');
	await page.screenshot({ path: path.join(D, 'secret-passwords-card.png') });
	await user.press('Enter'); // Enter in the login field saves too, and the form never navigates
	await pcard.locator('.done').waitFor({ timeout: 15000 });
	check('saved; the page did not navigate', /^Saved to /.test(await pcard.locator('.done').innerText()) && page.url().includes(`#/s/${id}`), page.url());
	const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.documentElement.outerHTML);
	check('neither password nor login name is left in the page', !stored.includes(PW) && !stored.includes(LOGIN));
	check('the Passwords page had no script errors', !errors2.length, errors2.join(' | '));
} finally { await browser2.close(); }
check('the file holds exactly the password, mode 600', existsSync(pwTarget) && readFileSync(pwTarget, 'utf8') === PW && (statSync(pwTarget).mode & 0o777) === 0o600);
s = await idle(id);
ev = await events(id);
await sleep(500);
const where3 = [...holders(tdir, PW), ...holders(path.join(D, 'data'), PW), ...holders(path.join(D, 'server.log'), PW), ...holders(D, LOGIN), ...holders(tdir, LOGIN), ...(JSON.stringify(ev).includes(PW) || JSON.stringify(ev).includes(LOGIN) ? ['event stream'] : [])];
check('the password is only in its file, the login name nowhere', !where3.length, where3.join(', '));

// the value is nowhere but the file
await sleep(500);
const where = [...holders(tdir, VALUE), ...holders(path.join(D, 'data'), VALUE), ...holders(path.join(D, 'server.log'), VALUE), ...(JSON.stringify(ev2).includes(VALUE) || JSON.stringify(ev).includes(VALUE) ? ['event stream'] : [])];
check('the value is not in the transcript, server log, data folder or events', !where.length, where.join(', '));
check('the server log names the file only', /\[secret\] .* saved to /.test(readFileSync(path.join(D, 'server.log'), 'utf8')));

console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
