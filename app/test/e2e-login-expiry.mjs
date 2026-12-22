// node test/e2e-login-expiry.mjs [shotsDir] — the sign-in expiry monitor on a throwaway instance (Ben, 2026-12-11; lib/login-expiry.mjs).
// A stand-in `claude` (CLAUDE_LOGIN_BIN) reports a login ending in 5 days for "personal" and in 40 days for "work"; Web Push goes to a stub
// file (PUSH_STUB_FILE, after a pretend device signs up), so nothing real is signed in to or sent. Checks: the boot-time check pushes once for personal
// only (a "3 days" warning: first seen inside it) and the push payload's link is #/signin/personal; the routes; App Settings shows the window and a Renew button per profile; Renew and the
// push link open that profile's sign-in sheet.
import { chromium, chromeExe, end } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const D = mkdtempSync('/tmp/build-test-lx-');
for (const d of ['data', 'scratch', 'projects', 'personal', 'work']) mkdirSync(path.join(D, d), { recursive: true });
const SHOTS = process.argv[2] || path.join(D, 'shots'); mkdirSync(SHOTS, { recursive: true });
const PORT = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const BASE = `http://127.0.0.1:${PORT}`, STUB = path.join(D, 'push.jsonl');
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const until = async (fn, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { const v = await fn(); if (v) return v; } return null; };

const FAKE = path.join(D, 'fake-claude');
writeFileSync(FAKE, `#!/usr/bin/env node
const [a, b] = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR || '';
if (a === 'auth' && b === 'status') { const days = /work$/.test(dir) ? 40 : 5; console.log(JSON.stringify({ loggedIn: true, email: (/work$/.test(dir) ? 'work' : 'personal') + '@example.com', subscriptionType: 'max', loginExpiresAt: new Date(Date.now() + days * 86400000).toISOString() })); process.exit(0); }
if (a === 'auth' && b === 'login') { console.log('visit: https://claude.com/cai/oauth/authorize?code=true&state=x\\nPaste code here > '); setTimeout(() => {}, 20000); }
`, { mode: 0o755 });

let server, browser, page;
const ENV = { ...process.env }; // the live service's settings must not leak into a throwaway instance (instance.sh scrubs the same ones)
for (const k of Object.keys(ENV)) if (/^(HOST|TRUSTED_PROXY|ALLOW_IPS|ORIGINS|PUSH_SUBJECT|BUILD_LIVE|BUILD_PROGRESS|PORT|WALL_POWER_.*|JOBS_.*|CJOB_.*|NAS_PROBE|REMOTE_PORT|REMOTE_URLS|REMOTE_ALLOW|REMOTE_TRUSTED_PROXY|ALLOWED_HOSTS|BUILD_IN_DOCKER|BUILD_REMOTE_PORT|CLAUDE_CODE_.*)$/.test(k)) delete ENV[k];
try {
	server = spawn('node', ['server.mjs'], { cwd: path.join(HERE, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...ENV, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: path.join(D, 'data'), SCRATCH_DIR: path.join(D, 'scratch'), PROJECTS_DIR: path.join(D, 'projects'), RESTRICT_CWD: D, ACCOUNTS: `personal:${D}/personal,work:${D}/work`, CLAUDE_LOGIN_BIN: FAKE, LOGIN_EXPIRY: '1', LOGIN_EXPIRY_FIRST_MS: '10000', PUSH_STUB_FILE: STUB, BUILD_CTL_SOCKET: path.join(D, 'ctl.sock'), BOARD_NOTIFY: '0', VOICE_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', JOBS_DRYRUN: '1', SEARCH_WARM: '0' } });
	let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
	if (!(await until(() => /build on/.test(log), 20000))) throw new Error('server did not start: ' + log.slice(-400));

	// a pretend browser signs up for Web Push (the stub file records what would be sent) before the boot check runs, so the push goes the normal way
	const sub = await fetch(BASE + '/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: { endpoint: 'https://push.example.test/lx', keys: { p256dh: 'p', auth: 'a' } }, device: 'Test' }) });
	check('a pretend device signs up for push', sub.status === 201, String(sub.status));
	check('the first check pushed once, for personal only (inside the 3-day mark)', await until(() => /\[login-expiry\] personal: pushed d3/.test(log), 30000) && !/\[login-expiry\] work: pushed/.test(log), log.split('\n').filter((l) => /login-expiry/.test(l)).join(' | '));
	const sent = await until(() => { try { const l = existsSync(STUB) && readFileSync(STUB, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x).payload); return l?.length ? l : null; } catch { return null; } }, 30000);
	check('Web Push carries the title, words and the link that opens that profile\'s sign-in', sent?.length === 1 && sent[0].title === 'Claude sign-in: personal' && /^Ends between .* and .*\. Tap to renew\.$/.test(sent[0].body) && sent[0].url === '/#/signin/personal', JSON.stringify(sent));
	const saved = await until(() => { try { const j = JSON.parse(readFileSync(path.join(D, 'data/login-expiry.json'), 'utf8')); return j.profiles?.personal && j.profiles?.work ? j : null; } catch { return null; } }, 30000); // the file is saved after each profile: wait for both
	check('state file has both profiles, personal marked d7 and d3', saved && saved.profiles.personal.pushed.join() === 'd7,d3' && saved.profiles.work.pushed.length === 0);

	const get = (p) => fetch(BASE + p).then((r) => r.json());
	const view = await get('/api/claude-login/expiry');
	const per = view.profiles.find((p) => p.account === 'personal'), wk = view.profiles.find((p) => p.account === 'work');
	check('GET /api/claude-login/expiry gives expiresAt and earliest (3 days before) per profile', per && wk && per.earliest === per.expiresAt - 3 * 86400000 && wk.expiresAt > Date.now() + 39 * 86400000 && per.expired === false);
	const st = await get('/api/claude-login?account=personal');
	check('GET /api/claude-login?account= carries expiresAt', typeof st.expiresAt === 'number', String(st.expiresAt));
	const post = await fetch(BASE + '/api/claude-login/expiry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'work' }) }).then((r) => r.json());
	check('POST /api/claude-login/expiry rechecks on demand', post.profiles.length === 2 && post.profiles.find((p) => p.account === 'work').checkedAt > per.checkedAt - 1);
	const bad = await fetch(BASE + '/api/claude-login/expiry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'nosuch' }) });
	check('an unknown profile is refused', bad.status === 400);
	check('a second check pushes nothing more', (log.match(/pushed/g) || []).length === 1 && readFileSync(STUB, 'utf8').trim().split('\n').length === 1);

	browser = await chromium.launch({ executablePath: chromeExe() });
	const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
	page = await ctx.newPage(); const errors = [];
	page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
	page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
	await page.goto(BASE + '/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: path.join(SHOTS, 'login-expiry-boot.png') });
	await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
	await page.waitForFunction(() => document.querySelectorAll('#claude-account .acct').length >= 2 && /@example\.com/.test(document.getElementById('claude-account').textContent), null, { timeout: 20000 });
	const rows = await page.locator('#claude-account .acct').allInnerTexts();
	check('each profile row says when its sign-in ends (the window) and offers Renew', rows.length === 2 && rows.every((r) => /sign-in ends .* at the latest, possibly from .* \(in \d+ to \d+ days\)|ends any time now/.test(r) && /Renew/.test(r)), rows.join(' || ').replace(/\s+/g, ' '));
	await page.locator('#claude-account').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'login-expiry-settings.png') });
	await page.locator('#claude-account .acct').first().locator('.pill-btn', { hasText: 'Renew' }).click();
	await page.locator('#signin a.btn.go').waitFor({ timeout: 15000 });
	check('Renew opens the existing sign-in sheet for that profile', /Sign in to Claude: personal/.test(await page.locator('#sheet h2').innerText()) && /oauth\/authorize/.test(await page.locator('#signin a.btn.go').getAttribute('href')));
	await page.keyboard.press('Escape'); await page.waitForSelector('#sheet', { state: 'hidden' }).catch(() => {});
	await page.evaluate(() => { location.hash = '#/signin/work'; });
	await page.locator('#signin a.btn.go').waitFor({ timeout: 15000 });
	check('the push link #/signin/<profile> opens that profile\'s sign-in sheet', /Sign in to Claude: work/.test(await page.locator('#sheet h2').innerText()), await page.locator('#sheet h2').innerText());
	check('the address goes back to where the page was (no #/signin left)', !/signin/.test(await page.evaluate(() => location.hash)));
	await page.keyboard.press('Escape'); await page.waitForSelector('#sheet', { state: 'hidden' }).catch(() => {});
	await page.evaluate(() => { location.hash = '#/signin/nosuch'; }); await page.waitForTimeout(800);
	check('a #/signin link for a name that is not a profile does nothing (no sheet, no sign-in for another profile)', !(await page.locator('#signin').isVisible()));
	check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} catch (err) { failed++;  console.log(`FAIL ${err.message.split('\n')[0].slice(0, 300)}`); await page?.screenshot({ path: path.join(SHOTS, 'login-expiry-fail.png') }).catch(() => {}); }
await browser?.close().catch(() => {});
if (server) { server.kill('SIGTERM'); await Promise.race([new Promise((r) => server.on('exit', r)), sleep(9000)]); server.kill('SIGKILL'); }
rmSync(D, { recursive: true, force: true }); // screenshots only survive when a folder outside D was given
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0);
