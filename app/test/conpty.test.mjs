// The Windows terminal helper's Node side (agent/conpty.mjs, issue #30): frames, the shell and compiler it picks, building once.
// The helper itself (agent/conpty.cs) only runs on Windows; this checks everything around it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { frame, windowsShell, cscPath, conptyExe, CONPTY_SRC } from '../../agent/conpty.mjs';

test('frames: a letter, a 4-byte big-endian length, the body', () => {
	assert.deepEqual([...frame('I', Buffer.from('ls\r'))], [73, 0, 0, 0, 3, 108, 115, 13]);
	assert.deepEqual([...frame('W', '120 40')].slice(0, 5), [87, 0, 0, 0, 6]);
	assert.equal(frame('I', Buffer.alloc(70000)).readUInt32BE(1), 70000);
});

test('shell: pwsh from PATH when it is there, else Windows PowerShell', () => {
	const env = { Path: 'C:\\Tools;C:\\Program Files\\PowerShell\\7', SystemRoot: 'C:\\Windows' };
	assert.equal(windowsShell(env, (p) => p === 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'), '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo');
	assert.equal(windowsShell(env, () => false), '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo');
});

test('compiler: 64-bit .NET Framework first, none when missing', () => {
	assert.equal(cscPath({ SystemRoot: 'C:\\Windows' }, () => true), 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe');
	assert.equal(cscPath({ SystemRoot: 'C:\\Windows' }, (p) => !p.includes('Framework64')), 'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe');
	assert.equal(cscPath({}, () => false), null);
});

test('the exe is built once per version of conpty.cs, together, and older ones go', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conpty-'));
	await fsp.writeFile(path.join(dir, 'conpty-000000000000.exe'), 'old');
	let builds = 0;
	const run = (csc, args, opts, cb) => { builds++; assert.ok(args.includes(CONPTY_SRC)); const out = args.find((a) => a.startsWith('/out:')).slice(5); setTimeout(() => { fs.writeFileSync(out, 'exe'); cb(null, ''); }, 50); };
	const [a, b] = await Promise.all([conptyExe(dir, { csc: 'csc.exe', run }), conptyExe(dir, { csc: 'csc.exe', run })]);
	assert.equal(a, b); assert.equal(builds, 1); assert.match(path.basename(a), /^conpty-[0-9a-f]{12}\.exe$/);
	assert.equal(await conptyExe(dir, { csc: 'csc.exe', run }), a); assert.equal(builds, 1);
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(fs.readdirSync(dir), [path.basename(a)]);
	await fsp.rm(dir, { recursive: true, force: true });
});

test('no compiler: a clear error, nothing built', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conpty-'));
	await assert.rejects(conptyExe(dir, { csc: null }), /csc\.exe\) was not found/);
	await fsp.rm(dir, { recursive: true, force: true });
});

test('a failed build says what the compiler said', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'conpty-'));
	await assert.rejects(conptyExe(dir, { csc: 'csc.exe', run: (c, a, o, cb) => cb(new Error('exit 1'), 'conpty.cs(9,1): error CS1002') }), /error CS1002/);
	await fsp.rm(dir, { recursive: true, force: true });
});
