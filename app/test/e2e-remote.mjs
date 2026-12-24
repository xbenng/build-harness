// Remote computers (lib/remoteconnect.mjs, routes/remote.mjs, public/desktop/remote.js; Ben, 2026-12-02) on a throwaway instance of
// its own, against local servers only: Xvnc with a VNC password and FreeRDP's shadow server with a test SAM login. Its hosts file and
// login files live in the instance's folder (remoteConfig), never ~/.config.   node app/test/e2e-remote.mjs
// Checks: add hosts with passwords (never echoed by any route or logged), the control socket is refused, Test, Connect opens a desktop
// whose client runs in its own unit bound to the desktop (ends with it), the password is on no command line, and the sheet in a
// browser: list with states, Connect opens the tab, the edit form's password field is empty, Remove with "delete its login file".
// Screenshots in /tmp/e2e-desktop.
import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs'; // CHROME_EXE / CHROME_FULL, else Playwright's newest builds, else ~/.local/opt/google-chrome

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = '/tmp/e2e-desktop'; mkdirSync(OUT, { recursive: true });
const EXE = SHELL_EXE;
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const listening = async (port, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await new Promise((r) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })) return true; await sleep(150); } return false; };
const allArgv = () => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { return ''; } }).join('\n');
const active = (unit) => { try { return execFileSync('systemctl', ['--user', 'is-active', unit], { encoding: 'utf8' }).trim(); } catch (e) { return String(e.stdout || '').trim(); } };

const W = mkdtempSync(path.join(os.tmpdir(), 'e2e-remote-'));
const procs = [];
const VPW = 'vnc-Secret-77', RPW = 'Rdp-Secret-88';
const disp = 1900 + (process.pid % 40) * 2;
// the VNC server
const vport = await freePort();
writeFileSync(path.join(W, 'vncpw'), execFileSync('vncpasswd', ['-f'], { input: `${VPW}\n` }), { mode: 0o600 });
procs.push(spawn('Xvnc', [`:${disp}`, '-rfbport', String(vport), '-localhost', '-SecurityTypes', 'VncAuth', '-PasswordFile', path.join(W, 'vncpw'), '-geometry', '800x600'], { stdio: 'ignore' }));
// the RDP server: a display shadowed by freerdp-shadow-cli3 with tester / RPW
const rport = await freePort();
procs.push(spawn('Xvnc', [`:${disp + 1}`, '-rfbport', '-1', '-rfbunixpath', path.join(W, 'x.sock'), '-SecurityTypes', 'None', '-ac', '-geometry', '800x600'], { stdio: 'ignore' }));
await sleep(1200);
writeFileSync(path.join(W, 'sam'), execFileSync('winpr-hash3', ['-u', 'tester', '-p', RPW, '-f', 'sam']));
procs.push(spawn('freerdp-shadow-cli3', ['/bind-address:127.0.0.1', `/port:${rport}`, `/sam-file:${path.join(W, 'sam')}`], { env: { ...process.env, DISPLAY: `:${disp + 1}`, HOME: W }, stdio: 'ignore' }));

const start = String(execFileSync(path.join(HERE, 'instance.sh'), ['start', `PROJECTS_DIR=${W}`], { encoding: 'utf8' }));
const env = Object.fromEntries([...start.matchAll(/(?:export )?(BASE|D|PORT)=['"]?([^'"\s;]+)/g)].map((m) => [m[1], m[2]]));
const BASE = env.BASE;
const api = (m, p, b) => fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async (r) => { const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {} return { status: r.status, raw: t, ...j }; });
let browser;
try {
	ok(Boolean(BASE), `throwaway instance up (${BASE})`);
	ok(await listening(vport) && await listening(rport), 'the local VNC and RDP servers listen');
	// routes
	const a = await api('POST', '/api/remote', { name: 'vbox', protocol: 'vnc', address: '127.0.0.1', port: vport, password: VPW });
	ok(a.status === 200 && a.host?.login === 'saved', `add a VNC host with its password (${a.status} ${a.error || ''})`);
	ok(!a.raw.includes(VPW), 'the answer never holds the password');
	const credVnc = path.join(env.D, 'remote-logins', 'vnc', 'vbox.cred');
	ok(existsSync(credVnc) && readFileSync(credVnc, 'utf8') === VPW, 'its login file is in the instance folder, the password as typed');
	const b = await api('POST', '/api/remote', { name: 'shadow', protocol: 'rdp', address: '127.0.0.1', port: rport, user: 'tester', password: 'wrong-one' });
	ok(b.status === 200, 'add an RDP host');
	ok((await api('POST', '/api/remote', { name: 'x', address: '-oProxyCommand=id' })).status === 400, 'a bad address is refused');
	const ctl = (() => { try { return execFileSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--unix-socket', path.join(env.D, 'ctl.sock'), 'http://x/api/remote'], { encoding: 'utf8' }); } catch { return 'err'; } })();
	ok(ctl === '403', `the control socket may not use it (${ctl})`);
	const tv = await api('POST', '/api/remote/vbox/test'); ok(tv.state === 'ok' && /VNC password/.test(tv.msg || ''), `Test on VNC lists its login types (${tv.msg})`);
	const tr = await api('POST', '/api/remote/shadow/test'); ok(tr.state === 'refused', `Test on RDP with a wrong password: refused (${tr.state} ${tr.msg || tr.error || ''})`);
	const tr2 = await api('POST', '/api/remote/shadow/test'); ok(tr2.status === 409 && /lockout/.test(tr2.error || ''), 'and not tried again (lockout guard)');
	const c0 = await api('POST', '/api/remote/shadow/connect', {}); ok(c0.kind === 'refused', 'Connect is refused too, without trying');
	ok((await api('POST', '/api/remote/shadow/password', { password: RPW })).host?.login === 'saved', 'a new password clears it');
	const tr3 = await api('POST', '/api/remote/shadow/test'); ok(tr3.state === 'ok', `Test with the right one: ok (${tr3.msg || tr3.error})`);
	const c = await api('POST', '/api/remote/shadow/connect', {});
	ok(c.kind === 'remote' && c.state === 'connected', `Connect: an RDP session on a desktop (${c.kind} ${c.state || c.msg || c.error || ''})`);
	const id = c.desktop?.id;
	const unit = `build-desktop-${env.PORT}-rc-${id}.service`;
	ok(active(unit) === 'active', `the client runs in its own unit (${unit})`);
	ok(!allArgv().includes(RPW) && !allArgv().includes(VPW), 'no password is on any command line');
	const L = await api('GET', '/api/desktop'); const d = (L.desktops || []).find((x) => x.id === id);
	ok(d?.remote?.host === 'shadow' && /RDP · shadow/.test(d?.label || ''), 'the desktop says which host it shows');
	const log = readFileSync(path.join(env.D, 'server.log'), 'utf8');
	ok(!log.includes(RPW) && !log.includes(VPW) && !log.includes('wrong-one'), 'the server log holds no password');
	const list = await api('GET', '/api/remote'); ok(!list.raw.includes(RPW) && list.hosts.length === 2, 'the list holds no password');
	await api('DELETE', `/api/desktop/${id}`);
	await sleep(800); ok(active(unit) !== 'active', 'stopping the desktop ends the client');

	// the sheet
	browser = await chromium.launch({ executablePath: EXE });
	const page = await (await browser.newContext({ viewport: { width: 1200, height: 860 } })).newPage();
	const errs = []; page.on('pageerror', (e) => errs.push(e.message));
	await page.goto(`${BASE}/desktop/`);
	await page.waitForSelector('.home .comp');
	ok(await page.locator('.home .comp').count() === 2, 'the home page lists both computers');
	ok(/Login worked/.test(await page.locator('.home .comp', { hasText: 'shadow' }).innerText()), 'shadow says its login worked');
	await page.locator('#more').click(); await page.getByRole('button', { name: 'Remote computers…' }).click();
	await page.waitForSelector('.sh-box .comp');
	ok(await page.locator('.sh-box .comp').count() === 2, 'the sheet lists both computers');
	await page.screenshot({ path: `${OUT}/remote-sheet.png` });
	await page.locator('.sh-box .comp', { hasText: 'vbox' }).getByRole('button', { name: 'Connect' }).click();
	await page.waitForFunction(() => /vbox/.test(document.querySelector('.tab.on')?.textContent || ''), null, { timeout: 45_000 }).then(() => ok(true, 'Connect opens its tab'), () => ok(false, 'Connect opens its tab'));
	await sleep(1500); await page.screenshot({ path: `${OUT}/remote-vnc-connected.png` });
	const L2 = await api('GET', '/api/desktop'); const vd = (L2.desktops || []).find((x) => x.remote?.host === 'vbox');
	ok(Boolean(vd), 'a VNC session runs');
	if (vd) await api('DELETE', `/api/desktop/${vd.id}`);
	// edit form: the password field is a login field and empty; Remove with the login file
	await page.locator('#more').click(); await page.getByRole('button', { name: 'Remote computers…' }).click();
	await page.waitForSelector('.sh-box .comp');
	await page.locator('.sh-box .comp', { hasText: 'vbox' }).getByRole('button', { name: 'Edit vbox' }).click();
	const pw = page.locator('input[type=password]');
	ok(await pw.count() === 1 && (await pw.inputValue()) === '' && (await pw.getAttribute('autocomplete')) === 'current-password', 'the edit form never fills in the password');
	await page.getByRole('button', { name: 'Remove…' }).click();
	await page.locator('#rm-forget').check(); await page.getByRole('button', { name: 'Remove', exact: true }).click();
	await page.waitForFunction(async () => (await (await fetch('/api/remote')).json()).hosts.length === 1 && document.getElementById('sheet').hidden, null, { timeout: 8000 }).then(() => ok(true, 'Remove takes it off the list'), () => ok(false, 'Remove takes it off the list'));
	ok(!existsSync(credVnc), 'and deletes its login file');
	// phone
	const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
	await phone.goto(`${BASE}/desktop/`); await phone.waitForSelector('.home .comp');
	await phone.locator('.home .comp .cmore').first().click(); await sleep(300);
	await phone.screenshot({ path: `${OUT}/remote-phone-edit.png` });
	ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
} catch (e) { ok(false, `crashed: ${e.stack || e}`); }
finally {
	await browser?.close().catch(() => {});
	try { execFileSync(path.join(HERE, 'instance.sh'), ['stop', env.D], { stdio: 'ignore' }); } catch {}
	for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
	rmSync(W, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
