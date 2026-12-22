// Secret forms (Ben, 2026-11-19, task board: "a secure credential entry form tool that agents can display in build, instead of
// the tmux secret-entry method ... the secret goes straight from the form to a mode-600 file and never into chat, logs, or model
// context. Ben types it in build, and the agent only gets confirmation that it was saved. Don't store or echo any value.").
//
// Claude calls `mcp__build__request_secret {path, label, note?, multiline?, replace?, wait_s?}` (build's in-process MCP server,
// next to run_script). A card with a hidden field appears in the chat; Ben's value goes from that field in ONE request
// (POST /api/sessions/<id>/secret, the page's normal gates, refused on the control socket) to writeSecret() below, which puts
// it in a new mode-600 file and renames it into place. Nothing else ever holds it: not the tool call or its result, not the
// transcript, not session meta (which keeps label, path and state only), not the event log, not the journal, not the page's
// drafts or localStorage. What Claude learns is SAVED_TEXT: that it was saved, and where.
//
// Where a secret may go: under the home folder or the projects folder (PROJECTS_DIR), judged on real paths; never straight in
// the home folder (Ben's "don't clutter the home dir"; also every shell rc file), never in ~/.ssh, ~/.gnupg, build's own state
// (DATA_DIR) or install, never over a .credentials.json / .claude.json. An existing file is only replaced when the call says
// replace: true (the card then says so), and never through a symlink.
//
// RAM-only forms (Ben, 2026-12-06, secrets inventory: card numbers had been saved under ~/.config/<store>-checkout/ on ext4,
// inside the nightly borg window, and shredded afterwards; his pick: "RAM file, auto-expire"). `ephemeral: true`, or any form
// whose label, note or paths name a card, CVC, expiry, IBAN or routing number, writes under $XDG_RUNTIME_DIR/build-secrets/
// (tmpfs: never on disk, never in a backup; SECRET_RAM_DIR in lib/config.mjs) in a folder named <expiresAt>-<chat id>-<random>. The files are overwritten and
// removed when that time passes (30 min by default, ttl_min up to 240), when the chat's desktop stops, or by the sweep at the
// next start. `ephemeral: false` turns the label guess off; a value that is a Luhn-valid card number is still refused by an
// on-disk form (isCardNumber, checked when Ben saves).

import { promises as fsp, constants as FS, realpathSync, readdirSync } from 'node:fs';
import { SECRET_RAM_DIR } from './config.mjs';
import { USER_NAME, USER_S, cap, reEsc } from './site.mjs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { requestVaultSecret } from './vault-secrets.mjs';
import { SecretError, deniedOf, checkFile, writeSecret } from './secret-file.mjs';
import { isRemote } from './machine.mjs';
export { writeSecret };

export const SECRET_TOOL = 'mcp__build__request_secret';
export const secretToolOn = () => process.env.SECRET_TOOL !== '0';
export const SECRET_POSTED = 'Secret form posted.';
// the hidden messages that tell Claude what happened (chat.mjs hides them from the transcript view; the card shows it)
export const SECRET_NOTE = new RegExp(`^${reEsc(cap(USER_NAME))} (?:saved the secret|cancelled the secret form) \\[([\\w-]+)\\]`);
export const MAX_SECRET = 64 * 1024; // characters; a PEM key or a service-account JSON fits
const MAX_OPEN = 5; // forms waiting in one chat at once
export const MAX_FIELDS = 10; // fields in one form (request_secret fields: card number, expiry, CVC …)

const HOME = os.homedir();

// realpath of the nearest existing ancestor, plus the part that does not exist yet
export function real(p) {
	for (let q = p, rest = ''; ; ) {
		try { return path.join(realpathSync(q), rest); } catch {
			const up = path.dirname(q); if (up === q) return p;
			rest = path.join(path.basename(q), rest); q = up;
		}
	}
}

const projectsDir = (env = process.env) => env.PROJECTS_DIR || path.join(HOME, 'projects');
export function secretRoots(env = process.env) {
	const list = env.SECRET_ROOTS ? env.SECRET_ROOTS.split(':') : [HOME, projectsDir(env)];
	return list.filter(Boolean).map((p) => real(path.resolve(p)));
}
// Never written by a form, wherever the roots are: keys and logins, build's own state and install, things that run or are
// read at startup (systemd units, autostart, ~/.local/bin, Claude Code's settings and shared notes), and the projects folder's
// web-served pages (an artifacts site serves workspace/pages and workspace/artifacts).
export function secretDenied({ home = HOME, dataDir = null, env = process.env } = {}) {
	let names = [];
	try { names = readdirSync(real(home)); } catch {}
	return deniedOf({ h: real(home), pd: real(path.resolve(projectsDir(env))), names, dataDir: dataDir ? real(path.resolve(dataDir)) : null });
}

// A chat on a paired machine: its forms are checked and written on that machine by the build agent (agent/secret.mjs, the same
// rules from lib/secret-file.mjs against that machine's home), and the value only passes through here on the encrypted link
// (Thomas, issue #40: "Write it on that machine"). Vault names and RAM-only forms stay this server's. null for a chat here.
export function secretThere(mgr, machine) {
	if (!isRemote(machine)) return null;
	const rm = mgr.machineOf({ machine });
	const call = (m, p) => rm.call(`secret.${m}`, p, { timeoutMs: 20_000 }).catch((e) => {
		if (e?.code === 'ENOMETHOD') throw new SecretError(`${rm.label} has an older build agent without secret forms; it updates itself when it next connects`, 409);
		const st = /^HTTP(\d{3})$/.exec(e?.code || '')?.[1];
		throw st ? new SecretError(e.message, Number(st)) : Object.assign(new Error(`${rm.label}: ${e?.message || e}`), { status: 503 });
	});
	return { label: rm.label, check: (p, cwd) => call('check', { path: p, cwd }), write: (p, body, replace) => call('write', { path: p, body, replace }), remove: (p) => call('remove', { path: p }) };
}
const FAR_VAULT = (label) => `No form was posted: this chat runs on ${label}, and its forms save to a file there; build's vault is not reachable from it. Give path (a file on ${label}) instead of name.`;
const FAR_RAM = (label, asked) => `No form was posted: this chat runs on ${label}, where RAM-only forms are not available${asked ? '' : ' (this form looks like it is for a payment card, which is kept in memory only)'}. ${asked ? 'Drop ephemeral to save it to a file there.' : 'If it is not for a card, call again with ephemeral: false.'}`;

// RAM-only forms (see the note at the top)
export const RAM_TTL_MIN = 30, RAM_MAX_TTL_MIN = 240;
let RAM_ROOT = SECRET_RAM_DIR;
export const ramRoot = () => RAM_ROOT;
export const setRamRoot = (dir) => { RAM_ROOT = dir || SECRET_RAM_DIR; }; // tests
// whole words, after splitting camelCase and _-./ (so CardNumber, card_cvc, cc-num match; a bare "card" (Trello card token, gift card) and "expires 2027" do not:
// only the label, each field's label and the paths' last parts are looked at, never notes)
const CARD_WORDS = /\b(card ?(number|num|no|holder|details|exp\w*|cvc|cvv|security code)|card for (the |this |an? )?(checkout|order|purchase|payment|store)|name on card|cardholder|(credit|debit|payment) card|cc ?(num|number|no|exp|cvc|cvv)|cvc2?|cvv2?|security code|expiry|expiration date|exp date|mm ?yy|iban|routing number|sort code)\b/i;
const words = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-./]+/g, ' ');
// does the form look like it is for payment details?
export function looksLikeCard(args = {}) {
	const f = Array.isArray(args.fields) ? args.fields : [];
	const base = (p) => (typeof p === 'string' ? path.basename(p.trim()) : '');
	return [args.label, base(args.path), ...f.flatMap((x) => [x?.label, base(x?.path)])].some((s) => typeof s === 'string' && s && CARD_WORDS.test(words(s)) && !/\bsd card\b|\bcard reader\b|\bscorecard/i.test(words(s)));
}
// a payment card number: 13-19 digits (spaces, dashes or dots between groups) with a card network's prefix, passing the Luhn
// check. Visa 4; Mastercard 51-55, 2221-2720; Amex 34/37; Diners 300-305/36/38; Discover 6011/65/644-649; JCB 3528-3589; UnionPay 62.
const CARD_PREFIX = /^(4\d{12}(\d{3}){0,2}|5[1-5]\d{14}|2(2[2-9][1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720)\d{12}|3[47]\d{13}|3(0[0-5]|[68]\d)\d{11,16}|6(011|5\d\d|4[4-9]\d)\d{12,15}|35(2[89]|[3-8]\d)\d{12,15}|62\d{14,17})$/;
export function isCardNumber(value) {
	const d = typeof value === 'string' ? value.trim().replace(/[\s.-]/g, '') : '';
	if (!/^\d{13,19}$/.test(d) || !CARD_PREFIX.test(d)) return false;
	let sum = 0;
	for (let i = 0; i < d.length; i++) { let n = d.charCodeAt(d.length - 1 - i) - 48; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
	return sum % 10 === 0;
}
const safeName = (s) => String(s || '').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 60);
// the folder for one RAM form: made now (0700, the root too), so checkTarget can judge the paths inside it
export async function ramFolder(chatId, ttlMin, { now = Date.now() } = {}) {
	const t = Number(ttlMin), min = Math.max(1, Math.min(RAM_MAX_TTL_MIN, Number.isFinite(t) && t > 0 ? t : RAM_TTL_MIN));
	const expiresAt = now + Math.round(min * 60_000), root = ramRoot();
	const dir = path.join(root, `${expiresAt}-${safeName(chatId) || 'chat'}-${randomBytes(4).toString('hex')}`);
	await fsp.mkdir(root, { recursive: true, mode: 0o700 });
	const fs = await fsp.statfs(root).catch(() => null);
	if (!fs || ![0x01021994, 0x858458f6].includes(fs.type)) throw new SecretError(`${root} is not in memory (tmpfs), so a RAM-only form cannot be kept there; set SECRET_RAM_DIR to a tmpfs folder`, 500);
	await fsp.mkdir(dir, { mode: 0o700 });
	const timer = setTimeout(() => { shredDir(dir).catch(() => {}); }, expiresAt - now + 1000); timer.unref?.();
	return { dir: real(dir), expiresAt, minutes: min };
}
// a file's name inside a RAM folder: the requested path's last part, else the label
export const ramName = (p, label, i = 0) => safeName(typeof p === 'string' ? path.basename(p.trim()) : '') || safeName(label) || `secret-${i + 1}`;
// overwrite every file with zeros, then remove the folder (tmpfs: the zeros are what is left in the freed pages)
export async function shredDir(dir) {
	for (const n of await fsp.readdir(dir).catch(() => [])) {
		const p = path.join(dir, n);
		const st = await fsp.lstat(p).catch(() => null);
		if (st?.isFile()) {
			try { const fh = await fsp.open(p, FS.O_WRONLY | FS.O_NOFOLLOW); try { await fh.write(Buffer.alloc(st.size)); await fh.sync(); } finally { await fh.close(); } } catch {}
		}
		await fsp.rm(p, { force: true, recursive: true }).catch(() => {});
	}
	await fsp.rm(dir, { force: true, recursive: true }).catch(() => {});
}
// shred RAM folders whose time has passed, or (chatId given) every folder of that chat. Answers how many went.
export async function sweepRam({ now = Date.now(), chatId = null } = {}) {
	let n = 0;
	const root = ramRoot(), mine = chatId ? safeName(chatId) : null;
	for (const name of await fsp.readdir(root).catch(() => [])) {
		const m = /^(\d{10,})-(.+)-[0-9a-f]{8}$/.exec(name); if (!m) continue;
		if (mine ? m[2] === mine : Number(m[1]) <= now) { await shredDir(path.join(root, name)); n++; }
	}
	return n;
}
const ramText = (minutes, expiresAt) => ` This form is RAM-only: the files live in memory (tmpfs), never on disk or in a backup, and are overwritten and removed at ${new Date(expiresAt).toTimeString().slice(0, 5)} (${minutes} min from now) or when this chat's desktop stops, whichever comes first. Use them before then, e.g. xdotool type --file <path>; do not copy them anywhere.`;
const ramCardNote = (minutes) => `Kept in memory only (not on disk or in backups) and deleted after ${minutes} min.`;

// Where a requested secret would be written, or why it may not be (lib/secret-file.mjs checkFile, with this server's roots).
// `p` is absolute, ~/…, or relative to `cwd`. Answers { path (real parent + name), exists, size }.
export function checkTarget(p, { cwd = HOME, dataDir = null, roots = secretRoots(), home = HOME } = {}) {
	return checkFile(p, { cwd, home, roots, denied: secretDenied({ home, dataDir }), real });
}

// What goes in the file: one line exactly as typed minus surrounding spaces and line breaks (a paste often brings a
// trailing newline, and a key file read raw would carry it into a header); several lines with LF endings and one final
// newline (PEM). Error messages never quote the value.
export function secretBody(value, { multiline = false } = {}) {
	if (typeof value !== 'string') throw new SecretError('the secret must be text');
	if (value.length > MAX_SECRET) throw new SecretError(`That is longer than ${MAX_SECRET / 1024} KB; a secret form takes keys, tokens and passwords, not files.`, 413);
	if (value.includes('\0')) throw new SecretError('That contains a NUL character.');
	if (multiline) {
		const t = value.replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
		if (!t) throw new SecretError('Nothing was entered.');
		return t + '\n';
	}
	const t = value.trim();
	if (!t) throw new SecretError('Nothing was entered.');
	if (/[\r\n]/.test(t)) throw new SecretError('That is more than one line, and this form takes one line. Check what was pasted.');
	return t;
}

const clean = (s, n) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
export const secretLabel = (s) => clean(s, 80) || 'a secret';
export const secretNote = (s) => clean(s, 600);
export const secretHint = (s) => clean(s, 60); // a field's placeholder, e.g. "MM/YY"
// The site a Passwords form names (`site`): a host such as github.com, from whatever was given (a URL, "https://x/y", spaces).
export const secretSite = (s) => clean(s, 200).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').replace(/^[^@]*@/, '').slice(0, 120);

// What Claude is told, as the tool result or as a hidden message. Never the value, its length or any part of it.
export const POSTED_TEXT = (id, label, target, { replace, passwords, site, ram } = {}) => `${SECRET_POSTED} [${id}] A form for ${label} now waits as a card in ${USER_S} chat. ${passwords ? `It asks them to fill it from Apple Passwords${site ? ` (${site})` : ''}, or to type or paste it` : 'They type the value into a hidden field'} and build writes it straight to ${target} (mode 600${replace ? ', replacing the file there' : ''}); you will never see it. This does not hold up the chat: when they save it, a message beginning "${cap(USER_NAME)} saved the secret [${id}]" arrives (or "${cap(USER_NAME)} cancelled the secret form [${id}]"). Until then carry on with anything that does not need it; if nothing is left, say in a line what you are waiting for and end your turn. If you stop needing it (the plan changed, a wrong path), withdraw the form with mcp__build__cancel_secret. Do not ask them to paste it in the chat, and do not post the same form again.${ram ? ramText(ram.minutes, ram.expiresAt) : ''}`;
export const SAVED_TEXT = (id, label, target, { replaced } = {}) => `${cap(USER_NAME)} saved the secret [${id}] (${label}) to ${target} (mode 600${replaced ? ', replacing the old file' : ''}). Its value was never shown to you and must stay out of this chat: use the file by its path (a program or config that reads it, a --key-file style option, or "$(cat ${target})" inside a command whose output does not include it). Never Read, cat, echo or print the file, and do not copy the value anywhere it could be shown.`;
export const CANCELLED_TEXT = (id, label) => `${cap(USER_NAME)} cancelled the secret form [${id}] (${label}); nothing was saved. If you still need it, say so in a line; do not ask them to paste it in the chat.`;
export const WITHDRAWN_TEXT = (id, label) => `The secret form [${id}] (${label}) was withdrawn (cancel_secret); nothing was saved, and no answer will come for it.`;
export const WAITING_TEXT = (id, label, target, s) => `${SECRET_POSTED} [${id}] The form for ${label} (to be saved to ${target}) is still waiting after ${s} s; it stays open. When ${USER_NAME} saves it, a message beginning "${cap(USER_NAME)} saved the secret [${id}]" goes to the main chat.`;

// A form with several fields (request_secret fields): the same words, with each field's label and file.
const fieldList = (fields, key = 'path') => fields.map((x) => `${x.label} to ${x[key] || x.path}`).join('; ');
export const POSTED_FIELDS_TEXT = (id, label, fields, { ram } = {}) => `${SECRET_POSTED} [${id}] A form for ${label} with ${fields.length} fields now waits as ONE card in ${USER_S} chat, with one Save. They type each value into its own hidden field and build writes each straight to its own file (mode 600): ${fieldList(fields)}${fields.some((x) => x.replace) ? ' (an existing file there is replaced)' : ''}; you will never see any of them. This does not hold up the chat: when they save it, a message beginning "${cap(USER_NAME)} saved the secret [${id}]" arrives (or "${cap(USER_NAME)} cancelled the secret form [${id}]"). Until then carry on with anything that does not need it; if nothing is left, say in a line what you are waiting for and end your turn. If you stop needing it, withdraw the form with mcp__build__cancel_secret. Do not ask them to paste any of it in the chat, and do not post the same form again.${ram ? ramText(ram.minutes, ram.expiresAt) : ''}`;
export const SAVED_FIELDS_TEXT = (id, label, fields) => `${cap(USER_NAME)} saved the secret [${id}] (${label}): ${fields.length} values, each to its own file (mode 600): ${fields.map((x) => `${x.label} to ${x.path}${x.replaced ? ' (replacing the old file)' : ''}`).join('; ')}. None of the values was shown to you and they must stay out of this chat: use each file by its path (a program or config that reads it, or "$(cat <path>)" inside a command whose output does not include it). Never Read, cat, echo or print these files, and do not copy the values anywhere they could be shown.`;

export const DESCRIPTION = `Ask ${USER_NAME} for a secret (API key, token, password, private key) through a form in their build chat, instead of asking them to paste it or setting up a terminal prompt. They type it into a hidden field and build stores it straight into the secrets vault under \`name\` (PREFERRED: e.g. openai/api_key; use it afterwards with vault_run or vault_type, never by reading it), or, only when a program must read a file, writes it to \`path\` as a mode-600 file. With name the value never touches a file; give name instead of path (card forms: a name per field, e.g. card/number). Names are lowercase letters, digits, . _ - with parts joined by /; an existing name needs replace: true; kind (api-key, token, password, private-key, card, bank, env, other) is guessed from the label when omitted. If the vault is not running the call says so; then use path. The value never passes through you, the chat, the transcript or any log: you only learn that it was saved, and where.

With name, ephemeral, ttl_min and allow_card_number do not apply (the vault keeps cards as kind card, asked about on every use).

Returns at once by default: the form waits as a card until they get to it, and a message beginning "${cap(USER_NAME)} saved the secret [id]" (or "${cap(USER_NAME)} cancelled the secret form [id]") arrives when they act. Meanwhile carry on with anything that does not need it, or end your turn saying what you are waiting for. A subagent waits for them (wait_s, default 900 s for subagents, 0 otherwise). If you stop needing it, withdraw the form with cancel_secret (that also ends a call still waiting on it).

Once saved, use the file by its path: a program or config that reads it, a --key-file style option, or "$(cat <path>)" inside a command that does not print it. Never Read, cat, echo or print it (build refuses Read on it), and never ask them to paste the value in the chat.

path: absolute, ~/..., or relative to the chat's folder; under the home folder or the projects folder, not straight in the home folder, not in ~/.ssh, ~/.gnupg, ~/.claude*, ~/.local/bin, ~/.config/systemd, build's own folders or the web-served workspace/pages and workspace/artifacts (e.g. ~/.config/openai/api_key). Missing folders are created (mode 700). An existing file is replaced only with replace: true. One line by default (surrounding spaces and line breaks dropped, no newline added); multiline: true for PEM keys or JSON (ends with one newline).

fields: for several secrets that belong together (a card's number, expiry and CVC; a client id and its secret), post ONE form instead of several: give fields: [{label, path, note?, placeholder?, multiline?, replace?}, ...] (up to ${MAX_FIELDS}) instead of path, and label as the form's title. They see one card with a hidden field per entry and one Save; each value goes to its own file under the same path rules, and you learn only that each path was saved. Every field must be filled to save. note is a hint or format note under the field (e.g. "MM/YY", "the 3 digits on the back"); placeholder shows in the empty field. Not with passwords.

allow_card_number: true only when ${USER_NAME} has told you the value is NOT a payment card number (an account id that happens to pass the card check): an on-disk form otherwise refuses one.

ephemeral: true for a secret needed only for minutes, above all payment details (card number, expiry, CVC): the files go to memory (tmpfs under $XDG_RUNTIME_DIR/build-secrets/, never on disk or in backups) and are overwritten and removed after ttl_min minutes (default ${RAM_TTL_MIN}, max ${RAM_MAX_TTL_MIN}) or when this chat's desktop stops. path (or each field's path) then only names the file; the result says where it really is. A form whose label, field labels or file names mention a card number, CVC, expiry, IBAN or routing number is RAM-only by itself, and an on-disk form refuses a card number. Card numbers never go in a file on disk.

passwords: true for a login password ${USER_NAME} keeps in Apple Passwords (iCloud Keychain): the card becomes a login-shaped field that iPhone Safari fills from their saved logins with Face ID (Other Passwords, then the site), so they do not have to copy it; give site (e.g. "github.com") so the card says which login to pick. Only the password is saved, never the username. One line only (not with multiline). On a Mac they copy it from the Passwords app and pastes it, as with any form. For a secret needed on another machine, save it here, then copy the file there (scp, or ssh host 'cat > file' < file) without printing it.`;

// The tool's handler (registered on build's in-process MCP server, lib/script.mjs). `live` is the chat's Live; the card,
// its state and the hidden messages are ChatManager's (openSecret / saveSecret / cancelSecret / waitSecret in lib/chat.mjs; withdrawSecret, Claude's cancel_secret, in lib/asks.mjs).
export async function requestSecret(live, args = {}, extra = {}) {
	const v = live.view, mgr = live.mgr;
	const text = (t, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: t }] });
	const id = String(extra?._meta?.['claudecode/toolUseId'] || `secret-${randomBytes(4).toString('hex')}`);
	const call = live.secretCalls?.get(id); live.secretCalls?.delete(id); // from the PreToolUse hook: was it a subagent's call?
	const far = secretThere(mgr, v.machine);
	const named = (typeof args.name === 'string' && args.name.trim()) || (Array.isArray(args.fields) && args.fields.some((x) => x && typeof x.name === 'string' && x.name.trim()));
	if (named && far) return text(FAR_VAULT(far.label), true);
	if (named) return requestVaultSecret(live, args, extra, { id, call, text }); // to the vault, not a file (lib/vault-secrets.mjs)
	const ram = args.ephemeral === true || (args.ephemeral !== false && looksLikeCard(args));
	if (ram && far) return text(FAR_RAM(far.label, args.ephemeral === true), true);
	if (args.fields != null) return requestFields(live, args, extra, { id, call, text, ram, far });
	if (ram && args.passwords === true) return text('No form was posted: a Passwords form saves a login password to a file you keep; it cannot be RAM-only. Drop passwords (or ephemeral).', true);
	if (ram && !(typeof args.path === 'string' && args.path.trim())) return text('No form was posted: path: give a file name (with ephemeral it only names the file in memory), or fields, for several secrets in one form', true);
	if (mgr.openSecrets(v.id) >= MAX_OPEN) return text(`No form was posted: ${MAX_OPEN} secret forms already wait in this chat. Wait for ${USER_NAME} to fill them in or cancel them.`, true);
	let t, rf = null;
	try {
		if (ram) { rf = await ramFolder(v.id, args.ttl_min); t = await checkTarget(path.join(rf.dir, ramName(args.path, args.label)), { roots: [rf.dir], dataDir: mgr.dataDir }); }
		else t = far ? await far.check(args.path, v.cwd) : await checkTarget(args.path, { cwd: v.cwd, dataDir: mgr.dataDir });
	} catch (e) { if (rf) shredDir(rf.dir).catch(() => {}); return text(`No form was posted: ${e.message}${args.path ? '' : ' (or fields, for several secrets in one form)'}`, true); }
	if (mgr.openSecrets(v.id) >= MAX_OPEN) { if (rf) shredDir(rf.dir).catch(() => {}); return text(`No form was posted: ${MAX_OPEN} secret forms already wait in this chat. Wait for ${USER_NAME} to fill them in or cancel them.`, true); }
	if (t.exists && args.replace !== true) return text(`No form was posted: ${t.path} already exists. If it is meant to be replaced (a new key for an old one), call again with replace: true; the form then says it replaces that file.`, true);
	const passwords = args.passwords === true, site = passwords ? secretSite(args.site) : '';
	if (passwords && args.multiline === true) return text('No form was posted: a Passwords form takes one line (a login password); drop multiline or passwords.', true);
	const label = secretLabel(args.label), note = secretNote([args.note, rf ? ramCardNote(rf.minutes) : ''].filter((x) => typeof x === 'string' && x.trim()).join(' '));
	const sub = Boolean(call?.agent);
	const wait = waitFor(args, sub);
	mgr.openSecret(v, id, { label, note, path: t.path, multiline: args.multiline === true, replace: t.exists, ...(passwords ? { passwords, site } : {}), ...(args.allow_card_number === true ? { cardOk: true } : {}), ...(rf ? { ram: { dir: rf.dir, expiresAt: rf.expiresAt } } : {}), ...(far ? { machine: v.machine } : {}), ...(sub ? { agent: true } : {}) });
	if (!wait) return text(POSTED_TEXT(id, label, t.path, { replace: t.exists, passwords, site, ram: rf }));
	const r = await mgr.waitSecret(v.id, id, wait * 1000, extra?.signal);
	if (r?.state === 'saved') return text(SAVED_TEXT(id, label, r.path, { replaced: r.replaced }));
	if (r?.state === 'cancelled') return text(CANCELLED_TEXT(id, label));
	if (r?.state === 'withdrawn') return text(WITHDRAWN_TEXT(id, label));
	return text(WAITING_TEXT(id, label, t.path, wait));
}

// request_secret with fields: one card, one Save, a file per field. Every field is checked as a lone form's path is (and no two
// fields may lead to the same file) before anything is posted; meta keeps { label, note, fields: [{label, note, placeholder,
// path, multiline, replace}] } and never a value, as for one secret.
const waitFor = (args, sub) => { const w = Number(args.wait_s); return Math.max(0, Math.min(1800, Number.isFinite(w) ? w : sub ? 900 : 0)); };
async function requestFields(live, args, extra, { id, call, text, ram = false, far = null }) {
	const v = live.view, mgr = live.mgr, no = (m) => text(`No form was posted: ${m}`, true);
	const list = args.fields;
	if (!Array.isArray(list) || !list.length) return no('fields: give a list of at least one field, each {label, path}.');
	if (list.length > MAX_FIELDS) return no(`fields: at most ${MAX_FIELDS} fields in one form.`);
	if (typeof args.path === 'string' && args.path.trim()) return no('give either path (one secret) or fields (several in one form), not both; with fields, each field has its own path.');
	if (args.passwords === true) return no('a Passwords form takes one login password; drop passwords, or post it as its own form.');
	if (mgr.openSecrets(v.id) >= MAX_OPEN) return no(`${MAX_OPEN} secret forms already wait in this chat. Wait for ${USER_NAME} to fill them in or cancel them.`);
	const fields = [], seen = new Set();
	let rf = null;
	if (ram) { try { rf = await ramFolder(v.id, args.ttl_min); } catch (e) { return no(e.message); } }
	const ramGone = () => { if (rf) shredDir(rf.dir).catch(() => {}); };
	for (const [i, x] of list.entries()) {
		const name = clean(x?.label, 80) || `Field ${i + 1}`;
		if (!x || typeof x !== 'object') { ramGone(); return no(`field ${i + 1} is not an object {label, path}.`); }
		let t;
		try { t = rf ? await checkTarget(path.join(rf.dir, ramName(x.path, name, i)), { roots: [rf.dir], dataDir: mgr.dataDir }) : far ? await far.check(x.path, v.cwd) : await checkTarget(x.path, { cwd: v.cwd, dataDir: mgr.dataDir }); } catch (e) { ramGone(); return no(`field ${i + 1} (${name}): ${e.message}`); }
		if (rf && seen.has(t.path)) { ramGone(); return no(`field ${i + 1} (${name}): its file name (${path.basename(t.path)}) is already another field's; give each field its own path name.`); }
		if (seen.has(t.path)) { ramGone(); return no(`field ${i + 1} (${name}): ${t.path} is already another field's file; give each field its own path.`); }
		seen.add(t.path);
		if (t.exists && (x.replace ?? args.replace) !== true) { ramGone(); return no(`field ${i + 1} (${name}): ${t.path} already exists. If it is meant to be replaced, give that field replace: true; the form then says it replaces that file.`); }
		fields.push({ label: name, note: clean(x.note, 300), placeholder: secretHint(x.placeholder), path: t.path, multiline: x.multiline === true, replace: t.exists });
	}
	const label = secretLabel(args.label), note = secretNote([args.note, rf ? ramCardNote(rf.minutes) : ''].filter((x) => typeof x === 'string' && x.trim()).join(' ')), sub = Boolean(call?.agent), wait = waitFor(args, sub);
	mgr.openSecret(v, id, { label, note, fields, ...(args.allow_card_number === true ? { cardOk: true } : {}), ...(rf ? { ram: { dir: rf.dir, expiresAt: rf.expiresAt } } : {}), ...(far ? { machine: v.machine } : {}), ...(sub ? { agent: true } : {}) });
	if (!wait) return text(POSTED_FIELDS_TEXT(id, label, fields, { ram: rf }));
	const r = await mgr.waitSecret(v.id, id, wait * 1000, extra?.signal);
	if (r?.state === 'saved') return text(SAVED_FIELDS_TEXT(id, label, r.fields || fields));
	if (r?.state === 'cancelled') return text(CANCELLED_TEXT(id, label));
	if (r?.state === 'withdrawn') return text(WITHDRAWN_TEXT(id, label));
	return text(WAITING_TEXT(id, label, fields.map((x) => x.path).join(', '), wait));
}
