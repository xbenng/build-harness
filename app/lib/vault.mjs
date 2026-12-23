// Client for the secrets vault (Ben, 2026-12-06: "a more comprehensive secrets management tool with permissions controls and
// prompts"). The daemon is a separate project (workspace/build-vault, system user build-vault, PROTOCOL.md is the contract): it
// holds the secrets encrypted and listens on VAULT_SOCKET. One JSON request per connection, one JSON line back. build is the
// vault's `build` identity (the vault reads it off the socket's peer credentials); a request may carry `for: {chat, title}` to
// act for a chat. Values travel only in `put` (in): no response, error or audit row ever holds one, and neither does anything here.
import os from 'node:os';
import net from 'node:net';
import { VAULT_SOCKET } from './config.mjs';

let SOCK = VAULT_SOCKET;
export const setVaultSocket = (p) => { SOCK = p || VAULT_SOCKET; }; // tests
export const vaultSocket = () => SOCK;

export const NOT_RUNNING = 'the vault is not running on this machine';
export class VaultError extends Error {
	constructor(message, code = 'failed', { down = false } = {}) { super(message); this.name = 'VaultError'; this.code = code; this.down = down; }
}
const MAX_REPLY = 4 * 1024 * 1024; // a run's two 256 KiB streams plus JSON escaping fit well inside

// One request. `timeoutMs` covers connect to reply (a `run` gets its own time limit + 10 s). Resolves with the reply when ok;
// rejects with a VaultError (code from the vault, or 'unavailable' when it is not there, 'timeout' when it never answered).
export function vaultCall(req, { timeoutMs = 5000, socket = SOCK, signal = null } = {}) {
	return new Promise((resolve, reject) => {
		let done = false, buf = '';
		const sock = net.createConnection(socket);
		const end = (fn, v) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); fn(v); };
		const timer = setTimeout(() => end(reject, new VaultError(`the vault did not answer within ${Math.round(timeoutMs / 1000)} s`, 'timeout')), timeoutMs);
		// Stop: drop the connection (the vault may still finish a run it already started)
		if (signal) { if (signal.aborted) queueMicrotask(() => end(reject, new VaultError('stopped', 'aborted'))); else signal.addEventListener('abort', () => end(reject, new VaultError('stopped', 'aborted')), { once: true }); }
		sock.setEncoding('utf8');
		sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'));
		sock.on('data', (d) => {
			buf += d;
			if (buf.length > MAX_REPLY) return end(reject, new VaultError('the vault sent an oversized reply', 'failed'));
			const i = buf.indexOf('\n');
			if (i < 0) return;
			let r; try { r = JSON.parse(buf.slice(0, i)); } catch { return end(reject, new VaultError('the vault sent something that is not JSON', 'failed')); }
			if (r?.ok === true) end(resolve, r);
			else end(reject, new VaultError(String(r?.error || 'the vault refused'), String(r?.code || 'failed')));
		});
		sock.on('end', () => { if (!done && buf.trim()) { try { const r = JSON.parse(buf); return r?.ok === true ? end(resolve, r) : end(reject, new VaultError(String(r?.error || 'the vault refused'), String(r?.code || 'failed'))); } catch {} } end(reject, new VaultError('the vault closed the connection without an answer', 'failed')); });
		sock.on('error', (e) => end(reject, ['ENOENT', 'ECONNREFUSED', 'EACCES', 'EPERM', 'ENOTSOCK'].includes(e.code) ? new VaultError(e.code === 'EACCES' || e.code === 'EPERM' ? `${NOT_RUNNING} (the socket ${socket} refuses this user)` : NOT_RUNNING, 'unavailable', { down: true }) : new VaultError(`the vault socket failed (${e.code || e.message})`, 'unavailable', { down: true })));
	});
}

export const forChat = (v) => ({ chat: v.id, title: String(v.title || '').slice(0, 120) });
export const vaultList = () => vaultCall({ op: 'list' }).then((r) => r.secrets || []);
// `fields` = the mode's request fields exactly as `use` will send them ({run: {...}} / {type: {...}} / {file: {...}}): the vault binds
// its Face ID challenge to them (stage 2), so a check without them would get a challenge no `use` could satisfy
export const vaultCheck = (name, mode, v, fields = {}) => vaultCall({ op: 'check', name, mode, ...fields, for: forChat(v) });
// run gets its own limit plus 10 s; everything else 5 s
export const vaultUse = (req, v, { timeoutS = 0, signal = null } = {}) => vaultCall({ op: 'use', ...req, for: forChat(v) }, { timeoutMs: req.mode === 'run' ? (timeoutS + 10) * 1000 : 15_000, signal });
export const vaultGrants = (chat) => vaultCall({ op: 'grants', chat }).then((r) => r.grants || []);
export const vaultGrant = (chat, name, hours) => vaultCall({ op: 'grant', chat, name, ...(hours ? { hours } : {}) });
export const vaultRevoke = (chat, name) => vaultCall({ op: 'revoke', chat, ...(name ? { name } : {}) });
export const vaultAudit = (chat, limit = 100) => vaultCall({ op: 'audit', chat, limit }).then((r) => r.rows || []);
export const vaultPut = (p) => vaultCall({ op: 'put', ...p });
// Stage 2 (PROTOCOL.md, "Face ID signatures checked by the vault"): sudo requests waiting for Ben, and the challenge of an admin change
export const vaultSudoPending = () => vaultCall({ op: 'sudo_pending' }, { timeoutMs: 4000 }).then((r) => (Array.isArray(r.requests) ? r.requests : []));
export const vaultSudoAnswer = (id, { assertion, deny } = {}) => vaultCall({ op: 'sudo_answer', id, ...(deny ? { deny: true } : { assertion }) });
export const vaultChallenge = (action) => vaultCall({ op: 'challenge', action });

// WebAuthn get() options for a challenge the VAULT issued (build's own loginOptions would make its own challenge, which the vault
// would never accept): the registered passkeys, user verification required, the vault's RP id. Pass them to startAuthentication.
export const faceOptions = (auth, challenge, rpId) => ({ challenge: String(challenge), rpId: String(rpId), allowCredentials: (auth?.data?.passkeys || []).map((k) => ({ id: k.id, type: 'public-key', transports: k.transports })), userVerification: 'required', timeout: 120_000 });
// A cheap sanity check of an assertion's shape before it is stored or forwarded (the vault does the real verification against its pinned
// keys; build's own check is never enough). Returns the assertion unchanged, or null.
export function assertionShape(a) {
	if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.id !== 'string' || !a.id || a.id.length > 512) return null;
	const r = a.response;
	if (!r || typeof r !== 'object') return null;
	for (const k of ['clientDataJSON', 'authenticatorData', 'signature']) if (typeof r[k] !== 'string' || !r[k] || r[k].length > 4096 || !/^[A-Za-z0-9_-]+={0,2}$/.test(r[k])) return null;
	return a;
}

export const NAME_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/;
export const validName = (n) => typeof n === 'string' && n.length <= 100 && NAME_RE.test(n) && !n.split('/').includes('..');

// what a value looks like, from the form's label (the vault stores a kind per secret; the policy defaults follow it)
export function kindFromLabel(label, { card = false, multiline = false } = {}) {
	if (card) return 'card';
	const w = String(label || '').toLowerCase();
	if (/\b(bank|routing|account number|iban)\b/.test(w)) return 'bank';
	if (/pass(word|wd|phrase)?\b/.test(w)) return 'password';
	if (/private key|ssh key|pem|\.key\b/.test(w) || (multiline && /\bkey\b/.test(w))) return 'private-key';
	if (/api[ _-]?key|secret key|\bkey\b/.test(w)) return 'api-key';
	if (/token|bearer|pat\b/.test(w)) return 'token';
	return 'other';
}
export const vaultDelete = (name) => vaultCall({ op: 'delete', name });
export const KINDS = ['api-key', 'token', 'password', 'private-key', 'card', 'bank', 'env', 'other'];

// Was this HTTP request physically made on this machine? The socket's peer address, whatever X-Forwarded-For or Origin say
// (a chat's curl can set those). Used to refuse approving a vault card or granting a secret from here (review 2026-12-06).
export function fromThisMachine(req) { return ownAddress(req?.socket?.remoteAddress); }
// Is this address one of this machine's own (loopback or an interface's)? Also for X-Forwarded-For: a chat that curls build's public name
// comes back through the Pi with this machine's LAN address as the forwarded one (private issue #41 review)
export function ownAddress(ip) {
	const a = String(ip || '').replace(/^::ffff:/, '');
	if (!a) return false;
	if (a === '::1' || a.startsWith('127.')) return true;
	return Object.values(os.networkInterfaces()).flat().some((n) => n && n.address === a);
}

// A request made on this machine, however it came: a process on the box (`who.local`), a socket peer that is one of this machine's own
// addresses, or back through the front proxy with one of them as the forwarded address (`who.ip`, the last X-Forwarded-For hop the proxy
// set: a chat that curls build's public name with a sign-in cookie arrives with this machine's LAN address, which ALLOW_IPS lets in;
// private issue #41). Every refusal of "a request made on this machine" asks this one: vault card and sudo approvals, grants, replacing
// vault forms, the Vault page.
export const madeOnThisMachine = (req, who) => Boolean(who?.local || fromThisMachine(req) || ownAddress(who?.ip));
