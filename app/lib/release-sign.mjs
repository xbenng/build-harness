// Release signatures (docs/features/packaging.md "Signed releases"): releases.json, stable.json and build-<v>.tar.gz.sha256 are signed with ECDSA P-256
// keys (scripts/release.sh: `openssl dgst -sha256 -sign`, a DER signature); the matching public keys are PEM files in release-keys/ (in the image at
// /opt/build/release-keys, in install.sh and install.ps1 as text). Pure node:crypto, used by the updater sidecar and the app's own release check.
// Keys have ROLES (audit 2026-12-19, #36): release-keys/keys.json gives each key "edge", "stable" or both, an optional last day (notAfter) and lists
// revoked key ids. The edge channel (releases.json's channels.edge) takes any trusted key; the stable channel takes a version only from a file a
// STABLE key signed: stable.json (version + the bundle's sha256 + an expiry), or releases.json itself while its signer still has the stable role
// (one key for both, as before the split). Without keys.json every *.pem counts for both roles (an image from before 2026-12-22).
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const DEFAULT_KEYS_DIR = '/opt/build/release-keys';
export const ROLES = ['edge', 'stable'];
const ID_RE = /^[0-9a-f]{16}$/, DAY_RE = /^\d{4}-\d{2}-\d{2}$/, VERSION_RE = /^\d{4}\.\d{2}\.\d{2}-\d+$/;
// the one time format a statement may use (release-lib writes toISOString()): install.sh compares it as text, so no other spelling may pass
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const validDay = (v) => { if (!DAY_RE.test(v)) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
const MISSING = Symbol('no keys.json');
// first 16 hex characters of the SHA-256 of the key's SubjectPublicKeyInfo (DER): the "keyId" in releases.json
export const keyIdOf = (key) => crypto.createHash('sha256').update((typeof key === 'string' || Buffer.isBuffer(key) ? crypto.createPublicKey(key) : key).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
// [{ id, key, file }] for every readable P-256 public key (*.pem) in dir; [] when there is none. Roles are not looked at (loadTrust does).
export async function loadKeys(dir) {
	let names = []; try { names = (await fs.readdir(dir)).filter((n) => n.endsWith('.pem')).sort(); } catch { return []; }
	const out = [];
	for (const n of names) {
		try {
			const key = crypto.createPublicKey(await fs.readFile(path.join(dir, n)));
			if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') out.push({ id: keyIdOf(key), key, file: n });
		} catch { /* not a key: skipped */ }
	}
	return out;
}
// The manifest (keys.json) checked against the PEMs: { keys: [{ id, key, file, roles, notAfter }], revoked: Set, manifest, error }.
// A keys.json that is there but wrong trusts NOTHING (error says why): a typo must not widen what a key may sign.
export function trustFrom(pems, manifest) {
	if (manifest === MISSING) return { keys: pems.map((k) => ({ ...k, roles: [...ROLES], notAfter: null })), revoked: new Set(), manifest: false, error: null };
	const bad = (why) => ({ keys: [], revoked: new Set(), manifest: true, error: `release-keys/keys.json: ${why}` });
	if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.keys)) return bad('no "keys" list');
	const revoked = new Set();
	for (const r of manifest.revoked ?? []) { if (!ID_RE.test(String(r))) return bad(`revoked entry ${JSON.stringify(r)} is not a key id`); revoked.add(String(r)); }
	const keys = [];
	for (const e of manifest.keys) {
		const pem = pems.find((k) => k.file === e?.file);
		if (!pem) return bad(`${e?.file} is not a P-256 public key in release-keys/`);
		if (e.id !== pem.id) return bad(`${e.file} has id ${pem.id}, not ${e.id}`);
		const roles = Array.isArray(e.roles) ? e.roles.map(String) : [];
		if (!roles.length || roles.some((r) => !ROLES.includes(r))) return bad(`${e.file}: roles must be "edge" and/or "stable"`);
		if (e.notAfter != null && !validDay(String(e.notAfter))) return bad(`${e.file}: notAfter is a real day YYYY-MM-DD, or null`);
		keys.push({ ...pem, roles, notAfter: e.notAfter ?? null });
	}
	return { keys, revoked, manifest: true, error: null };
}
export async function loadTrust(dir) {
	const pems = await loadKeys(dir);
	let text = null;
	try { text = await fs.readFile(path.join(dir, 'keys.json'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return trustFrom(pems, 'unreadable'); }
	if (text == null) return trustFrom(pems, MISSING);
	try { return trustFrom(pems, JSON.parse(text)); } catch { return trustFrom(pems, 'not JSON'); }
}
// the keys that may sign for role ('edge' | 'stable' | 'any') at time now: the role, not revoked, not past its last day (notAfter, UTC, inclusive)
export function keysFor(trust, role, now = Date.now()) {
	return (trust?.keys || []).filter((k) => (role === 'any' || k.roles.includes(role)) && !trust.revoked.has(k.id) && !(k.notAfter && now > Date.parse(`${k.notAfter}T23:59:59.999Z`)));
}
// a copy of trust with more revoked ids (from a signed revoked.json, or the updater's remembered ones)
export const withRevoked = (trust, ids = []) => ({ ...trust, revoked: new Set([...(trust?.revoked || []), ...(Array.isArray(ids) ? ids : []).filter((i) => ID_RE.test(String(i))).map(String)]) });
// true when sig (DER) is a valid ECDSA/SHA-256 signature of data by one of the keys; the key named by keyId is tried first
export function verifySig(keys, data, sig, keyId = '') {
	if (!Buffer.isBuffer(sig) || !sig.length || sig.length > 80) return false;
	const order = [...keys.filter((k) => k.id === keyId), ...keys.filter((k) => k.id !== keyId)];
	for (const k of order) { try { if (crypto.verify('sha256', data, k.key, sig)) return true; } catch { /* a malformed signature is just not valid */ } }
	return false;
}
// what a client does with a downloaded file and its .sig: the data, or an Error saying why not
export function requireSigned(keys, data, sig, what, keyId = '') {
	if (!keys.length) throw new Error('this install has no release keys, so no release can be checked (reinstall from a current release)');
	if (!sig) throw new Error(`${what} has no signature: refusing an unsigned release`);
	if (!verifySig(keys, data, sig, keyId)) throw new Error(`the signature of ${what} is not from a trusted release key: refusing it`);
	return data;
}
// revoked.json ({ revoked: [ids], issued }) next to releases.json: ids to stop trusting at once, before a release can ship them in keys.json.
// Only a STABLE key with no last day may sign it: not the edge key (it runs unattended), and not a key being retired (notAfter set), which
// could otherwise revoke its successors during the hand-over and, as the updater remembers revocations, brick installs for good. A list that
// would leave no such stable key is ignored too. Missing or not validly signed: [].
export function revokedFrom(trust, buf, sig, now = Date.now()) {
	const signers = keysFor(trust, 'stable', now).filter((k) => !k.notAfter);
	if (!buf || !sig || !verifySig(signers, buf, sig)) return [];
	let ids = [];
	try { const j = JSON.parse(buf.toString('utf8')); ids = Array.isArray(j.revoked) ? j.revoked.map(String).filter((i) => ID_RE.test(i)) : []; } catch { return []; }
	return signers.some((k) => !ids.includes(k.id)) ? ids : [];
}
const expired = (j, now) => j?.expires != null && !(Date.parse(j.expires) > now);
// stable.json: { channel: "stable", version, bundle, sha256, issued, expires }: what a stable key vouches for. null when it is not that shape.
export function parseStatement(buf) {
	let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return null; }
	if (j?.channel !== 'stable' || !VERSION_RE.test(j.version || '') || !/^[0-9a-f]{64}$/.test(j.sha256 || '') || j.bundle !== `build-${j.version}.tar.gz`) return null;
	if (!ISO_RE.test(j.expires || '') || !ISO_RE.test(j.issued || '') || Number.isNaN(Date.parse(j.expires)) || Number.isNaN(Date.parse(j.issued))) return null;
	return j;
}
/* Which release a channel offers, from what was downloaded (Buffers; a missing file is null):
     index (releases.json) + indexSig, stable (stable.json) + stableSig, revoked (revoked.json) + revokedSig; minIssued: the newest stable.json
     "issued" this install already took (the updater remembers it), so an older statement put back on main is refused.
   -> { index, version, sha256, issued, checksumKeys, via }: version is the channel's (null when it has none), sha256 the bundle's hash when a
      stable statement fixed it (else the signed .sha256 next to the bundle decides, checked with checksumKeys), via 'index' | 'stable.json'.
   A valid stable statement does not need the edge-signed index at all (that is used for the notes only, when it verifies): revoking the edge
   key, or its notAfter passing, must not stop the stable channel. Throws with the reason when nothing can be trusted. */
export function resolveChannel({ trust, channel, index, indexSig, stable = null, stableSig = null, revoked = null, revokedSig = null, now = Date.now(), minIssued = null }) {
	if (!ROLES.includes(channel)) throw new Error(`unknown channel ${channel}`);
	if (trust?.error) throw new Error(`${trust.error}: no release can be checked (reinstall from a current release)`);
	const t = withRevoked(trust, revokedFrom(trust, revoked, revokedSig, now));
	const any = keysFor(t, 'any', now), stableKeys = keysFor(t, 'stable', now);
	let parsed = null;
	try { parsed = JSON.parse(index?.toString('utf8') ?? 'null'); } catch { /* checked below */ }
	if (!parsed || typeof parsed !== 'object') parsed = null;
	if (channel === 'stable' && stable && stableSig && verifySig(stableKeys, stable, stableSig)) {
		const st = parseStatement(stable);
		if (!st) throw new Error('stable.json is signed but not readable: refusing it');
		if (expired(st, now)) throw new Error(`the stable release statement expired on ${st.expires}: no stable update until a new one is signed`);
		if (Date.parse(st.issued) > now + 864e5) throw new Error(`stable.json says it was issued ${st.issued}, in the future: refusing it (it would block every later one)`);
		if (minIssued && Date.parse(st.issued) < Date.parse(minIssued)) throw new Error(`stable.json was issued ${st.issued}, before one this install already took (${minIssued}): refusing an old statement`);
		const notes = parsed && !expired(parsed, now) && verifySig(any, index, indexSig, parsed.keyId || '') ? parsed : { channels: {}, releases: [] };
		return { index: notes, version: st.version, sha256: st.sha256, issued: st.issued, checksumKeys: stableKeys, via: 'stable.json' };
	}
	requireSigned(any, index, indexSig, 'the release list', parsed?.keyId || '');
	if (!parsed) throw new Error('the release list is not readable');
	if (expired(parsed, now)) throw new Error(`the release list expired on ${parsed.expires}: refusing it`);
	if (channel === 'edge') return { index: parsed, version: parsed.channels?.edge || null, sha256: null, issued: null, checksumKeys: any, via: 'index' };
	// stable without a stable statement: the index itself, when a stable key signed it (one key for both)
	if (verifySig(stableKeys, index, indexSig, parsed.keyId || '')) return { index: parsed, version: parsed.channels?.stable || null, sha256: null, issued: null, checksumKeys: stableKeys, via: 'index' };
	throw new Error(stableKeys.length ? 'the stable channel is not signed by a stable release key: refusing it' : 'this install trusts no stable release key (reinstall from a current release)');
}
