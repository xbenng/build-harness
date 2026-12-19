// node test/e2e-autorename-button.mjs <base> <scratch dir>: the chat settings sheet's Auto-rename button, at phone width. On a THROWAWAY
// instance: makes one chat, has one real (cheap, the instance's DEFAULT_MODEL) turn about a made-up topic, opens the sheet from the title,
// checks the name field shares its row with only the Auto-rename icon (the Rename button is gone, Enter/blur commits), taps Auto-rename (the same POST /autoname as /rename alone) and
// checks the header, the server and the toast. Shots: /tmp/e2e-autorename-{sheet,after}.png
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', CWD = process.argv[3];
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = async (method, url, body) => { const r = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const { j: { id } } = await api('POST', '/api/sessions', { cwd: CWD }); if (!id) { console.log('FAIL create session'); process.exit(1); }

const browser = await chromium.launch({ executablePath: EXE });
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await page.waitForTimeout(800);
await page.fill('#input', 'Reply in one short sentence: which planet is known as the red planet? Then name one of its two moons.');
await page.locator('#send').tap(); // on a phone Enter is a new line
const idle = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { const s = (await api('GET', `/api/sessions/${id}`)).j.status; if (s && s.state === 'idle' && !s.queued?.length) return true; await page.waitForTimeout(1000); } return false; };
await page.waitForTimeout(1500);
check('the turn finished', await idle(120_000));
await page.waitForTimeout(800);
const title = () => page.evaluate(() => document.getElementById('title').textContent);
const t0 = await title();

await page.locator('#titlebox').tap(); await page.waitForSelector('#sheet:not([hidden]) .namerow');
await page.waitForTimeout(400);
const lay = await page.evaluate(() => {
	const n = document.querySelector('#sheet .namerow'), f = n.querySelector('input.field'), b = document.querySelector('#sheet .chatbtns');
	const fr = f.getBoundingClientRect(), nr = n.getBoundingClientRect(), br = b.getBoundingClientRect();
	return { kids: n.children.length, fieldW: Math.round(fr.width), rowW: Math.round(nr.width), below: br.top >= fr.bottom, btns: [...document.querySelectorAll('#sheet .chatbtns .btn')].map((x) => [x.textContent, Math.round(x.getBoundingClientRect().top)]), auto: n.querySelector('.autoname')?.title, rename: [...document.querySelectorAll('#sheet button')].some((x) => x.textContent === 'Rename') };
});
check('phone: the name field shares its row only with the Auto-rename icon', lay.kids === 2 && lay.fieldW >= lay.rowW - 60 && lay.fieldW > 280, JSON.stringify(lay));
check('phone: the button rows sit below the field', lay.below, JSON.stringify(lay.btns));
check('phone: Auto-rename is the icon ("Name it from the chat") and there is no Rename button', lay.auto === 'Name it from the chat' && !lay.rename);
await page.locator('#sheet').screenshot({ path: '/tmp/e2e-autorename-sheet.png' });

const answer = page.waitForResponse((r) => r.url().endsWith(`/api/sessions/${id}/autoname`), { timeout: 90_000 });
await page.locator('#sheet .namerow .autoname').tap();
const t1 = (await (await answer).json()).title;
await page.waitForFunction((t) => document.getElementById('title').textContent === t, t1, { timeout: 5000 }).catch(() => {});
check('Auto-rename gives a new title from the chat', Boolean(t1) && /mars|red planet|planet|moon|phobos|deimos/i.test(t1) && (await title()) === t1, `${t0} -> ${t1}, header ${await title()}`);
check('…the sheet closed', await page.locator('#sheet').isHidden());
check('…the toast says so', (await page.evaluate(() => document.getElementById('toast').textContent)).includes(t1));
check('…and the server has it', (await api('GET', `/api/sessions/${id}`)).j.status?.title === t1);
await page.screenshot({ path: '/tmp/e2e-autorename-after.png' });
check('no page errors', !errors.length, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
