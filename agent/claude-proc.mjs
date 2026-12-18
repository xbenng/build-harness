// A chat's claude on this machine, driven over one `claude` stream (docs/dev/remote-machines.md, "Inside the channel: streams").
// The stream's DATA frames carry the host runner's frame letters (runner/build-runner) as their first byte, so the build server's
// side can mirror RunnerProcess:
//   server → agent   I stdin bytes · E stdin EOF · K signal name · W {cols, rows} (ignored: chats have no terminal)
//   agent → server   P {pid, proto} started · O stdout · R stderr · X {code, signal} exited · F {error} could not start
// Processes are started the way the runners start them: only the configured claude binary, never through a shell, with this
// machine's own environment and the server's variables laid over it except those that describe the server (DENY). On Linux and
// macOS claude leads its own process group, so a stop reaches everything it started; on Windows a stop first closes stdin (claude
// finishes its transcript line and exits on EOF) and ends the whole tree with taskkill after a grace period, as the Windows runner does.
import { spawn, execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

const WIN = process.platform === 'win32';
export const PROTO = 3; // the runner protocol level this speaks (3: over a build-agent channel)
const ENDS = new Set(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGKILL']);
const OTHER = new Set(['SIGUSR1', 'SIGUSR2', 'SIGCONT', 'SIGSTOP', 'SIGTSTP', 'SIGWINCH']);

// Variables the server may not set for a process here: they describe the server's computer, not this one (runner/build-runner's
// list, plus the credentials and config locations build never forwards to another machine).
export const DENY = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'HOSTNAME', 'SHLVL', '_', 'MAIL', 'container',
	'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ', 'TERMINFO', 'TERMINFO_DIRS', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS',
	'NODE_ENV', 'NODE_VERSION', 'YARN_VERSION', 'UV_THREADPOOL_SIZE', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
	'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_SSH_COMMAND', 'DBUS_SESSION_BUS_ADDRESS', 'DBUS_SYSTEM_BUS_ADDRESS', 'SSH_AUTH_SOCK',
	'SSH_AGENT_PID', 'GPG_AGENT_INFO', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'INVOCATION_ID', 'JOURNAL_STREAM', 'SYSTEMD_EXEC_PID',
	'MANAGERPID', 'NOTIFY_SOCKET', 'WATCHDOG_PID', 'WATCHDOG_USEC', 'CLAUDE_RUNNER', 'CLAUDE_BIN', 'BUILD_RUNNER_SOCKET', 'BUILD_CTL_SOCKET',
	'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'BUILD_PROGRESS', 'USERPROFILE', 'APPDATA',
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

const frame = (kind, payload = Buffer.alloc(0)) => Buffer.concat([Buffer.from(kind, 'latin1'), Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload))]);
const json = (v) => Buffer.from(JSON.stringify(v));

/* Serves one `claude` stream: header { args, cwd, env }. bin: the claude binary. Resolves when the process is gone.
   onProcess(child): a hook for the agent (tracking running chats). */
export function runClaude(stream, header, { bin, killGraceMs = 5000, log = () => {}, onProcess } = {}) {
	const fail = (error) => { stream.write(frame('F', json({ error }))); stream.end(); };
	if (!bin) return fail('claude is not installed on this machine (or build-agent cannot find it: set BUILD_AGENT_CLAUDE)');
	const args = Array.isArray(header.args) ? header.args.map(String) : [];
	const cwd = header.cwd ? String(header.cwd) : os.homedir();
	if (!path.isAbsolute(cwd)) return fail(`not an absolute folder: ${cwd}`);
	let child;
	try {
		child = spawn(bin, args, { cwd, env: childEnv(header.env), stdio: ['pipe', 'pipe', 'pipe'], detached: !WIN, windowsHide: true });
	} catch (e) { return fail(`could not start claude: ${e.message}`); }
	let started = false, done = false, stdinOpen = true, graceTimer = null, killedWith = null;
	child.once('error', (e) => { if (!started) { done = true; fail(`could not start claude in ${cwd}: ${e.code === 'ENOENT' ? 'the folder or the claude binary is missing' : e.message}`); } });
	child.once('spawn', () => {
		started = true;
		log(`started claude (pid ${child.pid}) in ${cwd}`);
		onProcess?.(child);
		stream.write(frame('P', json({ pid: child.pid, proto: PROTO })));
	});
	const stopStdin = () => { if (stdinOpen) { stdinOpen = false; try { child.stdin.end(); } catch {} } };
	const kill = (name) => {
		if (done || !started) return;
		if (!ENDS.has(name)) { if (!WIN && OTHER.has(name)) try { process.kill(-child.pid, name); } catch {} return; }
		killedWith ||= name;
		if (name === 'SIGKILL') return endTree(child.pid);
		if (WIN) { stopStdin(); if (!graceTimer) { graceTimer = setTimeout(() => endTree(child.pid), killGraceMs); graceTimer.unref?.(); } return; }
		try { process.kill(-child.pid, name); } catch {}
		if (!graceTimer) { graceTimer = setTimeout(() => endTree(child.pid), killGraceMs); graceTimer.unref?.(); }
	};
	child.stdout.on('data', (d) => stream.write(frame('O', d)));
	child.stderr.on('data', (d) => stream.write(frame('R', d)));
	child.stdin.on('error', () => {});
	stream.on('data', (d) => {
		if (!d.length) return;
		const kind = String.fromCharCode(d[0]), body = d.subarray(1);
		if (kind === 'I') { if (stdinOpen && !child.stdin.destroyed) child.stdin.write(body); }
		else if (kind === 'E') stopStdin();
		else if (kind === 'K') kill(body.toString());
	});
	// the server went away (milestone 5 lets a process outlive this): end it, gently first
	stream.once('close', () => { if (!done) { stopStdin(); kill('SIGTERM'); } });
	return new Promise((resolve) => {
		child.once('close', (code, signal) => {
			done = true; clearTimeout(graceTimer);
			log(`claude (pid ${child.pid}) exited ${signal || code}`);
			if (!stream.closed) { stream.write(frame('X', json({ code: code ?? null, signal: signal || (code == null ? killedWith : null) }))); stream.end(); }
			resolve();
		});
	});
}
