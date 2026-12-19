// node test/e2e-profile-model.mjs [base] [scratch dir]: App Settings → Model for new chats is one pick per profile.
// base: a THROWAWAY instance with two accounts (personal, work), started with an empty DATA_DIR; scratch dir = its RESTRICT_CWD.
// It creates sessions (no message is sent, so no claude starts) and deletes nothing: run cleanup.mjs afterwards.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996', CWD = process.argv[3];
const EXE = SHELL_EXE;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', origin: BASE }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const chosen = async (account) => { const c = await api('POST', '/api/sessions', { cwd: CWD, account }); return c.body.status ? (c.body.status.chosen ?? null) : 'create failed ' + c.status + JSON.stringify(c.body); };

/* API */
check('no pick: a new chat has no model', await chosen('personal') === null);
let r = await api('PUT', '/api/prefs', { newModel: 'sonnet' });
check('one-for-all pick still saves', r.status === 200);
check('every profile follows it', await chosen('personal') === 'sonnet' && await chosen('work') === 'sonnet');
r = await api('PUT', '/api/prefs', { newModel: 'haiku', account: 'work' });
check('a profile pick saves', r.status === 200, JSON.stringify(r.body));
check('work chats start on it', await chosen('work') === 'haiku');
check('personal chats do not', await chosen('personal') === 'sonnet');
r = await api('PUT', '/api/prefs', { newModel: '', account: 'personal' });
check('Default for one profile overrides the one-for-all pick', r.status === 200 && await chosen('personal') === null && await chosen('work') === 'haiku');
r = await api('GET', '/api/prefs');
check('GET /api/prefs lists them', r.body.newModels?.work === 'haiku' && r.body.newModels?.personal === '' && r.body.newModel === 'sonnet', JSON.stringify(r.body.newModels));
check('unknown account is refused', (await api('PUT', '/api/prefs', { newModel: 'opus', account: 'nobody' })).status === 400);
check('a bad model name is refused', (await api('PUT', '/api/prefs', { newModel: 'a b;c', account: 'work' })).status === 400);
check('__proto__ is not an account', (await api('PUT', '/api/prefs', { newModel: 'opus', account: '__proto__' })).status === 400);

/* page */
const browser = await chromium.launch({ executablePath: EXE });
for (const phone of [false, true]) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	const tag = phone ? 'phone' : 'desktop';
	await api('PUT', '/api/prefs', { newModel: 'haiku', account: 'work' }); await api('PUT', '/api/prefs', { newModel: '', account: 'personal' });
	await page.goto(BASE + '/#/'); await sleep(1200);
	await page.evaluate(() => document.getElementById('open-settings').click()); await sleep(900);
	const chips = () => page.$$eval('.nmchips .chip-f', (els) => els.map((e) => ({ a: e.dataset.acct, on: e.classList.contains('on'), t: e.textContent })));
	const on = () => page.$eval('[role=radiogroup][aria-label^="Model for new"] .optc.on b', (e) => e.textContent).catch(() => null);
	let c = await chips();
	check(`${tag}: a chip per profile, the default one selected`, c.length === 2 && c[0].a === 'personal' && c[0].on && !c[1].on, JSON.stringify(c));
	check(`${tag}: each chip names its pick`, c[0].t === 'personalDefault' && /Haiku/i.test(c[1].t), JSON.stringify(c));
	check(`${tag}: personal shows Default`, /^Default/.test(await on() || ''), String(await on()));
	await (phone ? page.tap('.nmchips [data-acct=work]') : page.click('.nmchips [data-acct=work]')); await sleep(900);
	c = await chips();
	check(`${tag}: work chip selected, its list shows Haiku`, c[1].on && !c[0].on && /haiku/i.test(await on() || ''), String(await on()));
	// pick Sonnet for work
	const row = page.locator('[role=radiogroup][aria-label^="Model for new"] .optc', { hasText: /^Sonnet/ }).first();
	await (phone ? row.tap() : row.click()); await sleep(900);
	const p = (await api('GET', '/api/prefs')).body;
	check(`${tag}: picking a row saves it for work only`, p.newModels.work === 'sonnet' && p.newModels.personal === '', JSON.stringify(p.newModels));
	c = await chips();
	check(`${tag}: the sheet stays on work and shows the new pick`, c[1].on && /Sonnet/.test(c[1].t) && /^Sonnet/.test(await on() || ''), JSON.stringify(c));
	check(`${tag}: a new work chat starts on it`, await chosen('work') === 'sonnet' && await chosen('personal') === null);
	check(`${tag}: no page errors`, !errors.length, errors.join(' | '));
	if (!phone) await page.screenshot({ path: '/tmp/profile-model-desktop.png' }); else await page.screenshot({ path: '/tmp/profile-model-phone.png' });
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
