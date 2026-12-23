// The sign-in gate's pass (Ben, 2026-12-05: build open outside LAN/VPN behind the Google login, "gate header" chosen).
// The Pi's Caddy adds `X-Build-Gate: <secret>` only on its route that has already checked the Google sign-in; the Siri Shortcut
// route (no sign-in) strips it. caller() in server.mjs lets an X-Forwarded-For that is not on ALLOW_IPS in only when the header
// carries the secret, so if the Pi ever lost its login rule, build would still refuse outside addresses.
// The secret comes from PROXY_GATE_SECRET (the unit's EnvironmentFile); lib/config.mjs builds PROXY_GATE from it and takes it out of process.env at load,
// so no chat, shell or job build starts ever inherits it. Unset or shorter than 32 characters = no gate: ALLOW_IPS alone, as before.
import { createHash, timingSafeEqual } from 'node:crypto';

export const GATE_HEADER = 'x-build-gate';
const digest = (s) => createHash('sha256').update(String(s)).digest();

// makeGate(secret) -> (req) => true when the request carries the pass. It always removes the header from the request, so nothing a
// route proxies or logs ever sees it. No usable secret = always false (ALLOW_IPS alone decides).
export function makeGate(secret) {
	const want = typeof secret === 'string' && secret.trim().length >= 32 ? digest(secret.trim()) : null;
	const gate = (req) => {
		const value = req.headers[GATE_HEADER]; delete req.headers[GATE_HEADER];
		return Boolean(want) && typeof value === 'string' && value.length > 0 && timingSafeEqual(digest(value.trim()), want);
	};
	gate.on = Boolean(want);
	return gate;
}

// Who signed in (audit #40, 2026-12-22). The Pi's build policy injects `X-Build-User: <email>` from the Google login (and strips any
// copy a client sent); build believes it ONLY on a request that also carries the gate pass above, i.e. only from the Pi's signed-in
// route. caller() in server.mjs takes it off every request it judges, before any early return; nothing else reads it, so on the other
// listeners (control socket, TCP door, remote listener) it is inert.
export const USER_HEADER = 'x-build-user';
const EMAIL = /^[^@,;<>"()\\]{1,128}@[a-z0-9.-]{1,253}$/, PRINTABLE = /^[\x21-\x7e]+$/; // plain ASCII only: nothing that could split or dress up a log line
// takeUser(req) removes the header now and returns (pass) => null without the pass (a client's claim: ignored), else the email, or
// false when the pass came with no usable email (missing, two copies joined by a comma, not an address)
export function takeUser(req) {
	const v = req.headers[USER_HEADER]; delete req.headers[USER_HEADER];
	return (pass) => {
		if (pass !== true) return null;
		const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
		return EMAIL.test(e) && PRINTABLE.test(e) ? e : false;
	};
}
// signedIn(base, user, owners): the caller object with the email on it. With an owner list, a signed-in request (the pass came) must
// name an owner: another email, or none at all, is refused. Without the pass (user null) the address rules alone decide, as before.
export function signedIn(base, user, owners = []) {
	if (user === null || user === undefined) return base;
	const named = user ? { user } : {};
	if (base.ok && owners.length && !(user && owners.includes(user))) return { ...base, ...named, ok: false, notOwner: true };
	return { ...base, ...named };
}
export const notOwnerMsg = (who) => who.user ? `Signed in as ${who.user}, which is not this build's owner.` : 'This sign-in did not say who you are, and this build lets in only its owner.';
// what the boot log says about the owner check (server.mjs prints it)
export const ownerNote = (owners, gateOn) => !owners.length ? '' : gateOn
	? `[gate] owner only: ${owners.length} email(s) on OWNER_EMAILS; a signed-in request naming anyone else, or nobody, is refused`
	: '[gate] OWNER_EMAILS is set but there is no PROXY_GATE_SECRET, so no signed-in email is ever believed and the owner check does nothing';
// OWNER_EMAILS (lib/config.mjs): a comma or space separated list, lowercased. Empty = no identity check (as before: the sign-in list
// on the proxy decides alone). Set = a signed-in email not on it is refused, whatever its address.
export const emailList = (s) => String(s || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
// one tag for log and audit lines: the address, plus the signed-in email or the paired device's name when there is one
export const whoTag = (who) => {
	if (!who) return '';
	const id = who.user || (who.device?.name ? `device ${who.device.name}` : '');
	return id ? `${who.ip} ${id}` : String(who.ip ?? '');
};
