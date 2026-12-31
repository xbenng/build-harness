// node app/test/e2e-sidechat-ui.mjs <base> <instance dir>: /btw side chats with tools in the page (js/btw.js, lib/sidechats.mjs), against a
// THROWAWAY instance (app/test/instance.sh start; real claude, Haiku), at 1300 px and 390 px. A chat learns a word and is set to ask before
// tools (permission level "default"); /btw asks for a Bash command: the card shows the question, an approval card (the chat's permissions),
// the step and the answer (it sees the chat's word); the main transcript stays as it was; a follow-up goes into the same side chat; ✕ hides
// the card; the files pane lists the side chat under Side chats and a tap shows it again; a reload keeps it; "Open in new chat" starts a
// fresh chat with the side Q&A; a stashed message's side chat button asks it as a side chat (desktop). Shots: /tmp/sidechat-*.png.
import os from 'node:os';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromeExe } from './lib/browser.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? path.join(process.env.PLAYWRIGHT_DIR, 'playwright') : 'playwright');
const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: node app/test/e2e-sidechat-ui.mjs <base> <instance dir>'); process.exitCode = 2; throw new Error('usage'); }
const exe = chromeExe(); // the newest installed headless shell (the pinned 1217 is gone)
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({})); };
const until = async (f, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
const cwd = path.join(D, 'scratch');
writeFileSync(path.join(cwd, 'note.txt'), 'nothing here\n');
const a = (await api('POST', '/api/sessions', { cwd })).id;
await api('POST', `/api/sessions/${a}/messages`, { text: 'My favourite fruit is PAPAYA. Reply with just OK.' });
await until(async () => (await api('GET', `/api/sessions/${a}`)).status?.state === 'running', 10_000);
check('first turn done', await until(async () => (await api('GET', `/api/sessions/${a}`)).status?.state === 'idle'));
await api('PATCH', `/api/sessions/${a}`, { mode: 'default' }); // ask before tools: the side chat must ask too
check('chat asks before tools', (await api('GET', `/api/sessions/${a}`)).status?.mode === 'default');

const browser = await chromium.launch({ executablePath: exe });
async function send(page, text) { await page.fill('#input', ''); await page.type('#input', text); await page.waitForTimeout(150); await page.click('#send', { timeout: 5000 }).catch(() => page.locator('#input').press('Enter')); }
try {
	for (const [label, vp] of [['desktop', { width: 1300, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
		const ctx = await browser.newContext({ viewport: vp, hasTouch: label === 'phone', isMobile: label === 'phone' });
		const page = await ctx.newPage();
		const errs = []; page.on('pageerror', (x) => errs.push(String(x))); page.on('response', async (r) => { if (/\/side(-open)?$|\/sides$/.test(new URL(r.url()).pathname) && r.status() >= 300) console.log('response:', r.status(), r.url().slice(-50), (await r.text().catch(() => '')).slice(0, 200)); });
		await page.goto(`${BASE}/#/s/${a}`);
		await page.waitForFunction((id) => window.location.hash.includes(id) && document.querySelector('#input') && /PAPAYA/.test(document.querySelector('#log')?.textContent || ''), a, { timeout: 15000 });
		await page.waitForTimeout(1200); // the chat's draft is put in the box once it has loaded: typing before that is wiped
		const word = `SIDE${label.toUpperCase()}`;
		await send(page, `/btw Run the shell command \`echo ${word} > side-${label}.txt && cat side-${label}.txt\` with your Bash tool (one call), then reply with its output and my favourite fruit.`);
		await page.locator('#btw:not([hidden]) .btw-q').waitFor({ timeout: 8000 }).catch(() => {});
		await page.screenshot({ path: `/tmp/sidechat-${label}-asked.png` });
		check(`${label}: the card shows the question at once`, /echo/.test(await page.locator('#btw .btw-q').first().textContent().catch(() => '')));
		check(`${label}: the box is cleared`, (await page.inputValue('#input')) === '');
		const card = page.locator('#btw .btw-card');
		await card.waitFor({ timeout: 90_000 }).catch(() => {});
		check(`${label}: an approval card (the chat asks before tools)`, await card.count() > 0 && /Bash|echo/.test(await card.textContent().catch(() => '')), await card.textContent().catch(() => 'none'));
		await page.screenshot({ path: `/tmp/sidechat-${label}-approve.png` });
		check(`${label}: header on one line while it works (Stop shown)`, await page.evaluate(() => { const b = document.querySelector('#btw .btw-head b'), s = document.querySelector('#btw .btw-stop'); return Boolean(s) && b.getBoundingClientRect().height < 26; }));
		await card.locator('.btn.go').click().catch(() => {});
		const ans = await until(async () => { const t = await page.locator('#btw .btw-body').textContent().catch(() => ''); return new RegExp(word).test(t.replace(/echo \S+/g, '')) && /papaya/i.test(t) && !(await page.locator('#btw .btw-wait').count()); }, 120_000);
		const body = await page.locator('#btw .btw-body').textContent().catch(() => '');
		check(`${label}: answer with the command output and the chat's word`, ans, body.slice(-200));
		check(`${label}: the step is listed`, await page.locator('#btw .btw-step').count() > 0);
		check(`${label}: approval shown as done`, /You approved this/.test(body));
		check(`${label}: nothing reached the main transcript`, !(await page.locator('#log').textContent()).includes(word));
		await page.screenshot({ path: `/tmp/sidechat-${label}-answer.png` });
		if (label === 'desktop') {
			await send(page, '/btw Now reply with just the word FOLLOWUP.');
			check('desktop: follow-up answered in the same card', await until(async () => /FOLLOWUP/.test((await page.locator('#btw .btw-a').allTextContents()).join(' ')), 90_000));
			check('desktop: both questions in the card', await page.locator('#btw .btw-q').count() === 2);
		}
		// ⌄ hides it (since 2026-12-18 a shade that slides away); the files pane lists it; a tap shows it again
		await page.click('#btw .btw-close');
		check(`${label}: ⌄ hides the card (it slides away)`, await page.locator('#btw').waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false));
		if (await page.locator('#files').isVisible()) await page.click('#files'); else await page.keyboard.press('Control+e');
		const row = page.locator('.fsec[data-sec="sides"] .fside');
		await row.first().waitFor({ timeout: 8000 }).catch(() => {});
		// the desktop pass leaves two side chats (its own and the stashed one), so the phone pass sees three, its own the newest
		check(`${label}: the files pane lists the side chat, newest first`, await row.count() === (label === 'desktop' ? 1 : 3) && new RegExp(word).test(await row.first().textContent().catch(() => '')), await row.count() + ' rows');
		await page.screenshot({ path: `/tmp/sidechat-${label}-pane.png` });
		await row.first().click().catch(() => {});
		await page.locator('#btw:not([hidden]) .btw-a').first().waitFor({ timeout: 10000 }).catch(() => {});
		check(`${label}: a tap shows it again`, /papaya/i.test(await page.locator('#btw .btw-body').textContent().catch(() => '')));
		check(`${label}: the pane ${label === 'phone' ? 'closes on a phone' : 'stays open beside'}`, label === 'phone' ? !(await page.locator('.fsec[data-sec="sides"]').isVisible().catch(() => false)) : await page.locator('.fsec[data-sec="sides"]').isVisible());
		await page.reload(); await page.waitForTimeout(1500);
		await page.locator('#btw:not([hidden]) .btw-a').first().waitFor({ timeout: 10000 }).catch(() => {});
		check(`${label}: a reload brings the card back`, /papaya/i.test(await page.locator('#btw .btw-body').textContent().catch(() => '')));
		if (label === 'phone') {
			const fits = await page.evaluate(() => { const b = document.querySelector('#btw .btw-head'); return b && b.scrollWidth <= b.clientWidth + 1 && [...b.querySelectorAll('button')].every((x) => x.getBoundingClientRect().right <= innerWidth); });
			check('phone: the card header fits', fits);
			await page.click('#btw .btw-close');
		} else {
			const side = (await api('GET', `/api/sessions/${a}/sides`)).sides?.[0]?.id;
			await page.click('#btw .btw-open');
			await page.waitForFunction((x) => /#\/s\//.test(location.hash) && !location.hash.includes(x[0]) && !location.hash.includes(x[1]), [a, side], { timeout: 15000 }).catch(() => {});
			const nid = (await page.evaluate(() => location.hash)).replace(/^#\/s\//, '');
			check('desktop: Open in new chat goes to a fresh chat', nid && nid !== a && nid !== side, nid);
			check('desktop: it is in the sidebar', await until(async () => (await page.locator(`#sessions .srow[data-id="${nid}"]`).count()) > 0, 8000));
			check('desktop: its first message is the side Q&A', await until(async () => /Side question:/.test(await page.locator('#log').textContent()) && /PAPAYA/i.test(await page.locator('#log .user').first().textContent().catch(() => '')), 15000));
			await page.screenshot({ path: `/tmp/sidechat-${label}-opened.png` });
			check('desktop: the side chat stays under its chat', (await api('GET', `/api/sessions/${a}/sides`)).sides.length === 1);
			check('desktop: no side card in the new chat', await page.locator('#btw').isHidden());
			await until(async () => (await api('GET', `/api/sessions/${nid}`)).status?.state === 'idle', 90_000);
			// a stashed message asked as a side chat (the side chat button on the stash bar)
			await page.goto(`${BASE}/#/s/${a}`); await page.waitForTimeout(1500);
			await page.click('#btw .btw-close').catch(() => {});
			await page.evaluate((id) => localStorage.setItem('stash:' + id, JSON.stringify([{ text: 'Reply with just the word STASHSIDE.', at: 1 }])), a);
			await page.reload(); await page.waitForTimeout(1500);
			const ask = page.locator('#stash .qitem.stashed .sside');
			check('desktop: a stashed message has the side chat button', await ask.count() === 1);
			await ask.click().catch(() => {});
			check('desktop: the stashed message became a side chat', await until(async () => /STASHSIDE/.test((await page.locator('#btw .btw-a').allTextContents()).join(' ')), 90_000));
			check('desktop: it left the stash', await page.locator('#stash .qitem.stashed').count() === 0);
			check('desktop: a second side chat under the chat', (await api('GET', `/api/sessions/${a}/sides`)).sides.length === 2);
			await page.screenshot({ path: `/tmp/sidechat-${label}-stash.png` });
			await page.click('#btw .btw-close').catch(() => {});
		}
		check(`${label}: no page errors`, !errs.length, errs.join(' | ').slice(0, 300));
		await ctx.close();
	}
} finally { await browser.close(); }
console.log(failed ? `${failed} FAILED` : 'all ok');
if (failed) process.exitCode = 1;
