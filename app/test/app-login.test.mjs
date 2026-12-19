// The app sign-in (routes/app.mjs, lib/app-login.mjs): iOS unchanged, Android = confirmation page + a one-time token + the cookie encrypted to the app's key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createDecipheriv, hkdfSync } from 'node:crypto';
import { appRoutes } from '../routes/app.mjs';
import { LoginTokens, parseKey, encryptCookie } from '../lib/app-login.mjs';
import { PUBLIC_ORIGIN } from '../lib/site.mjs';

const COOKIE = 'aaa.bbb.ccc';
const routes = (tokens) => Object.fromEntries(appRoutes({ tokens }).filter((r) => r[1].startsWith('/api/app/login')).map((r) => [`${r[0]} ${r[1]}`, r[2]]));
function call(h, { query = '', headers = {}, form = null } = {}) {
	return new Promise((resolve, reject) => {
		const req = Object.assign((async function* () { if (form != null) yield Buffer.from(form); })(), { headers: { cookie: `access_token=${COOKIE}`, host: 'build.test', ...headers } });
		const res = { writeHead(s, h2) { this.status = s; this.headers = h2; }, end(b) { resolve({ status: this.status, headers: this.headers, body: String(b || '') }); } };
		Promise.resolve(h({ req, res, url: new URL(`http://build.test/api/app/login?${query}`) })).catch((e) => resolve({ error: e }));
	});
}
const app = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { e, pub: e.getPublicKey().toString('base64url') }; };
const field = (html, n) => new RegExp(`name="${n}" value="([^"]*)"`).exec(html)[1];
const SAME = { 'sec-fetch-site': 'same-origin', origin: 'http://build.test', 'content-type': 'application/x-www-form-urlencoded' };
const formOf = (o) => new URLSearchParams(o).toString();
// what the app does with the redirect
function appDecrypt(loc, a) {
	const u = new URL(loc); assert.equal(u.protocol, 'buildvoice:'); assert.equal(u.searchParams.get('token'), null, 'no plain token');
	const enc = Buffer.from(u.searchParams.get('enc'), 'base64url'), state = u.searchParams.get('state');
	const key = Buffer.from(hkdfSync('sha256', a.e.computeSecret(enc.subarray(0, 65)), Buffer.alloc(0), 'build-app-login', 32));
	const d = createDecipheriv('aes-256-gcm', key, enc.subarray(65, 77)); d.setAAD(Buffer.from(state)); d.setAuthTag(enc.subarray(-16));
	return { value: Buffer.concat([d.update(enc.subarray(77, -16)), d.final()]).toString('utf8'), name: u.searchParams.get('name'), state };
}

test('iOS (no platform): the same redirect with the plain token as before', async () => {
	const r = await call(routes()['GET /api/app/login'], { query: 'state=abc_123' });
	assert.equal(r.status, 302); assert.equal(r.headers.location, `buildvoice://auth?state=abc_123&name=access_token&token=${COOKIE}`);
	assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['referrer-policy'], 'no-referrer');
	assert.equal((await call(routes()['GET /api/app/login'], { query: '' })).status, 400);
	assert.equal((await call(routes()['GET /api/app/login'], { query: 'state=a', headers: { cookie: '' } })).status, 400);
});

test('Android: a confirmation page with a strict CSP, then Continue hands over the cookie encrypted; the app decrypts it', async () => {
	const h = routes(), a = app();
	const page = await call(h['GET /api/app/login'], { query: `state=st4te&platform=android&key=${a.pub}` });
	assert.equal(page.status, 200); assert.match(page.headers['content-type'], /text\/html/); assert.equal(page.headers['cache-control'], 'no-store');
	assert.match(page.headers['content-security-policy'], /default-src 'none'/); assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
	assert.ok(!/https?:\/\//.test(page.body.replace('http://www.w3.org', '')), 'no external assets'); assert.ok(!page.body.includes(COOKIE), 'the page carries no cookie');
	assert.match(page.body, /Sign in to the Build Android app on this device\?/); assert.match(page.body, /did not just tap Sign in/);
	assert.match(page.body, /Continue/); assert.match(page.body, /Cancel/);
	const token = field(page.body, 'token'), key = field(page.body, 'key'), state = field(page.body, 'state');
	const go = await call(h['POST /api/app/login/confirm'], { headers: SAME, form: formOf({ state, key, token }) });
	assert.equal(go.status, 302); assert.ok(!go.headers.location.includes(COOKIE));
	assert.deepEqual(appDecrypt(go.headers.location, a), { value: COOKIE, name: 'access_token', state: 'st4te' });
	// replay of the one-time token: refused
	assert.equal((await call(h['POST /api/app/login/confirm'], { headers: SAME, form: formOf({ state, key, token }) })).error.status, 403);
});

test('Android: bad key refused, token bound to state and key, expiry, cancel, cross-site and missing-origin refused', async () => {
	const t = { now: 1000 }, tokens = new LoginTokens({ now: () => t.now }), h = routes(tokens), a = app(), b = app();
	for (const bad of ['', 'AAAA', 'not base64!', Buffer.alloc(65, 4).toString('base64url'), Buffer.alloc(64, 1).toString('base64url')])
		assert.equal((await call(h['GET /api/app/login'], { query: `state=s&platform=android&key=${bad}` })).status, 400, `key ${bad}`);
	assert.equal((await call(h['GET /api/app/login'], { query: 'state=s&platform=android' })).status, 400);
	const issue = async (state, k) => { const p = await call(h['GET /api/app/login'], { query: `state=${state}&platform=android&key=${k.pub}` }); return { state: field(p.body, 'state'), key: field(p.body, 'key'), token: field(p.body, 'token') }; };
	const post = (f, headers = SAME) => call(h['POST /api/app/login/confirm'], { headers, form: formOf(f) });
	const x = await issue('s1', a);
	assert.equal((await post({ ...x, key: b.pub })).error.status, 403, 'another key');
	assert.equal((await post({ ...x, state: 'other' })).error.status, 403, 'another state');
	assert.equal((await post({ ...x, cancel: '1' })).status, 200, 'the right one still works after wrong guesses, and Cancel');
	assert.equal((await post(x)).error.status, 403, 'cancel spent the token');
	const y = await issue('s2', a);
	assert.equal((await post(y, { ...SAME, 'sec-fetch-site': 'cross-site' })).error.status, 403, 'cross-site');
	assert.equal((await post(y, { ...SAME, origin: 'https://evil.example', 'sec-fetch-site': undefined })).error.status, 403, 'foreign Origin');
	assert.equal((await post(y, { 'content-type': SAME['content-type'] })).error.status, 403, 'neither Origin nor Sec-Fetch-Site');
	t.now += 121_000;
	assert.equal((await post(y)).error.status, 403, 'expired');
	assert.equal((await post({ state: 's', key: 'zz', token: 'q' })).error.status, 400, 'bad key in the form');
});

test('parseKey and encryptCookie: only valid P-256 points; a different state (AAD) does not decrypt', async () => {
	const a = app(); assert.equal(parseKey(a.pub).length, 65); assert.equal(parseKey(undefined), null);
	const enc = await encryptCookie('v', 'good', parseKey(a.pub));
	const raw = Buffer.from(enc, 'base64url'); assert.equal(raw.length, 65 + 12 + 1 + 16);
	const key = Buffer.from(hkdfSync('sha256', a.e.computeSecret(raw.subarray(0, 65)), Buffer.alloc(0), 'build-app-login', 32));
	const d = createDecipheriv('aes-256-gcm', key, raw.subarray(65, 77)); d.setAAD(Buffer.from('other')); d.setAuthTag(raw.subarray(-16)); d.update(raw.subarray(77, -16));
	assert.throws(() => d.final());
});

test('the confirm endpoint is origin-checked against PUBLIC_ORIGIN too', async () => {
	const h = routes(), a = app(), p = await call(h['GET /api/app/login'], { query: `state=s&platform=android&key=${a.pub}` });
	const r = await call(h['POST /api/app/login/confirm'], { headers: { 'content-type': SAME['content-type'], origin: PUBLIC_ORIGIN, host: 'other.internal' }, form: formOf({ state: field(p.body, 'state'), key: field(p.body, 'key'), token: field(p.body, 'token') }) });
	assert.equal(r.status, 302);
});

test('iOS path refused for an Android User-Agent (a malicious app claiming buildvoice:// opening it in Chrome), allowed for iOS', async () => {
	const h = routes()['GET /api/app/login'];
	const a = await call(h, { query: 'state=abc', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36' } });
	assert.equal(a.status, 403); assert.ok(!a.headers.location); assert.ok(!a.body.includes(COOKIE)); assert.match(a.body, /platform=android/);
	const i = await call(h, { query: 'state=abc', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' } });
	assert.equal(i.status, 302); assert.match(i.headers.location, /token=aaa\.bbb\.ccc$/);
	assert.equal((await call(h, { query: 'state=abc' })).status, 302, 'no User-Agent: as before');
});

test('what a real browser sends from the confirmation page works: the page says referrer same-origin, the POST has the real Origin', async () => {
	const h = routes(), a = app(), p = await call(h['GET /api/app/login'], { query: `state=s&platform=android&key=${a.pub}` });
	assert.equal(p.headers['referrer-policy'], 'same-origin', 'no-referrer would make the browser send Origin: null');
	const f = formOf({ state: field(p.body, 'state'), key: field(p.body, 'key'), token: field(p.body, 'token') });
	const browser = { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://build.test', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', referer: 'http://build.test/api/app/login?state=s' };
	assert.equal((await call(h['POST /api/app/login/confirm'], { headers: browser, form: f })).status, 302);
	const q = await call(h['GET /api/app/login'], { query: `state=s&platform=android&key=${a.pub}` });
	const nul = await call(h['POST /api/app/login/confirm'], { headers: { ...browser, origin: 'null' }, form: formOf({ state: field(q.body, 'state'), key: field(q.body, 'key'), token: field(q.body, 'token') }) });
	assert.equal(nul.error.status, 403, 'Origin: null stays refused');
});

test('Windows (platform=windows): the same encrypted hand-over as Android, with a PC wording on the page', async () => {
	const h = routes(), a = app();
	const page = await call(h['GET /api/app/login'], { query: `state=win1&platform=windows&key=${a.pub}` });
	assert.equal(page.status, 200); assert.match(page.body, /Windows app on this PC/); assert.doesNotMatch(page.body, /Android/);
	assert.equal((await call(h['GET /api/app/login'], { query: 'state=win1&platform=windows' })).status, 400, 'a key is required');
	const r = await call(h['POST /api/app/login/confirm'], { headers: SAME, form: formOf({ state: field(page.body, 'state'), key: field(page.body, 'key'), token: field(page.body, 'token') }) });
	assert.equal(r.status, 302); assert.equal(appDecrypt(r.headers.location, a).value, COOKIE);
	const droid = await call(h['GET /api/app/login'], { query: `state=an1&platform=android&key=${a.pub}` });
	assert.match(droid.body, /Android app on this device/);
});
