#!/usr/bin/env node
/* build push relay: the HTTP side (relay.mjs has the rules). Plain HTTP on RELAY_BIND:RELAY_PORT behind a TLS proxy (the Pi's Caddy);
   the admin API on 127.0.0.1:RELAY_ADMIN_PORT only. README.md has the settings and the wire format.
     RELAY_PUBLIC_URL   how the internet reaches this relay, e.g. https://push.example.com (the endpoint URLs it hands out)
     RELAY_DATA         the state file (default ~/.local/state/push-relay/relay.json, mode 600)
     RELAY_PORT 8120, RELAY_BIND 127.0.0.1, RELAY_ADMIN_PORT 8121
     RELAY_TRUSTED_PROXY  the proxy's address: its X-Forwarded-For is believed for the per-address limits (else the socket address)
     APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM, APNS_TOPIC   the relay's own APNs key (app/lib/apns.mjs findKey)
     RELAY_LIMITS       JSON overriding relay.mjs DEFAULTS, e.g. {"signupsPerDay":50}
     RELAY_APNS_STUB    a file: instead of Apple, each push is appended there as a JSON line (tests) */
import http from 'node:http';
import { appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Relay, Store, BODY_MAX, clientKey } from './relay.mjs';
import { Apns, findKey } from '../app/lib/apns.mjs';

const env = process.env;
// RELAY_PORT / RELAY_ADMIN_PORT 0 = any free port (tests read the listen lines)
const PORT = Number(env.RELAY_PORT ?? 8120), ADMIN = Number(env.RELAY_ADMIN_PORT ?? 8121), BIND = env.RELAY_BIND || '127.0.0.1';
const PUBLIC = env.RELAY_PUBLIC_URL || null; // unset (tests): http://127.0.0.1:<the port it got>
const DATA = env.RELAY_DATA || path.join(os.homedir(), '.local/state/push-relay/relay.json');
const PROXY = env.RELAY_TRUSTED_PROXY || null;

let apns;
if (env.RELAY_APNS_STUB) apns = { send: async (device, payload, headers) => { appendFileSync(env.RELAY_APNS_STUB, JSON.stringify({ device, payload, headers }) + '\n'); return /^dead/.test(device.token) ? { status: 410, reason: 'Unregistered' } : { status: 200 }; } };
else {
	const cfg = findKey(env);
	if (!cfg) { console.error('push-relay: no APNs key (set APNS_KEY_FILE, APNS_TEAM, APNS_TOPIC)'); process.exitCode = 1; throw new Error('no APNs key'); }
	const a = new Apns(cfg);
	apns = { send: (device, payload, headers) => a.post(device, headers, payload) };
}
const LIMITS = env.RELAY_LIMITS ? JSON.parse(env.RELAY_LIMITS) : {};
const relay = new Relay({ store: new Store(DATA), apns, limits: LIMITS, publicUrl: PUBLIC || '', log: (l) => console.log(`[relay] ${l}`) });
setInterval(() => relay.tidy(), 5 * 60_000).unref();
if (!env.RELAY_APNS_STUB) { // a real relay set up halfway hands out dead endpoints or rate-limits the whole world as one address
	if (!PUBLIC) console.error('[relay] WARNING: RELAY_PUBLIC_URL is not set: endpoints will be http://127.0.0.1:..., which build servers refuse');
	if (!PROXY) console.error('[relay] WARNING: RELAY_TRUSTED_PROXY is not set: behind a proxy every client shares one address for the per-address limits');
}

const addrOf = (req) => {
	const sock = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
	let a = sock;
	if (PROXY && sock === PROXY) { const x = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim().replace(/^::ffff:/, ''); if (x) a = x; }
	return clientKey(a); // IPv6: one /64 is one client (anyone gets a whole /64 to rotate through)
};
const read = (req, max) => new Promise((resolve, reject) => {
	const chunks = []; let n = 0;
	req.on('data', (c) => { n += c.length; if (n > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
	req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
});
const answer = (res, r) => {
	const h = { 'cache-control': 'no-store' };
	if (r.wait != null) h['retry-after'] = String(Math.ceil(r.wait / 1000));
	if (r.status === 204 || (r.status === 201 && !r.body)) { res.writeHead(r.status, h); return res.end(); }
	res.writeHead(r.status, { ...h, 'content-type': 'application/json' });
	res.end(JSON.stringify(r.body ?? { error: r.error }));
};
const json = (buf) => { try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { return null; } };

const pub = http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method, addr = addrOf(req);
		let r;
		if (m === 'POST' && p === '/v1/instances') { await read(req, 1024); r = relay.signup(addr); }
		else if (m === 'GET' && p === '/v1/me') r = relay.me(req.headers.authorization);
		else if (m === 'POST' && p === '/v1/devices') { const b = json(await read(req, 2048)); r = b ? relay.register(addr, b) : { status: 400, error: 'JSON body required' }; }
		else if (p.startsWith('/v1/push/') && p.endsWith('/claim') && m === 'POST') { await read(req, 1024); r = relay.claim(p.slice(9, -6), req.headers); }
		else if (p.startsWith('/v1/push/') && m === 'POST') r = await relay.push(p.slice(9), req.headers, await read(req, BODY_MAX + 1));
		else if (p.startsWith('/v1/push/') && m === 'DELETE') r = relay.unregister(p.slice(9));
		else if (m === 'GET' && p === '/healthz') r = { status: 200, body: { ok: true } };
		else r = { status: 404, error: 'not found' };
		answer(res, r);
	} catch (e) { answer(res, { status: e.status || 500, error: e.status ? e.message : 'internal error' }); if (!e.status) console.error('[relay]', e); }
});
pub.listen(PORT, BIND, () => { if (!PUBLIC) relay.publicUrl = `http://127.0.0.1:${pub.address().port}`; console.log(`[relay] listening on ${BIND}:${pub.address().port}, public ${relay.publicUrl}`); });

const adm = http.createServer(async (req, res) => {
	try {
		// loopback only, and not from a web page on this host (no Origin; Host must be the loopback address: no DNS rebinding)
		if (req.headers.origin || req.headers.host !== `127.0.0.1:${adm.address().port}`) return answer(res, { status: 403, error: 'admin is for cli.mjs on this host' });
		const url = new URL(req.url, 'http://x'), parts = url.pathname.replace(/^\/admin\/?/, '').split('/').filter(Boolean);
		const b = req.method === 'POST' ? json(await read(req, 4096)) : null;
		answer(res, relay.admin(req.method, parts, b));
	} catch (e) { answer(res, { status: e.status || 500, error: String(e.message || e) }); }
});
adm.listen(ADMIN, '127.0.0.1', () => console.log(`[relay] admin on 127.0.0.1:${adm.address().port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { pub.close(); adm.close(); relay.store.flush().finally(() => process.kill(process.pid, s)); });
