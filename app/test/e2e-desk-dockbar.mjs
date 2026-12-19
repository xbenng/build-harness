// The docked desktop's top bar stays on ONE row at phone width in split view (Ben, 2026-12-01):
//   node app/test/e2e-desk-dockbar.mjs <base>
// Loads the desktop page as the chat docks it (?embed=1&dock=1) on a touch screen (where Clipboard is not in the bar), shows every other button, and checks its height.
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-desk-dockbar.mjs <base>'); process.exitCode = 2; throw new Error('no base'); }
const PW = `${os.homedir()}/.cache/ms-playwright`;
const SHELL = SHELL_EXE;
let fails = 0;
const ok = (c, w) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); if (!c) fails++; };
const browser = await chromium.launch({ executablePath: SHELL });
try {
	for (const [name, w] of [['above, 390 wide', 390], ['above, 360 wide', 360], ["beside, 195 wide", 195]]) {
		const page = await browser.newPage({ viewport: { width: w, height: 700 }, hasTouch: true, isMobile: true });
		await page.goto(`${BASE}/desktop/?embed=1&dock=1`);
		const r = await page.evaluate(() => {
			for (const id of ['ctl', 'sound', 'fit', 'dockpos', 'sharetog', 'agent']) document.getElementById(id).hidden = false;
			const tabs = document.getElementById('tabs');
			document.getElementById('agent').textContent = 'clicking Firefox'; tabs.innerHTML = '<button class="tab on" type="button"><span class="dot"></span>:202</button>';
			const bar = document.getElementById('bar');
			const vis = [...bar.querySelectorAll('button')].filter((b) => b.offsetParent);
			const tops = new Set(vis.map((b) => { const r = b.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 20); }));
			return { h: bar.getBoundingClientRect().height, rows: tops.size, n: vis.length, right: Math.max(...vis.map((b) => b.getBoundingClientRect().right)), sw: document.documentElement.scrollWidth };
		});
		console.log(name, JSON.stringify(r));
		if (w >= 360) ok(r.rows === 1 && r.right <= w, `${name}: one row, inside the screen`);
		else ok(r.right <= w, `${name}: inside the screen`);
		await page.close();
	}
} finally { await browser.close(); }
process.exitCode = fails ? 1 : 0;
