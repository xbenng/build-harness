// Terminal (Ben, 2026-11-18: "add a terminal tunnel to build"): a real shell on this machine in the page.
//
// Each terminal is a tmux session on build's own tmux server (`tmux -L build`, so Ben's own `tmux ls` is untouched; it
// still reads ~/.tmux.conf). The server is started inside its own systemd scope in build-term.slice, which build.service's
// ExecStopPost does NOT stop, so a deploy or restart of build leaves every shell (and what runs in it) alive; the page
// just re-attaches. A page attaching = one `tmux attach` client run in a pseudo-terminal by lib/pty-helper.py (no native
// node module), its output streamed to the page as SSE, keystrokes and resizes posted back (server.mjs /api/term/...).
// The attach client is a child of build: when the page goes away (or build restarts) only the client ends, never the shell.
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pty-helper.py');
export const TERM_SLICE = 'build-term.slice';
export const NAME_RE = /^bt-[0-9a-z]{4,12}$/;
const KEEP = /^(HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|TZ|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|SSH_AUTH_SOCK|EDITOR|VISUAL)$/;

// the shell's environment: the user's own, not the service's (HOST, ALLOW_IPS, ORIGINS, DATA_DIR… stay out)
export function cleanEnv(extra = {}) {
	const env = {};
	for (const [k, v] of Object.entries(process.env)) if (KEEP.test(k)) env[k] = v;
	const home = env.HOME || os.homedir();
	env.HOME = home;
	env.PATH = [`${home}/.local/bin`, '/usr/local/sbin', '/usr/local/bin', '/usr/bin', '/bin'].join(':');
	env.LANG ||= 'C.UTF-8';
	env.TERM = 'xterm-256color'; env.COLORTERM = 'truecolor';
	return { ...env, ...extra };
}

const NO_SCOPE = /ENOENT|Failed to connect to bus|No such file or directory|Failed to start transient scope|not been booted with systemd|Interactive authentication required/i;

export class Terminals {
	constructor({ socket = 'build', scope = process.env.TERM_SCOPE !== '0', accountDir = () => null } = {}) {
		this.socket = socket; this.scope = scope; this.accountDir = accountDir;
		this.clients = new Map(); // cid -> { name, proc, ctl }
	}
	tmux(args, opts = {}) {
		return new Promise((resolve, reject) => execFile('tmux', ['-L', this.socket, ...args], { env: cleanEnv(), timeout: 10_000, ...opts }, (err, stdout, stderr) => {
			if (err) return reject(Object.assign(err, { stderr: String(stderr || '') }));
			resolve(String(stdout));
		}));
	}
	async available() { return new Promise((r) => execFile('tmux', ['-V'], (e) => r(!e))); }
	async list() {
		const F = ['#{session_name}', '#{session_created}', '#{session_activity}', '#{session_attached}', '#{pane_current_path}', '#{pane_current_command}', '#{@build_account}', '#{@build_machine}', '#{@build_label}'].join('\t');
		let out;
		try { out = await this.tmux(['list-sessions', '-F', F]); } catch { return []; } // no server running = no terminals
		return out.split('\n').filter(Boolean).map((l) => {
			const [name, created, activity, attached, cwd, cmd, account, machine, label] = l.split('\t');
			return { name, created: Number(created) * 1000, activity: Number(activity) * 1000, attached: Number(attached), cwd, cmd, account: account || null, machine: machine || null, label: label || null };
		}).filter((t) => NAME_RE.test(t.name)).sort((a, b) => a.created - b.created);
	}
	// command: an argv run in place of the login shell (a tunnel shell), env: extra variables for it, machine: the paired machine it is on
	async create({ cwd, account, label, machine = null, cols = 100, rows = 30, command = null, env = {} } = {}) {
		cols = Math.max(2, Math.min(1000, Number(cols) | 0 || 100)); rows = Math.max(2, Math.min(500, Number(rows) | 0 || 30));
		const home = os.homedir();
		let dir = cwd || home;
		try { if (!statSync(dir).isDirectory()) dir = home; } catch { dir = home; }
		const name = `bt-${randomBytes(4).toString('hex').slice(0, 6)}`;
		const acctDir = account ? this.accountDir(account) : null;
		const args = ['-L', this.socket, 'new-session', '-d', '-s', name, '-c', dir, '-x', String(cols), '-y', String(rows)];
		if (acctDir) args.push('-e', `CLAUDE_CONFIG_DIR=${acctDir}`);
		for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
		if (command) args.push(...command);
		// the first new-session starts the tmux server: in its own scope, so it outlives build's cgroup
		const run = (cmd) => new Promise((resolve, reject) => {
			const p = spawn(cmd[0], cmd[1], { env: cleanEnv(), stdio: ['ignore', 'ignore', 'pipe'], cwd: dir });
			let err = ''; p.stderr.on('data', (d) => { err += d; });
			p.on('error', reject);
			p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `tmux exited ${code}`))));
		});
		const scoped = () => ['systemd-run', ['--user', '--scope', '--quiet', '--collect', `--slice=${TERM_SLICE}`, `--unit=build-term-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, '--', 'tmux', ...args]];
		if (!this.scope) await run(['tmux', args]);
		else {
			// no systemd user manager (a Docker container, a box without systemd): plain tmux from then on, said once
			try { await run(scoped()); } catch (e) {
				if (!NO_SCOPE.test(`${e.code || ''} ${e.message || ''}`)) throw e;
				this.scope = false; console.error(`[term] systemd-run has no user session (${String(e.message || e.code).split('\n')[0]}): terminals run without their own scope`);
				await run(['tmux', args]);
			}
		}
		if (account) await this.tmux(['set-option', '-t', `=${name}:`, '@build_account', account]).catch(() => {});
		if (machine) await this.tmux(['set-option', '-t', `=${name}:`, '@build_machine', machine]).catch(() => {});
		if (label) await this.tmux(['set-option', '-t', `=${name}:`, '@build_label', String(label).slice(0, 80)]).catch(() => {});
		return name;
	}
	async kill(name) {
		if (!NAME_RE.test(name)) throw Object.assign(new Error('no such terminal'), { status: 404 });
		await this.tmux(['kill-session', '-t', `=${name}`]).catch(() => { throw Object.assign(new Error('no such terminal'), { status: 404 }); });
	}
	async exists(name) { return NAME_RE.test(name) && (await this.list()).some((t) => t.name === name); }
	// one attached client: onData(Buffer), onExit(code). Returns its cid.
	attach(name, { cols = 100, rows = 30, onData, onExit }) {
		cols = Math.max(2, Math.min(1000, Number(cols) | 0 || 100)); rows = Math.max(2, Math.min(500, Number(rows) | 0 || 30));
		const cid = randomBytes(8).toString('hex');
		const proc = spawn('python3', ['-I', HELPER, String(cols | 0), String(rows | 0), 'tmux', '-L', this.socket, 'attach-session', '-t', `=${name}`],
			{ env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore', 'pipe'], cwd: os.homedir() });
		const c = { name, proc, ctl: proc.stdio[3] };
		this.clients.set(cid, c);
		proc.stdout.on('data', (d) => onData(d));
		proc.stdin.on('error', () => {}); c.ctl.on('error', () => {});
		proc.on('close', (code) => { this.clients.delete(cid); onExit?.(code); });
		proc.on('error', () => { this.clients.delete(cid); onExit?.(-1); });
		return cid;
	}
	pause(cid, on) { const c = this.clients.get(cid); if (c) on ? c.proc.stdout.pause() : c.proc.stdout.resume(); }
	client(cid, name) { const c = this.clients.get(String(cid)); if (!c || c.name !== name) throw Object.assign(new Error('not attached (reload the terminal)'), { status: 409 }); return c; }
	input(cid, name, data) { this.client(cid, name).proc.stdin.write(Buffer.from(String(data), 'utf8')); }
	resize(cid, name, cols, rows) {
		const c = this.client(cid, name);
		const cc = Math.max(2, Math.min(1000, Number(cols) | 0)), rr = Math.max(2, Math.min(500, Number(rows) | 0));
		c.ctl.write(`${cc} ${rr}\n`);
	}
	detach(cid) { const c = this.clients.get(cid); if (c) { this.clients.delete(cid); try { c.proc.stdin.end(); } catch {} setTimeout(() => { try { c.proc.kill(); } catch {} }, 2000).unref(); } }
	detachAll() { for (const cid of [...this.clients.keys()]) this.detach(cid); }
}
