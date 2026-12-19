// Living sidebar marks (Ben, 2026-11-19): a working chat's mark comes alive (pattern, frame, constellation), turns "stuck" when its
// command sits idle, and each part is a switch in App Settings. Start the throwaway instance with PULSE_QUIET_MS=6000 (slow after
// 6 s of silence, stuck after 24 s) and a cheap DEFAULT_MODEL.
// Usage: node app/test/e2e-living-marks.mjs <throwaway base>   (shots /tmp/e2e-lm-*.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-living-marks.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pj = (await req('GET', '/api/projects')).body;
const cwd = pj.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = (await req('POST', '/api/sessions', { cwd })).body;
check('pulse answers with nothing working', Array.isArray((await req('GET', '/api/pulse')).body?.chats));
await req('POST', `/api/sessions/${id}/messages`, { text: 'Use the Bash tool for each of these, one call at a time, in this order: `ls /tmp > /dev/null`, `cat /etc/hostname`, `head -c 200 /etc/os-release`, then `python3 -c "import time; time.sleep(45)"` (in the foreground, not in the background). After the last one finishes, reply with just: done.' });

const browser = await chromium.launch({ executablePath: SHELL_EXE });
const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
await page.goto(`${base}/#/`);
const sel = `.srow[data-id="${id}"]`;
await page.waitForSelector(`${sel} .ident svg.lm`, { timeout: 60000 }).catch(() => {});
check('a working chat gets a living mark', await page.$(`${sel} .ident svg.lm`) != null);
const state = () => page.evaluate((sel) => {
	const r = document.querySelector(sel), svg = r?.querySelector('svg.lm');
	return { svg: Boolean(svg), cells: svg?.querySelectorAll('g[clip-path] rect').length || 0, comet: Boolean(svg?.querySelector('path[stroke-dasharray="9 91"]')), orbit: svg?.firstChild?.childElementCount || 0,
		frameCls: r?.classList.contains('lm-frame'), dotVis: r ? getComputedStyle(r.querySelector('.dot')).visibility : null, word: [...(r?.querySelectorAll('.l3 .bit') || [])].map((b) => b.textContent).join('|'), title: r?.querySelector('.ident')?.getAttribute('title') || '' };
}, sel);
let s = await state();
check('pattern cells drawn', s.cells >= 3, String(s.cells));
check('frame comet drawn, spinner hidden', s.comet && s.frameCls && s.dotVis === 'hidden', JSON.stringify(s));
// the calls show up as dots round the mark
let orbitSeen = 0;
for (let i = 0; i < 40 && !orbitSeen; i++) { await sleep(1000); orbitSeen = (await state()).orbit; }
check('constellation: calls/files round the mark', orbitSeen > 0, String(orbitSeen));
await page.locator(sel).screenshot({ path: '/tmp/e2e-lm-working.png' });
// sleep 40 with no CPU: slow, then stuck
let pulse = null, seenSlow = false, seenStuck = false;
for (let i = 0; i < 60 && !seenStuck; i++) {
	await sleep(1000);
	pulse = (await req('GET', '/api/pulse')).body?.chats?.find((c) => c.id === id);
	if (pulse?.health?.s === 'slow') seenSlow = true;
	if (pulse?.health?.s === 'stuck') seenStuck = true;
}
check('server: an idle sleep turns slow then stuck', seenSlow && seenStuck, JSON.stringify(pulse?.health));
await page.waitForFunction((sel) => /stuck\?/.test(document.querySelector(sel)?.textContent || ''), sel, { timeout: 15000 }).catch(() => {});
s = await state();
check('row says stuck? with the reason on the mark', /stuck\?/.test(s.word) && /^Stuck: .*nothing for \d+ s/.test(s.title), `${s.word} / ${s.title} / ${JSON.stringify(await page.evaluate((id) => window.lmDebug(id), id))}`);
await page.locator(sel).screenshot({ path: '/tmp/e2e-lm-stuck.png' });
// settings: constellation off, then everything off
await page.click('#open-settings');
await page.waitForSelector('[data-fx="orbit"]', { timeout: 8000 });
check('settings: four switches, all on', (await page.$$eval('[data-fx]', (els) => els.map((e) => e.checked))).join() === 'true,true,true,true');
await page.click('[data-fx="orbit"]'); await page.waitForTimeout(800);
s = await state();
check('constellation off: no dots, mark still alive', s.svg && s.orbit === 0 && s.cells >= 3, JSON.stringify(s));
for (const k of ['pattern', 'frame', 'health']) await page.click(`[data-fx="${k}"]`);
await page.waitForTimeout(800);
s = await state();
check('all off: plain mark and spinner back', !s.svg && s.dotVis === 'visible' && !/stuck/.test(s.word), JSON.stringify(s));
check('kept per browser', await page.evaluate(() => localStorage.getItem('markFx')) === '{"pattern":false,"frame":false,"orbit":false,"health":false}');
for (const k of ['pattern', 'frame', 'orbit', 'health']) await page.click(`[data-fx="${k}"]`);
await page.keyboard.press('Escape');
// it finishes: the mark goes back to the plain one
await page.waitForFunction((sel) => !document.querySelector(`${sel} svg.lm`), sel, { timeout: 90000 }).catch(() => {});
s = await state();
check('done: plain mark again', !s.svg, JSON.stringify(s));
check('no page errors', !errs.length, errs.join(' | '));
await browser.close();
await req('POST', `/api/sessions/${id}/stop`).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
