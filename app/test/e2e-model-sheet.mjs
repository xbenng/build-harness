// node app/test/e2e-model-sheet.mjs <throwaway base> <session id>: the model sheet by keyboard (⌃M, ↑↓ model, ←→ effort slider, U ultracode,
// ↵ applies, Esc cancels, a click applies at once) and Enter on an empty box pushing the oldest queued message into a running turn.
// The session must have booted once (so the model list is known); the test sets Opus / Default / ultracode first and ends on Haiku.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const B = process.argv[2] || 'http://127.0.0.1:3996', ID = process.argv[3];
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage();
const errs = [], patches = [], pushes = []; page.on('pageerror', (e) => errs.push(e.message));
page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/api/sessions/')) patches.push(r.postDataJSON()); if (r.url().endsWith('/push')) pushes.push(r.postDataJSON()); });
const ok = (n, c, d = '') => console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d ? ' · ' + d : ''}`);
const sl = (ms) => page.waitForTimeout(ms);
await fetch(`${B}/api/sessions/${ID}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'opus', effort: 'default', ultracode: true }) }); // a known start
await page.goto(`${B}/#/s/${ID}`); await sl(2500);
await page.keyboard.press('Control+m'); await sl(500);
const foc = () => page.evaluate(() => { const a = document.activeElement; return a?.dataset?.value || a?.className; });
const start = await foc(); ok('⌃M focuses the current model', Boolean(start) && !/optc/.test(start), start);
const stops = await page.locator('.effstop').count(); ok('slider has Default + 5 stops', stops === 6, String(stops));
const lbl = () => page.locator('.efflabels span.on').textContent();
ok('slider starts at Default', (await lbl()) === 'Default');
await page.keyboard.press('ArrowDown'); await sl(150);
ok('↓ moves the pending model', (await foc()) !== start, await foc());
await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await sl(150);
ok('→→→ moves the slider to High', (await lbl()) === 'High', await lbl());
await page.keyboard.press('ArrowLeft'); await sl(100); ok('← back to Medium', (await lbl()) === 'Medium', await lbl());
await page.keyboard.press('u'); await sl(100);
ok('U toggles ultracode (pending off)', (await page.locator('.ultra').getAttribute('aria-checked')) === 'false');
ok('pending line shows', /applies/.test(await page.locator('.effpend').textContent()), await page.locator('.effpend').textContent());
await page.screenshot({ path: '/tmp/bru-sheet.png' });
ok('nothing applied yet', patches.length === 0, JSON.stringify(patches));
const target = await foc();
await page.keyboard.press('Enter'); await sl(1200);
ok('Enter applies all three in one PATCH and closes', patches.length === 1 && patches[0].model === target && patches[0].effort === 'medium' && patches[0].ultracode === false && await page.locator('#sheet').isHidden(), JSON.stringify(patches));
ok('status line', /medium effort/.test(await page.locator('#meta').textContent()), await page.locator('#meta').textContent());
// slider by Tab + keys, and Esc cancels
await page.keyboard.press('Control+m'); await sl(400);
await page.locator('.effslider').focus(); await page.keyboard.press('End'); await sl(100);
ok('End on the slider: Max', (await lbl()) === 'Max');
await page.keyboard.press('Escape'); await sl(400);
ok('Esc closes without applying', patches.length === 1 && await page.locator('#sheet').isHidden());
// every other way in focuses the current model too (only ⌃M did): a click on the chat header, /model
for (const [how, open] of [['header click', () => page.locator('#titlebox').click()], ['/model', async () => { await page.locator('#input').fill('/model'); await page.keyboard.press('Enter'); }]]) {
	await open(); await sl(400); const a = await foc(); await page.keyboard.press('ArrowDown'); await sl(150); const c = await foc();
	ok(`${how} focuses the current model, ↓ moves it`, /optc/.test(await page.evaluate(() => document.activeElement?.className)) && a !== c, `${a} -> ${c}`);
	await page.keyboard.press('Escape'); await sl(300);
}
ok('…and Esc applied nothing', patches.length === 1, JSON.stringify(patches));
// mouse: a click on a stop applies at once and keeps the sheet open
await page.keyboard.press('Control+m'); await sl(400);
await page.locator('.effstop').nth(1).click(); await sl(800);
ok('click on Low applies at once', patches.length === 2 && patches[1].effort === 'low' && await page.locator('#sheet').isVisible(), JSON.stringify(patches.at(-1)));
// browsing the list to a model with fewer (or no) levels and back does not lower the effort for good; Enter on "Older models" opens it
const before = await lbl();
await page.locator('.optlist[aria-label="Model"] .optc.on').focus(); await page.keyboard.press('End'); await sl(150); await page.keyboard.press('Home'); await sl(150);
for (let i = 0; i < 6 && (await foc()) !== patches.at(-2)?.model; i++) { await page.keyboard.press('ArrowDown'); await sl(80); }
ok('browsing keeps the chosen effort', (await lbl()) === before, `${before} -> ${await lbl()}`);
await page.locator('.optlist summary').focus(); await page.keyboard.press('Enter'); await sl(200);
ok('Enter on Older models opens it, sheet stays', await page.locator('.optlist details').evaluate((d) => d.open) && await page.locator('#sheet').isVisible());
await page.keyboard.press('Escape'); await sl(300);
ok('no page errors', !errs.length, errs.join(' | '));
// Enter on empty box pushes the oldest queued message into the running turn
await page.evaluate(async (id) => { await fetch(`/api/sessions/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'haiku', effort: 'default' }) }); }, ID);
await page.locator('#input').fill('Run the bash command `sleep 20` (foreground), then reply DONE.'); await page.keyboard.press('Enter'); await sl(6000);
await page.evaluate(async (id) => { await fetch(`/api/sessions/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Also say PUSHED in your final reply.', when: 'after' }) }); }, ID);
await sl(800);
ok('queued chip shows', (await page.locator('#queue .qitem').count()) === 1, await page.locator('#queue').textContent());
await page.locator('#input').focus(); await page.keyboard.press('Enter'); await sl(1500);
ok('Enter on empty box pushed it', pushes.length === 1 && (await page.locator('#queue .qitem').count()) === 0, JSON.stringify(pushes));
const st = await page.evaluate(async (id) => (await (await fetch(`/api/sessions/${id}`)).json()).status.state, ID);
ok('turn still running (it went in mid-turn)', st === 'running', st);
await b.close();
