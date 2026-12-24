// Web Push from build itself (VAPID keys and the devices signed up), the same approach FaunaDex uses; on iOS it works once
// Build is on the Home Screen. Sean's build sent one kind (a danger-list approval); since 2026-11-29 lib/notify.mjs decides
// what goes out and when (questions, failures, finished work, the board), and this only delivers.
// Since 2026-11-30 it also keeps the native iPhone app's APNs device tokens (`apps`) and sends to them through lib/apns.mjs: the app
// is a WKWebView shell, which cannot take Web Push. While the app has a token, iPhone Web Push subscriptions are left out (one buzz).
// Since 2026-12-14 an `apps` entry with env 'unifiedpush' is the Android app: its token is the UnifiedPush endpoint URL and it is sent
// through lib/unifiedpush.mjs (`up`), everything else through APNs. The stored format is unchanged.

import webpush from 'web-push';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { loadStateSync } from './store.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const APPS_MAX = 10;
const isUp = (a) => a.env === 'unifiedpush';
const isStream = (a) => a.env === 'stream'; // the Windows app's open stream (lib/appstream.mjs; Ben, 2026-12-18)
const isRelay = (a) => a.env === 'relay'; // the iPhone/Mac app through the push relay (lib/pushrelay.mjs; Ben, 2026-12-23): Apple Push without this server's own key
const kindOfEnv = (env) => (env === 'unifiedpush' ? 'unifiedpush' : env === 'stream' ? 'stream' : env === 'relay' ? 'relay' : 'apns');
const STREAM_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const kindOf = (a) => kindOfEnv(a.env);
const idOf = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 12);

export class Push {
	constructor({ file, subject, send, apns = null, up = null, stream = null, relay = null }) {
		this.relay = relay; // lib/pushrelay.mjs PushRelay (or a stub); null: relay registrations are refused
		this.stream = stream; // lib/appstream.mjs AppStream: the Windows app's open streams (always on: it needs no key or host)
		this.up = up; // lib/unifiedpush.mjs UnifiedPush (or a stub); null: Android registrations are refused
		this.apns = apns; // lib/apns.mjs Apns (or a stub with send(device, msg)); null: app tokens are kept but nothing is sent
		this.file = file;
		mkdirSync(path.dirname(file), { recursive: true });
		const r = loadStateSync(file, () => ({})); this.data = r.data; this.readOnly = !r.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		if (!this.data.vapid) this.data.vapid = webpush.generateVAPIDKeys();
		this.data.subs ||= [];
		this.data.apps ||= [];
		this.subject = subject;
		this.sendImpl = send || ((sub, payload, opts) => webpush.sendNotification(sub, payload, opts)); // injectable for tests
		this.save();
	}
	save() { if (this.readOnly) return; const tmp = `${this.file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(this.data, null, 1)); chmodSync(tmp, 0o600); renameSync(tmp, this.file); }
	get publicKey() { return this.data.vapid.publicKey; }

	// paired: the remote-access device that signed up (lib/devices.mjs id), so removing that device stops its pushes too (dropPaired)
	subscribe(sub, device, paired = null) {
		if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw Object.assign(new Error('not a push subscription'), { status: 400 });
		this.data.subs = this.data.subs.filter((s) => s.endpoint !== sub.endpoint);
		this.data.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, device: String(device || '').slice(0, 60), createdAt: Date.now(), ...(paired ? { paired } : {}) });
		this.save();
	}
	unsubscribe(endpoint) { this.data.subs = this.data.subs.filter((s) => s.endpoint !== endpoint); this.save(); }
	// a paired device was removed (remote access): every Web Push and app sign-up it made goes too -> how many
	dropPaired(id) {
		const n = this.data.subs.length + this.data.apps.length;
		this.data.subs = this.data.subs.filter((s) => s.paired !== id); this.data.apps = this.data.apps.filter((a) => a.paired !== id);
		const gone = n - this.data.subs.length - this.data.apps.length; if (gone) { this.save(); this.reap(); } return gone;
	}
	// the native app's device token (hex, from registerForRemoteNotifications) and which APNs host it belongs to
	// install: a stable id of this app install (the Android app's own, 1-64 of [A-Za-z0-9._-]); replaces: the token this install had before.
	// Either removes that install's older entries, so a new UnifiedPush endpoint replaces the last one instead of piling up (a UnifiedPush server may answer
	// 200 for any topic, so a dead endpoint is never reported gone). -> how many older entries were replaced. Without both: as before.
	// caps: what the app says it can do beyond alerts (['clear']: take a dismissed chat's notifications away; lib/notify.mjs dismiss)
	subscribeApp(token, env, device, { install, replaces, p256dh, auth, paired = null, caps = null } = {}) {
		caps = Array.isArray(caps) ? [...new Set(caps.filter((c) => typeof c === 'string' && /^[a-z-]{1,20}$/.test(c)))].slice(0, 8) : null;
		if (install != null && !/^[A-Za-z0-9._-]{1,64}$/.test(String(install))) throw Object.assign(new Error('install must be 1-64 characters of A-Z a-z 0-9 . _ -'), { status: 400 });
		install = install == null ? null : String(install); replaces = typeof replaces === 'string' && replaces ? replaces.trim() : null;
		if (env === 'unifiedpush' || env === 'relay') { // the Android app's UnifiedPush endpoint URL (checked against UNIFIEDPUSH_HOSTS), or the iPhone/Mac app's push relay endpoint (case matters in a path)
			const via = env === 'relay' ? this.relay : this.up;
			if (!via) throw Object.assign(new Error(env === 'relay' ? 'the push relay is off on this server (PUSH_RELAY_URL is not set)' : 'Android push is off on this server (UNIFIEDPUSH_HOSTS is not set)'), { status: 400 });
			token = String(token || '').trim(); via.validate(token);
			// the Web Push keys (RFC 8291): every body is encrypted to them, so both are required
			const pk = typeof p256dh === 'string' ? Buffer.from(p256dh, 'base64url') : null, ak = typeof auth === 'string' ? Buffer.from(auth, 'base64url') : null;
			if (!pk || pk.length !== 65 || pk[0] !== 4 || !ak || ak.length !== 16) throw Object.assign(new Error(`p256dh (base64url, 65 bytes) and auth (base64url, 16 bytes) are required for a ${env === 'relay' ? 'push relay' : 'UnifiedPush'} device`), { status: 400 });
			p256dh = pk.toString('base64url'); auth = ak.toString('base64url');
			if (token.length > 500) throw Object.assign(new Error('not a push endpoint URL'), { status: 400 });
		} else if (env === 'stream') { // the Windows app: an app-made random id (case matters), the key of its open stream
			token = String(token || '').trim();
			if (!STREAM_TOKEN.test(token)) throw Object.assign(new Error('a stream token is 32-64 characters of A-Z a-z 0-9 _ -'), { status: 400 });
		} else {
			token = String(token || '').toLowerCase();
			if (!/^[0-9a-f]{64,200}$/.test(token)) throw Object.assign(new Error('not an APNs device token'), { status: 400 });
			if (!['development', 'production'].includes(env)) throw Object.assign(new Error('env must be development or production'), { status: 400 });
		}
		const old = this.data.apps.find((a) => a.token === token);
		const n = this.data.apps.length;
		// an install moving between direct APNs and the relay is the same app: its old entry of either kind goes (one buzz, not two)
		const family = (k) => (k === 'relay' ? 'apns' : k);
		const stale = (a) => a.token !== token && ((replaces && (a.token === replaces || (family(kindOfEnv(env)) === 'apns' && a.token === replaces.toLowerCase()))) || (install && a.install === install && family(kindOf(a)) === family(kindOfEnv(env))));
		this.data.apps = this.data.apps.filter((a) => a.token !== token && !stale(a));
		const replaced = n - this.data.apps.length - (old ? 1 : 0);
		this.data.apps = this.data.apps.slice(-(APPS_MAX - 1)); // the newest few: each one is a request per push
		this.data.apps.push({ token, env, device: String(device || (env === 'unifiedpush' ? 'Android app' : 'iPhone app')).slice(0, 60), createdAt: old?.createdAt || Date.now(), lastOkAt: old?.lastOkAt || null, ...((install || old?.install) ? { install: install || old.install } : {}), ...(env === 'unifiedpush' || env === 'relay' ? { p256dh, auth } : {}), ...(paired ? { paired } : {}), ...(caps?.length ? { caps } : {}) });
		this.save(); this.reap();
		if (env === 'relay') this.claimRelay(token);
		return replaced;
	}
	// own a relay endpoint as soon as the app hands it over (lib/pushrelay.mjs claim); one the relay says is gone or another server's is dropped
	claimRelay(token) {
		if (!this.relay?.claim) return;
		this.claiming = this.relay.claim(token).then((r) => {
			if (r.gone) { this.data.apps = this.data.apps.filter((a) => a.token !== token); this.save(); console.log(`[relay] dropped an endpoint the relay does not know (${r.status})`); }
			else if (!r.ok) console.error('[relay] claim', r.status, r.reason);
		}).catch(() => {});
	}
	// the app signs out: drop the entry with this token. -> how many were removed
	unsubscribeApp(token) {
		token = String(token || '').trim(); const n = this.data.apps.length;
		this.data.apps = this.data.apps.filter((a) => a.token !== token && a.token !== token.toLowerCase());
		this.stream?.drop(token); // signed out: its stream closes too
		const gone = n - this.data.apps.length; if (gone) { this.save(); this.reap(); } return gone;
	}
	// a stream whose entry is gone (replaced, removed, signed out, device unpaired) is closed: the app then re-registers or stops
	reap() { if (!this.stream) return; for (const t of [...this.stream.open.keys()]) if (!this.data.apps.some((a) => isStream(a) && a.token === t)) this.stream.drop(t); }
	// a stream connected: it counts as seen. Saved at most every 10 min (a reconnect loop must not write the file each time)
	touchApp(token) { const a = this.data.apps.find((x) => x.token === token); if (!a) return; const was = a.lastOkAt || 0; a.lastOkAt = Date.now(); if (a.lastOkAt - was > 600_000) this.save(); }
	hasApp() { return this.data.apps.length > 0; }
	senderFor(a) { return isUp(a) ? this.up : isStream(a) ? this.stream : isRelay(a) ? this.relay : this.apns; }
	// some app device on file has a sender behind it (the widget feed and the notifier's "app push works" test)
	canSendApp() { return this.data.apps.some((a) => this.senderFor(a)); }
	list() {
		return [...this.data.subs.map((s) => ({ id: idOf(s.endpoint), kind: 'web', endpoint: s.endpoint.slice(0, 60), device: s.device, createdAt: s.createdAt, lastOkAt: s.lastOkAt || null })),
			...this.data.apps.map((a) => ({ id: idOf(a.token), kind: 'app', endpoint: '', device: a.device, env: a.env, createdAt: a.createdAt, lastOkAt: a.lastOkAt || null }))];
	}
	removeId(id) {
		const n = this.data.subs.length + this.data.apps.length;
		this.data.subs = this.data.subs.filter((s) => idOf(s.endpoint) !== id); this.data.apps = this.data.apps.filter((a) => idOf(a.token) !== id);
		const gone = n - this.data.subs.length - this.data.apps.length; if (gone) { this.save(); this.reap(); } return gone;
	}

	// a quiet background push to the native app only (lib/widget.mjs); no Web Push. -> how many devices took it
	// UnifiedPush devices are contacted in parallel with (and never ahead of) APNs: a hung endpoint (10 s timeout) must not hold up an iPhone
	// only: 'apns' for data the other apps do not take (lib/notify.mjs's { clear }); need: a cap the app must have said it has (caps at
	// sign-up), so an app that cannot use it is not woken for nothing (Apple's background-push budget is shared with the widgets);
	// collapse: APNs collapse id (default 'widget')
	async sendBackground(data, { only = null, need = null, collapse } = {}) {
		let sent = 0, changed = false;
		const one = async (a) => {
			if ((only && kindOf(a) !== only && !(only === 'apns' && isRelay(a))) || (need && !a.caps?.includes(need))) return; // 'apns' = the Apple apps, direct or through the relay
			const via = this.senderFor(a); if (!via?.sendBackground) return;
			const r = await via.sendBackground(a, data, collapse);
			if (r.ok) sent++;
			else if (r.gone) { this.data.apps = this.data.apps.filter((x) => x.token !== a.token); changed = true; console.log(`[${kindOf(a)}] dropped a dead device (${r.status} ${r.reason})`); }
			else if (!isStream(a)) console.error(`[${kindOf(a)}] background`, r.status, r.reason); // a stream that is not open is normal (the app is not running)
		};
		const apps = [...this.data.apps], ups = Promise.all(apps.filter((x) => isUp(x) || isStream(x) || isRelay(x)).map(one));
		for (const a of apps.filter((x) => !isUp(x) && !isStream(x) && !isRelay(x))) await one(a);
		await ups;
		if (changed) this.save();
		return sent;
	}

	// skip(device name) -> true leaves that device out (tests; the router no longer uses it)
	// detail: return { sent, results: [{ id, kind, device, env?, ok, status?, reason?, removed?, skipped? }] } instead of the count
	// (lib/notify.mjs explicit(): the Settings test and the chats' notify tool show what each device did; 2026-12-14)
	async send({ title, body, url, tag, renotify, badge, rich }, { skip, detail = false } = {}) {
		const results = [];
		const payload = JSON.stringify({ title, body, url, tag, ...(renotify ? { renotify: true } : {}), ...(Number.isInteger(badge) ? { badge } : {}) });
		const opts = { vapidDetails: { subject: this.subject, publicKey: this.data.vapid.publicKey, privateKey: this.data.vapid.privateKey }, TTL: 3600, urgency: 'high' };
		let sent = 0;
		let okAt = false;
		// the native app first (APNs, direct or through the push relay: both are Apple's, so both count as "the app was reached"); with an app token on file, iPhone Web Push (a Home Screen copy) stays quiet: one buzz per phone
		let apnsOk = 0, apnsTried = 0, upOk = 0, upTried = 0; // upTried/upOk: the non-APNs app devices (UnifiedPush and the Windows stream)
		const one = async (a) => {
			const via = this.senderFor(a); if (!via) return;
			const other = isUp(a) || isStream(a);
			if (other) upTried++; else apnsTried++;
			const r = await via.send(a, { title, body, url, tag, badge, rich });
			results.push({ id: idOf(a.token), kind: 'app', device: a.device, env: a.env, ok: Boolean(r.ok), status: r.status, reason: r.reason || '', ...(r.gone ? { removed: true } : {}) });
			if (r.ok) { sent++; if (other) upOk++; else apnsOk++; a.lastOkAt = Date.now(); okAt = true; }
			else if (r.gone) { this.data.apps = this.data.apps.filter((x) => x.token !== a.token); okAt = true; console.log(`[${kindOf(a)}] dropped a dead device (${r.status} ${r.reason})`); }
			else if (!isStream(a)) console.error(`[${kindOf(a)}]`, r.status, r.reason);
		};
		// UnifiedPush devices in parallel, started first and awaited last: a hung endpoint (10 s timeout) never delays APNs or the Web Push below.
		// Relay devices also start first, in parallel (a remote server with the same timeout), but are awaited before the Web Push: they
		// are the Apple app, so whether one was reached decides the iPhone's Web Push copy
		const apps = [...this.data.apps], ups = Promise.all(apps.filter((x) => isUp(x) || isStream(x)).map(one)), rel = Promise.all(apps.filter(isRelay).map(one));
		for (const a of apps.filter((x) => !isUp(x) && !isStream(x) && !isRelay(x))) await one(a);
		await rel;
		// the iPhone's Web Push copy stays quiet only when the app was actually reached; an APNs failure falls back to it. lastAppFailed is the APNs outcome exactly as before Android existed; an Android
		// device only decides it when there is no APNs device at all
		const appOn = apnsOk > 0;
		this.lastAppFailed = apnsTried > 0 && apnsOk === 0;
		for (const sub of [...this.data.subs]) {
			const id = idOf(sub.endpoint);
			if (skip?.(sub.device) || (appOn && /iphone/i.test(sub.device || ''))) { results.push({ id, kind: 'web', device: sub.device, ok: false, skipped: appOn ? 'the iPhone app was reached' : 'skipped' }); continue; }
			try { await this.sendImpl({ endpoint: sub.endpoint, keys: sub.keys }, payload, opts); sent++; sub.lastOkAt = Date.now(); okAt = true; results.push({ id, kind: 'web', device: sub.device, ok: true }); } catch (err) {
				// 404/410: the phone dropped this subscription (app removed, permission revoked)
				const gone = err?.statusCode === 404 || err?.statusCode === 410;
				results.push({ id, kind: 'web', device: sub.device, ok: false, status: err?.statusCode || 0, reason: String(err?.message || err).slice(0, 120), ...(gone ? { removed: true } : {}) });
				if (gone) this.unsubscribe(sub.endpoint);
				else console.error('[push]', err?.statusCode || '', err?.message || err);
			}
		}
		await ups;
		if (apnsTried === 0 && upTried > 0) this.lastAppFailed = upOk === 0; // an Android-only install: its own outcome
		if (okAt) this.save();
		return detail ? { sent, results } : sent;
	}
}
