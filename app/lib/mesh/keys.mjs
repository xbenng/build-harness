// Identity keys, key ids, signatures, machine certificates and pairing keys for remote machines (docs/dev/remote-machines.md,
// "Security model"). Shared by the build server, build-agent and build-relay; pure node:crypto, no IO except loadIdentity/saveIdentity.
//
// Post-quantum only where it matters: identities are ML-DSA-65 (FIPS 204), key ids are SHA-384. Every signature is over a fixed
// domain string plus the data, so a signature made for one purpose (a certificate) can never be replayed as another (a relay login).
import crypto from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

export const SIG_ALG = 'ml-dsa-65';
export const DOMAINS = Object.freeze({
	cert: 'build-mesh cert v1',
	relay: 'build-mesh relay-auth v1',
	pair: 'build-mesh pair v1',
	handshake: 'build-mesh handshake v1'
});
const fail = (message, code = 'EMESHKEY') => Object.assign(new Error(message), { code });
const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64');
export const b64url = (buf) => Buffer.from(buf).toString('base64url');

/* ---------- keys ---------- */

// SHA-384 of the SPKI DER: the stable name of a public key (hex). fingerprint(): the first 96 bits, grouped for a person to compare.
export const keyId = (pubDer) => crypto.createHash('sha384').update(pubDer).digest('hex');
export const fingerprint = (pubDer) => keyId(pubDer).slice(0, 24).match(/.{4}/g).join(' ');

function identityFrom(privateKey) {
	if (privateKey.asymmetricKeyType !== SIG_ALG) throw fail(`identity key is ${privateKey.asymmetricKeyType}, expected ${SIG_ALG}`);
	const publicKey = crypto.createPublicKey(privateKey);
	const pub = publicKey.export({ format: 'der', type: 'spki' });
	return Object.freeze({ alg: SIG_ALG, privateKey, publicKey, pub, id: keyId(pub), fingerprint: fingerprint(pub) });
}
// async throughout (no *Sync crypto on the server's event loop: docs/dev/rules.md)
const genPair = promisify(crypto.generateKeyPair);
export const keyPair = (type) => genPair(type);
export const newIdentity = async () => identityFrom((await genPair(SIG_ALG)).privateKey);

// A public key from its SPKI DER (Buffer or base64), checked to be ML-DSA-65. Throws on anything else.
export function publicKeyOf(pub) {
	const der = Buffer.isBuffer(pub) ? pub : unb64(pub);
	let k;
	try { k = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch { throw fail('not a public key'); }
	if (k.asymmetricKeyType !== SIG_ALG) throw fail(`public key is ${k.asymmetricKeyType}, expected ${SIG_ALG}`);
	return { key: k, der, id: keyId(der) };
}

const signed = (domain, data) => Buffer.concat([Buffer.from(domain + '\0'), Buffer.isBuffer(data) ? data : Buffer.from(String(data))]);
export const sign = (identity, domain, data) => crypto.sign(null, signed(domain, data), identity.privateKey);
// false (never a throw) for a bad key, a bad signature or a signature for another domain
export function verify(pub, domain, data, sig) {
	try { return crypto.verify(null, signed(domain, data), publicKeyOf(pub).key, Buffer.isBuffer(sig) ? sig : unb64(sig)); } catch { return false; }
}

/* ---------- identity files ---------- */

// { v, alg, key }: the private key as PKCS#8 (for ML-DSA, the 32-byte seed form), base64. Written mode 600 through a temp file
// renamed into place; on Windows the caller tightens the ACL (build-agent does), since mode bits mean little there.
export async function saveIdentity(file, identity) {
	await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
	const body = JSON.stringify({ v: 1, alg: identity.alg, key: b64(identity.privateKey.export({ format: 'der', type: 'pkcs8' })) }) + '\n';
	await fsp.writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
	await fsp.rename(tmp, file);
}
export async function loadIdentity(file) {
	const raw = JSON.parse(await fsp.readFile(file, 'utf8')); // state-ok: written once (wx), never replaced; a bad one is an error
	if (raw?.v !== 1 || raw.alg !== SIG_ALG) throw fail(`${file}: not a ${SIG_ALG} identity (v1)`);
	return identityFrom(crypto.createPrivateKey({ key: unb64(raw.key), format: 'der', type: 'pkcs8' }));
}
// The identity in `file`, made on first use. A file that exists but cannot be read is an error, never silently replaced (a new key
// would unpair every machine).
export async function ensureIdentity(file) {
	try { return await loadIdentity(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
	const id = await newIdentity();
	try { await saveIdentity(file, id); } catch (e) { if (e.code === 'EEXIST') return loadIdentity(file); throw e; }
	return id;
}

/* ---------- machine certificates ---------- */

// The owner (a build server) vouches for a machine's key. `body` is the exact JSON bytes signed (base64), so nobody has to
// re-serialise JSON identically to check it.
export function issueCert(owner, { machine, name, platform, key }) {
	if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(String(machine))) throw fail('bad machine id');
	const k = publicKeyOf(key);
	const body = Buffer.from(JSON.stringify({ v: 1, alg: SIG_ALG, machine, name: String(name || machine).slice(0, 64), platform: String(platform || ''), key: b64(k.der), owner: owner.id, issued: Date.now() }));
	return { body: b64(body), sig: b64(sign(owner, DOMAINS.cert, body)) };
}
// The certificate's contents when `ownerPub` signed it, else throws. Does not check revocation: the caller's registry does.
export function checkCert(cert, ownerPub) {
	const owner = publicKeyOf(ownerPub);
	const body = unb64(cert?.body);
	if (!body.length || !verify(owner.der, DOMAINS.cert, body, cert.sig)) throw fail('certificate signature does not verify');
	let c;
	try { c = JSON.parse(body.toString('utf8')); } catch { throw fail('certificate body is not JSON'); }
	if (c.v !== 1 || c.alg !== SIG_ALG || c.owner !== owner.id) throw fail('certificate is for another owner or version');
	const k = publicKeyOf(c.key);
	return { ...c, keyDer: k.der, keyId: k.id };
}
// The owner id a certificate claims, unverified (the relay uses it to pick which owner key to check it against).
export function certOwner(cert) {
	try { return JSON.parse(unb64(cert?.body).toString('utf8')).owner || null; } catch { return null; }
}

/* ---------- pairing keys ---------- */

// What "Add a machine" shows: one string carrying the owner's key id (so the agent can check the owner's key without trusting the
// relay) and a one-time 128-bit token (so the owner can check the agent's key the same way). It travels from build's page to the
// machine by the person, never through the relay. The relay only ever sees tokenTag, which reveals nothing about the token.
export function newPairing(owner) {
	const token = crypto.randomBytes(16);
	return { token, tag: tokenTag(token), key: b64url(Buffer.concat([Buffer.from(owner.id, 'hex'), token])) };
}
export function parsePairingKey(s) {
	const raw = Buffer.from(String(s || '').trim(), 'base64url');
	if (raw.length !== 48 + 16) throw fail('not a pairing key (copy the whole command from build)');
	const token = raw.subarray(48);
	return { owner: raw.subarray(0, 48).toString('hex'), token, tag: tokenTag(token) };
}
export const tokenTag = (token) => crypto.createHmac('sha384', token).update('build-mesh pair tag v1').digest('hex').slice(0, 32);
// The agent's proof that it holds the pairing token, bound to the key and details it is asking to be certified.
export const pairMac = (token, { key, name, platform }) => crypto.createHmac('sha384', token).update(JSON.stringify(['build-mesh pair mac v1', String(key), String(name), String(platform)])).digest('base64');
export function checkPairMac(token, req) {
	const want = Buffer.from(pairMac(token, req), 'base64'), got = unb64(req.mac);
	return got.length === want.length && crypto.timingSafeEqual(got, want);
}
