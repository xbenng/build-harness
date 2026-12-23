// remote_connect and remote_hosts for a chat's Claude (lib/remoteconnect.mjs; Ben, 2026-12-02). Next to the desktop_* tools and,
// like them, always allowed: they open sessions only to hosts reachable from this box and only with a login Ben entered himself
// (a secret form, or the Desktop page's Remote computers sheet). Claude never handles a password: no tool here takes one.
// A login in the vault (private issue #41, lib/remote-vault.mjs) is a vault use for this chat: remoteHook() puts its first use in a chat on
// the usual vault card (Live.dangerHook), and remote_login_to_vault moves an old plain login file into the vault, on a card too.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { USER_NAME, USER_S, cap } from './site.mjs';
import { requestSecret } from './secrets.mjs';
import { PROTOS } from './remoteconnect.mjs';
import { deskShots, savedLine, withSaved } from './desk-shots.mjs';
import { vaultCheck, vaultCall } from './vault.mjs';
import { askCard, takeApproval, chatOf, out } from './vaulttools.mjs';
import { loginName } from './remote-vault.mjs';

export const REMOTE_TOOLS = ['mcp__build__remote_connect', 'mcp__build__remote_hosts', 'mcp__build__remote_login_to_vault'];
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
const SHEET = `the Desktop page's ⋯ settings → Remote computers in build`;
const desc = (h) => `${h.name}: ${PROTOS[h.protocol]} ${h.address}${h.port ? `:${h.port}` : ''}${h.user ? `, user ${h.domain ? `${h.domain}\\` : ''}${h.user}` : ''}${h.via ? (h.address === '127.0.0.1' ? `, through paired machine ${h.via}'s agent` : `, through tunnel machine ${h.via}`) : ''}; login ${h.login}${h.login === 'missing' ? '' : h.vault ? ' (in the vault)' : ' (a plain file: remote_login_to_vault moves it)'}${h.status?.msg && h.login !== 'missing' ? ` (${h.status.msg})` : ''}${h.tunnel ? `; also a tunnel desktop ${h.tunnel} (no login needed)` : ''}`;

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const who = (h) => `${h.name}, ${PROTOS[h.protocol]} ${h.address}${h.port ? `:${h.port}` : ''}${h.user ? ` as ${h.domain ? `${h.domain}\\` : ''}${h.user}` : ''}`;

// PreToolUse (Live.dangerHook): a remote_connect that will use a vault login asks the vault first, so Ben decides on the card before anything
// runs (the run it checks is the one connect makes: Remotes.feedFor); remote_login_to_vault always asks. null = let the call through.
export const remoteHook = (live, input) => hook(live, input).catch((e) => (input.tool_name === 'mcp__build__remote_login_to_vault' ? out('deny', `Could not check this move: ${e.message || e}`) : null)); // never a throw: the hook fails closed for every tool
async function hook(live, input) {
	const rem = live.mgr?.remotes, ti = input.tool_input || {};
	if (!rem?.vault || !['mcp__build__remote_connect', 'mcp__build__remote_login_to_vault'].includes(input.tool_name)) return null;
	const chat = oneLine(chatOf(live).title) || live.view.id.slice(0, 8);
	if (input.tool_name === 'mcp__build__remote_login_to_vault') {
		if (input.agent_id) return out('deny', 'Moving a login into the vault is for the chat itself, not a subagent.');
		let h; try { await rem.load(); h = rem.get(String(ti.host || '').trim().toLowerCase()); } catch (e) { return out('deny', String(e.message || e)); }
		if (h.vault) return out('deny', `${h.name}'s login is already in the vault (${h.vault}).`);
		// with the vault's Face ID stage on, this card's approval cannot be signed (the secret does not exist yet to bind it to): say so, ask nothing
		const s2 = await vaultCall({ op: 'stage2_status' }).then((r) => r.stage2?.use === true, () => false);
		if (s2) return out('deny', `The vault's Face ID stage is on, so a chat cannot move ${h.name}'s login: ${USER_NAME} sets the password again in the Remote computers sheet (it then goes to the vault) and removes the old file.`);
		const p = await rem.pub(h);
		return askCard(live, input, { name: loginName(h.name), mode: 'run', req: null, check: null, reason: [`${cap(USER_NAME)}, a chat wants to move a remote computer's saved login into the vault.`, `Chat: ${chat}`, `Computer: ${who(p)}`,
			`From: the plain file ${p.cred} (any chat can read it today)`, `To: the vault secret ${loginName(h.name)}. The vault compares its copy with the file; only then is the file overwritten and deleted.`,
			`Approving also lets this chat sign in to ${h.name} with it for 8 h (revoke it in the chat's Secrets sheet).`].join('\n') });
	}
	let h; try { h = await rem.savedFor(ti); } catch { return null; }
	if (!h) return null;
	const l = await rem.login(h);
	if (!l.exists || rem.state(h, l) === 'refused') return null; // connect itself answers need-login, refused or unavailable
	let req; try { req = { run: rem.feedFor(h) }; } catch { return null; } // never a throw here: the hook fails closed for every tool
	let check; try { check = await vaultCheck(h.vault, 'run', chatOf(live), req); } catch { return null; } // the use then fails and connect says why
	if (check.decision === 'deny') return out('deny', `the vault denies using ${h.name}'s login here: ${check.reason || 'policy'}`);
	if (check.decision !== 'ask') return null;
	const p = await rem.pub(h);
	return askCard(live, input, { name: h.vault, mode: 'run', req, check, reason: [`${cap(USER_NAME)}, a chat wants to sign in to a remote computer with its saved login.`, `Chat: ${chat}`, `Computer: ${who(p)}`,
		`Login: ${h.vault} in the vault. Build hands it to the ${PROTOS[h.protocol]} client on a desktop of this chat's; Claude never sees it.`, `Claude's reason: ${oneLine(ti.reason) || '(none given)'}`.slice(0, 340),
		check.reason ? `Vault: ${String(check.reason).slice(0, 200)}` : null, check.policy === 'ask-once-per-chat' ? `Approving lets this chat sign in to ${h.name} again without asking for 8 h (revoke it in the chat's Secrets sheet).` : null].filter(Boolean).join('\n') });
}

// tunnel machines (lib/tunnel-desk.mjs) need a private `tunnel` command: the tools mention them only when it is there and logged in (issue #33)
export const hasTunnels = (live) => Boolean(live?.mgr?.desktops?.tunnel?.ok && !live.mgr.desktops.tunnel.off);
export function remoteTools(live) {
	const tun = hasTunnels(live);
	const v = live.view;
	const rem = () => live.mgr.remotes;
	// the screen after connecting, also saved where Ben can open it (lib/desk-shots.mjs): { blocks, line }
	const shot = async (id) => {
		try { const jpg = await live.mgr.desktops.shot(id, { width: 1280, quality: 4 }); return { blocks: [{ type: 'image', data: jpg.toString('base64'), mimeType: 'image/jpeg' }], line: savedLine(await (live.mgr.deskShots || deskShots()).save(id, jpg)) }; }
		catch { return { blocks: [], line: '' }; }
	};
	const said = (s, p) => ({ content: [{ type: 'text', text: withSaved(s, p.line) }, ...p.blocks] });
	return [
		tool('remote_connect', `Open an RDP (Windows) or VNC (Mac, Linux) session to a computer on one of build's desktops, so ${USER_NAME} watches it live and you drive it with desktop_act / desktop_screenshot (coordinates = the remote screen's pixels: the client runs full screen; for VNC the desktop takes the remote screen's own size, e.g. a Mac's 3840x2486, so the screenshot this returns is scaled to 1280 px wide: multiply by the desktop's width / 1280 for coordinates, or use max_width on desktop_screenshot). One call: it starts or reuses a desktop, signs in with the login saved for that host, checks the outcome and returns a screenshot.${tun ? ` ${cap(USER_S)} tunnel machines with a desktop (t-<name> in desktop_list) need no RDP: naming one returns its id.` : ''} Logins are never yours to see or type: if one is missing this posts a secret form (${USER_NAME} saves it, then call again); a refused login is not retried until ${USER_NAME} enters a new one (account lockout guard). Never click "Yes" on a remote "another user is signed in" prompt without asking ${USER_NAME}. A saved host is used as saved: you cannot change its address, user, domain, port or protocol (${USER_NAME} does that in the Remote computers sheet); a new host you add always gets a login of its own. desktop_stop ends the session. Saved hosts: remote_hosts.`, {
			host: z.string().describe(`A saved host name (remote_hosts), ${tun ? 'a tunnel machine name, ' : ''}or a new host's address/name`),
			protocol: z.enum(['rdp', 'vnc']).optional().describe(tun ? 'For a new host (default rdp), or to force RDP to a tunnel machine (e.g. when its console is locked)' : 'For a new host (default rdp)'),
			address: z.string().optional().describe('For a new host when host is just its name: its address (e.g. office-pc.corp.example)'),
			user: z.string().optional().describe('User name (RDP: without the domain)'), domain: z.string().optional().describe('RDP domain, e.g. corp.example'),
			port: z.number().optional().describe('Only if not the default (3389 RDP, 5900 VNC)'),
			width: z.number().optional().describe('Desktop pixels (default 1280; RDP only: a VNC desktop takes the remote screen\'s size)'), height: z.number().optional().describe('Desktop pixels (default 800; RDP only)'),
			reason: z.string().optional().describe(`Why you need this computer, in one short line; shown on ${USER_S} approval card when its login is in the vault`)
		}, async (a, extra) => {
			const use = { chat: chatOf(live), ...takeApproval(live, extra), reason: oneLine(a.reason) || 'remote_connect' }; // the vault card the hook showed (remoteHook)
			if (!rem()) return text('Remote connections are not available on this server.', true);
			try {
				const r = await rem().connect(a, { session: v.id, by: 'tool', use });
				if (r.kind === 'tunnel') {
					if (/^[0-9a-f-]{36}$/.test(String(v.id))) { try { live.mgr.desktops.link(r.desktop.id, v.id, true); } catch {} }
					return said(`${r.desktop.display} is ${USER_S} tunnel machine ${r.desktop.id}: its own screen is there with no login (docked beside this chat). Drive it with desktop_act / desktop_screenshot (id "${r.desktop.id}"). If its console is locked or someone is on it over RDP, call again with protocol: "rdp".`, await shot(r.desktop.id));
				}
				if (r.kind === 'need-login') {
					const h = r.host;
					const posted = await requestSecret(live, { ...(r.vault ? { name: r.vault } : { path: r.path }), label: `${PROTOS[h.protocol]} password for ${h.name}`, passwords: true, site: h.address,
						note: `${h.protocol === 'rdp' ? `Windows password for ${h.domain ? `${h.domain}\\` : ''}${h.user || '(user name)'}` : `Login password${h.user ? ` for ${h.user}` : ''} (macOS: the Mac user's password)`} on ${h.address}. ${r.vault ? `Saved in the vault as ${r.vault}` : 'Saved on this build machine only, mode 600'}; Claude never sees it. You can change it later in ${SHEET}.` }, extra);
					return text(`No login is saved for ${h.name} yet.\n${posted.content?.[0]?.text || ''}\nWhen it is saved, call remote_connect again with host "${h.name}".`, posted.isError);
				}
				if (r.kind === 'need-user') return text(`${r.host.name} has no user name. Call again with user (and domain for a Windows domain account).`, true);
				if (r.kind === 'refused') return text(`${r.host.name}'s login was refused${r.msg ? ` (${r.msg})` : ''}, so it is not tried again until ${USER_NAME} enters a new password (lockout guard). Ask them to replace it in ${SHEET} (or say so and post a secret form ${r.host.vault ? `with name ${r.host.vault}` : `for ${r.host.cred}`} and replace: true); do not retry.`, true);
				if (r.kind === 'unavailable') return text(`${r.host.name}'s login is in the vault, and ${r.msg}. Ask ${USER_NAME} to start the vault; do not look for the password anywhere else.`, true);
				if (r.kind === 'failed') return text(`Could not connect to ${r.host.name}: ${r.msg}. The desktop was stopped.`, true);
				const d = r.desktop;
				const lines = [`${r.already ? 'Already connected' : r.state === 'connected' ? 'Connected' : 'Started (not confirmed yet: look before acting)'}: ${PROTOS[r.host.protocol]} session to ${r.host.name} on desktop :${d.id} (${d.width}x${d.height}), shown beside this chat in build.`,
					`Drive it with desktop_act and look with desktop_screenshot (id "${d.id}", or leave it out: it is this chat's newest). End it with desktop_stop.`,
					r.host.protocol === 'rdp' ? `Windows may show "another user is signed in" or a lock screen: never confirm disconnecting someone without asking ${USER_NAME}.` : null].filter(Boolean);
				return said(lines.join('\n'), await shot(d.id));
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('remote_hosts', `List the computers saved for remote_connect (name, protocol, address, user, whether a login is saved, refused or worked last time)${tun ? ` and ${USER_S} tunnel machines with a desktop` : ''}. No passwords.`, {}, async () => {
			if (!rem()) return text('Remote connections are not available on this server.', true);
			try {
				const hs = await rem().list(), ts = live.mgr.desktops.list().filter((d) => d.kind === 'tunnel');
				return text([hs.length ? `Saved hosts:\n${hs.map(desc).join('\n')}` : `No saved hosts yet (remote_connect with an address adds one; ${USER_NAME} can add them in ${SHEET}).`,
					ts.length ? `Tunnel machines with a desktop (no login): ${ts.map((d) => `${d.id} (${d.display})`).join(', ')}` : null].filter(Boolean).join('\n'));
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('remote_login_to_vault', `Move a saved remote computer's login from its plain file (~/.config/rdp|vnc/<host>.cred, which any chat can read) into the vault as remote/<host>; the file is overwritten and deleted once the vault's copy matches it. ${cap(USER_NAME)} approves it on a card. Only for hosts remote_hosts shows with "a plain file"; new logins already go to the vault. Never read the file yourself.`, {
			host: z.string().describe('A saved host name (remote_hosts)')
		}, async (a, extra) => {
			const use = { chat: chatOf(live), ...takeApproval(live, extra), reason: 'move this login into the vault' };
			if (!rem()) return text('Remote connections are not available on this server.', true);
			try {
				const r = await rem().toVault(String(a.host || '').trim().toLowerCase(), use);
				if (!r.moved) return text(`Not moved: ${r.msg}. The vault's copy was taken out again; the file and the saved host are as they were.`, true);
				return text(`Moved ${r.host.name}'s login into the vault as ${r.vault}${r.fileRemoved ? '; the file was overwritten and deleted' : r.kept ? `; the file was left (${r.kept})` : ''}. remote_connect now signs in with the vault's copy.`);
			} catch (e) { return text(String(e.message || e), true); }
		})
	];
}
