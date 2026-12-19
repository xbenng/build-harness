// Usage: node app/test/e2e-profile-colors.mjs <throwaway base> [shot dir]
// A colour per profile (Ben, 2026-11-17): every chat row carries its profile's tag (personal too), a profile with a colour of its own
// tints its tag and its filter chip, App Settings → Profile colours sets it, and a second open page follows over the feed.
// Leaves the instance's prefs as it found them (no colours).
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, dir = '/tmp/e2e-profile-colors'] = process.argv.slice(2); mkdirSync(dir, { recursive: true });
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const put = (account, color) => fetch(base + '/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ acctColor: { account, color } }) });
await put('personal', ''); await put('work', '#2fc6b3');
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 } });
const p = await ctx.newPage(), q = await ctx.newPage(); const errs = []; for (const x of [p, q]) x.on('pageerror', (e) => errs.push(e.message));
await p.goto(base); await q.goto(base); await p.waitForTimeout(2500); await q.waitForTimeout(500);
const rows = () => p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].slice(0, 60).map((r) => { const t = r.querySelector('.acctag'); return t ? { a: t.textContent, ac: t.style.getPropertyValue('--ac') } : null; }));
let r = await rows();
ok(r.length > 0 && r.every(Boolean), `every row has a profile tag (${r.filter(Boolean).length}/${r.length})`);
ok(r.some((x) => x?.a === 'personal'), 'personal chats are tagged too');
ok(r.filter((x) => x?.a === 'work').every((x) => x.ac === '#2fc6b3'), 'work tags carry work\'s colour');
ok(r.filter((x) => x?.a === 'personal').every((x) => !x.ac), 'personal tags have no colour of their own yet');
const chip = await p.evaluate(() => document.querySelector('#chips-acct .acct-work')?.style.getPropertyValue('--ac'));
ok(chip === '#2fc6b3', `work's filter chip has its colour (${chip})`);
const [col, plain] = await p.evaluate(() => [getComputedStyle(document.querySelector('#sessions .acctag[style*="--ac"]')).color, getComputedStyle(document.querySelector('#sessions .acctag:not([style])')).color]);
ok(col && col !== plain, `a coloured tag is drawn in its colour (${col} vs ${plain})`);
// App Settings → Profile colours: Coral for personal
await p.click('#open-settings'); await p.waitForSelector('#app-settings'); await p.waitForTimeout(400);
ok(await p.locator('#sheet h3', { hasText: 'Profile colours' }).count() === 1, 'App Settings has Profile colours');
const prow = p.locator('.acolrow', { has: p.locator('.acctag', { hasText: /^personal$/ }) });
await prow.locator('.accsw[title="Coral"]').click(); await p.waitForTimeout(800);
await p.screenshot({ path: `${dir}/settings.png` });
const saved = (await (await fetch(base + '/api/prefs')).json()).acctColors;
ok(saved?.personal === '#ff8a5c' && saved?.work === '#2fc6b3', `saved for all browsers (${JSON.stringify(saved)})`);
ok(await prow.locator('.accsw.on[title="Coral"]').count() === 1, 'the picked swatch is marked');
await p.keyboard.press('Escape'); await p.waitForTimeout(300);
r = await rows(); ok(r.filter((x) => x?.a === 'personal').every((x) => x.ac === '#ff8a5c'), 'personal tags turn coral at once');
const rq = await q.evaluate(() => [...document.querySelectorAll('#sessions .acctag')].filter((t) => t.textContent === 'personal').slice(0, 20).every((t) => t.style.getPropertyValue('--ac') === '#ff8a5c'));
ok(rq, 'the other open page follows without a reload');
await p.screenshot({ path: `${dir}/sidebar.png`, clip: { x: 0, y: 0, width: 330, height: 820 } });
// back to the accent
await p.click('#open-settings'); await p.waitForSelector('#app-settings'); await p.waitForTimeout(300);
await p.locator('.acolrow', { has: p.locator('.acctag', { hasText: /^personal$/ }) }).locator('.accsw[title="Accent colour"]').click(); await p.waitForTimeout(800);
const s2 = (await (await fetch(base + '/api/prefs')).json()).acctColors;
ok(!s2?.personal, `Accent colour clears personal's own colour (${JSON.stringify(s2)})`);
await p.reload(); await p.waitForTimeout(1500);
r = await rows(); ok(r.filter((x) => x?.a === 'personal').every((x) => !x.ac) && r.filter((x) => x?.a === 'work').every((x) => x.ac === '#2fc6b3'), 'after a reload: personal plain, work teal');
// the open chat's accent is its identicon's colour (Ben, 2026-11-17: "or it should actually follow the identicon color")
const HUES = [4, 28, 46, 78, 140, 168, 190, 212, 238, 268, 300, 334];
const identHex = (id) => { let x = 2166136261; for (let i = 0; i < id.length; i++) { x ^= id.charCodeAt(i); x = Math.imul(x, 16777619); } const hue = HUES[(x >>> 0) % 12];
	const s = .72, l = .66, c = (1 - Math.abs(2 * l - 1)) * s, hp = hue / 60, xx = c * (1 - Math.abs(hp % 2 - 1)), m = l - c / 2; // the textbook HSL formula, independent of the page's
	const [r, g, b] = hp < 1 ? [c, xx, 0] : hp < 2 ? [xx, c, 0] : hp < 3 ? [0, c, xx] : hp < 4 ? [0, xx, c] : hp < 5 ? [xx, 0, c] : [c, 0, xx];
	return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join(''); };
const list = (await (await fetch(base + '/api/sessions')).json()).sessions;
const wk = list.find((s) => s.account === 'work'), other = list.find((s) => s.account === 'personal' && identHex(s.id) !== (wk && identHex(wk.id)));
const acc = () => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase());
const near = (a, b) => a && b && a.length === 7 && [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 1);
if (wk && other) {
	await p.evaluate((id) => { location.hash = '#/s/' + id; }, wk.id); await p.waitForTimeout(1500);
	ok(near(await acc(), identHex(wk.id)), `a chat's accent is its identicon colour (${await acc()} vs ${identHex(wk.id)})`);
	const ptag = await p.evaluate(() => { const t = [...document.querySelectorAll('#sessions .acctag')].find((x) => x.textContent === 'personal'); return t && getComputedStyle(t).color; });
	ok(ptag === 'rgb(130, 134, 255)', `colourless profile tags keep the browser's accent inside a chat (${ptag})`);
	await p.evaluate((id) => { location.hash = '#/s/' + id; }, other.id); await p.waitForTimeout(1500);
	ok(near(await acc(), identHex(other.id)), `another chat takes its own identicon colour (${await acc()} vs ${identHex(other.id)})`);
	await p.click('#open-jobs'); await p.waitForTimeout(800); // the real button, an icon in the sidebar foot (2026-11-30): go() changes the address with replaceState, no hashchange
	ok(await acc() === '#8286ff', `the jobs view keeps the browser's accent (${await acc()})`);
} else ok(false, 'needs a work chat and a personal chat with a different mark colour');
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await put('work', ''); await b.close(); console.log('shots in', dir);
