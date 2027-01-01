// Windows host mode (HOST_PATH_MAP): a Windows path in a reply opens in the viewer (issue #68). Throwaway instance with a fake map
// C:\Users\you\Documents=<tmp>/ws. API: backslash and forward-slash drive paths, other drive-letter case, :LINE, a path outside the map
// (403 that says why), the files pane's check. Page: a Markdown file in the viewer with [x](C:\…), [x](C:/…), [x](</C:/…>), `C:\…` and `C:/…` gets
// data-fp on each, and clicking the link opens the mapped file.   node test/e2e-host-winlinks.mjs
import { spawnSync } from 'node:child_process';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';

const APP = path.resolve(import.meta.dirname, '..');
const X = mkdtempSync(path.join(os.tmpdir(), 'build-test-winlinks-'));
const ws = path.join(X, 'ws'), cfg = path.join(X, 'claude');
await fsp.mkdir(path.join(ws, 'mockups'), { recursive: true }); await fsp.mkdir(cfg, { recursive: true });
await fsp.writeFile(path.join(ws, 'mockups', 'report.html'), '<h1>mapped report</h1>\n');
const W = 'C:\\Users\\you\\Documents\\mockups\\report.html';
await fsp.writeFile(path.join(ws, 'notes.md'), `# Links\n\nback [one](${W}) and fwd [two](C:/Users/you/Documents/mockups/report.html) and slash [three](</C:/Users/you/Documents/mockups/report.html>)\n\ncode \`${W}\` and \`C:/Users/you/Documents/mockups/report.html\`\n`);
const start = spawnSync(path.join(APP, 'test/instance.sh'), ['start', `ACCOUNTS=personal:${cfg}`, `PROJECTS_DIR=${ws}`, `RESTRICT_CWD=${X}`, `HOST_PATH_MAP=C:\\Users\\you\\Documents=${ws}`], { encoding: 'utf8' });
if (start.status !== 0) { console.error(start.stderr); await fsp.rm(X, { recursive: true, force: true }); throw new Error('instance did not start'); }
const env = Object.fromEntries(start.stdout.trim().split('\n').map((l) => l.split('=')));
const BASE = env.BASE;
const get = async (p) => { const r = await fetch(`${BASE}/api/file?raw=1&path=${encodeURIComponent(p)}`); return { status: r.status, text: await r.text() }; };
let browser;
try {
	for (const p of [W, 'c:/users/YOU/documents/mockups/report.html', 'C:/Users/you/Documents/mockups/report.html', W + ':1']) {
		const r = await get(p); assert.equal(r.status, 200, `${p}: ${r.status} ${r.text}`); assert.match(r.text, /mapped report/);
	}
	for (const p of ['C:\\Users\\other\\x.html', 'D:\\x.txt']) { const r = await get(p); assert.equal(r.status, 403, p); assert.match(r.text, /outside the Windows folders shared with build/); }
	const chk = await (await fetch(`${BASE}/api/files/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [W, 'C:\\nope\\a.txt'] }) })).json();
	assert.equal(chk.states[W].ok, true); assert.equal(chk.states['C:\\nope\\a.txt'].ok, false);
	console.log('ok: API maps drive paths and refuses the rest');

	const { chromium } = createRequire(import.meta.url)('playwright');
	browser = await chromium.launch({ executablePath: SHELL_EXE });
	const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
	await page.goto(`${BASE}/#/view?p=${encodeURIComponent(path.join(ws, 'notes.md'))}`);
	await page.waitForSelector('.vmd a[data-fp]', { timeout: 20000 });
	const fps = await page.$$eval('.vmd [data-fp]', (e) => e.map((x) => x.dataset.fp));
	assert.equal(fps.length, 5, fps.join(' | '));
	assert.ok(fps.slice(0, 3).every((p) => p.startsWith('C:')), fps.join(' | ')); // [three] is written /C:/…
	await page.click('.vmd a[data-fp]');
	await page.waitForFunction(() => /report\.html/.test(document.querySelector('.vpath')?.textContent || ''), null, { timeout: 15000 });
	console.log('ok: Markdown links and code spans carry the Windows path, a click opens the file');
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser?.close(); spawnSync(path.join(APP, 'test/instance.sh'), ['stop', env.D]); await fsp.rm(X, { recursive: true, force: true }); }
