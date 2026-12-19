// node test/e2e-ctrl-esc.mjs [base]: ⌃Esc stops the open chat's turn like the Stop button (POST /api/sessions/:id/interrupt), only while the
// Stop button is showing, and does not count toward Esc Esc. base: a THROWAWAY instance; the interrupt POST is intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3995';
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
await ctx.addInitScript(() => { const Real = window.EventSource; window.__es = []; window.EventSource = function (...a) { const es = new Real(...a); window.__es.push(es); return es; }; window.EventSource.prototype = Real.prototype; });
const page = await ctx.newPage(); const errors = [], posts = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route(/\/api\/sessions\/[^/]+\/interrupt$/, (r) => { posts.push(r.request().url()); return r.fulfill({ status: 200, json: { ok: true } }); });
await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await page.waitForTimeout(800);
await page.locator('.srow').first().click(); await page.waitForTimeout(1200);
await page.evaluate(() => document.querySelector('#input')?.focus());
await page.keyboard.press('Control+Escape'); await page.waitForTimeout(300);
check('⌃Esc does nothing while no turn is running', posts.length === 0, JSON.stringify(posts));
await page.evaluate(() => window.__es.find((e) => /\/api\/sessions\/[^/]+\/events/.test(e.url) || /events|stream/.test(e.url)).onmessage({ data: JSON.stringify({ t: 'status', status: { state: 'running', since: Date.now(), queued: [], tasks: [], subagents: [] } }) }));
await page.waitForSelector('.working .stop', { timeout: 3000 });
await page.keyboard.press('Control+Escape'); await page.waitForTimeout(400);
check('⌃Esc during a turn posts the interrupt, once', posts.length === 1 && /\/api\/sessions\/[^/]+\/interrupt$/.test(posts[0]), JSON.stringify(posts));
await page.keyboard.press('Control+Escape'); await page.keyboard.press('Control+Escape'); await page.waitForTimeout(400);
check('⌃Esc ⌃Esc never opens the rewind picker', await page.evaluate(() => document.querySelector('#sheet').hidden));
check('no page errors', errors.length === 0, errors.join('|'));
await browser.close(); process.exit(failed ? 1 : 0);
