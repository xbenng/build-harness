// The push relay (push-relay/) end to end with build's sender (lib/pushrelay.mjs) and lib/push.mjs: the real relay process on free ports
// with its APNs stub file in place of Apple, an "app" in this test that registers its APNs token with the relay and decrypts what Apple
// would hand it. No fixed sleeps or ports: the relay prints its listen lines, ports are the OS's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createECDH, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PushRelay, pushRelayFor, topicFor, FIT } from '../lib/pushrelay.mjs';
import { pushRelayConfig } from '../lib/config.mjs';
import { Push } from '../lib/push.mjs';
import { Relay, Store, Counters, checkBody, apnsRequest, clientKey, BODY_MAX } from '../../push-relay/relay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const D = mkdtempSync(path.join(os.tmpdir(), 'push-relay-test-'));
const STUB = path.join(D, 'apple.jsonl');
let proc, base, adminBase;

// the app's side of RFC 8291 (as in unifiedpush.test.mjs): what the service extension will do
function appKeys() { const e = createECDH('prime256v1'); e.generateKeys(); const auth = randomBytes(16); return { e, auth, p256dh: e.getPublicKey().toString('base64url'), authB64: auth.toString('base64url') }; }
function decrypt(body, k) {
	const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
	const ikm = Buffer.from(hkdfSync('sha256', k.e.computeSecret(asPub), k.auth, Buffer.concat([Buffer.from('WebPush: info\0'), k.e.getPublicKey(), asPub]), 32));
	const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
	const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(-16));
	const pt = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
	return JSON.parse(pt.subarray(0, -1).toString('utf8'));
}
const apple = () => (existsSync(STUB) ? readFileSync(STUB, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const req = async (method, url, body, headers = {}) => { const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null, headers: r.headers }; };
const register = async (token = randomBytes(32).toString('hex')) => (await req('POST', `${base}/v1/devices`, { platform: 'ios', token, env: 'production' })).body;

before(async () => {
	proc = spawn(process.execPath, [path.join(HERE, '../../push-relay/server.mjs')], { env: { PATH: process.env.PATH, HOME: D, RELAY_PORT: '0', RELAY_ADMIN_PORT: '0', RELAY_DATA: path.join(D, 'relay.json'), RELAY_APNS_STUB: STUB, RELAY_LIMITS: JSON.stringify({ signupsPerAddressPerDay: 50 }) }, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = '';
	await new Promise((resolve, reject) => {
		proc.stdout.on('data', (c) => { out += c; const p = /listening on [\d.]+:(\d+)/.exec(out), a = /admin on [\d.]+:(\d+)/.exec(out); if (p && a) { base = `http://127.0.0.1:${p[1]}`; adminBase = `http://127.0.0.1:${a[1]}`; resolve(); } });
		proc.stderr.on('data', (c) => { out += c; }); proc.on('exit', (c) => reject(new Error(`relay exited ${c}: ${out}`)));
	});
});
after(async () => { if (proc && proc.exitCode == null) { const done = new Promise((r) => proc.on('exit', r)); proc.kill('SIGTERM'); await done; } rmSync(D, { recursive: true, force: true }); });

test('config: https origin only, http with the test switch, empty = off', () => {
	assert.deepEqual(pushRelayConfig({}), { url: null, allowHttp: false });
	assert.equal(pushRelayConfig({ PUSH_RELAY_URL: 'https://Push.Example.com/some/path/' }).url, 'https://push.example.com');
	assert.equal(pushRelayConfig({ PUSH_RELAY_URL: 'http://push.example.com' }).url, null);
	assert.equal(pushRelayConfig({ PUSH_RELAY_URL: 'http://127.0.0.1:9', PUSH_RELAY_ALLOW_HTTP: '1' }).url, 'http://127.0.0.1:9');
	assert.equal(pushRelayFor({ url: 'https://p.example' }, false, '/x'), null, 'a test instance never reaches a real relay');
	assert.ok(pushRelayFor({ url: 'https://p.example' }, true, '/x') instanceof PushRelay);
});

// what Apple gets holds a random hex device token and a base64 ciphertext, so a short id or name ('abc', 'Home') can turn up in it by
// chance. These can't (hyphens: not in hex or in the ciphertext's base64), and the id still fits whole in the 22-character collapse id,
// so a raw id leaking there, even cut to that length, is caught.
const SID = 'zq-sid-5f0e7c1a-92bd', PROJECT = 'zq-project-Home-7d21';

test('end to end: sign-up on first push, an encrypted alert, what Apple gets reveals nothing, the app decrypts it', async () => {
	const k = appKeys(), dev = await register();
	assert.match(dev.endpoint, new RegExp(`^${base}/v1/push/[A-Za-z0-9_-]{22}$`));
	const file = path.join(D, 'build-a.json'), relay = new PushRelay({ url: base, allowHttp: true }, { file });
	const push = new Push({ file: path.join(D, 'push-a.json'), subject: 'mailto:x@example.com', send: async () => {}, relay });
	push.subscribeApp(dev.endpoint, 'relay', 'iPhone app', { p256dh: k.p256dh, auth: k.authB64, install: 'i1' });
	assert.equal(push.list()[0].env, 'relay');
	const secret = 'The deploy of the secret thing finished';
	const r = await push.send({ title: `${PROJECT}: deploy`, body: secret, url: `/#/s/${SID}`, tag: SID, badge: 3, rich: { sid: SID, kind: 'done', chat: 'deploy', project: PROJECT, text: secret + ' in full' } }, { detail: true });
	assert.equal(r.sent, 1, JSON.stringify(r.results));
	assert.equal(statSync(file).mode & 0o777, 0o600, 'the instance token file is private');
	const got = apple().at(-1);
	assert.ok(!JSON.stringify(got).includes('secret') && !JSON.stringify(got).includes(PROJECT) && !JSON.stringify(got).includes(SID), 'nothing of the message reaches Apple or the relay in the clear');
	assert.deepEqual(got.payload.aps.alert, { title: 'Build', body: 'New notification' }); assert.equal(got.payload.aps['mutable-content'], 1);
	assert.equal(got.headers['apns-push-type'], 'alert'); assert.equal(got.headers['apns-priority'], '10');
	assert.equal(got.headers['apns-collapse-id'], topicFor(k.authB64, SID), 'one entry per chat, by an HMAC the relay cannot reverse');
	const pt = decrypt(Buffer.from(got.payload.e, 'base64'), k);
	assert.equal(pt.aps.alert.body, secret); assert.equal(pt.aps.badge, 3); assert.equal(pt.aps['thread-id'], SID); assert.equal(pt.url, `/#/s/${SID}`);
	assert.equal(pt.build.text, secret + ' in full'); assert.equal(pt.aps.category, 'build.chat');
	// background: the widget snapshot and a dismissed chat's clear, both encrypted; 'apns'-only sends include the relay
	assert.equal(await push.sendBackground({ clear: { sid: SID } }, { only: 'apns', collapse: `clear-${SID}` }), 1);
	const bg = apple().at(-1);
	assert.equal(bg.headers['apns-push-type'], 'background'); assert.equal(bg.headers['apns-priority'], '5'); assert.deepEqual(bg.payload.aps, { 'content-available': 1 });
	assert.deepEqual(decrypt(Buffer.from(bg.payload.e, 'base64'), k), { clear: { sid: SID } });
});

test('a big reply is cut to fit, the relay takes it and Apple gets under 4096 bytes', async () => {
	const k = appKeys(), dev = await register(), relay = new PushRelay({ url: base, allowHttp: true }, { file: path.join(D, 'build-big.json') });
	const r = await relay.send({ token: dev.endpoint, p256dh: k.p256dh, auth: k.authB64 }, { title: 'T', body: 'é'.repeat(2000), url: '/', tag: 't', rich: { sid: 's', kind: 'done', text: '"\n'.repeat(5000) } });
	assert.equal(r.ok, true, r.reason);
	const got = apple().at(-1); assert.ok(Buffer.byteLength(JSON.stringify(got.payload)) < 4096);
	const pt = decrypt(Buffer.from(got.payload.e, 'base64'), k); assert.ok(Buffer.byteLength(JSON.stringify(pt)) <= FIT);
});

test('another server cannot use a handle; sign-out, a dead device and revocation', async () => {
	const k = appKeys(), dev = await register(), d = { token: dev.endpoint, p256dh: k.p256dh, auth: k.authB64 };
	const a = new PushRelay({ url: base, allowHttp: true }, { file: path.join(D, 'build-x.json') }), b = new PushRelay({ url: base, allowHttp: true }, { file: path.join(D, 'build-y.json') });
	assert.equal((await a.send(d, { title: 'T', body: 'B' })).ok, true, 'the first server to push owns it');
	const other = await b.send(d, { title: 'T', body: 'B' }); assert.equal(other.ok, false); assert.equal(other.status, 404);
	// the relay refuses anything but an RFC 8291 body
	const tok = a.cred.token;
	assert.equal((await fetch(dev.endpoint, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, body: 'hello plaintext' })).status, 415);
	assert.equal((await fetch(dev.endpoint, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-encoding': 'aes128gcm' }, body: Buffer.alloc(200) })).status, 400);
	assert.equal((await fetch(dev.endpoint, { method: 'POST', body: 'x' })).status, 401);
	// sign-out: the app deletes its endpoint; the server is then told it is gone
	assert.equal((await fetch(dev.endpoint, { method: 'DELETE' })).status, 204);
	const gone = await a.send(d, { title: 'T', body: 'B' }); assert.equal(gone.gone, true);
	// Apple says Unregistered (the stub: tokens starting "dead"): gone, and the relay forgets the handle
	const dead = await register('dead' + randomBytes(30).toString('hex')), dd = { token: dead.endpoint, p256dh: k.p256dh, auth: k.authB64 };
	assert.equal((await a.send(dd, { title: 'T', body: 'B' })).gone, true);
	assert.equal((await a.send(dd, { title: 'T', body: 'B' })).status, 410);
	// revoke: the token stops working, its handles go; the server signs up again on its own but the old handles stay gone
	const dev2 = await register(), d2 = { token: dev2.endpoint, p256dh: k.p256dh, auth: k.authB64 };
	assert.equal((await a.send(d2, { title: 'T', body: 'B' })).ok, true);
	assert.equal((await req('POST', `${adminBase}/admin/instances/${a.cred.id}/revoke`, {})).status, 200);
	const after = await a.send(d2, { title: 'T', body: 'B' });
	assert.equal(after.gone, true, 'a revoked server\'s devices must register again');
	const list = (await req('GET', `${adminBase}/admin/instances`)).body;
	assert.ok(list.some((i) => i.id === a.cred.id), 'it signed up again under a new id');
	// suspend: 403, not gone
	const dev3 = await register(), d3 = { token: dev3.endpoint, p256dh: k.p256dh, auth: k.authB64 };
	assert.equal((await a.send(d3, { title: 'T', body: 'B' })).ok, true);
	await req('POST', `${adminBase}/admin/instances/${a.cred.id}/suspend`, {});
	const s = await a.send(d3, { title: 'T', body: 'B' }); assert.equal(s.status, 403); assert.equal(s.gone, false);
	await req('POST', `${adminBase}/admin/instances/${a.cred.id}/resume`, {});
	assert.equal((await a.send(d3, { title: 'T', body: 'B' })).ok, true);
	// /v1/me
	const me = await req('GET', `${base}/v1/me`, null, { authorization: `Bearer ${a.cred.token}` });
	assert.equal(me.status, 200); assert.equal(me.body.id, a.cred.id); assert.ok(me.body.used.alertsHour >= 1);
});

test('quotas: per instance per hour, per handle, a 429 with Retry-After the sender reports', async () => {
	const k = appKeys(), dev = await register(), relay = new PushRelay({ url: base, allowHttp: true }, { file: path.join(D, 'build-q.json') });
	const d = { token: dev.endpoint, p256dh: k.p256dh, auth: k.authB64 };
	assert.equal((await relay.send(d, { title: 'T', body: 'B' })).ok, true);
	assert.equal((await req('POST', `${adminBase}/admin/instances/${relay.cred.id}/quota`, { alertsPerHour: 2 })).status, 200);
	assert.equal((await req('POST', `${adminBase}/admin/instances/${relay.cred.id}/quota`, { nonsense: 2 })).status, 400);
	assert.equal((await relay.send(d, { title: 'T', body: 'B' })).ok, true);
	const r = await relay.send(d, { title: 'T', body: 'B' }); assert.equal(r.status, 429); assert.match(r.reason, /rate limited/);
	assert.equal((await relay.sendBackground(d, { widget: { v: 1, at: 1, rows: [] } })).ok, true, 'background pushes have their own window');
});

// the rules in-process with a fake clock: windows, sign-up limits, idle handles, the body check
test('relay rules with a fake clock', async () => {
	let t = 1_000_000_000_000; const now = () => t;
	const c = new Counters(now);
	assert.equal(c.take('x', 2, 3600_000), null); assert.equal(c.take('x', 2, 3600_000), null); assert.ok(c.take('x', 2, 3600_000) > 0);
	t += 3600_000; assert.equal(c.take('x', 2, 3600_000), null, 'a new window');
	const r = new Relay({ store: new Store(null), apns: { send: async () => ({ status: 200 }) }, publicUrl: 'https://p.example', now, limits: { signupsPerAddressPerDay: 2, idleDays: 1 } });
	assert.equal(r.signup('1.2.3.4').status, 201); assert.equal(r.signup('1.2.3.4').status, 201);
	const no = r.signup('1.2.3.4'); assert.equal(no.status, 429); assert.ok(no.wait > 0);
	assert.equal(r.signup('5.6.7.8').status, 201, 'per address');
	assert.equal(r.register('1.2.3.4', { platform: 'android', token: 'ab'.repeat(32), env: 'production' }).status, 400);
	const tokn = 'cd'.repeat(32), handles = [];
	for (let i = 0; i < 10; i++) handles.push(r.register('9.9.9.9', { platform: 'mac', token: tokn, env: 'development' }).body.handle);
	assert.equal(Object.values(r.store.devices).filter((x) => x.token === tokn).length, 8, 'a few handles per token, the oldest dropped');
	t += 2 * 86_400_000; await r.tidy();
	assert.equal(Object.keys(r.store.devices).length, 0, 'unclaimed handles are dropped'); assert.equal(r.store.size, 0); assert.equal(r.store.byToken.size, 0);
	assert.match(checkBody(Buffer.alloc(BODY_MAX + 1)), /over/); assert.match(checkBody(Buffer.alloc(50)), /short/);
	const ok = Buffer.alloc(300); ok.writeUInt32BE(4096, 16); ok[20] = 65; ok[21] = 4; assert.equal(checkBody(ok), null);
	const bg = apnsRequest({ kind: 'background', body: ok, topic: null, ttl: 999_999, urgency: 'high', now: t });
	assert.equal(bg.headers['apns-priority'], '5'); assert.equal(Number(bg.headers['apns-expiration']), Math.floor(t / 1000) + 86_400, 'TTL capped at a day');
});

test('a relay entry needs the relay switched on and both encryption keys; others are refused', () => {
	const push = new Push({ file: path.join(D, 'push-r.json'), subject: 'mailto:x@example.com', send: async () => {} });
	assert.throws(() => push.subscribeApp(`${base}/v1/push/${'a'.repeat(22)}`, 'relay', 'iPhone app', {}), /PUSH_RELAY_URL/);
	const on = new Push({ file: path.join(D, 'push-s.json'), subject: 'mailto:x@example.com', send: async () => {}, relay: new PushRelay({ url: base, allowHttp: true }, { file: path.join(D, 'x.json') }) });
	const k = appKeys();
	assert.throws(() => on.subscribeApp(`${base}/v1/push/${'a'.repeat(22)}`, 'relay', 'iPhone app', {}), /p256dh/);
	for (const bad of ['https://evil.example/v1/push/' + 'a'.repeat(22), `${base}/v1/push/short`, `${base}/v1/devices`, `${base}.evil/v1/push/${'a'.repeat(22)}`])
		assert.throws(() => on.subscribeApp(bad, 'relay', 'iPhone app', { p256dh: k.p256dh, auth: k.authB64 }), (e) => e.status === 400, bad);
});

const B = (() => { const b = Buffer.alloc(300); b.writeUInt32BE(4096, 16); b[20] = 65; b[21] = 4; return b; })();
const H = (tok, extra = {}) => ({ authorization: `Bearer ${tok}`, 'content-encoding': 'aes128gcm', ...extra });

test('abuse: bad tokens suspend a server and do not spend the global budget; claims, limits, idle instances', async () => {
	let t = 1_000_000_000_000; const now = () => t;
	const r = new Relay({ store: new Store(null), apns: { send: async (dv) => (dv.token.startsWith('dead') ? { status: 400, reason: 'BadDeviceToken' } : { status: 200 }) }, publicUrl: 'https://p.example', now, limits: { globalPerDay: 3, badTokensPerHour: 2, devices: 2 } });
	const s = r.signup('1.1.1.1').body, good = r.signup('2.2.2.2').body;
	const reg = (tok) => r.register('3.3.3.3', { platform: 'ios', token: tok, env: 'production' }).body.handle;
	for (let i = 0; i < 2; i++) assert.equal((await r.push(reg('dead' + String(i).repeat(60)), H(s.token), B)).status, 410);
	assert.equal(r.counters.peek('g:*', 86_400_000), 0, 'refused pushes do not count against the relay-wide budget');
	assert.equal((await r.push(reg('dead' + '9'.repeat(60)), H(s.token), B)).status, 410);
	assert.equal(r.store.instances[s.id].status, 'suspended', 'a server spraying bad tokens is suspended');
	assert.equal((await r.push(reg('ab'.repeat(32)), H(s.token), B)).status, 403);
	// claims: the device limit per server, another server's handle is not there
	const h1 = reg('a1'.repeat(32)), h2 = reg('a2'.repeat(32)), h3 = reg('a3'.repeat(32));
	assert.equal(r.claim(h1, H(good.token)).status, 204); assert.equal(r.claim(h2, H(good.token)).status, 204);
	assert.equal(r.claim(h3, H(good.token)).status, 429, 'the per-server device limit');
	assert.equal(r.claim(h1, H(s.token)).status, 403, 'suspended');
	const third = r.signup('4.4.4.4').body;
	assert.equal(r.claim(h1, H(third.token)).status, 404, 'another server\'s');
	assert.equal(r.store.owned.get(good.id), 2);
	// the global budget counts what Apple took
	for (let i = 0; i < 3; i++) assert.equal((await r.push(h1, H(good.token), B)).status, 201);
	assert.equal((await r.push(h2, H(good.token), B)).status, 429);
	// claimed endpoints outlive a day; an instance with nothing for 90 days goes
	t += 2 * 86_400_000; await r.tidy();
	assert.ok(r.store.devices[Object.keys(r.store.devices).find((k) => r.store.devices[k].instance === good.id)], 'claimed endpoints stay');
	assert.ok(!r.store.devices[Object.keys(r.store.devices).find((k) => !r.store.devices[k].instance)], 'unclaimed ones go');
	t += 91 * 86_400_000; await r.tidy();
	assert.deepEqual(Object.keys(r.store.instances), [], 'abandoned instances go, with their idle endpoints');
});

test('the store: indexes kept right, written async and debounced, read back', async () => {
	const file = path.join(D, 'store.json'), st = new Store(file);
	const r = new Relay({ store: st, apns: { send: async () => ({ status: 200 }) }, publicUrl: 'https://p.example' });
	const s = r.signup('1.1.1.1').body, h = r.register('1.1.1.1', { platform: 'mac', token: 'ef'.repeat(32), env: 'development' }).body.handle;
	assert.equal(r.claim(h, H(s.token)).status, 204);
	assert.equal(existsSync(file), false, 'not written on the request');
	await st.flush();
	assert.equal(statSync(file).mode & 0o777, 0o600);
	const back = new Store(file);
	assert.equal(back.owned.get(s.id), 1); assert.equal(back.byToken.get('ef'.repeat(32)).size, 1); assert.equal(back.size, 1); assert.ok(back.byHash.has(st.instances[s.id].hash));
	clearTimeout(st.timer);
});

test('the sender: one sign-up for concurrent 401s, a minute of backoff after a failed sign-up, claim', async () => {
	let signups = 0, fail = false; const valid = new Set();
	const post = async (url, h) => {
		if (url.endsWith('/v1/instances')) { signups++; if (fail) return { status: 429, text: '{"error":"too many"}' }; const token = 'T'.repeat(42) + signups; valid.add(token); return { status: 201, text: JSON.stringify({ id: 'i' + signups, token }) }; }
		return { status: valid.has(h.authorization.slice(7)) ? (url.endsWith('/claim') ? 204 : 201) : 401, text: '' };
	};
	let t = 0; const r = new PushRelay({ url: 'https://p.example', allowHttp: false }, { file: path.join(D, 'sender.json'), post, now: () => t });
	const k = appKeys(), d = { token: `https://p.example/v1/push/${'h'.repeat(22)}`, p256dh: k.p256dh, auth: k.authB64 };
	assert.equal((await r.send(d, { title: 'T', body: 'B' })).ok, true); assert.equal(signups, 1);
	valid.clear(); // revoked
	const rs = await Promise.all([1, 2, 3].map(() => r.send(d, { title: 'T', body: 'B' })));
	assert.ok(rs.every((x) => x.ok)); assert.equal(signups, 2, 'concurrent 401s share one new sign-up');
	assert.equal((await r.claim(d.token)).ok, true);
	valid.clear(); fail = true;
	assert.equal((await r.send(d, { title: 'T', body: 'B' })).ok, false); const n = signups;
	assert.match((await r.send(d, { title: 'T', body: 'B' })).reason, /less than a minute/); assert.equal(signups, n, 'no retry inside the minute');
	t += 61_000; fail = false;
	assert.equal((await r.send(d, { title: 'T', body: 'B' })).ok, true);
});

test('lib/push.mjs: relay devices count as the Apple app, run alongside direct APNs, and replace the same install', async () => {
	const order = [];
	const apns = { send: async () => { order.push('apns'); return { ok: true, status: 200 }; } };
	let release; const gate = new Promise((res) => { release = res; });
	const relay = { validate: (e) => e, claim: async () => ({ ok: true }), send: async () => { order.push('relay start'); await gate; order.push('relay done'); return { ok: true, status: 201 }; } };
	const web = []; const push = new Push({ file: path.join(D, 'push-p.json'), subject: 'mailto:x@example.com', send: async (sub) => { web.push(sub.endpoint); }, apns, relay });
	const k = appKeys();
	push.subscribeApp('ab'.repeat(32), 'production', 'iPhone app', { install: 'same' });
	push.subscribeApp('https://p.example/v1/push/' + 'x'.repeat(22), 'relay', 'iPhone app', { install: 'same', p256dh: k.p256dh, auth: k.authB64 });
	assert.deepEqual(push.list().map((x) => x.env), ['relay'], 'moving from direct APNs to the relay keeps one entry per install');
	push.subscribeApp('cd'.repeat(32), 'production', 'Mac app', { install: 'mac' });
	push.subscribe({ endpoint: 'https://web.example/iphone', keys: { p256dh: k.p256dh, auth: k.authB64 } }, 'iPhone Safari');
	const p = push.send({ title: 'T', body: 'B' });
	await new Promise((res) => setImmediate(res));
	assert.deepEqual(order, ['relay start', 'apns'], 'direct APNs does not wait for the relay');
	release(); assert.equal(await p, 2);
	assert.equal(push.lastAppFailed, false); assert.deepEqual(web, [], 'the iPhone\'s Web Push copy stays quiet: the app was reached');
	const only = new Push({ file: path.join(D, 'push-q.json'), subject: 'mailto:x@example.com', send: async () => {}, relay: { ...relay, send: async () => ({ ok: false, status: 502, reason: 'x' }) } });
	only.subscribeApp('https://p.example/v1/push/' + 'y'.repeat(22), 'relay', 'iPhone app', { p256dh: k.p256dh, auth: k.authB64 });
	await only.send({ title: 'T', body: 'B' }); assert.equal(only.lastAppFailed, true, 'relay-only: its failure is the app failing');
});

test('server: admin refuses a browser (Origin) and a rebound Host', async () => {
	assert.equal((await fetch(`${adminBase}/admin/stats`, { headers: { origin: 'https://evil.example' } })).status, 403);
	const port = new URL(adminBase).port;
	const raw = await new Promise((res) => { import('node:http').then(({ default: http }) => http.get({ host: '127.0.0.1', port, path: '/admin/stats', headers: { host: `evil.example:${port}` } }, (r) => { r.resume(); res(r.statusCode); })); });
	assert.equal(raw, 403);
	assert.equal((await fetch(`${adminBase}/admin/stats`)).status, 200);
});

test('client keys: IPv6 per expanded /64, IPv4 as is', () => {
	assert.equal(clientKey('1.2.3.4'), '1.2.3.4');
	assert.equal(clientKey('2001:db8::1234'), '2001:db8:0:0::/64');
	assert.equal(clientKey('2001:db8::5678'), '2001:db8:0:0::/64', 'rotating the low bits stays in one bucket');
	assert.equal(clientKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
	assert.equal(clientKey('2001:0DB8:0001:0002::9'), '2001:db8:1:2::/64');
	assert.equal(clientKey('::1'), '0:0:0:0::/64');
});
