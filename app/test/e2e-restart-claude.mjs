// node test/e2e-restart-claude.mjs <base> <folder>: /restart gives a chat a new claude process, Tools & connectors restarts the running ones.
// base: a THROWAWAY instance (claude need not be signed in: nothing is sent to a model). SHOTS: where the pictures go.
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';
const [BASE, CWD] = process.argv.slice(2), SHOTS = process.env.SHOTS || os.tmpdir();
const api = async (m, p, b) => (await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', origin: BASE }, body: b && JSON.stringify(b) })).json();
const { id, account } = await api('POST', '/api/sessions', { cwd: CWD }), running = async () => Object.values((await api('GET', '/api/tools')).running).reduce((a, b) => a + b, 0);
const until = async (fn, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await fn()) return true; return false; };
const browser = await launch();
for (const kind of ['desktop', 'phone']) {
	const page = await (await ctx(browser, kind)).newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message)); let sent = 0; page.on('request', (r) => { if (/\/messages$/.test(r.url())) sent++; });
	await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await sleep(800);
	await page.focus('#input'); await page.keyboard.type('/rest');
	check(`${kind}: /restart is in the list`, /\/restart/.test(await page.locator('#slash').innerText())); await page.locator('#slash .slitem', { hasText: '/restart' }).click();
	check(`${kind}: the chat has a claude process, and nothing was sent to it`, await until(async () => await running() === 1) && sent === 0 && !(await page.inputValue('#input')), `${await running()} running, ${sent} sent`);
	check(`${kind}: it says so`, await until(async () => /Claude restarted/.test(await page.locator('body').innerText()), 15_000));
	await page.keyboard.type('/restart'); await page.keyboard.press('Escape'); await page.keyboard.press('Enter');
	check(`${kind}: again, with a process running: a note in the chat`, await until(async () => /conversation is unchanged/.test(await page.locator('#log').innerText())), (await page.locator('#log').innerText()).slice(-200));
	await page.screenshot({ path: path.join(SHOTS, `restart-chat-${kind}.jpg`), type: 'jpeg', quality: 75 });
	await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
	await page.locator('#tools-summary .acct').first().getByRole('button', { name: 'Manage' }).click();
	const b = page.locator('#tools-sheet').getByRole('button', { name: 'Restart 1 running chat' }); let tab = 0;
	await page.locator('#tools-sheet .tshead').waitFor(); for (const t of await page.locator('#tools-sheet .tstab').all()) { if (await b.count()) break; await t.click(); tab++; await sleep(200); }
	check(`${kind}: Tools & connectors offers to restart the running chat`, await b.count() === 1, `account ${account}, tab ${tab}`); await page.screenshot({ path: path.join(SHOTS, `restart-tools-${kind}.jpg`), type: 'jpeg', quality: 75 });
	await b.click(); check(`${kind}: it does`, await until(async () => await running() === 0));
	check(`${kind}: no page errors`, !errs.length, errs.join('; ')); await page.close();
}
await browser.close(); summary();
