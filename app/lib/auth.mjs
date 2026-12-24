// Face ID lock (passkeys). Sean, round 2: "once a week per device, plus on every
// danger-list approval."
//
// The lock is opt-in: until the first passkey is registered nothing changes, and the app
// stays protected by tailnet + device allowlist + Origin checks. Once a passkey exists,
// every API call and stream needs a session cookie, which only a passkey check (Face ID on
// the iPhone, Touch ID on the Mac) can mint, and approving anything on the danger list needs
// a fresh check of its own regardless of the cookie.
//
// Locked out? SSH in, delete data/auth.json, `systemctl --user restart build`. That removes
// every passkey and the lock with them; register again from the app.

import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { USER_NAME, cap } from './site.mjs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { loadStateSync } from './store.mjs';
import path from 'node:path';

const WEEK = 7 * 24 * 3600 * 1000;
const COOKIE = 'build_session';
const b64u = (buf) => Buffer.from(buf).toString('base64url');

export class Auth {
	constructor({ file }) {
		this.file = file;
		mkdirSync(path.dirname(file), { recursive: true });
		const r = loadStateSync(file, () => ({})); this.data = r.data; this.readOnly = !r.writable; // a bad file is set aside, an unreadable one left as it is and never saved over (lib/store.mjs)
		this.data.passkeys ||= [];
		this.data.secret ||= randomBytes(32).toString('hex');
		this.data.userId ||= b64u(randomBytes(16));
		this.challenges = new Map(); // challenge -> { purpose, exp, reqId }
		this.save();
	}
	save() { if (this.readOnly) return; const tmp = `${this.file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(this.data, null, 1)); chmodSync(tmp, 0o600); renameSync(tmp, this.file); }
	get locked() { return this.data.passkeys.length > 0; }

	/* ----- session cookie ----- */
	sign(payload) { const body = b64u(JSON.stringify(payload)); return `${body}.${createHmac('sha256', this.data.secret).update(body).digest('base64url')}`; }
	verifyCookie(header) {
		const raw = String(header || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
		if (!raw) return null;
		const [body, mac] = raw.split('.');
		if (!body || !mac) return null;
		const want = createHmac('sha256', this.data.secret).update(body).digest();
		const got = Buffer.from(mac, 'base64url');
		if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
		try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() && this.data.passkeys.some((k) => k.id === p.kid) ? p : null; } catch { return null; }
	}
	cookieFor(kid, secure) { return `${COOKIE}=${this.sign({ kid, exp: Date.now() + WEEK })}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${WEEK / 1000}${secure ? '; Secure' : ''}`; }
	clearCookie(secure) { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`; }

	/* ----- challenges ----- */
	remember(challenge, info) { for (const [c, v] of this.challenges) if (v.exp < Date.now()) this.challenges.delete(c); this.challenges.set(challenge, { ...info, exp: Date.now() + 5 * 60_000 }); }
	take(challenge, purpose) { const v = this.challenges.get(challenge); if (!v || v.exp < Date.now() || v.purpose !== purpose) return null; this.challenges.delete(challenge); return v; }

	/* ----- registration ----- */
	async registerOptions(origin) {
		const opts = await generateRegistrationOptions({
			rpName: 'Build', rpID: new URL(origin).hostname, userName: USER_NAME.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'), userDisplayName: cap(USER_NAME), userID: Buffer.from(this.data.userId, 'base64url'),
			attestationType: 'none',
			excludeCredentials: this.data.passkeys.map((k) => ({ id: k.id, transports: k.transports })),
			authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' }
		});
		this.remember(opts.challenge, { purpose: 'register' });
		return opts;
	}
	async registerVerify(origin, response, deviceName) {
		let found = null;
		const result = await verifyRegistrationResponse({ response, expectedOrigin: origin, expectedRPID: new URL(origin).hostname, requireUserVerification: true, expectedChallenge: (c) => Boolean((found = this.take(c, 'register'))) });
		if (!result.verified || !found) throw Object.assign(new Error('That passkey could not be verified.'), { status: 400 });
		const c = result.registrationInfo.credential;
		this.data.passkeys.push({ id: c.id, publicKey: b64u(c.publicKey), counter: c.counter, transports: response.response?.transports || [], deviceName: String(deviceName || 'A device').slice(0, 60), createdAt: Date.now() });
		this.save();
		return c.id;
	}

	/* ----- unlocking, and the fresh check that guards a danger-list approval ----- */
	async loginOptions(origin, purpose, reqId) {
		const opts = await generateAuthenticationOptions({ rpID: new URL(origin).hostname, userVerification: 'required', allowCredentials: this.data.passkeys.map((k) => ({ id: k.id, transports: k.transports })) });
		this.remember(opts.challenge, { purpose, reqId });
		return opts;
	}
	async loginVerify(origin, response, purpose, reqId) {
		const key = this.data.passkeys.find((k) => k.id === response?.id);
		if (!key) throw Object.assign(new Error('This passkey is not registered here.'), { status: 401 });
		let found = null;
		const result = await verifyAuthenticationResponse({
			response, expectedOrigin: origin, expectedRPID: new URL(origin).hostname, requireUserVerification: true,
			expectedChallenge: (c) => Boolean((found = this.take(c, purpose))),
			credential: { id: key.id, publicKey: Buffer.from(key.publicKey, 'base64url'), counter: key.counter, transports: key.transports }
		});
		if (!result.verified || !found || (purpose === 'approve' && found.reqId !== reqId)) throw Object.assign(new Error('Face ID check failed.'), { status: 401 });
		key.counter = result.authenticationInfo.newCounter; key.lastUsedAt = Date.now(); this.save();
		return key.id;
	}

	remove(id) { this.data.passkeys = this.data.passkeys.filter((k) => k.id !== id); this.save(); }
	list() { return this.data.passkeys.map((k) => ({ id: k.id, deviceName: k.deviceName, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || null })); }
}
