// The Desktop page's Remote computers sheet (lib/remoteconnect.mjs; Ben, 2026-12-02: "can we think about managing rdp creds and vnc
// creds from the build ui", then "yes build this"). Every route is refused on the control socket (ctl: 'never'): no chat or local
// script can set a password, test a login or open a session through them; chats use the remote_connect tool. A password goes from the
// sheet in ONE request to the vault (remote/<host>, lib/remote-vault.mjs) or, for an older host, writeSecret() (new mode-600 file): no route
// ever answers with it, and neither errors nor logs quote it. Test and Connect on a vault login are uses of it for SHEET_CHAT, approved by
// Ben's tap, and the vault's grant to SHEET_CHAT is revoked again after each one. A request made on this machine (a chat's curl, also one
// that comes back through the Pi with this machine's address forwarded) never counts as his tap, and may not replace a vault login
// (the vault trusts form: true without Face ID, as for a vault secret form: routes/vault.mjs vaultReplaceRefusal).
import { json, body, HttpError } from '../lib/http.mjs';
import { NAME_RE } from '../lib/remoteconnect.mjs';
import { secretBody } from '../lib/secrets.mjs';
import { SHEET_CHAT } from '../lib/remote-vault.mjs';
import { madeOnThisMachine } from '../lib/vault.mjs';
import { VAULT_LOCAL_APPROVE } from '../lib/config.mjs';

export function remoteRoutes({ remotes, chat, UUID }) {
	const where = { name: NAME_RE };
	const wrap = (fn) => async (ctx) => { try { return await fn(ctx); } catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.status ? e.message : `Something broke: ${e.code || 'error'}`); } };
	const here = (req, who) => madeOnThisMachine(req, who) && !VAULT_LOCAL_APPROVE; // also through the Pi with this machine's address forwarded (lib/vault.mjs)
	const tap = (req, who) => ({ chat: SHEET_CHAT, approved: !here(req, who), once: true, reason: 'Ben in the Remote computers sheet' });
	// a vault login's password is replaced only from Ben's page (see above); a file login keeps its old rule
	// edit: any change to a vault host (address, user, …: a chat holding a grant could otherwise send the login elsewhere) or a new one
	const mayReplace = async (name, req, who, { edit = false } = {}) => { if (!here(req, who)) return; await remotes.load(); const h = remotes.hosts.get(String(name || '').trim().toLowerCase()); if (h?.vault || (!h && remotes.vault)) throw new HttpError(403, `A computer whose login is in the vault is ${edit ? 'added or changed' : 'given a new password'} only from the build page, not from a request made on this machine.`); };
	const ping = (sid) => { const v = sid && chat.views.get(sid); if (v) v.pushStatus(); };
	return [
		['GET', '/api/remote', wrap(async ({ res }) => json(res, 200, { ok: !remotes.off, hosts: await remotes.list() })), { ctl: 'never' }],
		// add or change a host; with password, its login file is written too (write-only)
		['POST', '/api/remote', wrap(async ({ req, res, who }) => {
			const b = await body(req);
			await mayReplace(b.name, req, who, { edit: true });
			if (b.password != null && typeof b.password !== 'string') throw new HttpError(400, 'password: text');
			if (b.password) secretBody(b.password); // a password that would be refused fails before the host is saved (review: no half-done add)
			let h = await remotes.upsert({ name: b.name, address: b.address, protocol: b.protocol, port: b.port, user: b.user, domain: b.domain, via: b.via, cred: b.cred || undefined }, { by: 'user' });
			if (b.password) h = await remotes.setPassword(h.name, b.password);
			return json(res, 200, { host: h, hosts: await remotes.list() });
		}), { ctl: 'never' }],
		['POST', '/api/remote/:name/password', wrap(async ({ req, res, params, who }) => {
			const b = await body(req);
			await mayReplace(params.name, req, who);
			if (typeof b.password !== 'string' || !b.password) throw new HttpError(400, 'password: the new password, as text');
			return json(res, 200, { host: await remotes.setPassword(params.name, b.password) });
		}), { where, ctl: 'never' }],
		['POST', '/api/remote/:name/test', wrap(async ({ req, res, params, who }) => json(res, 200, await remotes.test(params.name, { use: tap(req, who) }))), { where, ctl: 'never' }],
		// Ben opens a session himself; with a chat id, the desktop belongs to that chat (docked beside it)
		['POST', '/api/remote/:name/connect', wrap(async ({ req, res, params, who }) => {
			const b = await body(req);
			const session = UUID.test(b.session || '') ? b.session : null;
			const r = await remotes.connect({ host: params.name, width: b.width, height: b.height, ...(b.rdp ? { skipTunnel: true } : {}) }, { session, by: 'user', use: tap(req, who) });
			ping(session);
			return json(res, 200, r);
		}), { where, ctl: 'never' }],
		['DELETE', '/api/remote/:name', wrap(async ({ req, res, url, params, who }) => {
			const forget = url.searchParams.get('forget') === '1';
			if (forget) await mayReplace(params.name, req, who, { edit: true }); // deleting a vault login: from Ben's page only
			return json(res, 200, { ...(await remotes.remove(params.name, { forget })), hosts: await remotes.list() });
		}), { where, ctl: 'never' }]
	];
}
