// node test/e2e-early-commands.mjs <base> <folder> <claude folder>: the / list of a chat on a fresh instance, before claude ever ran in a chat.
// base: a THROWAWAY instance whose claude folder is the third argument (a skill is written there; claude need not be signed in).
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const [BASE, CWD, CLAUDE] = process.argv.slice(2);
const api = async (m, p, b) => (await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', origin: BASE }, body: b && JSON.stringify(b) })).json();
await fs.mkdir(path.join(CLAUDE, 'skills/early-bird'), { recursive: true });
await fs.writeFile(path.join(CLAUDE, 'skills/early-bird/SKILL.md'), '---\nname: early-bird\ndescription: Known before the first message\n---\nSay hello.\n');
const { id } = await api('POST', '/api/sessions', { cwd: CWD }), t0 = Date.now(), { commands } = await api('GET', `/api/sessions/${id}/commands`);
check('the list is there before any message', commands.length > 5 && commands.some((c) => c.name === 'early-bird' && c.desc.startsWith('Known before')), `${commands.length} commands in ${Date.now() - t0} ms`);
const again = Date.now(); await api('GET', `/api/sessions/${id}/commands`); check('then remembered', Date.now() - again < 500);
const browser = await launch(), page = await (await ctx(browser, 'phone')).newPage();
await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#input'); await sleep(500); await page.fill('#input', '/early');
await page.waitForFunction(() => /early-bird/.test(document.getElementById('slash').textContent), null, { timeout: 5000 }).catch(() => {});
check('shown in the message box', /early-bird[\s\S]*Known before/.test(await page.locator('#slash').textContent()));
await browser.close(); summary();
