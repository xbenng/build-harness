// node test/e2e-mac-popout-bar.mjs: a file popped out on its own (/#/view?p=…) in the Mac app (Ben, 2026-12-21, task board: "In the
// popped-out file explorer window, dragging on the top bar should move the window. Also fix the window controls overlapping the text
// in that top bar, preferably without increasing the header height"). The Mac app is faked in Chromium: window.buildNative.platform
// 'mac' and a window.webkit.messageHandlers.build that records what the page posts (js/mac-chrome.js). Starts a THROWAWAY instance.
// Checks: the header leaves the traffic lights' 84 × 38 px corner free (nothing of it under them), its height is the same as outside
// the app; a press on an empty part of the header posts {t:'drag'}; a press on the path posts it once the mouse moves, a still click
// copies the path (no drag); a press on a header button posts nothing and the button still works; the main window's viewer (not
// popped out) keeps its header as it was.
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'macbar-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;
const FILE = path.join(F, 'a-rather-long-folder-name', 'Northwind-Data-Center-Demo-Rack-System-Definition-A1.md');
spawnSync('mkdir', ['-p', path.dirname(FILE)]);
writeFileSync(FILE, '# Rack\n\n' + Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the document.`).join('\n\n') + '\n');
const VIEW = `${BASE}/#/view?p=${encodeURIComponent(FILE)}`;

const browser = await launch();
const errors = [];
const MAC = () => { window.buildNative = { platform: 'mac' }; window.__posts = []; window.webkit = { messageHandlers: { build: { postMessage: (o) => window.__posts.push(o) } } }; };
async function open(url, mac) {
	const c = await browser.newContext({ viewport: { width: 1100, height: 760 }, permissions: ['clipboard-read', 'clipboard-write'] });
	if (mac) await c.addInitScript(MAC);
	const page = await c.newPage();
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(url); await page.waitForSelector('#viewer .view-head .vpath', { timeout: 15000 }); await sleep(600);
	return { c, page };
}
const geo = (page) => page.evaluate(() => {
	const hd = document.querySelector('#viewer .view-head').getBoundingClientRect(), p = document.querySelector('#viewer .view-head .vpath').getBoundingClientRect();
	const kids = [...document.querySelectorAll('#viewer .view-head > *')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
	return { h: Math.round(hd.height), top: Math.round(hd.top), pathLeft: Math.round(p.left), firstLeft: Math.round(Math.min(...kids.map((r) => r.left))), pathMid: [Math.round(p.left + p.width / 2), Math.round(p.top + p.height / 2)], mac: document.documentElement.classList.contains('mac-app') };
});
const posts = (page) => page.evaluate(() => window.__posts.filter((o) => o.t === 'drag').length);

try {
	const plain = await open(VIEW, false), g0 = await geo(plain.page); await plain.c.close();
	const { c, page } = await open(VIEW, true), g = await geo(page);
	check('the Mac app is faked (html.mac-app)', g.mac, JSON.stringify(g));
	check('the header starts clear of the traffic lights (nothing left of 84 px)', g.firstLeft >= 84 && g.top === 0, JSON.stringify(g));
	check('the header is no taller than outside the app', g.h === g0.h, JSON.stringify([g0.h, g.h]));
	check('outside the app the header starts at the left edge as before', g0.firstLeft < 20, JSON.stringify(g0));

	// an empty spot of the header: between the path and the first icon on its right
	const empty = await page.evaluate(() => {
		const hd = document.querySelector('#viewer .view-head'), r = hd.getBoundingClientRect(), y = Math.round(r.top + r.height / 2);
		for (let x = Math.round(r.right) - 2; x > r.left + 90; x--) { const el = document.elementFromPoint(x, y); if (el === hd) return [x, y]; }
		return [Math.round(r.left + 40), y]; // the room left for the lights
	});
	let n = await posts(page);
	await page.mouse.move(...empty); await page.mouse.down(); await page.mouse.up(); await sleep(100);
	check('a press on an empty part of the header asks for a window drag', (await posts(page)) === n + 1, JSON.stringify(empty));

	// the path: a still click copies, a press that moves drags
	n = await posts(page);
	await page.mouse.click(...g.pathMid); await sleep(300);
	const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
	check('a still click on the path copies it and does not drag', (await posts(page)) === n && clip === document_path(), JSON.stringify({ clip, n, now: await posts(page) }));
	await page.evaluate(() => navigator.clipboard.writeText('before the drag'));
	n = await posts(page);
	await page.mouse.move(...g.pathMid); await page.mouse.down(); await page.mouse.move(g.pathMid[0] + 2, g.pathMid[1]); await sleep(50);
	check('a press on the path does not drag before it moves', (await posts(page)) === n);
	await page.mouse.move(g.pathMid[0] + 30, g.pathMid[1] + 10); await sleep(50); await page.mouse.move(g.pathMid[0] + 60, g.pathMid[1] + 20); await sleep(50); await page.mouse.up();
	check('a press on the path that moves drags the window, once', (await posts(page)) === n + 1, String((await posts(page)) - n));
	await sleep(200); check('the click a drag leaves behind does not copy the path', (await page.evaluate(() => navigator.clipboard.readText())) === 'before the drag');

	// a header button: no drag, still works (Source)
	n = await posts(page);
	const src = page.locator('#viewer .view-head .vsrcbtn');
	if (await src.count()) { await src.click(); await sleep(400); check('a header button does not drag and still works', (await posts(page)) === n && (await page.locator('#viewer pre.vsrc').count()) === 1); }
	else check('a header button (Source) is there', false);
	await c.close();

	// a narrow pop-out: the header scrolls sideways, its first button stays stuck after the lights
	{
		const cn = await browser.newContext({ viewport: { width: 420, height: 700 } }); await cn.addInitScript(MAC);
		const pn = await cn.newPage(); pn.on('pageerror', (e) => errors.push(e.message));
		await pn.goto(VIEW); await pn.waitForSelector('#viewer .view-head .vpath'); await sleep(500);
		const r = await pn.evaluate(() => { const hd = document.querySelector('#viewer .view-head'); hd.scrollLeft = hd.scrollWidth; const f = hd.firstElementChild, st = getComputedStyle(f); return { over: hd.scrollWidth > hd.clientWidth, sticky: st.position, left: Math.round(f.getBoundingClientRect().left), first: f.className }; });
		await sleep(100);
		const l2 = await pn.evaluate(() => Math.round(document.querySelector('#viewer .view-head').firstElementChild.getBoundingClientRect().left));
		check('narrow pop-out scrolled sideways: the first header item stays clear of the lights', l2 >= 70 && l2 < 100, JSON.stringify({ ...r, l2 }));
		await cn.close();
	}

	// the main window: the viewer beside the chats keeps its header as it was
	const c2 = await browser.newContext({ viewport: { width: 1100, height: 760 } }); await c2.addInitScript(MAC);
	const m = { c: c2, page: await c2.newPage() };
	await m.page.goto(`${BASE}/#/`); await m.page.waitForSelector('#app'); await sleep(500);
	const pad = await m.page.evaluate(() => { const d = document.createElement('div'); d.className = 'view-head'; document.getElementById('app').append(d); const p = getComputedStyle(d).paddingLeft; d.remove(); return document.documentElement.classList.contains('mac-app') ? p : 'not mac'; });
	check('the main window\'s viewer header keeps its own padding (the inset is for a file popped out on its own)', pad === '8px', pad);
	await m.c.close();
} catch (e) { check('threw', false, String(e.stack || e)); }
function document_path() { return FILE; }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
