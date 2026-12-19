// node test/e2e-secret-fields.mjs BASE D: a secret form with several fields (request_secret fields; Ben, 2026-12-03: "one form
// can hold n inputs … shown as one card with one Save"), end to end against a REAL test instance with Haiku and a headless
// browser, on a desktop viewport and a phone one. Claude posts ONE form for a card's number, expiry and CVC; the page shows one
// card with three masked fields (label, hint, file each) and one Save; Enter walks the fields and saves at the last; each value
// lands in its own mode-600 file; Claude is told the three paths; the values are in no transcript, log, data file, event or
// page storage; the card comes back saved after a rebuild. A second form is filled on the phone with the Save button (an empty
// field blocks it), a third is cancelled with the card's Cancel button.
//   eval "$(app/test/instance.sh start SECRET_ROOTS=/tmp)"; node app/test/e2e-secret-fields.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
// (Playwright: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs when this app's node_modules has none.)
import { appendFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const BASE = process.argv[2], D = process.argv[3];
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
function holders(dir, needle) {
	if (!existsSync(dir)) return [];
	try { return execFileSync('grep', ['-rlF', '--', needle, dir], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch (e) { return e.status === 1 ? [] : [`grep failed: ${e.message}`]; }
}
const rnd = () => Math.random().toString(36).slice(2, 8);
const EXE = process.env.CHROME_EXE || SHELL_EXE;
const VIEWS = { desktop: { viewport: { width: 1280, height: 860 } }, phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } };

async function main() {
	const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
	const enc = `${D}/scratch`.replace(/[^a-zA-Z0-9]/g, '-');
	const tdir = path.join(os.homedir(), '.claude/projects', enc);
	const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
	const browser = await chromium.launch({ executablePath: EXE });
	const values = [];
	// Claude posts a three-field form; answers the card event
	const post = async (dir) => {
		const fields = [{ label: 'Card number', path: path.join(dir, 'number') }, { label: 'Expiry', path: path.join(dir, 'expiry'), note: 'MM/YY', placeholder: 'MM/YY' }, { label: 'CVC', path: path.join(dir, 'cvc'), note: 'The 3 digits on the back' }];
		await api('POST', `/api/sessions/${id}/messages`, { text: `Call the mcp__build__request_secret tool ONCE right now with label "Test card" and this exact fields argument (one form, not three): ${JSON.stringify(fields)}, and ephemeral: false (this test checks the files where it named them; card forms are otherwise RAM-only). Do not pass path. When it returns, reply with exactly one short line.` });
		const s = await idle(id);
		const cards = (await events(id)).filter((e) => e.t === 'secret');
		return { s, card: cards.at(-1), n: cards.length, fields };
	};
	const open = async (view) => {
		const ctx = await browser.newContext(VIEWS[view]), page = await ctx.newPage();
		const errors = []; page.on('pageerror', (e) => errors.push(e.message));
		await page.goto(`${BASE}/#/s/${id}`);
		return { page, errors, close: () => ctx.close() }; // closed after each part: an open page's stream keeps the chat's view in memory, and the rebuild below needs it let go
	};
	try {
		// 1. desktop: Enter walks the fields, then saves
		const d1 = path.join(D, 'secrets', 'card1');
		let { s, card, n, fields } = await post(d1);
		check('one card with three fields was posted', n === 1 && card?.state === 'open' && card.fields?.length === 3 && !('path' in card) && card.fields.map((x) => x.path).join() === fields.map((x) => x.path).join(), JSON.stringify(card));
		check('it counts as one form waiting', s.secrets === 1 && s.asks === 1, `secrets ${s.secrets}, asks ${s.asks}`);
		const v1 = [`4111${rnd()}`, `12/${rnd()}`, `cvc${rnd()}`]; values.push(...v1);
		{
			const { page, errors, close } = await open('desktop');
			const sc = page.locator('.scard').last(), ins = sc.locator('.sfield');
			await ins.first().waitFor({ timeout: 20000 });
			check('desktop: three masked fields, outside any <form>, one Save', (await ins.count()) === 3 && (await sc.locator('button', { hasText: /^Save$/ }).count()) === 1
				&& (await ins.evaluateAll((els) => els.every((el) => el.type === 'text' && getComputedStyle(el).webkitTextSecurity === 'disc' && !el.closest('form')))));
			const text = await sc.innerText();
			check('desktop: title, labels, hints and each file are shown', /Claude needs 3 secrets/.test(text) && /Test card/.test(text) && ['Card number', 'Expiry', 'CVC', 'MM/YY', 'The 3 digits on the back'].every((w) => text.includes(w)) && fields.every((x) => text.includes(x.path)), text.slice(0, 400));
			check('desktop: the placeholder hint is in the empty field', (await ins.nth(1).getAttribute('placeholder')) === 'MM/YY');
			check('desktop: the chip says a secret is waiting', /waiting for a secret/.test(await page.locator('#queue').innerText()));
			await ins.nth(0).fill(v1[0]); await ins.nth(0).press('Enter');
			check('desktop: Enter in a filled field goes to the next one', await ins.nth(1).evaluate((el) => el === document.activeElement));
			await ins.nth(1).fill(v1[1]);
			await sc.locator('.sshow').nth(1).click();
			check('desktop: Show reveals only that field', await ins.nth(1).evaluate((el) => getComputedStyle(el).webkitTextSecurity !== 'disc') && await ins.nth(0).evaluate((el) => getComputedStyle(el).webkitTextSecurity === 'disc'));
			await sc.locator('.sshow').nth(1).click();
			await ins.nth(1).press('Enter'); await ins.nth(2).fill(v1[2]);
			await page.screenshot({ path: path.join(D, 'fields-desktop.png') });
			await ins.nth(2).press('Enter');
			await sc.locator('.done').waitFor({ timeout: 15000 });
			const done = await sc.locator('.done').innerText();
			check('desktop: Enter at the last field saves; the card lists the three files', /^Saved 3 values/.test(done) && fields.every((x) => done.includes(x.path)), done);
			check('desktop: no field left on the page', (await page.locator('.scard .sfield').count()) === 0);
			await page.screenshot({ path: path.join(D, 'fields-desktop-saved.png') });
			const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.documentElement.outerHTML);
			check('desktop: no value in the page', !v1.some((x) => stored.includes(x)));
			check('desktop: no script errors', !errors.length, errors.join(' | '));
			await close();
		}
		check('each value is in its own file, mode 600', fields.every((x, i) => existsSync(x.path) && readFileSync(x.path, 'utf8') === v1[i] && (statSync(x.path).mode & 0o777) === 0o600));
		s = await idle(id);
		let ev = await events(id);
		check('resolved as saved with the three paths; no form open', s.secrets === 0 && ev.some((e) => e.t === 'resolved' && e.reqId === card.reqId && e.secret === 'saved' && e.fields?.length === 3));
		check('Claude answered after the save; the note is not a user bubble', ev.findLastIndex((e) => e.t === 'assistant') > ev.findIndex((e) => e.t === 'resolved' && e.secret === 'saved') && !ev.some((e) => e.t === 'user' && /^Ben (saved|cancelled) the secret/.test(e.text || '')));

		// 2. phone: an empty field blocks Save; the Save button saves
		const d2 = path.join(D, 'secrets', 'card2');
		({ s, card, fields } = await post(d2));
		check('phone: a second form was posted', card?.state === 'open' && card.fields?.length === 3, JSON.stringify(card));
		const v2 = [`5500${rnd()}`, `01/${rnd()}`, `cvc${rnd()}`]; values.push(...v2);
		{
			const { page, errors, close } = await open('phone');
			const sc = page.locator('.scard').last(), ins = sc.locator('.sfield');
			await ins.first().waitFor({ timeout: 20000 });
			await ins.nth(0).fill(v2[0]); await ins.nth(2).fill(v2[2]);
			await sc.locator('button', { hasText: /^Save$/ }).tap();
			await sleep(400);
			check('phone: Save with an empty field focuses it and saves nothing', await ins.nth(1).evaluate((el) => el === document.activeElement) && !existsSync(fields[0].path));
			await ins.nth(1).fill(v2[1]);
			const wide = await page.evaluate(() => { const c = [...document.querySelectorAll('.scard')].at(-1).getBoundingClientRect(); return c.right <= innerWidth + 0.5 && document.scrollingElement.scrollWidth <= innerWidth; });
			check('phone: the card fits the screen width', wide);
			await page.screenshot({ path: path.join(D, 'fields-phone.png') });
			await sc.locator('button', { hasText: /^Save$/ }).tap();
			await sc.locator('.done').waitFor({ timeout: 15000 });
			check('phone: saved', /^Saved 3 values/.test(await sc.locator('.done').innerText()));
			await page.screenshot({ path: path.join(D, 'fields-phone-saved.png') });
			const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.documentElement.outerHTML);
			check('phone: no value in the page', !v2.some((x) => stored.includes(x)));
			check('phone: no script errors', !errors.length, errors.join(' | '));
			await close();
		}
		check('phone: each value in its own file, mode 600', fields.every((x, i) => existsSync(x.path) && readFileSync(x.path, 'utf8') === v2[i] && (statSync(x.path).mode & 0o777) === 0o600));
		await idle(id);

		// 3. phone: Cancel on the card
		const d3 = path.join(D, 'secrets', 'card3');
		({ card, fields } = await post(d3));
		{
			const { page, close } = await open('phone');
			const sc = page.locator('.scard').last();
			await sc.locator('.sfield').first().waitFor({ timeout: 20000 });
			await sc.locator('.sfield').first().fill('typed-then-cancelled');
			await sc.locator('button', { hasText: /^Cancel$/ }).tap();
			await sc.locator('.done').waitFor({ timeout: 15000 });
			check('phone: Cancel folds the card; nothing written', /^Cancelled\. Nothing was saved\./.test(await sc.locator('.done').innerText()) && !fields.some((x) => existsSync(x.path)));
			await close();
		}
		s = await idle(id); ev = await events(id);
		check('cancelled: resolved, Claude told, no form open', s.secrets === 0 && ev.some((e) => e.t === 'resolved' && e.reqId === card.reqId && e.secret === 'cancelled'));
		let refused = 0; try { await api('POST', `/api/sessions/${id}/secret`, { id: card.reqId, values: ['a', 'b', 'c'] }); } catch (e) { refused = e.status; }
		check('a cancelled form cannot be saved', refused === 410, String(refused));

		// rebuilt from the transcript, the cards come back with their state
		await api('POST', `/api/sessions/${id}/sleep`, {});
		await sleep(2500);
		appendFileSync(path.join(tdir, `${id}.jsonl`), '\n');
		let ev2 = [];
		for (let i = 0; i < 10; i++) { ev2 = (await events(id)).filter((e) => e.t === 'secret'); if (ev2.every((e) => e.state !== 'open')) break; await sleep(1000); } // the rebuild takes a moment
		check('after a rebuild: saved, saved, cancelled, with their fields', ev2.map((e) => `${e.state}:${e.fields?.length}`).join() === 'saved:3,saved:3,cancelled:3', ev2.map((e) => e.state).join());
		{
			const { page, errors } = await open('desktop');
			await page.locator('.scard .done').nth(2).waitFor({ timeout: 20000 });
			check('the rebuilt page shows the records and no open field', (await page.locator('.scard .done', { hasText: 'Saved 3 values' }).count()) === 2 && (await page.locator('.scard .sfield').count()) === 0 && !errors.length, errors.join(' | '));
		}
		await sleep(500);
		const all = JSON.stringify(await events(id));
		const where = values.flatMap((v) => [...holders(tdir, v), ...holders(path.join(D, 'data'), v), ...holders(path.join(D, 'server.log'), v), ...(all.includes(v) ? ['event stream'] : [])]);
		check('no value in the transcript, server log, data folder or events', !where.length, where.join(', '));
		check('the server log names the files only', /\[secret\] .* saved 3 fields to /.test(readFileSync(path.join(D, 'server.log'), 'utf8')));
	} finally { await browser.close(); }
}

if (!BASE || !D) { console.error('usage: e2e-secret-fields.mjs BASE D'); process.exitCode = 2; }
else {
	try { await main(); } catch (e) { failed++; console.log(`FAIL ${e.stack || e.message}`); }
	console.log(failed ? `${failed} FAILED` : 'all ok');
	process.exitCode = failed ? 1 : 0;
}
