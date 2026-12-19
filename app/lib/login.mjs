// Signing Claude Code on this box back in, from the phone.
//
// When the Claude login expires every session answers "Login expired · Please run /login", and
// /login is a terminal screen: until 2026-10-01 that meant SSH from a laptop (Sean hit it that day).
// `claude auth login` is the same sign-in without the terminal UI: it prints a claude.com link,
// waits for the code that page shows at the end, and writes ~/.claude/.credentials.json, the file
// every session here (and the app sidecars that mount ~/.claude) reads. This drives that command:
// the page shows the link, Sean pastes the code back.
//
// One sign-in at a time. A wrong code ends the command (each link is tied to one attempt), so the
// page starts over with a new link.

import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runnerOn, runnerSpawn, runnerExec } from './runner.mjs';

const FLOW_MS = 10 * 60_000; // an abandoned sign-in is cleaned up after this long
const URL_RE = /https:\/\/[^\s\x00-\x1f\x7f]+\/oauth\/authorize\?[^\s\x00-\x1f\x7f]+/;
// Claude Code 2.1.3xx prints the link as a terminal hyperlink (ESC ]8;;URL BEL URL ESC ]8;; BEL): strip escapes before matching
// A hyperlink's own target is kept (set off by spaces), so the link is found even if its visible text is not the URL.
const plain = (s) => String(s).replace(/\x1b\]8;[^;\x07\x1b\x9c]*;([^\x07\x1b\x9c]*)(?:\x07|\x1b\\|\x9c)/g, ' $1 ').replace(/\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g, ' ').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '');

// The binary the sessions themselves run (the SDK's bundled one, see CLAUDE.md), else `claude` on PATH.
// CLAUDE_LOGIN_BIN (tests only): a stand-in, so a sign-in that succeeds can be tested without a real one.
export function claudeBin() {
	if (process.env.CLAUDE_LOGIN_BIN) return process.env.CLAUDE_LOGIN_BIN;
	try { return path.join(path.dirname(createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)), 'claude'); } catch { return 'claude'; }
}

// `claude auth status` prints "loginExpiresAt": an ISO time (absent or null for a token login). -> ms since the epoch, or null.
export function loginExpiry(v) { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) && t > 0 ? t : null; }

export class ClaudeLogin {
	// env: the account's environment (CLAUDE_CONFIG_DIR for any account but the default), so each account signs in on its own
	// spawn(args) / exec(args): another place to run `claude <args>` (a paired machine, lib/remote-machine.mjs): spawn gives a process,
	// exec resolves { stdout }. Unset = this server's claude (or the host runner's in host mode), as always.
	constructor({ bin = claudeBin(), onSignedIn, env = process.env, spawn: spawnFn = null, exec: execFn = null } = {}) { this.bin = bin; this.onSignedIn = onSignedIn; this.env = env; this.spawnFn = spawnFn; this.execFn = execFn; this.flow = null; }

	// Who the box is signed in as. "loggedIn" means credentials are on disk, not that they still work:
	// an expired login only shows when a session tries to use it.
	status() {
		const done = (stdout) => {
			let s = null; try { s = JSON.parse(stdout); } catch {}
			return { known: Boolean(s), loggedIn: Boolean(s?.loggedIn), email: s?.email || null, plan: s?.subscriptionType || null, expiresAt: loginExpiry(s?.loginExpiresAt), pending: this.flow?.url || null };
		};
		if (this.execFn) return this.execFn(['auth', 'status']).then((r) => done(r.stdout), () => done(''));
		if (runnerOn()) return runnerExec(['auth', 'status'], { timeout: 15_000, env: this.env }).then((r) => done(r.stdout)); // host mode: the host's claude
		return new Promise((resolve) => execFile(this.bin, ['auth', 'status'], { timeout: 15_000, env: this.env }, (err, stdout) => resolve(done(stdout))));
	}

	// Starts `claude auth login` and resolves with the link it prints.
	start() {
		this.cancel();
		const child = this.spawnFn ? this.spawnFn(['auth', 'login', '--claudeai']) : runnerOn() ? runnerSpawn(['auth', 'login', '--claudeai'], { env: this.env }) : spawn(this.bin, ['auth', 'login', '--claudeai'], { stdio: ['pipe', 'pipe', 'pipe'], env: this.env });
		const flow = (this.flow = { child, url: null, raw: '', out: '', err: '', done: null, sent: false });
		flow.done = new Promise((resolve) => {
			child.on('error', (e) => { flow.err += e.message; resolve(-1); });
			child.on('close', (code) => resolve(code ?? -1));
		});
		flow.done.then(() => { clearTimeout(flow.timer); if (this.flow === flow) this.flow = null; });
		flow.timer = setTimeout(() => child.kill(), FLOW_MS);
		child.stdin.on('error', () => {}); // the command can exit while we write
		child.stderr.on('data', (d) => { flow.err = (flow.err + d).slice(-4000); });
		return new Promise((resolve, reject) => {
			const giveUp = setTimeout(() => { child.kill(); reject(new Error('Claude Code did not print a sign-in link.')); }, 20_000);
			child.stdout.on('data', (d) => {
				flow.raw = (flow.raw + d).slice(-8000); flow.out = plain(flow.raw);
				const hit = !flow.url && URL_RE.exec(flow.out);
				if (hit && /\s/.test(flow.out.slice(hit.index + hit[0].length, hit.index + hit[0].length + 1))) { flow.url = hit[0]; clearTimeout(giveUp); resolve({ url: flow.url }); }
			});
			flow.done.then(() => { clearTimeout(giveUp); if (!flow.url) reject(new Error(lastLine(flow.err) || 'Claude Code could not start a sign-in.')); });
		});
	}

	// The code claude.com shows after "Authorize". Resolves once the command has stored the new login.
	async finish(code) {
		const flow = this.flow;
		code = String(code || '').replace(/\s+/g, '');
		if (!code) throw Object.assign(new Error('Paste the code from the sign-in page.'), { status: 400 });
		if (!flow?.url || flow.sent) throw Object.assign(new Error('That sign-in link is no longer good. Here is a new one.'), { status: 410, restart: true });
		flow.sent = true;
		flow.child.stdin.write(code + '\n');
		const exit = await Promise.race([flow.done, new Promise((r) => setTimeout(() => r('timeout'), 60_000))]);
		if (exit === 'timeout') { flow.child.kill(); throw Object.assign(new Error('Claude did not answer within a minute. Here is a new link to try again.'), { status: 504, restart: true }); }
		if (exit !== 0) {
			const why = lastLine(flow.err).replace(/^Login failed:\s*/i, '');
			throw Object.assign(new Error(/status code 4\d\d|code wasn.t accepted/i.test(why) ? 'Claude did not accept that code. Here is a new link: codes only work with the link they came from.' : `Sign-in failed${why ? `: ${why}` : '.'}`), { status: 400, restart: true });
		}
		const st = await this.status();
		await this.onSignedIn?.(st);
		return st;
	}

	cancel() { const flow = this.flow; if (!flow) return; this.flow = null; clearTimeout(flow.timer); flow.child.kill(); }
}

const lastLine = (s) => String(s || '').split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
