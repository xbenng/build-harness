#!/usr/bin/env node
/* build-relay: meets build servers and their machines' build-agents on a publicly reachable host, so neither needs an open port
   (docs/dev/remote-machines.md). It forwards the end-to-end encrypted channel between them as opaque bytes and cannot read or
   forge it: the build server and the agent authenticate each other inside that channel with keys the relay never sees. What the
   relay does decide is who may connect at all, so a stranger cannot use it or knock machines offline:

     owners    build servers' ML-DSA-65 public keys, added by hand (`build-relay add-owner <key>`; build prints it in Settings).
     servers   /v1/control (presence, pairing, revocation) and /v1/link (one machine's channel) after signing a challenge with an
               owner key.
     download  GET /v1/agent.tar.gz?t=<pairing tag>: the agent for a machine being added, fetched from its build server over
               /v1/control while that pairing key is valid (the command checks the SHA-256 build gave it: this relay is not trusted with it)
     agents    /v1/agent with a certificate an owner signed, plus a signed challenge proving the agent holds the certified key.
               A machine an owner revoked is refused.
     pairing   /v1/pair: an unpaired agent that signs a challenge and names a pairing tag its owner announced (from the one-time
               pairing key the person copied from build). The relay hands the request to that owner and the owner's certificate
               back; both sides check each other with the pairing key, which the relay never sees.

   Every connection opens with the relay's text frame {t:"challenge", n}. Control messages are JSON text frames; channel bytes are
   binary frames, forwarded only on a link the agent has acknowledged (so bytes from a previous link never reach a new one).
   Zero dependencies. Run behind a TLS proxy (Caddy) on 443; listens on plain HTTP on --port (default 8101), loopback unless --bind.

   build-relay serve [--port N] [--bind ADDR] [--data DIR] [--trust-proxy]
   build-relay add-owner <public key, base64> [--name NAME] [--data DIR]
   build-relay owners [--data DIR] */
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { accept } from '../app/lib/mesh/ws.mjs';
import { DOMAINS, verify, publicKeyOf, checkCert, certOwner, fingerprint } from '../app/lib/mesh/keys.mjs';

export const LIMITS = Object.freeze({
	authMs: 15_000, pairMs: 10 * 60_000, expectMs: 15 * 60_000, controlMessage: 256 << 10, linkMessage: 32 << 20,
	pendingMax: 64, expectsPerOwner: 16, pairPerAddr: 10, pairWindowMs: 10 * 60_000, highWater: 8 << 20
});
const log = (...a) => console.log(new Date().toISOString(), ...a);
const parse = (buf) => { try { const m = JSON.parse(buf.toString('utf8')); return m && typeof m === 'object' ? m : null; } catch { return null; } };
const say = (ws, m) => ws.send(JSON.stringify(m));
const bye = (ws, error) => { try { say(ws, { t: 'error', error }); } catch {} ws.close(error); };

export class Relay {
	constructor({ dataDir, trustProxy = false, limits = LIMITS }) {
		this.dataDir = dataDir; this.trustProxy = trustProxy; this.L = { ...LIMITS, ...limits };
		this.owners = new Map();    // owner id -> { der, name }
		this.revoked = new Map();   // owner id -> Set(machine)
		this.controls = new Map();  // owner id -> Set(ws)
		this.agents = new Map();    // `${owner}:${machine}` -> { ws, owner, machine, gen, ready, link }
		this.expects = new Map();   // pairing tag -> { owner, until }
		this.pending = new Map();   // pair id -> { ws, owner }
		this.pairTries = new Map(); // address -> [times]
		this.dlTries = new Map();   // address -> [times] (agent downloads)
		this.dlWaits = new Map();   // request id -> { owner, done }
		this._save = Promise.resolve();
	}

	async load() {
		const read = async (f, d) => { try { return JSON.parse(await fsp.readFile(path.join(this.dataDir, f), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return d; throw e; } };
		for (const o of await read('owners.json', [])) { const k = publicKeyOf(o.key); this.owners.set(k.id, { der: k.der, name: o.name || '' }); }
		for (const [o, ms] of Object.entries(await read('revoked.json', {}))) this.revoked.set(o, new Set(ms));
		return this;
	}
	_persist(file, value) {
		this._save = this._save.then(async () => {
			await fsp.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
			const f = path.join(this.dataDir, file), tmp = `${f}.${process.pid}.tmp`;
			await fsp.writeFile(tmp, JSON.stringify(value, null, '\t') + '\n', { mode: 0o600 });
			await fsp.rename(tmp, f);
		}).catch((e) => log('could not save', file, e.message));
		return this._save;
	}
	saveOwners() { return this._persist('owners.json', [...this.owners.values()].map((o) => ({ key: o.der.toString('base64'), name: o.name }))); }
	saveRevoked() { return this._persist('revoked.json', Object.fromEntries([...this.revoked].map(([o, s]) => [o, [...s]]))); }
	addOwner(key, name = '') { const k = publicKeyOf(key); this.owners.set(k.id, { der: k.der, name }); return k.id; }

	addr(req) {
		if (this.trustProxy) { const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f; }
		return req.socket.remoteAddress || '?';
	}

	server() {
		const srv = http.createServer((req, res) => {
			if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok\n'); }
			const u = new URL(req.url, 'http://x');
			if (req.method === 'GET' && u.pathname === '/v1/agent.tar.gz') return void this.download(req, res, u.searchParams.get('t')).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end(); } });
			res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('build-relay: nothing here\n');
		});
		srv.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
		return srv;
	}

	upgrade(req, socket, head) {
		const route = { '/v1/control': 'control', '/v1/link': 'link', '/v1/agent': 'agent', '/v1/pair': 'pair' }[new URL(req.url, 'http://x').pathname];
		if (!route) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
		const ws = accept(req, socket, head, { maxMessage: route === 'link' || route === 'agent' ? this.L.linkMessage : this.L.controlMessage });
		if (!ws) return;
		const n = crypto.randomBytes(32), addr = this.addr(req);
		const timer = setTimeout(() => bye(ws, 'no login in time'), this.L.authMs); timer.unref?.();
		say(ws, { t: 'challenge', n: n.toString('base64') });
		const first = (m, text) => {
			clearTimeout(timer);
			const msg = text ? parse(m) : null;
			if (!msg) return bye(ws, 'expected a JSON login');
			try { this[route](ws, msg, n, addr); } catch (e) { bye(ws, e.message); }
		};
		ws.once('message', first);
		ws.once('close', () => clearTimeout(timer));
	}

	// a build server: { key, sig } signs "server" + the challenge with an owner key
	_owner(msg, n) {
		let k;
		try { k = publicKeyOf(msg.key); } catch { throw new Error('bad key'); }
		if (!this.owners.has(k.id)) throw new Error(`this relay does not serve key ${fingerprint(k.der)} (build-relay add-owner)`);
		if (!verify(k.der, DOMAINS.relay, Buffer.concat([Buffer.from('server\0'), n]), msg.sig)) throw new Error('bad signature');
		return k.id;
	}

	control(ws, msg, n) {
		const owner = this._owner(msg, n);
		const set = this.controls.get(owner) || new Set(); set.add(ws); this.controls.set(owner, set);
		const online = [...this.agents.values()].filter((a) => a.owner === owner).map((a) => a.machine);
		say(ws, { t: 'ready', online });
		ws.on('message', (buf, text) => {
			const m = text ? parse(buf) : null;
			if (!m) return;
			if (m.t === 'bundle') { const w = this.dlWaits.get(String(m.req)); if (w && w.owner === owner) { this.dlWaits.delete(String(m.req)); w.done(m); } return; } // an agent download (download())
			if (m.t === 'expect') {
				const mine = [...this.expects.values()].filter((e) => e.owner === owner && e.until > Date.now()).length;
				if (mine >= this.L.expectsPerOwner || !/^[0-9a-f]{32}$/.test(String(m.tag))) return say(ws, { t: 'error', id: m.id, error: 'too many pairings waiting, or a bad tag' });
				this.expects.set(m.tag, { owner, until: Date.now() + Math.min(Number(m.ttlMs) || this.L.expectMs, this.L.expectMs) });
				return say(ws, { t: 'expecting', id: m.id, tag: m.tag });
			}
			if (m.t === 'approve' || m.t === 'reject') {
				const p = this.pending.get(m.pair);
				if (!p || p.owner !== owner) return say(ws, { t: 'error', id: m.id, error: 'no such pairing (it expired, or the agent left)' });
				this.pending.delete(m.pair);
				if (m.t === 'approve') {
					if (certOwner(m.cert) !== owner) return bye(p.ws, 'the owner sent a certificate for someone else');
					say(p.ws, { t: 'cert', cert: m.cert, owner: this.owners.get(owner).der.toString('base64') });
					p.ws.close('paired');
				} else bye(p.ws, String(m.error || 'the build server refused this machine'));
				return say(ws, { t: 'done', id: m.id, pair: m.pair });
			}
			if (m.t === 'revoke') {
				const s = this.revoked.get(owner) || new Set(); s.add(String(m.machine)); this.revoked.set(owner, s);
				const a = this.agents.get(`${owner}:${m.machine}`);
				if (a) bye(a.ws, 'this machine was removed from its build server');
				void this.saveRevoked();
				return say(ws, { t: 'done', id: m.id, machine: m.machine });
			}
		});
		ws.once('close', () => { set.delete(ws); if (!set.size) this.controls.delete(owner); });
	}

	_tell(owner, m) { for (const c of this.controls.get(owner) || []) say(c, m); }

	agent(ws, msg, n) {
		const owner = certOwner(msg.cert);
		const o = owner && this.owners.get(owner);
		if (!o) throw new Error('certificate from an owner this relay does not serve');
		const c = checkCert(msg.cert, o.der);
		if (!verify(c.keyDer, DOMAINS.relay, Buffer.concat([Buffer.from('agent\0'), n]), msg.sig)) throw new Error('bad signature');
		if (this.revoked.get(owner)?.has(c.machine)) throw new Error('this machine was removed from its build server');
		const key = `${owner}:${c.machine}`;
		const old = this.agents.get(key);
		if (old) bye(old.ws, 'the same machine connected again');
		const a = { ws, owner, machine: c.machine, gen: 0, ready: false, link: null };
		this.agents.set(key, a);
		say(ws, { t: 'ok', machine: c.machine });
		this._tell(owner, { t: 'presence', machine: c.machine, online: true });
		ws.on('message', (buf, text) => {
			if (text) { const m = parse(buf); if (m?.t === 'linked' && m.gen === a.gen && a.link) { a.ready = true; say(a.link, { t: 'linked' }); } return; }
			if (a.ready && a.link) this._pipe(ws, a.link, buf);
		});
		ws.once('close', () => {
			if (this.agents.get(key) !== a) return;
			this.agents.delete(key);
			a.link?.close('the machine went offline');
			this._tell(owner, { t: 'presence', machine: c.machine, online: false });
		});
	}

	link(ws, msg, n) {
		const owner = this._owner(msg, n);
		const a = this.agents.get(`${owner}:${msg.machine}`);
		if (!a) throw new Error('that machine is offline');
		a.link?.close('a newer link to this machine replaced this one');
		a.link = ws; a.ready = false; a.gen++;
		const gen = a.gen;
		say(a.ws, { t: 'link', gen });
		ws.on('message', (buf, text) => { if (!text && a.ready && a.link === ws) this._pipe(ws, a.ws, buf); });
		ws.once('close', () => { if (a.link !== ws) return; a.link = null; a.ready = false; say(a.ws, { t: 'unlink', gen }); });
	}

	// forwards one message, pausing the sender while the receiver has more than highWater bytes waiting
	_pipe(from, to, buf) {
		to.send(buf);
		if (to.bufferedAmount > this.L.highWater && from.socket && !from._paused) {
			from._paused = true; from.socket.pause();
			to.socket?.once('drain', () => { from._paused = false; from.socket.resume(); });
		}
	}

	// the agent for a machine being added: only while its pairing key is valid, asked of that key's build server, rate-limited per address
	async download(req, res, tag) {
		const now = Date.now(), addr = this.addr(req), no = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(`build-relay: ${text}\n`); };
		const tries = (this.dlTries.get(addr) || []).filter((t) => t > now - this.L.pairWindowMs); tries.push(now); this.dlTries.set(addr, tries);
		if (tries.length > this.L.pairPerAddr) return no(429, 'too many downloads from this address; wait a few minutes');
		const e = this.expects.get(String(tag || ''));
		if (!e || e.until < now) return no(404, 'this pairing key is unknown or expired: make a new one in build (Settings, Machines)');
		const c = [...(this.controls.get(e.owner) || [])][0];
		if (!c) return no(503, 'the build server is not connected to this relay right now');
		const id = crypto.randomBytes(8).toString('hex');
		const got = await new Promise((resolve) => {
			const t = setTimeout(() => { this.dlWaits.delete(id); resolve(null); }, 30_000); t.unref?.();
			this.dlWaits.set(id, { owner: e.owner, done: (m) => { clearTimeout(t); resolve(m); } });
			say(c, { t: 'bundle', req: id });
		});
		if (!got?.data) return no(502, got?.error || 'the build server did not send the agent');
		const buf = Buffer.from(String(got.data), 'base64');
		res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': buf.length, 'Content-Disposition': 'attachment; filename="build-agent.tar.gz"', 'Cache-Control': 'no-store' });
		res.end(buf);
	}

	pair(ws, msg, n, addr) {
		const now = Date.now();
		const tries = (this.pairTries.get(addr) || []).filter((t) => t > now - this.L.pairWindowMs);
		tries.push(now); this.pairTries.set(addr, tries);
		if (tries.length > this.L.pairPerAddr) throw new Error('too many pairing attempts from this address; wait a few minutes');
		if (this.pending.size >= this.L.pendingMax) throw new Error('the relay is busy; try again shortly');
		const e = this.expects.get(String(msg.tag));
		if (!e || e.until < now) throw new Error('this pairing key is unknown or expired: make a new one in build (Settings, Machines)');
		let k;
		try { k = publicKeyOf(msg.key); } catch { throw new Error('bad key'); }
		if (!verify(k.der, DOMAINS.relay, Buffer.concat([Buffer.from('pair\0'), n]), msg.sig)) throw new Error('bad signature');
		if (!this.controls.get(e.owner)?.size) throw new Error('the build server is not connected to this relay right now; try again in a minute');
		this.expects.delete(String(msg.tag)); // one machine per pairing key
		const id = crypto.randomBytes(12).toString('hex');
		this.pending.set(id, { ws, owner: e.owner });
		const timer = setTimeout(() => { if (this.pending.delete(id)) bye(ws, 'nobody approved this machine in time'); }, this.L.pairMs); timer.unref?.();
		ws.once('close', () => { clearTimeout(timer); this.pending.delete(id); });
		say(ws, { t: 'waiting' });
		this._tell(e.owner, { t: 'pair', pair: id, tag: msg.tag, req: { key: k.der.toString('base64'), name: String(msg.name || '').slice(0, 64), platform: String(msg.platform || '').slice(0, 32), mac: String(msg.mac || '') } });
	}
}

/* ---------- command line ---------- */
async function main(argv) {
	const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
	const dataDir = path.resolve(opt('--data', process.env.RELAY_DATA || path.join(os.homedir(), '.local/state/build-relay')));
	const relay = await new Relay({ dataDir, trustProxy: argv.includes('--trust-proxy') }).load();
	const cmd = argv[0];
	if (cmd === 'add-owner') {
		const id = relay.addOwner(argv[1], opt('--name', ''));
		await relay.saveOwners();
		console.log(`added owner ${fingerprint(relay.owners.get(id).der)}; restart the relay to apply`);
		return;
	}
	if (cmd === 'owners') { for (const [id, o] of relay.owners) console.log(fingerprint(o.der), o.name || '', id); return; }
	if (cmd !== 'serve') { console.error('usage: build-relay serve [--port N] [--bind ADDR] [--data DIR] [--trust-proxy] | add-owner <key> [--name N] | owners'); process.exitCode = 2; return; }
	const port = Number(opt('--port', process.env.RELAY_PORT || 8101)), bind = opt('--bind', process.env.RELAY_BIND || '127.0.0.1');
	const srv = relay.server();
	srv.listen(port, bind, () => log(`build-relay listening on ${bind}:${port}, ${relay.owners.size} owner(s), data ${dataDir}`));
	if (!relay.owners.size) log('no owners yet: build-relay add-owner <key> (the key is in build, Settings, Machines)');
	const stop = () => { log('stopping'); srv.close(); setTimeout(() => process.exit(0), 500).unref(); };
	process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
