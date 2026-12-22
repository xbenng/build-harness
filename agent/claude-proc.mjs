// Chats' claude processes on this machine (docs/dev/remote-machines.md, "Inside the channel: streams"), which outlive the connection
// to the build server: a link that drops (a relay restart, a laptop changing networks) leaves the process running and its output kept,
// and the server picks it up again where it left off.
//
// Frames on a `claude` or `claude.resume` stream are a letter, a u32 sequence number and a body. The letters are the host runner's
// (runner/build-runner), so the server's side mirrors RunnerProcess:
//   server → agent   I stdin · E stdin EOF · K signal name · A {out}: the server has everything up to `out` (the agent may drop it)
//   agent → server   P {pid, proto} started · O stdout · R stderr · X {code, signal} exited · F {error} failed or lost
//                    Z {in} (seq 0): every input up to `in` was taken; sent on resume and every ACK_IN inputs
// Each side numbers its own frames from 1 and ignores a number it has already seen, so frames sent again after a reconnect are never
// applied twice. Output is kept until acknowledged (at most bufferMax bytes: a process whose unacknowledged output outgrows that while
// nobody is connected cannot be resumed faithfully and is stopped); a process nobody resumes within orphanMs is stopped; an exited
// one is kept until its exit is acknowledged. keep(keys) handles every detached process the server no longer knows (it restarted):
// an idle one is stopped; one in the middle of a turn finishes that turn first (issue #35), with nobody to ask (a permission or other
// control request is answered no), and then ends; a new process for the same session stops it first, so two processes never write
// one transcript.
//
// Processes start the way the runners start them: only the configured claude binary, never through a shell, with this machine's own
// environment and the server's variables laid over it except those that describe the server (DENY). Linux/macOS: claude leads its own
// process group, so a stop reaches everything it started. Windows: a stop first closes stdin (claude finishes its transcript line and
// exits on EOF) and ends the whole tree with taskkill after a grace period, as the Windows runner does.
import { spawn, execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { folderOf } from './folders.mjs';
import { progressEnv } from './progress.mjs';

const WIN = process.platform === 'win32';
export const PROTO = 3; // the runner protocol level this speaks (3: over a build-agent channel, resumable)
export const ORPHAN_MS = 30 * 60_000, BUFFER_MAX = 16 << 20, ACK_IN = 64;
const ENDS = new Set(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGKILL']);
const OTHER = new Set(['SIGUSR1', 'SIGUSR2', 'SIGCONT', 'SIGSTOP', 'SIGTSTP', 'SIGWINCH']);
const KEY = /^[0-9a-f]{32}$/;
export const FINISH_MS = 30 * 60_000; // the longest a turn build no longer watches may run on
// the session a claude command line is for (--resume or --session-id), so a new process for it can stop one still finishing
export const sessionOf = (args) => { const i = args.findIndex((a) => a === '--resume' || a === '--session-id'); return i >= 0 ? args[i + 1] || null : null; };

// Variables the server may not set for a process here: they describe the server's computer, not this one (runner/build-runner's
// list, plus config locations). CLAUDE_CODE_OAUTH_TOKEN and ANTHROPIC_API_KEY may come: build sends one only when a spare login pays for
// the chat (app/lib/remote-machine.mjs payEnv), as it does for its own chats; it stays in that process's environment, never on disk.
export const DENY = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'HOSTNAME', 'SHLVL', '_', 'MAIL', 'container',
	'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ', 'TERMINFO', 'TERMINFO_DIRS', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS',
	'NODE_ENV', 'NODE_VERSION', 'YARN_VERSION', 'UV_THREADPOOL_SIZE', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
	'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_SSH_COMMAND', 'DBUS_SESSION_BUS_ADDRESS', 'DBUS_SYSTEM_BUS_ADDRESS', 'SSH_AUTH_SOCK',
	'SSH_AGENT_PID', 'GPG_AGENT_INFO', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'INVOCATION_ID', 'JOURNAL_STREAM', 'SYSTEMD_EXEC_PID',
	'MANAGERPID', 'NOTIFY_SOCKET', 'WATCHDOG_PID', 'WATCHDOG_USEC', 'CLAUDE_RUNNER', 'CLAUDE_BIN', 'BUILD_RUNNER_SOCKET', 'BUILD_CTL_SOCKET',
	'CLAUDE_CONFIG_DIR', 'ANTHROPIC_AUTH_TOKEN', 'BUILD_PROGRESS', 'USERPROFILE', 'APPDATA',
	'LOCALAPPDATA', 'PROGRAMDATA', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'HOMEDRIVE', 'HOMEPATH']);
const DENY_PREFIX = ['LD_', 'DYLD_', 'PYTHON', 'LC_', 'XDG_', 'npm_', 'NPM_', 'COREPACK_', 'DOCKER_', 'BUN_', 'LISTEN_', 'GCONV_', 'MALLOC_'];
const DENY_UP = new Set([...DENY].map((n) => n.toUpperCase())), PREFIX_UP = DENY_PREFIX.map((p) => p.toUpperCase());
// compared without case on every platform (Windows names are case-insensitive, and nothing legitimate differs only by case)
export const denied = (name) => { const n = String(name).toUpperCase(); return DENY_UP.has(n) || PREFIX_UP.some((p) => n.startsWith(p)); };
export function childEnv(serverEnv, own = process.env) {
	const env = { ...own };
	for (const [k, v] of Object.entries(serverEnv || {})) if (typeof v === 'string' && !denied(k) && !/[=\0]/.test(k)) env[k] = v;
	return env;
}

// The claude this agent runs: --claude-bin / BUILD_AGENT_CLAUDE, else the native installer's place, else `claude` on PATH.
export async function findClaude(explicit = process.env.BUILD_AGENT_CLAUDE) {
	if (explicit) return explicit;
	const home = os.homedir();
	const tries = WIN ? [path.join(home, '.local', 'bin', 'claude.exe')] : [path.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', '/usr/bin/claude'];
	for (const f of tries) if (await fsp.access(f).then(() => true, () => false)) return f;
	for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
		const f = path.join(dir, WIN ? 'claude.exe' : 'claude');
		if (dir && await fsp.access(f).then(() => true, () => false)) return f;
	}
	return null;
}

function endTree(pid, name = 'SIGKILL') {
	if (WIN) { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); return; }
	try { process.kill(-pid, name); } catch { try { process.kill(pid, name); } catch {} }
}

export function frame(letter, seq, body = Buffer.alloc(0)) {
	const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(seq >>> 0, 1);
	return Buffer.concat([h, Buffer.isBuffer(body) ? body : Buffer.from(String(body))]);
}
export const parseFrame = (d) => (d.length >= 5 ? { letter: String.fromCharCode(d[0]), seq: d.readUInt32BE(1), body: d.subarray(5) } : null);
const json = (v) => Buffer.from(JSON.stringify(v));

class Proc {
	constructor(reg, key) {
		this.reg = reg; this.key = key; this.child = null; this.started = false; this.done = false;
		this.out = []; this.outBytes = 0; this.outSeq = 0; this.inSeq = 0; this.stream = null; this.orphan = null;
		this.stdinOpen = true; this.graceTimer = null; this.killedWith = null; this.lost = false;
		this.session = null; this.asked = 0; this.answered = 0; this.inLine = ''; this.outLine = ''; this.finishing = false; this.closed = null; this.pending = new Map(); // control requests not answered yet: id -> line
	}
	get busy() { return this.asked > this.answered; } // a user message went in and no result came out yet
	// stream-json lines, read for what finishing a turn needs: user messages in, results and control requests out
	scanIn(d) {
		this.inLine = this.lines(this.inLine + d, (l) => {
			if (/^\{"type":"user"/.test(l)) this.asked++;
			else if (/^\{"type":"control_response"/.test(l)) { try { this.pending.delete(JSON.parse(l).response?.request_id); } catch {} }
		});
	}
	scanOut(d) {
		this.outLine = this.lines(this.outLine + d, (l) => {
			if (/^\{"type":"result"/.test(l)) { this.answered = this.asked; if (this.finishing) { this.reg.log(`claude ${this.key.slice(0, 8)}: finished its turn; ending it`); this.stopStdin(); } }
			else if (/^\{"type":"control_request"/.test(l)) { if (this.finishing) this.refuse(l); else { try { const id = JSON.parse(l).request_id; if (id && this.pending.size < 100) this.pending.set(id, l); } catch {} } }
		});
	}
	lines(text, each) { const parts = text.split('\n'); const rest = parts.pop(); for (const l of parts) each(l.trimStart()); return rest.length > 1 << 20 ? '' : rest; }
	// nobody is there to answer: a permission request is denied, anything else fails, so the turn goes on without waiting
	refuse(l) {
		let m; try { m = JSON.parse(l); } catch { return; }
		const id = m.request_id, why = 'build restarted while this turn was running, so nobody can answer this now';
		const response = m.request?.subtype === 'can_use_tool' ? { subtype: 'success', request_id: id, response: { behavior: 'deny', message: why } } : { subtype: 'error', request_id: id, error: why };
		try { this.child.stdin.write(JSON.stringify({ type: 'control_response', response }) + '\n'); } catch {}
	}
	// build restarted and no longer knows this process: let the turn in progress finish (then stdin closes and claude exits)
	finish() {
		this.finishing = true; this.out = []; this.outBytes = 0; clearTimeout(this.orphan);
		for (const l of this.pending.values()) this.refuse(l); // one it was already waiting on when build went away
		this.pending.clear();
		this.orphan = setTimeout(() => { this.reg.log(`claude ${this.key.slice(0, 8)}: its turn ran past ${FINISH_MS / 60_000} min; stopping it`); this.kill('SIGTERM'); this.reg.forget(this); }, this.reg.finishMs);
		this.orphan.unref?.();
	}
	emit(letter, body) {
		if (this.finishing) return; // nobody will read it
		const f = frame(letter, ++this.outSeq, body);
		this.out.push({ seq: this.outSeq, f }); this.outBytes += f.length;
		if (this.outBytes > this.reg.bufferMax && !this.stream && !this.lost) { this.lost = true; this.reg.log(`claude ${this.key.slice(0, 8)}: output outgrew the buffer while disconnected; stopping it`); this.kill('SIGTERM'); }
		if (this.stream && !this.stream.closed) this.stream.write(f);
	}
	ackOut(n) { while (this.out.length && this.out[0].seq <= n) this.outBytes -= this.out.shift().f.length; if (this.done && !this.out.length) this.reg.forget(this); }
	attach(stream) {
		this.stream = stream; clearTimeout(this.orphan); this.orphan = null;
		stream.on('data', (d) => this.input(d));
		stream.once('close', () => { if (this.stream === stream) this.detach(); });
	}
	detach() {
		this.stream = null;
		if (this.done && !this.out.length) return this.reg.forget(this);
		this.orphan = setTimeout(() => { this.reg.log(`claude ${this.key.slice(0, 8)}: nobody came back for it; stopping it`); this.kill('SIGTERM'); this.reg.forget(this); }, this.reg.orphanMs);
		this.orphan.unref?.();
	}
	input(d) {
		const f = parseFrame(d); if (!f) return;
		if (f.letter === 'A') return this.ackOut(JSON.parse(f.body).out | 0);
		if (f.seq <= this.inSeq) return; // sent again after a reconnect: already applied
		if (f.seq !== this.inSeq + 1) return this.stream?.reset(`input frame ${f.seq} after ${this.inSeq}`);
		this.inSeq = f.seq;
		if (f.letter === 'I') { if (this.stdinOpen && this.child && !this.child.stdin.destroyed) { this.scanIn(f.body); this.child.stdin.write(f.body); } }
		else if (f.letter === 'E') this.stopStdin();
		else if (f.letter === 'K') this.kill(f.body.toString());
		if (this.inSeq % ACK_IN === 0 && this.stream) this.stream.write(frame('Z', 0, json({ in: this.inSeq })));
	}
	stopStdin() { if (this.stdinOpen) { this.stdinOpen = false; try { this.child?.stdin.end(); } catch {} } }
	kill(name) {
		if (this.done || !this.started) return;
		if (!ENDS.has(name)) { if (!WIN && OTHER.has(name)) try { process.kill(-this.child.pid, name); } catch {} return; }
		this.killedWith ||= name;
		if (name === 'SIGKILL') return endTree(this.child.pid);
		if (WIN) this.stopStdin(); else try { process.kill(-this.child.pid, name); } catch {}
		if (!this.graceTimer) { const pid = this.child.pid; this.graceTimer = setTimeout(() => endTree(pid), this.reg.killGraceMs); this.graceTimer.unref?.(); }
	}
}

export class ClaudeProcs {
	constructor({ bin, killGraceMs = 5000, orphanMs = ORPHAN_MS, finishMs = FINISH_MS, bufferMax = BUFFER_MAX, log = () => {}, progressDir = null } = {}) {
		this.progressDir = progressDir; // each chat's progress-bar file (progress.mjs); none: no bars
		this.bin = bin; this.killGraceMs = killGraceMs; this.orphanMs = orphanMs; this.finishMs = finishMs; this.bufferMax = bufferMax; this.log = log;
		this.byKey = new Map();
	}
	forget(p) { clearTimeout(p.orphan); if (this.byKey.get(p.key) === p) this.byKey.delete(p.key); }

	// a new process: header { key, args, cwd, env }
	async start(stream, header) {
		// input that comes before claude runs is kept: a stream drops data nobody listens for, and on a fast link the first message arrives
		// with the opening itself (the process then waited for it for ever)
		const early = [], keep = (d) => early.push(d); stream.on('data', keep);
		const bin = await this.bin;
		const fail = (error) => { stream.write(frame('F', 1, json({ error }))); stream.end(); };
		if (!KEY.test(String(header.key))) return fail('bad process key');
		if (this.byKey.has(header.key)) return fail('that process key is in use');
		if (!bin) return fail('claude is not installed on this machine (or build-agent cannot find it: set BUILD_AGENT_CLAUDE)');
		const args = Array.isArray(header.args) ? header.args.map(String) : [];
		const cwd = header.cwd ? String(header.cwd) : os.homedir();
		if (!path.isAbsolute(cwd)) return fail(`not an absolute folder: ${cwd}`);
		// a process still finishing a turn for this session (build restarted): stopped first, so two never write one transcript
		const session = sessionOf(args), old = session && [...this.byKey.values()].find((o) => o.finishing && o.session === session && !o.done);
		if (old) { this.log(`claude ${old.key.slice(0, 8)}: a new turn for its chat; stopping the one still finishing`); old.kill('SIGTERM'); await Promise.race([old.closed, new Promise((r) => setTimeout(r, this.killGraceMs + 1000))]); this.forget(old); }
		const p = new Proc(this, header.key);
		p.session = session;
		this.byKey.set(p.key, p);
		p.attach(stream);
		let child;
		const env = childEnv(header.env);
		if (this.progressDir) await progressEnv(env, this.progressDir, session);
		if (header.profile) { // a build profile's own Claude folder here (folders.mjs, issue #41), made on first use (its sign-in)
			try { env.CLAUDE_CONFIG_DIR = folderOf(String(header.profile)); await fsp.mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 }); }
			catch (e) { this.forget(p); return fail(`no Claude folder for that profile: ${e.message}`); }
		}
		try { child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: !WIN, windowsHide: true }); }
		catch (e) { this.forget(p); return fail(`could not start claude: ${e.message}`); }
		p.child = child; stream.off('data', keep); for (const d of early.splice(0)) p.input(d);
		child.once('error', (e) => { if (!p.started) { p.done = true; p.emit('F', json({ error: `could not start claude in ${cwd}: ${e.code === 'ENOENT' ? 'the folder or the claude binary is missing' : e.message}` })); p.stream?.end(); this.forget(p); } });
		child.once('spawn', () => { p.started = true; this.log(`started claude (pid ${child.pid}) in ${cwd}`); p.emit('P', json({ pid: child.pid, proto: PROTO })); });
		p.closed = new Promise((r) => child.once('close', r));
		child.stdout.on('data', (d) => { p.scanOut(d); p.emit('O', d); });
		child.stderr.on('data', (d) => p.emit('R', d));
		child.stdin.on('error', () => {});
		child.once('close', (code, signal) => {
			if (!p.started) return;
			p.done = true; clearTimeout(p.graceTimer);
			this.log(`claude (pid ${child.pid}) exited ${signal || code}`);
			p.emit(p.lost ? 'F' : 'X', json(p.lost ? { error: 'its output outgrew what the agent keeps while build was away' } : { code: code ?? null, signal: signal || (code == null ? p.killedWith : null) }));
			if (!p.stream) p.detach();
		});
	}

	// picks up a process after a reconnect: header { key, out } (the last output frame the server has)
	resume(stream, header) {
		const p = this.byKey.get(String(header.key));
		const fail = (error) => { stream.write(frame('F', 0, json({ error, gone: true }))); stream.end(); };
		if (!p) return fail('that claude process is no longer on this machine');
		const have = Number(header.out) | 0;
		if (p.out.length && p.out[0].seq > have + 1) return fail('output was lost while build was away');
		p.stream?.reset('resumed elsewhere');
		p.ackOut(have);
		p.attach(stream);
		stream.write(frame('Z', 0, json({ in: p.inSeq })));
		for (const o of p.out) stream.write(o.f);
	}

	// the server's processes after it (re)connects: any detached one it does not name is stopped
	keep(keys) {
		const want = new Set((Array.isArray(keys) ? keys : []).map(String));
		let stopped = 0;
		let finishing = 0;
		for (const p of [...this.byKey.values()]) {
			if (want.has(p.key) || p.stream || p.finishing) continue;
			if (p.busy && !p.done && p.stdinOpen) { finishing++; p.finish(); continue; }
			stopped++; p.kill('SIGTERM'); this.forget(p);
		}
		if (stopped) this.log(`stopped ${stopped} claude process(es) the build server no longer knows`);
		if (finishing) this.log(`${finishing} claude process(es) the build server no longer knows are finishing their turn`);
		return { stopped, finishing };
	}
	// the agent is stopping: every claude it runs goes too (gently first), as when the host runner stops
	stopAll() { for (const p of [...this.byKey.values()]) { if (!p.done) p.kill('SIGTERM'); this.forget(p); } }
	get running() { return [...this.byKey.values()].filter((p) => !p.done).length; }
}
