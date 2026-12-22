// The terminal helper on Windows (agent/conpty.cs; agent/pty.mjs serves the terminal): compiled once per version of conpty.cs with
// the C# compiler that ships with Windows, into the agent's own folder, and reused. Nothing here runs on Linux or macOS.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONPTY_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'conpty.cs');

// keystrokes and sizes to the helper: a letter, a 4-byte big-endian length, the body (conpty.cs reads them so)
export function frame(letter, body) {
	const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body)), head = Buffer.alloc(5);
	head[0] = letter.charCodeAt(0); head.writeUInt32BE(b.length, 1);
	return Buffer.concat([head, b]);
}

// the shell: PowerShell 7 when it is on PATH, else the Windows PowerShell every Windows has
export function windowsShell(env = process.env, exists = fs.existsSync) {
	for (const dir of String(env.Path || env.PATH || '').split(';')) if (dir && exists(path.win32.join(dir, 'pwsh.exe'))) return `"${path.win32.join(dir, 'pwsh.exe')}" -NoLogo`;
	const root = env.SystemRoot || env.windir || 'C:\\Windows';
	return `"${path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')}" -NoLogo`;
}

// the C# compiler of .NET Framework 4 (in every Windows 10 and 11)
export function cscPath(env = process.env, exists = fs.existsSync) {
	const root = env.SystemRoot || env.windir || 'C:\\Windows';
	return ['Framework64', 'Framework'].map((f) => path.win32.join(root, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((p) => exists(p)) || null;
}

let building = null;
// the helper's exe, built when this version of conpty.cs has none yet; one build at a time
export function conptyExe(dir, { csc = cscPath(), run = execFile } = {}) {
	return building ||= (async () => {
		const src = await fsp.readFile(CONPTY_SRC), id = crypto.createHash('sha256').update(src).digest('hex').slice(0, 12);
		const exe = path.join(dir, `conpty-${id}.exe`);
		if (fs.existsSync(exe)) return exe;
		if (!csc) throw new Error('the C# compiler of .NET Framework 4 (csc.exe) was not found, so the terminal cannot start');
		await fsp.mkdir(dir, { recursive: true });
		const tmp = `${exe}.${process.pid}.tmp.exe`;
		await new Promise((resolve, reject) => run(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${tmp}`, CONPTY_SRC], { windowsHide: true, timeout: 120_000 }, (e, out) => (e ? reject(new Error(`could not build the terminal helper: ${String(out || e.message).trim().slice(0, 400)}`)) : resolve())));
		await fsp.rename(tmp, exe);
		for (const f of await fsp.readdir(dir).catch(() => [])) if (/^conpty-[0-9a-f]{12}\.exe$/.test(f) && path.join(dir, f) !== exe) fsp.rm(path.join(dir, f), { force: true }).catch(() => {}); // older versions
		return exe;
	})().finally(() => { building = null; });
}
