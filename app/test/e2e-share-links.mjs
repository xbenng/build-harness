// Links to one transcript item, private and public, and the chat sheet's sharing rows (Ben, 2026-12-10; js/item-links.js,
// js/share-sheet.js, public/share/share.js). Against a THROWAWAY instance with a share listener:
//   X=$(mktemp -d /tmp/build-test-XXXX); eval "$(app/test/instance.sh start PROJECTS_DIR=$X RESTRICT_CWD=$X SHARE_PORT=<free port>)"
//   node app/test/e2e-share-links.mjs "$BASE" "http://127.0.0.1:<port>" "$X"
// Plants one long conversation (an early message, reply and Bash step far above the latest stretch, so they need the older history)
// under ~/.claude/projects/<scratch>-* (instance.sh stop / cleanup.mjs removes it). Leaves the public-links switch OFF. Shots in /tmp/e2e-share-links.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { chromium } from './lib/browser.mjs';
const pw = { chromium }; // Playwright as lib/browser.mjs finds it (PLAYWRIGHT_DIR, else this checkout's node_modules)
const [BASE, SHARE, X] = process.argv.slice(2);
const D = X && fs.realpathSync(X);
if (!BASE || !SHARE || !D || !D.startsWith('/tmp/')) { console.error('usage: node test/e2e-share-links.mjs <base> <share base> <scratch dir under /tmp>'); process.exitCode = 2; }
else {
const OUT = '/tmp/e2e-share-links'; fs.mkdirSync(OUT, { recursive: true });
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { origin: BASE, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };

// ---- the planted chat: an early message, its reply and a Bash step, then 120 more exchanges
const SID = randomUUID(), cwd = path.join(D, 'links-' + SID.slice(0, 8)); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(proj, { recursive: true });
const file = path.join(proj, SID + '.jsonl'); let parent = null, t = Date.now() - 60 * 60_000;
const line = (type, content, extra = {}) => { const uuid = randomUUID(); const message = type === 'user' ? { role: 'user', content } : { role: 'assistant', model: 'claude-haiku-4-5-20251001', id: 'msg_' + uuid.slice(0, 8), content };
	fs.appendFileSync(file, JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra }) + '\n'); parent = uuid; return uuid; };
const EARLY_Q = line('user', [{ type: 'text', text: 'EARLY question about the deep link target' }]);
const TOOL = 'toolu_01DeepLinkStepXyZ';
line('assistant', [{ type: 'tool_use', id: TOOL, name: 'Bash', input: { command: 'echo deep-link-step' } }]);
line('user', [{ type: 'tool_result', tool_use_id: TOOL, content: 'deep-link-step' }]);
const EARLY_R = line('assistant', [{ type: 'text', text: 'EARLY reply that a link points at.' }]);
for (let i = 0; i < 120; i++) { line('user', [{ type: 'text', text: `Q${i} filler question` }]); line('assistant', [{ type: 'text', text: `Answer ${i}. ` + 'Long enough to take some room on the screen. '.repeat(4) }]); }
// the last reply is Markdown with a code block and a table: Copy message gives its plain text, without each code block's Copy label
line('user', [{ type: 'text', text: 'Q rich' }]);
line('assistant', [{ type: 'text', text: '## Plan\n\n- **one** step\n- see [the doc](https://e.com/d)\n\n```js\nlet a = 1 < 2;\n```\n\n| k | v |\n|---|---|\n| a | 1 |' }]);
const RICH_TEXT = 'Plan\n\n\u2022 one step\n\u2022 see the doc (https://e.com/d)\n\nlet a = 1 < 2;\n\nk\tv\na\t1';
const LAST_R = parent;
for (let i = 0; i < 40; i++) { const r = await fetch(`${BASE}/api/sessions/${SID}`, { headers: { origin: BASE } }); if (r.status === 200) break; await sleep(500); }

const b = await pw.chromium.launch({ executablePath: exe });
try {
	const inView = (p, sel) => p.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(), L = (document.getElementById('log') || document.scrollingElement).getBoundingClientRect(); return r.bottom > L.top && r.top < L.bottom; }, sel);
	const flashed = (p, sel) => p.waitForFunction((s) => document.querySelector(s)?.classList.contains('pinflash'), sel, { timeout: 8000 }).then(() => true, () => false);
	const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] });
	await ctx.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));

	// ---- private deep link, cold load: his early message (not in the first stretch)
	await p.goto(`${BASE}/#/s/${SID}/${EARLY_Q}`);
	const sel = `#log .user[data-pin="${EARLY_Q}"]`;
	check('cold load: the early message is found (older history loaded)', await p.waitForSelector(sel, { timeout: 20000 }).then(() => true, () => false));
	check('it flashes', await flashed(p, sel));
	await sleep(400);
	check('it is scrolled into view', await inView(p, sel));
	check('the address is the plain chat route again', await p.evaluate(() => location.hash) === `#/s/${SID}`, await p.evaluate(() => location.hash));
	await p.screenshot({ path: `${OUT}/private-msg.png` });

	// ---- the same chat, already open: a link to the Bash step inside a folded turn, then to a reply
	await p.evaluate((h) => { location.hash = h; }, `#/s/${SID}/${TOOL}`);
	const ssel = `#log .step[data-step="${TOOL}"]`;
	check('step link: found and flashed', await flashed(p, ssel));
	check('its turn is unfolded and the step open', await p.evaluate((s) => { const el = document.querySelector(s); return Boolean(el && !el.closest('.steps')?.hidden && !el.querySelector(':scope > .detail')?.hidden); }, ssel));
	check('the step shows its command', /deep-link-step/.test(await p.locator(ssel).innerText()));
	await p.evaluate((h) => { location.hash = h; }, `#/s/${SID}/${EARLY_R}.0`);
	check('reply link (<uuid>.0): found and flashed', await flashed(p, `#log .prose[data-pin="${EARLY_R}:0"]`));
	await p.evaluate((h) => { location.hash = h; }, `#/s/${SID}/${randomUUID()}`);
	check('a link to a message that is not there says so', await p.waitForFunction(() => /no longer in this chat/.test(document.getElementById('toasts')?.innerText || document.body.innerText), null, { timeout: 8000 }).then(() => true, () => false));

	// ---- a reply's ⋯ menu: Copy link
	const last = p.locator(`#log .prose[data-pin="${LAST_R}:0"]`);
	await last.scrollIntoViewIfNeeded(); await last.hover(); await sleep(200);
	check('a reply has its ⋯ button (shown on hover)', await last.locator('.mmore').isVisible());
	await last.locator('.mmore').click();
	await p.waitForSelector('#sheet .optc', { timeout: 5000 });
	const names = await p.locator('#sheet .optc b').allInnerTexts();
	check('its menu lists the link actions', names.includes('Copy link to this reply') && names.includes('Copy public link to it'), names.join(' | '));
	check('Copy message is first in a reply\u2019s menu', names[0] === 'Copy message', names.join(' | '));
	await p.locator('#sheet .optc', { hasText: 'Copy message' }).click(); await sleep(300);
	const msgClip = await p.evaluate(() => navigator.clipboard.readText()).catch(() => '');
	check('Copy message copies the reply as plain text (no Copy label, no Markdown marks)', msgClip === RICH_TEXT, JSON.stringify(msgClip));
	check('it says so', await p.waitForFunction(() => /Message copied/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 3000 }).then(() => true, () => false));
	await last.hover(); await last.locator('.mmore').click(); await p.waitForSelector('#sheet .optc', { timeout: 5000 });
	await p.locator('#sheet .optc', { hasText: 'Copy link to this reply' }).click(); await sleep(300);
	const clip = await p.evaluate(() => navigator.clipboard.readText()).catch(() => '');
	check('Copy link copies the private link to that reply', clip === `${BASE.replace(/\/$/, '')}/#/s/${SID}/${LAST_R}.0`, clip);
	// right-click on a step's head opens the same menu
	await p.evaluate((h) => { location.hash = h; }, `#/s/${SID}/${TOOL}`); await flashed(p, ssel);
	await p.locator(`${ssel} > .shead`).click({ button: 'right' });
	check('right-click on a step: its menu', await p.waitForSelector('#sheet .optc', { timeout: 5000 }).then(async () => /Copy link to this step/.test(await p.locator('#sheet').innerText()), () => false));
	check('a step\u2019s menu has no Copy message', !/Copy message/.test(await p.locator('#sheet').innerText()));
	await p.keyboard.press('Escape'); await sleep(200);

	// ---- the chat's settings sheet: separate rows
	await p.click('#titlebox'); await p.waitForSelector('#share-link', { timeout: 8000 });
	check('Mark is its own row', await p.locator('#sheet #mark-row').count() === 1);
	check('Public link is its own row, Off', await p.waitForFunction(() => document.querySelector('#share-link .mstate')?.textContent === 'Off', null, { timeout: 8000 }).then(() => true, () => false));
	check('no More group any more', await p.locator('#sheet details.moresec').count() === 0);
	check('rows are closed until tapped', await p.locator('#share-link-body').isHidden());
	await p.click('#share-link'); await p.click('#share-make');
	await p.waitForSelector('#share-url', { timeout: 8000 });
	check('made: the row says On… and shows the link with Copy', /^On/.test(await p.locator('#share-link .mstate').innerText()) && await p.locator('#share-copy').isVisible());
	check('Suggestions and Desktops rows appear with a link', await p.locator('#share-sug').isVisible() && await p.locator('#share-desks').isVisible());
	await p.screenshot({ path: `${OUT}/sheet-rows.png` });
	const url = await p.inputValue('#share-url'), tok = new URL(url, 'http://x').pathname;
	await p.keyboard.press('Escape');

	// ---- public deep links
	await api('PUT', '/api/share', { enabled: true });
	const v = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
	const verrs = []; v.on('pageerror', (e) => verrs.push(e.message));
	await v.goto(`${SHARE}${tok}#${EARLY_Q}`);
	const vsel = `#log .user[data-ref="${EARLY_Q}"]`;
	check('public: the early message is found (earlier stretches loaded)', await v.waitForSelector(vsel, { timeout: 20000 }).then(() => true, () => false));
	check('public: it flashes and is in view', await flashed(v, vsel) && await inView(v, vsel));
	await v.screenshot({ path: `${OUT}/public-msg.png` });
	await v.evaluate((r) => { location.hash = r; }, TOOL);
	check('public: a step link opens its turn and the step', await flashed(v, `#log .step[data-k="${TOOL}"]`) && await v.evaluate((t) => !document.querySelector(`#log .step[data-k="${t}"] > .detail`)?.hidden, TOOL));
	await v.evaluate((r) => { location.hash = r; }, `${EARLY_R}.0`);
	check('public: a reply link', await flashed(v, `#log [data-ref="${EARLY_R}.0"]`));
	await v.evaluate((r) => { location.hash = r; }, randomUUID());
	check('public: an item from anywhere else finds nothing and says so', await v.waitForSelector('.dlmiss', { timeout: 15000 }).then(() => true, () => false));
	check('public: no page errors', verrs.length === 0, verrs.join(' | '));

	// ---- no public link yet: Copy public link / Share public link ask to make one (Ben, 2026-12-14), then copy it with the item's ref
	await api('POST', `/api/sessions/${SID}/share`, { on: false });
	await p.bringToFront(); await p.evaluate((h) => { location.hash = h; }, `#/s/${SID}/${LAST_R}.0`); await sleep(800);
	const lr = p.locator(`#log .prose[data-pin="${LAST_R}:0"]`); await lr.scrollIntoViewIfNeeded(); await lr.hover(); await sleep(200);
	await lr.locator('.mmore').click(); await p.waitForSelector('#sheet .optc', { timeout: 5000 }); await sleep(300);
	check('the entry says it asks to make one when there is none', /asks to make one if the chat has none/.test(await p.locator('#sheet .optc', { hasText: 'Copy public link to it' }).innerText()));
	await p.locator('#sheet .optc', { hasText: 'Copy public link to it' }).click();
	check('no link: picking it asks to make the chat\u2019s public link', await p.waitForSelector('#confirm-ok', { timeout: 5000 }).then(async () => (await p.content()).includes('Make a public link for this chat?'), () => false));
	await p.click('#confirm-ok'); await sleep(800);
	const made = (await api('GET', '/api/share')).links.find((l) => l.id === SID);
	check('saying yes makes the link', Boolean(made?.url));
	const clip2 = await p.evaluate(() => navigator.clipboard.readText()).catch(() => '');
	check('and copies it, opening at that reply', made && clip2 === `${made.url}#${LAST_R}.0`, clip2);
	await api('POST', `/api/sessions/${SID}/share`, { on: false });
	await lr.hover(); await lr.locator('.mmore').click(); await p.waitForSelector('#sheet .optc', { timeout: 5000 }); await sleep(300);
	await p.locator('#sheet .optc', { hasText: 'Copy public link to it' }).click(); await p.waitForSelector('#confirm-ok', { timeout: 5000 });
	await p.click('#confirm-cancel'); await sleep(500);
	check('saying no makes nothing', !(await api('GET', '/api/share')).links.some((l) => l.id === SID));

	// ---- tidy: link off, switch off
	await api('POST', `/api/sessions/${SID}/share`, { on: false }); await api('PUT', '/api/share', { enabled: false });
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally { await b.close(); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
}
