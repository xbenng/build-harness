/* The push relay sender: Apple Push to the iPhone and Mac apps for a build server that has no APNs key of its own (Thomas's, David's;
   Ben, 2026-12-23: "encrypted only", "open sign-up with quotas"). The relay (push-relay/, run by the app's publisher) holds the key; this
   server only ever sends it bodies END-TO-END ENCRYPTED to the app (RFC 8291 aes128gcm, as lib/unifiedpush.mjs does for Android), so the
   relay cannot read a message. Design: docs/research/2026-12-23-push-relay-design.md; contract: docs/features/notifications.md "Push relay".

   The app registers its APNs token with the relay itself and hands this server {token: <endpoint URL>, env: 'relay', p256dh, auth}
   through the page (POST /api/push/app), exactly like the Android app's UnifiedPush endpoint. This server never sees the APNs token.
   Sign-up: on first need this server gets its own instance token from the relay (POST /v1/instances) and keeps it in
   DATA_DIR/push-relay.json (mode 600); a 401 later (revoked, or the relay lost it) signs up once more. A failed sign-up is not
   retried for a minute (the relay allows only a few per address a day). When the app hands over an endpoint, lib/push.mjs
   claims it at once (POST <endpoint>/claim): the relay drops endpoints nobody claims within a day.
   Same shape as lib/apns.mjs: send(device, msg) and sendBackground(device, data, collapse) -> { ok, status, reason, gone }.

   The plaintext the app decrypts is what an APNs payload holds today, so the app's service extension can apply it as is:
     alert       apnsPayload(msg) = {aps: {alert, sound, badge?, thread-id?, category?}, url, build?}  (fitted to FIT bytes)
     background  {widget: <snapshot>} or {clear: {sid}}  (lib/widget.mjs, lib/notify.mjs dismiss)
   Headers: Authorization: Bearer <instance token>, Content-Encoding: aes128gcm, TTL, Urgency, X-Build-Kind: alert|background, and
   Topic = HMAC-SHA256(device auth secret, chat id), 22 characters: one notification per chat, without the relay learning which chat. */
import webpush from 'web-push';
import { createHmac } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { apnsPayload } from './apns.mjs';
import { fitPayload } from './widget.mjs';

// the relay takes 2,900 encrypted bytes; aes128gcm adds 103 (86 header + 16 tag + 1 delimiter)
export const FIT = 2780;
const TIMEOUT_MS = 10_000;
const HANDLE = /^[A-Za-z0-9_-]{22}$/;

export const topicFor = (auth, tag) => (tag ? createHmac('sha256', Buffer.from(auth, 'base64url')).update(String(tag)).digest('base64url').slice(0, 22) : null);

// cfg: pushRelayConfig() { url: 'https://push.example.com' (origin, no slash), allowHttp }; file: where the instance token lives
export class PushRelay {
	constructor(cfg, { file, post = null, now = () => Date.now() } = {}) {
		this.url = String(cfg.url).replace(/\/+$/, ''); this.allowHttp = Boolean(cfg.allowHttp); this.file = file; this.now = now;
		this.post = post || (async (url, headers, body) => { const r = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }); const text = await r.text().catch(() => ''); return { status: r.status, text }; });
		this.cred = null; this.pending = null; this.failedAt = null;
	}
	// an endpoint the app registered must be this relay's /v1/push/<handle> and nothing else (it comes from a client)
	validate(endpoint) {
		const s = String(endpoint || '');
		const handle = s.startsWith(`${this.url}/v1/push/`) ? s.slice(this.url.length + 9) : null;
		if (!handle || !HANDLE.test(handle)) throw Object.assign(new Error(`not an endpoint of this server's push relay (${this.url})`), { status: 400 });
		return s;
	}
	// this server's instance token: kept in the file, signed up for on first need (one sign-up at a time). stale: the token the relay
	// just refused (401): sign up again unless another caller already replaced it
	async token(stale = null) {
		if (this.cred && this.cred.token !== stale) return this.cred.token;
		if (!this.cred && !stale) { try { const c = JSON.parse(await readFile(this.file, 'utf8')); if (c?.url === this.url && c.token) { this.cred = c; return c.token; } } catch {} } // state-ok: a credential cache, fetched again when missing or bad
		if (this.pending) return this.pending;
		if (this.failedAt != null && this.now() - this.failedAt < 60_000) throw new Error('push relay sign-up failed less than a minute ago');
		this.pending = (async () => {
			const r = await this.post(`${this.url}/v1/instances`, { 'content-type': 'application/json' }, '{}');
			let b = null; try { b = JSON.parse(r.text || ''); } catch {}
			if (r.status !== 201 || !b?.token) throw new Error(`push relay sign-up refused: ${r.status} ${b?.error || ''}`.trim());
			const c = { url: this.url, id: b.id, token: b.token, at: this.now() }, tmp = `${this.file}.${process.pid}.tmp`;
			await writeFile(tmp, JSON.stringify(c), { mode: 0o600 }); await rename(tmp, this.file);
			console.log(`[relay] signed up with ${this.url} as ${b.id}`);
			this.cred = c; this.failedAt = null; return c.token;
		})().catch((e) => { this.failedAt = this.now(); throw e; }).finally(() => { this.pending = null; });
		return this.pending;
	}
	// the app just handed this server the endpoint: own it now (an unclaimed one is dropped by the relay after a day). -> {ok, status, reason, gone}
	async claim(endpoint) {
		let r;
		try {
			const url = `${this.validate(endpoint)}/claim`, tok = await this.token();
			r = await this.post(url, { authorization: `Bearer ${tok}` }, '');
			if (r.status === 401) r = await this.post(url, { authorization: `Bearer ${await this.token(tok)}` }, '');
		} catch (e) { return { ok: false, status: 0, reason: String(e.message || e).slice(0, 160), gone: false }; }
		return { ok: r.status === 204, status: r.status, reason: '', gone: r.status === 404 || r.status === 410 };
	}
	send(device, msg) { return this.deliver(device, apnsPayload(msg, FIT), { kind: 'alert', urgency: 'high', tag: msg.tag }); }
	sendBackground(device, data, collapse = 'widget') {
		const obj = data?.widget ? { widget: fitPayload(data.widget, FIT - 20) } : data?.clear ? { clear: data.clear } : null;
		if (!obj) return Promise.resolve({ ok: false, status: 0, reason: 'nothing to send', gone: false });
		return this.deliver(device, obj, { kind: 'background', urgency: 'low', tag: collapse || 'widget' });
	}
	async deliver(device, obj, { kind, urgency, tag }) {
		if (!device.p256dh || !device.auth) return { ok: false, status: 0, reason: 'registered without encryption keys', gone: true };
		let r;
		try {
			const url = this.validate(device.token);
			const enc = webpush.encrypt(device.p256dh, device.auth, JSON.stringify(obj), 'aes128gcm');
			const topic = topicFor(device.auth, tag);
			const go = async (tok) => this.post(url, { authorization: `Bearer ${tok}`, 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency, 'x-build-kind': kind, ...(topic ? { topic } : {}) }, enc.cipherText);
			const tok = await this.token();
			r = await go(tok);
			if (r.status === 401) r = await go(await this.token(tok)); // revoked or forgotten: sign up again, once
		} catch (e) { return { ok: false, status: 0, reason: String(e.message || e).slice(0, 160), gone: false }; }
		let err = ''; try { err = JSON.parse(r.text || '{}').error || ''; } catch {}
		const ok = r.status >= 200 && r.status < 300;
		return { ok, status: r.status, reason: ok ? '' : r.status === 429 ? 'rate limited by the push relay' : String(err || (r.status >= 300 && r.status < 400 ? 'redirect refused' : '')).slice(0, 160), gone: r.status === 404 || r.status === 410 };
	}
}

// the sender for this process, or null: needs a relay URL and the live service (or the test-only http switch, so a test never reaches a real relay)
export const pushRelayFor = (cfg, live, file) => (cfg.url && (live || cfg.allowHttp) ? new PushRelay(cfg, { file }) : null);
