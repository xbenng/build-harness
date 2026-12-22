// What build-agent serves on a channel from its build server (docs/dev/remote-machines.md, "Inside the channel: streams").
//
// Calls (all paths are this machine's; nothing here runs a program except claude-proc.mjs, desktop.mjs, pty.mjs and code.mjs):
//   info                            who this machine is
//   cwd.check {path}                { dir }: is it a folder (a chat cannot start in one that is gone)
//   projects.list                   { home, roots, dirs: [{ name, path }] }: the folders under this machine's projects folders, for New chat
//                                   and the concierge (BUILD_AGENT_PROJECTS, path-list separated; else the usual ones that exist: ~/projects…)
//   folders.complete {q}            [{ path }]: folders completing a typed path (absolute or ~), for New chat's folder box
//   session.find {id}               { rel, size, mtimeMs } of the session's transcript under projects/, or null
//   sessions.files                  [{ rel, size, mtimeMs }]: every transcript, for build's chat list
//   session.ends {rels}             [{ rel, size, head, tail }]: the first and last ENDS bytes of each (gzip, base64), all the list needs
//   session.read {rel, start, end}  { data (base64), size }: at most READ_MAX bytes of a transcript
//   session.append {rel, data}      appends bytes to an existing transcript (a rename's custom-title line)
//   session.create {rel, data}      a new transcript (a fork), never over an existing one
//   upload.put {session, name, data}{ path }: an attachment, in this agent's uploads folder
//   upload.part {session, name, part, at, data, last, abort}: one too big for a frame, in pieces in order ({ path } from the last)
//   file.info {path, len}           the file viewer (read-only): { type 'f'|'d', size, mtime, lex, real, entries?, data? (first len bytes) }
//   file.read {path, start, end}    { data }: at most READ_MAX bytes of a file
//                                   Both only inside this machine's file roots (fileRoots: home, temp, BUILD_AGENT_ROOTS; the projects folders; a folder a chat ran in), never the agent's
//                                   own folder (its key); symlinks are judged by where they lead.
//   session.move {id, from, to}     { rel }: Move: the transcript (and its subagents folder) to the projects folder of `to`, each "cwd"
//                                   that is exactly `from` rewritten to `to`, line by line; refused when one is already there
//   session.shelve {id}             { path }: a rewind to the first message sets the transcript (and its subagents folder) aside, under
//                                   this agent's rewound/ folder, so the session id can start over
//   agent.update {id, files}        { ok } | { busy } | { error }: build sends its own copy of the agent's files (agent/FILES) when this
//                                   agent's bundle id differs; written beside the install, swapped in, then the agent exits with
//                                   UPDATE_EXIT so its service starts the new code. Refused while a claude process runs here (busy).
//   desk.caps / desk.list / desk.start / desk.stop / desk.shot / desk.act, streams desk.vnc and desk.rdp (Windows' Remote Desktop,
//   for build's RDP client): this machine's desktops (desktop.mjs)
//   code.status / code.tunnel {action, name} / code.login {action, provider}: VS Code's tunnel on this machine: found, running; start,
//                                   stop, restart; signing it in. code.install: VS Code's command line for this system, from Microsoft (code.mjs)
//   tools.view / tools.set {kind, id, enabled} / tools.note {list, info} / tools.list {id}: this machine's MCP servers, plugins and
//                                   connectors, from its Claude folder; a switch; what a chat here saw of them; one server's tools (tools.mjs)
//   memory.list / .folder / .note / .save / .remove / .undo / .move / .fix / .drop / .merge {args, places, cwds}: this machine's Claude
//                                   Code memory for the Projects page; the same calls as the server's /api/memory routes (memory.mjs)
//   script.prepare / script.op / script.stop: run_script's calls for a chat here (script.mjs over app/lib/script-ops.mjs)
//   secret.check / .write / .remove / .real: a secret form for a chat here, written on this machine (secret.mjs over app/lib/secret-file.mjs)
//   progress.read {session, off}     what a chat's build-progress appended here since off (progress.mjs)
//   claude.folders                   the build profiles with their own Claude folder here (folders.mjs; a claude stream's header
//                                    `profile` runs it with that folder as CLAUDE_CONFIG_DIR)
//   claude.version / claude.update   which Claude Code runs here, and `claude update` (claude-update.mjs)
//   claude.keep {keys}               stops every detached claude process the server does not name (it restarted)
// Streams: claude and claude.resume (claude-proc.mjs: processes outlive a dropped link); pty and pty.resume (pty.mjs: the in-app terminal, which outlives a dropped link); ctl, opened BY the agent: one per connection a chat's build-mcp.mjs makes to the loopback port
// below, carried to build's control handler (which checks the chat's own token).
// Transcript paths are always `<project folder>/<session id>.jsonl` under the Claude config folder's projects/: a server cannot name
// any other file through these calls.
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { createInterface } from 'node:readline';

const gzip = promisify(zlib.gzip);
import { promises as fsp, createReadStream, createWriteStream } from 'node:fs';
import { AGENT_VERSION } from './agent.mjs';
import { ClaudeProcs, findClaude, PROTO } from './claude-proc.mjs';
import { readBundle, replaceBundle, idOf } from './bundle-id.mjs';
import * as desk from './desktop.mjs';
import { servePty, resumePty } from './pty.mjs';
import * as code from './code.mjs';
import { machineTools } from './tools.mjs';
import { machineMemory } from './memory.mjs';
import { scriptOps } from './script.mjs';
import { secretOps } from './secret.mjs';
import { folderOf, profileFolders } from './folders.mjs';
import { readProgress } from './progress.mjs';
import { claudeUpdate } from './claude-update.mjs';

export const READ_MAX = 4 << 20;
export const ENDS = 64 << 10; // what the SDK's getSessionInfo reads at each end of a transcript (lib/session-index.mjs TAIL)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// <project folder>/<id>.jsonl in the machine's own Claude folder; @<key>/<project folder>/<id>.jsonl in a profile's (folders.mjs)
const REL = /^(?:@([a-z0-9][a-z0-9-]{0,39})\/)?([^/\\\0]{1,255})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const fail = (message, code = 'EAGENT') => Object.assign(new Error(message), { code });

// Where the file viewer may look: the user's home and BUILD_AGENT_ROOTS (path-list separated), never the agent's own folder.
// The temp folders too, as build's own viewer allows /tmp (lib/files.mjs): screenshots and Claude Code's scratchpad files live there.
export function fileRoots(env = process.env) { return [os.homedir(), os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp']), ...String(env.BUILD_AGENT_ROOTS || '').split(path.delimiter).filter((p) => path.isAbsolute(p))].map((p) => path.resolve(p)); }
const untilde = (p) => (/^~([\\/]|$)/.test(String(p || '')) ? path.join(os.homedir(), String(p).slice(1)) : p); // ~/x: in this user's home
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (p, root) => { const a = norm(p), r = norm(root); return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
// the roots as they really are (a symlinked home or temp folder: /var -> /private/var on macOS), compared with real paths
const realRoots = (roots) => Promise.all(roots.map((r) => fsp.realpath(r).catch(() => r)));
// a folder a chat ran in on this machine (Claude Code keeps its transcripts under projects/<folder, non-alphanumerics as ->), or one
// inside such a folder: the viewer may open a chat's own files wherever its folder is (/srv/app, D:\code\x), not only in home.
// A drive or filesystem root never counts, so a chat once started in / or C:\ does not share the whole disk.
export async function inChatFolder(p, claudeDir) {
	const cfgs = [].concat(claudeDir || []); // the machine's own Claude folder and each profile's
	if (!cfgs.length) return false;
	for (let d = path.dirname(p) === p ? null : p; d && path.dirname(d) !== d; d = path.dirname(d)) {
		for (const c of cfgs) if (await fsp.stat(path.join(c, 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'))).then((s) => s.isDirectory(), () => false)) return true;
	}
	return false;
}
async function viewable(p, { roots, agentDir, claudeDir }) {
	roots = await roots;
	if (!path.isAbsolute(String(p || ''))) throw fail('not an absolute path', 'EBADPATH');
	const lex = path.resolve(String(p));
	const real = await fsp.realpath(lex).catch((e) => { throw Object.assign(fail(e.code === 'ENOENT' ? 'not found' : e.message, e.code), { status: e.code === 'ENOENT' ? 404 : 403 }); });
	const own = agentDir ? [path.resolve(agentDir), await fsp.realpath(agentDir).catch(() => path.resolve(agentDir))] : [];
	if (own.some((a) => inside(real, a) || inside(lex, a))) throw Object.assign(fail('that is build-agent\'s own folder', 'EACCES'), { status: 403 });
	if (!roots.some((r) => inside(real, r)) && !(await inChatFolder(real, [claudeDir, ...(await profileFolders()).map((f) => f.dir)]))) throw Object.assign(fail('outside the folders this machine shares with build', 'EACCES'), { status: 403 });
	return { lex, real };
}

export const claudeConfigDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const uploadsDir = (dir) => path.join(dir, 'uploads');

// build's control tools for chats here: the same build-mcp.mjs the Windows host runner ships (it speaks BUILD_CTL_URL=tcp:// + a token)
export const MCP_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runner', 'windows', 'build-mcp.mjs');

// One loopback listener per agent process; each connection becomes a `ctl` stream on whichever channel is current (none = refused).
const bridge = { server: null, port: 0, mux: null, ready: null };
function ctlBridge(log) {
	if (bridge.ready) return bridge.ready;
	bridge.ready = new Promise((resolve) => {
		const srv = bridge.server = net.createServer((sock) => {
			const mux = bridge.mux;
			if (!mux || mux.closed) return sock.destroy();
			let s;
			try { s = mux.open('ctl', {}); } catch { return sock.destroy(); }
			sock.on('data', (d) => s.write(d));
			sock.on('end', () => s.end());
			sock.on('error', () => s.reset('socket error'));
			sock.on('close', () => { if (!s.closed) s.reset('socket closed'); });
			s.on('data', (d) => sock.write(d));
			s.on('end', () => sock.end());
			s.on('close', () => sock.destroy());
		});
		srv.on('error', (e) => { log(`control bridge: ${e.message}`); resolve(0); });
		srv.listen(0, '127.0.0.1', () => { bridge.port = srv.address().port; srv.unref(); resolve(bridge.port); });
	});
	return bridge.ready;
}

// Where this machine keeps its projects: BUILD_AGENT_PROJECTS, else each of the usual folders that exists in home.
const USUAL_PROJECTS = ['projects', 'Projects', 'src', 'code', 'dev', 'Developer', 'repos', 'git', 'source/repos', 'Documents/GitHub'];
export async function projectRoots(env = process.env, home = os.homedir()) {
	const set = String(env.BUILD_AGENT_PROJECTS || '').split(path.delimiter).filter((p) => path.isAbsolute(p));
	const cands = set.length ? set : USUAL_PROJECTS.map((d) => path.join(home, d));
	const out = [];
	for (const c of cands) { const real = await fsp.realpath(c).catch(() => null); if (real && !out.some((o) => o.real === real) && (await fsp.stat(real).then((s) => s.isDirectory(), () => false))) out.push({ path: c, real }); }
	return out.map((o) => o.path);
}
const subdirs = async (dir) => (await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
export async function listProjects(env = process.env, home = os.homedir()) {
	const roots = await projectRoots(env, home), dirs = [];
	for (const r of roots) for (const name of (await subdirs(r)).sort((a, b) => a.localeCompare(b))) if (dirs.length < 300) dirs.push({ name, path: path.join(r, name) });
	return { home, roots, dirs };
}
// folders that complete a typed path: "~/pro" → ~/projects…; "/srv/" → the folders in /srv (at most 30; hidden ones only when typed)
export async function completeFolders(q, home = os.homedir()) {
	let s = String(q || '').trim().slice(0, 1000);
	if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(home, s.slice(1));
	if (!path.isAbsolute(s)) return [];
	const ends = /[\\/]$/.test(s), dir = ends ? s : path.dirname(s), part = ends ? '' : path.basename(s).toLowerCase();
	const names = (await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && (part.startsWith('.') || !d.name.startsWith('.')) && d.name.toLowerCase().startsWith(part)).map((d) => d.name);
	return names.sort((a, b) => a.localeCompare(b)).slice(0, 30).map((n) => ({ path: path.join(dir, n) }));
}

// the folder holding agent/, app/ and runner/ (the install's app/, or the repository), and the id of the code in it
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let bundleP = null; const bundleOf = () => (bundleP ||= readBundle(APP_ROOT).catch(() => null));
export const UPDATE_EXIT = 75; // "restart me": every service setup starts a failed agent again (systemd on-failure, launchd, the task)

export function info() {
	return {
		agent: AGENT_VERSION, proto: PROTO, node: process.versions.node, platform: process.platform, arch: process.arch,
		hostname: os.hostname(), home: os.homedir(), sep: path.sep
	};
}

function transcript(cfg, rel) {
	const m = REL.exec(String(rel || ''));
	if (!m || m[2] === '.' || m[2] === '..') throw fail('not a transcript path', 'EBADPATH');
	return path.join(m[1] ? folderOf(m[1]) : cfg, 'projects', m[2], `${m[3]}.jsonl`);
}

// the newest transcript of a session in the machine's Claude folder or a profile's (`extra`: profileFolders()); its rel says which
export async function findSession(cfg, id, extra = []) {
	if (!UUID.test(String(id))) throw fail('not a session id', 'EBADID');
	let best = null;
	for (const { key, dir } of [{ key: '', dir: cfg }, ...extra]) {
		const root = path.join(dir, 'projects');
		for (const d of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
			if (!d.isDirectory()) continue;
			const st = await fsp.stat(path.join(root, d.name, `${id}.jsonl`)).catch(() => null);
			if (st?.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { rel: `${key ? `@${key}/` : ''}${d.name}/${id}.jsonl`, size: st.size, mtimeMs: st.mtimeMs };
		}
	}
	return best;
}

// claudeDir: the Claude config folder transcripts live in (default: this agent's CLAUDE_CONFIG_DIR, else ~/.claude)
let procs = null;
export const resetProcs = () => { procs?.stopAll(); procs = null; }; // the agent is stopping (and tests: a fresh agent)
export function serve(mux, { dir, bin, claudeDir = claudeConfigDir(), log = () => {}, procOpts = {} } = {}) {
	const claudeBin = bin === undefined ? findClaude() : Promise.resolve(bin);
	const cu = claudeUpdate(claudeBin);
	mux.handle('claude.version', () => cu.version());
	mux.handle('claude.update', () => cu.update());
	procs ||= new ClaudeProcs({ bin: claudeBin, log, progressDir: path.join(dir || os.tmpdir(), 'progress'), ...procOpts }); // one per agent process: chats outlive the channel they started on
	bridge.mux = mux;
	const port = ctlBridge(log);
	mux.handle('info', async () => ({ ...info(), bundle: (await bundleOf())?.id || null, claude: Boolean(await claudeBin), ctlPort: await port, mcp: MCP_SCRIPT, execPath: process.execPath }));
	mux.handle('ping', (p) => ({ pong: p?.n ?? null, at: Date.now() }));
	mux.handle('cwd.check', async ({ path: p }) => {
		if (!path.isAbsolute(String(p || ''))) return { dir: false };
		return { dir: await fsp.stat(String(p)).then((s) => s.isDirectory(), () => false) };
	});
	mux.handle('projects.list', () => listProjects());
	mux.handle('folders.complete', ({ q }) => completeFolders(q));
	const find = async (id) => findSession(claudeDir, id, await profileFolders());
	mux.handle('session.find', ({ id }) => find(id));
	mux.handle('progress.read', (p) => readProgress(path.join(dir || os.tmpdir(), 'progress'), p || {})); // a chat's progress bars (progress.mjs)
	mux.handle('claude.folders', async () => ({ keys: (await profileFolders()).map((f) => f.key) })); // the profiles with a Claude folder here
	mux.handle('sessions.files', async () => {
		const out = [];
		for (const { key, dir: cfg } of [{ key: '', dir: claudeDir }, ...(await profileFolders())]) {
			const root = path.join(cfg, 'projects'), pre = key ? `@${key}/` : '';
			for (const d of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
				if (!d.isDirectory()) continue;
				for (const n of await fsp.readdir(path.join(root, d.name)).catch(() => [])) {
					if (!/^[0-9a-f-]{36}\.jsonl$/i.test(n)) continue;
					const st = await fsp.stat(path.join(root, d.name, n)).catch(() => null);
					if (st?.isFile()) out.push({ rel: `${pre}${d.name}/${n}`, size: st.size, mtimeMs: st.mtimeMs });
				}
			}
		}
		return out;
	});
	mux.handle('session.ends', async ({ rels }) => Promise.all((Array.isArray(rels) ? rels.slice(0, 64) : []).map(async (rel) => {
		const fh = await fsp.open(transcript(claudeDir, rel), 'r').catch(() => null);
		if (!fh) return { rel, size: -1 };
		try {
			const size = (await fh.stat()).size, head = Buffer.alloc(Math.min(ENDS, size)), tail = Buffer.alloc(size > ENDS ? ENDS : 0);
			await fh.read(head, 0, head.length, 0);
			if (tail.length) await fh.read(tail, 0, tail.length, size - tail.length);
			return { rel, size, gz: true, head: (await gzip(head)).toString('base64'), tail: (await gzip(tail)).toString('base64') };
		} finally { await fh.close(); }
	})));
	mux.handle('session.read', async ({ rel, start = 0, end }) => {
		const f = transcript(claudeDir, rel);
		const fh = await fsp.open(f, 'r');
		try {
			const size = (await fh.stat()).size;
			const s = Math.max(0, Math.min(Number(start) || 0, size)), e = Math.min(size, end == null ? size : Number(end), s + READ_MAX);
			const buf = Buffer.alloc(Math.max(0, e - s));
			if (buf.length) await fh.read(buf, 0, buf.length, s);
			return { data: buf.toString('base64'), size, start: s };
		} finally { await fh.close(); }
	});
	mux.handle('session.append', async ({ rel, data }) => {
		const f = transcript(claudeDir, rel);
		await fsp.stat(f); // only an existing transcript grows this way
		await fsp.appendFile(f, Buffer.from(String(data || ''), 'base64'));
		return { size: (await fsp.stat(f)).size };
	});
	mux.handle('session.create', async ({ rel, data }) => {
		const f = transcript(claudeDir, rel);
		await fsp.mkdir(path.dirname(f), { recursive: true });
		await fsp.writeFile(f, Buffer.from(String(data || ''), 'base64'), { flag: 'wx', mode: 0o600 });
		return { size: (await fsp.stat(f)).size };
	});
	const roots = projectRoots().then((pr) => realRoots([...fileRoots(), ...pr])); // home, temp, BUILD_AGENT_ROOTS and the projects folders New chat offers
	mux.handle('file.info', async ({ path: p, len = 0 }) => {
		const { lex, real } = await viewable(untilde(p), { roots, agentDir: dir, claudeDir });
		const st = await fsp.stat(real);
		const out = { lex, real, size: st.size, mtime: st.mtimeMs, win: process.platform === 'win32' };
		if (st.isDirectory()) {
			const entries = [];
			for (const d of (await fsp.readdir(real, { withFileTypes: true })).slice(0, 5000)) {
				const s2 = await fsp.stat(path.join(real, d.name)).catch(() => null);
				entries.push({ name: d.name, ...(s2?.isDirectory() ? { dir: true } : {}), size: s2?.size || 0, mtime: s2?.mtimeMs || 0 });
			}
			return { ...out, type: 'd', entries };
		}
		if (!st.isFile()) return { ...out, type: 'o' };
		const n = Math.min(Math.max(0, Number(len) || 0), READ_MAX, st.size), buf = Buffer.alloc(n);
		if (n) { const fh = await fsp.open(real, 'r'); try { await fh.read(buf, 0, n, 0); } finally { await fh.close(); } }
		return { ...out, type: 'f', data: buf.toString('base64') };
	});
	mux.handle('file.read', async ({ path: p, start = 0, end }) => {
		const { real } = await viewable(untilde(p), { roots, agentDir: dir, claudeDir });
		const fh = await fsp.open(real, 'r');
		try {
			const size = (await fh.stat()).size, s = Math.max(0, Math.min(Number(start) || 0, size)), e = Math.min(size, end == null ? size : Number(end), s + READ_MAX);
			const buf = Buffer.alloc(Math.max(0, e - s)); if (buf.length) await fh.read(buf, 0, buf.length, s);
			return { data: buf.toString('base64'), size };
		} finally { await fh.close(); }
	});
	mux.handle('session.shelve', async ({ id }) => {
		const f = await find(id);
		if (!f) return { path: null };
		const src = transcript(claudeDir, f.rel), d = path.join(dir || os.tmpdir(), 'rewound');
		await fsp.mkdir(d, { recursive: true, mode: 0o700 });
		const dest = path.join(d, `${id}.${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
		await fsp.rename(src, dest);
		await fsp.rename(src.slice(0, -'.jsonl'.length), dest.slice(0, -'.jsonl'.length)).catch(() => {}); // its subagents folder, when it has one
		return { path: dest };
	});
	mux.handle('session.move', async ({ id, from, to }) => {
		if (![from, to].every((c) => typeof c === 'string' && path.isAbsolute(c))) throw new Error('from and to are absolute folders');
		const f = await find(id); if (!f) throw new Error('no such conversation here');
		const src = transcript(claudeDir, f.rel), projects = path.dirname(path.dirname(src)), pre = f.rel.startsWith('@') ? f.rel.slice(0, f.rel.indexOf('/') + 1) : ''; // it stays in its own Claude folder
		const destDir = path.join(projects, to.replace(/[^a-zA-Z0-9]/g, '-')), dest = path.join(destDir, `${id}.jsonl`);
		if (src === dest) return { rel: f.rel };
		if (await fsp.stat(dest).then(() => true, () => false)) throw new Error('a conversation with this id is already there');
		await fsp.mkdir(destDir, { recursive: true });
		const a = `"cwd":${JSON.stringify(from)}`, b = `"cwd":${JSON.stringify(to)}`, tmp = dest + '.moving';
		try {
			await new Promise((resolve, reject) => {
				const out = createWriteStream(tmp), rl = createInterface({ input: createReadStream(src), crlfDelay: Infinity });
				out.on('error', reject); rl.on('error', reject);
				rl.on('line', (line) => { if (!out.write(line.split(a).join(b) + '\n')) { rl.pause(); out.once('drain', () => rl.resume()); } });
				rl.on('close', () => out.end(resolve));
			});
			await fsp.rename(tmp, dest); await fsp.unlink(src);
		} catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
		await fsp.rename(src.slice(0, -'.jsonl'.length), dest.slice(0, -'.jsonl'.length)).catch(() => {}); // its subagents folder, when it has one
		return { rel: pre + path.relative(projects, dest).split(path.sep).join('/') };
	});
	const uploadTo = async (session, name) => {
		if (!UUID.test(String(session))) throw fail('not a session id', 'EBADID');
		const base = String(name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
		const d = path.join(uploadsDir(dir || os.tmpdir()), session);
		await fsp.mkdir(d, { recursive: true, mode: 0o700 });
		return path.join(d, base);
	};
	mux.handle('upload.put', async ({ session, name, data }) => {
		const f = await uploadTo(session, name);
		await fsp.writeFile(f, Buffer.from(String(data || ''), 'base64'), { mode: 0o600 });
		return { path: f };
	});
	// a file too big for one frame (issue #36), in pieces in order into <name>.part-<part>, renamed into place by the last one; abort drops it
	mux.handle('upload.part', async ({ session, name, part, at, data, last, abort }) => {
		const f = await uploadTo(session, name);
		if (!/^[0-9a-f]{16}$/.test(String(part))) throw fail('not an upload id', 'EBADID');
		const tmp = `${f}.part-${part}`;
		if (abort) { await fsp.rm(tmp, { force: true }); return { ok: true }; }
		const have = await fsp.stat(tmp).then((st) => st.size, () => 0);
		if (!Number.isInteger(at) || at !== (at === 0 ? 0 : have)) throw fail(`piece at ${at}, expected ${have}`, 'EORDER');
		await fsp.writeFile(tmp, Buffer.from(String(data || ''), 'base64'), { mode: 0o600, flag: at === 0 ? 'w' : 'a' });
		if (!last) return { ok: true };
		await fsp.rename(tmp, f);
		return { path: f };
	});
	mux.onStream('claude', (stream, header) => { procs.start(stream, header).catch((e) => { log(`claude stream: ${e.message}`); stream.reset(e.message); }); });
	mux.onStream('claude.resume', (stream, header) => procs.resume(stream, header));
	mux.onStream('pty', (stream, header) => servePty(stream, header, { log, dir }));
	mux.onStream('pty.resume', (stream, header) => resumePty(stream, header)); // a terminal after a dropped connection
	mux.handle('claude.keep', ({ keys }) => procs.keep(keys));
	const tools = machineTools(dir);
	for (const m of ['view', 'set', 'note', 'list']) mux.handle(`tools.${m}`, (p) => tools[m](p || {}));
	const memory = machineMemory(dir);
	for (const m of Object.keys(memory)) mux.handle(`memory.${m}`, (p) => memory[m](p || {}));
	for (const m of Object.keys(scriptOps)) mux.handle(`script.${m}`, (p) => scriptOps[m](p || {}));
	const secret = secretOps({ dataDir: dir || null });
	for (const m of Object.keys(secret)) mux.handle(`secret.${m}`, (p) => secret[m](p || {}));
	mux.handle('code.status', () => code.status());
	mux.handle('code.tunnel', (p) => code.tunnel(p || {}));
	mux.handle('code.install', () => code.install());
	mux.handle('code.login', (p) => code.login(p || {}));
	// desktops (desktop.mjs): what build's machine desktop driver (app/lib/machine-desk.mjs) calls
	mux.handle('desk.caps', () => desk.caps());
	mux.handle('desk.list', () => desk.list());
	mux.handle('desk.start', (p) => desk.start(p || {}));
	mux.handle('desk.stop', (p) => desk.stop(p || {}));
	mux.handle('desk.shot', (p) => desk.shot(p || {}));
	mux.handle('desk.act', (p) => desk.act(p || {}));
	mux.onStream('desk.vnc', (stream, header) => pipeDesk(stream, () => desk.vncSocket(String(header?.id || 'screen')), 'no VNC server for this desktop: build shows screenshots'));
	mux.onStream('desk.rdp', (stream) => pipeDesk(stream, () => desk.rdpSocket(), 'no Remote Desktop here'));
	async function pipeDesk(stream, open, none) {
		// held until the local connection is open: a channel stream drops data nobody listens for, and an RDP client speaks first
		// (its opening request was lost while the port check ran, so some connects hung: "nothing answered", 2026-12-19)
		const early = []; let up = null;
		stream.on('data', (b) => (up ? up.write(b) : early.push(b)));
		try { up = await open(); } catch (e) { stream.reset(e.message); return; }
		if (!up) { stream.reset(none); return; }
		for (const b of early.splice(0)) up.write(b);
		up.on('data', (b) => stream.write(b)); // as build's streamSocket: the channel has no backpressure event
		const end = () => { try { up.destroy(); } catch {} try { stream.end(); } catch {} };
		up.once('close', end); up.once('error', end); stream.once('end', end); stream.once('close', end);
	}
	mux.handle('agent.update', async ({ id, files }) => {
		if (procs.byKey.size) return { busy: true }; // a chat is running here: build asks again later
		if (await fsp.stat(path.join(APP_ROOT, '.git')).then(() => true, () => false)) return { error: 'this agent runs from a development checkout: update it with git' };
		const got = (Array.isArray(files) ? files : []).map((f) => ({ path: String(f.path), data: Buffer.from(String(f.data || ''), 'base64') }));
		if (idOf(got) !== id) return { error: 'the files do not match their id' };
		await replaceBundle(APP_ROOT, got);
		log(`updated to ${id}; restarting`);
		setTimeout(() => process.exit(UPDATE_EXIT), 500).unref?.(); // after the answer has gone
		return { ok: true };
	});
}
