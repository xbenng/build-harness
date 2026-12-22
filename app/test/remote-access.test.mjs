// Remote access at the server (docs/features/remote-access.md; lib/remote-access.mjs, lib/host-check.mjs, routes/devices.mjs, server.mjs):
//   - the Host check on both listeners and the WebSocket upgrade (a DNS-rebinding name gets 403; IP literals, localhost, PUBLIC_ORIGIN pass)
//   - the remote listener: no device cookie = the pairing page and its assets only (pages redirect to /pair/, the API is 401), whatever
//     X-Forwarded-For or X-Build-Gate say; pair-code only from the PC; pair -> cookie -> everything; CSRF same-origin; the desktop socket;
//     revoke ends the device's open streams at once; the global rate limit
//   - the live unit's shape (TRUSTED_PROXY + ALLOW_IPS + PUBLIC_ORIGIN, no REMOTE_PORT): the proxy path as before, no second listener
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const servers = [];
// freePort hands back a port it has just closed; another test file running at the same time can take it before the server
// listens (EADDRINUSE on the arm64 runner, 2026-12-22). Such a start is retried with new ports; any other failure is not.
async function boot(extra = {}, o = {}) {
	for (let i = 1; ; i++) {
		const s = await bootOnce(extra, o);
		if (s.up || i === 3 || !/EADDRINUSE/.test(s.log)) { assert.ok(s.up, `server did not start:\n${s.log}`); return s; }
		try { process.kill(-s.srv.pid, 'SIGKILL'); } catch {}
	}
}
async function bootOnce(extra = {}, { remote = true, seed = null, rport = null } = {}) {
	const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-remote-'); for (const d of ['data', 'scratch', 'claude', 'jobs']) mkdirSync(`${D}/${d}`);
	seed?.(D);
	const PORT = await freePort(), RPORT = remote ? await freePort() : 0, RP = rport === 'same' ? PORT : RPORT;
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'BUILD_LIVE', 'PROXY_GATE_SECRET', 'PUBLIC_ORIGIN', 'DIRECT_ALLOW', 'REMOTE_PORT', 'REMOTE_URLS', 'REMOTE_ALLOW', 'REMOTE_TRUSTED_PROXY', 'ALLOWED_HOSTS', 'BUILD_IN_DOCKER', 'BUILD_REMOTE_PORT', 'JOBS_DIR', 'JOBS_BACKEND', 'JOBS_CLOCK']) delete env[k];
	const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, ACCOUNTS: `personal:${D}/claude`, CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-ra-${PORT}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', PAIR_NOTIFY: '0', SEARCH_WARM: '0', ...(remote || rport ? { REMOTE_PORT: String(RP) } : {}), ...extra }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	const s = { srv, D, PORT, RPORT, log: '' }; servers.push(s);
	const seen = () => /build on /.test(s.log) && (!remote || /remote access on /.test(s.log)) && /control socket/.test(s.log);
	await new Promise((r) => { const t = setTimeout(r, 15000); const f = (c) => { s.log += c; if (seen()) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); });
	s.up = seen();
	return s;
}
after(async () => {
	for (const { srv, D } of servers) {
		const gone = new Promise((r) => (srv.exitCode !== null ? r() : srv.once('exit', r)));
		try { process.kill(-srv.pid, 'SIGTERM'); } catch {}
		await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
		try { process.kill(-srv.pid, 'SIGKILL'); } catch {}
		rmSync(D, { recursive: true, force: true });
	}
});
// one request; host header given = sent as is (http.request sets 127.0.0.1:<port> otherwise)
const req = (port, p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
	const data = body === undefined ? undefined : JSON.stringify(body);
	const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers }, agent: false }, (res) => {
		let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch {} resolve({ status: res.statusCode, headers: res.headers, body: b, json }); });
	});
	r.on('error', reject); r.end(data);
});
// an event stream: resolves `opened` with the status, and `closed` when the server ends the connection
function stream(port, p, headers = {}) {
	let onOpen, onClose; const opened = new Promise((r) => (onOpen = r)), closed = new Promise((r) => (onClose = r));
	const r = http.request({ host: '127.0.0.1', port, path: p, headers, agent: false }, (res) => {
		let buf = '', first = false;
		res.on('data', (c) => { buf += c; if (!first && /^data: /m.test(buf)) { first = true; onOpen(res.statusCode); } });
		res.on('close', () => { if (!first) onOpen(res.statusCode); onClose('closed'); });
	});
	r.on('error', () => { onOpen(0); onClose('error'); }); r.end();
	return { opened, closed, abort: () => r.destroy() };
}
// a WebSocket handshake's status (the desktop socket: past every gate it is 404 "no desktop")
const ws = (port, headers) => new Promise((resolve, reject) => {
	const s = net.connect(port, '127.0.0.1', () => s.write(['GET /api/desktop/42/ws?t=x HTTP/1.1', 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', ...Object.entries({ Host: `127.0.0.1:${port}`, ...headers }).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n')));
	let b = ''; s.on('data', (c) => { b += c; if (b.includes('\r\n')) { s.destroy(); resolve(Number(b.split(' ')[1])); } }); s.on('error', reject);
});
const cookieFrom = (res) => (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('build_device=')) || '';
const pairCode = async (s) => (await req(s.PORT, '/api/devices/pair-code', { method: 'POST', body: {} })).json;

test('Host check: a rebinding name is refused on both listeners and the WebSocket; IP, localhost and PUBLIC_ORIGIN pass', async () => {
	const s = await boot({ PUBLIC_ORIGIN: 'https://build.example.com', ALLOWED_HOSTS: 'pc.lan' });
	for (const h of ['evil.example', 'evil.example:' + s.PORT, 'build.example.com.evil.example']) {
		const r = await req(s.PORT, '/api/me', { headers: { host: h } });
		assert.equal(r.status, 403, h); assert.match(r.body, /Unknown host name/);
		assert.equal((await req(s.PORT, '/', { headers: { host: h } })).status, 403, `page ${h}`);
		assert.equal((await req(s.RPORT, '/pair/', { headers: { host: h } })).status, 403, `remote ${h}`);
		assert.equal(await ws(s.PORT, { Host: h, Origin: `http://127.0.0.1:${s.PORT}` }), 403, `ws ${h}`);
	}
	for (const h of [`127.0.0.1:${s.PORT}`, `localhost:${s.PORT}`, 'build.example.com', `[::1]:${s.PORT}`, '192.168.77.5:3009', 'pc.lan']) assert.equal((await req(s.PORT, '/api/me', { headers: { host: h } })).status, 200, h);
	assert.equal(await ws(s.PORT, { Origin: `http://127.0.0.1:${s.PORT}` }), 404, 'a good Host reaches the desktop lookup');
	// the control socket has no Host rule (its clients send Host: localhost or anything; no browser can reach a Unix socket)
	const ctl = await new Promise((resolve) => { const r = http.request({ socketPath: `${s.D}/ctl.sock`, path: '/healthz', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }); r.end(); });
	assert.equal(ctl, 200);
	assert.match(s.log, /\[denied host\] evil\.example /);
});

test('remote listener without a device: the pairing page only; XFF, the gate header and loopback never let anyone in', async () => {
	const s = await boot();
	const R = s.RPORT;
	const root = await req(R, '/'); assert.equal(root.status, 302); assert.equal(root.headers.location, '/pair/');
	assert.equal((await req(R, '/app.js')).status, 302);
	assert.equal((await req(R, '/healthz')).status, 302, '/healthz is not open on the remote port');
	assert.equal((await req(R, '/uploads/x.png')).status, 302);
	for (const p of ['/api/sessions', '/api/me', '/api/auth/state', '/api/devices', '/api/feed', '/api/term', '/api/file?path=/etc/hostname']) {
		const r = await req(R, p); assert.equal(r.status, 401, p); assert.equal(r.json?.pair, '/pair/', p);
	}
	const sneaky = { 'x-forwarded-for': '127.0.0.1', 'x-build-gate': 'x'.repeat(48), cookie: 'build_session=a.b; build_device=AAAAAAAAAAAAAAAA.' + 'A'.repeat(43) };
	assert.equal((await req(R, '/api/sessions', { headers: sneaky })).status, 401);
	assert.equal((await req(R, '/api/devices/pair-code', { method: 'POST', body: {}, headers: { origin: `http://127.0.0.1:${R}` } })).status, 401);
	assert.equal(await ws(R, { Origin: `http://127.0.0.1:${R}` }), 401, 'the desktop socket needs a device');
	for (const p of ['/pair/', '/pair/pair.js', '/pair/pair.css', '/tokens.css', '/favicon.svg', '/fonts/barlow-latin-400-normal.woff2']) assert.equal((await req(R, p)).status, 200, p);
	const page = await req(R, '/pair/'); assert.match(page.body, /<script type="module" src="\/pair\/pair\.js"><\/script>/); assert.match(page.headers['content-security-policy'], /default-src 'self'/);
	const info = (await req(R, '/api/app/info')).json;
	assert.deepEqual([info.app, info.auth, info.paired, info.locked, info.origin, info.pair.api, info.pair.cookie], ['build', 'pair', false, false, `http://127.0.0.1:${R}`, '/api/devices/pair', 'build_device']);
	// build's own port answers the probe exactly as before
	assert.deepEqual(Object.keys((await req(s.PORT, '/api/app/info')).json).sort(), ['api', 'app', 'callback', 'locked', 'login', 'name', 'origin']);
	assert.equal((await req(s.PORT, '/api/devices/pair', { method: 'POST', body: { code: 'ZZZZ-ZZZZ' } })).status, 400, 'pairing is only on the remote port');
});

test('pair from the PC, use the cookie on the remote port, CSRF, managing rules, revoke ends the open streams', async () => {
	const s = await boot();
	const R = s.RPORT, O = `http://127.0.0.1:${R}`;
	const st = (await req(s.PORT, '/api/devices')).json;
	assert.deepEqual([st.remote, st.canPair, st.here, st.devices.length], [true, true, null, 0]);
	const c = await pairCode(s);
	assert.match(c.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/); assert.deepEqual(c.qrs, [], 'loopback-bound instance: no address to offer');
	assert.equal((await req(R, '/api/devices/pair', { method: 'POST', body: { code: c.code }, headers: { origin: 'http://evil.example' } })).status, 403, 'cross-origin');
	assert.equal((await req(R, '/api/devices/pair', { method: 'POST', body: { code: c.code } })).status, 403, 'no Origin on a POST');
	const paired = await req(R, '/api/devices/pair', { method: 'POST', body: { code: c.code, name: 'Test phone', app: true }, headers: { origin: O, 'user-agent': 'x' } });
	assert.equal(paired.status, 201, paired.body);
	const cookie = cookieFrom(paired);
	assert.ok(cookie); assert.match(paired.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/); assert.doesNotMatch(paired.headers['set-cookie'][0], /Secure/);
	assert.equal(`build_device=${paired.json.cookie.value}`, cookie, 'an app that asks gets the same value once');
	const id = paired.json.device.id;
	assert.equal((await req(R, '/api/devices/pair', { method: 'POST', body: { code: c.code }, headers: { origin: O } })).status, 403, 'single use');
	const H = { cookie };
	assert.equal((await req(R, '/api/sessions', { headers: H })).status, 200);
	assert.equal((await req(R, '/api/me', { headers: H })).json.ip, '127.0.0.1');
	const page = await req(R, '/', { headers: H }); assert.equal(page.status, 200); assert.match(page.headers['set-cookie']?.[0] || '', /^build_device=.*Max-Age=34560000/, 'a page load renews the cookie');
	assert.equal((await req(R, '/api/app/info', { headers: H })).json.paired, true);
	assert.equal((await req(R, '/api/devices', { headers: H })).json.here, id);
	assert.equal((await req(R, '/api/devices', { headers: H })).json.canPair, false, 'a paired phone cannot pair others');
	assert.equal((await req(R, '/api/devices/pair-code', { method: 'POST', body: {}, headers: { ...H, origin: O } })).status, 403);
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...H, origin: 'http://evil.example' } })).status, 403, 'CSRF: another origin');
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...H, origin: `http://127.0.0.1:${s.PORT}` } })).status, 403, 'CSRF: the local port is another origin');
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: H })).status, 403, 'CSRF: no Origin on a PUT');
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...H, origin: O } })).status, 200);
	assert.equal(await ws(R, { ...H, Origin: O }), 404, 'past every gate: the desktop lookup');
	assert.equal(await ws(R, { ...H, Origin: 'http://evil.example' }), 403);
	assert.equal(await ws(R, { ...H, Origin: null }), 403, 'a WebSocket must carry an Origin');
	assert.equal((await req(R, '/uploads/nope.png', { headers: H })).status, 404, 'uploads are served to a device (this one is missing)');
	writeFileSync(`${s.D}/scratch/hello.txt`, 'hi from the PC');
	const fv = await req(R, `/api/file?path=${encodeURIComponent(`${s.D}/scratch/hello.txt`)}&raw=1`, { headers: H }); assert.equal(fv.status, 200); assert.match(fv.body, /hi from the PC/, 'the file viewer works for a device');
	// a second device: the first may not remove it, the PC may
	const c2 = await pairCode(s);
	const p2 = await req(R, '/api/devices/pair', { method: 'POST', body: { secret: c2.secret }, headers: { origin: O } });
	const id2 = p2.json.device.id, H2 = { cookie: cookieFrom(p2) };
	assert.equal((await req(R, `/api/devices/${id2}/revoke`, { method: 'POST', body: {}, headers: { ...H, origin: O } })).status, 403);
	assert.equal((await req(R, `/api/devices/${id}/rename`, { method: 'POST', body: { name: 'Renamed' }, headers: { ...H, origin: O } })).json.device.name, 'Renamed');
	// push sign-ups a device makes go when it is removed (lib/push.mjs dropPaired); another device's and the PC's stay
	const sub = (n) => ({ subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: 'BB'.repeat(32), auth: 'cc'.repeat(8) } }, device: n });
	assert.equal((await req(R, '/api/push/subscribe', { method: 'POST', body: sub('dev1'), headers: { ...H, origin: O } })).status, 201);
	assert.equal((await req(R, '/api/push/app', { method: 'POST', body: { token: 'ab'.repeat(32), env: 'development', device: 'dev1 app' }, headers: { ...H, origin: O } })).status, 201);
	assert.equal((await req(R, '/api/push/subscribe', { method: 'POST', body: sub('dev2'), headers: { ...H2, origin: O } })).status, 201);
	assert.equal((await req(s.PORT, '/api/push/subscribe', { method: 'POST', body: sub('pc') })).status, 201);
	// open streams of device 1 (the feed and a chat's event stream) end when the PC revokes it; device 2's do not
	const feed = stream(R, '/api/feed', H), feed2 = stream(R, '/api/feed', H2);
	assert.equal(await feed.opened, 200); assert.equal(await feed2.opened, 200);
	const rv = await req(s.PORT, `/api/devices/${id}/revoke`, { method: 'POST', body: {} });
	assert.equal(rv.status, 200); assert.deepEqual(rv.json.devices.map((d) => d.id), [id2]);
	assert.equal(await Promise.race([feed.closed, new Promise((r) => setTimeout(() => r('still open'), 3000))]), 'closed', 'the revoked device’s feed closed');
	assert.equal(await Promise.race([feed2.closed, new Promise((r) => setTimeout(() => r('still open'), 300))]), 'still open');
	assert.equal((await req(R, '/api/sessions', { headers: H })).status, 401);
	assert.deepEqual((await req(s.PORT, '/api/push/state')).json.devices.map((d) => d.device).sort(), ['dev2', 'pc'], 'device 1\u2019s Web Push and app sign-ups went with it');
	assert.match(s.log, /revoked "Renamed" \([\w-]{6}\), [1-9]\d* connection\(s\) closed/);
	// "Forget this device" on the device itself: the answer arrives, the cookie is cleared, the connection closes
	const self = await req(R, `/api/devices/${id2}/revoke`, { method: 'POST', body: {}, headers: { ...H2, origin: O } });
	assert.equal(self.status, 200); assert.equal(self.json.pair, '/pair/'); assert.match(self.headers['set-cookie'][0], /^build_device=; .*Max-Age=0/); assert.equal(self.headers.connection, 'close');
	assert.equal(await Promise.race([feed2.closed, new Promise((r) => setTimeout(() => r('still open'), 3000))]), 'closed');
	const disk = readFileSync(`${s.D}/data/devices.json`, 'utf8');
	assert.deepEqual(JSON.parse(disk).devices, []); assert.ok(!disk.includes(paired.json.cookie.value.split('.')[1]));
});

test('pairing brute force over HTTP: 5 wrong typed codes burn it, 10 a minute then 429 with Retry-After, the QR secret still pairs; 2 KB body cap', async () => {
	const s = await boot();
	const R = s.RPORT, O = `http://127.0.0.1:${R}`;
	const pair = (b) => req(R, '/api/devices/pair', { method: 'POST', body: b, headers: { origin: O } });
	const c = await pairCode(s);
	for (let i = 0; i < 5; i++) assert.equal((await pair({ code: 'ZZZZ-ZZZY' })).status, 403);
	assert.equal((await pair({ code: c.code })).status, 403, 'the typed form is burnt');
	assert.equal((await pair({ secret: c.secret })).status, 201, 'its QR code still pairs');
	const c2 = await pairCode(s);
	for (let i = 0; i < 5; i++) assert.equal((await pair({ code: 'ZZZZ-ZZZY' })).status, 403);
	const c3 = await pairCode(s), r = await pair({ code: c3.code });
	assert.equal(r.status, 429, 'ten typed tries in the minute'); assert.ok(Number(r.headers['retry-after']) > 0);
	for (let i = 0; i < 30; i++) assert.equal((await pair({ secret: 'q'.repeat(22) })).status, 403, 'QR guesses: refused, never 429');
	const ok = await pair({ secret: c3.secret }); assert.equal(ok.status, 201, 'the owner\u2019s QR code pairs while typed codes are held up');
	const big = await req(R, '/api/devices/pair', { method: 'POST', body: { code: 'x'.repeat(5000) }, headers: { origin: O } });
	assert.equal(big.status, 413, 'an open endpoint takes 2 KB, not the API\u2019s 48 MB');
	assert.equal((await req(R, '/api/devices', { headers: {} })).status, 401);
	assert.doesNotMatch(s.log, new RegExp([c.code, c2.code, c3.code].map((x) => x.replace('-', '-?')).join('|')), 'codes are never logged');
	assert.doesNotMatch(s.log, new RegExp(c3.secret), 'nor secrets');
});

test('REMOTE_PORT equal to PORT: no remote listener, said in the log, build still serves its own port', async () => {
	const s = await boot({}, { remote: false, rport: 'same' });
	assert.match(s.log, /REMOTE_PORT is build's own PORT/);
	assert.equal((await req(s.PORT, '/api/me')).status, 200);
	const st = (await req(s.PORT, '/api/devices')).json; assert.deepEqual([st.remote, st.canPair], [false, false], 'Settings offers no pairing on build\u2019s own port');
});

test('behind a local TLS proxy (REMOTE_TRUSTED_PROXY + X-Forwarded-Proto https): Secure cookie, https origin, passkeys there and not on plain http', async () => {
	// a device paired earlier (its hash in devices.json)
	const id = 'AAAAAAAAAAAAAAAA', secret = 'B'.repeat(43), token = `${id}.${secret}`;
	const seedDevice = (D) => writeFileSync(`${D}/data/devices.json`, JSON.stringify({ v: 1, devices: [{ id, hash: createHash('sha256').update(secret).digest('hex'), name: 'Old phone', createdAt: 1, lastUsedAt: 1, lastIp: '' }] }));
	const s = await boot({ REMOTE_TRUSTED_PROXY: '127.0.0.1' }, { seed: seedDevice });
	const R = s.RPORT, tls = { 'x-forwarded-for': '192.168.1.40', 'x-forwarded-proto': 'https', host: `127.0.0.1:${R}`, cookie: `build_device=${token}` };
	const page = await req(R, '/', { headers: tls });
	assert.equal(page.status, 200); assert.match(page.headers['set-cookie'][0], /; Secure$/, 'over https the cookie is Secure');
	assert.equal((await req(R, '/api/me', { headers: tls })).json.ip, '192.168.1.40', 'the address the proxy names (display and REMOTE_ALLOW only)');
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...tls, origin: `http://127.0.0.1:${R}` } })).status, 403, 'over https the origin is https://');
	assert.equal((await req(R, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...tls, origin: `https://127.0.0.1:${R}` } })).status, 200);
	const lo = await req(R, '/api/auth/login/options', { method: 'POST', body: { purpose: 'approve', reqId: 'x' }, headers: { ...tls, origin: `https://127.0.0.1:${R}` } });
	assert.equal(lo.status, 200, lo.body); assert.equal(lo.json.rpId, '127.0.0.1', 'Face ID works there (rpID = the host it was opened on)');
	const first = await req(R, '/api/auth/register/options', { method: 'POST', body: {}, headers: { ...tls, origin: `https://127.0.0.1:${R}` } });
	assert.equal(first.status, 403, 'but a device never adds the first passkey (it would turn the lock on for the PC\u2019s own browser)');
	// over plain http (the proxy says nothing of https): no passkeys, and a clear reason
	const direct = await req(R, '/api/auth/register/options', { method: 'POST', body: {}, headers: { cookie: `build_device=${token}`, origin: `http://127.0.0.1:${R}`, 'x-forwarded-for': '192.168.1.41' } });
	assert.equal(direct.status, 400); assert.match(direct.body, /Passkeys need https/);
	// TRUSTED_PROXY plays no part on the remote port, REMOTE_TRUSTED_PROXY none on the local one
	assert.equal((await req(s.PORT, '/api/me')).status, 200, 'the local port: loopback is local as before');
	const t2 = await boot({ TRUSTED_PROXY: '127.0.0.1' }, { seed: seedDevice });
	const r2 = await req(t2.RPORT, '/', { headers: { ...tls, host: `127.0.0.1:${t2.RPORT}` } });
	assert.doesNotMatch(r2.headers['set-cookie'][0], /Secure/, 'TRUSTED_PROXY alone does not make the remote port believe X-Forwarded-Proto');
	assert.equal((await req(t2.RPORT, '/api/me', { headers: { ...tls, host: `127.0.0.1:${t2.RPORT}` } })).json.ip, '127.0.0.1', 'nor X-Forwarded-For');
});

test('once passkeys exist, a paired device cannot add or remove them without Face ID on its address (the lock and the approval check stay on)', async () => {
	const id = 'AAAAAAAAAAAAAAAA', secret = 'B'.repeat(43), token = `${id}.${secret}`;
	const s = await boot({ REMOTE_TRUSTED_PROXY: '127.0.0.1' }, { seed: (D) => {
		writeFileSync(`${D}/data/devices.json`, JSON.stringify({ v: 1, devices: [{ id, hash: createHash('sha256').update(secret).digest('hex'), name: 'Old phone', createdAt: 1, lastUsedAt: 1, lastIp: '' }] }));
		writeFileSync(`${D}/data/auth.json`, JSON.stringify({ secret: 'ab'.repeat(32), passkeys: [{ id: 'fake', publicKey: '', counter: 0, transports: [], deviceName: 'x', createdAt: 1 }] }));
	} });
	const R = s.RPORT, H = { 'x-forwarded-for': '192.168.1.40', 'x-forwarded-proto': 'https', host: `127.0.0.1:${R}`, cookie: `build_device=${token}`, origin: `https://127.0.0.1:${R}` };
	const st = (await req(R, '/api/auth/state', { headers: H })).json;
	assert.deepEqual([st.hasPasskeys, st.unlocked], [true, true], 'a paired device is in although the passkey lock is on');
	for (const [p, b] of [['/api/auth/remove', { id: 'fake' }], ['/api/auth/register/options', {}], ['/api/auth/register/verify', { response: {} }]]) {
		const r = await req(R, p, { method: 'POST', body: b, headers: H }); assert.equal(r.status, 403, p); assert.match(r.body, /only after Face ID here/);
	}
	assert.equal((await req(R, '/api/auth/state', { headers: H })).json.hasPasskeys, true, 'still there');
	const lo = await req(R, '/api/auth/login/options', { method: 'POST', body: { purpose: 'unlock' }, headers: H });
	assert.equal(lo.status, 200, 'Face ID itself (unlock or approve options) is available there');
	// build's own port: unchanged (a process on the box may manage them)
	assert.equal((await req(s.PORT, '/api/auth/register/options', { method: 'POST', body: {}, headers: { origin: `http://127.0.0.1:${s.PORT}` } })).status, 200);
});

test("the live unit's shape: proxy + ALLOW_IPS + PUBLIC_ORIGIN, no REMOTE_PORT: as before, no second listener, nothing to pair", async () => {
	const s = await boot({ TRUSTED_PROXY: '127.0.0.1', ALLOW_IPS: '203.0.113.0/24', PUBLIC_ORIGIN: 'https://build.example.com', ORIGINS: 'https://build.example.com' }, { remote: false });
	const P = { host: 'build.example.com', 'x-forwarded-for': '203.0.113.9' };
	assert.equal((await req(s.PORT, '/api/me', { headers: P })).status, 200, 'the Pi with the public name');
	assert.equal((await req(s.PORT, '/api/me', { headers: { ...P, host: 'evil.example' } })).status, 403);
	assert.equal((await req(s.PORT, '/api/me', { headers: { 'x-forwarded-for': '198.51.100.7', host: 'build.example.com' } })).status, 403, 'off ALLOW_IPS, no gate: refused as before');
	assert.equal((await req(s.PORT, '/api/me')).status, 403, 'the proxy without X-Forwarded-For: refused as before');
	assert.equal((await req(s.PORT, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...P, origin: 'https://build.example.com' } })).status, 200);
	assert.equal((await req(s.PORT, '/api/prefs', { method: 'PUT', body: { hideScratch: true }, headers: { ...P, origin: 'http://evil.example' } })).status, 403);
	const st = (await req(s.PORT, '/api/devices', { headers: P })).json;
	assert.deepEqual([st.remote, st.canPair, st.devices], [false, false, []]);
	assert.equal((await req(s.PORT, '/api/devices/pair-code', { method: 'POST', body: {}, headers: { ...P, origin: 'https://build.example.com' } })).status, 409);
	assert.deepEqual(Object.keys((await req(s.PORT, '/api/app/info', { headers: P })).json).sort(), ['api', 'app', 'callback', 'locked', 'login', 'name', 'origin']);
	assert.doesNotMatch(s.log, /remote access on/);
});

// a raw HTTP/1.1 exchange from a client that never closes on its own (allowHalfOpen: it ignores the server's FIN and goes on sending):
// writes `head`, then one byte every `every` ms (`trickle` of them). -> the answer's head, whether the server ended the connection within
// `wait`, and how long after the answer it did (ms)
function rawExchange(port, head, { trickle = 0, every = 100, wait = 6000 } = {}) {
	return new Promise((resolve) => {
		const s = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
		let buf = '', answeredAt = 0, over = false, timer = null; const t0 = Date.now();
		const done = (closed) => { if (over) return; over = true; clearInterval(timer); clearTimeout(cap); s.destroy(); resolve({ head: buf.split('\r\n\r\n')[0], closed, afterAnswer: answeredAt ? Date.now() - answeredAt : null, total: Date.now() - t0 }); };
		const cap = setTimeout(() => done(false), wait);
		s.on('connect', () => { s.write(head); let n = 0; if (trickle) timer = setInterval(() => { if (n++ < trickle) s.write('x', () => {}); }, every); });
		s.on('data', (c) => { buf += c; if (!answeredAt && buf.includes('\r\n\r\n')) answeredAt = Date.now(); });
		s.on('close', () => done(true)); s.on('error', () => done(true));
	});
}

test('security review: refusals on the remote port end their connection at once (a trickled body included); a paired device keeps alive', async () => {
	const id = 'AAAAAAAAAAAAAAAA', secret = 'B'.repeat(43), token = `${id}.${secret}`;
	const s = await boot({}, { seed: (D) => writeFileSync(`${D}/data/devices.json`, JSON.stringify({ v: 1, devices: [{ id, hash: createHash('sha256').update(secret).digest('hex'), name: 'Old phone', createdAt: 1, lastUsedAt: 1, lastIp: '' }] })) });
	const R = s.RPORT, H = `Host: 127.0.0.1:${R}\r\n`;
	for (const [what, head] of [
		['401 on the API, body still coming', `POST /api/sessions HTTP/1.1\r\n${H}Content-Type: application/json\r\nContent-Length: 100000\r\n\r\n{`],
		['302 to /pair/, keep-alive asked for', `GET /app.js HTTP/1.1\r\n${H}Connection: keep-alive\r\n\r\n`],
		['403 unknown Host, body still coming', `POST /api/devices/pair HTTP/1.1\r\nHost: evil.example\r\nContent-Length: 1000\r\n\r\n`],
		['403 cross-site pairing call, body still coming', `POST /api/devices/pair HTTP/1.1\r\n${H}Origin: http://evil.example\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`],
	]) {
		const r = await rawExchange(R, head, { trickle: 50 });
		assert.ok(r.closed, `${what}: still open ${r.total} ms later`);
		assert.ok(r.afterAnswer !== null && r.afterAnswer < 2500, `${what}: closed ${r.afterAnswer} ms after the answer`);
		assert.match(r.head, /^HTTP\/1\.1 (401|302|403) /, what); assert.match(r.head, /\r\nconnection: close/i, what);
	}
	const kept = await rawExchange(R, `GET /api/me HTTP/1.1\r\n${H}Cookie: build_device=${token}\r\nConnection: keep-alive\r\n\r\n`, { wait: 1200 });
	assert.match(kept.head, /^HTTP\/1\.1 200 /); assert.doesNotMatch(kept.head, /connection: close/i); assert.equal(kept.closed, false, 'a paired device keeps its connection');
});

test('the unpaired deadline cuts a pairing call trickled a byte at a time; a paired request is not cut; the listener has limits of its own', async () => {
	const { remoteAccess, listenRemote, LIMITS } = await import('../lib/remote-access.mjs');
	const hit = { device: { id: 'D1', name: 'P' }, token: 'D1.x' };
	const devices = { verify: (c) => (/good/.test(c || '') ? hit : null), track() {} };
	const RA = remoteAccess({ devices, unpairedMs: 400, lingerMs: 200 });
	const port = await freePort();
	const handle = (req, res) => { const who = RA.caller(req, res); if (RA.gate(req, res, who, new URL(req.url, 'http://x').pathname)) return; req.resume(); req.on('end', () => res.end('read it all\n')); };
	const srv = listenRemote(http, { port, host: '127.0.0.1', handle, onUpgrade: () => {}, localPort: 1 });
	await new Promise((r) => srv.once('listening', r));
	try {
		assert.deepEqual([srv.headersTimeout, srv.requestTimeout, srv.maxConnections ?? null], [LIMITS.headersMs, LIMITS.requestMs, null], 'no hard cap: the soft one drops unpaired sockets instead');
		assert.ok(LIMITS.requestMs < 3 * 3600_000 && LIMITS.headersMs <= 15_000 && LIMITS.unpairedMs <= 30_000);
		const H = `Host: 127.0.0.1:${port}\r\n`;
		const cut = await rawExchange(port, `POST /api/devices/pair HTTP/1.1\r\n${H}Content-Length: 2000\r\n\r\n`, { trickle: 60, every: 50, wait: 4000 });
		assert.ok(cut.closed && cut.total < 1500, `cut after ${cut.total} ms`); assert.equal(cut.head, '', 'no answer: the request never finished');
		const ok = await rawExchange(port, `POST /api/devices/pair HTTP/1.1\r\n${H}Cookie: good\r\nContent-Length: 16\r\n\r\n`, { trickle: 16, every: 50, wait: 1500 });
		assert.match(ok.head, /^HTTP\/1\.1 200 /, 'the paired device sent its 16 bytes over 800 ms and got its answer');
	} finally { srv.close(); srv.closeAllConnections?.(); }
	// a port in use: the listener says so and is not `listening` (Settings then offers no pairing)
	const busy = http.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r));
	const err = console.error; let said = ''; console.error = (m) => { said += m; };
	try {
		const s2 = listenRemote(http, { port: busy.address().port, host: '127.0.0.1', handle, onUpgrade: () => {}, localPort: 1 });
		await new Promise((r) => s2.once('error', () => setImmediate(r)));
		assert.equal(s2.listening, false); assert.match(said, /cannot listen/);
	} finally { console.error = err; busy.close(); }
});

test('security review: a failed bind leaves remote access off in Settings; every new pairing is told; the probe keeps the PC name to paired devices; HEAD', async () => {
	const busy = http.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r));
	try {
		const f = await boot({ REMOTE_PORT: String(busy.address().port) }, { remote: false });
		for (let i = 0; i < 50 && !/cannot listen/.test(f.log); i++) await new Promise((r) => setTimeout(r, 50));
		assert.match(f.log, /\[remote\] cannot listen/);
		const st = (await req(f.PORT, '/api/devices')).json; assert.deepEqual([st.remote, st.canPair], [false, false], 'a port in use: no pairing offered');
	} finally { busy.close(); }
	const D0 = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-remote-stub-'), STUB = `${D0}/push.jsonl`;
	const s = await boot({ PUSH_STUB_FILE: STUB, PAIR_NOTIFY: '1' });
	after(() => rmSync(D0, { recursive: true, force: true }));
	const R = s.RPORT, O = `http://127.0.0.1:${R}`;
	assert.equal((await req(s.PORT, '/api/push/subscribe', { method: 'POST', body: { subscription: { endpoint: 'https://push.example.test/ra', keys: { p256dh: 'p', auth: 'a' } }, device: 'Test' } })).status, 201);
	const info = (await req(R, '/api/app/info')).json;
	assert.equal(info.paired, false); assert.equal('name' in info, false, 'an unpaired caller does not learn the PC name');
	assert.equal((await req(R, '/api/app/info', { method: 'HEAD' })).status, 200, 'HEAD answers like GET (remote)');
	assert.equal((await req(s.PORT, '/api/app/info', { method: 'HEAD' })).status, 200, 'HEAD answers like GET (local)');
	const c = await pairCode(s);
	const paired = await req(R, '/api/devices/pair', { method: 'POST', body: { code: c.code, name: 'Kitchen tablet' }, headers: { origin: O } });
	assert.equal(paired.status, 201, paired.body);
	const H = { cookie: cookieFrom(paired) };
	assert.equal(typeof (await req(R, '/api/app/info', { headers: H })).json.name, 'string', 'a paired device gets the name');
	let sent = '';
	for (let i = 0; i < 60 && !/Kitchen tablet/.test(sent); i++) { await new Promise((r) => setTimeout(r, 50)); try { sent = readFileSync(STUB, 'utf8'); } catch {} }
	const msg = sent.split('\n').filter(Boolean).map((l) => JSON.parse(l).payload).find((p) => /Kitchen tablet/.test(JSON.stringify(p)));
	assert.ok(msg, `a push for the new pairing:\n${sent}`);
	assert.match(msg.title, /New device paired/); assert.match(msg.body, /"Kitchen tablet" was paired from 127\.0\.0\.1 at .*\d/); assert.match(msg.body, /Settings, Phones and other devices/);
	assert.doesNotMatch(sent, new RegExp(c.code.replace('-', '-?')), 'no code in it');
});

test('security review: the share listener answers only to its own names (the DNS-rebinding check), its WebSocket too', async () => {
	const SP = await freePort();
	const s = await boot({ SHARE_PORT: String(SP), SHARE_ORIGIN: 'https://share.example.com', ALLOWED_HOSTS: 'pc.lan' }, { remote: false });
	for (let i = 0; i < 60 && !/public view links on/.test(s.log); i++) await new Promise((r) => setTimeout(r, 50));
	for (const h of ['evil.example', 'share.example.com.evil.example']) {
		const r = await req(SP, '/s/AAAAAAAAAAAAAAAAAAAAAA', { headers: { host: h } });
		assert.equal(r.status, 403, h); assert.match(r.body, /Unknown host name/); assert.equal(r.headers.connection, 'close');
		assert.equal(await ws(SP, { Host: h }), 403, `ws ${h}`);
	}
	for (const h of ['share.example.com', `127.0.0.1:${SP}`, 'localhost', 'pc.lan']) assert.equal((await req(SP, '/s/AAAAAAAAAAAAAAAAAAAAAA', { headers: { host: h } })).status, 404, `${h}: past the check, an unknown link`);
	assert.doesNotMatch(s.log, /AAAAAAAAAAAAAAAAAAAAAA/, 'the denied-host line leaves the link path out');
});

test('installer review: the pairing sheet gets the published address (REMOTE_URLS, else BUILD_REMOTE_PORT in Docker), not the container port', async () => {
	const a = await boot({ REMOTE_URLS: 'https://pc.lan:8443' });
	const ca = await pairCode(a);
	assert.deepEqual([ca.port, ca.scheme, ca.base], [8443, 'https', 'https://pc.lan:8443']); assert.notEqual(ca.port, a.RPORT);
	assert.equal(ca.qrs[0].url, `https://pc.lan:8443/pair/#${ca.secret}`);
	const b = await boot({ BUILD_IN_DOCKER: '1', BUILD_REMOTE_PORT: '4011' });
	const cb = await pairCode(b);
	assert.deepEqual([cb.port, cb.scheme, cb.base, cb.qrs], [4011, 'http', '', []], 'the host port compose publishes, not the listener port');
	const c = await boot({ BUILD_IN_DOCKER: '1', BUILD_REMOTE_PORT: '4011', REMOTE_TRUSTED_PROXY: '172.29.88.3' });
	assert.deepEqual([(await pairCode(c)).scheme, (await pairCode(c)).port], ['https', 4011], 'the lan profile: Caddy, https');
	const d = await boot();
	assert.deepEqual([(await pairCode(d)).port, (await pairCode(d)).scheme], [d.RPORT, 'http'], 'native: the listener itself');
});

test('second review: a flood of idle sockets that reconnect when dropped never locks a paired device out (the soft cap drops unpaired ones)', async () => {
	const { remoteAccess, listenRemote } = await import('../lib/remote-access.mjs');
	const hit = { device: { id: 'D1', name: 'P' }, token: 'D1.x' };
	const RA = remoteAccess({ devices: { verify: (c) => (/good/.test(c || '') ? hit : null), track() {} } });
	const port = await freePort(), logs = [];
	const handle = (req, res) => { const who = RA.caller(req, res); if (RA.gate(req, res, who, new URL(req.url, 'http://x').pathname)) return; res.end('ok\n'); };
	const srv = listenRemote(http, { port, host: '127.0.0.1', handle, onUpgrade: () => {}, localPort: 1, limits: { maxConnections: 20, log: (m) => logs.push(m) } });
	await new Promise((r) => srv.once('listening', r));
	let flooding = true, floodConns = 0;
	const flood = () => { if (!flooding) return; floodConns++; const s = net.connect(port, '127.0.0.1'); s.on('error', () => {}); s.on('close', () => setImmediate(flood)); }; // sends nothing, comes back at once
	const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
	try {
		for (let i = 0; i < 30; i++) flood();
		await new Promise((r) => setTimeout(r, 300));
		let ok = 0, failed = 0;
		for (let i = 0; i < 40; i++) {
			const r = await new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port, path: '/api/me', headers: { cookie: 'build_device=good' }, agent }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.on('error', () => resolve(0)); q.end(); });
			if (r === 200) ok++; else failed++;
			await new Promise((r2) => setTimeout(r2, 25));
		}
		assert.equal(failed, 0, `paired requests: ${ok} through, ${failed} reset`);
		assert.ok(floodConns > 40, `the flood was churning (${floodConns} connections)`);
		assert.ok(srv.connCount() <= 21, `the cap held (${srv.connCount()})`);
		assert.equal(logs.length, 1, 'drops are logged at most once a minute'); assert.match(logs[0], /remote port is full \(20 connections\): dropped \d+ connection\(s\) not from a paired device/);
	} finally { flooding = false; agent.destroy(); srv.close(); srv.closeAllConnections?.(); }
});
