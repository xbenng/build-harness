// The default folder per profile for new chats (Ben, 2026-12-03; lib/default-folder.mjs, js/folder-pick.js), end to end on a THROWAWAY
// instance, at desktop and phone widths: the prefs API (checks, per profile), POST /api/sessions with no folder lands there, App Settings →
// "Folder for new chats" → Change picks a folder, the New chat list puts it first and Enter (or a tap) starts the chat there, its last row
// changes it, and a folder that is gone shows in the warning colour while New chat falls back to Home.
// No claude turn runs (chats are made, never sent a message).
// Usage: node app/test/e2e-default-folder.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-default-folder.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
// (shots /tmp/e2e-default-folder-*.png)
import { mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-default-folder.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => null) }; };
const A = `${D}/proj-a`, B = `${D}/proj-b`;
mkdirSync(A, { recursive: true }); mkdirSync(B, { recursive: true });

// ---- the API ----
let r = await req('PUT', '/api/prefs', { newFolder: A, account: 'nobody' });
check('an unknown profile is refused', r.status === 400 && /unknown account/.test(r.j?.error), JSON.stringify(r));
r = await req('PUT', '/api/prefs', { newFolder: `${D}/nope`, account: 'personal' });
check('a folder that does not exist is refused', r.status === 400 && /no folder/.test(r.j?.error), JSON.stringify(r));
r = await req('PUT', '/api/prefs', { newFolder: A, account: 'personal' });
check('a folder saves', r.status === 200 && r.j?.ok, JSON.stringify(r));
r = await req('GET', '/api/prefs');
check('stored per profile in prefs', r.j?.newFolders?.personal === A && !('work' in (r.j?.newFolders || {})), JSON.stringify(r.j?.newFolders));
r = await req('GET', '/api/projects');
check('GET /api/projects says each profile\'s default', r.j?.defaults?.personal?.path === A && r.j.defaults.personal.missing === false && !r.j.defaults.work, JSON.stringify(r.j?.defaults));
r = await req('POST', '/api/sessions', { account: 'personal' });
check('a new chat with no folder starts in the default', r.status === 201 && r.j?.status?.cwd === A, JSON.stringify(r.j?.status?.cwd));
r = await req('POST', '/api/sessions', { account: 'work' });
check('the other profile has none: Home (which this test instance may not run in, hence 403)', r.status === 403, JSON.stringify(r));
r = await req('POST', '/api/sessions', { cwd: B, account: 'personal' });
check('a chosen folder still wins', r.status === 201 && r.j?.status?.cwd === B);

// ---- the page ----
const browser = await launch();
for (const vp of [{ width: 1300, height: 850, tag: 'desktop', phone: false }, { width: 390, height: 844, tag: 'phone', phone: true }]) {
	mkdirSync(B, { recursive: true });
	await req('PUT', '/api/prefs', { newFolder: A, account: 'personal' });
	const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, ...(vp.phone ? { isMobile: true, hasTouch: true } : {}) });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(base + '/'); await page.waitForSelector('#new', { state: 'attached' }); await page.waitForTimeout(600);
	const drawer = async () => { if (vp.phone && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await page.waitForSelector('.drawer-open', { state: 'attached', timeout: 8000 }); } };
	const tap = (sel) => (vp.phone ? page.tap(sel) : page.click(sel));
	const openSettings = async () => { await page.evaluate(() => { location.hash = '#/settings/chats'; }); await page.waitForSelector('#new-folder .acct[data-acct="personal"]', { timeout: 8000 }); }; // one page at a time since #71/#72: open at Chats
	await openSettings();
	let row = await page.textContent('#new-folder .acct[data-acct="personal"]');
	check(`${vp.tag}: Settings shows the personal default`, row.includes(A) && row.includes('Change'), row);
	const work = await page.textContent('#new-folder .acct[data-acct="work"]');
	check(`${vp.tag}: and Home for a profile with none`, /Home \(no default set\)/.test(work), work);
	await page.locator('#new-folder').scrollIntoViewIfNeeded();
	await page.screenshot({ path: `/tmp/e2e-default-folder-${vp.tag}-settings.png` });
	// Change → type the path → pick the completed folder
	await tap('#nf-change-personal'); await page.waitForSelector('#sheet .kfilter');
	const title = await page.textContent('#sheet');
	check(`${vp.tag}: Change opens the folder list for that profile`, /New personal chats start in/.test(title));
	await page.fill('#sheet .kfilter', B);
	const pick = page.locator('#sheet .optc', { hasText: 'proj-b' }).filter({ hasNotText: 'Another folder' }).first();
	await pick.waitFor({ timeout: 8000 }); await page.screenshot({ path: `/tmp/e2e-default-folder-${vp.tag}-pick.png` });
	await pick.click();
	await page.waitForFunction((b) => document.querySelector('#new-folder .acct[data-acct="personal"]')?.textContent.includes(b), B, { timeout: 8000 }).catch(() => {});
	row = await page.textContent('#new-folder .acct[data-acct="personal"]').catch(() => '');
	const toast = await page.textContent('#toast').catch(() => '');
	check(`${vp.tag}: picking saves it and Settings comes back showing it`, row.includes(B) && /New personal chats start in/.test(toast), `${row} | ${toast}`);
	check(`${vp.tag}: saved on the server`, (await req('GET', '/api/prefs')).j?.newFolders?.personal === B);
	await page.keyboard.press('Escape'); await page.waitForTimeout(400);
	// New chat: account first (two profiles, no account chip), then the folder list with the default first and selected
	const openNew = async () => { await drawer(); await tap('#new'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await page.waitForSelector('#sheet .optc'); if (/New chat as/.test(await page.textContent('#sheet'))) { await page.locator('#sheet .optc', { hasText: 'personal' }).first().click(); } await page.waitForFunction(() => /New personal chat in/.test(document.querySelector('#sheet')?.textContent || '')); };
	await openNew();
	const list = await page.$$eval('#sheet .optc', (xs) => xs.map((x) => ({ t: x.textContent, hl: x.classList.contains('hl') })));
	const hl = list.find((x) => x.hl);
	check(`${vp.tag}: New chat preselects the default folder, marked default`, hl && hl.t.includes('proj-b') && /default/.test(hl.t) && list[1] === hl, JSON.stringify(list.slice(0, 3)));
	check(`${vp.tag}: and ends with a row to change it`, /Change default folder/.test(list.at(-1)?.t || ''), list.at(-1)?.t);
	await page.screenshot({ path: `/tmp/e2e-default-folder-${vp.tag}-new.png` });
	if (vp.phone) await page.locator('#sheet .optc.hl').tap(); else await page.keyboard.press('Enter');
	await page.waitForFunction(() => /^#\/s\/[0-9a-f-]{36}$/.test(location.hash), null, { timeout: 8000 }).catch(() => {});
	const id = (await page.evaluate(() => location.hash)).slice(4);
	const st = id && (await req('GET', `/api/sessions/${id}`)).j?.status;
	check(`${vp.tag}: ${vp.phone ? 'a tap' : 'Enter'} starts the chat in the default folder`, st?.cwd === B, `${id} ${st?.cwd}`);
	// the list's last row changes it too
	await openNew();
	await page.locator('#sheet .optc', { hasText: 'Change default folder' }).click();
	await page.waitForFunction(() => /New personal chats start in/.test(document.querySelector('#sheet')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
	const hl2 = await page.$eval('#sheet .optc.hl', (x) => x.textContent).catch(() => '');
	check(`${vp.tag}: "Change default folder" opens the picker on the current one`, /New personal chats start in/.test(await page.textContent('#sheet')) && hl2.includes('the default now'), hl2);
	await page.keyboard.press('Escape'); await page.waitForTimeout(300);
	// the folder disappears: Settings warns, New chat falls back to Home
	rmSync(B, { recursive: true, force: true });
	// the existence check is cached for 5 s (lib/default-folder.mjs ttl): wait for the server to report the folder gone (the state the page reads), not a fixed 5.5 s
	for (const t = Date.now(); Date.now() - t < 20_000 && (await req('GET', '/api/projects')).j?.defaults?.personal?.missing !== true;) await new Promise((res) => setTimeout(res, 250));
	await openSettings();
	await page.waitForSelector('#new-folder .acct[data-acct="personal"] .nf-where.nf-missing', { timeout: 8000 }).catch(() => {}); // the check below still fails if it never shows
	const miss = await page.$eval('#new-folder .acct[data-acct="personal"] .nf-where', (x) => ({ t: x.textContent, warn: x.classList.contains('nf-missing'), col: getComputedStyle(x).color })).catch(() => null);
	check(`${vp.tag}: a missing folder is flagged in Settings`, miss?.warn && /is missing, so new chats start in Home/.test(miss.t), JSON.stringify(miss));
	await page.locator('#new-folder').scrollIntoViewIfNeeded(); await page.screenshot({ path: `/tmp/e2e-default-folder-${vp.tag}-missing.png` });
	await page.keyboard.press('Escape'); await page.waitForTimeout(300);
	await openNew();
	const hl3 = await page.$eval('#sheet .optc.hl', (x) => x.textContent).catch(() => '');
	check(`${vp.tag}: New chat then preselects Home, saying why`, /^Home/.test(hl3) && /is gone, so Home/.test(hl3), hl3);
	await page.keyboard.press('Escape');
	await page.close();
}
await browser.close();
if (own) execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' });
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
