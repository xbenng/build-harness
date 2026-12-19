// Usage: node app/test/e2e-shine.mjs <throwaway base> [session id] [shot dir]
// The Shine polish layer (end of app.css): always on since Classic and Flat were dropped (2026-11-18). A browser that
// still holds the old Flat / Classic choice in localStorage ("stale") gets the same look, and the keys are cleared.
// Sheets end in the same place either way; the busy line shows only while a chat works.
// Screenshots of both looks, desktop and phone, go to the shot dir (default /tmp/e2e-shine).
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base, sidArg, dir = '/tmp/e2e-shine'] = process.argv.slice(2); mkdirSync(dir, { recursive: true });
const b = await chromium.launch({ executablePath: SHELL_EXE });
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sid = sidArg || (await (await fetch(base + '/api/sessions')).json()).sessions.find((s) => s.state !== 'running')?.id;
const VIEWS = { desktop: { viewport: { width: 1280, height: 820 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } };
const rects = {};
for (const [vn, vopt] of Object.entries(VIEWS)) for (const look of ['shine', 'stale']) {
	const ctx = await b.newContext(vopt); const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	if (look === 'stale') await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('shine', '0'); localStorage.setItem('theme', 'classic'); } });
	await p.goto(`${base}/#/s/${sid}`); await p.waitForTimeout(2500);
	const has = await p.evaluate(() => [document.documentElement.classList.contains('shine'), document.documentElement.dataset.theme, localStorage.getItem('shine'), localStorage.getItem('theme')]);
	ok(has[0] && has[1] === 'obsidian' && has[2] == null && has[3] == null, `${vn} ${look}: Obsidian + Shine, old keys cleared (${has})`);
	await p.click('#input'); await p.waitForTimeout(350);
	const glow = await p.evaluate(() => getComputedStyle(document.querySelector('.box')).boxShadow);
	ok(/ 0px 0px 0px 3px/.test(glow), `${vn} ${look}: message box has its focus halo`);
	await p.screenshot({ path: `${dir}/${vn}-${look}-chat.png` });
	// busy line under the header
	await p.evaluate(() => document.documentElement.classList.add('chatbusy')); await p.waitForTimeout(600);
	const line = await p.evaluate(() => { const c = getComputedStyle(document.getElementById('top'), '::after'); return c.content === 'none' ? 0 : Number(c.opacity); });
	ok(line > 0.5, `${vn} ${look}: busy line opacity ${line}`);
	await p.evaluate(() => document.documentElement.classList.remove('chatbusy'));
	if (vn === 'desktop' && look === 'shine') { // leaving the chat must not leave the line sweeping on the empty page
		await p.evaluate(() => { document.documentElement.classList.add('chatbusy'); location.hash = '#/'; }); await p.waitForTimeout(600);
		ok(!(await p.evaluate(() => document.documentElement.classList.contains('chatbusy'))), `${vn} ${look}: busy line cleared on leaving the chat`);
		await p.goto(`${base}/#/s/${sid}`); await p.waitForTimeout(1500);
		const arm = await p.evaluate(async () => { const w = document.querySelector('.srow-wrap:has(.srow.current)'); if (!w) return 'no current row'; w.classList.add('armed'); await new Promise((r) => setTimeout(r, 400)); const c = getComputedStyle(w.querySelector('.srow')).boxShadow; w.classList.remove('armed'); return c; });
		ok(/inset/.test(arm) && /3px/.test(arm), `${vn} ${look}: an armed open-chat row keeps its red stripe (${arm})`);
	}
	// meters and bars (Ben: "what about status and usage bars?")
	if (vn === 'desktop') {
		const bars = await p.evaluate(() => {
			const box = document.createElement('div'); box.innerHTML = '<div class="hostbar"><div class="hm"><div class="ubar"><i style="width:40%"></i></div></div><div class="hm warn"><div class="ubar"><i style="width:80%"></i></div></div></div><div class="prow"><div class="ptrack"><i style="width:50%"></i></div></div>';
			document.getElementById('drawer').append(box);
			const [n, w] = box.querySelectorAll('.ubar'), pi = box.querySelector('.ptrack i');
			const r = { track: getComputedStyle(n.querySelector('i')).backgroundImage, plain: getComputedStyle(n).backgroundColor, warn: getComputedStyle(w).backgroundColor, sheen: getComputedStyle(pi, '::after').animationName };
			box.remove(); return r;
		});
		ok(/gradient/.test(bars.track), `${vn} ${look}: meter fill is a gradient`);
		ok(bars.warn !== bars.plain, `${vn} ${look}: a meter at 75 %+ tints its track (${bars.plain} vs ${bars.warn})`);
		ok(bars.sheen === 'shine-bar', `${vn} ${look}: running progress bar sheen ${bars.sheen}`);
		const hb = await p.evaluate(async () => { const a = document.querySelector('#hostbar .hm .ubar i'); await new Promise((r) => setTimeout(r, 6500)); return !!a && a === document.querySelector('#hostbar .hm .ubar i') && a.isConnected; });
		ok(hb, `${vn} ${look}: host meters are updated in place between polls`);
	}
	// App Settings: where the sheet ends up; no Theme or Polish pickers any more
	if (vn === 'phone') { await p.click('#menu'); await p.waitForTimeout(400); }
	await p.click('#open-settings'); await p.waitForSelector('#app-settings'); await p.waitForTimeout(700);
	const r = await p.locator('#sheet').boundingBox(); rects[`${vn}-${look}`] = r;
	await p.screenshot({ path: `${dir}/${vn}-${look}-sheet.png` });
	ok(await p.locator('#sheet h3', { hasText: /^(Theme|Polish)/ }).count() === 0, `${vn} ${look}: App Settings has no Theme or Polish`);
	if (vn === 'phone') { // the drawer open, for the sidebar look
		await p.click('#sheet-scrim', { force: true, position: { x: 195, y: 40 } }); // above the sheet: its centre is covered by the sheet await p.waitForTimeout(400);
		if (!(await p.locator('#app.drawer-open').count())) { await p.click('#menu'); await p.waitForTimeout(400); }
		await p.screenshot({ path: `${dir}/${vn}-${look}-drawer.png` });
	}
	ok(!errs.length, `${vn} ${look}: no page errors ${errs.join(' | ')}`);
	await ctx.close();
}
for (const vn of Object.keys(VIEWS)) { const a = rects[`${vn}-shine`], f = rects[`${vn}-stale`]; ok(a && f && ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - f[k]) < 1.5), `${vn}: sheet ends in the same place with and without Shine (${JSON.stringify(a)} vs ${JSON.stringify(f)})`); }
await b.close();
console.log('shots in', dir);
