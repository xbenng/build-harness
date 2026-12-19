// The end-to-end channel between a build server and one build-agent (docs/dev/remote-machines.md, "Security model"). It runs over
// any message link (a WebSocket through build-relay, or an in-memory pair in tests) and assumes that link, and the relay behind
// it, is hostile: it may read, drop, reorder, replay or rewrite any message.
//
// Handshake (server = initiator, agent = responder), all messages binary JSON:
//   hs1  server → agent  { v, kx, sig, owner, x, k, n }   ephemeral X25519 public key, ephemeral ML-KEM-768 encapsulation key
//   hs2  agent → server  { body, sig }                    body = { x, c, n, cert }: its X25519 share, the ML-KEM ciphertext, its
//                                                          certificate; sig = ML-DSA-65 over "agent" + transcript hash
//   hs3  server → agent  { sig }                          ML-DSA-65 over "server" + transcript hash
// transcript hash th = SHA-384(len|hs1 bytes|len|hs2 body bytes). Keys: HKDF-SHA-384(ikm = ML-KEM secret | X25519 secret,
// salt = th, info) → 64 bytes, one AES-256-GCM key per direction. Hybrid: the keys stay secret if either ML-KEM-768 or X25519
// does. Ephemeral keys on both sides give forward secrecy; the signatures over th bind both identities to this exchange.
//
// Records: every message after hs3 is AES-256-GCM(key, nonce = 4 zero bytes | u64 counter, aad = direction) of the plaintext, tag
// appended. Each side counts its own sends and expects the other's in order, so a dropped, replayed, reordered or altered record
// fails authentication and ends the channel (the layer above reconnects and resumes).
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { DOMAINS, SIG_ALG, keyPair, sign, verify, publicKeyOf } from './keys.mjs';

export const KX = 'X25519MLKEM768';
export const HANDSHAKE_MS = 20_000;
const HS_MAX = 64 << 10;
const fail = (message, code = 'EMESHCHAN') => Object.assign(new Error(message), { code });
const b64 = (b) => Buffer.from(b).toString('base64');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64');
const spki = (k) => k.export({ format: 'der', type: 'spki' });
const encapsulate = promisify(crypto.encapsulate), decapsulate = promisify(crypto.decapsulate);
const dh = promisify(crypto.diffieHellman), hkdf = promisify(crypto.hkdf);
const AAD = { s2a: Buffer.from('build-mesh record v1 s2a'), a2s: Buffer.from('build-mesh record v1 a2s') };

function pubOf(der, type) {
	let k;
	try { k = crypto.createPublicKey({ key: unb64(der), format: 'der', type: 'spki' }); } catch { throw fail(`bad ${type} key`); }
	if (k.asymmetricKeyType !== type) throw fail(`expected a ${type} key, got ${k.asymmetricKeyType}`);
	return k;
}
const lp = (...parts) => Buffer.concat(parts.flatMap((p) => { const n = Buffer.alloc(4); n.writeUInt32BE(p.length); return [n, p]; }));
const transcript = (hs1, body) => crypto.createHash('sha384').update(lp(hs1, body)).digest();
const role = (who, th) => Buffer.concat([Buffer.from(who + '\0'), th]);
async function deriveKeys(ssKem, ssX, th) {
	const okm = Buffer.from(await hkdf('sha384', Buffer.concat([ssKem, ssX]), th, `build-mesh ${KX} v1`, 64));
	return { s2a: okm.subarray(0, 32), a2s: okm.subarray(32, 64) };
}
function parse(buf, t) {
	if (!Buffer.isBuffer(buf) || buf.length > HS_MAX) throw fail(`bad ${t}`);
	let m;
	try { m = JSON.parse(buf.toString('utf8')); } catch { throw fail(`${t} is not JSON`); }
	if (m?.t !== t) throw fail(`expected ${t}, got ${m?.t}`);
	return m;
}

// Messages from a link in arrival order: next() for the handshake, then drain(fn) hands everything (queued first) to the channel.
// link: an EventEmitter with 'message' (Buffer) and 'close' (reason), send(Buffer), close(reason).
export function inbox(link) {
	const q = [], waiters = [];
	let sink = null, closed = null;
	const onMessage = (m) => { if (sink) return sink(m); const w = waiters.shift(); if (w) w.resolve(m); else q.push(m); };
	const onClose = (why) => { closed = String(why || 'link closed'); for (const w of waiters.splice(0)) w.reject(fail(closed, 'EMESHCLOSED')); };
	link.on('message', onMessage); link.once('close', onClose);
	return {
		next(ms = HANDSHAKE_MS) {
			if (q.length) return Promise.resolve(q.shift());
			if (closed) return Promise.reject(fail(closed, 'EMESHCLOSED'));
			return new Promise((resolve, reject) => {
				const w = { resolve: (m) => { clearTimeout(t); resolve(m); }, reject: (e) => { clearTimeout(t); reject(e); } };
				const t = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); reject(fail('handshake timed out', 'ETIMEDOUT')); }, ms);
				t.unref?.(); waiters.push(w);
			});
		},
		drain(fn) { sink = fn; for (const m of q.splice(0)) fn(m); },
		detach() { link.off('message', onMessage); link.off('close', onClose); }
	};
}

export class SecureChannel extends EventEmitter {
	constructor(link, box, { sendKey, recvKey, sendAad, recvAad, peer, th }) {
		super();
		this.link = link; this.peer = peer; this.id = th.toString('hex').slice(0, 16);
		this._send = { key: sendKey, aad: sendAad, n: 0n }; this._recv = { key: recvKey, aad: recvAad, n: 0n };
		this.closed = null;
		// records stay queued in the inbox until someone listens for them (the Mux is made after the handshake resolves, and the
		// peer's first record can arrive before that)
		const onListener = (ev) => { if (ev !== 'message') return; this.off('newListener', onListener); queueMicrotask(() => box.drain((m) => this._record(m))); };
		this.on('newListener', onListener);
		link.once('close', (why) => this._closed(why || 'link closed'));
	}
	static nonce(n) { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; }
	send(plain) {
		if (this.closed) return false;
		const c = crypto.createCipheriv('aes-256-gcm', this._send.key, SecureChannel.nonce(this._send.n++));
		c.setAAD(this._send.aad);
		const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
		this.link.send(body);
		return true;
	}
	_record(buf) {
		if (this.closed) return;
		let plain;
		try {
			if (!Buffer.isBuffer(buf) || buf.length < 16) throw new Error('short record');
			const d = crypto.createDecipheriv('aes-256-gcm', this._recv.key, SecureChannel.nonce(this._recv.n));
			d.setAAD(this._recv.aad); d.setAuthTag(buf.subarray(buf.length - 16));
			plain = Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]);
		} catch { return this.close('a record failed authentication (tampered, replayed or out of order)'); }
		this._recv.n++;
		this.emit('message', plain);
	}
	close(why = 'closed') { if (this.closed) return; try { this.link.close(why); } catch {} this._closed(why); }
	_closed(why) {
		if (this.closed) return;
		this.closed = String(why);
		this._send.key = this._recv.key = null;
		this.emit('close', this.closed);
	}
}

/* The server's side. accept(cert) checks the agent's certificate against build's registry and returns { keyDer, ...anything }
   (the channel's `peer`), or throws to refuse. */
export async function initiate(link, { identity, accept, timeoutMs = HANDSHAKE_MS }) {
	const box = inbox(link);
	try {
		const [x, k] = await Promise.all([keyPair('x25519'), keyPair('ml-kem-768')]);
		const hs1 = Buffer.from(JSON.stringify({ t: 'hs1', v: 1, kx: KX, sig: SIG_ALG, owner: identity.id, x: b64(spki(x.publicKey)), k: b64(spki(k.publicKey)), n: b64(crypto.randomBytes(32)) }));
		link.send(hs1);
		const hs2 = parse(await box.next(timeoutMs), 'hs2');
		const body = unb64(hs2.body);
		let m;
		try { m = JSON.parse(body.toString('utf8')); } catch { throw fail('hs2 body is not JSON'); }
		if (!m || typeof m !== 'object' || !m.cert) throw fail('hs2 body is incomplete');
		const th = transcript(hs1, body);
		const peer = await accept(m.cert);
		if (!peer?.keyDer || !verify(peer.keyDer, DOMAINS.handshake, role('agent', th), hs2.sig)) throw fail('the agent did not prove its key');
		const ssKem = await decapsulate(k.privateKey, unb64(m.c));
		const ssX = await dh({ privateKey: x.privateKey, publicKey: pubOf(m.x, 'x25519') });
		const keys = await deriveKeys(ssKem, ssX, th);
		link.send(Buffer.from(JSON.stringify({ t: 'hs3', sig: b64(sign(identity, DOMAINS.handshake, role('server', th))) })));
		return new SecureChannel(link, box, { sendKey: keys.s2a, recvKey: keys.a2s, sendAad: AAD.s2a, recvAad: AAD.a2s, peer, th });
	} catch (e) { box.detach(); try { link.close(`handshake failed: ${e.message}`); } catch {} throw e; }
}

/* The agent's side. owner: the build server's public key DER that pairing pinned (never taken from the link). */
export async function respond(link, { identity, cert, owner, timeoutMs = HANDSHAKE_MS }) {
	const box = inbox(link);
	try {
		const ownerKey = publicKeyOf(owner);
		const hs1raw = await box.next(timeoutMs);
		const hs1 = parse(hs1raw, 'hs1');
		if (hs1.v !== 1 || hs1.kx !== KX || hs1.sig !== SIG_ALG) throw fail(`unsupported handshake (${hs1.kx}/${hs1.sig})`);
		if (hs1.owner !== ownerKey.id) throw fail('this is not the build server this machine is paired with');
		const x = await keyPair('x25519');
		const { sharedKey: ssKem, ciphertext } = await encapsulate(pubOf(hs1.k, 'ml-kem-768'));
		const ssX = await dh({ privateKey: x.privateKey, publicKey: pubOf(hs1.x, 'x25519') });
		const body = Buffer.from(JSON.stringify({ x: b64(spki(x.publicKey)), c: b64(ciphertext), n: b64(crypto.randomBytes(32)), cert }));
		const th = transcript(hs1raw, body);
		link.send(Buffer.from(JSON.stringify({ t: 'hs2', body: b64(body), sig: b64(sign(identity, DOMAINS.handshake, role('agent', th))) })));
		const hs3 = parse(await box.next(timeoutMs), 'hs3');
		if (!verify(ownerKey.der, DOMAINS.handshake, role('server', th), hs3.sig)) throw fail('the server did not prove its key');
		const keys = await deriveKeys(ssKem, ssX, th);
		return new SecureChannel(link, box, { sendKey: keys.a2s, recvKey: keys.s2a, sendAad: AAD.a2s, recvAad: AAD.s2a, peer: { id: ownerKey.id }, th });
	} catch (e) { box.detach(); try { link.close(`handshake failed: ${e.message}`); } catch {} throw e; }
}

// Two connected in-memory links (tests, and a loopback machine): what one sends, the other receives, asynchronously.
export function linkPair() {
	const mk = () => Object.assign(new EventEmitter(), { closed: false });
	const a = mk(), b = mk();
	const wire = (from, to) => {
		from.send = (buf) => { if (!from.closed) setImmediate(() => { if (!to.closed) to.emit('message', Buffer.from(buf)); }); };
		from.close = (why = 'closed') => { if (from.closed) return; from.closed = to.closed = true; setImmediate(() => { from.emit('close', why); to.emit('close', why); }); };
	};
	wire(a, b); wire(b, a);
	return [a, b];
}
