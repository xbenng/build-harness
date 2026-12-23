// /api/sessions/:id/vault… : this chat's Secrets panel (lib/vault.mjs; the daemon is workspace/build-vault). Ben's page only (never the
// control socket: a chat must not grant itself a secret). Nothing here ever holds a value.
//   GET  …/vault                  -> {available, error?, grants (this chat's), audit (newest 100), secrets (the vault's list: metadata only)}
//   POST …/vault/grant {name, hours?}   let this chat use a secret without asking (default the secret's own grant_hours, at most a week)
//   POST …/vault/revoke {name?}         take one grant back, or all of this chat's
//   POST …/vault/approve-options {reqId}  stage 2: WebAuthn get() options for a pending vault card or sudo card, with the VAULT's challenge
//   POST …/vault/grant-options {name, hours?}  the same for the grant above (the vault gates `grant` once stage 2 admin is on)
// Stage 2 (docs/features/vault.md): an approval is a passkey assertion over a challenge the vault issued; build forwards it and never
// treats its own verification as enough. vaultApproval() is what /respond runs for a vault or sudo card.
import { VAULT_LOCAL_APPROVE } from '../lib/config.mjs';
import { vaultGrants, vaultAudit, vaultList, vaultRevoke, validName, VaultError, madeOnThisMachine, vaultCheck, vaultCall, vaultChallenge, vaultSudoPending, vaultSudoAnswer, faceOptions, assertionShape } from '../lib/vault.mjs';

const vaultStatus = (e) => (e.down ? 503 : e.code === 'not_found' ? 404 : e.code === 'forbidden' ? 403 : e.code === 'bad_request' ? 400 : e.code === 'needs_approval' ? 401 : 502);
const thisMachine = (req, who) => madeOnThisMachine(req, who) && !VAULT_LOCAL_APPROVE; // the Pi's forwarded address counts too (lib/vault.mjs)

// What /respond does for a vault or sudo card (called with `pending.vault`). Throws an HttpError to refuse; returns when /respond may go on
// to answer the card. Nothing approves without a fresh assertion once the card is a stage 2 one, and an approval is never taken from a
// request made on this machine (it could be the asking chat's own curl).
export async function vaultApproval({ req, who, v, b, pending, HttpError }) {
	const allow = b.decision === 'allow';
	if (allow && thisMachine(req, who)) throw new HttpError(403, 'A secret request is approved only from the build page, not from a request made on this machine.');
	if (pending.sudo) {
		// a sudo card: Approve = Face ID over the request's challenge, answered to the vault now; Deny tells the vault to refuse
		if (!allow) { try { await vaultSudoAnswer(pending.sudo.id, { deny: true }); } catch (e) { if (!(e instanceof VaultError) || e.code !== 'not_found') throw e instanceof VaultError ? new HttpError(vaultStatus(e), e.message) : e; } return; }
		const a = assertionShape(b.assertion);
		if (!a) throw new HttpError(401, 'Approving this needs Face ID.');
		let r;
		try { r = await vaultSudoAnswer(pending.sudo.id, { assertion: a }); } catch (e) { if (e instanceof VaultError) { if (e.code === 'not_found') { pending.cancel?.(); throw new HttpError(410, 'That sudo request is no longer waiting.'); } throw new HttpError(vaultStatus(e), e.message); } throw e; }
		if (r.answered !== 'approved') { if (r.challenge) pending.sudo.challenge = { challenge: r.challenge, rp_id: r.rp_id }; /* the vault hands out a fresh challenge: the card stays open and Approve can be tried again */ throw new HttpError(401, `The vault did not accept that Face ID check${r.error ? `: ${String(r.error).slice(0, 200)}` : ''}. ${r.challenge ? 'Tap Approve to try Face ID again' : 'Deny this one and run the command again'}.`); }
		return;
	}
	if (!pending.stage2 || !allow) return;
	const a = assertionShape(b.assertion);
	if (!a) throw new HttpError(401, 'Approving this needs Face ID.');
	const live = v.live;
	if (!live || !pending.toolUseId) throw new HttpError(410, 'That request is no longer waiting.');
	(live.vaultAssertions ||= new Map()).set(pending.toolUseId, a); // the tool handler sends it to the vault as `assertion` (lib/vaulttools.mjs)
	while (live.vaultAssertions.size > 50) live.vaultAssertions.delete(live.vaultAssertions.keys().next().value);
}

// WebAuthn options for the card's own challenge. A vault card gets a FRESH challenge from the vault (they live two minutes; a card may sit
// longer) for the very request the hook asked about; a sudo card's challenge is the request's.
async function approveOptions({ v, b, auth, HttpError }) {
	const pending = v.live?.pending.get(String(b.reqId));
	if (!pending?.vault || !pending.stage2) throw new HttpError(404, 'No Face ID approval is waiting for that card.');
	try {
		if (pending.sudo) {
			const r = pending.sudo.challenge ? { ...pending.sudo.challenge } : (await vaultSudoPending()).find((x) => x.id === pending.sudo.id);
			if (!r?.challenge) throw new HttpError(410, 'That sudo request is no longer waiting.');
			return faceOptions(auth, r.challenge, r.rp_id || (await vaultSudoPending().catch(() => [])).find((x) => x.id === pending.sudo.id)?.rp_id);
		}
		const want = v.live.vaultReqs?.get(pending.toolUseId);
		if (!want) throw new HttpError(410, 'That request is no longer waiting.');
		const c = await vaultCheck(want.name, want.mode, { id: v.id, title: '' }, want.req);
		if (!c.challenge || c.stage2 !== true) throw new HttpError(409, 'The vault no longer asks for Face ID on this one (its policy changed). Deny it and ask Claude to try again.');
		return faceOptions(auth, c.challenge, c.rp_id);
	} catch (e) { if (e instanceof VaultError) throw new HttpError(vaultStatus(e), e.message); throw e; }
}

const wrap = async (fn, HttpError) => { try { return await fn(); } catch (e) { if (e instanceof VaultError) throw new HttpError(vaultStatus(e), e.message); throw e; } };
// the vault's `grant` request for this chat (the same object is what the challenge is made for and what is sent)
function grantReq(b, id8, HttpError) {
	if (!validName(b.name)) throw new HttpError(400, 'name: a vault secret name');
	const hours = b.hours == null ? undefined : Number(b.hours);
	if (hours !== undefined && !(hours >= 1 && hours <= 168)) throw new HttpError(400, 'hours: 1 to 168');
	return { op: 'grant', chat: id8, name: b.name, ...(hours ? { hours } : {}) };
}
export async function vaultRoute({ req, res, seg, M, who, v, body, json, HttpError, auth }) {
	if (seg[3] !== 'vault') return false;
	if (who?.ctl) throw new HttpError(403, 'not available on the control socket');
	const id8 = v.id.slice(0, 8), act = seg[4];
	if (!act && M === 'GET') {
		try {
			const [grants, audit, secrets] = await Promise.all([vaultGrants(id8), vaultAudit(id8, 100), vaultList()]);
			return json(res, 200, { available: true, grants, audit, secrets }), true;
		} catch (e) {
			if (e instanceof VaultError) return json(res, 200, { available: false, error: e.message, grants: [], audit: [], secrets: [] }), true;
			throw e;
		}
	}
	if (act === 'grant' && M === 'POST') {
		// a request made on this machine (not through the Pi from Ben's page) could be a chat's own curl granting itself (review 2026-12-06)
		if (thisMachine(req, who)) throw new HttpError(403, 'Granting a secret works only from the build page, not from a request made on this machine.');
		const b = await body(req);
		const g = grantReq(b, id8, HttpError);
		// stage 2 admin: the vault wants a signature over exactly this request; build forwards it unchanged
		if (b.assertion !== undefined) { const a = assertionShape(b.assertion); if (!a) throw new HttpError(401, 'That Face ID answer is not shaped like one.'); g.assertion = a; }
		const r = await wrap(() => vaultCall(g), HttpError);
		return json(res, 200, { ok: true, until: r.until }), true;
	}
	if (act === 'grant-options' && M === 'POST') {
		if (thisMachine(req, who)) throw new HttpError(403, 'Granting a secret works only from the build page, not from a request made on this machine.');
		const g = grantReq(await body(req), id8, HttpError);
		const c = await wrap(() => vaultChallenge(g), HttpError);
		return json(res, 200, c.stage2 === true && c.challenge ? { stage2: true, options: faceOptions(auth, c.challenge, c.rp_id) } : { stage2: false }), true;
	}
	if (act === 'approve-options' && M === 'POST') {
		if (thisMachine(req, who)) throw new HttpError(403, 'Approving works only from the build page, not from a request made on this machine.');
		return json(res, 200, await approveOptions({ v, b: await body(req), auth, HttpError })), true;
	}
	if (act === 'revoke' && M === 'POST') {
		const b = await body(req);
		if (b.name != null && !validName(b.name)) throw new HttpError(400, 'name: a vault secret name');
		const r = await wrap(() => vaultRevoke(id8, b.name || undefined), HttpError);
		return json(res, 200, { ok: true, revoked: r.revoked ?? 0 }), true;
	}
	throw new HttpError(405, 'method not allowed');
}

// A vault secret form that REPLACES a secret is exempt from Face ID (vault-secrets sends form: true and the vault trusts it), so
// saving it must come from Ben's page, never from a request made on this machine: a chat could POST its own form's value with
// curl (stage 2 review, 2026-12-07). Answers the refusal text, or null. Cancelling is always allowed.
export function vaultReplaceRefusal(form, b, who, req) {
	const replacing = form?.replace === true || (Array.isArray(form?.fields) && form.fields.some((f) => f?.vault && f.replace)); // a multi-field form marks replace per field
	if (!form?.vault || !replacing || b?.cancel === true) return null;
	if (!thisMachine(req, who)) return null;
	return 'A form that replaces a vault secret is saved only from the build page, not from a request made on this machine.';
}
