// node test/e2e-pair-again.mjs <base>: App Settings → Add a machine offers "Pair as" a machine already paired (issue #38); picking one
// fills its name, says what happens, and asks the server to pair again as it. The machines API is answered here. SHOTS: pictures.
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary } from './lib/browser.mjs';
const [BASE] = process.argv.slice(2), SHOTS = process.env.SHOTS || os.tmpdir();
const MS = [{ id: 'lab-pc-1a2b3c', name: 'Lab PC', platform: 'linux-x64', paired: '2026-12-01T00:00:00Z', fingerprint: 'aa', online: true }];
const browser = await launch();
for (const kind of ['desktop', 'phone']) {
	const page = await (await ctx(browser, kind)).newPage(), errs = [], asked = []; page.on('pageerror', (e) => errs.push(e.message));
	await page.route('**/api/machines', (r) => r.fulfill({ json: { enabled: true, connected: true, relay: 'https://relay.example', fingerprint: 'ff', machines: MS } }));
	await page.route('**/api/machines/pair', (r) => { asked.push(r.request().postDataJSON()); return r.fulfill({ status: 201, json: { key: 'k', tag: 't', name: 'Lab PC', replace: 'lab-pc-1a2b3c', expires: new Date(Date.now() + 6e5).toISOString(), command: 'build-agent pair --key k', commands: { pair: 'build-agent pair --key k', unix: 'curl … | sh', windows: 'irm … | iex' } } }); });
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#open-settings', { state: 'attached' });
	await page.evaluate(() => document.getElementById('open-settings').click());
	await page.locator('.sgroup[data-g=machines]').waitFor({ state: 'attached' }); // its own page (#52): the tree on a desktop, the list on a phone
	if (kind === 'phone') await page.locator('.sgroup[data-g=machines] > summary').tap(); else await page.locator('.stn[data-g=machines]').click();
	const add = page.getByRole('button', { name: 'Add a machine' }); await add.waitFor(); await add.click();
	const as = page.getByLabel('Pair as'); await as.waitFor();
	check(`${kind}: Pair as offers a new machine or the paired one again`, (await as.locator('option').allTextContents()).join('|') === 'A new machine|Lab PC again (reinstalled)');
	await as.selectOption('lab-pc-1a2b3c');
	const sheet = await page.locator('#mach-pair-sheet').innerText();
	check(`${kind}: it says the chats stay and the old install stops`, /keeps the id of “Lab PC”, so its chats, jobs and projects stay with it/.test(sheet) && /stops working/.test(sheet) && /online now; pairing again disconnects it/.test(sheet), sheet);
	check(`${kind}: its name is filled in`, await page.getByLabel('Name for the new machine').inputValue() === 'Lab PC');
	await page.screenshot({ path: path.join(SHOTS, `pair-again-${kind}.jpg`), type: 'jpeg', quality: 75 });
	await page.getByRole('button', { name: 'Get the install command' }).click(); await page.getByText('Pair “Lab PC” again').waitFor();
	check(`${kind}: the server is asked to pair again as it`, asked[0]?.replace === 'lab-pc-1a2b3c' && asked[0]?.name === 'Lab PC', JSON.stringify(asked));
	check(`${kind}: no page errors`, !errs.length, errs.join('; ')); await page.close();
}
await browser.close(); summary();
