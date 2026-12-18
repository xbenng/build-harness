// What build-agent serves on a channel from its build server (docs/dev/remote-machines.md, "Inside the channel: streams").
//
// Calls (all paths are this machine's; nothing here runs a program except claude-proc.mjs):
//   info                            who this machine is
//   cwd.check {path}                { dir }: is it a folder (a chat cannot start in one that is gone)
//   session.find {id}               { rel, size, mtimeMs } of the session's transcript under projects/, or null
//   sessions.files                  [{ rel, size, mtimeMs }]: every transcript, for build's chat list
//   session.ends {rels}             [{ rel, size, head, tail }]: the first and last ENDS bytes of each (gzip, base64), all the list needs
//   session.read {rel, start, end}  { data (base64), size }: at most READ_MAX bytes of a transcript
//   session.append {rel, data}      appends bytes to an existing transcript (a rename's custom-title line)
//   session.create {rel, data}      a new transcript (a fork), never over an existing one
//   upload.put {session, name, data}{ path }: an attachment, in this agent's uploads folder
//   claude.keep {keys}               stops every detached claude process the server does not name (it restarted)
// Streams: claude and claude.resume (claude-proc.mjs: processes outlive a dropped link); ctl, opened BY the agent: one per connection a chat's build-mcp.mjs makes to the loopback port
// below, carried to build's control handler (which checks the chat's own token).
// Transcript paths are always `<project folder>/<session id>.jsonl` under the Claude config folder's projects/: a server cannot name
// any other file through these calls.
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const gzip = promisify(zlib.gzip);
import { promises as fsp } from 'node:fs';
import { AGENT_VERSION } from './agent.mjs';
import { ClaudeProcs, findClaude, PROTO } from './claude-proc.mjs';

export const READ_MAX = 4 << 20;
export const ENDS = 64 << 10; // what the SDK's getSessionInfo reads at each end of a transcript (lib/session-index.mjs TAIL)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REL = /^([^/\\\0]{1,255})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const fail = (message, code = 'EAGENT') => Object.assign(new Error(message), { code });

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

export function info() {
	return {
		agent: AGENT_VERSION, proto: PROTO, node: process.versions.node, platform: process.platform, arch: process.arch,
		hostname: os.hostname(), home: os.homedir(), sep: path.sep
	};
}

function transcript(cfg, rel) {
	const m = REL.exec(String(rel || ''));
	if (!m || m[1] === '.' || m[1] === '..') throw fail('not a transcript path', 'EBADPATH');
	return path.join(cfg, 'projects', m[1], `${m[2]}.jsonl`);
}

export async function findSession(cfg, id) {
	if (!UUID.test(String(id))) throw fail('not a session id', 'EBADID');
	const root = path.join(cfg, 'projects');
	const dirs = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
	let best = null;
	for (const d of dirs) {
		if (!d.isDirectory()) continue;
		const st = await fsp.stat(path.join(root, d.name, `${id}.jsonl`)).catch(() => null);
		if (st?.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { rel: `${d.name}/${id}.jsonl`, size: st.size, mtimeMs: st.mtimeMs };
	}
	return best;
}

// claudeDir: the Claude config folder transcripts live in (default: this agent's CLAUDE_CONFIG_DIR, else ~/.claude)
let procs = null;
export const resetProcs = () => { procs?.stopAll(); procs = null; }; // the agent is stopping (and tests: a fresh agent)
export function serve(mux, { dir, bin, claudeDir = claudeConfigDir(), log = () => {}, procOpts = {} } = {}) {
	const claudeBin = bin === undefined ? findClaude() : Promise.resolve(bin);
	procs ||= new ClaudeProcs({ bin: claudeBin, log, ...procOpts }); // one per agent process: chats outlive the channel they started on
	bridge.mux = mux;
	const port = ctlBridge(log);
	mux.handle('info', async () => ({ ...info(), claude: Boolean(await claudeBin), ctlPort: await port, mcp: MCP_SCRIPT, execPath: process.execPath }));
	mux.handle('ping', (p) => ({ pong: p?.n ?? null, at: Date.now() }));
	mux.handle('cwd.check', async ({ path: p }) => {
		if (!path.isAbsolute(String(p || ''))) return { dir: false };
		return { dir: await fsp.stat(String(p)).then((s) => s.isDirectory(), () => false) };
	});
	mux.handle('session.find', ({ id }) => findSession(claudeDir, id));
	mux.handle('sessions.files', async () => {
		const root = path.join(claudeDir, 'projects'), out = [];
		for (const d of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
			if (!d.isDirectory()) continue;
			for (const n of await fsp.readdir(path.join(root, d.name)).catch(() => [])) {
				if (!/^[0-9a-f-]{36}\.jsonl$/i.test(n)) continue;
				const st = await fsp.stat(path.join(root, d.name, n)).catch(() => null);
				if (st?.isFile()) out.push({ rel: `${d.name}/${n}`, size: st.size, mtimeMs: st.mtimeMs });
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
	mux.handle('upload.put', async ({ session, name, data }) => {
		if (!UUID.test(String(session))) throw fail('not a session id', 'EBADID');
		const base = String(name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
		const d = path.join(uploadsDir(dir || os.tmpdir()), session);
		await fsp.mkdir(d, { recursive: true, mode: 0o700 });
		const f = path.join(d, base);
		await fsp.writeFile(f, Buffer.from(String(data || ''), 'base64'), { mode: 0o600 });
		return { path: f };
	});
	mux.onStream('claude', (stream, header) => { procs.start(stream, header).catch((e) => { log(`claude stream: ${e.message}`); stream.reset(e.message); }); });
	mux.onStream('claude.resume', (stream, header) => procs.resume(stream, header));
	mux.handle('claude.keep', ({ keys }) => procs.keep(keys));
}
