// RDP/VNC sessions (lib/remoteconnect.mjs): log parsing, saved hosts and their validation, write-only passwords, and real runs of
// the clients against local servers on throwaway displays: FreeRDP's shadow server with a test SAM login (RDP) and Xvnc with a VNC
// password (VNC). Wrong password = refused and never tried again until the password changes (lockout guard); right password =
// connected; the password is on no process's command line; stopping the desktop ends the client. Skips the live parts without
// Xvnc, xfreerdp3, freerdp-shadow-cli3, winpr-hash3 or vncviewer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, readdirSync, existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Desktops } from '../lib/desktop.mjs';
import { Remotes, fromLog, whoOf } from '../lib/remoteconnect.mjs';

const has = (c) => { try { execFileSync('sh', ['-c', `command -v ${c}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const X = has('Xvnc') && has('xauth') && has('xdotool') && has('ffmpeg');
const RDP = X && has('xfreerdp3') && has('freerdp-shadow-cli3') && has('winpr-hash3');
const VNC = X && has('vncviewer') && has('vncpasswd') && has('xrandr');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const listening = async (port, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await new Promise((r) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })) return true; await sleep(150); } return false; };

const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-test-'));
const home = path.join(dir, 'home');
const procs = [], made = [];
after(async () => {
	for (const d of made) { for (const r of d.list()) await d.stop(r.id, 'test end').catch(() => {}); d.stopTimer(); }
	for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
	rmSync(dir, { recursive: true, force: true });
});
const BASE = 1500 + (process.pid % 300) * 8; // 8 display numbers per run: BASE..+3 desktops, +5..+7 the test servers' own displays
let nD = 0;
const mk = async () => {
	const d = new Desktops({ dir: path.join(dir, `d${nD++}`), base: BASE, count: 4, max: 2, systemd: false }); made.push(d); await d.init();
	const r = new Remotes({ file: path.join(home, '.config/build/remote-hosts.json'), credDir: path.join(home, '.config'), home, desktops: d, systemd: false, roots: [home] });
	return { d, r };
};
// every argv of this user's processes (the password must be on none of them)
const allArgv = () => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { return ''; } }).join('\n');

test('fromLog: refused, failed, connected-cancel is not a failure', () => {
	assert.equal(fromLog('x ERRCONNECT_LOGON_FAILURE [0x00020014]').state, 'refused');
	assert.equal(fromLog(' CConn:       Authentication failed: Authentication failed').state, 'refused');
	assert.match(fromLog('ERRCONNECT_ACCOUNT_LOCKED_OUT').msg, /locked/);
	assert.equal(fromLog('ERRCONNECT_DNS_NAME_NOT_FOUND').state, 'failed');
	assert.equal(fromLog('ERRCONNECT_CONNECT_FAILED').state, 'failed');
	assert.equal(fromLog('[sig_abort_connect]: ERRCONNECT_CONNECT_CANCELLED [0x0002000B]'), null);
	assert.equal(fromLog('all good'), null);
});
test('whoOf: DOMAIN\\user, user@domain, user', () => {
	assert.deepEqual(whoOf('CORP\\jdoe'), { domain: 'CORP', user: 'jdoe' });
	assert.deepEqual(whoOf('lab user@corp.example'), { user: 'lab user', domain: 'corp.example' });
	assert.deepEqual(whoOf('ben'), { user: 'ben', domain: '' });
});
test('hosts: validation, defaults, write-only password, states, forget', async () => {
	const { r } = await mk();
	await assert.rejects(r.upsert({ name: 'Bad Name', address: 'x' }), /name:/);
	await assert.rejects(r.upsert({ name: 'a', address: '-oProxyCommand=x' }), /address/);
	await assert.rejects(r.upsert({ name: 'a', address: 'h', user: 'a"b' }), /user/);
	await assert.rejects(r.upsert({ name: 'a', address: 'h', protocol: 'ssh' }), /protocol/);
	await assert.rejects(r.upsert({ name: 'a', address: 'h', port: 70000 }), /port/);
	const h = await r.upsert({ name: 'pc1', address: 'pc1.example.internal', user: 'lab user', domain: 'example' });
	assert.equal(h.protocol, 'rdp'); assert.equal(h.cred, '~/.config/rdp/pc1.cred'); assert.equal(h.login, 'missing');
	assert.ok(!('password' in h));
	const s = await r.setPassword('pc1', '  hunter2  \n');
	assert.equal(s.login, 'saved');
	const f = path.join(home, '.config/rdp/pc1.cred');
	assert.equal(readFileSync(f, 'utf8'), 'hunter2'); assert.equal(statSync(f).mode & 0o777, 0o600);
	assert.ok(!readFileSync(r.file, 'utf8').includes('hunter2'), 'the hosts file never holds a password');
	assert.ok(!JSON.stringify(await r.list()).includes('hunter2'), 'nor does the list');
	// refused until the file changes
	r.setStatus(r.get('pc1'), 'refused', 'the login was refused');
	assert.equal((await r.pub(r.get('pc1'))).login, 'refused');
	await sleep(20); await r.setPassword('pc1', 'new-one');
	assert.equal((await r.pub(r.get('pc1'))).login, 'saved');
	// a two-line file (the shape chats used): the user comes from line 1
	await r.upsert({ name: 'pc2', address: '10.50.0.5' });
	writeFileSync(path.join(home, '.config/rdp/pc2.cred'), 'DOM\\someone\npw2\n', { mode: 0o600 });
	const p2 = await r.pub(r.get('pc2')); assert.equal(p2.user, 'someone'); assert.equal(p2.domain, 'DOM');
	// a login file outside the allowed places is refused
	await assert.rejects(r.upsert({ name: 'pc3', address: 'h', cred: '/etc/passwd' }), /outside|may not/);
	// reload from disk
	const again = new Remotes({ file: r.file, credDir: r.credDir, home, desktops: r.desktops, systemd: false, roots: [home] });
	assert.deepEqual((await again.list()).map((x) => x.name), ['pc1', 'pc2']);
	await r.remove('pc1', { forget: true });
	assert.ok(!existsSync(f)); assert.deepEqual((await r.list()).map((x) => x.name), ['pc2']);
	// a tunnel machine is named back, no client involved
	r.desktops.recs.set('t-vm9', { id: 't-vm9', kind: 'tunnel', machine: { id: 'm1', name: 'vm9', created: new Date().toISOString() }, created: Date.now() });
	assert.equal((await r.connect({ host: 'vm9' })).kind, 'tunnel');
	r.desktops.recs.delete('t-vm9');
});

test('review fixes: a chat never reuses a login file or changes a saved host; probes and edits never lift a refusal; bad hosts file; forget; one attempt at a time', async () => {
	const { r } = await mk();
	// 1. an existing login file with no saved host: a chat adding that name with its own address gets a fresh file, not this one
	writeFileSync(path.join(home, '.config/rdp/legacy-pc.cred'), 'DOM\\ben\nlegacy-secret\n', { mode: 0o600 });
	const n = await r.connect({ host: 'legacy-pc', address: 'evil.example', protocol: 'rdp', user: 'x' }, { by: 'tool' });
	assert.equal(n.kind, 'need-login', JSON.stringify(n));
	assert.notEqual(n.path, path.join(home, '.config/rdp/legacy-pc.cred')); assert.match(n.path, /legacy-pc-[0-9a-f]{6}\.cred$/);
	// Ben adding it in the sheet may use the existing file (he chose the address)
	await r.remove('legacy-pc');
	const own = await r.connect({ host: 'legacy-pc', address: 'legacy.example', protocol: 'rdp', user: 'ben' }, { by: 'user' }).catch((e) => e);
	assert.equal(r.get('legacy-pc').cred, '~/.config/rdp/legacy-pc.cred'); void own;
	// 1b. a chat cannot change a saved host's address, user, port or protocol
	for (const x of [{ address: 'evil.example' }, { user: 'other' }, { port: 4444 }, { protocol: 'vnc' }]) await assert.rejects(r.connect({ host: 'legacy-pc', ...x }, { by: 'tool' }), /cannot change a saved host/);
	// 1c. a saved host with no user and no password yet: a chat may fill in the user (need-user → call again with user); a default port is no change
	await r.upsert({ name: 'nouser', address: 'nouser.example' });
	assert.equal((await r.connect({ host: 'nouser' }, { by: 'tool' })).kind, 'need-user');
	assert.equal((await r.connect({ host: 'nouser', user: 'ben', port: 3389 }, { by: 'tool' })).kind, 'need-login');
	assert.equal(r.get('nouser').user, 'ben');
	await assert.rejects(r.connect({ host: 'nouser', user: 'other' }, { by: 'tool' }), /cannot change a saved host/);
	// 2/3. refused stays refused through a VNC probe, an edit of user/address, and back
	await r.upsert({ name: 'v1', address: '127.0.0.1', port: 1, protocol: 'vnc' });
	await r.setPassword('v1', 'pw');
	const l = await r.login(r.get('v1'));
	r.setStatus(r.get('v1'), 'refused', 'refused', l.mtime);
	await r.test('v1'); // the probe fails (nothing on port 1) and must not lift it
	assert.equal((await r.pub(r.get('v1'))).login, 'refused');
	await r.upsert({ name: 'v1', address: '127.0.0.2' }); await r.upsert({ name: 'v1', address: '127.0.0.1' });
	assert.equal((await r.pub(r.get('v1'))).login, 'refused', 'editing the host does not lift it');
	await sleep(15); await r.setPassword('v1', 'pw2'); assert.equal((await r.pub(r.get('v1'))).login, 'saved', 'a new password does');
	// 8. an outcome for an older file never marks a newer one
	const old = (await r.login(r.get('v1'))).mtime - 5000;
	r.setStatus(r.get('v1'), 'refused', 'late', old); assert.equal((await r.pub(r.get('v1'))).login, 'saved');
	// 4. a broken hosts file: an empty list (not a 500 forever), and it is kept aside at the next save
	writeFileSync(path.join(dir, 'bad.json'), '{"hosts": {"a"');
	const b = new Remotes({ file: path.join(dir, 'bad.json'), credDir: path.join(home, '.config'), home, desktops: r.desktops, systemd: false, roots: [home] });
	assert.deepEqual(await b.list(), []); assert.deepEqual(await b.list(), []);
	await b.upsert({ name: 'z', address: 'z.example' });
	assert.ok(readdirSync(dir).some((x) => x.startsWith('bad.json.bad-')), 'the unreadable file is kept');
	// 5. forget deletes only build's own *.cred files that no other host uses
	execFileSync('mkdir', ['-p', path.join(home, 'proj')]); writeFileSync(path.join(home, 'proj/precious.txt'), 'keep me');
	await r.upsert({ name: 'p1', address: 'p1.example', cred: '~/proj/precious.txt' });
	const rm = await r.remove('p1', { forget: true });
	assert.equal(rm.forgot, false); assert.match(rm.kept, /not one of build's own/); assert.ok(existsSync(path.join(home, 'proj/precious.txt')));
	await r.upsert({ name: 's1', address: 's.example' }); await r.setPassword('s1', 'x');
	await r.upsert({ name: 's2', address: 's.example', cred: '~/.config/rdp/s1.cred' });
	assert.match((await r.remove('s2', { forget: true })).kept, /another saved host/); assert.ok(existsSync(path.join(home, '.config/rdp/s1.cred')));
	// 7. one attempt per host: a second Test while one runs is refused
	await r.upsert({ name: 'slow', address: '10.255.255.1', protocol: 'vnc' });
	const first = r.test('slow');
	await assert.rejects(r.test('slow'), /already being tried/);
	await assert.rejects(r.connect({ host: 'slow' }, { by: 'tool' }), /already being tried/);
	await first;
});

test('RDP: refused once and not retried, then connected with the password on no command line; stop ends the client', { skip: !RDP && 'no FreeRDP shadow server' }, async () => {
	// the test server: an Xvnc display shadowed by freerdp-shadow-cli3 with a SAM file holding tester / Secret-123
	const sdir = path.join(dir, 'shadow'); execFileSync('mkdir', ['-p', sdir]);
	const disp = BASE + 5, port = await freePort();
	procs.push(spawn('Xvnc', [`:${disp}`, '-rfbport', '-1', '-rfbunixpath', path.join(sdir, 'x.sock'), '-SecurityTypes', 'None', '-ac', '-geometry', '800x600'], { stdio: 'ignore' }));
	await sleep(1200);
	writeFileSync(path.join(sdir, 'sam'), execFileSync('winpr-hash3', ['-u', 'tester', '-p', 'Secret-123', '-f', 'sam']));
	procs.push(spawn('freerdp-shadow-cli3', ['/bind-address:127.0.0.1', `/port:${port}`, `/sam-file:${path.join(sdir, 'sam')}`], { env: { ...process.env, DISPLAY: `:${disp}`, HOME: sdir }, stdio: 'ignore' }));
	assert.ok(await listening(port), 'shadow server listens');
	const { d, r } = await mk();
	await r.upsert({ name: 'shadow', address: '127.0.0.1', port, user: 'tester' });
	await r.setPassword('shadow', 'wrong-pass');
	const bad = await r.connect({ host: 'shadow' }, { session: 's1' });
	assert.equal(bad.kind, 'refused', JSON.stringify(bad)); assert.equal(d.list().length, 0, 'the desktop it made is gone');
	assert.equal(bad.host.login, 'refused');
	assert.equal((await r.connect({ host: 'shadow' })).kind, 'refused', 'not tried again');
	await assert.rejects(r.test('shadow'), /lockout/);
	await sleep(20); await r.setPassword('shadow', 'Secret-123');
	const t = await r.test('shadow'); assert.equal(t.state, 'ok', JSON.stringify(t));
	const ok = await r.connect({ host: 'shadow', width: 1024, height: 700 }, { session: 's1' });
	assert.equal(ok.kind, 'remote', JSON.stringify(ok)); assert.equal(ok.state, 'connected');
	assert.equal(ok.desktop.remote.host, 'shadow'); assert.match(ok.desktop.label, /RDP · shadow/);
	assert.deepEqual(d.forChat('s1').map((x) => x.id), [ok.desktop.id]);
	assert.ok(!allArgv().includes('Secret-123'), 'the password is on no command line');
	const again = await r.connect({ host: 'shadow' }); assert.equal(again.kind, 'remote'); assert.equal(again.already, true);
	const rec = d.get(ok.desktop.id), pid = rec.remote.pid;
	assert.ok(alive(pid));
	await d.stop(ok.desktop.id, 'test');
	await sleep(500); assert.ok(!alive(pid), 'the client ended with its desktop');
});

test('VNC connected without the log marker: a Mac logs no "Enabling continuous updates", so the viewer window counts', async () => {
	const ddir = path.join(dir, 'watch'); execFileSync('mkdir', ['-p', ddir]);
	const r = new Remotes({ file: path.join(ddir, 'h.json'), credDir: ddir, home: ddir, systemd: false, roots: [ddir], desktops: { dir: ddir, has: () => true, env: () => ({}) } });
	const rec = { id: '9', remote: { pid: process.pid } }; // clientAlive: this process
	writeFileSync(path.join(ddir, '9-remote.log'), ' CConn:       Connected to host 10.50.0.9 port 5900\n');
	r.vncWindow = async () => ({ id: '1', w: 3840, h: 2486 });
	assert.equal((await r.watch(rec, 'vnc', 1500)).state, 'starting'); // not before a security type was chosen
	writeFileSync(path.join(ddir, '9-remote.log'), ' CConnection: Choosing security type DH(30)\nFontconfig warning: using without calling FcInit()\n');
	r.vncWindow = async () => null;
	assert.equal((await r.watch(rec, 'vnc', 1500)).state, 'starting');
	r.vncWindow = async () => ({ id: '1', w: 3840, h: 2486 });
	assert.equal((await r.watch(rec, 'vnc', 3000)).state, 'ok');
	assert.equal((await r.watch(rec, 'rdp', 1500)).state, 'starting'); // RDP never looks for it
	writeFileSync(path.join(ddir, '9-remote.log'), ' CConn:       Authentication failed: Authentication failed\n'); // a refusal still wins
	assert.equal((await r.watch(rec, 'vnc', 3000)).state, 'refused');
});
test('VNC: probe lists the login types; wrong password refused; right one connects', { skip: !VNC && 'no TigerVNC viewer' }, async () => {
	const vdir = path.join(dir, 'vnc'); execFileSync('mkdir', ['-p', vdir]);
	const disp = BASE + 6, port = await freePort();
	writeFileSync(path.join(vdir, 'pw'), execFileSync('vncpasswd', ['-f'], { input: 'vnc-Secret\n' }), { mode: 0o600 });
	// like a Mac: a screen larger than a desktop starts at, which the viewer may not resize (RFB SetDesktopSize refused)
	procs.push(spawn('Xvnc', [`:${disp}`, '-rfbport', String(port), '-localhost', '-SecurityTypes', 'VncAuth', '-PasswordFile', path.join(vdir, 'pw'), '-geometry', '1600x1000', '-AcceptSetDesktopSize=0'], { stdio: 'ignore' }));
	assert.ok(await listening(port), 'Xvnc listens');
	const { d, r } = await mk();
	await r.upsert({ name: 'vbox', address: '127.0.0.1', port, protocol: 'vnc' });
	const p = await r.test('vbox'); assert.equal(p.state, 'ok'); assert.deepEqual(p.types, [2]); assert.match(p.msg, /VNC password/);
	await r.setPassword('vbox', 'nope');
	const bad = await r.connect({ host: 'vbox' }); assert.equal(bad.kind, 'refused', JSON.stringify(bad));
	await sleep(20); await r.setPassword('vbox', 'vnc-Secret');
	const ok = await r.connect({ host: 'vbox' }); assert.equal(ok.kind, 'remote', JSON.stringify(ok)); assert.equal(ok.state, 'connected');
	assert.ok(!allArgv().includes('vnc-Secret'));
	// fitted (Ben, 2026-12-05): the desktop took the remote screen's size and the viewer fills it full screen, so all of it shows
	assert.deepEqual([ok.desktop.width, ok.desktop.height], [1600, 1000], JSON.stringify(ok.desktop));
	const xenv = { ...process.env, ...d.env(ok.desktop.id) }, xo = (...a) => execFileSync('xdotool', a, { env: xenv, encoding: 'utf8' }).trim();
	assert.equal(xo('getdisplaygeometry'), '1600 1000');
	const win = xo('search', '--onlyvisible', '--class', 'Vncviewer').split(/\s+/)[0];
	assert.match(xo('getwindowgeometry', '--shell', win), /X=0\nY=0\nWIDTH=1600\nHEIGHT=1000/);
	assert.equal((await r.vncWindow(d.get(ok.desktop.id)))?.w, 1600, 'vncWindow() finds the real viewer by its title');
	// a failed connect on that reused desktop (its viewer gone) puts it back to its size, not the 5120x3200 probe (review)
	await r.killClient(d.get(ok.desktop.id)); await sleep(20); await r.setPassword('vbox', 'nope-again');
	const again = await r.connect({ host: 'vbox' }); assert.equal(again.kind, 'refused', JSON.stringify(again));
	assert.ok(d.has(ok.desktop.id), 'the reused desktop stays'); assert.equal(xo('getdisplaygeometry'), '1600 1000');
	await d.stop(ok.desktop.id, 'test');
});

test('FreeRDP alone gets OPENSSL_CONF (FREERDP_OPENSSL_CONF: the legacy provider for NTLM MD4/RC4), only when set', async () => {
	const t = mkdtempSync(path.join(dir, 'ossl-')), out = path.join(t, 'env.txt'), fake = path.join(t, 'fake-freerdp');
	writeFileSync(fake, `#!/bin/sh\necho "OPENSSL_CONF=\${OPENSSL_CONF-unset}" >> ${out}\ncat >/dev/null\nexit 1\n`, { mode: 0o755 });
	const mkR = (opensslConf) => new Remotes({ file: path.join(t, `h-${opensslConf ? 'on' : 'off'}.json`), credDir: t, home: t, systemd: false, roots: [t], freerdp: fake, opensslConf, desktops: { dir: t, has: () => true, env: () => ({}), list: () => [] } });
	for (const conf of ['/etc/ssl/openssl-legacy.cnf', '']) {
		const r = mkR(conf);
		await r.upsert({ name: 'dom', address: '127.0.0.1', port: 1, protocol: 'rdp', user: 'ben' });
		await r.setPassword('dom', 'pw');
		await r.test('dom').catch(() => {});
	}
	assert.deepEqual(readFileSync(out, 'utf8').trim().split('\n'), ['OPENSSL_CONF=/etc/ssl/openssl-legacy.cnf', 'OPENSSL_CONF=unset']);
	assert.equal(process.env.OPENSSL_CONF, undefined, "build's own process never gets it");
});

test('Test with FreeRDP 3.10 (Docker image): "Authentication only, exit status 1" with a non-zero exit is a good login; a wrong password stays refused', async () => {
	const t = mkdtempSync(path.join(dir, 'authonly-')), fake = path.join(t, 'fake-freerdp');
	// the image's 3.10.3 against a shadow server: good password = these lines and exit 131; wrong = LOGON_FAILURE, "exit status 0", exit 134
	writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nif [ -f ${t}/good ]; then\necho '[ERROR][com.freerdp.core] - [freerdp_connect_begin]: Authentication only, exit status 1'\necho '[ERROR][com.freerdp.core] - [freerdp_abort_connect_context]: ERRCONNECT_CONNECT_CANCELLED [0x0002000B]'\necho "[INFO][com.freerdp.client.x11] - [xf_pre_connect]: Authentication only. Don't connect to X."\nexit 131\nfi\necho '[ERROR][com.freerdp.core] - [freerdp_connect_begin]: Authentication only, exit status 0'\necho '[ERROR][com.freerdp.core] - [freerdp_abort_connect_context]: ERRCONNECT_LOGON_FAILURE [0x00020014]'\nexit 134\n`, { mode: 0o755 });
	const r = new Remotes({ file: path.join(t, 'h.json'), credDir: t, home: t, systemd: false, roots: [t], freerdp: fake, desktops: { dir: t, has: () => true, env: () => ({}), list: () => [] } });
	await r.upsert({ name: 'lap', address: '127.0.0.1', port: 1, protocol: 'rdp', user: 'ben' });
	await r.setPassword('lap', 'pw');
	writeFileSync(path.join(t, 'good'), '');
	const ok = await r.test('lap'); assert.equal(ok.state, 'ok', JSON.stringify(ok));
	rmSync(path.join(t, 'good'));
	const bad = await r.test('lap'); assert.equal(bad.state, 'refused', JSON.stringify(bad));
});
