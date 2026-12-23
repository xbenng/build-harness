// RDP and VNC sessions on build's desktops (Ben, 2026-12-02: "Can we add an RDP and VNC tool to build harness?", then "yes build
// this"; proposal docs/research/2026-12-02-remote-connect-proposal.md, option B, plus "managing rdp creds and vnc creds from the build
// ui"). One call (the remote_connect tool, lib/remotetools.mjs, or Connect in the Desktop page's Remote computers sheet) starts a
// desktop (lib/desktop.mjs), runs xfreerdp3 or TigerVNC's vncviewer full screen on it with the login fed from the host's mode-600
// file by lib/remote-run.sh (never on a command line), watches the client's log for the known outcomes, and leaves the desktop for
// desktop_act / desktop_screenshot and Ben's view. Tunnel machines with a desktop need none of it: the call names their t-<name> tab.
//
// Saved hosts (no secrets) are a JSON file (REMOTE_HOSTS, default ~/.config/build/remote-hosts.json): address, protocol, port, user,
// domain, where the login is, and the last outcome. Where the login is (private issue #41, 2026-12-22): the vault secret remote/<host>
// (`vault` on the host; lib/remote-vault.mjs: build never holds the value, a vault run hands it to the client through a FIFO), the default
// for every new host while the vault runs; or, for hosts saved before and servers with no vault (REMOTE_LOGINS=file), a login file
// (`cred`): one line (the password; user and domain from the host) or two (line 1 DOMAIN\user, user@domain or user; line 2 the
// password: the shape chats used before this existed). toVault() moves a file into the vault and deletes it once the copy checks out.
// Lockout guard: a refused login marks the host, and nothing tries it again until the password changes (the file's or the secret's time).
import { spawn, execFile } from 'node:child_process';
import { promises as fs, constants as FS } from 'node:fs';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './term.mjs';
import { checkTarget, secretBody, writeSecret, secretRoots } from './secrets.mjs';
import { DESK_SLICE } from './desktop.mjs';
import { killGroup } from './desktop-drivers.mjs';
import { pidStarted, procStart, procGroup } from './proc-id.mjs';
import { rdpForward } from './machine-rdp.mjs';
import { loginName, feedRun, testRun, useError, makeFifo } from './remote-vault.mjs';

const RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'remote-run.sh');
export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const ADDR_RE = /^(?!-)[A-Za-z0-9._-]{1,253}$/, IP6_RE = /^[0-9A-Fa-f:]{2,45}$/;
const WHO_RE = /^(?![-\s])[^\u0000-\u001f\u007f"/\\[\]:;|=,+*?<>@]{1,64}$/; // a Windows or Mac user or domain name (spaces allowed: "lab user")
export const PROTOS = { rdp: 'RDP', vnc: 'VNC' };
const err = (status, msg) => Object.assign(new Error(msg), { status });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 15_000, ...opts }, (e, out) => (e ? reject(e) : resolve(String(out)))));
// what the clients log (checked against real runs, 2026-12-02: FreeRDP 3 against freerdp-shadow-cli3, TigerVNC 1.16 against Xvnc)
// (FreeRDP's INFO lines go to stdout, block-buffered into a file: the clients run under `stdbuf -oL` so they arrive as they happen)
const RDP_OK = /\[gdi_init_ex\]|dvcman_load_addin|Loaded fake backend for rdpsnd/;
const VNC_OK = /Enabling continuous updates|Using pixel format|Pixel format:/;
// VNC fit (fit() below): the desktop the viewer first opens on, larger than most remote screens and within the page's canvas limit
const PROBE = { w: 5120, h: 3200 };
const REFUSED = [[/ERRCONNECT_(LOGON_FAILURE|AUTHENTICATION_FAILED|WRONG_PASSWORD)|Authentication failed/i, 'the login was refused (wrong user name or password)'],
	[/ERRCONNECT_ACCOUNT_LOCKED_OUT/, 'the account is locked out'], [/ERRCONNECT_ACCOUNT_DISABLED/, 'the account is disabled'],
	[/ERRCONNECT_(PASSWORD_EXPIRED|PASSWORD_MUST_CHANGE|PASSWORD_CERTAINLY_EXPIRED)/, 'the password has expired: change it on the machine first'],
	[/ERRCONNECT_ACCOUNT_RESTRICTION|ERRCONNECT_LOGON_TYPE_NOT_GRANTED|ERRCONNECT_INSUFFICIENT_PRIVILEGES/, 'this account may not sign in remotely']];
const FAILED = [[/ERRCONNECT_DNS_NAME_NOT_FOUND|Name or service not known|getaddrinfo/i, 'the address does not resolve from this machine (a .lan or full domain name may be needed)'],
	[/ERRCONNECT_CONNECT_(TRANSPORT_)?FAILED|Connection refused|No route to host|Unable to connect|timed out/i, 'nothing answered at that address and port'],
	[/ERRCONNECT_[A-Z_]+/, null]];
// +auth-only success as FreeRDP logs it: 3.10 (Debian's, in the Docker image) prints "Authentication only, exit status 1" (1 = signed in) and still
// exits non-zero (131), so the exit code alone called a good login "failed" (David, 2026-12-16; reproduced against a shadow server). A wrong
// password logs ERRCONNECT_LOGON_FAILURE with "exit status 0", which fromLog already reads as refused first.
export const AUTH_ONLY_OK = /Authentication only, exit status 1\b/;
export const fromLog = (txt) => {
	for (const [re, msg] of REFUSED) if (re.test(txt)) return { state: 'refused', msg };
	for (const [re, msg] of FAILED) { const m = re.exec(txt); if (m && !/CONNECT_CANCELLED/.test(m[0])) return { state: 'failed', msg: msg || m[0] }; }
	return null;
};
// line 1 of a two-line login file: DOMAIN\user, user@domain or user
export const whoOf = (l) => { const s = String(l || '').trim(); const b = s.indexOf('\\'); if (b > 0) return { domain: s.slice(0, b), user: s.slice(b + 1) }; const a = s.lastIndexOf('@'); return a > 0 ? { user: s.slice(0, a), domain: s.slice(a + 1) } : { user: s, domain: '' }; };

export class Remotes {
	constructor({ file, credDir, home = os.homedir(), desktops, tunnel = null, systemd = true, freerdp = 'xfreerdp3', vncviewer = 'vncviewer', dataDir = null, off = false, roots = null, opensslConf = '', vault = null, fifoDir = null } = {}) {
		Object.assign(this, { file, credDir: credDir || path.join(home, '.config'), home, desktops, tunnel, systemd, freerdp, vncviewer, dataDir, off, vault });
		this.fifoDir = fifoDir || (desktops?.dir ? path.join(desktops.dir, 'logins') : null); // the FIFOs a vault login reaches its client through
		this.rdpEnv = opensslConf ? { OPENSSL_CONF: opensslConf } : {}; // FreeRDP only: OpenSSL's legacy provider for NTLM's MD4/RC4 (lib/config.mjs FREERDP_OPENSSL_CONF)
		this.roots = roots || [...secretRoots(), this.credDir]; // where a login file may be: a secret form's places, and this server's own login folder
		this.fwd = new Map(); // desktop id -> a paired machine's RDP forward (lib/machine-rdp.mjs)
		this.hosts = new Map(); this.loaded = null; this.busy = new Map(); this.writing = Promise.resolve(); // busy: name -> {what, p}, one login attempt per host at a time (review)
		if (desktops) desktops.remoteKill = (r) => this.killClient(r); // a desktop that stops takes its client with it
	}
	tilde(p) { return p.startsWith(this.home + path.sep) ? `~${p.slice(this.home.length)}` : p; }
	abs(p) { return p.startsWith('~/') ? path.join(this.home, p.slice(2)) : p; }
	load() {
		return (this.loaded ||= fs.readFile(this.file, 'utf8').then((t) => {
			let j; try { j = JSON.parse(t); } catch (e) { this.bad = true; console.error(`[remote] hosts file unreadable (${e.message}); it is kept as .bad-<time> at the next save`); return; }
			for (const [n, h] of Object.entries(j?.hosts || {})) if (NAME_RE.test(n) && h && PROTOS[h.protocol]) this.hosts.set(n, { ...h, name: n });
		}, (e) => { if (e.code !== 'ENOENT') console.error('[remote] hosts file', e.message); }));
	}
	save() {
		const out = { version: 1, hosts: Object.fromEntries([...this.hosts].map(([n, h]) => { const { name, ...rest } = h; return [n, rest]; })) };
		return (this.writing = this.writing.then(async () => {
			await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
			if (this.bad) { this.bad = false; await fs.copyFile(this.file, `${this.file}.bad-${Date.now()}`).catch(() => {}); }
			const tmp = `${this.file}.${process.pid}.tmp`;
			await fs.writeFile(tmp, JSON.stringify(out, null, 1) + '\n', { mode: 0o600 }); await fs.rename(tmp, this.file);
		}).catch((e) => console.error('[remote] save', e.message)));
	}
	get(name) { const h = this.hosts.get(String(name)); if (!h) throw err(404, `no saved host "${name}"`); return h; }
	defaultCred(name, protocol) { return path.join(this.credDir, protocol, `${name}.cred`); }
	// the login file: there or not, when it changed, one or two lines; the value is read here and goes nowhere but the clients' stdin
	async login(h) {
		if (h.vault) { // in the vault: whether it is there and when it was last set (the lockout guard's "changed"); never the value
			const m = this.vault ? await this.vault.meta(h.vault).then((x) => x || false, () => null) : null;
			return m == null ? { exists: false, down: true, vault: h.vault } : { exists: Boolean(m), vault: h.vault, mtime: m ? m.rotated || m.created || 0 : undefined, two: false, who: null, loose: false };
		}
		const p = this.abs(h.cred);
		const st = await fs.lstat(p).catch(() => null);
		if (!st?.isFile()) return { exists: false, path: p };
		const lines = (await fs.readFile(p, 'utf8')).replace(/\r/g, '').replace(/\n+$/, '').split('\n');
		return { exists: true, path: p, mtime: st.mtimeMs, two: lines.length >= 2, who: lines.length >= 2 ? whoOf(lines[0]) : null, pw: lines.length >= 2 ? lines[1] : lines[0], loose: (st.mode & 0o077) !== 0 };
	}
	// missing | refused (until the file changes) | ok (last test or connect worked) | failed (could not reach it) | saved (never tried)
	state(h, l) {
		if (l.down) return 'unavailable'; // a vault login while the vault is not running
		if (!l.exists) return 'missing';
		const s = h.status || {};
		const same = s.mtime != null ? l.mtime === s.mtime : !(l.mtime > s.at); // the outcome is about this very file
		if (s.state === 'refused' && same) return 'refused';
		if (!same) return 'saved';
		return s.state === 'ok' || s.state === 'failed' ? s.state : 'saved';
	}
	async pub(h) {
		const l = await this.login(h);
		return { name: h.name, address: h.address, protocol: h.protocol, port: h.port || null, user: h.user || (l.who?.user ?? null), domain: h.domain || (l.who?.domain || null), via: h.via || null,
			cred: h.vault ? null : this.tilde(this.abs(h.cred)), vault: h.vault || null, login: this.state(h, l), loginSaved: l.mtime || null, status: h.status || null, loose: Boolean(l.loose), tunnel: this.tunnelDesk(h.name)?.id || null };
	}
	async list() { await this.load(); return Promise.all([...this.hosts.values()].sort((a, b) => a.name.localeCompare(b.name)).map((h) => this.pub(h))); }
	clients() { return { rdp: this.freerdp, vnc: this.vncviewer }; }

	// add or change a saved host (Ben's sheet, or remote_connect with an address); never the password itself
	async upsert(b, { by = 'user' } = {}) {
		await this.load();
		const name = String(b.name || '').trim().toLowerCase();
		if (!NAME_RE.test(name)) throw err(400, 'name: lower-case letters, digits, dot, dash or underscore (e.g. office-pc)');
		const old = this.hosts.get(name);
		const protocol = b.protocol ?? old?.protocol ?? 'rdp';
		if (!PROTOS[protocol]) throw err(400, 'protocol is rdp or vnc');
		const address = String(b.address ?? old?.address ?? '').trim();
		if (!ADDR_RE.test(address) && !IP6_RE.test(address)) throw err(400, 'address: a host name or IP address (no spaces, not starting with -)');
		const port = b.port == null || b.port === '' ? (old && b.port === undefined ? old.port : null) : Number(b.port);
		if (port != null && !(Number.isInteger(port) && port > 0 && port < 65536)) throw err(400, 'port: 1 to 65535');
		const who = (k) => { const v = b[k] === undefined ? old?.[k] || '' : String(b[k] || '').trim(); if (v && !WHO_RE.test(v)) throw err(400, `${k}: up to 64 characters, no control characters, quotes, slashes, colons or @`); return v; };
		const user = who('user'), domain = protocol === 'rdp' ? who('domain') : '';
		const via = b.via === undefined ? old?.via || '' : String(b.via || '').trim();
		if (via && !/^[A-Za-z0-9._-]{1,64}$/.test(via)) throw err(400, 'via: a tunnel machine name');
		let cred = old?.cred || this.tilde(this.defaultCred(name, protocol));
		// a new host's login goes to the vault while it runs (b.vault: connect's own pick); a file Ben names stays a file
		let vault = b.cred ? null : old ? old.vault || null : this.vault && (await this.vault.available()) ? b.vault || loginName(name) : null;
		if (b.cred) { const t = await checkTarget(String(b.cred), { cwd: this.home, dataDir: this.dataDir, home: this.home, roots: this.roots }); cred = this.tilde(t.path); }
		else if (old && old.protocol !== protocol && old.cred === this.tilde(this.defaultCred(name, old.protocol))) cred = this.tilde(this.defaultCred(name, protocol));
		const h = { ...(old || {}), name, address, protocol, port, user, domain, via, cred, ...(vault ? { vault } : {}), added: old?.added || Date.now(), by: old?.by || by };
		if (!vault) delete h.vault;
		// the old outcome no longer says anything, except a refusal: only a new password lifts that (lockout guard; review)
		if (old && h.status?.state !== 'refused' && (old.address !== address || old.user !== user || old.domain !== domain || old.protocol !== protocol)) delete h.status;
		this.hosts.set(name, h); await this.save();
		// a vault login now sent somewhere else: the grants chats hold were approved for the old destination, so they go (review)
		if (old?.vault && vault === old.vault && this.vault && ['address', 'port', 'protocol', 'user', 'domain', 'via'].some((k) => String(old[k] ?? '') !== String(h[k] ?? ''))) await this.vault.revokeAll(old.vault).then((n) => n && console.log(`[remote] ${name}: ${n} grant(s) on ${old.vault} revoked (its destination changed)`), (e) => console.error(`[remote] ${name}: could not revoke grants on ${old.vault} (${e.message})`));
		console.log(`[remote] ${old ? 'changed' : 'added'} ${name} (${protocol} ${address}${port ? `:${port}` : ''}) by ${by}`);
		return this.pub(h);
	}
	// Ben's password from the sheet: written like a secret form (lib/secrets.mjs: new 0600 file, renamed into place); write-only
	async setPassword(name, value) {
		const h = this.get(name);
		if (h.vault) { // Ben typed it in the sheet (form: true: the vault's stage 2 trusts a replace he typed himself)
			if (!this.vault) throw err(503, 'the vault is not available on this server');
			await this.vault.put(h.vault, secretBody(value), { label: `${PROTOS[h.protocol]} password for ${h.name}`, replace: true, form: true }).catch((e) => { throw err(e.down ? 503 : 500, useError(e)); });
			h.status = { state: 'saved', at: Date.now() }; await this.save();
			console.log(`[remote] password replaced for ${name} (vault)`);
			return this.pub(h);
		}
		const t = await checkTarget(this.abs(h.cred), { cwd: this.home, dataDir: this.dataDir, home: this.home, roots: this.roots });
		const l = await this.login(h);
		if (l.two && !h.user && l.who) { h.user = l.who.user; h.domain = h.protocol === 'rdp' ? l.who.domain : ''; } // the user was only in the old file's line 1
		await writeSecret(t.path, secretBody(value), { replace: true });
		h.status = { state: 'saved', at: Date.now() }; await this.save();
		console.log(`[remote] password replaced for ${name}`);
		return this.pub(h);
	}
	async remove(name, { forget = false } = {}) {
		const h = this.get(name);
		this.hosts.delete(h.name); await this.save();
		let forgot = false, kept = null;
		if (forget && h.vault) {
			if ([...this.hosts.values()].some((o) => o.vault === h.vault)) kept = `another saved host uses ${h.vault}, so it was left`;
			else if (!this.vault) kept = `the vault is not available, so ${h.vault} was left in it`;
			else forgot = await this.vault.del(h.vault).then(() => true, (e) => { kept = `${h.vault} was left in the vault (${useError(e)})`; return false; });
		} else if (forget) ({ forgot, kept } = await this.forgetFile(this.abs(h.cred)));
		console.log(`[remote] removed ${h.name}${forgot ? ' and its login' : ''}`);
		return { removed: h.name, forgot, ...(kept ? { kept } : {}) };
	}
	// a login file: overwritten and removed, if it is one of build's own (rdp|vnc/*.cred under credDir) and no saved host uses it
	async forgetFile(p) {
		const rel = path.relative(this.credDir, p);
		if (rel.startsWith('..') || path.isAbsolute(rel) || !/^(rdp|vnc)\/[^/]+\.cred$/.test(rel.split(path.sep).join('/'))) return { forgot: false, kept: `${this.tilde(p)} is not one of build's own login files (${this.tilde(this.credDir)}/rdp|vnc/*.cred), so it was left` };
		if ([...this.hosts.values()].some((o) => !o.vault && this.abs(o.cred) === p)) return { forgot: false, kept: `another saved host uses ${this.tilde(p)}, so it was left` };
		const st = await fs.lstat(p).catch(() => null);
		if (!st?.isFile()) return { forgot: false, kept: null };
		const fh = await fs.open(p, FS.O_WRONLY | FS.O_NOFOLLOW); try { await fh.write(Buffer.alloc(st.size)); await fh.sync(); } finally { await fh.close(); }
		await fs.unlink(p);
		return { forgot: true, kept: null };
	}
	// Move a host's login file into the vault (private issue #41): put it as remote/<host>, have the vault compare its copy with the file
	// (a run that gets the value on stdin and exits 0 only when it equals the file's password line), and only then point the host at the
	// vault and overwrite and remove the file. A failed check deletes the new secret again and leaves everything as it was.
	// `use` acts for a chat ({chat, approved | assertion}): the compare is a use, so it needs Ben's approval like any other.
	async toVault(name, use = {}) {
		await this.load();
		const h = this.get(name);
		if (h.vault) throw err(409, `${h.name}'s login is already in the vault (${h.vault})`);
		if (!this.vault || !(await this.vault.available())) throw err(503, 'the vault is not running on this server');
		const l = await this.login(h);
		if (!l.exists) throw err(409, `${h.name} has no login file to move (${this.tilde(l.path)})`);
		if (!l.pw) throw err(409, `${h.name}'s login file has no password line`);
		const vname = loginName(h.name);
		// already there (an earlier move whose put the vault made after build stopped waiting): the compare below decides; a copy that does
		// not match is not ours to delete. A put that fails but left the secret behind is ours, and the compare checks it too
		let had = Boolean(await this.vault.meta(vname, { fresh: true }));
		const t0 = Date.now();
		if (!had) await this.vault.put(vname, l.pw, { label: `${PROTOS[h.protocol]} password for ${h.name}` }).catch(async (e) => { const m = await this.vault.meta(vname, { fresh: true }).catch(() => null); if (!(m && (m.created || 0) >= t0 - 2000)) throw err(e.down ? 503 : 500, useError(e)); }); // left behind by THIS put (made after it started)
		const line = l.two ? '2' : '1';
		const check = { argv: ['/bin/sh', '-c', 'v=$(cat); f=$(sed -n "$2p" "$1" | tr -d "\\r"); [ -n "$v" ] && [ "$v" = "$f" ]', 'remote-verify', l.path, line], cwd: '/', env: { PATH: '/usr/bin:/bin' }, inject: { how: 'stdin' }, timeout_s: 20 };
		const why = await this.vault.run(vname, check, use).then((r) => (r.exit === 0 ? null : 'the vault\'s copy did not match the file'), (e) => useError(e));
		if (why && had) return { moved: false, msg: `${why}; ${vname} was already in the vault before this move, so it was left there`, host: await this.pub(h) };
		if (why) { await this.vault.del(vname).catch((e) => console.error(`[remote] ${h.name}: could not take ${vname} back out (${e.message})`)); return { moved: false, msg: why, host: await this.pub(h) }; }
		if (l.two && !h.user && l.who) { h.user = l.who.user; h.domain = h.protocol === 'rdp' ? l.who.domain : ''; } // line 1 named the user
		h.vault = vname;
		const nl = await this.login(h);
		if (h.status && (h.status.mtime != null || h.status.state === 'refused') && nl.mtime != null) h.status.mtime = nl.mtime; // the same password: its outcome (a refusal above all) carries over
		await this.save();
		const f = await this.forgetFile(l.path);
		console.log(`[remote] ${h.name}: login moved into the vault as ${vname}${f.forgot ? ', file removed' : ''}`);
		return { moved: true, vault: vname, fileRemoved: f.forgot, ...(f.kept ? { kept: f.kept } : {}), host: await this.pub(h) };
	}
	// mtime: the login file the attempt used. A refusal is never overwritten by an outcome for that same file (a VNC probe, a late answer)
	setStatus(h, state, msg = null, mtime = null) {
		const s = h.status;
		if (s?.state === 'refused' && state !== 'refused' && (mtime == null || s.mtime == null || mtime === s.mtime)) return;
		h.status = { state, at: Date.now(), ...(mtime != null ? { mtime } : {}), ...(msg ? { msg: String(msg).slice(0, 200) } : {}) }; this.save();
	}
	// a paired machine by id (a host's via), or null; machineScreen: a Windows machine's screen with Remote Desktop on, by its name or id
	paired(id) { return this.desktops?.paired?.()?.get(String(id)) || null; }
	machineScreen(name) { const n = String(name).toLowerCase(); return this.desktops?.list().find((d) => d.kind === 'machine' && d.machine?.rdp && !d.machine.virtual && [d.id, `m-${d.machine.id}`, d.machine.id, String(d.machine.name).toLowerCase()].includes(n)) || null; }
	tunnelDesk(name) { const n = String(name).toLowerCase(); return this.desktops?.list().find((d) => d.kind === 'tunnel' && (d.id === `t-${n}` || String(d.display).toLowerCase() === n)) || null; }

	// Test: RDP signs in and out at once (+auth-only: no session, nobody bumped); VNC only says what the server offers
	async test(name, { use = {} } = {}) {
		const h = this.get(name);
		if (this.busy.has(h.name)) throw err(409, `a login for ${h.name} is already being tried; wait for it`);
		const p = this.testNow(h, use).finally(() => this.busy.delete(h.name));
		this.busy.set(h.name, { what: 'test', p });
		return p;
	}
	async testNow(h, use = {}) {
		const name = h.name, l = await this.login(h);
		if (h.protocol === 'vnc') return this.probeVnc(h, l.mtime ?? null);
		if (l.down) throw err(503, `${name}'s login is in the vault, which is not running`);
		if (!l.exists) throw err(409, `no login saved for ${name}`);
		if (this.state(h, l) === 'refused') throw err(409, `${name}'s login was refused at ${new Date(h.status.at).toLocaleString()}; replace the password before trying again (lockout guard)`);
		const who = this.who(h, l);
		if (!who.user) throw err(409, `${name} has no user name: add one`);
		if (h.via) throw err(409, `${name} is reached through the tunnel; Connect tests it`);
		const args = [`/v:${this.target(h)}`, `/u:${who.user}`, ...(who.domain ? [`/d:${who.domain}`] : []), '/from-stdin:force', ...RDP_TEST];
		if (l.vault) { // the vault runs FreeRDP with the value on stdin; nothing was tried when the use itself fails
			let r; try { r = await this.vault.run(h.vault, testRun(this.freerdp, args, { opensslConf: this.rdpEnv.OPENSSL_CONF, env: { HOME: this.home } }), use); } catch (e) { return { state: 'failed', msg: useError(e), host: await this.pub(h) }; }
			return this.tested(h, l, { code: r.exit, buf: `${r.stdout || ''}\n${r.stderr || ''}` });
		}
		const out = await new Promise((resolve) => {
			const p = spawn(this.freerdp, args,
				{ env: cleanEnv({ DISPLAY: '', ...this.rdpEnv }), stdio: ['pipe', 'pipe', 'pipe'] });
			let buf = ''; const add = (d) => { buf = (buf + d).slice(-65536); };
			p.stdout.on('data', add); p.stderr.on('data', add);
			const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 30_000);
			p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, buf: `could not run ${this.freerdp}: ${e.message}` }); });
			p.on('close', (code) => { clearTimeout(t); resolve({ code, buf }); });
			p.stdin.on('error', () => {}); p.stdin.end(`${l.pw}\n`);
		});
		return this.tested(h, l, out);
	}
	async tested(h, l, out) {
		const name = h.name;
		const r = fromLog(out.buf) || (out.code === 0 || AUTH_ONLY_OK.test(out.buf) ? { state: 'ok', msg: 'signed in and out (test only: no session was opened)' } : { state: 'failed', msg: out.buf.trim().split('\n').at(-1)?.slice(0, 160) || `exit ${out.code}` });
		this.setStatus(h, r.state, r.msg, l.mtime);
		console.log(`[remote] test ${name}: ${r.state}`);
		return { ...r, host: await this.pub(h) };
	}
	// the server's security types, without signing in (macOS offers 30 = its own login, which TigerVNC calls DH, and 2 = a VNC password)
	probeVnc(h, mtime = null) {
		return new Promise((resolve) => {
			const s = net.connect({ host: h.address, port: h.port || 5900, timeout: 8000 });
			let buf = Buffer.alloc(0), sent = false;
			const done = (state, msg, types = null) => { s.destroy(); this.setStatus(h, state, msg, mtime); resolve({ state, msg, types }); }; // never lifts a refusal (setStatus)
			s.on('timeout', () => done('failed', 'nothing answered at that address and port'));
			s.on('error', (e) => done('failed', `could not reach it (${e.code || e.message})`));
			s.on('data', (d) => {
				buf = Buffer.concat([buf, d]);
				if (!sent && buf.length >= 12) { if (!/^RFB \d{3}\.\d{3}\n$/.test(buf.subarray(0, 12).toString('latin1'))) return done('failed', 'that is not a VNC server'); s.write('RFB 003.008\n'); sent = true; buf = buf.subarray(12); }
				if (sent && buf.length >= 1 && buf.length >= 1 + buf[0]) {
					const types = [...buf.subarray(1, 1 + buf[0])], names = { 1: 'no password', 2: 'VNC password', 30: 'macOS login (user + password)', 16: 'Tight', 18: 'TLS', 19: 'VeNCrypt' };
					const can = types.some((t) => [1, 2, 30, 19].includes(t));
					done(can ? 'ok' : 'failed', `${can ? 'reachable' : 'reachable, but no login type this viewer speaks'}; it offers ${types.map((t) => names[t] || `type ${t}`).join(', ') || 'nothing'} (the password itself is checked on Connect)`, types);
				}
			});
		});
	}
	who(h, l) { return { user: h.user || l.who?.user || '', domain: h.domain || (h.protocol === 'rdp' ? l.who?.domain : '') || '' }; }
	target(h, port = null) { const a = IP6_RE.test(h.address) && h.address.includes(':') ? `[${h.address}]` : h.address; const p = port || h.port; return h.protocol === 'vnc' ? `${a}::${p || 5900}` : `${a}${p ? `:${p}` : ''}`; }

	/* Connect: one call from a chat (remote_connect) or the sheet. Answers {kind: 'tunnel'|'need-login'|'refused'|'remote', ...}. */
	// the saved host a remote_connect call will sign in to with a vault login (its approval card: lib/remotetools.mjs), else null
	async savedFor(a = {}) {
		await this.load();
		const name = String(a.host || a.name || '').trim().toLowerCase();
		if (!name || (!a.protocol && !a.address && this.tunnelDesk(name))) return null;
		let h = this.hosts.get(name);
		if (!h && !a.address) { const ms = this.machineScreen(name); if (ms) h = this.hosts.get(machineName(ms)); }
		if (!h) h = this.hosts.get(NAME_RE.test(name) ? name : String(a.address || name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63)); // as connect() names it
		return h?.vault ? h : null;
	}
	fifoOf(h) { return path.join(this.fifoDir, `${h.name}.fifo`); }
	feedFor(h) { return feedRun(this.fifoOf(h)); }
	// `use`: who the vault login is used for ({chat, approved | assertion}; lib/remote-vault.mjs)
	async connect(a = {}, { session = null, by = 'tool', use = {} } = {}) {
		if (this.off) throw err(503, 'remote connections are turned off on this server (REMOTE_CONNECT=0)');
		await this.load();
		let name = String(a.host || a.name || '').trim().toLowerCase();
		if (!name) throw err(400, 'host: a saved name or an address');
		if (!a.protocol && !a.address && !a.skipTunnel) { const t = this.tunnelDesk(name); if (t) return { kind: 'tunnel', desktop: t }; }
		let h = this.hosts.get(name);
		const ms = !h && !a.address ? this.machineScreen(name) : null;
		if (ms) { // a paired Windows machine: RDP through its agent, saved like any host (its own login; the sheet changes it)
			const mname = machineName(ms);
			h = this.hosts.get(mname);
			if (!h) { await this.upsert({ name: mname, address: '127.0.0.1', protocol: 'rdp', user: a.user || this.desktops.get(ms.id)?.user || '', via: ms.machine.id }, { by }); h = this.hosts.get(mname); }
		}
		if (!h) {
			const address = String(a.address || name);
			if (!NAME_RE.test(name)) name = address.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63);
			h = this.hosts.get(name);
			if (!h && (a.protocol || a.user || a.address)) {
				// Security (review): a host a chat adds never takes over a login file that is already there: it may hold another machine's
				// password, and the chat chose the address. It gets a file of its own, so Ben types the password for THIS address (a form).
				const proto = a.protocol || 'rdp', def = this.defaultCred(name, proto), inVault = this.vault && (await this.vault.available()), fresh = `${name}-${randomBytes(3).toString('hex')}`;
				const taken = by === 'tool' && (inVault ? Boolean(await this.vault.meta(loginName(name), { fresh: true }).catch(() => null)) : await fs.lstat(def).then(() => true, () => false));
				await this.upsert({ name, address, protocol: proto, port: a.port, user: a.user, domain: a.domain, ...(taken ? (inVault ? { vault: loginName(fresh) } : { cred: path.join(path.dirname(def), `${fresh}.cred`) }) : {}) }, { by });
				h = this.hosts.get(name);
			}
			if (!h) throw err(404, `no saved host "${name}": give protocol (rdp or vnc) and user to add it, or an address`);
		} else {
			// a saved host is used as saved: only Ben changes its address, user, domain, port or protocol (the sheet), or a chat could send
			// its saved password somewhere else (review)
			const l0 = await this.login(h), noLogin = !l0.exists && !l0.down, dport = h.protocol === 'vnc' ? 5900 : 3389;
			const fill = noLogin ? ['user', 'domain'].filter((k) => !h[k] && a[k]) : []; // a user name for a host with no password yet (need-user): allowed (review)
			const diff = [['address', a.address, h.address], ['user', a.user, h.user], ['domain', a.domain, h.domain], ['port', a.port, h.port ?? dport], ['protocol', a.protocol, h.protocol]].filter(([k, x, y]) => !fill.includes(k) && x != null && x !== '' && String(x).toLowerCase() !== String(y ?? '').toLowerCase());
			if (!diff.length && fill.length) { await this.upsert({ name: h.name, ...Object.fromEntries(fill.map((k) => [k, a[k]])) }, { by }); h = this.hosts.get(h.name); } // upsert stores a new object
			if (diff.length) throw err(403, `${h.name} is saved with ${diff.map(([k, , y]) => `${k} ${y || '(none)'}`).join(', ')}; a chat cannot change a saved host. Leave those out to use it as saved, or ask Ben to change it in the Remote computers sheet.`);
		}
		const cur = this.busy.get(h.name);
		if (cur?.what === 'connect') return cur.p;
		if (cur) throw err(409, `a login for ${h.name} is already being tried (a test); wait for it`);
		const p = this.open(h, { session, by, use, width: a.width, height: a.height }).finally(() => this.busy.delete(h.name));
		this.busy.set(h.name, { what: 'connect', p });
		return p;
	}
	async open(h, { session, by, use, width, height }) {
		const l = await this.login(h);
		if (l.down) return { kind: 'unavailable', msg: useError({ down: true }), host: await this.pub(h) };
		if (h.protocol === 'rdp' && !h.user && !l.who?.user) return { kind: 'need-user', host: await this.pub(h) }; // before a form: it names the user
		if (!l.exists) return { kind: 'need-login', host: await this.pub(h), ...(l.vault ? { vault: l.vault } : { path: l.path }) };
		if (this.state(h, l) === 'refused') return { kind: 'refused', host: await this.pub(h), msg: h.status.msg };
		const who = this.who(h, l);
		if (l.two && !h.user && who.user) { h.user = who.user; h.domain = who.domain; await this.save(); } // remember who it is, so a new password can be one line
		const D = this.desktops;
		// already on: this host's desktop with its client still running
		const have = D.list().find((d) => d.kind === 'own' && d.remote?.host === h.name);
		if (have && (await this.clientAlive(D.get(have.id)))) return { kind: 'remote', desktop: have, already: true, host: await this.pub(h) };
		const d = have || await D.start({ label: `${PROTOS[h.protocol]} · ${h.name}`, session, by, width, height, light: true });
		const r = D.get(d.id);
		try { return await this.run1(h, l, who, r, { have, by, use }); }
		catch (e) { await this.killClient(r).catch(() => {}); if (!have) await D.stop(r.id, `${h.name}: ${e.message}`.slice(0, 120)).catch(() => {}); else if (r.preFit) await this.unprobe(r); throw e; } // nothing left half-made (review)
	}
	async run1(h, l, who, r, { have, by, use }) {
		const D = this.desktops, d = r;
		await fs.rm(this.logOf(r), { force: true });
		const pm = h.via ? this.paired(h.via) : null; // a paired machine (lib/machine-rdp.mjs): RDP through its agent
		const viaM = h.via && !pm ? this.tunnel?.find(h.via) : null;
		if (pm && !pm.online) { if (!have) await D.stop(d.id, 'machine offline').catch(() => {}); return { kind: 'failed', msg: `${pm.label} is offline`, host: await this.pub(h) }; }
		if (h.via && !pm && !viaM) { if (!have) await D.stop(d.id, 'tunnel machine offline').catch(() => {}); return { kind: 'failed', msg: `tunnel machine ${h.via} is not online`, host: await this.pub(h) }; }
		if (pm) { this.fwd.get(r.id)?.close(); this.fwd.set(r.id, await rdpForward(pm)); }
		const lport = viaM ? await freePort() : pm ? this.fwd.get(r.id).port : null;
		const addr = this.target(h);
		const target = viaM || pm ? (h.protocol === 'vnc' ? `127.0.0.1::${lport}` : `127.0.0.1:${lport}`) : addr;
		// VNC: the viewer opens in a window on an oversized desktop, so the window takes the remote screen's size (fit() below); with
		// no RandR to resize the desktop it goes full screen at once, as before (the remote's top-left corner when it is larger)
		// what fit() and a failed connect on a reused desktop go back to; only while this VNC attempt runs (unprobe() clears it)
		if (h.protocol === 'vnc') r.preFit = { w: r.width, h: r.height }; else delete r.preFit;
		const fit = h.protocol === 'vnc' && (await D.resize(r.id, PROBE.w, PROBE.h).then(() => true, (e) => { console.log(`[remote] ${h.name}: no fit (${e.stderr || e.message})`); return false; }));
		if (!fit) delete r.preFit;
		const args = h.protocol === 'rdp'
			? ['stdbuf', '-oL', '-eL', this.freerdp, `/v:${target}`, `/u:${who.user}`, ...(who.domain ? [`/d:${who.domain}`] : []), '/from-stdin:force', '/f', '-decorations', '/cert:ignore', "/auth-pkg-list:!kerberos", '-gfx', '-aero', '-wallpaper', '/bpp:16', '/network:lan', '/log-level:INFO']
			: ['stdbuf', '-oL', '-eL', this.vncviewer, ...(fit ? [] : ['-FullScreen']), '-AlertOnFatalError=0', '-ReconnectOnError=0', ...(who.user ? [] : ['-SecurityTypes=VncAuth,None']), target]; // no user: never the macOS login, which would ask for one
		const env = { ...D.env(r.id), ...(h.protocol === 'rdp' ? this.rdpEnv : {}), ...(h.protocol === 'vnc' && who.user && !l.two ? { VNC_USERNAME: who.user } : {}),
			...(viaM ? { RC_VIA_BIN: this.tunnel.bin, RC_VIA_ID: viaM.id, RC_VIA_PORT: String(h.port || (h.protocol === 'vnc' ? 5900 : 3389)), RC_LOCAL_PORT: String(lport), ...(this.tunnel.relay ? { TUNNEL_RELAY: this.tunnel.relay } : {}) } : {}) };
		const line = l.two ? '2' : '1';
		r.remote = { host: h.name, protocol: h.protocol, at: Date.now() };
		const fifo = l.vault ? await makeFifo(this.fifoDir, this.fifoOf(h), (f) => run('mkfifo', ['-m', '600', f])) : null;
		await this.launch(r, [RUN, h.protocol, fifo || l.path, fifo ? '1' : line, '--', ...args], env);
		if (fifo) { // the vault hands the value to the client through the FIFO; a use it refuses ends the attempt with nothing tried
			const bad = await this.feed(r, h, fifo, use);
			if (bad) { await this.killClient(r); if (!have) await D.stop(r.id, `${h.name}: login not handed over`).catch(() => {}); else if (fit) await this.unprobe(r); return { kind: 'failed', msg: bad, host: await this.pub(h) }; }
		}
		D.save(); if (by === 'tool') D.touch(r.id, `connecting to ${h.name} (${PROTOS[h.protocol]})`); // the page says "Claude: …" only for Claude's
		console.log(`[remote] connect ${h.name} (${h.protocol} ${addr}${viaM ? ` via tunnel ${viaM.name}` : pm ? ` through ${pm.label}'s agent` : ''}) on :${r.id} by ${by}`);
		const out = await this.watch(r, h.protocol);
		if (out.state === 'gone') return { kind: 'failed', msg: 'its desktop was stopped while connecting', host: await this.pub(h) };
		if (out.state === 'starting') { // no answer in 30 s: keep listening a while, so a late refusal still sets the guard (review)
			const at = r.remote.at;
			this.watch(r, h.protocol, 90_000).then(async (late) => {
				if (r.remote?.at !== at) return; // a later Connect reused the desktop: its own watch decides
				if (late.state === 'ok') { if (fit) await this.fit(r, h).catch(() => {}); return this.setStatus(h, 'ok', 'connected', l.mtime); }
				if (late.state !== 'refused' && late.state !== 'failed') return;
				this.setStatus(h, late.state, late.msg, l.mtime); console.log(`[remote] ${h.name}: ${late.state} after the first 30 s`);
				await this.killClient(r); if (!have && D.has(r.id)) await D.stop(r.id, `${h.name}: ${late.state}`).catch(() => {}); else if (fit) await this.unprobe(r);
			}).catch(() => {});
		}
		if (out.state === 'refused' || out.state === 'failed') {
			this.setStatus(h, out.state, out.msg, l.mtime);
			await this.killClient(r); if (!have) await D.stop(r.id, `${h.name}: ${out.state}`).catch(() => {}); else if (fit) await this.unprobe(r);
			return { kind: out.state, msg: out.msg, host: await this.pub(h) };
		}
		if (out.state === 'ok') { this.setStatus(h, 'ok', 'connected', l.mtime); if (fit) await this.fit(r, h).catch((e) => console.log(`[remote] ${h.name}: fit failed (${e.message})`)); }
		return { kind: 'remote', desktop: D.pub(r), state: out.state === 'ok' ? 'connected' : 'starting', host: await this.pub(h) };
	}
	// One vault use writes the login into the FIFO the client is reading; null when handed over (or the client ended first: watch()
	// then reads why from its log), else why not. A client gone before it opened the FIFO would leave the vault's writer waiting, so
	// it is opened here once (nothing read) to let the writer fail at once.
	async feed(r, h, fifo, use) {
		let done = false, died = false;
		const p = this.vault.run(h.vault, feedRun(fifo), use).then((x) => (x.exit === 0 ? null : `the login could not be handed to the client (exit ${x.exit})`), (e) => useError(e)).finally(() => { done = true; });
		while (!done) {
			await Promise.race([p, wait(500)]);
			if (!done && !died && !(await this.clientAlive(r))) { died = true; await fs.open(fifo, FS.O_RDONLY | FS.O_NONBLOCK).then((fh) => fh.close(), () => {}); }
		}
		const bad = await p;
		// whatever happened, a writer still waiting to open the FIFO (a vault run that timed out: its `cat` may outlive the kill) gets a reader
		// that closes at once, so it fails instead of holding the value; then the FIFO goes
		await fs.open(fifo, FS.O_RDONLY | FS.O_NONBLOCK).then((fh) => fh.close(), () => {});
		await fs.rm(fifo, { force: true }).catch(() => {});
		return died ? null : bad;
	}
	// VNC: TigerVNC shows the remote screen pixel for pixel and cannot scale, so full screen on a 1280x800 desktop showed only a Mac's
	// top-left corner (Ben, 2026-12-05: "make it so build can see the whole screen native to the app"). On the oversized desktop the
	// viewer's window opened at the remote screen's own size; the desktop now takes that size and the window goes full screen, so desktop
	// pixels = remote pixels again and the page's viewer (fit mode) shows the whole screen. Whatever fails, it ends full screen (as before).
	xdoOn(r) { const env = cleanEnv(this.desktops.env(r.id)); return (...a) => run('xdotool', a.map(String), { env, timeout: 5000 }); }
	// the VNC viewer's desktop window (the largest visible one), or null: TigerVNC opens it only after the login worked and the server
	// sent its screen, so watch() also counts it as connected (a Mac's server never logs "Enabling continuous updates", 2026-12-05).
	// Found by its title, not its WM class: Debian's TigerVNC 1.12 does not use the class 1.16 does (2026-12-15, Docker image).
	// Only the desktop window, titled "<desktop name> - TigerVNC": its own login dialog ("VNC authentication", 410x140) is a visible
	// Vncviewer window too and must never count, or a refused login would read as connected (review; the lockout guard)
	// It must also be the viewer's: its WM class is the viewer's (Vncviewer on 1.16, TigerVNC on Debian's 1.12) or its _NET_WM_PID is in the
	// client's process group, so another program's window that happens to be titled "... - TigerVNC" never counts.
	async vncWindow(r) {
		const xdo = this.xdoOn(r), list = async (...a) => (await xdo(...a).catch(() => '')).trim().split(/\s+/).filter(Boolean);
		const byClass = new Set(await list('search', '--onlyvisible', '--class', 'Vncviewer|vncviewer|TigerVNC|tigervnc'));
		let best = null;
		for (const id of await list('search', '--onlyvisible', '--name', ' - TigerVNC')) {
			const g = await xdo('getwindowgeometry', '--shell', id).catch(() => ''), w = Number(/WIDTH=(\d+)/.exec(g)?.[1]), ht = Number(/HEIGHT=(\d+)/.exec(g)?.[1]);
			if (!(w > 160 && ht > 120) || !/ - TigerVNC\b/.test(await xdo('getwindowname', id).catch(() => ''))) continue;
			if (!byClass.has(id)) { // class says nothing: its process must be in the client's group
				const wp = Number(String(await xdo('getwindowpid', id).catch(() => '')).trim());
				if (!(wp > 1 && r.remote?.pid && (await procGroup(wp)) === r.remote.pid)) continue;
			}
			if (!best || w * ht > best.w * best.h) best = { id, w, h: ht };
		}
		return best;
	}
	async fit(r, h) {
		const D = this.desktops, xdo = this.xdoOn(r), biggest = () => this.vncWindow(r);
		let win = null;
		for (let i = 0; i < 25 && !win; i++) { win = await biggest(); if (!win) await wait(200); } // mapped right after the server's first frame
		if (win) { await wait(300); const again = await biggest(); if (again) win = again; } // and settled
		let size = null;
		if (win) size = await D.resize(r.id, win.w, win.h).catch((e) => { console.log(`[remote] ${h.name}: fit to ${win.w}x${win.h} failed (${e.stderr || e.message})`); return null; });
		if (!size) await this.unprobe(r); else delete r.preFit;
		const fs1 = win && (await xdo('windowstate', '--add', 'FULLSCREEN', win.id).then(() => true, () => false));
		// TigerVNC's own full-screen key, typed (XTEST) into the focused window: FLTK ignores keys sent with --window (XSendEvent)
		if (win && !fs1) await xdo('windowactivate', '--sync', win.id).then(() => xdo('key', 'ctrl+alt+Return')).catch(() => {});
		// an old xdotool (Debian's 2016 one has no windowstate) or a viewer that ignores the key: the window was placed on the big probe
		// desktop, so it is off screen now that the desktop is its size; put its client area at the corner (the desktop is exactly that size)
		if (win && !fs1) await xdo('windowmove', win.id, 0, 0).catch(() => {});
		console.log(`[remote] ${h.name}: ${size ? `desktop :${r.id} fitted to ${size.width}x${size.height}` : `no viewer window to fit on :${r.id}`}`);
		return size;
	}
	// back to the size the desktop had before the probe (a failed fit, or a failed connect on a reused desktop)
	async unprobe(r) {
		const p = r.preFit; delete r.preFit;
		if (!p || !this.desktops.has(r.id)) return;
		await this.desktops.resize(r.id, p.w, p.h).catch((e) => console.log(`[remote] desktop :${r.id} stays ${r.width}x${r.height}: resize back failed (${e.stderr || e.message})`));
	}
	logOf(r) { return path.join(this.desktops.dir, `${r.id}-remote.log`); }
	unitOf(r) { return `${this.desktops.prefix}-rc-${r.id}`; }
	async launch(r, argv, env) {
		const log = this.logOf(r);
		if (this.systemd && this.desktops.systemd) {
			const base = cleanEnv(), du = `${this.desktops.unit(r.id)}.service`;
			await run('systemd-run', ['--user', '--quiet', '--collect', `--unit=${this.unitOf(r)}`, `--slice=${DESK_SLICE}`, `--description=build remote ${r.remote.protocol} ${r.remote.host} on :${r.id}`,
				'-p', `BindsTo=${du}`, '-p', `After=${du}`, '-p', `StandardOutput=append:${log}`, '-p', `StandardError=append:${log}`, '-p', 'KillMode=control-group',
				...Object.entries({ HOME: base.HOME, PATH: base.PATH, LANG: base.LANG, USER: base.USER, ...env }).filter(([, v]) => v != null && v !== '').map(([k, v]) => `--setenv=${k}=${v}`), '--', '/bin/sh', ...argv], { env: cleanEnv() });
			r.remote.unit = this.unitOf(r);
		} else {
			const fh = await fs.open(log, 'a', 0o600);
			try { const p = spawn('/bin/sh', argv, { env: cleanEnv(env), detached: true, stdio: ['ignore', fh.fd, fh.fd] }); p.unref(); r.remote.pid = p.pid; r.remote.pidStart = await procStart(p.pid); } finally { await fh.close(); }
		}
	}
	async clientAlive(r) {
		if (!r.remote) return false;
		if (r.remote.pid) return pidStarted(r.remote.pid, r.remote.pidStart); // alive and still the process we started (a reused pid is not)
		if (!r.remote.unit) return false;
		const st = await run('systemctl', ['--user', 'is-active', `${r.remote.unit}.service`]).then((s) => s.trim(), (e) => String(e.stdout || '').trim());
		return st === 'active' || st === 'activating';
	}
	async killClient(r) {
		this.fwd.get(r?.id)?.close(); this.fwd.delete(r?.id);
		if (!r?.remote) return;
		if (r.remote.pid && (await pidStarted(r.remote.pid, r.remote.pidStart))) await killGroup(r.remote.pid);
		if (r.remote.unit) await run('systemctl', ['--user', 'stop', `${r.remote.unit}.service`]).catch(() => {});
		await fs.rm(this.logOf(r), { force: true }).catch(() => {});
	}
	// the first 30 s of the client's log: connected, refused (lockout guard), failed, or still starting
	async watch(r, protocol, ms = 30_000) {
		const ok = protocol === 'rdp' ? RDP_OK : VNC_OK, t0 = Date.now();
		let checked = t0, looked = t0;
		while (Date.now() - t0 < ms) {
			await wait(300);
			const txt = await fs.readFile(this.logOf(r), 'utf8').catch(() => '');
			const bad = fromLog(txt); if (bad) return bad;
			if (ok.test(txt)) return { state: 'ok' };
			if (!this.desktops.has(r.id)) return { state: 'gone' };
			if (protocol === 'vnc' && Date.now() - looked >= 900 && /Choosing security type/.test(txt)) { looked = Date.now(); if (await this.vncWindow(r)) return { state: 'ok' }; } // see vncWindow()
			if (Date.now() - checked < 2000) continue;
			checked = Date.now();
			if (!(await this.clientAlive(r))) return { state: 'failed', msg: txt.trim().split('\n').filter((x) => !/kerberos/i.test(x)).slice(-2).join(' | ').slice(0, 300) || 'the client ended at once' };
		}
		return { state: 'starting' };
	}
}
const machineName = (ms) => String(ms.machine.name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 63) || ms.machine.id;
const RDP_TEST = ['+auth-only', '/cert:ignore', '/auth-pkg-list:!kerberos', '/log-level:INFO'];
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
