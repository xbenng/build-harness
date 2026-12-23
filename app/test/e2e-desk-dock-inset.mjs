// The desktop docked beside the chat keeps its bar clear of the status bar (Ben's iPad, 2026-12-23: "desktop header buttons are
// inaccessible"): build is drawn under the status bar, and inside the dock's frame env(safe-area-inset-top) is 0, so the dock itself
// must start below the inset. Emulates a 24 px inset (CDP Emulation.setSafeAreaInsetsOverride) at iPad portrait, landscape and split sizes.
//   node app/test/e2e-desk-dock-inset.mjs <base> [screenshot.png]
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [BASE, SHOT] = process.argv.slice(2);
if (!BASE) { console.error('usage: e2e-desk-dock-inset.mjs <base> [shot.png]'); process.exitCode = 2; throw new Error('no base'); }
const INSET = 24;
let fails = 0;
const ok = (c, w) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); if (!c) fails++; };
const browser = await chromium.launch({ executablePath: SHELL_EXE });
try {
	for (const [name, w, hgt] of [['iPad portrait', 820, 1180], ['iPad landscape', 1180, 820], ['iPad split view', 507, 1180]]) {
		const page = await browser.newPage({ viewport: { width: w, height: hgt }, hasTouch: true });
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: INSET, topMax: INSET, left: 0, leftMax: 0, bottom: 20, bottomMax: 20, right: 0, rightMax: 0 } });
		await page.goto(`${BASE}/`);
		await page.waitForSelector('#chat'); await page.waitForLoadState('load'); // (never networkidle: the live feed keeps the network busy)
		// the test instance has no desktop, so the app's boot (paintDock) hides the dock again: re-assert the side dock on every poll
		// until the frame's compact bar (html.dock) is up and laid out
		await page.waitForFunction(() => {
			const chat = document.getElementById('chat'), dock = document.getElementById('deskdock');
			chat.classList.add('docked', 'dock-side'); dock.hidden = false;
			let f = document.getElementById('insetframe');
			if (!f) { f = document.createElement('iframe'); f.id = 'insetframe'; f.src = '/desktop/?embed=1&dock=1'; dock.prepend(f); }
			const doc = f.contentDocument;
			return Boolean(doc?.documentElement.classList.contains('dock') && [...doc.querySelectorAll('#bar button')].some((x) => x.getBoundingClientRect().width > 0));
		}, null, { polling: 100, timeout: 15_000 });
		await page.waitForTimeout(300); // a boot repaint landing just after
		await page.evaluate(() => { document.getElementById('chat').classList.add('docked', 'dock-side'); document.getElementById('deskdock').hidden = false; });
		const r = await page.evaluate(() => {
			const f = document.getElementById('insetframe'), ft = f.getBoundingClientRect().top;
			const btns = [...f.contentDocument.querySelectorAll('#bar button')].map((b) => b.getBoundingClientRect()).filter((q) => q.width > 0 && q.height > 0);
			return { frameTop: ft, headerPad: parseFloat(getComputedStyle(document.getElementById('top')).paddingTop), btnTop: ft + Math.min(...btns.map((q) => q.top)), n: btns.length };
		});
		console.log(name, JSON.stringify(r));
		ok(r.headerPad >= INSET, `${name}: the inset is emulated (chat header padded ${r.headerPad}px)`);
		ok(r.frameTop >= INSET, `${name}: the docked desktop starts below the status bar (${r.frameTop}px)`);
		ok(r.n >= 3 && r.btnTop >= INSET && r.btnTop - r.frameTop < 16, `${name}: its bar's buttons are below the status bar (${r.btnTop}px, ${r.n} buttons)`);
		// the dock on top of the chat, as wide as the chat: past 512 px its frame's bar and screen get layers of their own, so WebKit's
		// tile seam cannot cut them (Ben's iPad, 2026-12-23: "still clipping rendering here"; desk.css)
		await page.evaluate(() => { document.getElementById('chat').classList.remove('dock-side'); document.getElementById('deskdock').hidden = false; });
		await page.waitForTimeout(200);
		const L = await page.evaluate(() => { const f = document.getElementById('insetframe'), d = f.contentDocument; return { w: Math.round(f.getBoundingClientRect().width), own: ['bar', 'screen'].filter((i) => d.defaultView.getComputedStyle(d.getElementById(i)).willChange === 'opacity') }; });
		if (L.w >= 512) ok(L.own.length === 2, `${name}: the docked desktop's bar and screen have layers of their own (frame ${L.w}px: ${L.own.join(', ') || 'none'})`);
		else ok(L.own.length === 0, `${name}: a frame narrower than the tile seam adds no layers (frame ${L.w}px)`);
		if (SHOT && name === 'iPad landscape') await page.screenshot({ path: SHOT });
		await page.close();
	}
} finally { await browser.close(); }
process.exitCode = fails ? 1 : 0;
