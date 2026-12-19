// The in-app terminal for a chat on this machine (docs/dev/remote-machines.md): a login shell in the chat's folder, in a pseudo-terminal
// made by the same helper build uses for its own terminals (app/lib/pty-helper.py; Node has no pty without a native module).
// One `pty` stream per terminal; DATA frames are a letter and a body:
//   server → agent   I keystrokes · W {cols, rows}
//   agent → server   O output · X {code} the shell ended · F {error} it could not start
// Linux and macOS only for now: Windows has no python pty, and a pipe-based shell would break interactive programs, so a Windows machine
// says the terminal is not available there instead.
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './claude-proc.mjs';

export const PTY_HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'lib', 'pty-helper.py');
const say = (stream, letter, body) => stream.write(Buffer.concat([Buffer.from(letter), Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]));

export function servePty(stream, header, { log = () => {}, python = process.env.BUILD_AGENT_PYTHON || 'python3' } = {}) {
	const fail = (error) => { say(stream, 'F', { error }); stream.end(); };
	if (process.platform === 'win32') return fail('A terminal on a Windows machine is not available yet.');
	const cwd = path.isAbsolute(String(header.cwd || '')) ? String(header.cwd) : os.homedir();
	const cols = Math.max(2, Math.min(1000, Number(header.cols) || 100)), rows = Math.max(2, Math.min(500, Number(header.rows) || 30));
	const shell = process.env.SHELL || '/bin/sh';
	let child;
	try {
		child = spawn(python, [PTY_HELPER, String(cols), String(rows), shell, '-l'], { cwd, env: { ...childEnv({}), TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] });
	} catch (e) { return fail(`could not start a terminal: ${e.message}`); }
	let started = false;
	child.once('error', (e) => { if (!started) fail(e.code === 'ENOENT' ? 'python3 is needed on this machine for the terminal' : `could not start a terminal: ${e.message}`); });
	child.once('spawn', () => { started = true; log(`terminal (pid ${child.pid}) in ${cwd}`); });
	child.stdout.on('data', (d) => say(stream, 'O', d));
	child.stdin.on('error', () => {}); child.stdio[3]?.on('error', () => {});
	stream.on('data', (d) => {
		if (!d.length) return;
		const letter = String.fromCharCode(d[0]), body = d.subarray(1);
		if (letter === 'I') child.stdin.write(body);
		else if (letter === 'W') { try { const w = JSON.parse(body); child.stdio[3]?.write(`${Number(w.cols) | 0} ${Number(w.rows) | 0}\n`); } catch {} }
	});
	stream.once('close', () => { try { child.stdin.end(); child.kill('SIGHUP'); } catch {} });
	child.once('close', (code) => { if (!stream.closed) { say(stream, 'X', { code }); stream.end(); } });
}
