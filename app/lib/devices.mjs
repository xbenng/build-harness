// Paired devices for remote access (docs/features/remote-access.md; design approved by Ben 2026-12-15, tokens valid until revoked).
// The remote listener (REMOTE_PORT) serves nothing but the pairing page until a request carries a device cookie. A device gets one by
// redeeming a pairing code that only the PC itself can make (routes/devices.mjs: pair-code is local-only):
//   - a pairing code: one live at a time, single use, CODE_MS (10 min). Two ways to say it: the QR's 128-bit secret (in the URL
//     fragment, so it never reaches a log or a Referer) or the 8-character typed code (Crockford base32, 40 bits). Both are kept as
//     SHA-256 hashes in memory and compared in constant time. CODE_TRIES (5) wrong typed codes burn the TYPED form; the QR secret stays good
//     until the code expires or is used (second review, 2026-12-15: burning both let typed-guess spam kill the owner's QR code too).
//   - brute force: per-address limits mean nothing behind Docker Desktop (every client arrives as the gateway), so the limit is global and
//     applies to the TYPED code only (40 bits): RATE.perMin tries a minute, and RATE.failMax failures within RATE.failWindowMs lock typed
//     pairing until they age out. Only tries against a live code count. The QR secret (128 bits, unguessable) is never throttled, never
//     counted and never burnt by wrong tries, so someone on the network who spams guesses cannot stop the owner pairing by QR (review,
//     2026-12-15). Paired devices are never locked out (verify() has no limit: a token is 256 random bits).
//   - a device token: `<id>.<secret>` (96-bit id, 256-bit secret). Only SHA-256(secret) is stored (DATA_DIR/devices.json, mode 600,
//     temp file renamed into place, one writer: this module, writes chained). No signing key exists to leak; deleting the row revokes it.
//   - revoke() also destroys every socket that device used (track()): its SSE streams (feed, chat, terminal, voice, meeting), desktop
//     WebSockets and keep-alive connections end at once, and onRevoke(id) drops the push subscriptions it made (server.mjs, lib/push.mjs).
//   - onPair(device) runs after every new pairing (server.mjs: a notification through lib/notify.mjs, so a pairing Ben did not make shows).
//   - A write that fails is not swallowed: pairing is rolled back and a revoke reports it (the device stays refused until the restart).
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { loadStateSync } from './store.mjs';

export const DEVICE_COOKIE = 'build_device';
export const CODE_MS = 10 * 60_000;
export const CODE_TRIES = 5;
export const RATE = { perMin: 10, failWindowMs: 15 * 60_000, failMax: 20 };
export const MAX_DEVICES = 100;
// Chrome caps a cookie's lifetime at 400 days; the remote listener sends the cookie again on every page load (lib/remote-access.mjs)
export const COOKIE_MAX_AGE = 400 * 86400;
const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/, SECRET_RE = /^[A-Za-z0-9_-]{22}$/, TOKEN_RE = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/;
const sha = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const DUMMY = sha('no such device');
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// what a person types: any case, spaces and dashes ignored, O read as 0 and I/L as 1
export const normCode = (s) => String(s ?? '').toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
export const showCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
export function newCode(bytes = randomBytes(5)) { let n = BigInt('0x' + bytes.toString('hex')), s = ''; for (let i = 0; i < 8; i++) { s = ALPHA[Number(n & 31n)] + s; n >>= 5n; } return s; }
export const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
export function uaName(ua) {
	ua = String(ua || '');
	if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua)) return 'iPad';
	if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
	if (/Macintosh|Mac OS X/.test(ua)) return 'Mac'; if (/Windows/.test(ua)) return 'Windows PC'; if (/Linux|X11|CrOS/.test(ua)) return 'Computer';
	return 'A device';
}
// every value of one cookie in a Cookie header (normally one)
export const cookieValues = (header, name) => String(header || '').split(';').map((s) => s.trim()).filter((s) => s.startsWith(name + '=')).map((s) => s.slice(name.length + 1)).slice(0, 4);
// SameSite=Lax, not Strict: a link opened from another app or site (a notification) must still carry it, or a paired phone lands on /pair/.
// Lax still keeps it off cross-site POSTs, and the remote port's same-origin rule refuses those anyway (lib/remote-access.mjs).
export const deviceCookie = (token, secure) => `${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}${secure ? '; Secure' : ''}`;
export const clearDeviceCookie = (secure) => `${DEVICE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
const validRow = (d) => d && typeof d === 'object' && /^[A-Za-z0-9_-]{16}$/.test(d.id) && /^[0-9a-f]{64}$/.test(d.hash);

export class Devices {
	constructor({ file, now = () => Date.now(), log = () => {}, touchMs = 60_000, saveDelayMs = 5000 }) {
		this.file = file; this.now = now; this.log = log; this.touchMs = touchMs; this.saveDelayMs = saveDelayMs;
		const r = loadStateSync(file, () => ({ devices: [] })), d = r.data; this.readOnly = !r.writable; // at boot (before listening): a corrupt file is set aside, an unreadable one left as it is and never saved over (lib/store.mjs)
		this.byId = new Map((Array.isArray(d?.devices) ? d.devices : []).filter(validRow).map((x) => [x.id, { id: x.id, hash: x.hash, name: cleanName(x.name) || 'A device', createdAt: Number(x.createdAt) || 0, lastUsedAt: Number(x.lastUsedAt) || 0, lastIp: String(x.lastIp || '').slice(0, 64) }]));
		this.saved = new Map([...this.byId.values()].map((x) => [x.id, x.lastUsedAt]));
		this.code = null;      // { code: sha, secret: sha, exp, tries }
		this.tries = [];       // { at, ok } within RATE.failWindowMs
		this.conns = new Map(); // device id -> Set of sockets it used
		this.writing = Promise.resolve(); this.timer = null;
		this.onRevoke = null; // (id) => ..., set by server.mjs: drop that device's push subscriptions
	}
	get size() { return this.byId.size; }
	pub(d) { return { id: d.id, name: d.name, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, lastIp: d.lastIp }; }
	list() { return [...this.byId.values()].sort((a, b) => a.createdAt - b.createdAt).map((d) => this.pub(d)); }

	// one writer, writes in order, each a snapshot of the moment it was asked for, to a temp file renamed into place (mode 600). The promise
	// returned rejects when this write failed (callers that must know: redeem, revoke, rename); the chain itself goes on to the next write.
	save() {
		clearTimeout(this.timer); this.timer = null;
		if (this.readOnly) return this.writing;
		for (const d of this.byId.values()) this.saved.set(d.id, d.lastUsedAt);
		const data = JSON.stringify({ v: 1, devices: [...this.byId.values()] }, null, 1) + '\n';
		const p = this.writing.then(async () => {
			const tmp = `${this.file}.${process.pid}.tmp`;
			await fs.writeFile(tmp, data, { mode: 0o600 }); await fs.chmod(tmp, 0o600); await fs.rename(tmp, this.file);
		});
		this.writing = p.catch((e) => this.log(`[devices] save failed: ${e.message}`));
		return p;
	}
	saveSoon() { if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.save().catch(() => {}); }, this.saveDelayMs); this.timer.unref?.(); } }

	/* ----- pairing codes (made on the PC, redeemed on the device) ----- */
	mint() {
		const code = newCode(), secret = randomBytes(16).toString('base64url');
		this.code = { code: sha(code), secret: sha(secret), exp: this.now() + CODE_MS, tries: 0 }; // code: null once the typed form is burnt
		return { code: showCode(code), secret, expiresAt: this.code.exp };
	}
	// give up the live code, only if it is the one the caller made (its secret): a sheet closed late must not cancel a newer code
	cancel(secret) { const c = this.code; if (!c || typeof secret !== 'string' || !SECRET_RE.test(secret) || !same(sha(secret), c.secret)) return false; this.code = null; return true; }
	live() { if (this.code && this.code.exp <= this.now()) this.code = null; return this.code ? { expiresAt: this.code.exp } : null; }
	// ms until another try is allowed (0 = now)
	limited() {
		const t = this.now();
		this.tries = this.tries.filter((x) => t - x.at < RATE.failWindowMs);
		const fails = this.tries.filter((x) => !x.ok);
		if (fails.length >= RATE.failMax) return fails[fails.length - RATE.failMax].at + RATE.failWindowMs - t;
		const minute = this.tries.filter((x) => t - x.at < 60_000);
		if (minute.length >= RATE.perMin) return minute[minute.length - RATE.perMin].at + 60_000 - t;
		return 0;
	}
	// -> { token, device } (the token is shown once: the cookie, or the app's copy); throws { status } on a refusal
	async redeem({ code, secret, name, ip, ua } = {}) {
		const bad = () => fail(403, 'That code is not valid any more. Make a new one on the PC: Settings, Phones and other devices, Pair a device.');
		const t = this.now(), c = this.code && this.code.exp > t ? this.code : null;
		if (!c) this.code = null;
		if (typeof secret === 'string' && secret) { // the QR form: 128 bits, so no throttle, no count, no burn
			if (!c || !SECRET_RE.test(secret) || !same(sha(secret), c.secret)) throw bad();
		} else {
			const wait = this.limited();
			if (wait > 0) throw fail(429, 'Too many pairing tries. Wait a few minutes, then make a new code on the PC (or scan its QR code).', { retryAfter: Math.ceil(wait / 1000) });
			if (!c?.code) throw bad(); // nothing live to guess (no code, or its typed form burnt): not counted
			const n = normCode(code), ok = typeof code === 'string' && CODE_RE.test(n) && same(sha(n), c.code);
			this.tries.push({ at: t, ok });
			if (!ok) { if (++c.tries >= CODE_TRIES) { c.code = null; this.log('[devices] typed pairing code burnt after too many wrong tries (its QR code still works)'); } throw bad(); }
		}
		// the cap before the code is used up (security review, 2026-12-15): remove a device on the PC and the same code still works
		if (this.byId.size >= MAX_DEVICES) throw fail(409, `${MAX_DEVICES} devices are paired already. Remove one on the PC first, then try this code again.`);
		this.code = null; // single use, whichever form redeemed it
		let id; do id = randomBytes(12).toString('base64url'); while (this.byId.has(id));
		const tok = randomBytes(32).toString('base64url');
		const d = { id, hash: sha(tok).toString('hex'), name: cleanName(name) || uaName(ua), createdAt: t, lastUsedAt: t, lastIp: String(ip || '').slice(0, 64) };
		this.byId.set(id, d);
		try { await this.save(); } catch (e) { this.byId.delete(id); this.saved.delete(id); throw fail(500, `Could not save the pairing (${e.code || e.message}); nothing was paired. Make a new code and try again.`); }
		this.log(`[devices] paired "${d.name}" (${d.id.slice(0, 6)}) from ${d.lastIp || '?'}`);
		const hookFail = (e) => this.log(`[devices] pair hook: ${e?.message || e}`); // server.mjs tells Ben (lib/notify.mjs); never fails the pairing
		try { Promise.resolve(this.onPair?.(this.pub(d))).catch(hookFail); } catch (e) { hookFail(e); }
		return { token: `${id}.${tok}`, device: this.pub(d) };
	}

	/* ----- the cookie on every remote request ----- */
	// -> { device, token } or null. A miss (unknown id) costs the same hash and compare as a wrong secret.
	verify(cookieHeader, ip) {
		for (const raw of cookieValues(cookieHeader, DEVICE_COOKIE)) {
			const m = TOKEN_RE.exec(raw); if (!m) continue;
			const d = this.byId.get(m[1]);
			const ok = same(sha(m[2]), d ? Buffer.from(d.hash, 'hex') : DUMMY);
			if (ok && d) { this.touch(d, ip); return { device: d, token: raw }; }
		}
		return null;
	}
	// last used and from where: in memory at once, on disk at most every touchMs per device (a few seconds later, batched)
	touch(d, ip) {
		const t = this.now(); d.lastUsedAt = t; if (ip) d.lastIp = String(ip).slice(0, 64);
		if (t - (this.saved.get(d.id) || 0) >= this.touchMs) this.saveSoon();
	}
	// remember the socket a device's request came on, so revoke() can end it (one listener per socket; dropped when it closes)
	track(id, socket) {
		if (!socket || typeof socket.once !== 'function') return;
		let s = this.conns.get(id); if (!s) this.conns.set(id, (s = new Set()));
		if (s.has(socket)) return;
		s.add(socket);
		socket.once('close', () => { s.delete(socket); if (!s.size && this.conns.get(id) === s) this.conns.delete(id); });
	}
	open(id) { return this.conns.get(id)?.size || 0; }

	/* ----- managing them (Settings) ----- */
	// keep: a socket to leave open (the request that revoked its own device: its answer still has to go out, with Connection: close)
	async revoke(id, { keep } = {}) {
		const d = this.byId.get(id); if (!d) return false;
		this.byId.delete(id); this.saved.delete(id);
		const socks = this.conns.get(id); this.conns.delete(id);
		let n = 0; for (const s of socks || []) if (s !== keep) { try { s.destroy(); n++; } catch {} }
		try { this.onRevoke?.(id); } catch (e) { this.log(`[devices] revoke hook: ${e.message}`); }
		this.log(`[devices] revoked "${d.name}" (${d.id.slice(0, 6)}), ${n} connection(s) closed`);
		try { await this.save(); } catch (e) { throw fail(500, `Removed, and refused from now on, but saving the list failed (${e.code || e.message}): until the next save works, a restart would bring it back.`); }
		return true;
	}
	async rename(id, name) {
		const d = this.byId.get(id), n = cleanName(name);
		if (!d) return null; if (!n) throw fail(400, 'Give the device a name.');
		d.name = n;
		try { await this.save(); } catch (e) { throw fail(500, `Could not save the name (${e.code || e.message}).`); }
		return this.pub(d);
	}
}
