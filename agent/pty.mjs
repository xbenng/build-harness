// The in-app terminal for a chat on this machine (docs/dev/remote-machines.md): a login shell in the chat's folder, in a pseudo-terminal
// made by the same helper build uses for its own terminals (app/lib/pty-helper.py; Node has no pty without a native module).
// One `pty` stream per terminal; DATA frames are a letter and a body:
//   server → agent   I keystrokes · W {cols, rows} · Q the terminal was closed: end the shell now
//   agent → server   O output · X {code} the shell ended · F {error} it could not start (gone: true on a resume = no such terminal)
// The shell outlives a dropped connection (issue #37): a `pty` stream that closes without Q leaves it running for KEEP_MS with the
// last TAIL_MAX bytes of its output, and a `pty.resume` stream { key, have } (have: the output bytes the server already has) takes it
// up again, with what it missed meanwhile. Nobody back within KEEP_MS: the shell is ended.
// Linux and macOS through the python pty helper; Windows through a ConPTY helper built on the machine (agent/conpty.cs, conpty.mjs),
// with PowerShell in the folder.
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './claude-proc.mjs';
import { conptyExe, frame, windowsShell } from './conpty.mjs';

export const PTY_HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'lib', 'pty-helper.py');
export const KEEP_MS = 10 * 60_000, TAIL_MAX = 512 << 10;
const KEY = /^[0-9a-f]{32}$/;
const say = (stream, letter, body) => stream.write(Buffer.concat([Buffer.from(letter), Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]));
const ptys = new Map(); // key -> Pty: the terminals that can be taken up again

// one shell: its output (the last TAIL_MAX bytes and how many there were in all), the stream showing it now, if any
class Pty {
	constructor(key, { keepMs }) { Object.assign(this, { key, keepMs, stream: null, tail: [], tailBytes: 0, total: 0, timer: null, ended: null, ops: null }); }
	output(d) {
		this.total += d.length; this.tail.push(d); this.tailBytes += d.length;
		while (this.tailBytes - this.tail[0].length >= TAIL_MAX) this.tailBytes -= this.tail.shift().length;
		if (this.stream && !this.stream.closed) say(this.stream, 'O', d);
	}
	// what the stream gets back on a resume: the bytes after `have`, or all that is kept with a note when some are gone
	since(have) {
		const all = Buffer.concat(this.tail), first = this.total - all.length;
		if (have >= first) return all.subarray(Math.min(all.length, have - first));
		return Buffer.concat([Buffer.from('\r\n[some output was lost while build was away]\r\n'), all]);
	}
	attach(stream) {
		clearTimeout(this.timer); this.timer = null;
		if (this.stream && this.stream !== stream && !this.stream.closed) this.stream.reset('taken up elsewhere');
		this.stream = stream;
		stream.on('data', (d) => {
			if (!d.length) return;
			const letter = String.fromCharCode(d[0]), body = d.subarray(1);
			if (letter === 'I') this.ops?.keys(body);
			else if (letter === 'W') { try { const w = JSON.parse(body); this.ops?.size(Number(w.cols) | 0, Number(w.rows) | 0); } catch {} }
			else if (letter === 'Q') this.close();
		});
		stream.once('close', () => { if (this.stream === stream) this.detach(); });
	}
	// the connection went: kept for keepMs, then ended
	detach() {
		this.stream = null;
		if (this.ended) return this.forget();
		this.timer = setTimeout(() => { this.close(); }, this.keepMs); this.timer.unref?.();
	}
	close() { this.ops?.stop(); this.forget(); }
	forget() { clearTimeout(this.timer); if (ptys.get(this.key) === this) ptys.delete(this.key); }
	// the shell ended (X) or could not start (F): told now, or kept for a resume
	end(letter, body) {
		this.ended = { letter, body };
		if (this.stream && !this.stream.closed) { say(this.stream, letter, body); this.stream.end(); this.forget(); }
	}
}

export function servePty(stream, header, { log = () => {}, dir = os.tmpdir(), python = process.env.BUILD_AGENT_PYTHON || 'python3', keepMs = KEEP_MS } = {}) {
	const cwd = path.isAbsolute(String(header.cwd || '')) ? String(header.cwd) : os.homedir();
	const cols = Math.max(2, Math.min(1000, Number(header.cols) || 100)), rows = Math.max(2, Math.min(500, Number(header.rows) || 30));
	const p = new Pty(KEY.test(String(header.key)) ? String(header.key) : null, { keepMs });
	if (p.key) { ptys.get(p.key)?.close(); ptys.set(p.key, p); } // no key (an older server): not kept, as before
	p.attach(stream);
	if (!p.key) stream.once('close', () => p.close());
	const fail = (error) => p.end('F', { error });
	if (process.platform === 'win32') return startWindows(p, { cwd, cols, rows, fail, log, dir });
	const shell = process.env.SHELL || '/bin/sh';
	let child;
	try {
		child = spawn(python, [PTY_HELPER, String(cols), String(rows), shell, '-l'], { cwd, env: { ...childEnv({}), TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] });
	} catch (e) { return fail(`could not start a terminal: ${e.message}`); }
	let started = false;
	child.once('error', (e) => { if (!started) fail(e.code === 'ENOENT' ? 'python3 is needed on this machine for the terminal' : `could not start a terminal: ${e.message}`); });
	child.once('spawn', () => { started = true; log(`terminal (pid ${child.pid}) in ${cwd}`); });
	child.stdout.on('data', (d) => p.output(d));
	child.stdin.on('error', () => {}); child.stdio[3]?.on('error', () => {});
	p.ops = {
		keys: (b) => child.stdin.write(b),
		size: (c, r) => child.stdio[3]?.write(`${c} ${r}\n`),
		stop: () => { try { child.stdin.end(); child.kill('SIGHUP'); } catch {} }
	};
	child.once('close', (code) => { if (started) p.end('X', { code }); });
}

// a terminal after a dropped connection: header { key, have }
export function resumePty(stream, header) {
	const p = ptys.get(String(header.key || ''));
	if (!p) { say(stream, 'F', { error: 'that terminal is no longer on this machine', gone: true }); return stream.end(); }
	const missed = p.since(Math.max(0, Number(header.have) || 0));
	p.attach(stream);
	if (missed.length) say(stream, 'O', missed);
	if (p.ended) { say(stream, p.ended.letter, p.ended.body); stream.end(); p.forget(); }
}

// the same frames through conpty.exe: keystrokes and sizes framed on its stdin (conpty.mjs), the console's output on its stdout
async function startWindows(p, { cwd, cols, rows, fail, log, dir }) {
	let exe; try { exe = await conptyExe(dir); } catch (e) { return fail(e.message); }
	if (!p.stream && !ptys.has(p.key)) return; // closed while the helper was being built
	const child = spawn(exe, [String(cols), String(rows), cwd, windowsShell()], { cwd, env: childEnv({}), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
	let why = '';
	child.stderr.on('data', (d) => { why = (why + d).slice(-400); });
	child.once('error', (e) => fail(`could not start a terminal: ${e.message}`));
	child.once('spawn', () => log(`terminal (pid ${child.pid}) in ${cwd}`));
	child.stdout.on('data', (d) => p.output(d));
	child.stdin.on('error', () => {});
	p.ops = {
		keys: (b) => child.stdin.write(frame('I', b)),
		size: (c, r) => child.stdin.write(frame('W', `${c} ${r}`)),
		stop: () => { try { child.stdin.end(); } catch {} setTimeout(() => { try { child.kill(); } catch {} }, 2000).unref(); }
	};
	child.once('close', (code) => { if (code === 1 && why.trim()) return fail(why.trim()); p.end('X', { code }); });
}
