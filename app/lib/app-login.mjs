/* The Android app's sign-in (security review, 2026-12-14). The iPhone app gets the gate's cookie in a redirect to its callback scheme
   (routes/app.mjs, unchanged). On Android a custom URL scheme is NOT private: any installed app can register `buildvoice://`, so the
   cookie must not travel in the clear. The Android flow therefore:
   1. GET /api/app/login?state=<nonce>&platform=android&key=<base64url, the app's ephemeral P-256 public key, 65 bytes uncompressed>
      answers a confirmation page (this module's confirmPage) instead of redirecting: "Sign in to the Build Android app on this device?";
   2. Continue is a same-origin form POST to /api/app/login/confirm with state, key and a one-time token made here (bound to both,
      120 s, single use, in memory), so another site or app cannot skip the page;
   3. on confirm: 302 buildvoice://auth?state=&name=<cookie name>&enc=<base64url>, enc = serverEphemeralPublic(65) || iv(12) ||
      AES-256-GCM ciphertext+tag(16) of the cookie VALUE (utf8). Key = HKDF-SHA256(ikm = ECDH(serverEphPriv, appPub) X coordinate (32 bytes),
      salt = empty, info = utf8 "build-app-login", 32 bytes); AAD = utf8 of the state string.
   Only the holder of the app's private key can read it. node:crypto only. Docs: docs/features/network-and-signin.md. */
import { createECDH, createCipheriv, hkdf, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const hkdfAsync = promisify(hkdf);

export const TOKEN_MS = 120_000;
export const INFO = 'build-app-login';
const B64U = /^[A-Za-z0-9_-]+$/;

// the app's public key: base64url of 65 bytes (0x04 || X || Y) that is a point on P-256, else null
export function parseKey(raw) {
	if (typeof raw !== 'string' || !B64U.test(raw) || raw.length > 100) return null;
	const k = Buffer.from(raw, 'base64url');
	if (k.length !== 65 || k[0] !== 4) return null;
	try { const e = createECDH('prime256v1'); e.generateKeys(); e.computeSecret(k); } catch { return null; } // throws for a point that is not on the curve
	return k;
}

// the cookie value for the app, as the redirect's `enc`
export async function encryptCookie(value, state, appKey) {
	const eph = createECDH('prime256v1'); eph.generateKeys();
	const shared = eph.computeSecret(appKey); // 32 bytes: the X coordinate
	const key = Buffer.from(await hkdfAsync('sha256', shared, Buffer.alloc(0), INFO, 32));
	const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
	c.setAAD(Buffer.from(String(state), 'utf8'));
	const ct = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
	return Buffer.concat([eph.getPublicKey(), iv, ct, c.getAuthTag()]).toString('base64url');
}

// one-time tokens bound to (state, key); in memory, short-lived
export class LoginTokens {
	constructor({ now = () => Date.now(), ttl = TOKEN_MS } = {}) { this.now = now; this.ttl = ttl; this.m = new Map(); }
	issue(state, key) {
		const t = this.now();
		for (const [k, v] of this.m) if (v.exp < t) this.m.delete(k);
		if (this.m.size > 500) this.m.delete(this.m.keys().next().value);
		const token = randomBytes(32).toString('base64url');
		this.m.set(token, { state, key, exp: t + this.ttl });
		return token;
	}
	// true once, only for the same state and key, before it expires; a wrong guess does not spend the token
	consume(token, state, key) {
		const e = typeof token === 'string' && B64U.test(token) ? this.m.get(token) : null;
		if (!e || e.exp < this.now()) { if (e) this.m.delete(token); return false; }
		const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
		if (!same(e.state, String(state)) || !same(e.key, String(key))) return false;
		this.m.delete(token); return true;
	}
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// same-origin, not no-referrer: with no-referrer the browser's form POST says `Origin: null`, which the origin checks (server.mjs, routes/app.mjs) must refuse
export const PAGE_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff',
	'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' buildvoice:; frame-ancestors 'none'; base-uri 'none'" }; // buildvoice: because Chrome checks the redirect after a form POST against form-action

const STYLE = 'body{font:16px system-ui,sans-serif;margin:0;padding:24px;max-width:28rem;margin:auto;color:#111;background:#fff}@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}h1{font-size:1.3rem}button{font:inherit;padding:12px 20px;border-radius:10px;border:1px solid #888;margin:6px 8px 6px 0;background:transparent;color:inherit}button.go{background:#2563eb;border-color:#2563eb;color:#fff}p.s{opacity:.75;font-size:.9rem}';
export function confirmPage({ state, key, token, host, platform = 'android' }) {
	const pc = platform === 'windows'; // the Windows app's wording; Android's page is unchanged
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to Build</title><style>${STYLE}</style></head><body>
<h1>Sign in to the Build ${pc ? 'Windows' : 'Android'} app on ${pc ? 'this PC' : 'this device'}?</h1>
<p>This lets the Build app on ${pc ? 'this PC' : 'this phone'} use your ${esc(host)} account.</p>
<p class="s"><b>If you did not just ${pc ? 'click' : 'tap'} Sign in inside the Build app, ${pc ? 'click' : 'tap'} Cancel.</b></p>
<form method="post" action="/api/app/login/confirm"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="token" value="${esc(token)}">
<button class="go" type="submit">Continue</button><button type="submit" name="cancel" value="1">Cancel</button></form></body></html>`;
}
export const donePage = (msg) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Build</title><style>${STYLE}</style></head><body><h1>${esc(msg)}</h1><p class="s">You can close this tab.</p></body></html>`;
