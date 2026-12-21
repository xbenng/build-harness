// Windows only (issue #30): node app/test/conpty-win.mjs builds agent/conpty.cs with the machine's own csc.exe into a temporary folder
// and drives a real PowerShell through it, then through the agent's terminal stream (agent/pty.mjs) the way build does: a command
// runs and its output comes back, the shell sees a console (not pipes), a resize reaches it, its exit code comes back, and closing
// the stream ends it. Removes everything it made. Linux and macOS: skipped (the python pty helper is checked elsewhere).
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conptyExe, frame, windowsShell } from '../../agent/conpty.mjs';
import { servePty } from '../../agent/pty.mjs';
import { end } from './lib/end.mjs';

let failed = 0;
const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !more ? '' : `  · ${more}`}`); if (!ok) failed++; };
const until = async (f, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][0-9A-B]/g, '');
const dir = process.platform === 'win32' ? fs.mkdtempSync(path.join(os.tmpdir(), 'conpty-test-')) : null;
if (!dir) console.log('skipped: Windows only');
else try {
	let t = Date.now(); const exe = await conptyExe(dir);
	check(`built ${path.basename(exe)} in ${Date.now() - t} ms`, fs.existsSync(exe));
	t = Date.now(); check('a second ask reuses it', (await conptyExe(dir)) === exe && Date.now() - t < 1000);

	// the helper alone
	const p = spawn(exe, ['100', '30', os.homedir(), windowsShell()], { windowsHide: true, stdio: 'pipe' });
	let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
	const code = new Promise((r) => p.once('close', r));
	check('PowerShell shows its prompt', await until(() => /PS [A-Z]:\\/.test(plain(out))), JSON.stringify(plain(out).slice(-300)) + err);
	check('output is VT sequences from a console', /\x1b\[/.test(out));
	p.stdin.write(frame('I', '"con" + "pty-ok"\r'));
	check('a command runs and its output comes back', await until(() => plain(out).includes('conpty-ok')), JSON.stringify(plain(out).slice(-300)));
	p.stdin.write(frame('I', 'Write-Output "redirected=$([Console]::IsOutputRedirected)"\r'));
	check('the shell writes to the console, not to the helper\'s pipes', await until(() => /redirected=False/.test(plain(out))), JSON.stringify(plain(out).slice(-300)));
	p.stdin.write(frame('W', '132 41'));
	await new Promise((r) => setTimeout(r, 500));
	p.stdin.write(frame('I', 'Write-Output "size=$($Host.UI.RawUI.WindowSize.Width)x$($Host.UI.RawUI.WindowSize.Height)"\r'));
	check('a resize reaches the shell', await until(() => /size=132x41/.test(plain(out))), JSON.stringify(plain(out).slice(-300)));
	p.stdin.write(frame('I', 'exit 7\r'));
	check('the shell\'s exit code comes back', (await Promise.race([code, new Promise((r) => setTimeout(() => r('timeout'), 10_000))])) === 7);

	// closing stdin ends the shell
	const q = spawn(exe, ['80', '24', os.homedir(), windowsShell()], { windowsHide: true, stdio: 'pipe' });
	let qo = ''; q.stdout.on('data', (d) => { qo += d; });
	await until(() => /PS [A-Z]:\\/.test(plain(qo)));
	const qc = new Promise((r) => q.once('close', r)); q.stdin.end();
	check('closing stdin ends the shell', (await Promise.race([qc, new Promise((r) => setTimeout(() => r('timeout'), 10_000))])) !== 'timeout');
	check('a bad folder is a clear error', await new Promise((r) => { const b = spawn(exe, ['80', '24', 'C:\\no\\such\\folder', windowsShell()], { windowsHide: true }); let e = ''; b.stderr.on('data', (d) => { e += d; }); b.once('close', (c) => r(c === 1 && /could not start/.test(e))); }));

	// through the agent's pty stream, as build opens it
	const stream = new EventEmitter(); let so = '', ended = null; stream.closed = false;
	stream.write = (b) => { if (b[0] === 79) so += b.subarray(1); else ended = `${String.fromCharCode(b[0])}${b.subarray(1)}`; return true; };
	stream.end = () => { stream.closed = true; };
	servePty(stream, { cwd: os.homedir(), cols: 100, rows: 30 }, { dir });
	check('the agent stream shows the prompt', await until(() => /PS [A-Z]:\\/.test(plain(so))), JSON.stringify(plain(so).slice(-200)) + (ended || ''));
	stream.emit('data', Buffer.concat([Buffer.from('I'), Buffer.from('cd $env:TEMP; "here=" + (Get-Location).Path\r')]));
	check('keystrokes through the stream run', await until(() => /here=/.test(plain(so))));
	stream.emit('data', Buffer.from('W{"cols":90,"rows":20}'));
	await new Promise((r) => setTimeout(r, 400));
	stream.emit('data', Buffer.from('Iexit 3\r'));
	check('the exit comes back as X {code}', await until(() => ended === 'X{"code":3}'), String(ended));
} finally {
	await new Promise((r) => setTimeout(r, 500));
	fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all ok'); end(failed ? 1 : 0);
