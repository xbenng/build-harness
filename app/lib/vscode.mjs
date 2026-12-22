/* "VS Code" in the file viewer: which VS Code window gets the file.
   History: 2026-11-16 a folder deep link opened the remote window but not the file, so the server put the file into
   "the newest live VS Code window" over its IPC socket. 2026-11-23 (Ben: "sometimes doesn't work when the tunnel isn't
   already open"): every computer whose VS Code is connected to this box through the box's VS Code tunnel has such a
   socket here, and nothing on this side says which computer it is. So clicking on a Mac with no window on this box sent the
   file to a window on ANOTHER Mac ("Opened in VS Code", nothing on screen), or hung on a window whose remote extension
   host was unresponsive. Only with no window anywhere did the page use the deep link, and waited 25 s, less than a
   cold start (VS Code launch, tunnel connect, a first server download) can take.
   Now (see editInVscode() in app.js):
   - The IPC path is used only for a window THIS browser is known to own: one that connected right after this
     browser's own deep link (its id is kept in the page's localStorage, `vscode-win`).
   - Otherwise, with some window connected (maybe elsewhere), the page uses a FILE deep link (`…/file:LINE`; VS Code
     treats a vscode-remote link as a file only with a `:N` suffix, which is why the 11-16 link opened a folder).
     That reaches VS Code on the computer that clicked, which opens it in its window on that folder, or a new one.
   - With no window connected anywhere, the page opens the folder (so the new window has an explorer) and the server
     waits up to 90 s for a window that connected after the click, then opens the file in it.
   - With no window connected, the tunnel itself is checked first: code-tunnel.service is started if it is not
     running, and the answer waits (up to 30 s) for `code tunnel status` to say Connected. A slow answer makes the
     page offer a button instead of following the link itself (the click that allowed the link has expired). */
import { execFile } from 'node:child_process';
import { readdirSync, existsSync, statSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const SOCK = /^vscode-ipc-([\w-]{8,64})\.sock$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) => new Promise((resolve) => execFile(cmd, args, { timeout: 15_000, ...opts }, (err, so, se) => resolve({ ok: !err, out: String(so || ''), err: String(se || err?.message || '').trim().slice(0, 300) })));

export class Vscode {
	constructor({ runDir, home, cli = null, tunnelUnit = 'code-tunnel.service', tunnelCli = null, openTimeout = 6000, waitMs = 90_000, tunnelWaitMs = 30_000, poll = 1000, systemctl = 'systemctl' } = {}) {
		Object.assign(this, { runDir, home, cliPath: cli, tunnelUnit, tunnelCli: tunnelCli ?? path.join(home, '.local/bin/code'), openTimeout, waitMs, tunnelWaitMs, poll, systemctl });
		this.waiting = 0; this.watching = 0;
	}
	// the server's own remote-cli `code`, newest server first (any version can talk to any window's socket)
	cli() {
		if (this.cliPath) return existsSync(this.cliPath) ? this.cliPath : null;
		for (const base of [path.join(this.home, '.vscode-server/cli/servers'), path.join(this.home, '.vscode/cli/servers')]) {
			let found = []; try { found = readdirSync(base).filter((d) => d.startsWith('Stable-')).map((d) => path.join(base, d, 'server/bin/remote-cli/code')).filter((f) => existsSync(f)); } catch {}
			found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
			if (found[0]) return found[0];
		}
		return null;
	}
	alive(sock) {
		return new Promise((resolve) => { const c = net.connect(sock); const t = setTimeout(() => { c.destroy(); resolve(false); }, 800); c.on('connect', () => { clearTimeout(t); c.destroy(); resolve(true); }); c.on('error', () => { clearTimeout(t); resolve(false); }); });
	}
	// every VS Code window connected to this box right now: [{id, sock, at}] newest first (a dead socket file stays behind)
	async windows() {
		let socks = [];
		try { socks = readdirSync(this.runDir).map((f) => { const m = SOCK.exec(f); if (!m) return null; const sock = path.join(this.runDir, f); try { return { id: m[1], sock, at: statSync(sock).mtimeMs }; } catch { return null; } }).filter(Boolean); } catch {}
		socks.sort((a, b) => b.at - a.at); socks = socks.slice(0, 40);
		const live = await Promise.all(socks.map((s) => this.alive(s.sock)));
		return socks.filter((_, i) => live[i]);
	}
	async openIn(win, real, line) {
		const cli = this.cli(); if (!cli) return { ok: false, why: 'no VS Code server on this box yet' };
		const r = await run(cli, ['-g', line ? `${real}:${line}` : real], { env: { ...process.env, VSCODE_IPC_HOOK_CLI: win.sock }, timeout: this.openTimeout });
		return r.ok ? { ok: true, win: win.id } : { ok: false, why: r.err || 'VS Code did not answer' };
	}
	// the tunnel this box serves: started if its unit is down, then given time to reach the relay
	async tunnelState() {
		const r = await run(this.tunnelCli, ['tunnel', 'status'], { timeout: 8000 });
		try { return JSON.parse(r.out)?.tunnel?.tunnel || 'unknown'; } catch { return 'unknown'; }
	}
	async ensureTunnel() {
		// no such systemd unit (macOS, a container, a unit by another name, no tunnel yet): VS Code's own tunnel commands, as for a
		// paired machine (agent/code.mjs, issue #49); Settings → Machines → VS Code on this server sets one up
		const unit = await run(this.systemctl, ['--user', 'show', '-p', 'LoadState', '--value', this.tunnelUnit], { timeout: 5000 });
		if (unit.out.trim() !== 'loaded') return this.codeTunnel();
		if (!existsSync(this.tunnelCli)) return { tunnel: 'unknown', started: false };
		let started = false;
		const act = await run(this.systemctl, ['--user', 'is-active', this.tunnelUnit], { timeout: 5000 });
		if (act.out.trim() !== 'active') {
			const s = await run(this.systemctl, ['--user', 'start', this.tunnelUnit], { timeout: 20_000 });
			if (!s.ok) return { tunnel: 'down', started: false, why: `could not start ${this.tunnelUnit}: ${s.err}` };
			started = true;
		}
		const until = Date.now() + this.tunnelWaitMs;
		for (;;) {
			const st = await this.tunnelState();
			if (st === 'Connected' || Date.now() > until) return { tunnel: st, started };
			await sleep(this.poll);
		}
	}
	async codeTunnel() {
		const C = this.code || (this.code = await import('../../agent/code.mjs'));
		const SET_UP = 'Settings → Machines → VS Code on this server';
		let s = await C.status().catch(() => null);
		if (!s?.cli) return { tunnel: 'unknown', started: false, why: `VS Code is not installed on this server (${SET_UP})` };
		if (!s.configured) return { tunnel: 'down', started: false, why: `no tunnel is set up on this server yet (${SET_UP})` };
		if (s.state === 'connected') return { tunnel: 'Connected', started: false };
		try { s = await C.tunnel({ action: 'start' }); } catch (e) { return { tunnel: 'down', started: false, why: e.message }; }
		return { tunnel: s.state === 'connected' ? 'Connected' : s.state, started: true };
	}
	/* One click from the page.
	   {real, line, win}: open in window `win` if it is still connected (the page's own), else report what is there:
	     {ok:false, windows: <connected anywhere>, since: <server clock>, lost, tunnel?, started?}; the tunnel is only
	     checked (and started) when no window is connected at all: a connected window means the tunnel works, and the
	     page's deep link must follow the click quickly (browsers drop a custom-scheme link a few seconds after a click).
	   {real, line, since, wait:true}: wait for a window that connected after `since` and open the file in it.
	   {since, watch:true}: the same wait, opening nothing: the page learns which window is its own, only when exactly
	     one new window showed up (two at once could be another computer's).
	   `gone()`: the page went away, stop waiting. */
	async open({ real, line = 0, win = '', since = 0, wait = false, watch = false, gone = () => false }) {
		if (!this.cli()) return { ok: false, why: 'no VS Code server on this box yet' };
		if (wait || watch) {
			const kind = watch ? 'watching' : 'waiting'; // counted apart, so idle watches never block a real wait
			if (this[kind] >= 4) return { ok: false, why: 'too many VS Code waits at once' };
			this[kind]++;
			try {
				// file times run on the kernel's coarse clock, a few ms behind Date.now(): 50 ms of slack, no more
				const now = Date.now(), after = Math.min(now, Math.max(now - 5 * 60_000, Number(since) || now)) - 50;
				const until = now + this.waitMs;
				for (;;) {
					const fresh = (await this.windows()).filter((w) => w.at >= after);
					if (watch && fresh.length) return fresh.length === 1 ? { ok: true, win: fresh[0].id } : { ok: false, why: 'several new windows' };
					for (const w of fresh) { const r = await this.openIn(w, real, line); if (r.ok) return r; }
					if (gone()) return { ok: false, why: 'gone' };
					if (Date.now() > until) return { ok: false, why: 'no new VS Code window connected' };
					await sleep(this.poll);
				}
			} finally { this[kind]--; }
		}
		const now = Date.now(), list = await this.windows();
		const mine = win && list.find((w) => w.id === win);
		if (mine) { const r = await this.openIn(mine, real, line); if (r.ok) return r; }
		const out = { ok: false, windows: list.length, since: now, lost: Boolean(win && !mine) };
		return list.length ? out : { ...out, ...(await this.ensureTunnel()) };
	}
}
