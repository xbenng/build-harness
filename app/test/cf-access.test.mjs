// The Cloudflare Tunnel option's Access check (lib/cf-access.mjs; Ben, 2026-12-18: "Check it, refuse without", "Still pair"):
//   - unit: a token signed by the team's key, for this audience, in time, passes; every other shape is refused; the key list is fetched
//     once, again for an unknown key (not more than every 30 s), and a team or audience missing refuses everything (fail closed)
//   - server: a spawned build whose remote port sees the test as the cloudflared container (CLOUDFLARE_PROXY=127.0.0.1) and fetches the
//     team's keys from a local stand-in: no token, a forged one, another audience: 403 with Connection: close; a good token: the remote port's
//     own rules (the pairing page, a 302 elsewhere, 401 for the API), so Access never pairs; the WebSocket is refused without a token;
//     a CLOUDFLARE_PROXY without a team refuses everything; other peers (not the cloudflared address) are not asked for a token.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { cfAccess, teamName } from '../lib/cf-access.mjs';
const here = import.meta.dirname;

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const AUD = 'a'.repeat(64), ISS = 'https://acme.cloudflareaccess.com';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(body = {}, { kid = 'k1', key = privateKey, alg = 'RS256' } = {}) {
	const s = Math.floor(Date.now() / 1000), head = b64({ alg, kid, typ: 'JWT' });
	const payload = b64({ aud: [AUD], iss: ISS, email: 'owner@example.com', iat: s, nbf: s, exp: s + 3600, type: 'app', ...body });
	return `${head}.${payload}.${cryptoSign('RSA-SHA256', Buffer.from(`${head}.${payload}`), key).toString('base64url')}`;
}
const req = (tok, peer = '172.29.88.248') => ({ socket: { remoteAddress: peer }, headers: tok == null ? {} : { 'cf-access-jwt-assertion': tok } });

test('teamName: the bare team from what people paste', () => {
	for (const t of ['acme', 'ACME', 'acme.cloudflareaccess.com', 'https://acme.cloudflareaccess.com/', 'https://acme.cloudflareaccess.com/cdn-cgi/access/certs']) assert.equal(teamName(t), 'acme', t);
});

test('cfAccess: verifies RS256 tokens from the team for this audience, refuses everything else; keys fetched once, again for a new key', async () => {
	let t = 1_800_000_000_000, fetched = 0;
	const c = cfAccess({ peer: '172.29.88.248', team: 'acme', aud: AUD, fetchJson: async (u) => { fetched++; assert.equal(u, `${ISS}/cdn-cgi/access/certs`); return { keys: [JWK] }; }, now: () => t });
	assert.ok(c.from(req('x'))); assert.ok(!c.from(req('x', '172.29.88.250'))); assert.ok(c.from(req('x', '::ffff:172.29.88.248')));
	t = Date.now();
	assert.equal(c.verify(req(jwt())), null, 'no keys yet: the caller loads them first');
	await c.load(); assert.equal(fetched, 1);
	assert.deepEqual(c.verify(req(jwt())), { ok: true, email: 'owner@example.com' });
	const bad = {
		'no token': req(null), 'not a JWT': req('abc'), 'garbage parts': req('a.b.c'),
		'HS256': req(jwt({}, { alg: 'HS256' })), 'wrong signer': req(jwt({}, { key: other.privateKey })),
		'another audience': req(jwt({ aud: ['b'.repeat(64)] })), 'another team': req(jwt({ iss: 'https://evil.cloudflareaccess.com' })),
		'expired': req(jwt({ exp: Math.floor(Date.now() / 1000) - 120 })), 'not yet': req(jwt({ nbf: Math.floor(Date.now() / 1000) + 600 })),
		'tampered body': req(jwt().replace(/^([^.]+)\.([^.]+)\./, (m, h) => `${h}.${b64({ aud: [AUD], iss: ISS, exp: 9e9 })}.`)),
		'too long': req('x'.repeat(20000)),
	};
	for (const [name, r] of Object.entries(bad)) { const v = c.verify(r); assert.equal(v?.ok, false, name); assert.ok(v.why, name); }
	assert.equal(c.verify(req(jwt({ aud: AUD }))).ok, true, 'aud as a plain string');
	// a key that is not in the list: fetched again, at most every 30 s
	assert.equal(c.verify(req(jwt({}, { kid: 'k2' }))).ok, false, 'a fresh list does not know k2: refused, no refetch');
	t += 31_000; assert.equal(c.verify(req(jwt({}, { kid: 'k2' }))), null, 'an older list: fetch again');
	await c.load(); assert.equal(fetched, 2);
	// header or body that decode to JSON null / a number: refused, not a crash
	for (const tok of [`${b64(null)}.${b64({})}.x`, `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(null)}.x`, `${b64(5)}.${b64(5)}.x`]) assert.equal(c.verify(req(tok)).ok, false, tok);
});

test('cfAccess: a request relayed by a trusted proxy whose last X-Forwarded-For hop is cloudflared is checked too (no bypass via the LAN Caddy)', () => {
	const c = cfAccess({ peer: '172.29.88.248', trusted: ['172.29.88.250'], team: 'acme', aud: AUD, fetchJson: async () => ({ keys: [JWK] }) });
	const via = (xff, peer = '172.29.88.250') => ({ socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': xff } });
	assert.ok(c.from(via('172.29.88.248')), 'Caddy relaying cloudflared');
	assert.ok(c.from(via('203.0.113.9, 172.29.88.248')), 'the last hop counts');
	assert.ok(!c.from(via('172.29.88.248, 10.50.0.5')), 'a client cannot claim it: only the last hop, which Caddy writes');
	assert.ok(!c.from(via('172.29.88.248', '10.50.0.9')), 'an untrusted peer: its header is not believed');
	assert.ok(!c.from(via('10.50.0.5')), 'an ordinary LAN phone through Caddy');
});

test('config: in Docker CLOUDFLARE_PROXY defaults to the cloudflared address; outside it, nothing', async () => {
	const run = (env) => new Promise((resolve) => {
		const p = spawn(process.execPath, ['--input-type=module', '-e', "const c = await import('../lib/config.mjs'); console.log(JSON.stringify([c.CLOUDFLARE_PROXY, c.CF_ACCESS.announce]))"],
			{ cwd: here, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
		let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('close', () => resolve(JSON.parse(o.trim().split('\n').pop())));
	});
	assert.deepEqual(await run({ BUILD_IN_DOCKER: '1' }), ['172.29.88.248', false], 'Docker: checked by default, no boot warning without a tunnel');
	assert.deepEqual(await run({}), ['', false]);
	assert.deepEqual(await run({ BUILD_IN_DOCKER: '1', COMPOSE_PROFILES: 'lan,cloudflare' }), ['172.29.88.248', true], 'the profile on: warn when the team is missing');
});

test('cfAccess: no team or no audience refuses everything (fail closed); a failing key list is retried at most every 30 s', async () => {
	for (const o of [{ team: '', aud: AUD }, { team: 'acme', aud: '' }, { team: 'not a team!', aud: AUD }]) {
		const c = cfAccess({ peer: '172.29.88.248', ...o, fetchJson: async () => ({ keys: [JWK] }) });
		assert.equal(c.ready, false); const v = c.verify(req(jwt())); assert.equal(v.ok, false); assert.match(v.why, /CF_ACCESS_TEAM/);
		await assert.rejects(c.load());
	}
	let t = 1000, n = 0;
	const c = cfAccess({ peer: 'p', team: 'acme', aud: AUD, now: () => t, fetchJson: async () => { n++; throw new Error('offline'); } });
	await assert.rejects(c.load()); await assert.rejects(c.load()); assert.equal(n, 1, 'not again within 30 s');
	t += 31_000; await assert.rejects(c.load()); assert.equal(n, 2);
	const empty = cfAccess({ peer: 'p', team: 'acme', aud: AUD, fetchJson: async () => ({ keys: [] }) });
	await assert.rejects(empty.load(), /no RSA keys/);
});

// ---- the server ----
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const servers = [], stands = [];
after(async () => {
	for (const s of stands) s.close();
	for (const { srv, D } of servers) {
		const gone = new Promise((r) => (srv.exitCode !== null ? r() : srv.once('exit', r)));
		try { process.kill(-srv.pid, 'SIGTERM'); } catch {}
		await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
		try { process.kill(-srv.pid, 'SIGKILL'); } catch {}
		rmSync(D, { recursive: true, force: true });
	}
});
async function boot(extra) {
	const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-cfa-'); for (const d of ['data', 'scratch', 'claude', 'jobs']) mkdirSync(`${D}/${d}`);
	const PORT = await freePort(), RPORT = await freePort();
	const env = { ...process.env };
	for (const k of Object.keys(env)) if (/^(HOST|TRUSTED_PROXY|ALLOW_IPS|ORIGINS|PUSH_SUBJECT|BUILD_PROGRESS|BUILD_LIVE|PROXY_GATE_SECRET|PUBLIC_ORIGIN|DIRECT_ALLOW|REMOTE_.*|ALLOWED_HOSTS|BUILD_IN_DOCKER|BUILD_BIND|LAN_.*|LOCAL_CA_ORIGIN|COMPOSE_PROFILES|CLOUDFLARE_PROXY|CF_ACCESS_.*|CLAUDE_CODE_.*)$/.test(k)) delete env[k];
	const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', REMOTE_PORT: String(RPORT), DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, ACCOUNTS: `personal:${D}/claude`, CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-cfa-${PORT}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', PAIR_NOTIFY: '0', SEARCH_WARM: '0', ...extra }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	const s = { srv, D, PORT, RPORT, log: '' }; servers.push(s);
	const seen = () => /build on /.test(s.log) && /remote access on /.test(s.log) && /control socket/.test(s.log);
	await new Promise((r) => { const t = setTimeout(r, 15000); const f = (c) => { s.log += c; if (seen()) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); });
	assert.ok(seen(), `server did not start:\n${s.log}`);
	return s;
}
const get = (port, p, headers = {}) => new Promise((resolve) => {
	const r = http.request({ host: '127.0.0.1', port, path: p, headers: { host: 'build.example.com', ...headers }, agent: false }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
	r.on('error', (e) => resolve({ status: 0, error: e.message })); r.end();
});
const upgrade = (port, p, headers = {}) => new Promise((resolve) => {
	const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${p} HTTP/1.1\r\nHost: build.example.com\r\nOrigin: https://build.example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`));
	let b = ''; s.on('data', (c) => { b += c; }); s.on('close', () => resolve(b)); s.on('error', () => resolve(b)); setTimeout(() => s.destroy(), 3000);
});

test('server: through the tunnel only a valid Access login gets in, and it still only reaches the pairing page (Access never pairs)', async () => {
	let hits = 0;
	const stand = http.createServer((q, r) => { hits++; r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ keys: [JWK] })); });
	await new Promise((r) => stand.listen(0, '127.0.0.1', r)); stands.push(stand);
	const s = await boot({ CLOUDFLARE_PROXY: '127.0.0.1', REMOTE_TRUSTED_PROXY: '127.0.0.1', REMOTE_URLS: 'https://build.example.com', COMPOSE_PROFILES: 'cloudflare', CF_ACCESS_TEAM: 'acme', CF_ACCESS_AUD: AUD, CF_ACCESS_CERTS_URL: `http://127.0.0.1:${stand.address().port}/certs` });
	const fwd = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' };
	const none = await get(s.RPORT, '/pair/', fwd);
	assert.equal(none.status, 403); assert.match(none.body, /Cloudflare Access/); assert.equal(none.headers.connection, 'close');
	const forged = await get(s.RPORT, '/pair/', { ...fwd, 'cf-access-jwt-assertion': jwt({}, { key: other.privateKey }) });
	assert.equal(forged.status, 403); assert.match(forged.body, /signature/);
	assert.equal((await get(s.RPORT, '/pair/', { ...fwd, 'cf-access-jwt-assertion': jwt({ aud: ['x'] }) })).status, 403, 'another application');
	const ok = await get(s.RPORT, '/pair/', { ...fwd, 'cf-access-jwt-assertion': jwt() });
	assert.equal(ok.status, 200, 'a valid login reaches the pairing page'); assert.match(ok.body, /Pair this device/);
	const page = await get(s.RPORT, '/', { ...fwd, 'cf-access-jwt-assertion': jwt() });
	assert.equal(page.status, 302, 'but not build: no device, so the pairing page'); assert.equal(page.headers.location, '/pair/');
	assert.equal((await get(s.RPORT, '/api/sessions', { ...fwd, 'cf-access-jwt-assertion': jwt() })).status, 401, 'the API needs a paired device');
	assert.ok(hits >= 1 && hits <= 2, `the key list was fetched once (at boot or first use), not per request: ${hits}`);
	assert.match(await upgrade(s.RPORT, '/api/desktop/1/ws', fwd), /^HTTP\/1\.1 403/, 'the WebSocket without a token');
	// build's own port is not the tunnel: no token asked for there (its own admission applies)
	assert.notEqual((await get(s.PORT, '/healthz', { host: '127.0.0.1' })).status, 403);
	assert.match(s.log, /\[denied cloudflare\]/);
});

test('server: CLOUDFLARE_PROXY without a team or audience refuses everything through the tunnel, and says so at boot', async () => {
	const s = await boot({ CLOUDFLARE_PROXY: '127.0.0.1', REMOTE_TRUSTED_PROXY: '127.0.0.1', REMOTE_URLS: 'https://build.example.com' });
	const r = await get(s.RPORT, '/pair/', { 'x-forwarded-proto': 'https', 'cf-access-jwt-assertion': jwt() });
	assert.equal(r.status, 403); assert.match(r.body, /CF_ACCESS_TEAM/);
	assert.match(s.log, /CLOUDFLARE_PROXY is set but CF_ACCESS_TEAM or CF_ACCESS_AUD is not/);
});

test('server: without CLOUDFLARE_PROXY nothing changes on the remote port (no token asked for)', async () => {
	const s = await boot({ REMOTE_URLS: 'http://build.example.com' });
	assert.equal((await get(s.RPORT, '/pair/')).status, 200);
});
