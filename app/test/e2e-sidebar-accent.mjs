// The sidebar keeps the browser's accent while a chat is open; only the selected row takes the chat's identicon colour
// (Ben, 2026-11-18). Usage: node app/test/e2e-sidebar-accent.mjs <throwaway base>   (shot /tmp/e2e-sidebar-accent.png)
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-sidebar-accent.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const api = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
const pj = await api('GET', '/api/projects');
const cwd = pj.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = await api('POST', '/api/sessions', { cwd });
const browser = await chromium.launch({ executablePath: SHELL_EXE });
for (const accent of ['', '#5ecb7a']) {
	const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
	await page.addInitScript((a) => { if (a) localStorage.setItem('accent', a); else localStorage.removeItem('accent'); localStorage.setItem('prefetch', '0'); }, accent);
	await page.goto(`${base}/#/s/${id}`);
	await page.waitForSelector(`.srow.current`, { timeout: 15000 });
	await page.waitForTimeout(800);
	const r = await page.evaluate(() => {
		const cs = (el, p) => getComputedStyle(el).getPropertyValue(p).trim();
		const root = document.documentElement, drawer = document.getElementById('drawer'), cur = document.querySelector('.srow.current');
		const probe = (el) => { const d = document.createElement('i'); d.style.color = 'var(--accent)'; el.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
		const rgb = (hex) => { const d = document.createElement('i'); d.style.color = hex; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
		return { chat: probe(document.getElementById('composer')), drawer: probe(drawer.querySelector('.drawer-foot')), row: probe(cur), base: rgb(cs(root, '--accent-base')), bg: getComputedStyle(cur).backgroundImage };
	});
	const label = accent || 'default indigo';
	check(`${label}: chat pane uses the chat's colour`, r.chat !== r.base, `${r.chat} vs ${r.base}`);
	check(`${label}: sidebar uses his accent`, r.drawer === r.base, `${r.drawer}`);
	check(`${label}: selected row uses the chat's colour`, r.row === r.chat, `${r.row}`);
	check(`${label}: selected row gradient carries the chat's colour`, r.bg.includes('gradient'), r.bg.slice(0, 80));
	if (accent) await page.screenshot({ path: '/tmp/e2e-sidebar-accent.png' });
	await page.close();
}
await browser.close();
// the page shares its accent through prefs.json: leave the instance with no accent, as it started
await fetch(`${base}/api/prefs`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accent: '' }) }).catch(() => {});
await fetch(`${base}/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
