// node test/e2e-settings-tree.mjs <base>: App Settings as pages (issue #52). Desktop: a tree on the left, Chats first, one page at a time,
// ↑↓ in the tree, the last page remembered. Phone: the page titles are the list, a tapped one opens alone with Back. Both: the filter
// works across pages and Esc brings the page back. SHOTS: pictures.
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary } from './lib/browser.mjs';
const [BASE] = process.argv.slice(2), SHOTS = process.env.SHOTS || os.tmpdir();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGES = ['Chats', 'Machines', 'Look', 'Voice & meetings', 'Notifications', 'Security & sharing', 'Claude accounts', 'Tools & prompts', 'This device', 'About & updates'];
const SHOWN = PAGES; // no relay on the test server: the Machines page still has VS Code on this server (issue #49)
const LIST = SHOWN.filter((p) => p !== 'This device'); // on a phone This device has nothing (its settings are for a desktop) and leaves the list too
const browser = await launch();
for (const kind of ['desktop', 'phone']) {
	const page = await (await ctx(browser, kind)).newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
	const open = async () => { await page.evaluate(() => document.getElementById('open-settings').click()); await page.locator('#app-settings').waitFor(); await page.waitForFunction(() => !/Checking/.test(document.querySelector('#app-settings .sset[data-s=machines]')?.textContent || '')); await sleep(300); }; // the machines section settles (it goes where no relay is set)
	const close = async () => { await page.keyboard.press('Escape'); await page.locator('#sheet').waitFor({ state: 'hidden' }); }; // the sheet hides; its content stays until the next one
	const shown = () => page.locator('#app-settings .sgroup').evaluateAll((l) => l.filter((g) => g.getClientRects().length).map((g) => g.dataset.g).join());
	const opens = () => page.locator('#app-settings .sgroup').evaluateAll((l) => l.filter((g) => g.open).map((g) => g.dataset.g).join());
	// a Chats control that saves to the server and repaints the sheet (job runs in the list): the new sheet must stay on the same page
	const repaint = async () => { await page.evaluate(() => { document.getElementById('app-settings').dataset.old = '1'; }); await page.locator('#app-settings .sset[data-s=jobs] [role=radio][aria-checked=false]').first().click(); await page.locator('#app-settings:not([data-old])').waitFor(); await sleep(200); };
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#open-settings', { state: 'attached' });
	await open();
	check(`${kind}: ten pages in order`, JSON.stringify(await page.locator('#app-settings .sgroup > summary .sgt').allTextContents()) === JSON.stringify(PAGES));
	check(`${kind}: "(this browser)" is a label beside the heading, not part of it`, (await page.locator('.sset[data-s=accent] h3').evaluate((t) => t.firstChild.textContent.trim() + '|' + t.querySelector('.sscope')?.textContent)) === 'Accent colour|This browser');
	if (kind === 'desktop') {
		check('desktop: the tree lists every page, Chats marked and shown alone', (await page.locator('.stree .stn:visible').allTextContents()).join('|') === SHOWN.join('|') && (await page.locator('.stn[aria-current=page]').textContent()) === 'Chats' && (await shown()) === 'chats');
		const tb = await page.locator('.stree').boundingBox(), pb = await page.locator('.sgroup[data-g=chats]').boundingBox();
		check('desktop: the tree sits left of the page', tb && pb && tb.x + tb.width <= pb.x && Math.abs(tb.y - pb.y) < 40, JSON.stringify({ tb, pb }));
		await page.screenshot({ path: path.join(SHOTS, 'settings-tree-desktop.jpg'), type: 'jpeg', quality: 75 });
		await page.locator('.stn', { hasText: 'Voice & meetings' }).click(); await sleep(150);
		check('desktop: a tree entry shows its page alone and marks it', (await shown()) === 'voice' && (await page.locator('.stn[aria-current=page]').textContent()) === 'Voice & meetings');
		await page.keyboard.press('ArrowDown'); await sleep(150);
		check('desktop: ↓ moves to the next page and shows it', (await shown()) === 'notify' && (await page.evaluate(() => document.activeElement?.dataset.g)) === 'notify');
		await page.keyboard.press('End'); await sleep(150);
		check('desktop: End goes to About & updates', (await shown()) === 'about');
		await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await sleep(150); // past Machines to Look
		await page.keyboard.press('ArrowRight'); await sleep(100);
		check('desktop: → goes into the page', await page.evaluate(() => Boolean(document.activeElement?.closest('.sgroup[data-g=look]'))));
		await page.keyboard.press('Escape'); await sleep(100);
		check('desktop: Esc in the page comes back to the tree and keeps the sheet', (await page.evaluate(() => document.activeElement?.dataset.g)) === 'look' && (await page.locator('#app-settings').count()) === 1);
		await page.screenshot({ path: path.join(SHOTS, 'settings-tree-desktop-look.jpg'), type: 'jpeg', quality: 75 });
		await close(); await open();
		check('desktop: it opens again at the last page', (await shown()) === 'look' && !(await page.locator('#app-settings[data-old]').count()), await shown());
		// a change repaints the sheet: the page stays
		await page.locator('.stn[data-g=chats]').click(); await sleep(150); await repaint();
		check('desktop: a change keeps the page', (await shown()) === 'chats' && !(await page.locator('#app-settings[data-old]').count()), await shown());
		await page.locator('.stn[data-g=look]').click(); await sleep(150);
	} else {
		check('phone: the sheet opens at the list: every title, no page open, no tree', (await shown()).split(',').length === LIST.length && (await opens()) === '' && !(await page.locator('.stree').isVisible()));
		await page.screenshot({ path: path.join(SHOTS, 'settings-tree-phone-list.jpg'), type: 'jpeg', quality: 75 });
		await page.locator('.sgroup[data-g=look] > summary').tap(); await sleep(200);
		check('phone: a tapped title opens that page alone, with Back', (await shown()) === 'look' && (await page.locator('.sgroup[data-g=look] .sgback').isVisible()));
		await page.screenshot({ path: path.join(SHOTS, 'settings-tree-phone-page.jpg'), type: 'jpeg', quality: 75 });
		const tap = async (g) => { await page.locator(`.sgroup[data-g=${g}] > summary`).tap(); await sleep(200); };
		await tap('look'); await tap('chats'); await repaint();
		check('phone: a change keeps the page', (await shown()) === 'chats' && !(await page.locator('#app-settings[data-old]').count()), await shown());
		await tap('chats'); await tap('look');
		await page.locator('.sgroup[data-g=look] > summary').tap(); await sleep(200);
		check('phone: Back returns to the list', (await opens()) === '' && (await shown()).split(',').length === LIST.length);
		await page.locator('.sgroup[data-g=look] > summary').tap(); await sleep(150); await close(); await open();
		check('phone: opened afresh, it starts at the list again', (await opens()) === '');
	}
	await page.locator('#settings-filter').fill('text size'); await sleep(150);
	check(`${kind}: the filter finds a section on another page, under its page title`, (await page.locator('#app-settings .sset:visible').count()) >= 1 && (await shown()).split(',').includes('look') && (await page.locator('.sgroup[data-g=look] > summary .sgt').isVisible()), await shown());
	if (kind === 'desktop') check('desktop: the tree narrows to pages with a match', (await page.locator('.stree .stn:visible').count()) >= 1 && (await page.locator('.stree .stn:visible').count()) < SHOWN.length && (await page.locator('.stn[data-g=look]').isVisible()));
	await page.locator('#settings-filter').fill('zzqq'); await sleep(100);
	check(`${kind}: no match says so`, await page.locator('.sset-none').isVisible());
	await page.locator('#settings-filter').press('Escape'); await sleep(150);
	check(`${kind}: Esc clears the filter and brings the page back`, (await page.locator('#settings-filter').inputValue()) === '' && (await opens()) === (kind === 'desktop' ? 'look' : ''), await opens());
	await page.locator('#settings-filter').fill('text size'); await sleep(100);
	if (kind === 'desktop') { await page.locator('.stn[data-g=look]').click(); await sleep(150); check('desktop: picking a page while filtering clears the filter and shows that page whole', (await page.locator('#settings-filter').inputValue()) === '' && (await shown()) === 'look' && (await page.locator('.sgroup[data-g=look] .sset:visible').count()) > 1); }
	await page.locator('#settings-filter').fill(''); await close();
	await page.evaluate(() => { location.hash = '#/settings/voice'; }); await page.locator('#app-settings').waitFor(); await sleep(300);
	check(`${kind}: #/settings/voice opens that page`, (await shown()) === 'voice', await shown());
	await close(); await page.evaluate(() => { localStorage.setItem('settingsPage', 'danger'); localStorage.setItem('settingsOpen', '["danger"]'); }); await open();
	check(`${kind}: a remembered page that no longer exists falls back`, kind === 'desktop' ? (await shown()) === 'chats' : (await opens()) === '', await shown());
	check(`${kind}: no page errors`, !errs.length, errs.join('; ')); await page.close();
}
await browser.close(); summary();
