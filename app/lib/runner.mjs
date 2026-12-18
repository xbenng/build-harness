// Host mode (docs/PACKAGING-PLAN.md): the server runs in a container, every claude it starts runs on the host.
// CLAUDE_RUNNER is the host runner's Unix socket (runner/build-runner, mounted into the container); the runner
// executes only its pinned claude, so callers here pass arguments, never a program. The wire protocol is
// documented at the top of runner/build-runner. Unset CLAUDE_RUNNER = none of this is used.
// CLAUDE_RUNNER=tcp://HOST:PORT: the Windows runner (runner/windows/build-runner.mjs) over TCP, since Docker Desktop cannot pass a
// Unix socket from Windows into the container. Same protocol plus a "token" header field (CLAUDE_RUNNER_TOKEN); a container folder
// under HOST_PATH_MAP goes to it as its Windows folder (lib/host-history.mjs hostCwd), and one with no Windows side goes as no cwd at
// all (the runner's home folder). The Unix-socket path sends exactly what it always did.
import net from 'node:net';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';

import { runnerSocket as socketOf, runnerToken } from './config.mjs';
import { hostCwd, winUnderMap } from './host-history.mjs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
export const runnerSocket = () => socketOf();
export const runnerOn = () => Boolean(socketOf());

const frame = (kind, payload = Buffer.alloc(0)) => {
	const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
	const head = Buffer.alloc(5); head.write(kind, 0, 'latin1'); head.writeUInt32BE(body.length, 1);
	return Buffer.concat([head, body]);
};
// "tcp://host:port" -> { host, port }; anything else is a Unix socket path (null)
export function tcpTarget(spec) {
	const m = /^tcp:\/\/(\[[^\]]+\]|[^:/]+):(\d+)\/?$/.exec(String(spec || ''));
	return m ? { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) } : null;
}
const cleanEnv = (env) => Object.fromEntries(Object.entries(env || {}).filter(([, v]) => typeof v === 'string'));

// A claude process on the host, shaped like the SDK's SpawnedProcess (and enough of a ChildProcess for
// login.mjs/spares.mjs): stdin/stdout/stderr streams, kill(), killed, exitCode, signalCode, pid,
// 'spawn' / 'exit' (code, signal) / 'close' (code, signal) / 'error' events.
class RunnerProcess extends EventEmitter {
	constructor(socketPath, header, tcp = null) {
		super();
		this.pid = undefined; this.exitCode = null; this.signalCode = null; this.killed = false;
		this.spawnfile = 'claude'; this.spawnargs = ['claude', ...header.args];
		this._done = false; this._started = false; this._pendingSignals = [];
		const sock = (this._sock = tcp ? net.connect(tcp) : net.connect(socketPath));
		if (tcp) { sock.setNoDelay(true); sock.setKeepAlive(true, 30_000); } // a dead peer (a sleeping laptop) ends the process, not wedges it
		this.stdout = new Readable({ read: () => sock.resume() });
		this.stderr = new Readable({ read: () => sock.resume() });
		this.stdin = new Writable({
			write: (chunk, _enc, cb) => this._write(frame('I', chunk), cb),
			final: (cb) => this._write(frame('E'), cb),
			destroy: (err, cb) => cb(err)
		});
		sock.write(JSON.stringify({ v: 1, ...header }) + '\n'); // queued until connected, ahead of any stdin
		let buf = Buffer.alloc(0);
		sock.on('data', (d) => {
			buf = buf.length ? Buffer.concat([buf, d]) : d;
			while (buf.length >= 5) {
				const n = buf.readUInt32BE(1);
				if (buf.length < 5 + n) break;
				const kind = String.fromCharCode(buf[0]), body = buf.subarray(5, 5 + n);
				buf = buf.subarray(5 + n);
				this._frame(kind, body);
			}
		});
		sock.on('error', (e) => this._fail(Object.assign(new Error(`claude runner (${socketPath}): ${e.message}`), { code: e.code })));
		sock.on('close', () => { if (!this._done) this._fail(new Error('claude runner closed the connection before claude exited')); });
	}

	_write(buf, cb) {
		if (this._done || this._sock.destroyed) return cb(); // like a child that has exited: drop the write (stdin 'error' is not raised)
		this._sock.write(buf, (e) => cb(e && !this._done ? e : undefined));
	}

	_frame(kind, body) {
		if (kind === 'O') { if (!this.stdout.push(Buffer.from(body))) this._sock.pause(); }
		else if (kind === 'R') { if (!this.stderr.push(Buffer.from(body))) this._sock.pause(); }
		else if (kind === 'P') {
			const st = JSON.parse(body); this.pid = st.pid; this.proto = Number(st.proto) || 1; this._started = true; this.emit('spawn'); // proto: the runner's protocol level (a runner that sends none is level 1)
			for (const s of this._pendingSignals.splice(0)) this._signal(s);
		} else if (kind === 'X') { const x = JSON.parse(body); this._finish(x.code ?? null, x.signal ?? null); }
		else if (kind === 'F') { this._fail(new Error(JSON.parse(body).error || 'claude runner refused')); }
	}

	_finish(code, signal) {
		if (this._done) return;
		this._done = true; this.exitCode = code; this.signalCode = signal;
		this.stdout.push(null); this.stderr.push(null);
		this._sock.end();
		this.emit('exit', code, signal);
		this.emit('close', code, signal);
	}

	_fail(err) {
		if (this._done) return;
		this._done = true;
		this.stdout.push(null); this.stderr.push(null);
		this._sock.destroy();
		if (this.listenerCount('error')) this.emit('error', err); else console.error('[runner]', err.message);
		// a refused or lost process still has to end for whoever waits on 'exit' (the SDK does); 1 = it did not run properly
		this.exitCode = 1;
		this.emit('exit', 1, null);
		this.emit('close', 1, null);
	}

	_signal(name) { if (!this._done && !this._sock.destroyed) this._sock.write(frame('K', name)); }

	kill(signal = 'SIGTERM') {
		if (this._done) return false;
		const name = typeof signal === 'number' ? Object.entries(SIGNUMS).find(([, n]) => n === signal)?.[0] || 'SIGTERM' : String(signal);
		this.killed = true;
		if (this._started) this._signal(name); else this._pendingSignals.push(name);
		return true;
	}

	resize(cols, rows) { if (!this._done) this._sock.write(frame('W', JSON.stringify({ cols, rows }))); }
}
const SIGNUMS = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGUSR2: 12, SIGTERM: 15, SIGCONT: 18, SIGSTOP: 19 };

// Starts `claude ARGS` on the host. cwd: a directory that exists there (default: the runner's HOME).
// scope {slice, unit}: run it in that systemd scope (lib/scope.mjs). pty {cols, rows}: on a terminal.
// signal: an AbortSignal; aborting it SIGTERMs the process (as Node's spawn({signal}) does).
export function runnerSpawn(args, { cwd, env, signal, scope, pty, socket = runnerSocket(), token = runnerToken(), hostMap } = {}) {
	if (!socket) throw new Error('CLAUDE_RUNNER is not set');
	const tcp = tcpTarget(socket);
	if (tcp && !token) throw new Error('CLAUDE_RUNNER is a TCP runner but CLAUDE_RUNNER_TOKEN is not set');
	if (tcp && cwd) cwd = winUnderMap(cwd, hostMap) ? cwd : hostCwd(cwd, ...(hostMap ? [hostMap] : [])) || undefined; // the Windows folder (a Windows path under a mapped folder is passed as given: the spelling a chat's transcript has), or none (the runner's home)
	const header = { ...(tcp ? { token } : {}), args: [...args], ...(cwd ? { cwd } : {}), env: cleanEnv(env), ...(scope ? { scope } : {}), ...(pty ? { pty } : {}) };
	const p = new RunnerProcess(socket, header, tcp);
	if (signal) {
		const onAbort = () => p.kill('SIGTERM');
		if (signal.aborted) queueMicrotask(onAbort); else { signal.addEventListener('abort', onAbort, { once: true }); p.once('exit', () => signal.removeEventListener('abort', onAbort)); }
	}
	return p;
}

// Which protocol level does the runner speak (the P frame's "proto"; none = 1)? Level 2 (the Windows runner, 2026-12-15) sets BUILD_RUNNER_DIR in
// the child's environment, which a host chat's buildctl entry uses (lib/host-chat.mjs). Asked by running `claude --version` through it; resolves
// 0 when it could not be told (no runner, refused, unreachable), never rejects.
export function runnerProto(opts = {}) {
	return new Promise((resolve) => {
		let p; try { p = runnerSpawn(['--version'], opts); } catch { return resolve(0); }
		const t = setTimeout(() => { resolve(0); p.kill('SIGKILL'); }, opts.timeout || 15_000); t.unref?.();
		p.stdout.resume(); p.stderr.resume(); p.on('error', () => {});
		p.once('spawn', () => { clearTimeout(t); resolve(p.proto || 1); });
		p.once('close', () => { clearTimeout(t); resolve(p.proto || 0); });
	});
}

// The SDK hands a spawner {command, args}: `command` is its own bundled claude (or node/bun + a cli.js for a
// JS build). Only the arguments for claude itself go to the runner.
export function claudeArgs(command, args) {
	if (!/^(node|bun|deno)(\.exe)?$/i.test(path.basename(String(command || '')))) return args;
	const i = args.findIndex((a) => /\.(c|m)?js$/.test(a));
	return i >= 0 ? args.slice(i + 1) : args;
}

// For options.spawnClaudeCodeProcess (chats, autonames, the board, warm questions). undefined when host mode is off.
// hostCwd: a Windows folder to start in instead of the one the SDK passes (a resumed chat, in the spelling its transcript has: lib/host-history.mjs resumeCwd)
export function runnerSpawner(scope, { hostCwd, socket, token, hostMap } = {}) {
	if (!runnerOn()) return undefined;
	return ({ command, args, cwd, env, signal }) => runnerSpawn(claudeArgs(command, args), { cwd: hostCwd || cwd, env, signal, scope, ...(socket ? { socket } : {}), ...(token ? { token } : {}), ...(hostMap ? { hostMap } : {}) });
}

// `claude ARGS` to completion, on the host. Resolves (never rejects) with spawnSync's shape plus `code`:
// { status, code, signal, stdout, stderr, error }.
export function runnerExec(args, { env, cwd, timeout = 30_000, input, socket, token } = {}) {
	return new Promise((resolve) => {
		let p;
		try { p = runnerSpawn(args, { env, cwd, socket, ...(token ? { token } : {}) }); } catch (error) { return resolve({ status: null, code: null, signal: null, stdout: '', stderr: '', error }); }
		const out = [], err = []; let error = null, timedOut = false;
		p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
		p.on('error', (e) => { error ||= e; });
		const timer = timeout > 0 ? setTimeout(() => { timedOut = true; p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 2000).unref(); }, timeout) : null;
		p.once('close', (code, signal) => {
			clearTimeout(timer);
			if (timedOut && !error) error = Object.assign(new Error(`claude ${args.join(' ')} timed out`), { code: 'ETIMEDOUT' });
			resolve({ status: error && !p._started ? null : code, code, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), error });
		});
		if (input != null) p.stdin.end(input); else p.stdin.end();
	});
}

// `claude <args>` -> { code, stdout, stderr, error }: the host's claude through the runner in host mode, else the local one. One shape
// for both (runnerExec answers spawnSync-style with `status`), so callers test `code` either way.
const execFileP = promisify(execFile);
// host: false = a chat that runs in the container in host mode (lib/host-chat.mjs)
export async function claudeExec(args, { env, timeout = 30_000, host = true } = {}) {
	if (runnerOn() && host) { const r = await runnerExec(args, { env, timeout }); return { code: r.error ? 1 : r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || undefined }; }
	try { const o = await execFileP('claude', args, { env, encoding: 'utf8', timeout }); return { code: 0, stdout: o.stdout, stderr: o.stderr }; }
	catch (e) { return { code: e.code ?? 1, stdout: e.stdout, stderr: e.stderr, error: e }; }
}

/* `claude ARGS` run as a scheduled job (`build-job exec`, lane 3 of the cjob migration): to completion like claudeExec, but with a
   cwd, no stdin, and a stop that ends the WHOLE process group (a local claude is its own group leader; through the host runner it is
   the runner's process that gets the signal). `run` is { kill(), stopped }, filled in so the caller (a SIGTERM, the timeout) can stop it.
   Resolves, never rejects: { code, signal, stdout, stderr, timedOut, error }. Output is capped (8 MB each); the tail is what a failure shows. */
export function claudeRun(args, { cwd, env, run = { stopped: false, kill() {} }, timeout = 0, killGraceMs = run.killGraceMs ?? 5000, spawnFn = spawn } = {}) {
	return new Promise((resolve) => {
		let p, group = false;
		try {
			if (runnerOn()) p = runnerSpawn(args, { cwd, env });
			else { p = spawnFn('claude', args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); group = true; }
		} catch (error) { return resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, error }); }
		const CAP = 8 << 20, take = (acc) => (d) => { if (acc.n < CAP) { acc.n += d.length; acc.b.push(d); } };
		const out = { n: 0, b: [] }, err = { n: 0, b: [] }; let error = null, timedOut = false, started = false;
		p.stdout?.on('data', take(out)); p.stderr?.on('data', take(err));
		p.on('spawn', () => { started = true; });
		p.on('error', (e) => { error ||= e; });
		const sig = (s) => { try { if (group) process.kill(-p.pid, s); else p.kill(s); } catch {} };
		run.kill = () => { run.stopped = true; sig('SIGTERM'); setTimeout(() => sig('SIGKILL'), killGraceMs).unref?.(); };
		if (run.stopped) run.kill();
		const t = timeout > 0 ? setTimeout(() => { timedOut = true; run.kill(); }, timeout) : null;
		p.once('close', (code, signal) => {
			clearTimeout(t);
			resolve({ code: error && !started && !runnerOn() ? null : code, signal, stdout: Buffer.concat(out.b).toString('utf8'), stderr: Buffer.concat(err.b).toString('utf8'), timedOut, error });
		});
	});
}
