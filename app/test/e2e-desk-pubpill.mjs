// The "Public" tag on the desktop page shows only for a desktop on a chat's public link (public/desktop/desk.css `.pill.pub[hidden]`).
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-desk-pubpill.mjs "$BASE" "$D"
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { chromium } from './lib/browser.mjs';
const pw = { chromium }; // Playwright as lib/browser.mjs finds it (PLAYWRIGHT_DIR, else this checkout's node_modules)
const [BASE, DIR] = process.argv.slice(2);
if (!DIR) { console.error('usage: e2e-desk-pubpill.mjs <build base> <instance dir>'); process.exitCode = 2; }
const exe = SHELL_EXE;
let fails = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => false); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 200)); } };
let browser;
if (DIR) try {
	browser = await pw.chromium.launch({ executablePath: exe });
	await api('PUT', '/api/share', { enabled: true });
	const mk = async (n) => { const cwd = path.join(DIR, 'scratch', n); mkdirSync(cwd, { recursive: true }); const { id } = await api('POST', '/api/sessions', { cwd }); const d = (await api('POST', '/api/desktop', { session: id, width: 800, height: 500 })).desktop; return { id, d }; };
	const a = await mk('pubpill-shared'), b = await mk('pubpill-plain');
	await api('POST', `/api/sessions/${a.id}/share`, { on: true, fresh: true });
	await api('POST', `/api/sessions/${a.id}/share`, { desk: true });
	for (const [name, vp, mobile] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]]) {
		const ctx = await browser.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile }); const p = await ctx.newPage();
		for (const [who, x, want] of [['shared', a, true], ['unshared', b, false]]) {
			await p.goto(`${BASE}/desktop/?id=${x.d.id}`); await p.waitForSelector('#pubpill', { state: 'attached' });
			await new Promise((r) => setTimeout(r, 1500));
			const vis = await p.locator('#pubpill').isVisible();
			if (want) ok(await until(() => p.locator('#pubpill').isVisible(), 8000), `${name}: ${who} desktop shows the tag`);
			else ok(!vis, `${name}: ${who} desktop hides the tag`);
		}
		await ctx.close();
	}
} catch (e) { console.log('FAIL', e.message); fails++; } finally { await browser?.close(); }
process.exitCode = fails ? 1 : 0;
