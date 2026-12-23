/* Apple Push (APNs) for the native iPhone app "Build" (its bundle id is APNS_TOPIC; Ben, 2026-11-30: "make native app notifications").
   The app is a WKWebView shell, which cannot take Web Push, so build talks to Apple itself: HTTP/2 to api.push.apple.com
   (TestFlight/App Store builds) or api.sandbox.push.apple.com (Xcode/devicectl dev builds), with a token-based provider
   JWT (ES256, the team's APNs auth key .p8). Node built-ins only (http2, crypto). lib/push.mjs keeps the device tokens and calls
   send(); lib/notify.mjs decides what goes out. Notes: docs/features/notifications.md.

   Config (env, with defaults for this box): APNS_KEY_FILE (default: the one AuthKey_<id>.p8 in ~/.config/apns), APNS_KEY_ID (default:
   from that file name), APNS_TEAM (the Apple developer team id), APNS_TOPIC (the app's bundle id); both unset = no APNs. Only the live service sends to Apple
   (lib/config.mjs isLive); a test instance gets a `send` stub (APNS_STUB_FILE) or nothing. */
import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const HOSTS = { production: 'https://api.push.apple.com', development: 'https://api.sandbox.push.apple.com' };
const JWT_MS = 45 * 60_000; // Apple wants a new provider token at most every 20 to 60 min (too often: TooManyProviderTokenUpdates)
const IDLE_MS = 10 * 60_000;
const b64u = (b) => Buffer.from(b).toString('base64url');

// the key on this box: an explicit file, else the one AuthKey_<KEYID>.p8 the developer portal download left in ~/.config/apns
export function findKey(env = process.env, dir = path.join(os.homedir(), '.config/apns')) {
	let file = env.APNS_KEY_FILE || null;
	if (!file) { try { const f = readdirSync(dir).filter((n) => /^AuthKey_[A-Z0-9]{10}\.p8$/.test(n)).sort(); if (f.length) file = path.join(dir, f[f.length - 1]); } catch {} }
	if (!file) return null;
	const keyId = env.APNS_KEY_ID || /AuthKey_([A-Z0-9]{10})\.p8$/.exec(file)?.[1] || null;
	return keyId && env.APNS_TEAM && env.APNS_TOPIC ? { file, keyId, teamId: env.APNS_TEAM, topic: env.APNS_TOPIC } : null; // no defaults: the team and app are the installer's own
}

// the provider token: header {alg, kid}, claims {iss: team, iat}, signed ES256 (raw r||s, as JWS wants)
export function providerToken({ key, keyId, teamId, now = Date.now() }) {
	const head = b64u(JSON.stringify({ alg: 'ES256', kid: keyId })), claims = b64u(JSON.stringify({ iss: teamId, iat: Math.floor(now / 1000) }));
	const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
	return `${head}.${claims}.${b64u(sig)}`;
}

// what the phone gets: aps (alert, sound, badge, thread) + the page path the tap opens
// rich (2026-12-13, "expanded view and reply"): the app's notification category (its Reply field and expanded view,
// ios-voice Notify/) and a `build` block: {sid, kind, chat, project, text, card?}. Apple takes 4 KB per payload, so the text is cut to fit.
export const CATEGORY = 'build.chat';
const PAYLOAD_MAX = 4000;
export function apnsPayload({ title, body, url, tag, badge, rich }, max = PAYLOAD_MAX) { // max: lib/pushrelay.mjs encrypts this, so it fits it smaller
	const aps = { alert: { title: String(title || 'Build').slice(0, 200), body: String(body || '').slice(0, 900) }, sound: 'default', ...(tag ? { 'thread-id': String(tag).slice(0, 64) } : {}) };
	if (Number.isInteger(badge) && badge >= 0) aps.badge = badge;
	const p = { aps, url: url || '/' };
	if (rich?.sid) {
		aps.category = CATEGORY;
		p.build = { sid: rich.sid, kind: rich.kind || 'done', chat: String(rich.chat || '').slice(0, 120), project: String(rich.project || '').slice(0, 80), text: String(rich.text || ''), ...(rich.card ? { card: rich.card } : {}) };
		// the longest start of the text that fits, found by halving: bytes, multi-byte characters and JSON escapes (quotes, line breaks
		// double in size) all count as they are sent (review 2026-12-13: cutting raw bytes emptied escape-heavy replies)
		const size = () => Buffer.byteLength(JSON.stringify(p));
		const full = Array.from(p.build.text);
		if (size() > max) {
			let lo = 0, hi = full.length;
			while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); p.build.text = full.slice(0, mid).join('') + '…'; if (size() <= max) lo = mid; else hi = mid - 1; }
			p.build.text = lo ? full.slice(0, lo).join('').trimEnd() + '…' : '';
		}
		if (size() > max) { delete p.build; delete aps.category; } // a huge question or labels: a plain notification that opens the chat
	}
	while (Buffer.byteLength(JSON.stringify(p)) > max && aps.alert.body) aps.alert.body = Array.from(aps.alert.body).slice(0, -50).join(''); // a multi-byte title+body
	return p;
}

export class Apns {
	// cfg: findKey()'s result; request(env, headers, body) -> { status, reason } is injectable (tests)
	constructor(cfg, { request = null, now = () => Date.now() } = {}) {
		this.cfg = cfg; this.now = now; this.sessions = new Map(); this.jwt = null; this.jwtAt = 0;
		this.key = request ? null : createPrivateKey(readFileSync(cfg.file, 'utf8'));
		this.request = request || ((env, headers, body) => this.h2(env, headers, body));
	}
	token() {
		if (!this.jwt || this.now() - this.jwtAt > JWT_MS) { this.jwt = this.key ? providerToken({ key: this.key, keyId: this.cfg.keyId, teamId: this.cfg.teamId, now: this.now() }) : 'stub'; this.jwtAt = this.now(); }
		return this.jwt;
	}
	// one alert to one device. -> { ok, status, reason, gone } (gone: Apple says the token is dead: drop it)
	send(device, msg) {
		return this.post(device, { 'apns-push-type': 'alert', 'apns-priority': '10', ...(msg.tag ? { 'apns-collapse-id': String(msg.tag).slice(0, 64) } : {}) }, apnsPayload(msg));
	}
	// a quiet one (no alert, no sound): wakes the app in the background with `data` (lib/widget.mjs: the widgets' snapshot). Apple wants
	// priority 5 for these and may delay or drop them; a newer one replaces an older one still waiting (same collapse id)
	// collapse: 'widget' for the widgets' snapshot; a dismissed chat's { clear } passes its own (lib/notify.mjs), so it never replaces a waiting snapshot
	sendBackground(device, data, collapse = 'widget') {
		return this.post(device, { 'apns-push-type': 'background', 'apns-priority': '5', 'apns-collapse-id': String(collapse || 'widget').slice(0, 64) }, { aps: { 'content-available': 1 }, ...data });
	}
	async post(device, extra, payload) {
		const env = device.env === 'development' ? 'development' : 'production';
		const headers = { ':method': 'POST', ':path': `/3/device/${device.token}`, 'apns-topic': this.cfg.topic, 'apns-expiration': String(Math.floor(this.now() / 1000) + 3600), ...extra };
		let r;
		try { headers.authorization = `bearer ${this.token()}`; r = await this.request(env, headers, JSON.stringify(payload)); } catch (e) { return { ok: false, status: 0, reason: e.message, gone: false }; }
		if (r.status === 403 && /ProviderToken/.test(r.reason || '')) this.jwt = null; // a fresh token next time
		// dead: 410 Unregistered, 400 BadDeviceToken. Not DeviceTokenNotForTopic: a wrong APNS_TOPIC would otherwise wipe every good token
		if (r.status === 400 && /DeviceTokenNotForTopic|TopicDisallowed/.test(r.reason || '')) console.error(`[apns] ${r.reason}: check APNS_TOPIC (${this.cfg.topic}) and the key's team`);
		return { ok: r.status === 200, status: r.status, reason: r.reason || '', gone: r.status === 410 || (r.status === 400 && /BadDeviceToken/.test(r.reason || '')) };
	}
	h2(env, headers, body) {
		return new Promise((resolve, reject) => {
			let s = this.sessions.get(env);
			if (!s || s.closed || s.destroyed) {
				s = http2.connect(HOSTS[env]);
				const drop = () => { if (this.sessions.get(env) === s) this.sessions.delete(env); }; // never a newer session's entry
				s.on('error', drop); s.on('close', drop);
				s.setTimeout(IDLE_MS, () => s.close()); // (not unref: a request in flight must keep a short-lived process alive)
				this.sessions.set(env, s);
			}
			const req = s.request(headers);
			let status = 0, data = '';
			// no answer in 15 s: the connection is likely half-dead; drop it so the next send opens a fresh one
			req.setTimeout(15_000, () => { req.close(http2.constants.NGHTTP2_CANCEL); if (this.sessions.get(env) === s) this.sessions.delete(env); s.destroy(); reject(new Error('APNs timed out')); });
			req.on('response', (h) => { status = h[':status']; });
			req.setEncoding('utf8'); req.on('data', (c) => { data += c; });
			req.on('end', () => { let reason = ''; try { reason = JSON.parse(data).reason || ''; } catch {} resolve({ status, reason }); });
			req.on('error', reject);
			req.end(body);
		});
	}
	close() { for (const s of this.sessions.values()) s.close(); this.sessions.clear(); }
}
