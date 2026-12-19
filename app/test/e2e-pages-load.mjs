// The pages part of the release gate: /, #/jobs, #/viz and /voice/ load on a running instance with no page errors and no console errors.
// Run by scripts/pkg-check.sh on a throwaway instance (the maintainer's release pipeline) and by the public repo's release-gate workflow (.github/workflows/gate.yml).
//   node app/test/e2e-pages-load.mjs BASE
// Playwright comes from PLAYWRIGHT_DIR (default this tree's app/node_modules); the browser is its newest headless Chromium shell in
// ~/.cache/ms-playwright (npx playwright install chromium-headless-shell). Prints the errors as JSON; exit code 1 when there are any.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BASE = process.argv[2];
if (!BASE) { console.error('usage: node app/test/e2e-pages-load.mjs BASE'); process.exitCode = 2; }
else {
	const pw = process.env.PLAYWRIGHT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules');
	const { chromium } = await import(pathToFileURL(path.join(pw, 'playwright/index.mjs')).href);
	const cache = path.join(process.env.HOME, '.cache/ms-playwright');
	const d = readdirSync(cache).filter((x) => x.startsWith('chromium_headless_shell-')).sort().pop();
	if (!d) throw new Error(`no chromium_headless_shell in ${cache}`);
	const exe = path.join(cache, d, readdirSync(path.join(cache, d)).find((x) => x.startsWith('chrome-')), 'chrome-headless-shell');
	const b = await chromium.launch({ executablePath: exe });
	const bad = [];
	for (const r of ['/', '/#/jobs', '/#/viz', '/voice/']) {
		const p = await b.newPage({ viewport: { width: 390, height: 844 } });
		p.on('pageerror', (e) => bad.push(`${r}: ${e.message}`));
		p.on('console', (m) => { if (m.type() === 'error') bad.push(`${r}: ${m.text()}`); });
		await p.goto(BASE + r, { waitUntil: 'load' });
		await p.waitForTimeout(2000);
		await p.close();
	}
	await b.close();
	console.log(JSON.stringify(bad));
	process.exitCode = bad.length ? 1 : 0;
}
