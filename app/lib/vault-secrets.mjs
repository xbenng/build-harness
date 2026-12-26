// request_secret into the vault (Ben, 2026-12-06): `name` instead of `path`. The form is the same card; Ben's value goes from the
// page's save request straight into the vault's `put` (lib/vault.mjs), never a file, and the session meta keeps the name, label and
// state only. Claude is told "saved to the vault as <name>" and how to use it (vault_run / vault_type). Same guarantees as a file
// form: the value is not in meta, events, the tool result, what Claude is told, logs or errors (the vault never echoes one).
// `fields` forms work too: each field a name of its own (a card's number, expiry and CVC are three secrets).
import { USER_NAME, USER_S, cap } from './site.mjs';
import { secretBody, secretLabel, secretNote, secretSite, looksLikeCard, MAX_FIELDS, SECRET_POSTED } from './secrets.mjs';
import { vaultList, vaultPut, vaultDelete, vaultCall, validName, kindFromLabel, KINDS, NOT_RUNNING } from './vault.mjs';

const MAX_OPEN = 5;
const clean = (s, n) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const status = (msg, status) => Object.assign(new Error(msg), { status });
const USE = 'Use it with vault_run (inject it into a command as an env var, on stdin or as a temp file) or vault_type (type it into a build desktop); you can never read it. The first use asks them to approve (cards and bank logins ask every time).';

export const VAULT_POSTED_TEXT = (id, label, names, { replace } = {}) => `${SECRET_POSTED} [${id}] A form for ${label} now waits as a card in ${USER_S} chat. They type the value into a hidden field and build stores it in the vault as ${names}${replace ? ' (replacing what is there)' : ''}; it never goes to a file and you will never see it. This does not hold up the chat: when they save it, a message beginning "${cap(USER_NAME)} saved the secret [${id}]" arrives (or "${cap(USER_NAME)} cancelled the secret form [${id}]"). Until then carry on with anything that does not need it; if nothing is left, say in a line what you are waiting for and end your turn. If you stop needing it, withdraw the form with mcp__build__cancel_secret. Do not ask them to paste it in the chat, and do not post the same form again.`;
export const VAULT_SAVED_TEXT = (id, label, names, { replaced } = {}) => `${cap(USER_NAME)} saved the secret [${id}] (${label}) to the vault as ${names}${replaced ? ' (replacing the old one)' : ''}. Its value was never shown to you and must stay out of this chat. ${USE}`;
const waitFor = (args, sub) => { const w = Number(args.wait_s); return Math.max(0, Math.min(1800, Number.isFinite(w) ? w : sub ? 900 : 0)); };

// which of these names the vault already has (the replace check); throws the one clear message when the vault is down
async function existing(names) {
	try { const have = new Set((await vaultList()).map((s) => s.name)); return names.filter((n) => have.has(n)); }
	catch (e) { throw new Error(`${e.down ? NOT_RUNNING : `the vault: ${e.message}`}; save to a file with path instead, or ask ${USER_NAME} to start the vault`); }
}
// a container vault (compose.vault.yaml) replaces a value only with Face ID, which this form does not ask for
const NO_REPLACE = 'this vault replaces a value only with Face ID: ask them to use "Replace value" on the Vault page (App Settings), then use the secret as before.';
const inContainer = () => vaultCall({ op: 'stage2_status' }).then((r) => r.container === true, () => false);
const kindOf = (args, label, multiline) => (KINDS.includes(args.kind) ? args.kind : kindFromLabel(label, { card: looksLikeCard(args), multiline }));

// the tool: `text` is requestSecret's reply builder; `id`, `call` its tool-use id and hook note
export async function requestVaultSecret(live, args, extra, { id, call, text }) {
	const v = live.view, mgr = live.mgr, no = (m) => text(`No form was posted: ${m}`, true);
	const sub = Boolean(call?.agent), wait = waitFor(args, sub);
	if (args.fields != null) {
		const list = args.fields;
		if (!Array.isArray(list) || !list.length) return no('fields: give a list of at least one field, each {label, name}.');
		if (list.length > MAX_FIELDS) return no(`fields: at most ${MAX_FIELDS} fields in one form.`);
		if (typeof args.name === 'string' && args.name.trim()) return no('give either name (one secret) or fields (several in one form), not both.');
		if (args.passwords === true) return no('a Passwords form takes one login password; drop passwords, or post it as its own form.');
		if (mgr.openSecrets(v.id) >= MAX_OPEN) return no(`${MAX_OPEN} secret forms already wait in this chat. Wait for ${USER_NAME} to fill them in or cancel them.`);
		const seen = new Set(), fields = [];
		for (const [i, x] of list.entries()) {
			const label = clean(x?.label, 80) || `Field ${i + 1}`;
			if (!x || typeof x !== 'object' || !validName(x.name)) return no(`field ${i + 1} (${label}): name: a vault name such as card/number (lowercase letters, digits, . _ -, parts joined with /) is required for every field of a vault form.`);
			if (seen.has(x.name)) return no(`field ${i + 1} (${label}): ${x.name} is already another field's name.`);
			seen.add(x.name);
			fields.push({ label, note: clean(x.note, 300), placeholder: clean(x.placeholder, 60), vault: x.name, multiline: x.multiline === true, kind: kindOf({ ...args, kind: x.kind }, label, x.multiline === true) });
		}
		let have; try { have = await existing(fields.map((f) => f.vault)); } catch (e) { return no(e.message); }
		for (const f of fields) { f.replace = have.includes(f.vault); if (f.replace && (list.find((x) => x.name === f.vault).replace ?? args.replace) !== true) return no(`${f.vault} already exists in the vault. If it is meant to be replaced, give that field replace: true.`); }
		if (fields.some((f) => f.replace) && await inContainer()) return no(NO_REPLACE);
		const label = secretLabel(args.label), note = secretNote(args.note);
		mgr.openSecret(v, id, { label, note, fields, vault: true, card: looksLikeCard(args), ...(sub ? { agent: true } : {}) });
		const names = fields.map((f) => `${f.vault} (${f.label})`).join(', ');
		if (!wait) return text(VAULT_POSTED_TEXT(id, label, names));
		return settle(await mgr.waitSecret(v.id, id, wait * 1000, extra?.signal), { id, label, names, wait, text });
	}
	if (typeof args.path === 'string' && args.path.trim()) return no('give either name (to the vault) or path (to a file), not both.');
	if (!validName(args.name)) return no('name: a vault name such as openai/api_key (lowercase letters, digits, . _ -, parts joined with /, at most 100 characters).');
	const multiline = args.multiline === true;
	if (args.passwords === true && multiline) return no('a Passwords form takes one line (a login password); drop multiline or passwords.');
	if (mgr.openSecrets(v.id) >= MAX_OPEN) return no(`${MAX_OPEN} secret forms already wait in this chat. Wait for ${USER_NAME} to fill them in or cancel them.`);
	let have; try { have = await existing([args.name]); } catch (e) { return no(e.message); }
	if (have.length && args.replace !== true) return no(`${args.name} already exists in the vault. If it is meant to be replaced (a new key for an old one), call again with replace: true; the form then says it replaces it.`);
	if (have.length && await inContainer()) return no(NO_REPLACE);
	const label = secretLabel(args.label), note = secretNote(args.note), passwords = args.passwords === true, site = passwords ? secretSite(args.site) : '';
	mgr.openSecret(v, id, { label, note, vault: args.name, kind: kindOf(args, label, multiline), multiline, replace: have.length > 0, ...(passwords ? { passwords, site } : {}), ...(sub ? { agent: true } : {}) });
	if (!wait) return text(VAULT_POSTED_TEXT(id, label, args.name, { replace: have.length > 0 }));
	return settle(await mgr.waitSecret(v.id, id, wait * 1000, extra?.signal), { id, label, names: args.name, wait, text });
}
function settle(r, { id, label, names, wait, text }) {
	if (r?.state === 'saved') return text(VAULT_SAVED_TEXT(id, label, r.names || names, { replaced: r.replaced }));
	if (r?.state === 'cancelled') return text(`${cap(USER_NAME)} cancelled the secret form [${id}] (${label}); nothing was saved. If you still need it, say so in a line; do not ask them to paste it in the chat.`);
	if (r?.state === 'withdrawn') return text(`The secret form [${id}] (${label}) was withdrawn (cancel_secret); nothing was saved, and no answer will come for it.`);
	return text(`${SECRET_POSTED} [${id}] The form for ${label} (to be saved to the vault as ${names}) is still waiting after ${wait} s; it stays open. When ${USER_NAME} saves it, a message beginning "${cap(USER_NAME)} saved the secret [${id}]" goes to the main chat.`);
}

// Ben's value(s), from the page: into the vault. Errors carry .status and never quote a value. Answers { vault, replaced } or { fields }.
export async function saveVault(mgr, v, id, f, value) {
	const many = Array.isArray(f.fields);
	if (many ? !Array.isArray(value) || value.length !== f.fields.length : false) throw status(`values: one per field (${f.fields.length}), in order`, 400);
	const items = many ? f.fields : [{ ...f, label: f.label, vault: f.vault }];
	const bodies = items.map((x, i) => { try { return secretBody(many ? value[i] : value, { multiline: x.multiline }); } catch (e) { throw status(many ? `${x.label}: ${e.message}` : e.message, e.status || 400); } });
	mgr.secretBusy ||= new Set();
	if (mgr.secretBusy.has(id)) throw status('That form is already being saved.', 409);
	mgr.secretBusy.add(id);
	const done = [];
	try {
		for (const [i, x] of items.entries()) {
			try {
				const r = await vaultPut({ name: x.vault, value: bodies[i], label: x.label || f.label, kind: x.kind || f.kind || 'other', replace: Boolean(x.replace), ...(x.replace ? { form: true } : {}) }); // `form`: Ben typed this into his own secret form, so the vault needs no signature for the replace (PROTOCOL.md stage 2); never sent from the Vault page
				done.push({ ...x, replaced: Boolean(r.replaced) });
			} catch (e) {
				for (const d of done) if (!d.replaced) await vaultDelete(d.vault).catch(() => {}); // a secret this save had just made goes again
				const kept = done.filter((d) => d.replaced).map((d) => d.vault);
				const msg = e.code === 'exists' ? `${x.vault} appeared in the vault meanwhile; nothing was written over it.` : e.down ? `${NOT_RUNNING}. Nothing was saved; the form is still open.` : `the vault could not save ${x.vault} (${e.code || 'error'}: ${e.message}). Nothing was saved${kept.length ? `, except that ${kept.join(', ')} already hold the new value` : ''}; the form is still open.`;
				throw status(msg, e.code === 'exists' ? 409 : e.down ? 503 : 500);
			}
		}
		const meta = mgr.secretsOf(v.id)[id] || f;
		mgr.store.upsertSession(v.id, { secrets: { ...mgr.secretsOf(v.id), [id]: { ...meta, ...(many ? { fields: meta.fields.map((x, i) => ({ ...x, ...(done[i].replaced ? { replaced: true } : {}) })) } : done[0].replaced ? { replaced: true } : {}), state: 'saved', doneAt: Date.now() } } });
	} finally { mgr.secretBusy.delete(id); }
	const names = done.map((d) => d.vault);
	console.log(`[secret] ${v.id.slice(0, 8)} form ${id.slice(-8)} saved to the vault as ${names.join(', ')}`); // where, never what
	v.emit({ t: 'resolved', reqId: id, secret: 'saved', ...(many ? { fields: done.map((d) => ({ vault: d.vault, replaced: d.replaced })) } : { vault: names[0], ...(done[0].replaced ? { replaced: true } : {}) }) });
	const told = many ? done.map((d) => `${d.vault} (${d.label})${d.replaced ? ' (replacing the old one)' : ''}`).join(', ') : names[0];
	const replaced = !many && done[0].replaced;
	const waiter = mgr.secretWaits?.get(id);
	if (waiter) waiter({ state: 'saved', names: told, replaced });
	else {
		try { await mgr.tellClaude(v, VAULT_SAVED_TEXT(id, f.label, told, { replaced })); }
		catch (e) { console.error(`[secret] ${v.id.slice(0, 8)} saved, but Claude could not be told:`, e.message); v.emit({ t: 'note', bad: true, text: `The secret was saved to the vault as ${told}, but Claude could not be told (${e.message}). Send it a message saying it is saved.` }); }
	}
	v.pushStatus(); mgr.pingFeed();
	return many ? { fields: done.map((d) => ({ vault: d.vault, replaced: d.replaced })) } : { vault: names[0], replaced };
}
