// What a run_script call is and how it is performed (lib/script.mjs): its paths, its Claude Code equivalent for the danger list and the
// permission card (asTool), whether it reaches outside the chat's folder (inside, on real paths), and doing it (performOp: read, write,
// edit, glob, grep, bash, fetch; MCP calls stay with the chat's claude, in script.mjs). Its own module so a paired machine's agent runs
// the very same code for a chat there (agent/script.mjs, issue #40): paths, real paths and the work are that machine's, while the
// script, the checks and the cards stay on the server. Node built-ins only.
import { promises as fsp } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const GLOB_WALK_MAX = 200_000; // directory entries one glob may visit (the 5000 cap only counts matches)

export const expand = (p, cwd) => { const s = String(p ?? ''); if (!s) throw new Error('a path is required'); return path.resolve(cwd, s === '~' ? HOME : s.startsWith('~/') ? path.join(HOME, s.slice(2)) : s); };
export const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);

// The folder a glob pattern can reach: its fixed part, before the first wildcard.
export const globBase = (pattern, base) => { const fixed = String(pattern).split(/[*?[{]/)[0]; return path.resolve(base, fixed.endsWith('/') || fixed === '' ? fixed : path.dirname(fixed)); };
// Judged on real paths (second review look: a symlink in the folder pointing out of it passed a string comparison;
// this repo's own app/node_modules is one). A path that does not exist yet is judged by its nearest existing ancestor.
export async function real(p) { for (let q = p, rest = ''; ; ) { try { return path.join(await fsp.realpath(q), rest); } catch { const up = path.dirname(q); if (up === q) return p; rest = path.join(path.basename(q), rest); q = up; } } }
export const inside = async (p, cwd) => { const r = path.relative(await real(cwd), await real(p)); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
// A glob whose reach cannot be read off its fixed prefix: `..` anywhere, or {a,b} alternatives ({/etc/host,x}* listed /etc)
export const globWild = (pattern) => /(^|\/)\.\.(\/|$)/.test(String(pattern)) || String(pattern).includes('{');

// What a script call is, in Claude Code's own terms: the danger list, the permission card and the chat step all speak that.
export function asTool(name, a, cwd) {
	switch (name) {
		case 'read': { const f = expand(a.path, cwd); return { cc: 'Read', input: { file_path: f, ...(a.offset ? { offset: a.offset } : {}), ...(a.limit ? { limit: a.limit } : {}) }, effect: null, where: f }; }
		case 'glob': { const base = a.cwd ? expand(a.cwd, cwd) : cwd; return { cc: 'Glob', input: { pattern: String(a.pattern ?? ''), ...(a.cwd ? { path: base } : {}) }, effect: null, where: globWild(a.pattern ?? '') ? path.parse(base).root : globBase(a.pattern ?? '', base) }; }
		case 'grep': return { cc: 'Grep', input: { pattern: String(a.pattern ?? ''), ...(a.path ? { path: expand(a.path, cwd) } : {}), ...(a.glob ? { glob: String(a.glob) } : {}) }, effect: null, where: a.path ? expand(a.path, cwd) : cwd };
		case 'write': return { cc: 'Write', input: { file_path: expand(a.path, cwd), content: String(a.content ?? '') }, effect: 'edit', where: expand(a.path, cwd) };
		case 'edit': return { cc: 'Edit', input: { file_path: expand(a.path, cwd), old_string: String(a.old ?? ''), new_string: String(a.new ?? ''), ...(a.all ? { replace_all: true } : {}) }, effect: 'edit', where: expand(a.path, cwd) };
		case 'bash': return { cc: 'Bash', input: { command: String(a.command ?? ''), ...(a.cwd ? { cwd: expand(a.cwd, cwd) } : {}) }, effect: 'run' };
		case 'mcp': {
			const tool = String(a.name ?? '');
			if (!/^mcp__[\w-]+__[\w.-]+$/.test(tool)) throw new Error(`mcp: "${tool}" is not an MCP tool name (mcp__server__tool)`);
			if (tool.startsWith('mcp__build__')) throw new Error('mcp: a script cannot call run_script, request_secret, wait_for_answer, cancel_question or cancel_secret (build\'s own tools)');
			return { cc: tool, input: a.args && typeof a.args === 'object' ? a.args : {}, effect: 'mcp' };
		}
		case 'fetch': return { cc: 'WebFetch', input: { url: String(a.url ?? ''), ...(a.method && a.method !== 'GET' ? { method: String(a.method) } : {}) }, effect: 'run' };
	}
	throw new Error(`unknown tool ${name}`);
}

export async function performOp(name, a, t, { env, signal, wrap = null, readMax = 10 * 1024 * 1024 } = {}) {
	const i = t.input;
	switch (name) {
		case 'read': {
			const st = await fsp.stat(i.file_path);
			if (st.isDirectory()) throw new Error(`${i.file_path} is a folder (use tools.glob)`);
			if (!st.isFile()) throw new Error(`${i.file_path} is not a regular file`);
			if (st.size > readMax) throw new Error(`${i.file_path} is ${Math.round(st.size / 1048576)} MB: read it with tools.bash (head, sed -n, rg)`);
			const text = await fsp.readFile(i.file_path, { encoding: 'utf8', signal });
			if (!a.offset && !a.limit) return text;
			const lines = text.split('\n'); const from = Math.max(1, Number(a.offset) || 1) - 1;
			return lines.slice(from, a.limit ? from + Number(a.limit) : undefined).join('\n');
		}
		case 'write': await fsp.mkdir(path.dirname(i.file_path), { recursive: true }); await fsp.writeFile(i.file_path, i.content); return { bytes: Buffer.byteLength(i.content) };
		case 'edit': {
			const text = await fsp.readFile(i.file_path, 'utf8');
			if (!i.old_string) throw new Error('edit: oldString is empty');
			const n = text.split(i.old_string).length - 1;
			if (!n) throw new Error(`edit: oldString not found in ${i.file_path}`);
			if (n > 1 && !i.replace_all) throw new Error(`edit: oldString occurs ${n} times in ${i.file_path}; make it unique or pass {all: true}`);
			await fsp.writeFile(i.file_path, i.replace_all ? text.split(i.old_string).join(i.new_string) : text.replace(i.old_string, () => i.new_string));
			return { replaced: i.replace_all ? n : 1 };
		}
		case 'glob': {
			const out = []; let seen = 0;
			const over = () => signal?.aborted || seen > GLOB_WALK_MAX;
			for await (const p of fsp.glob(i.pattern, { cwd: i.path || a._cwd, exclude: (d) => { seen++; if (over()) return true; const s = typeof d === 'string' ? path.basename(d) : d.name; return s === 'node_modules' || s === '.git'; } })) { if (over()) break; if (a._confine && !(await inside(path.resolve(i.path || a._cwd, p), a._cwd))) continue; out.push(p); if (out.length >= 5000) break; }
			if (signal?.aborted) throw new Error('stopped');
			if (seen > GLOB_WALK_MAX) throw new Error(`glob: gave up after walking ${GLOB_WALK_MAX} entries; narrow the pattern or use tools.bash with fd/find on a subfolder`);
			return out;
		}
		case 'grep': {
			const argv = ['-n', '--no-heading', '--color', 'never', '--max-columns', '500', '-H'];
			if (a.ignoreCase) argv.push('-i'); if (a.fixed) argv.push('-F'); if (a.glob) argv.push('-g', String(a.glob)); if (a.maxCount) argv.push('-m', String(Number(a.maxCount) || 1));
			argv.push('-e', i.pattern, '--', i.path || '.');
			const stdout = await new Promise((resolve, reject) => execFile('rg', argv, { cwd: a._cwd, maxBuffer: 32 * 1024 * 1024, signal }, (err, so, se) => (err && err.code !== 1 ? reject(new Error(String(se || err.message).trim().slice(0, 500))) : resolve(so || ''))));
			const out = [];
			for (const l of stdout.split('\n')) { const m = /^(.*?):(\d+):(.*)$/.exec(l); if (m) out.push({ file: m[1], line: Number(m[2]), text: m[3] }); if (out.length >= 5000) break; }
			return out;
		}
		case 'bash': {
			const secs = Math.min(600, Math.max(1, Number(a.timeout) || 120));
			return await new Promise((resolve) => {
				// wrap: the server runs it in the chat's own systemd scope (outside build.service's memory cap) when scopes are usable
				const sc = wrap?.('bash', ['-c', i.command], env) || null;
				const p = spawn(sc ? sc.command : 'bash', sc ? sc.args : ['-c', i.command], { cwd: i.cwd || a._cwd, env: sc ? sc.env : env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
				let so = '', se = '', done = false;
				const cap = (s, d) => (s.length < 1_000_000 ? s + d : s);
				p.stdout.on('data', (d) => (so = cap(so, d))); p.stderr.on('data', (d) => (se = cap(se, d)));
				const kill = () => { try { if (process.platform === 'win32') p.kill('SIGKILL'); else process.kill(-p.pid, 'SIGKILL'); } catch {} };
				const timer = setTimeout(() => { se += `\n(killed after ${secs} s)`; kill(); }, secs * 1000);
				if (signal?.aborted) kill(); else signal?.addEventListener('abort', kill, { once: true });
				const end = (code) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', kill); resolve({ code, stdout: so, stderr: se }); };
				p.on('close', (code, sig) => end(code ?? (sig ? 128 : 1))); p.on('error', (e) => { se += e.message; end(127); });
			});
		}
		case 'fetch': {
			const ctl = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
			const r = await fetch(i.url, { method: a.method || 'GET', headers: a.headers || undefined, body: a.body == null ? undefined : typeof a.body === 'string' ? a.body : JSON.stringify(a.body), signal: ctl });
			const text = await r.text();
			return { status: r.status, ok: r.ok, headers: Object.fromEntries(r.headers), text: clip(text, 2_000_000) };
		}
	}
}

