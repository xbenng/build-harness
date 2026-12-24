// node app/test/e2e-vscode.mjs <base> <run dir> <opened log> <file>
// The viewer's VS Code button in a browser, against a THROWAWAY instance started with fake VS Code pieces:
//   VSCODE_RUN_DIR=<run dir> (fake window sockets go here; its parent holds the fakes' `slow`/`active` switches and sys.log), VSCODE_CLI=<script logging "<socket> args" to <opened log>>,
//   VSCODE_TUNNEL_CLI / VSCODE_SYSTEMCTL fakes. The page's deep links are recorded (window.__deepLink), not opened.
// Cases: no window anywhere (folder link, then the file goes into the window that connects), a window on another
// computer only (file deep link, nothing sent to that window), this browser's own window (IPC, no deep link).
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { readFileSync, existsSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const [BASE, RUN, LOG, FILE] = process.argv.slice(2);
const TUN = (await (await fetch(`${BASE}/api/site`)).json()).vscodeTunnel; // the instance's own tunnel name: the deep links carry it
const exe = SHELL_EXE;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
check('the instance names its VS Code tunnel (the links below are compared with it)', typeof TUN === 'string' && TUN.length > 0, String(TUN));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = [];
const win = (id) => new Promise((ok) => { const s = net.createServer((c) => c.end()); servers.push(s); s.listen(path.join(RUN, `vscode-ipc-${id}.sock`), ok); });
const opened = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean) : []);
const folder = path.dirname(FILE);
// a clean start: no fake windows, the tunnel fakes up and quick (case 4 sets them otherwise)
for (const f of readdirSync(RUN)) if (f.endsWith('.sock')) rmSync(path.join(RUN, f));
for (const f of ['slow', 'active', 'sys.log']) rmSync(path.join(path.dirname(RUN), f), { force: true });
writeFileSync(LOG, '');

const browser = await chromium.launch({ executablePath: exe });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript(() => { window.__links = []; window.__deepLink = (u) => window.__links.push(u); });
await page.goto(`${BASE}/#/view?p=${encodeURIComponent(FILE + ':7')}`);
await page.waitForSelector('.vbtn', { timeout: 20000 });
const btn = page.locator('a.vbtn.vscode');
const links = () => page.evaluate(() => window.__links.slice());
const toastText = () => page.evaluate(() => document.querySelector('#toast')?.textContent || '');
check('button href is the file deep link with its line', (await btn.getAttribute('href')) === `vscode://vscode-remote/tunnel+${TUN}${encodeURI(FILE)}:7`, await btn.getAttribute('href'));

// 1. no VS Code window anywhere: folder first, then the file in the window that connects
await btn.click();
await sleep(1200);
let l = await links();
check('1. no window: the folder link opens', l.length === 1 && l[0] === `vscode://vscode-remote/tunnel+${TUN}${encodeURI(folder)}`, l.join(' '));
await win('11111111-new-window');           // VS Code on "this computer" connects
for (let i = 0; i < 40 && !opened().length; i++) await sleep(250);
check('1. the file goes into the window that connected, at the line', opened()[0] === `vscode-ipc-11111111-new-window.sock -g ${FILE}:7`, opened().join(' | '));
await sleep(500);
check('1. toast says opened', /Opened in VS Code/.test(await toastText()), await toastText());
check('1. this browser remembers that window', (await page.evaluate(() => localStorage.getItem('vscode-win'))) === '11111111-new-window');

// 2. this browser's own window is still there: IPC, no deep link, no browser prompt
writeFileSync(LOG, '');
await page.evaluate(() => { window.__links.length = 0; });
await btn.click(); await sleep(1200);
check('2. own window: opened over IPC', opened()[0] === `vscode-ipc-11111111-new-window.sock -g ${FILE}:7`, opened().join(' | '));
check('2. no deep link', (await links()).length === 0);

// 3. only a window on ANOTHER computer (this browser has none): the file deep link, nothing sent to that window
writeFileSync(LOG, '');
await page.evaluate(() => { window.__links.length = 0; localStorage.removeItem('vscode-win'); });
await btn.click(); await sleep(1500);
l = await links();
check('3. other computer\'s window only: file deep link with the line', l.length === 1 && l[0] === `vscode://vscode-remote/tunnel+${TUN}${encodeURI(FILE)}:7`, l.join(' '));
check('3. nothing sent to the other window', opened().length === 0, opened().join(' | '));
// the new window that this computer's VS Code connects is learnt for next time
await win('22222222-this-mac');
for (let i = 0; i < 40 && !(await page.evaluate(() => localStorage.getItem('vscode-win'))); i++) await sleep(250);
check('3. the window that connected after the link is learnt', (await page.evaluate(() => localStorage.getItem('vscode-win'))) === '22222222-this-mac');
check('3. still nothing opened over IPC (VS Code opened it from the link)', opened().length === 0);

// 4. no window anywhere and the tunnel unit is down and slow to come up: the page asks for a fresh click
const D = path.dirname(RUN);
for (const s of servers) s.close(); servers.length = 0;
writeFileSync(LOG, ''); writeFileSync(path.join(D, 'active'), 'inactive\n'); writeFileSync(path.join(D, 'slow'), '');
await page.evaluate(() => { window.__links.length = 0; localStorage.removeItem('vscode-win'); });
await btn.click();
await page.waitForSelector('#toast:not([hidden]) button', { timeout: 15000 }).catch(() => null);
check('4. tunnel was started', existsSync(path.join(D, 'sys.log')) && readFileSync(path.join(D, 'sys.log'), 'utf8').includes('--user start code-tunnel.service'));
check('4. no link without a fresh click', (await links()).length === 0, (await links()).join(' '));
check('4. toast offers Open VS Code', /Started the VS Code tunnel/.test(await toastText()), await toastText());
await page.click('#toast button');
await sleep(500);
l = await links();
check('4. the button opens the folder link', l.length === 1 && l[0] === `vscode://vscode-remote/tunnel+${TUN}${encodeURI(folder)}`, l.join(' '));
await win('33333333-after-tunnel');
for (let i = 0; i < 40 && !opened().length; i++) await sleep(250);
check('4. then the file goes into the window that connected', opened()[0] === `vscode-ipc-33333333-after-tunnel.sock -g ${FILE}:7`, opened().join(' | '));

check('no page errors', errors.length === 0, errors.join(' | '));
for (const s of servers) s.close();
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
