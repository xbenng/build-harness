// node test/e2e-frame-open.mjs: build's framed pages (Agents, terminal) open their windows through build's page in the Mac/Windows
// apps (js/frame-open.js; public issue #126). The apps refuse a window.open from a frame, so in the apps a framed page posts
// {t:'frame-open'} and build's page opens it. The Mac app is faked in Chromium (window.buildNative.platform 'mac' in the top frame
// only, as the app's document-start script does). Starts a THROWAWAY instance.
// Checks: in the app, a framed page's nativeOpen reaches build's page's window.open (the frame's own window.open is not called);
// a sandboxed frame (the HTML file preview's kind: opaque origin) posting the same message opens nothing; a vscode: address from a
// frame opens nothing; in a plain browser the frame opens the window itself and build's page is not asked.
import { spawnSync } from 'node:child_process';
import { launch, check, summary, sleep } from './lib/browser.mjs';
import path from 'node:path';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const started = spawnSync('bash', [INSTANCE, 'start'], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

const browser = await launch();
const errors = [];
// the top frame only: the app's script is main-frame-only (WKUserScript forMainFrameOnly; Windows returns when window.top !== window)
const MAC = () => { if (window.top !== window) return; window.buildNative = { platform: 'mac' }; window.webkit = { messageHandlers: { build: { postMessage: () => {} } } }; };
// every frame: window.open records instead of opening
const SPY = () => { window.__opened = []; window.open = (u, n, f) => { window.__opened.push({ u: String(u), n, f }); return null; }; };

async function page(mac) {
	const c = await browser.newContext({ viewport: { width: 1100, height: 760 } });
	if (mac) await c.addInitScript(MAC);
	await c.addInitScript(SPY);
	const p = await c.newPage();
	p.on('pageerror', (e) => errors.push(e.message));
	await p.goto(`${BASE}/#/`); await p.waitForSelector('#app', { timeout: 15000 }); await sleep(800);
	return { c, p };
}
// a frame of build's page, as the Agents and Terminal views make them
async function frame(p, src, sandbox) {
	await p.evaluate(([s, sb]) => new Promise((res) => {
		const f = document.createElement('iframe'); f.src = s; f.id = 'tf'; if (sb) f.setAttribute('sandbox', 'allow-scripts');
		f.addEventListener('load', () => res()); document.body.append(f);
	}), [src, sandbox]);
	await sleep(300);
	return p.frames().find((f) => f.url().includes(src.split('?')[0]) || (sandbox && f !== p.mainFrame()));
}
const topOpened = (p) => p.evaluate(() => window.__opened);
const clear = (p) => p.evaluate(() => { window.__opened = []; document.getElementById('tf')?.remove(); });

try {
	const { c, p } = await page(true);
	check('the fake Mac app loaded js/mac-chrome.js', await p.evaluate(() => document.documentElement.classList.contains('mac-app')));
	for (const src of ['/viz/?embed=1', '/terminal/?embed=1']) {
		const f = await frame(p, src);
		check(`${src}: a frame of build's page`, Boolean(f));
		if (!f) continue;
		await f.evaluate(() => nativeOpen('https://example.com/from-frame', '_blank', 'noopener')); // eslint-disable-line no-undef
		await sleep(200);
		const o = await topOpened(p), own = await f.evaluate(() => window.__opened);
		check(`${src}: build's page opened the frame's link`, o.length === 1 && o[0].u === 'https://example.com/from-frame' && o[0].n === '_blank' && o[0].f === '' /* noopener dropped: js/frame-open.js */, JSON.stringify(o));
		check(`${src}: the frame did not open it itself (the app would refuse that)`, own.length === 0, JSON.stringify(own));
		await p.evaluate(() => { window.__opened = []; });
		await f.evaluate(() => nativeOpen('vscode://file/etc/passwd', '_blank', '')); // eslint-disable-line no-undef
		await sleep(200);
		check(`${src}: a vscode: address from a frame opens nothing`, (await topOpened(p)).length === 0);
		await clear(p);
	}
	// the sandboxed preview's kind: an opaque origin, so build's page ignores its message
	const sb = await frame(p, `data:text/html,<script>parent.postMessage({t:'frame-open',url:'https://example.com/sneaky'},'*')</script>`, true);
	await sleep(300);
	check('a sandboxed frame\'s message opens nothing', Boolean(sb) && (await topOpened(p)).length === 0, JSON.stringify(await topOpened(p)));
	await clear(p);
	await c.close();

	// a plain browser: the frame opens from its own click, build's page is never asked
	const b = await page(false);
	const f = await frame(b.p, '/viz/?embed=1');
	if (f) {
		await f.evaluate(() => nativeOpen('https://example.com/in-browser', '_blank', 'noopener')); // eslint-disable-line no-undef
		await sleep(200);
		const own = await f.evaluate(() => window.__opened);
		check('in a browser the frame opens the window itself', own.length === 1 && own[0].u === 'https://example.com/in-browser', JSON.stringify(own));
		check('in a browser build\'s page is not asked', (await topOpened(b.p)).length === 0);
	} else check('a frame in the browser page', false);
	await b.c.close();
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
summary();
