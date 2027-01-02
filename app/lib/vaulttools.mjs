// The vault tools of a chat's Claude (Ben, 2026-12-06; the daemon and its contract: workspace/build-vault, lib/vault.mjs), on build's
// in-process MCP server next to request_secret: vault_list, vault_run, vault_type, vault_file. Claude never receives a value: it asks
// the vault to USE a secret (run a command with it, type it into a build desktop, or hand over a short-lived RAM file).
//
// Approval is the vault's policy, asked in two steps so Ben's decision is made on a card before anything runs:
//   1. Live.dangerHook (PreToolUse, which fires in every permission mode, bypassPermissions included) calls vaultHook(): the vault's
//      `check` answers allow / ask / deny. `ask` becomes permissionDecision 'ask' with a reason Ben can judge on his phone, so the
//      SDK routes the call to canUseTool and he gets the usual Approve / Deny card (with push). `deny` and a vault that is down deny.
//   2. When the tool then runs for a tool_use_id the hook asked about, it was approved (a denied call never runs): the handler
//      passes `approved: true` to the vault's `use`, which honors it only from build and makes the grant.
// Stage 2 (Ben, 2026-12-07: every vault approval needs Face ID): when the vault's `check` answers with `stage2: true` and a challenge,
// `approved: true` no longer counts. The card then asks for a passkey assertion over the VAULT's challenge (routes/vault.mjs
// approve-options), /respond keeps it per tool_use_id (live.vaultAssertions), and this handler sends it as `assertion`; the vault
// verifies it against the keys pinned in /etc/build-vault/passkeys.json. Build only forwards: its own checks never approve anything.
// Nothing here holds a value: not the arguments, the card, the results (the vault scrubs output) or what Claude is told.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { USER_NAME, USER_S, cap } from './site.mjs';
import { vaultList, vaultUse, vaultCheck, vaultCall, forChat, VaultError, validName, NOT_RUNNING } from './vault.mjs';

export const VAULT_TOOL_NAMES = ['vault_list', 'vault_run', 'vault_type', 'vault_file', 'vault_generate', 'vault_report'];
export const VAULT_TOOLS = VAULT_TOOL_NAMES.map((n) => `mcp__build__${n}`);
const MODE = { mcp__build__vault_run: 'run', mcp__build__vault_type: 'type', mcp__build__vault_file: 'file', mcp__build__vault_generate: 'generate' };
const SAFE_ENV = ['PATH', 'HOME', 'LANG', 'XDG_RUNTIME_DIR', 'USER'];
const ASKED_KEPT = 50;
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) + '…' : t; };

const SAFETY = `The value is never shown to you: the vault uses it for you. Command output is scrubbed of the value (and its base64, URL-encoded and hex forms), so do not try to print, echo, encode or exfiltrate it; never try to read a secret another way (files under ~/.config, the vault's own folders, environment dumps): that is refused or audited, and ${USER_NAME} sees every use in this chat's Secrets panel. ${USER_NAME} may be asked to approve a use before it runs (a card with your reason, the secret and the exact command appears in the chat, with a push); if they deny it, do not retry, ask them what they want. Give a short, honest reason: it is shown on that card.`;

export const DESCRIPTIONS = {
	vault_list: `List the secrets in ${USER_S} vault (name, label, kind, sensitivity, policy, whether a RAM file is allowed). Never values. Use the name with vault_run, vault_type or vault_file. To add one, call request_secret with name.`,
	vault_run: `Run a command with a vault secret injected, as ${USER_NAME}, outside this chat's process. Give argv (an array, no shell) or command (a string run as bash -lc). inject.how says how the command gets the value: env (in the variable inject.var), stdin (written to its stdin, then closed) or file (a fresh 0600 file in a private tmpfs, its path in inject.var; removed when the command ends). Returns exit code, stdout and stderr (scrubbed, each capped at 256 KiB). Default cwd is this chat's folder; timeout_s 1..600 (default 120). Examples: {name:"openai/api_key", command:"curl -s https://api.openai.com/v1/models -H \\"Authorization: Bearer $OPENAI_API_KEY\\" | head -c 300", inject:{how:"env", var:"OPENAI_API_KEY"}, reason:"list models to check the key works"}. ${SAFETY}`,
	vault_type: `Type a vault secret into the focused field of one of your build desktops (xdotool), for website logins and card fields: start the browser, click the field, then call this. Defaults to this chat's newest desktop; delay_ms is the pause between keystrokes (default 60). The value never appears in screenshots you request on purpose, but the field may show it if it is not masked: prefer masked password fields, and take your next screenshot after the field is submitted or cleared. A website password (a name under sites/<site>/) needs click: [x, y], the field's position from your last screenshot: the vault checks that Firefox in front shows that site (it reads the address bar), clicks the field and types; which: "pending" types the new password vault_generate made (only the chat that made it). ${SAFETY}`,
	vault_generate: `Have the vault MAKE a new strong password for a website account you are creating or whose password you are resetting, without ever seeing it. The vault generates it, saves it at once in ${USER_S} Bitwarden (a login item with the site and username) as PENDING, and never returns it. ${cap(USER_NAME)} approves every call on a card showing the site, username, rules and your reason. Then: vault_type {name, which: "pending", click: [x, y] of the new-password field}; the same with the confirm field's position (for a reset, first the OLD password into the current-password field: vault_type {name, click}); submit; take a screenshot only after submitting; then call vault_report with outcome accepted (the site took it: it becomes the current password, the old one is kept), rejected (the site refused it: the old one stays current; call vault_generate again with a policy matching the site's rules) or unknown. Then log out and back in with vault_type {name} and report login_ok or login_failed. site: the website's host (example.com); name defaults to sites/<site>/<username>. policy (optional): length (8-128, default 24), lower/upper/digits (default true), symbols (true, false, or the exact punctuation the site allows, e.g. "!@#$"), exclude (characters to leave out), avoid_ambiguous, require ({digits: 2, ...} minimum counts), start_with_letter. replace: true when the account already has a password in the vault. The password is only ever typed, into this chat's own desktop, and only while Firefox shows that site (the vault reads the address bar, clicks the field and types). Never use a "show password" toggle, never copy it to the clipboard, and never type it anywhere a page asks for it unless it is the site's own password field.`,
	vault_report: `Tell the vault what the website did with a password made by vault_generate: accepted (the site took the new password: it becomes current, the old one is kept as previous in Bitwarden), rejected (the site refused it: nothing changes, the old password stays current), unknown (you cannot tell: ${USER_NAME} checks it), then after logging in again with it: login_ok or login_failed. Report honestly: a wrong "rejected" never deletes anything, but ${USER_NAME} relies on these to know which password is real.`,
	vault_file: `Get a vault secret as a short-lived RAM file (tmpfs, 0600, owned by ${USER_NAME}) for a program that must re-read a path. Only works for secrets whose owner allowed file mode (file_ok) and that are not high sensitivity (never cards or bank logins); anything running as ${USER_NAME} could read the file until it expires (ttl_min 1..120, default 10), so prefer vault_run with inject.how "file", which removes it when the command ends. Returns the path and when it expires. Never read the file's contents into the chat, only pass its path to a program. ${SAFETY}`
};

// the chat as the vault is told about it ("for")
export const chatOf = (live) => ({ id: live.view.id, title: live.mgr?.store?.session?.(live.view.id)?.title || live.view.status?.()?.title || '' });
const safeEnv = (live) => { const src = live.env || {}, out = {}; for (const k of SAFE_ENV) if (src[k]) out[k] = String(src[k]); return out; };

// the desktop a call means: the id given, else this chat's newest; { id, display, xauthority }
export function pickDesktop(live, id) {
	const desks = live.mgr?.desktops;
	if (!desks) throw new Error('This build has no desktops.');
	const want = id != null && String(id).replace(/^:/, '') !== '' ? String(id).replace(/^:/, '') : null;
	let d;
	// only desktops this chat started: one docked here from elsewhere (another chat's, Ben's own, an attached display; Claude docks any
	// desktop just by acting on it) never gets a secret (review, 2026-12-07)
	const own = desks.forChat(live.view.id).filter((x) => !x.docked);
	if (want) { if (!own.some((x) => String(x.id) === want)) throw new Error(`Desktop ${want} is not one of this chat's own desktops; a secret is only typed into a desktop this chat started.`); d = desks.get(want); }
	else { if (!own.length) throw new Error('This chat has no desktop of its own: start one with desktop_start (a secret is only typed into a desktop this chat started).'); d = desks.get(own.at(-1).id); }
	const env = desks.env(d.id);
	if (!env.XAUTHORITY) throw new Error(`Desktop ${d.id} has no X authority file here (it is not one of build's own desktops).`);
	return { id: String(d.id), display: env.DISPLAY, xauthority: env.XAUTHORITY };
}

// A website as the vault keys it: the host only, lower case, no www. (vaultd site_of; the vault checks again)
export function siteOf(s) {
	const t = String(s ?? '').trim().toLowerCase();
	if (!t || t.length > 300) throw new Error('site: the website, e.g. example.com');
	let host = '';
	try { host = new URL(t.includes('://') ? t : `https://${t}`).hostname; } catch {}
	host = host.replace(/^www\./, '');
	if (!/^(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}|localhost)$/.test(host) || host.length > 253) throw new Error('site: a host name like example.com (no IP addresses)');
	return host;
}
export const slugOf = (u) => String(u || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'account';
// the vault name a generate call means: given, or sites/<site>/<username>
const genName = (input) => (input.name ? String(input.name) : `sites/${siteOf(input.site)}/${slugOf(input.username)}`);
const siteOfName = (n) => (/^sites\/([^/]+)\/[^/]+$/.exec(String(n || '')) || [])[1] || null;

// What the vault's use request is for each tool (also what the approval card describes)
const SHOW_MAX = 2000; // characters of a command an approval card shows in full
function plan(live, name, input) {
	const mode = MODE[name], cwd = input.cwd ? String(input.cwd) : live.view.cwd;
	if (mode === 'run') {
		const argv = Array.isArray(input.argv) && input.argv.length ? input.argv.map(String) : typeof input.command === 'string' && input.command.trim() ? ['bash', '-lc', input.command] : null;
		if (!argv) throw new Error('give argv (an array) or command (a string)');
		if (Array.isArray(input.argv) && typeof input.command === 'string' && input.command.trim()) throw new Error('give argv or command, not both');
		const inj = input.inject && typeof input.inject === 'object' ? input.inject : null;
		if (!inj || !['env', 'stdin', 'file'].includes(inj.how)) throw new Error('inject: {how: "env" | "stdin" | "file", var?}');
		if (inj.how !== 'stdin' && !(typeof inj.var === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(inj.var))) throw new Error(`inject.var: the variable name is required for ${inj.how}`);
		const timeout_s = Math.min(600, Math.max(1, Math.round(Number(input.timeout_s) || 120)));
		return { mode, shown: argv[0] === 'bash' && argv[1] === '-lc' ? argv[2] : argv.join(' '), cwd, req: { run: { argv, cwd, env: safeEnv(live), inject: inj.how === 'stdin' ? { how: 'stdin' } : { how: inj.how, var: inj.var }, timeout_s } }, timeoutS: timeout_s, how: inj.how === 'stdin' ? 'stdin' : `${inj.how} ${inj.var}` };
	}
	if (mode === 'type') {
		const d = pickDesktop(live, input.desktop);
		if (input.which != null && !['current', 'pending'].includes(input.which)) throw new Error('which: "current" or "pending"');
		const which = input.which === 'pending' ? { which: 'pending' } : {};
		// a website password (sites/<host>/…): the VAULT checks that Firefox in front shows its site, clicks [x, y] and types (vault-exec), so
		// the check cannot be skipped by calling the vault another way; build only insists on the position up front
		const site = siteOfName(input.name);
		const click = Array.isArray(input.click) && input.click.length === 2 && input.click.every((n) => Number.isFinite(Number(n))) ? input.click.map((n) => Math.round(Number(n))) : null;
		if (site && !click) throw new Error(`a website password (${input.name}) needs click: [x, y], the field's position on the desktop from your last screenshot; the vault checks that Firefox shows ${site}, clicks there and types`);
		return { mode, shown: `desktop ${d.display}${click ? ` at ${click.join(',')}` : ''}${which.which ? ' (the NEW pending password)' : ''}${site ? `, only if Firefox shows ${site}` : ''}`, req: { type: { display: d.display, xauthority: d.xauthority, delay_ms: Math.min(1000, Math.max(0, Math.round(Number(input.delay_ms ?? 60)))), ...(click ? { click } : {}) }, ...which } };
	}
	if (mode === 'generate') {
		const site = siteOf(input.site);
		const user = input.username == null || input.username === '' ? null : String(input.username);
		if (user && (user.length > 200 || /[\r\n]/.test(user))) throw new Error('username: one line');
		const pol = input.policy && typeof input.policy === 'object' && !Array.isArray(input.policy) ? input.policy : null;
		const req = { site, ...(user ? { username: user } : {}), ...(pol ? { policy: pol } : {}), ...(input.replace === true ? { replace: true } : {}), ...(input.label ? { label: clip(oneLine(input.label), 120) } : {}) };
		return { mode, shown: `${site}${user ? ` as ${user}` : ''}`, req };
	}
	const ttl = Math.min(120, Math.max(1, Math.round(Number(input.ttl_min) || 10)));
	return { mode: 'file', shown: `a RAM file for ${ttl} min`, req: { file: { ttl_min: ttl } } };
}

// The card text: everything Ben needs to judge it on a phone
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim(); // Claude's text and the chat title cannot add lines to the card
function askReason(live, meta, input, p, check) {
	if (p.mode === 'generate') {
		const pol = p.req.policy ? Object.entries(p.req.policy).map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') : 'default (24 characters, letters, digits, symbols)';
		return [`${cap(USER_NAME)}, a chat wants the vault to make a new password.`,
			`Chat: ${oneLine(chatOf(live).title) || live.view.id.slice(0, 8)}`,
			`Site: ${p.req.site}`, `Account: ${p.req.username || '(no username given)'}`,
			`Saved as: ${input._name} in Bitwarden${p.req.label ? ` (item "${p.req.label}")` : ''}${check?.exists ? (check.has_current ? ' (REPLACES the current password after the site accepts it; the old one is kept)' : ' (another try: the earlier one is kept as rejected)') : ' (a new login item)'}`,
			`Rules: ${clip(pol, 300)}`,
			`Claude's reason: ${clip(oneLine(input.reason) || '(none given)', 300)}`,
			`Claude never sees it. Approving lets this chat type it into its own desktop for 30 min; the vault types it only while Firefox shows ${p.req.site}${/\.(github\.io|vercel\.app|netlify\.app|pages\.dev|web\.app|herokuapp\.com|blogspot\.com)$/.test(p.req.site) ? '' : ' or one of its subdomains'}.`].join('\n');
	}
	const lines = [`${cap(USER_NAME)}, a chat wants to use a secret.`,
		`Chat: ${oneLine(chatOf(live).title) || live.view.id.slice(0, 8)}`,
		`Secret: ${meta?.label || input.name} (${input.name}), ${meta?.kind || 'unknown kind'}${meta?.sensitivity === 'high' ? ', HIGH sensitivity' : ''}`,
		`Mode: ${p.mode}${p.how ? ` (${p.how})` : ''}`,
		p.mode === 'run' ? `Command: ${p.shown}\nIn: ${p.cwd}` : p.mode === 'type' ? `Types it into: ${p.shown}` : `Hands over: ${p.shown} (anything running as you can read it until then)`,
		`Claude's reason: ${clip(oneLine(input.reason) || '(none given)', 300)}`];
	if (check?.reason) lines.push(`Vault: ${clip(check.reason, 200)}`);
	if (check?.policy === 'ask-once-per-chat') lines.push(`Approving lets this chat use this secret again without asking for ${meta?.grant_hours || 8} h, for any command (revoke it in the chat's Secrets sheet).`);
	return lines.join('\n');
}
export const out = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });

// PreToolUse for the three use tools (Live.dangerHook): the hook output, or null to let the call through
export async function vaultHook(live, input) {
	const mode = MODE[input.tool_name];
	if (!mode && input.tool_name !== 'mcp__build__vault_report') return null;
	let ti = input.tool_input || {};
	// the new-password steps are the main conversation's: a subagent may not type a pending password or report on one
	if (input.agent_id && (input.tool_name === 'mcp__build__vault_report' || (mode === 'type' && ti.which === 'pending'))) return out('deny', 'This step of a new password belongs to the main conversation, not a subagent.');
	if (!mode) return null;
	if (mode === 'generate') {
		if (input.agent_id) return out('deny', 'vault_generate is for the chat itself, not a subagent: do the account step in the main conversation.');
		if (live.mgr?.store?.session?.(live.view.id)?.origin === 'job') return out('deny', `vault_generate is only for chats ${USER_NAME} started, not scheduled runs.`);
		try { ti = { ...ti, _name: genName(ti) }; } catch (e) { return out('deny', e.message); }
		if (!validName(ti._name)) return out('deny', 'name: sites/<site>/<account>');
	}
	const name = mode === 'generate' ? ti._name : ti.name;
	if (!validName(name)) return out('deny', 'name: the vault secret name is required (see vault_list)');
	let p;
	try { p = plan(live, input.tool_name, ti); } catch (e) { return out('deny', e.message); }
	// the card shows the whole command: one too long to read on a phone is refused, not clipped (review 2026-12-06)
	if (p.mode === 'run' && p.shown.length > SHOW_MAX) return out('deny', `the command is ${p.shown.length} characters, more than the ${SHOW_MAX} an approval card shows in full; make it shorter (or put the logic in a script ${cap(USER_NAME)} can read first).`);
	let check;
	try { check = await vaultCheck(name, mode, chatOf(live), p.req); } catch (e) { return out('deny', e instanceof VaultError ? `the vault: ${e.message}` : `the vault: ${NOT_RUNNING}`); }
	if (check.decision === 'deny') return out('deny', `the vault denies this use: ${check.reason || 'policy'}`);
	if (check.decision !== 'ask') return null;
	let meta = null;
	if (mode !== 'generate') try { meta = (await vaultList()).find((s) => s.name === name) || null; } catch {}
	return askCard(live, input, { name, mode, req: p.req, check, reason: askReason(live, meta, ti, p, check), high: meta?.sensitivity === 'high' });
}

// A vault card for this tool call (also remote_connect's, lib/remotetools.mjs): remembered per tool_use_id so the handler knows Ben approved
// it (takeApproval). Stage 2: the vault gave a challenge bound to these exact fields. The challenge itself is not kept: it lives two minutes,
// so the card asks for a fresh one when Ben taps Approve (routes/vault.mjs), with the request remembered here
export function askCard(live, input, { name, mode, req, check, reason, high = false }) {
	// one card per tool call: a second request under the same id must not replace what a card already shows before it is signed
	if (input.tool_use_id && live.vaultReqs?.has(input.tool_use_id)) return out('deny', 'This call already has an approval card.');
	const asked = (live.vaultAsked ||= new Set());
	if (input.tool_use_id) { asked.add(input.tool_use_id); if (asked.size > ASKED_KEPT) asked.delete(asked.values().next().value); }
	const stage2 = Boolean(check?.stage2 === true && check.challenge);
	if (input.tool_use_id && stage2) { const reqs = (live.vaultReqs ||= new Map()); reqs.set(input.tool_use_id, { name, mode, req }); if (reqs.size > ASKED_KEPT) reqs.delete(reqs.keys().next().value); }
	if (input.tool_use_id) live.dangerReasons?.set(input.tool_use_id, { reason, vault: true, high, ...(stage2 ? { stage2: true } : {}) });
	return out('ask', reason);
}
// In a tool handler: what the vault's use gets for this call. The hook asked and Ben approved (a denied call never gets here): approved,
// or with stage 2 his Face ID assertion; nothing when no card was shown (a live grant, or the vault decides)
export function takeApproval(live, extra) {
	const id = String(extra?._meta?.['claudecode/toolUseId'] || '');
	const approved = Boolean(id && live.vaultAsked?.delete(id));
	const stage2 = Boolean(id && live.vaultReqs?.delete(id)); // the vault wants a signature, not our word
	const assertion = id ? live.vaultAssertions?.get(id) : undefined; live.vaultAssertions?.delete(id);
	return assertion ? { assertion } : approved && !stage2 ? { approved: true } : {};
}

const fail = (e) => text(e instanceof VaultError ? (e.code === 'needs_approval' ? `${cap(USER_NAME)} has not approved this use (the vault asked and no approval came with the call). Ask them in a line, then call again.${/Face ID/.test(e.message) ? ` (The vault said: ${clip(e.message, 200)})` : ''}` : e.code === 'denied' ? (/^not typed:/.test(e.message) ? `The vault did not type it: ${e.message.slice(11)}. Bring that site's page to the front (or fix the field position) and try again.` : `The vault denied this use: ${e.message}. Do not retry.`) : `Vault: ${e.message}`) : `Vault: ${e?.message || e}`, true);

// one use of a secret; `args` are the tool's own arguments
async function use(live, name, args, extra) {
	const how = takeApproval(live, extra);
	if (name === 'mcp__build__vault_generate') { try { args = { ...args, name: genName(args) }; } catch (e) { return text(e.message, true); } }
	if (!validName(args.name)) return text('name: the vault secret name is required (see vault_list)', true);
	let p; try { p = plan(live, name, args); } catch (e) { return text(e.message, true); }
	const why = args.reason ? { reason: clip(oneLine(args.reason), 300) } : {};
	if (p.mode === 'generate') {
		let g;
		try { g = await vaultCall({ op: 'generate', name: args.name, ...p.req, ...how, ...why, for: forChat(chatOf(live)) }, { timeoutMs: 60_000, signal: extra?.signal || null }); } catch (e) { return fail(e); }
		return text(`Made a new password for ${g.site}${g.username ? ` (${g.username})` : ''}: ${g.summary}. It is saved in ${cap(USER_S)} Bitwarden as PENDING under ${g.name} (try ${g.attempt}); you never see it. Next: vault_type {name: "${g.name}", which: "pending", click: [x, y] of the new-password field}, then the same for the confirm field (for a reset, first the old one into the current-password field: vault_type {name: "${g.name}", click}); submit; screenshot only after submitting. Then vault_report {name: "${g.name}", outcome: "accepted" | "rejected" | "unknown"}. If the site refuses the rules, call vault_generate again with a policy that fits them.`);
	}
	const site = p.mode === 'type' ? siteOfName(args.name) : null;
	let r;
	try { r = await vaultUse({ name: args.name, mode: p.mode, ...how, ...why, ...p.req }, chatOf(live), { timeoutS: p.timeoutS, signal: extra?.signal || null }); } catch (e) { return e?.code === 'aborted' ? text('Stopped. The vault may still finish a command it had already started.', true) : fail(e); }
	if (p.mode === 'type') return text(`Typed the ${p.req.which === 'pending' ? 'new (pending) password' : 'secret'} into ${p.shown}. Its value was not shown to you.${site ? ' Do not take a screenshot until the form is submitted or the field cleared, and never press a "show password" toggle.' : ''}`);
	if (p.mode === 'file') return text(`The secret is in ${r.path} (mode 600, in memory only) until ${new Date(r.expires_at).toISOString()}. Pass the path to the program that needs it; do not read it into the chat.`);
	const body = [`exit ${r.exit} (${r.duration_ms} ms)${r.truncated ? ', output truncated' : ''}`, r.stdout ? `--- stdout (scrubbed) ---\n${r.stdout}` : '', r.stderr ? `--- stderr (scrubbed) ---\n${r.stderr}` : ''].filter(Boolean).join('\n');
	return text(clip(body, 60_000), r.exit !== 0);
}

const NAME = z.string().describe('The vault name, e.g. openai/api_key (see vault_list)');
const REASON = z.string().optional().describe(`Why you need it, in one short honest line; ${USER_NAME} sees it on the approval card and in the audit`);
export function vaultTools(live) {
	return [
		tool('vault_list', DESCRIPTIONS.vault_list, {}, async () => {
			try {
				const l = await vaultList();
				if (!l.length) return text('The vault is empty.');
				return text(l.map((s) => `${s.name}  ${s.label || ''}  [${s.kind}, ${s.sensitivity}, ${s.policy}${s.file_ok ? ', file ok' : ''}]`).join('\n'));
			} catch (e) { return fail(e); }
		}, { alwaysLoad: true }),
		tool('vault_run', DESCRIPTIONS.vault_run, {
			name: NAME,
			argv: z.array(z.string()).optional().describe('The command as an array (no shell). Give this or command'),
			command: z.string().optional().describe('A shell command, run as bash -lc. Give this or argv'),
			inject: z.object({ how: z.enum(['env', 'stdin', 'file']), var: z.string().optional().describe('The variable name for env and file') }).describe('How the command gets the value'),
			cwd: z.string().optional().describe("Absolute folder to run in (default: this chat's folder)"),
			timeout_s: z.number().optional().describe('Seconds, 1..600 (default 120)'),
			reason: REASON
		}, (args, extra) => use(live, 'mcp__build__vault_run', args, extra), { alwaysLoad: true }),
		tool('vault_type', DESCRIPTIONS.vault_type, {
			name: NAME,
			desktop: z.string().optional().describe("A desktop id (default: this chat's newest desktop)"),
			delay_ms: z.number().optional().describe('Pause between keystrokes in ms (default 60)'),
			which: z.enum(['current', 'pending']).optional().describe('current (default), or pending: the new password vault_generate made'),
			click: z.array(z.number()).optional().describe('[x, y] of the field on the desktop: required for a website password (sites/...); the vault checks the address, clicks there, then types'),
			reason: REASON
		}, (args, extra) => use(live, 'mcp__build__vault_type', args, extra), { alwaysLoad: true }),
		tool('vault_generate', DESCRIPTIONS.vault_generate, {
			site: z.string().describe('The website host, e.g. example.com'),
			username: z.string().optional().describe('The account name or email on that site'),
			name: z.string().optional().describe('Vault name; default sites/<site>/<username>'),
			label: z.string().optional().describe('Bitwarden item name; default "<site> (<username>)"'),
			policy: z.object({ length: z.number().optional(), lower: z.boolean().optional(), upper: z.boolean().optional(), digits: z.boolean().optional(), symbols: z.union([z.boolean(), z.string()]).optional(), exclude: z.string().optional(), avoid_ambiguous: z.boolean().optional(), require: z.record(z.string(), z.number()).optional(), start_with_letter: z.boolean().optional() }).optional().describe("The site's password rules (default 24 characters, letters, digits and symbols)"),
			replace: z.boolean().optional().describe('true when the account already has a password in the vault (a reset)'),
			reason: REASON
		}, (args, extra) => use(live, 'mcp__build__vault_generate', args, extra), { alwaysLoad: true }),
		tool('vault_report', DESCRIPTIONS.vault_report, {
			name: NAME,
			outcome: z.enum(['accepted', 'rejected', 'unknown', 'login_ok', 'login_failed']).describe('What the site did'),
			reason: z.string().optional().describe('What you saw, in one line (shown to ' + USER_NAME + ' in the log)')
		}, async (args) => {
			if (!validName(args.name)) return text('name: the vault secret name', true);
			try {
				const r = await vaultCall({ op: 'report', name: args.name, outcome: args.outcome, ...(args.reason ? { reason: clip(oneLine(args.reason), 300) } : {}), for: forChat(chatOf(live)) }, { timeoutMs: 60_000 });
				const next = { accepted: `The new password is now current (the old one is kept as previous). Log out and back in with vault_type {name: "${args.name}", click} and report login_ok or login_failed.`, rejected: 'Nothing changed: the old password is still current. Try vault_generate again with a policy that fits the site, or ask.', unknown: `The new password stays pending for ${USER_NAME} to check; tell them in a line.`, login_ok: 'Recorded: the new password works.', login_failed: `Recorded. Do not retry blindly: tell ${USER_NAME}; they can go back to the previous password on the Vault page.` }[args.outcome];
				return text(`${args.name}: ${r.state}${r.verified ? `, verified: ${r.verified}` : ''}. ${next}`);
			} catch (e) { return fail(e); }
		}, { alwaysLoad: true }),
		tool('vault_file', DESCRIPTIONS.vault_file, {
			name: NAME,
			ttl_min: z.number().optional().describe('Minutes before the file is removed, 1..120 (default 10)'),
			reason: REASON
		}, (args, extra) => use(live, 'mcp__build__vault_file', args, extra), { alwaysLoad: true })
	];
}
