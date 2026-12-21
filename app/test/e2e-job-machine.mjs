// node test/e2e-job-machine.mjs <base>: Jobs page, "Runs on" for a Claude job, and a job that waits for its machine. The API is answered here;
// base: any running instance, for the page. SHOTS: where the pictures go.
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const [BASE] = process.argv.slice(2), SHOTS = process.env.SHOTS || os.tmpdir(), now = Date.now();
const MS = [{ id: 'm-1', name: 'Lab PC', online: false }, { id: 'm-2', name: 'Studio', online: true }];
const TOML = 'description = "Review yesterday"\ntype = "claude"\nschedule = "Mon..Fri 08:00"\nprompt = """\nmachine = "not this one"\n"""\n[env]\nmachine = "nor this"\n';
const job = (o) => ({ synced: true, error: null, paused: false, enabled: true, type: 'claude', description: 'Review yesterday', schedule: ['Mon..Fri 08:00'], manual: false, model: 'sonnet', cwd: '~', notify: 'failure', timeout: '15min', account: 'personal', next: now + 864e5, last: null, fails: 0, history: [], current: null, ...o });
const browser = await launch();
for (const kind of ['desktop', 'phone']) {
	const page = await (await ctx(browser, kind)).newPage(), errs = [], saved = []; page.on('pageerror', (e) => errs.push(e.message)); let at = null;
	const review = () => job({ name: 'review', status: 'new', ...(at ? { machine: at } : {}) }), wait = job({ name: 'nightly', status: 'waiting', machine: { id: 'm-1', name: 'Lab PC', online: false }, waiting: { since: now - 3 * 864e5, missed: 3 } });
	await page.route('**/api/jobs', (r) => r.fulfill({ json: { jobs: [review(), wait], machines: MS, backend: 'builtin', dir: '/jobs', help: '', now, week: { cost: 0 } } }));
	await page.route('**/api/jobs/*', (r) => r.fulfill({ json: { ...(r.request().url().endsWith('nightly') ? wait : review()), runs: [], toml: TOML, tomlPath: '/jobs/review/job.toml', prompt: 'Look.', upcoming: [] } }));
	await page.route('**/api/jobs/*/save', (r) => { saved.push(r.request().postDataJSON().toml); at = { id: 'm-2', name: 'Studio', online: true }; return r.fulfill({ json: { ok: true } }); });
	await page.goto(`${BASE}/#/jobs`); await page.waitForSelector('.jb-card'); const list = await page.locator('#jb-list').innerText();
	check(`${kind}: a job due on an offline machine says it waits, and that it runs once`, /waiting for a machine/i.test(list) && /starts when Lab PC is back/.test(list) && /due 3d ago, missed 3 times: it runs once/.test(list), list.slice(0, 260).replace(/\n/g, ' | '));
	check(`${kind}: nothing sticks out`, !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.jb-card')].some((c) => c.scrollWidth > c.clientWidth + 1))));
	await page.screenshot({ path: path.join(SHOTS, `jobs-${kind}.jpg`), type: 'jpeg', quality: 75 });
	await page.locator('.jb-card', { has: page.locator('.jb-n', { hasText: /^review$/ }) }).click(); const sel = page.getByLabel('Runs on'); await sel.waitFor();
	check(`${kind}: the job's sheet offers this computer and the machines`, (await sel.locator('option').allTextContents()).join('|') === 'This computer (where build runs)|Lab PC (offline)|Studio' && await sel.inputValue() === '');
	await sel.selectOption('Studio'); await sleep(400);
	check(`${kind}: picking one changes that line only`, saved[0] === TOML.replace('type = "claude"\n', 'type = "claude"\nmachine = "Studio"\n'), saved[0]); check(`${kind}: and it shows`, await page.getByLabel('Runs on').inputValue() === 'Studio');
	await page.screenshot({ path: path.join(SHOTS, `job-${kind}.jpg`), type: 'jpeg', quality: 75 });
	await page.keyboard.press('Escape'); await page.locator('#sheet-scrim').waitFor({ state: 'hidden' }); await page.locator('#jb-new').click(); await page.locator('.bd-seg button', { hasText: 'Claude prompt' }).click(); await page.getByLabel('Runs on').selectOption('Lab PC');
	const ta = page.locator('textarea.jb-toml'); check(`${kind}: a new job too`, /^type = "claude"\nmachine = "Lab PC"$/m.test(await ta.inputValue()));
	await page.getByLabel('Runs on').selectOption(''); check(`${kind}: and back`, !/machine/.test(await ta.inputValue()));
	check(`${kind}: no page errors`, !errs.length, errs.join('; ')); await page.close();
}
await browser.close(); summary();
