// lib/term.mjs + lib/pty-helper.py without a server: env scrubbing, a pty with resize, a tmux session on a private socket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, Terminals, NAME_RE } from '../lib/term.mjs';
const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/pty-helper.py');

test('cleanEnv keeps the user env, drops the service env', () => {
	process.env.ALLOW_IPS = '192.168.0.0/16'; process.env.DATA_DIR = '/x'; process.env.CLAUDE_CONFIG_DIR = '/y';
	const e = cleanEnv({ EXTRA: '1' });
	assert.equal(e.ALLOW_IPS, undefined); assert.equal(e.DATA_DIR, undefined); assert.equal(e.CLAUDE_CONFIG_DIR, undefined);
	assert.equal(e.TERM, 'xterm-256color'); assert.equal(e.EXTRA, '1'); assert.ok(e.HOME && e.PATH.includes('/usr/bin'));
});

test('pty-helper runs a command in a terminal and takes resizes on fd 3', async () => {
	const p = spawn('python3', ['-I', HELPER, '80', '24', 'sh', '-c', 'stty size; read x; stty size; echo got-$x'], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] });
	let out = ''; p.stdout.on('data', (d) => { out += d; });
	const until = async (re) => { for (let i = 0; i < 330 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 30)); }; // 10 s: on a busy box sh took over 3 s to print its first line
	await until(/24 80/);
	p.stdio[3].write('100 33\n'); await new Promise((r) => setTimeout(r, 100));
	p.stdin.write('yes\r');
	const code = await new Promise((r) => p.on('close', r));
	assert.match(out, /24 80/); assert.match(out, /33 100/); assert.match(out, /got-yes/); assert.equal(code, 0);
});

test('Terminals: create, list, attach, input, kill on a private tmux socket', { skip: (() => { try { execFileSync('tmux', ['-V']); return false; } catch { return 'no tmux'; } })() }, async () => {
	const socket = `build-unit-${process.pid}`, t = new Terminals({ socket, scope: false });
	try {
		const name = await t.create({ cwd: '/tmp', label: 'unit' });
		assert.match(name, NAME_RE);
		const l = await t.list(); assert.equal(l.length, 1); assert.equal(l[0].label, 'unit'); assert.equal(l[0].cwd, '/tmp');
		let out = '';
		const exited = new Promise((r) => { var cid = t.attach(name, { cols: 90, rows: 20, onData: (d) => { out += d; }, onExit: r }); t._cid = cid; });
		for (let i = 0; i < 100 && !out; i++) await new Promise((r) => setTimeout(r, 30));
		t.input(t._cid, name, 'echo unit-$((20+1))\r');
		for (let i = 0; i < 100 && !/unit-21/.test(out); i++) await new Promise((r) => setTimeout(r, 30));
		assert.match(out, /unit-21/);
		assert.throws(() => t.input('nope', name, 'x'), /not attached/);
		await t.kill(name); await exited;
		assert.deepEqual(await t.list(), []);
		await assert.rejects(t.kill('bt-zzzzzz'), /no such terminal/);
	} finally { try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch {} }
});

// Docker images and boxes without a systemd user manager: systemd-run fails ("Failed to connect to bus"), every terminal did too
test('Terminals: falls back to plain tmux once when systemd-run has no user session', { skip: (() => { try { execFileSync('tmux', ['-V']); return false; } catch { return 'no tmux'; } })() }, async () => {
	const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
	const os = await import('node:os');
	const home = mkdtempSync(path.join(os.tmpdir(), 'term-noscope-')), bin = path.join(home, '.local/bin');
	mkdirSync(bin, { recursive: true });
	writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\necho "Failed to connect to bus: No such file or directory" >&2\nexit 1\n', { mode: 0o755 });
	const oldHome = process.env.HOME; process.env.HOME = home; // cleanEnv puts $HOME/.local/bin first on PATH
	const socket = `build-unit-ns-${process.pid}`, t = new Terminals({ socket, scope: true });
	const errs = []; const oldErr = console.error; console.error = (...a) => errs.push(a.join(' '));
	try {
		const name = await t.create({ cwd: home });
		assert.ok(name, 'a terminal was made');
		assert.equal(t.scope, false, 'later terminals skip systemd-run');
		assert.ok((await t.list()).some((x) => x.name === name));
		assert.equal(errs.filter((e) => /no user session/.test(e)).length, 1, 'said once');
		await t.create({ cwd: home });
		assert.equal(errs.filter((e) => /no user session/.test(e)).length, 1);
	} finally {
		console.error = oldErr; process.env.HOME = oldHome;
		try { execFileSync('tmux', ['-L', socket, 'kill-server']); } catch {}
		rmSync(home, { recursive: true, force: true });
	}
});
