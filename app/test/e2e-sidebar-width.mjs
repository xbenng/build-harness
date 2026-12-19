// The sidebar remembers its width between visits (Ben, 2026-11-16; checked again 2026-11-30, task board), on a throwaway instance:
//   node app/test/e2e-sidebar-width.mjs <base>
// Desktop: a drag on the right edge resizes and saves (localStorage 'sidebar-width'), a reload restores it, the arrow keys on the
// focused edge resize and save too, a plain click hides the sidebar without changing the width. Small screens: a window narrower
// than the width allows (innerWidth - 420, 240..640) clamps the shown width without forgetting the saved one, so widening the
// window again brings it back; a reload in the narrow window also clamps. Bad stored values (huge, negative, junk) fall back to
// the limits or the 320 px default. Phone (393 px): the drawer keeps its own phone width (the saved width is a desktop setting).
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-sidebar-width.mjs <base>'); process.exit(2); }
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let fails = 0;
const ok = (cond, what, d = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${d !== '' ? '  · ' + d : ''}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const width = (page) => page.evaluate(() => Math.round(document.getElementById('drawer').getBoundingClientRect().width));
const stored = (page) => page.evaluate(() => localStorage.getItem('sidebar-width'));
const hidden = (page) => page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'));
async function drag(page, dx) {
	const b = await page.locator('#drawer-resize').boundingBox();
	const x = b.x + b.width / 2, y = b.y + b.height / 2;
	await page.mouse.move(x, y); await page.mouse.down();
	for (let i = 1; i <= 10; i++) { await page.mouse.move(x + dx * i / 10, y); await sleep(10); }
	await page.mouse.up(); await sleep(150);
}

try {
	// ---------- desktop ----------
	{
		const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
		const page = await ctx.newPage();
		page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
		await page.goto(`${BASE}/#/`); await sleep(1200);
		ok(await width(page) === 320, 'first visit: default 320 px', await width(page));
		ok(await stored(page) === null, 'first visit: nothing saved yet', await stored(page));

		await drag(page, 120);
		ok(await width(page) === 440, 'drag right 120: 440 px', await width(page));
		ok(await stored(page) === '440', 'drag saves the width', await stored(page));
		ok(!(await hidden(page)), 'a drag does not hide the sidebar');

		await page.reload(); await sleep(1200);
		ok(await width(page) === 440, 'reload: width restored', await width(page));

		await drag(page, 600);
		ok(await width(page) === 640, 'drag far right: clamped to 640 max', await width(page));
		ok(await stored(page) === '640', 'the clamped width is what is saved', await stored(page));
		await drag(page, -600);
		ok(await width(page) === 240, 'drag far left: clamped to 240 min', await width(page));
		ok(await stored(page) === '240', 'saved 240', await stored(page));

		await page.focus('#drawer-resize');
		for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
		await sleep(100);
		ok(await width(page) === 320 && await stored(page) === '320', 'ArrowRight x5 on the edge: 320 px, saved', `${await width(page)} / ${await stored(page)}`);

		await drag(page, 280); // 600
		ok(await width(page) === 600, 'drag to 600', await width(page));

		// small window: the shown width clamps to innerWidth - 420, the saved width stays
		await page.setViewportSize({ width: 1000, height: 850 }); await sleep(250);
		ok(await width(page) === 580, 'window 1000 px: shown 580 (1000 - 420)', await width(page));
		ok(await stored(page) === '600', 'window 1000 px: saved width still 600', await stored(page));
		await page.setViewportSize({ width: 900, height: 850 }); await sleep(250);
		ok(await width(page) === 480, 'window 900 px (narrowest sidebar layout): shown 480', await width(page));
		await page.setViewportSize({ width: 1400, height: 850 }); await sleep(250);
		ok(await width(page) === 600, 'window back to 1400 px: 600 again', await width(page));
		await page.setViewportSize({ width: 1000, height: 850 }); await page.reload(); await sleep(1200);
		ok(await width(page) === 580, 'reload in a 1000 px window: clamped to 580', await width(page));
		ok(await stored(page) === '600', 'and the saved 600 kept', await stored(page));
		await page.setViewportSize({ width: 1400, height: 850 }); await sleep(250);
		ok(await width(page) === 600, 'widen after that reload: 600', await width(page));

		// a plain click hides the sidebar and leaves the width alone
		const b = await page.locator('#drawer-resize').boundingBox();
		await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await sleep(250);
		ok(await hidden(page), 'a click on the edge hides the sidebar');
		ok(await stored(page) === '600', 'and keeps the saved width', await stored(page));
		await page.keyboard.press('Control+BracketLeft'); await sleep(300);
		ok(!(await hidden(page)) && await width(page) === 600, 'shown again: still 600', await width(page));

		// bad stored values
		for (const [v, want] of [['99999', 640], ['-50', 240], ['junk', 320], ['', 320]]) {
			await page.evaluate((x) => localStorage.setItem('sidebar-width', x), v);
			await page.reload(); await sleep(1000);
			ok(await width(page) === want, `stored '${v}': shown ${want}`, await width(page));
		}
		await page.evaluate(() => localStorage.setItem('sidebar-width', '520'));
		await ctx.close();
	}
	// ---------- phone ----------
	{
		const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
		await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('sidebar-width', '520'); } });
		const page = await ctx.newPage();
		page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
		await page.goto(`${BASE}/#/`); await sleep(1200);
		await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(400);
		const w = await width(page);
		ok(w > 0 && w <= 393, 'phone: the drawer fits the screen (its own phone width, not the saved 520)', w);
		ok(await page.locator('#drawer-resize').isHidden(), 'phone: no resize edge');
		ok(await stored(page) === '520', 'phone: the saved desktop width is left alone', await stored(page));
		await page.setViewportSize({ width: 1400, height: 850 }); await sleep(300);
		ok(await width(page) === 520, 'same browser widened to desktop: the saved 520', await width(page));
		await ctx.close();
	}
} finally { await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
