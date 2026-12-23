/* build push relay: lets any build server push to the iPhone and Mac apps without holding the app's Apple Push (APNs) key
   (Ben, 2026-12-23: encrypted only, open sign-up with quotas, run on its own LXC behind the Pi). Design and the reasons:
   docs/research/2026-12-23-push-relay-design.md. Wire format and how to run it: push-relay/README.md.

   Who talks to it:
     the app      POST /v1/devices {platform, token, env} with its raw APNs token, no login (rate limited per address) -> an endpoint URL
                  /v1/push/<handle>. The handle is a capability: the app gives it only to the build server it chose. DELETE on the
                  endpoint unregisters it (sign-out). Build servers never see the APNs token.
     a server     POST /v1/instances (open sign-up, rate limited per address) -> an instance token. POST <endpoint>/claim when the app
                  hands it the endpoint (the first server to claim or push owns it; an endpoint nobody claims is dropped after a day),
                  then POST <endpoint> with `Authorization: Bearer <token>` and a body that is ALREADY END-TO-END ENCRYPTED to the app
                  (RFC 8291 aes128gcm, as Web Push and build's UnifiedPush). The relay checks the shape and size, never the content.
                  GET /v1/me: its quotas and use.
     Ben          the admin API on 127.0.0.1 only (push-relay/cli.mjs): list, suspend, resume, revoke, quota, the 24 h log.

   What the relay stores: instance token HASHES, handle HASHES (a copy of the store gives no capability) and the APNs tokens it must
   address Apple with. What it logs: a rolling 24 h ring of {instance, kind, status, time} in memory, nothing on disk.
   Every request is O(1) in the number of devices and instances (indexes below); the state file is written at most every 2 s, async.
   Node built-ins only; the APNs sender is app/lib/apns.mjs (the same one build uses). */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

export const BODY_MAX = 2900; // the encrypted body; base64 (3868) + the aps wrapper stays under APNs's 4096 bytes
export const BODY_MIN = 86 + 17; // aes128gcm header (salt 16, rs 4, idlen 1, key 65) + at least one byte, the delimiter and the 16-byte tag
const HANDLE = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes, base64url
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url
const DAY = 86_400_000, HOUR = 3_600_000;
const sha = (s) => createHash('sha256').update(String(s)).digest('base64url');
const rnd = (n) => randomBytes(n).toString('base64url');

// defaults, per instance unless named otherwise; an instance's own `quota` overrides any of them (admin `quota`)
export const DEFAULTS = {
	alertsPerHour: 120, alertsPerDay: 1000, backgroundPerHour: 400, // per instance
	handleAlertsPerHour: 60, // per handle: one buggy server cannot flood one phone
	devices: 25, // handles one instance may own
	badTokensPerHour: 10, // pushes Apple refuses as a bad or dead token: more than this and the instance is suspended (fake tokens hurt the key's standing)
	globalPerDay: 10_000, // pushes Apple took, through the whole relay: one problem must not get the Apple key throttled for everyone
	signupsPerAddressPerDay: 5, signupsPerDay: 200, // open sign-up
	devicesPerAddressPerHour: 30, registrationsPerDay: 5_000, handlesPerToken: 8, maxDevices: 100_000, // app registrations
	unclaimedHours: 24, // an endpoint no server claimed (or pushed to) for this long is dropped
	idleDays: 60, // a claimed endpoint nobody pushed to for this long is dropped
	instanceIdleDays: 90, // an instance with no endpoints and no push for this long is dropped
};
const COUNTERS_MAX = 200_000;

// fixed-window counters, in memory (a restart forgets them: the limits guard against runaways, they are not billing). Bounded: past
// COUNTERS_MAX keys the oldest go first (a Map keeps insertion order), and the sweep runs from tidy's timer, never per request
// IPv6: the first four groups of the expanded address (one /64 is one client); anything else as given
export function clientKey(a) {
	if (!a.includes(':')) return a;
	const [head, tail = null] = a.split('::');
	const h = head ? head.split(':') : [], t = tail != null && tail !== '' ? tail.split(':') : [];
	const groups = tail == null ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
	return groups.slice(0, 4).map((g) => (Number.parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

export class Counters {
	constructor(now) { this.now = now; this.m = new Map(); }
	key(key, windowMs) { const t = this.now(); return [`${key}@${t - (t % windowMs)}`, t - (t % windowMs) + windowMs - t]; }
	// -> null when under the limit (and counted), else the ms until the window ends
	take(key, limit, windowMs) {
		const [k, left] = this.key(key, windowMs), n = this.m.get(k) || 0;
		if (n >= limit) return left;
		this.add(k, n + 1); return null;
	}
	full(key, limit, windowMs) { const [k, left] = this.key(key, windowMs); return (this.m.get(k) || 0) >= limit ? left : null; }
	count(key, windowMs) { const [k] = this.key(key, windowMs); this.add(k, (this.m.get(k) || 0) + 1); }
	peek(key, windowMs) { return this.m.get(this.key(key, windowMs)[0]) || 0; }
	// full: drop the oldest per-address or per-handle key, never the relay-wide or per-server ones (a flood of addresses must not reset those)
	add(k, n) {
		if (!this.m.has(k) && this.m.size >= COUNTERS_MAX) { for (const old of this.m.keys()) if (/^(su|dv):(?!\*@)|^h:/.test(old)) { this.m.delete(old); break; } }
		this.m.set(k, n);
	}
	sweep() { const t = this.now(); for (const k of this.m.keys()) if (t - Number(k.slice(k.lastIndexOf('@') + 1)) > DAY + HOUR) this.m.delete(k); }
}

// the state, with the indexes every request needs (token hash -> instance, APNs token -> handles, instance -> how many it owns)
export class Store {
	constructor(file) {
		this.file = file; this.dirty = false; this.timer = null; this.writing = null;
		let d = {};
		if (file) { mkdirSync(path.dirname(file), { recursive: true }); try { d = JSON.parse(readFileSync(file, 'utf8')); } catch {} } // once, at boot
		this.instances = d.instances || {}; // id -> {hash, created, status: 'ok'|'suspended', why?, quota?, lastAt?}
		this.devices = d.devices || {}; // sha(handle) -> {token, env, platform, instance|null, created, lastAt}
		this.byHash = new Map(); this.byToken = new Map(); this.owned = new Map();
		for (const [id, x] of Object.entries(this.instances)) this.byHash.set(x.hash, id);
		for (const [k, dv] of Object.entries(this.devices)) this.index(k, dv);
		this.size = Object.keys(this.devices).length;
	}
	index(k, dv) {
		let s = this.byToken.get(dv.token); if (!s) this.byToken.set(dv.token, (s = new Set())); s.add(k);
		if (dv.instance) this.owned.set(dv.instance, (this.owned.get(dv.instance) || 0) + 1);
	}
	addDevice(k, dv) { this.devices[k] = dv; this.index(k, dv); this.size++; this.touch(); }
	delDevice(k) {
		const dv = this.devices[k]; if (!dv) return;
		delete this.devices[k]; this.size--;
		const s = this.byToken.get(dv.token); if (s) { s.delete(k); if (!s.size) this.byToken.delete(dv.token); }
		if (dv.instance) { const n = (this.owned.get(dv.instance) || 1) - 1; if (n) this.owned.set(dv.instance, n); else this.owned.delete(dv.instance); }
		this.touch();
	}
	claim(k, id) { const dv = this.devices[k]; if (!dv || dv.instance) return; dv.instance = id; this.owned.set(id, (this.owned.get(id) || 0) + 1); this.touch(); }
	addInstance(id, x) { this.instances[id] = x; this.byHash.set(x.hash, id); this.touch(); }
	delInstance(id) { const x = this.instances[id]; if (!x) return; this.byHash.delete(x.hash); delete this.instances[id]; this.touch(); }
	// a change: written within 2 s, async, one write at a time
	touch() { this.dirty = true; if (this.file && !this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 2000); this.timer?.unref?.(); }
	async flush() {
		if (!this.file || !this.dirty) return;
		if (this.writing) { await this.writing; return this.flush(); }
		this.dirty = false;
		const tmp = `${this.file}.${process.pid}.tmp`, data = JSON.stringify({ instances: this.instances, devices: this.devices });
		this.writing = writeFile(tmp, data, { mode: 0o600 }).then(() => rename(tmp, this.file)).catch((e) => { this.dirty = true; console.error('[relay] save failed:', e.message); }).finally(() => { this.writing = null; });
		await this.writing;
	}
}

// the APNs request the relay makes for one push
export function apnsRequest({ kind, body, topic, ttl, urgency, now }) {
	const e = body.toString('base64');
	const payload = kind === 'background'
		? { aps: { 'content-available': 1 }, e }
		// what shows if the app's service extension cannot decrypt (an old app, a bug, its time limit): fixed words, nothing from the message
		: { aps: { alert: { title: 'Build', body: 'New notification' }, 'mutable-content': 1, sound: 'default' }, e };
	const headers = {
		'apns-push-type': kind === 'background' ? 'background' : 'alert',
		'apns-priority': kind === 'background' || urgency === 'low' || urgency === 'very-low' ? '5' : '10',
		'apns-expiration': String(Math.floor(now / 1000) + Math.min(Math.max(ttl, 0), DAY / 1000)),
		...(topic ? { 'apns-collapse-id': topic } : {}),
	};
	return { headers, payload };
}

// a body that looks like RFC 8188 aes128gcm with a 65-byte P-256 sender key (what RFC 8291 sends); the content stays unread
export function checkBody(buf) {
	if (buf.length < BODY_MIN) return 'body too short for aes128gcm';
	if (buf.length > BODY_MAX) return `body over ${BODY_MAX} bytes`;
	const rs = buf.readUInt32BE(16), idlen = buf[20];
	if (idlen !== 65 || buf[21] !== 4) return 'not an RFC 8291 body (key id must be a 65-byte P-256 key)';
	if (rs < 18 || buf.length - 86 > rs) return 'aes128gcm record size does not fit the body';
	return null;
}

export class Relay {
	// apns: {send(device, payload, headers) -> {status, reason}}; publicUrl: how the internet reaches /v1 (the endpoint URLs it hands out)
	constructor({ store, apns, publicUrl, limits = {}, now = () => Date.now(), log = () => {} }) {
		this.store = store; this.apns = apns; this.publicUrl = String(publicUrl).replace(/\/+$/, ''); this.now = now; this.logLine = log;
		this.limits = { ...DEFAULTS, ...limits }; this.counters = new Counters(now); this.ring = [];
	}
	q(inst, k) { return inst?.quota?.[k] ?? this.limits[k]; }
	note(instance, kind, status) { const t = this.now(); this.ring.push({ t, instance, kind, status }); if (this.ring.length > 6000) this.ring.splice(0, 1000); }

	// open sign-up -> {id, token} (the token is shown once; only its hash is kept)
	signup(addr) {
		const wait = this.counters.take(`su:${addr}`, this.limits.signupsPerAddressPerDay, DAY) ?? this.counters.take('su:*', this.limits.signupsPerDay, DAY);
		if (wait != null) return { status: 429, wait, error: 'too many sign-ups, try later' };
		const id = rnd(6), token = rnd(32);
		this.store.addInstance(id, { hash: sha(token), created: this.now(), status: 'ok' });
		this.logLine(`signup ${id}`);
		return { status: 201, body: { id, token } };
	}
	// the bearer token -> {id, inst}, or an error answer (a lookup by the token's hash: timing tells nothing about the token)
	auth(header) {
		const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(String(header || ''));
		if (!m || !TOKEN.test(m[1])) return { status: 401, error: 'missing or malformed instance token' };
		const id = this.store.byHash.get(sha(m[1])), inst = id && this.store.instances[id];
		if (!inst) return { status: 401, error: 'unknown instance token (revoked?): sign up again' };
		return inst.status === 'ok' ? { id, inst } : { status: 403, error: `this server is suspended on the push relay${inst.why ? ` (${inst.why})` : ''}` };
	}
	me(header) {
		const a = this.auth(header); if (a.status) return a;
		const lim = Object.fromEntries(['alertsPerHour', 'alertsPerDay', 'backgroundPerHour', 'handleAlertsPerHour', 'devices'].map((k) => [k, this.q(a.inst, k)]));
		return { status: 200, body: { id: a.id, created: a.inst.created, status: a.inst.status, devices: this.store.owned.get(a.id) || 0, limits: lim, used: { alertsHour: this.counters.peek(`a:${a.id}`, HOUR), alertsDay: this.counters.peek(`ad:${a.id}`, DAY), backgroundHour: this.counters.peek(`b:${a.id}`, HOUR) } } };
	}

	// the app registers its APNs token -> {handle, endpoint}
	register(addr, b) {
		const token = String(b?.token || '').toLowerCase();
		if (!/^[0-9a-f]{64,200}$/.test(token)) return { status: 400, error: 'token must be the APNs device token in hex' };
		if (!['development', 'production'].includes(b?.env)) return { status: 400, error: 'env must be development or production' };
		if (!['ios', 'mac'].includes(b?.platform)) return { status: 400, error: 'platform must be ios or mac' };
		const wait = this.counters.take(`dv:${addr}`, this.limits.devicesPerAddressPerHour, HOUR) ?? this.counters.take('dv:*', this.limits.registrationsPerDay, DAY);
		if (wait != null) return { status: 429, wait, error: 'too many registrations, try later' };
		if (this.store.size >= this.limits.maxDevices) return { status: 503, error: 'the relay is full, try later' };
		// one token may have a few handles (one per build server the app used); the oldest go first
		const mine = [...(this.store.byToken.get(token) || [])].sort((x, y) => this.store.devices[x].created - this.store.devices[y].created);
		for (const k of mine.slice(0, Math.max(0, mine.length - this.limits.handlesPerToken + 1))) this.store.delDevice(k);
		const handle = rnd(16);
		this.store.addDevice(sha(handle), { token, env: b.env, platform: b.platform, instance: null, created: this.now(), lastAt: this.now() });
		return { status: 201, body: { handle, endpoint: `${this.publicUrl}/v1/push/${handle}` } };
	}
	// DELETE /v1/push/<handle>: the handle is the capability (the app signing out, or the server that owns it)
	unregister(handle) {
		const k = HANDLE.test(handle) ? sha(handle) : null;
		if (!k || !this.store.devices[k]) return { status: 404, error: 'no such endpoint' };
		this.store.delDevice(k); return { status: 204 };
	}
	// the endpoint for this server -> {k, dev} or an error answer; claim = take ownership if nobody has it
	mine(a, handle, claim) {
		if (!HANDLE.test(handle)) return { status: 404, error: 'no such endpoint' };
		const k = sha(handle), dev = this.store.devices[k];
		if (!dev) return { status: 410, error: 'this endpoint is gone (the app unregistered, it was never claimed, or Apple dropped it)' };
		if (dev.instance && dev.instance !== a.id) return { status: 404, error: 'no such endpoint' }; // another server's: from here it does not exist
		if (!dev.instance && claim) {
			const owned = this.store.owned.get(a.id) || 0;
			if (owned >= this.q(a.inst, 'devices')) return { status: 429, error: `this server already has ${owned} devices on the relay (its limit)` };
			this.store.claim(k, a.id);
		}
		return { k, dev };
	}
	// POST <endpoint>/claim: the server got this endpoint from its app
	claim(handle, h) {
		const a = this.auth(h.authorization); if (a.status) return a;
		const m = this.mine(a, handle, true); if (m.status) return m;
		m.dev.lastAt = this.now(); return { status: 204 };
	}

	// one push. h: lower-cased request headers. -> {status, body?|error?, wait?}
	async push(handle, h, body) {
		const a = this.auth(h.authorization); if (a.status) return a;
		if (String(h['content-encoding'] || '').toLowerCase() !== 'aes128gcm') return { status: 415, error: 'Content-Encoding must be aes128gcm (RFC 8291): the relay only takes end-to-end encrypted bodies' };
		const bad = checkBody(body); if (bad) return { status: bad.startsWith('body over') ? 413 : 400, error: bad };
		const kind = String(h['x-build-kind'] || 'alert');
		if (!['alert', 'background'].includes(kind)) return { status: 400, error: 'X-Build-Kind must be alert or background' };
		const topic = h.topic ? String(h.topic) : null;
		if (topic && !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) return { status: 400, error: 'Topic must be 1-32 base64url characters' };
		const ttl = Number.parseInt(h.ttl ?? '3600', 10); if (!Number.isFinite(ttl) || ttl < 0) return { status: 400, error: 'TTL must be a number of seconds' };
		const m = this.mine(a, handle, true); if (m.status) return m;
		const { k, dev } = m;
		// the global budget counts only what Apple took, so a server spraying bad tokens cannot spend it for everyone
		const g = this.counters.full('g:*', this.limits.globalPerDay, DAY);
		if (g != null) { this.note(a.id, kind, 429); return { status: 429, wait: g, error: 'the push relay is at its daily limit' }; }
		// the per-server limits, in order; a refused push still counts in the windows checked before the one that refused it
		const checks = kind === 'alert'
			? [[`a:${a.id}`, this.q(a.inst, 'alertsPerHour'), HOUR], [`ad:${a.id}`, this.q(a.inst, 'alertsPerDay'), DAY], [`h:${k}`, this.q(a.inst, 'handleAlertsPerHour'), HOUR]]
			: [[`b:${a.id}`, this.q(a.inst, 'backgroundPerHour'), HOUR]];
		for (const [key, lim, win] of checks) {
			const wait = this.counters.take(key, lim, win);
			if (wait != null) { this.note(a.id, kind, 429); return { status: 429, wait, error: 'rate limited' }; }
		}
		const { headers, payload } = apnsRequest({ kind, body, topic, ttl, urgency: h.urgency, now: this.now() });
		let r;
		try { r = await this.apns.send({ token: dev.token, env: dev.env }, payload, headers); } catch (e) { r = { status: 0, reason: String(e.message || e) }; }
		this.note(a.id, kind, r.status);
		a.inst.lastAt = dev.lastAt = this.now(); this.store.touch();
		if (r.status === 200) { this.counters.count('g:*', DAY); return { status: 201 }; }
		if (r.status === 410 || (r.status === 400 && /BadDeviceToken/.test(r.reason || ''))) {
			this.store.delDevice(k);
			if (this.counters.take(`bt:${a.id}`, this.q(a.inst, 'badTokensPerHour'), HOUR) != null) { a.inst.status = 'suspended'; a.inst.why = 'too many bad device tokens'; this.store.touch(); this.logLine(`auto-suspended ${a.id}: bad tokens`); }
			return { status: 410, error: `Apple says the device is gone (${r.reason || r.status})` };
		}
		if (r.status === 429) return { status: 429, wait: 60_000, error: 'Apple is throttling this device' };
		return { status: 502, error: `Apple refused it: ${r.status} ${r.reason || ''}`.trim() };
	}

	// the timer's job (every few minutes): drop unclaimed, idle and abandoned entries, sweep old counters, then write
	tidy() {
		const t = this.now(), cutClaimed = t - this.limits.idleDays * DAY, cutFree = t - this.limits.unclaimedHours * HOUR, cutInst = t - this.limits.instanceIdleDays * DAY;
		for (const [k, d] of Object.entries(this.store.devices)) if ((d.lastAt || d.created) < (d.instance ? cutClaimed : cutFree)) this.store.delDevice(k);
		for (const [id, x] of Object.entries(this.store.instances)) if (!this.store.owned.get(id) && (x.lastAt || x.created) < cutInst) this.store.delInstance(id);
		this.counters.sweep();
		const cutRing = t - DAY; let i = 0; while (i < this.ring.length && this.ring[i].t < cutRing) i++; if (i) this.ring.splice(0, i);
		return this.store.flush();
	}

	// admin (127.0.0.1 only)
	admin(method, parts, b) {
		const [what, id, action] = parts;
		if (method === 'GET' && what === 'instances') return { status: 200, body: Object.entries(this.store.instances).map(([i, x]) => ({ id: i, status: x.status, why: x.why || null, created: x.created, lastAt: x.lastAt || null, devices: this.store.owned.get(i) || 0, quota: x.quota || null, alertsDay: this.counters.peek(`ad:${i}`, DAY) })) };
		if (method === 'GET' && what === 'log') return { status: 200, body: this.ring.slice(-500) };
		if (method === 'GET' && what === 'stats') {
			let unclaimed = 0; for (const d of Object.values(this.store.devices)) if (!d.instance) unclaimed++;
			return { status: 200, body: { instances: Object.keys(this.store.instances).length, devices: this.store.size, unclaimed, pushesToday: this.counters.peek('g:*', DAY) } };
		}
		if (method === 'POST' && what === 'instances' && id) {
			const inst = this.store.instances[id]; if (!inst) return { status: 404, error: 'no such instance' };
			if (action === 'suspend') { inst.status = 'suspended'; inst.why = 'by the relay\u2019s operator'; }
			else if (action === 'resume') { inst.status = 'ok'; delete inst.why; }
			else if (action === 'revoke') { // the token and every handle it owns: its devices must register again (with whatever server their user picks)
				for (const [k, d] of Object.entries(this.store.devices)) if (d.instance === id) this.store.delDevice(k);
				this.store.delInstance(id);
			} else if (action === 'quota') {
				const q = {}; for (const [k, v] of Object.entries(b || {})) { if (!(k in DEFAULTS) || !Number.isInteger(v) || v < 0) return { status: 400, error: `bad quota ${k}` }; q[k] = v; }
				inst.quota = { ...(inst.quota || {}), ...q };
			} else return { status: 400, error: 'action must be suspend, resume, revoke or quota' };
			this.store.touch(); this.logLine(`admin ${action} ${id}`);
			return { status: 200, body: { ok: true } };
		}
		return { status: 404, error: 'no such admin call' };
	}
}
