// The Vault page's routes (Ben, 2026-12-07: "a Vault page to manage everything from his phone"; docs/features/vault.md). The whole
// vault, not one chat: the secrets list, the Bitwarden link, every live grant, the audit. Nothing here ever holds a secret's value
// except POST /api/vault/put, where it is in that one request body and goes straight to the vault's `put`: it is never logged, stored,
// echoed or returned, and no error quotes it.
//   GET  /api/vault?name=&chat=      {available, error?, bw, secrets, grants, audit (newest 300), chats}
//   POST /api/vault/meta {name, policy?, sensitivity?, file_ok?, grant_hours?, label?, kind?}
//   POST /api/vault/delete {name}    removes a secret; for a Bitwarden-linked one only the link (the item stays in Bitwarden)
//   POST /api/vault/revoke {chat, name?}
//   GET  /api/vault/bw-search?q=     Bitwarden items (names, usernames, URLs, which fields exist; never a value)
//   POST /api/vault/link {name, item, field?, label?, kind?, policy?, replace?}
//   POST /api/vault/migrate {name}   a local secret becomes a Bitwarden item
//   POST /api/vault/put {name, value, label?, kind?, replace?}
//   POST /api/vault/report {name, outcome: accepted|rejected}  settle a generated password left pending (docs/research/2026-12-10-vault-generate-passwords.md)
//   POST /api/vault/rollback {name}  a generated website password: the previous one is current again (both stay in Bitwarden)
//   POST /api/vault/enroll-options {code}            the vault in a container (compose.vault.yaml) trusts a passkey only with the one-time
//   POST /api/vault/enroll {code, assertion}         code its host command printed, and a signature from that passkey
// Every one is refused on the control socket and for any request physically made on this machine (a chat's own curl must not manage
// the vault: the same rule as granting a secret, routes/vault.mjs; VAULT_LOCAL_APPROVE=1 lifts it for test instances only).
import { json, body, HttpError } from '../lib/http.mjs';
import { USER_NAME } from '../lib/site.mjs';
import { VAULT_LOCAL_APPROVE } from '../lib/config.mjs';
import { vaultCall, vaultChallenge, validName, VaultError, madeOnThisMachine, KINDS, faceOptions, assertionShape } from '../lib/vault.mjs';
import { secretBody } from '../lib/secrets.mjs';

const POLICIES = ['ask-each-use', 'ask-once-per-chat', 'allow', 'deny-agents'];
const SENS = ['normal', 'high'];
const FIELD_RE = /^(password|username|totp|notes|uri|field:[^\0\r\n]{1,80})$/;
const ITEM_RE = /^[A-Za-z0-9_-]{1,100}$/;
const CHAT_RE = /^[0-9a-f][0-9a-f-]{7,35}$/i;
export const isBootstrap = (name) => name === 'bitwarden' || String(name).startsWith('bitwarden/'); // the secrets that open Bitwarden itself: always local
const bad = (m) => new HttpError(400, m);
const text = (v, what, max) => { if (typeof v !== 'string' || v.length > max || /[\0\r\n]/.test(v)) throw bad(`${what}: text of at most ${max} characters, one line`); return v; };
const needName = (b) => { if (!validName(b.name)) throw bad('name: a vault secret name'); return b.name; };

const wrap = async (fn) => {
	try { return await fn(); } catch (e) {
		if (e instanceof VaultError) throw new HttpError(e.down ? 503 : e.code === 'not_found' ? 404 : e.code === 'exists' ? 409 : e.code === 'forbidden' ? 403 : e.code === 'bad_request' ? 400 : e.code === 'needs_approval' ? 401 : 502, e.message);
		if (e instanceof HttpError) throw e;
		if (e?.status) throw new HttpError(e.status, e.message); // secretBody's own refusals (they never quote the value)
		throw e;
	}
};

// Is this caller allowed to manage the vault at all? Never the control socket, never a request made on this machine.
function guard({ req, who }) {
	if (who?.ctl) throw new HttpError(403, 'not available on the control socket');
	if (madeOnThisMachine(req, who) && !VAULT_LOCAL_APPROVE) throw new HttpError(403, 'The Vault page works only from the build page, not from a request made on this machine.');
}
// The one door every route that changes the vault (or reads Bitwarden) goes through.
// Stage 2 (docs/features/vault.md): once the vault's `stage2.admin` is on it wants a passkey assertion (Face ID) signed over a challenge
// it issued for the EXACT request, for every admin change from build except a plain `put` of a new name and `revoke`. Build only
// forwards: each action is described by ONE builder (`build(b)` -> the vault request), used both to ask the vault for the challenge
// (POST /api/vault/options) and to send the action (with `assertion` added), so the two are the same object by construction. The vault
// does the verifying against its pinned keys; nothing here treats the assertion as valid. A refusal comes back as 401.
const GATED = (req) => ['meta', 'delete', 'link', 'migrate', 'sudo_protect', 'report', 'rollback'].includes(req.op) || (req.op === 'put' && req.replace === true); // bw_status / bw_search are never gated by the vault (read-only)
async function authorize(ctx) { guard(ctx); }
// `defs[action]`: build(b) -> { req, timeoutMs?, reply(r) } (throws HttpError for bad input and the bootstrap refusals)
const defs = {};
const withAssertion = (req, b) => {
	if (b.assertion === undefined || !GATED(req)) return req;
	const a = assertionShape(b.assertion);
	if (!a) throw new HttpError(401, 'That Face ID answer is not shaped like one.');
	return { ...req, assertion: a };
};
const mutate = (action) => async (ctx) => {
	await authorize(ctx);
	const b = await body(ctx.req), { req, timeoutMs, reply } = defs[action](b);
	return json(ctx.res, 200, await wrap(async () => reply(await vaultCall(withAssertion(req, b), timeoutMs ? { timeoutMs } : {}))));
};
// The page asks first: {action, ...the action's own body} -> {stage2: false} (send the action as it is) or {stage2: true, options} (WebAuthn
// get() options over the vault's challenge; run Face ID, then send the same body plus `assertion`)
async function options(ctx, auth) {
	await authorize(ctx);
	const b = await body(ctx.req);
	if (typeof b.action !== 'string' || !Object.hasOwn(defs, b.action) || b.action === 'revoke') throw bad('action: meta, delete, link, migrate, put, bw-search, sudo-protect, report or rollback');
	const { action, assertion, ...rest } = b;
	const { req } = defs[action](rest);
	if (!GATED(req)) return json(ctx.res, 200, { stage2: false });
	const c = await wrap(() => vaultChallenge(req));
	return json(ctx.res, 200, c.stage2 === true && c.challenge ? { stage2: true, options: faceOptions(auth, c.challenge, c.rp_id) } : { stage2: false });
}

defs.meta = (b) => {
	const name = needName(b), patch = {};
	if (b.policy != null) { if (!POLICIES.includes(b.policy)) throw bad(`policy: one of ${POLICIES.join(', ')}`); patch.policy = b.policy; }
	if (b.sensitivity != null) { if (!SENS.includes(b.sensitivity)) throw bad('sensitivity: normal or high'); patch.sensitivity = b.sensitivity; }
	if (b.file_ok != null) { if (typeof b.file_ok !== 'boolean') throw bad('file_ok: true or false'); patch.file_ok = b.file_ok; }
	if (b.grant_hours != null) { const n = Number(b.grant_hours); if (!(Number.isInteger(n) && n >= 1 && n <= 168)) throw bad('grant_hours: 1 to 168'); patch.grant_hours = n; }
	if (b.label != null) patch.label = text(b.label, 'label', 100).trim();
	if (b.kind != null) { if (!KINDS.includes(b.kind)) throw bad(`kind: one of ${KINDS.join(', ')}`); patch.kind = b.kind; }
	if (!Object.keys(patch).length) throw bad('nothing to change');
	// the secrets that open Bitwarden stay local with fixed rules: only the label may change
	if (isBootstrap(name) && Object.keys(patch).some((k) => k !== 'label')) throw new HttpError(409, 'This secret opens Bitwarden and stays local with fixed rules: only its label can change.');
	return { req: { op: 'meta', name, ...patch }, reply: (r) => ({ ok: true, secret: r.secret }) };
};
defs.delete = (b) => {
	const name = needName(b);
	if (isBootstrap(name)) throw new HttpError(409, 'This secret opens Bitwarden: removing it would lock the vault out of it.');
	return { req: { op: 'delete', name }, reply: (r) => ({ ok: true, unlinked: r.unlinked === true }) }; // true: a Bitwarden-linked secret, only the link went; the item is still in Bitwarden
};
// Ben's switch for Face ID sudo (2026-12-07: "let's make sudo protection optional"): off = sudo as before, on = chats' sudo asks Face ID
defs['sudo-protect'] = (b) => {
	if (typeof b.on !== 'boolean') throw bad('on: true or false');
	return { req: { op: 'sudo_protect', on: b.on }, reply: (r) => ({ ok: true, sudo: r.sudo === true }) };
};
defs.revoke = (b) => {
	if (typeof b.chat !== 'string' || !CHAT_RE.test(b.chat)) throw bad('chat: a chat id');
	if (b.name != null && !validName(b.name)) throw bad('name: a vault secret name');
	return { req: { op: 'revoke', chat: b.chat.slice(0, 8), ...(b.name ? { name: b.name } : {}) }, reply: (r) => ({ ok: true, revoked: r.revoked ?? 0 }) };
};
defs['bw-search'] = (b) => {
	const q = String(b.q ?? '').trim();
	if (!q || q.length > 100) throw bad('q: what to look for, at most 100 characters');
	return { req: { op: 'bw_search', query: q }, timeoutMs: 20_000, reply: (r) => ({ items: (r.items || []).slice(0, 50).map((i) => ({ id: i.id, name: i.name, type: i.type, username: i.username || '', uris: (i.uris || []).slice(0, 5), has: i.has || [] })) }) };
};
defs.link = (b) => {
	const name = needName(b);
	if (isBootstrap(name)) throw new HttpError(409, 'Names under bitwarden/ are the secrets that open Bitwarden and stay local.');
	if (typeof b.item !== 'string' || !ITEM_RE.test(b.item)) throw bad('item: a Bitwarden item id');
	const field = b.field == null ? 'password' : b.field;
	if (typeof field !== 'string' || !FIELD_RE.test(field)) throw bad('field: password, username, totp, notes, uri or field:NAME');
	const req = { op: 'link', name, item: b.item, field };
	if (b.label != null) req.label = text(b.label, 'label', 100).trim();
	if (b.kind != null) { if (!KINDS.includes(b.kind)) throw bad(`kind: one of ${KINDS.join(', ')}`); req.kind = b.kind; }
	if (b.policy != null) { if (!POLICIES.includes(b.policy)) throw bad(`policy: one of ${POLICIES.join(', ')}`); req.policy = b.policy; }
	if (b.replace != null) req.replace = b.replace === true;
	return { req, timeoutMs: 30_000, reply: () => ({ ok: true }) };
};
defs.migrate = (b) => {
	const name = needName(b);
	if (isBootstrap(name)) throw new HttpError(409, 'This secret opens Bitwarden, so it stays local.');
	return { req: { op: 'migrate', name }, timeoutMs: 60_000, reply: () => ({ ok: true }) };
};
// Add or replace a secret from the page. The value is read from this one request and handed to the vault; it is not logged,
// stored, echoed or returned, and an error never quotes it (secretBody's messages and the vault's say nothing about a value).
defs.put = (b) => {
	const name = needName(b);
	if (typeof b.value !== 'string') throw bad('value: the secret, as text');
	// label and kind only when given: replacing an existing secret by name must not reset them (review 2026-12-07)
	if (b.kind != null && !KINDS.includes(b.kind)) throw bad(`kind: one of ${KINDS.join(', ')}`);
	const value = secretBody(b.value, { multiline: b.kind === 'private-key' || (b.kind == null && b.replace === true && typeof b.value === 'string' && b.value.trim().includes('\n')) }); // replace-by-name keeps the kind: a pasted PEM stays several lines
	const label = b.label == null ? '' : text(b.label, 'label', 100).trim();
	const req = { op: 'put', name, value, ...(b.kind != null ? { kind: b.kind } : b.replace === true ? {} : { kind: 'other' }), ...(label ? { label } : b.replace === true ? {} : { label: name }) };
	if (isBootstrap(name)) req.store = 'local'; // the secrets that open Bitwarden cannot live in it
	if (b.replace === true) req.replace = true;
	return { req, timeoutMs: 30_000, reply: (r) => ({ ok: true, name: r.name || name, replaced: r.replaced === true }) };
};

// Generated website passwords (vault_generate): Ben settles one a chat left pending, or goes back to the previous password. Neither shows
// or takes a value; the vault moves them between the Bitwarden item's password and its hidden fields.
const SITE_NAME = /^sites\/[^/]+\/[^/]+$/;
defs.report = (b) => {
	const name = needName(b);
	if (!SITE_NAME.test(name)) throw bad('name: a generated website password (sites/<host>/<account>)');
	if (!['accepted', 'rejected'].includes(b.outcome)) throw bad('outcome: accepted or rejected');
	return { req: { op: 'report', name, outcome: b.outcome, reason: `settled by ${USER_NAME} on the Vault page` }, timeoutMs: 60_000, reply: (r) => ({ ok: true, state: r.state || null }) };
};
defs.rollback = (b) => {
	const name = needName(b);
	if (!SITE_NAME.test(name)) throw bad('name: a generated website password (sites/<host>/<account>)');
	return { req: { op: 'rollback', name }, timeoutMs: 60_000, reply: () => ({ ok: true }) };
};

const ENROLL_CODE = /^[A-Za-z0-9 -]{6,20}$/;
const enrolCode = (b) => { if (typeof b.code !== 'string' || !ENROLL_CODE.test(b.code)) throw bad('code: the one the vault printed'); return b.code; };
async function enrollOptions(ctx, auth) {
	await authorize(ctx);
	const code = enrolCode(await body(ctx.req));
	if (!auth?.data?.passkeys?.length) throw new HttpError(409, 'Register a passkey on this install first (App Settings), then trust it here.');
	const c = await wrap(() => vaultCall({ op: 'enroll_challenge', code }));
	return json(ctx.res, 200, { options: faceOptions(auth, c.challenge, c.rp_id) });
}
// the public key goes from this server's own record of the passkey; the vault checks the signature against it, so a record
// that is not the device's own fails there
async function enroll(ctx, auth) {
	await authorize(ctx);
	const b = await body(ctx.req), code = enrolCode(b), a = assertionShape(b.assertion);
	if (!a) throw new HttpError(401, 'Trusting a device needs Face ID.');
	const k = (auth?.data?.passkeys || []).find((x) => x.id === a.id);
	if (!k) throw new HttpError(404, 'That passkey is not registered here.');
	const r = await wrap(() => vaultCall({ op: 'enroll', code, assertion: a, passkey: { id: k.id, publicKey: k.publicKey, name: k.deviceName } }));
	return json(ctx.res, 200, { ok: true, trusted: r.trusted });
}

export function vaultPageRoutes({ chat, store, auth }) {
	// 8-character chat ids in the vault -> the full id and the chat's title, for the links and names on the page
	const chatsFor = (ids) => {
		const out = {}, want = new Set(ids.filter(Boolean));
		if (!want.size) return out;
		const known = new Set([...Object.keys(store?.data?.sessions || {}), ...(chat?.views?.keys() || [])]);
		for (const id of known) { const k = id.slice(0, 8); if (want.has(k) && !out[k]) out[k] = { id, title: store?.session?.(id)?.title || '' }; }
		return out;
	};
	return [
		['GET', '/api/vault', async (ctx) => {
			guard(ctx);
			const q = ctx.url.searchParams, name = q.get('name') || undefined, chatQ = q.get('chat') || undefined;
			if (name && !validName(name)) throw bad('name: a vault secret name');
			if (chatQ && !CHAT_RE.test(chatQ)) throw bad('chat: a chat id');
			try {
				// a vault without the Bitwarden ops (older daemon) answers bad_request: shown as a status line, not a failed page.
				// bw_status runs alongside the rest, so a slow Bitwarden never delays the page by more than its own wait.
				const bwP = vaultCall({ op: 'bw_status' }, { timeoutMs: 8_000 }).then((r) => ({ ready: r.ready === true, status: r.status || 'unknown', serverUrl: r.serverUrl || '', userEmail: r.userEmail || '', synced: r.lastSync ?? null }), (e) => ({ ready: false, status: e.code === 'timeout' ? 'slow' : 'error', error: e.message }));
				const s2P = vaultCall({ op: 'stage2_status' }).then((r) => ({ ...(r.stage2 || {}), passkeys: r.passkeys_pinned === true, ...(r.container ? { container: true, tap: r.tap === true } : {}) }), () => null); // older daemon: no switches shown
				const [secrets, grants, audit] = await Promise.all([
					vaultCall({ op: 'list' }).then((r) => r.secrets || []),
					vaultCall({ op: 'grants' }).then((r) => r.grants || []),
					vaultCall({ op: 'audit', limit: 300, ...(name ? { name } : {}), ...(chatQ ? { chat: chatQ.slice(0, 8) } : {}) }).then((r) => r.rows || []),
				]);
				const bw = await bwP, stage2 = await s2P;
				return json(ctx.res, 200, { available: true, bw, stage2, secrets, grants, audit, chats: chatsFor([...grants.map((g) => g.chat), ...audit.map((r) => r.chat)]) });
			} catch (e) {
				if (e instanceof VaultError) return json(ctx.res, 200, { available: false, error: e.message, bw: null, secrets: [], grants: [], audit: [], chats: {} });
				throw e;
			}
		}],

		['POST', '/api/vault/options', (ctx) => options(ctx, auth)],
		['POST', '/api/vault/enroll-options', (ctx) => enrollOptions(ctx, auth)],
		['POST', '/api/vault/enroll', (ctx) => enroll(ctx, auth)],
		['POST', '/api/vault/meta', mutate('meta')],
		['POST', '/api/vault/delete', mutate('delete')],
		['POST', '/api/vault/revoke', mutate('revoke')],
		// a search is a read, but it exposes Ben's Bitwarden item names: same door, same refusals (never Face ID gated: the vault exempts bw_status/bw_search)
		['GET', '/api/vault/bw-search', async (ctx) => { await authorize(ctx); return json(ctx.res, 200, await wrap(async () => { const { req, timeoutMs, reply } = defs['bw-search']({ q: ctx.url.searchParams.get('q') }); return reply(await vaultCall(req, { timeoutMs })); })); }],
		['POST', '/api/vault/bw-search', mutate('bw-search')],
		['POST', '/api/vault/link', mutate('link')],
		['POST', '/api/vault/migrate', mutate('migrate')],
		['POST', '/api/vault/sudo-protect', mutate('sudo-protect')],
		['POST', '/api/vault/put', mutate('put')],
		['POST', '/api/vault/report', mutate('report')],
		['POST', '/api/vault/rollback', mutate('rollback')],
	].map((r) => (r.length < 4 ? [...r, { ctl: 'never' }] : r));
}
