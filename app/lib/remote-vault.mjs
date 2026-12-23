// Remote computers' logins in the secrets vault (private issue #41, audit SECA-2, 2026-12-22). Before this a host's password was a plain
// mode-600 file under ~/.config/<rdp|vnc>/, readable by every chat with one `cat`: a single prompt injection reached a domain password.
// Now it is the vault secret remote/<host> (lib/vault.mjs; the daemon: workspace/build-vault, PROTOCOL.md), and build never holds it:
//   - Connect: build starts the client unit with remote-run.sh reading the password from a FIFO in a private 0700 folder, then asks the
//     vault to `use` the secret with a short run (`cat > FIFO`, the value on its stdin). The value goes vault -> cat -> FIFO -> the client.
//   - Test (RDP +auth-only): the vault runs FreeRDP itself with the value on stdin; its scrubbed output says refused / ok.
// A `use` always acts for a chat: the chat that called remote_connect (its first use asks Ben on the usual vault card; lib/remotetools.mjs
// remoteHook) or, for Ben's own taps in the Remote computers sheet, SHEET_CHAT with approved: true (the tap is the approval; its grant is
// revoked right after; with the vault's stage 2 on, the sheet cannot sign one and its error says to connect from a chat). The FIFO path is fixed per host so the run the card
// approves is the run that happens (stage 2 binds argv); one attempt per host at a time (Remotes.busy) keeps it free.
// Trust is the vault's stage 1: a process running as Ben could still open the FIFO first; what this removes is the plain file any chat reads.
import { promises as fs } from 'node:fs';
import { vaultList, vaultCall, vaultUse, vaultRevoke, vaultGrants, VaultError } from './vault.mjs';
// put and delete wait up to a minute: with the Bitwarden backend a save took longer than vaultCall's 5 s, so build gave up on a put the vault
// then made (2026-12-23, the first real move)
const SLOW = { timeoutMs: 60_000 };
const slowPut = (p) => vaultCall({ op: 'put', ...p }, SLOW), slowDelete = (name) => vaultCall({ op: 'delete', name }, SLOW);

export const loginName = (host) => `remote/${host}`;
// Ben's taps in the sheet act for this pseudo chat (the vault wants a chat id for every use; its grants show under this title)
export const SHEET_CHAT = { id: '00000000-0000-4000-8000-000000000000', title: 'Remote computers sheet' };
const PATHS = '/usr/local/bin:/usr/bin:/bin';
// the run that feeds a FIFO (what the approval card describes and stage 2 signs): fixed but for the FIFO's path
export const feedRun = (fifo) => ({ argv: ['/bin/sh', '-c', 'cat > "$1"', 'remote-login', fifo], cwd: '/', env: { PATH: PATHS }, inject: { how: 'stdin' }, timeout_s: 40 });
// FreeRDP +auth-only with the value on stdin plus the newline FreeRDP needs; OPENSSL_CONF through env(1): the vault passes few variables
export const testRun = (bin, args, { opensslConf = '', env = {} } = {}) => ({ argv: ['/bin/sh', '-c', '{ cat; echo; } | exec "$@"', 'remote-test', ...(opensslConf ? ['env', `OPENSSL_CONF=${opensslConf}`] : []), bin, ...args], cwd: '/', env: { PATH: PATHS, ...env }, inject: { how: 'stdin' }, timeout_s: 45 });
// how a use is approved: a Face ID assertion (stage 2), Ben's tap (approved), or nothing (a live grant, else needs_approval)
const how = (ctx) => (ctx?.assertion ? { assertion: ctx.assertion } : ctx?.approved ? { approved: true } : {});

// The adapter Remotes uses (tests pass a fake with the same shape). `list` is cached 2 s: one sheet refresh asks once, not per host.
export function vaultLogins({ list = vaultList, put = slowPut, del = slowDelete, use = vaultUse, revoke = vaultRevoke, grants = vaultGrants } = {}) {
	let cache = null;
	const all = () => {
		if (cache && Date.now() - cache.at < 2000) return cache.p;
		const p = list(); cache = { at: Date.now(), p }; p.catch(() => { if (cache?.p === p) cache = null; });
		return p;
	};
	return {
		// { name, created, rotated, ... } or null; throws a VaultError (down: true) when the vault is not running. fresh: past the cache
		// (the checks that guard a login: a name taken a moment ago, the migration's "already there")
		meta: async (name, { fresh = false } = {}) => { if (fresh) cache = null; return (await all()).find((s) => s.name === name) || null; },
		available: () => all().then(() => true, () => false),
		put: (name, value, { label = '', replace = false, form = false } = {}) => { cache = null; return put({ name, value, label, kind: 'password', replace, ...(replace && form ? { form: true } : {}) }); },
		del: (name) => { cache = null; return del(name); },
		// every chat's grant on this login (its host now points somewhere else: a grant was given for the old address); how many went
		revokeAll: async (name) => { let n = 0; for (const g of (await grants()).filter((x) => x.name === name)) { await revoke(g.chat, name); n++; } return n; },
		// one use in run mode, acting for ctx.chat ({id, title}); answers the vault's {exit, stdout, stderr}. ctx.once (Ben's tap in the sheet):
		// the grant an approved use makes (ask-once-per-chat) is revoked again, so the next tap is approved on its own and nothing lingers
		run: async (name, run, ctx = {}) => {
			const chat = ctx.chat || SHEET_CHAT;
			try { return await use({ name, mode: 'run', run, ...how(ctx), ...(ctx.reason ? { reason: String(ctx.reason).slice(0, 300) } : {}) }, chat, { timeoutS: run.timeout_s }); }
			finally { if (ctx.once) await revoke(chat.id, name).catch(() => {}); }
		}
	};
}

// What a failed use means for the caller, in words for Ben or Claude (never a value: the vault never sends one)
export function useError(e) {
	if (!(e instanceof VaultError)) return String(e?.message || e);
	if (e.code === 'needs_approval') return 'the vault has not approved using this login here yet (with the vault\'s Face ID stage on, connect from a chat with remote_connect and approve its card)';
	if (e.code === 'denied') return `the vault denied using this login: ${e.message}`;
	if (e.down) return 'the vault is not running, so the saved login cannot be used';
	return `the vault: ${e.message}`;
}

// a fresh FIFO (mode 600) in a 0700 folder; an old one at that path (a crashed attempt) is replaced
export async function makeFifo(dir, file, mkfifo) {
	await fs.mkdir(dir, { recursive: true, mode: 0o700 }); await fs.chmod(dir, 0o700);
	await fs.rm(file, { force: true });
	await mkfifo(file);
	return file;
}
