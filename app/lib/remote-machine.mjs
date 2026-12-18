// A paired machine as a Machine (lib/machine.mjs; docs/dev/remote-machines.md): the same calls LocalMachine answers from this
// disk, answered by that machine's build-agent over the end-to-end channel (lib/machines.mjs connect()).
//
//   spawner()  a RemoteProcess per claude start: the SDK's process object (stdin/stdout/stderr, kill, exit), carried on a `claude`
//              stream with the host runner's frame letters, so it behaves like RunnerProcess (lib/runner.mjs)
//   checkCwd() asks the machine whether the folder exists
//   sdk()      runs an SDK transcript reader against a read-through cache of the machine's transcripts (TranscriptCache): the
//              session's file is fetched when it is read (only what grew since the last read), checked against the remote size every
//              time, and anything the reader wrote (a rename's title line, a fork's new file) is sent back to the machine. Nothing is
//              synced in the background; an offline machine makes these calls fail with status 503, never serve a stale copy as current.
//   put()      an attachment, saved on the machine; resolves the path there
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { promises as fsp } from 'node:fs';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { SessionIndex } from './session-index.mjs';
import { claudeArgs } from './runner.mjs';
import { ctlTokens } from './ctl-tokens.mjs';
import { PUBLIC_ORIGIN, USER_NAME } from './site.mjs';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const READ_MAX = 4 << 20;
const gunzip = promisify(zlib.gunzip);
export const LIST_MAX = 300;   // the newest transcripts per machine the chat list reads (older ones are left out, as the sidebar's limit would)
const ENDS_BATCH = 32;

// The first and last 64 KB of a transcript (what getSessionInfo reads) at their places in a sparse file of the transcript's size and
// mtime: enough for the chat list's rows, and never mistaken for the transcript (these live in their own folder, `list/`).
async function writeEnds(file, e, mtimeMs) {
	const unz = async (b64) => { const b = Buffer.from(b64 || '', 'base64'); return e.gz && b.length ? gunzip(b) : b; };
	const [head, tail] = await Promise.all([unz(e.head), unz(e.tail)]);
	await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const fh = await fsp.open(file, 'w', 0o600);
	try {
		await fh.truncate(e.size);
		if (head.length) await fh.write(head, 0, head.length, 0);
		if (tail.length) await fh.write(tail, 0, tail.length, e.size - tail.length);
	} finally { await fh.close(); }
	const t = new Date(mtimeMs); await fsp.utimes(file, t, t);
}
// What a chat's environment may carry to another machine: Claude Code's and the SDK's own switches and the chat's control token.
// Never credentials (a spare login's token, an API key), config locations, or anything describing this server (PATH, HOME, ...).
const PASS = /^(CLAUDE_CODE_(?!OAUTH_TOKEN$)|CLAUDE_AGENT_|MCP_|DISABLE_|ENABLE_|MAX_THINKING_TOKENS$|BASH_(DEFAULT|MAX)_TIMEOUT_MS$|BUILD_CTL_TOKEN$)/;
export const remoteEnv = (env) => Object.fromEntries(Object.entries(env || {}).filter(([k, v]) => typeof v === 'string' && PASS.test(k)));

/* ---------- a claude process on another machine ---------- */
export class RemoteProcess extends EventEmitter {
	constructor(muxP, header) {
		super();
		this.pid = undefined; this.exitCode = null; this.signalCode = null; this.killed = false; this.proto = 0;
		this.spawnfile = 'claude'; this.spawnargs = ['claude', ...header.args];
		this._done = false; this._started = false; this._stream = null; this._queue = []; this._signals = [];
		this.stdout = new Readable({ read: () => {} });
		this.stderr = new Readable({ read: () => {} });
		this.stdin = new Writable({
			write: (chunk, _enc, cb) => { this._send(Buffer.concat([Buffer.from('I'), chunk])); cb(); },
			final: (cb) => { this._send(Buffer.from('E')); cb(); },
			destroy: (err, cb) => cb(err)
		});
		muxP.then((mux) => {
			if (this._done) return;
			const s = mux.open('claude', header);
			this._stream = s;
			for (const b of this._queue.splice(0)) s.write(b);
			s.on('data', (d) => this._frame(d));
			s.on('close', (err) => { if (!this._done) this._fail(new Error(`the machine's connection ended before claude exited${err ? ` (${err})` : ''}`)); });
		}, (e) => this._fail(e));
	}
	_send(buf) { if (this._done) return; if (this._stream) this._stream.write(buf); else this._queue.push(buf); }
	_frame(d) {
		if (!d.length) return;
		const kind = String.fromCharCode(d[0]), body = d.subarray(1);
		if (kind === 'O') this.stdout.push(Buffer.from(body));
		else if (kind === 'R') this.stderr.push(Buffer.from(body));
		else if (kind === 'P') {
			const st = JSON.parse(body); this.pid = st.pid; this.proto = Number(st.proto) || 0; this._started = true; this.emit('spawn');
			for (const s of this._signals.splice(0)) this._send(Buffer.from('K' + s));
		} else if (kind === 'X') { const x = JSON.parse(body); this._finish(x.code ?? null, x.signal ?? null); }
		else if (kind === 'F') this._fail(new Error(JSON.parse(body).error || 'the machine could not start claude'));
	}
	_finish(code, signal) {
		if (this._done) return;
		this._done = true; this.exitCode = code; this.signalCode = signal;
		this.stdout.push(null); this.stderr.push(null);
		this._stream?.end();
		this.emit('exit', code, signal); this.emit('close', code, signal);
	}
	_fail(err) {
		if (this._done) return;
		this._done = true;
		this.stdout.push(null); this.stderr.push(null);
		try { this._stream?.reset(err.message); } catch {}
		if (this.listenerCount('error')) this.emit('error', err); else console.error('[remote]', err.message);
		this.exitCode = 1;
		this.emit('exit', 1, null); this.emit('close', 1, null);
	}
	kill(signal = 'SIGTERM') {
		if (this._done) return false;
		const name = typeof signal === 'number' ? ({ 2: 'SIGINT', 9: 'SIGKILL', 15: 'SIGTERM' }[signal] || 'SIGTERM') : String(signal);
		this.killed = true;
		if (this._started) this._send(Buffer.from('K' + name)); else this._signals.push(name);
		return true;
	}
}

/* ---------- transcripts, fetched on demand ---------- */
export class TranscriptCache {
	// call(method, params): the machine's calls; root: this machine's cache folder, laid out like a Claude config folder
	constructor(call, root) { this.call = call; this.root = root; this.pulls = new Map(); }
	local(rel) { return path.join(this.root, 'projects', ...rel.split('/')); }

	// Brings the session's transcript up to date here. Resolves { rel, file, size } or null when the machine has none (any cached
	// copy is then dropped, so a reader cannot find a transcript the machine no longer has).
	pull(id) {
		let p = this.pulls.get(id);
		if (!p) { p = this._pull(id).finally(() => this.pulls.delete(id)); this.pulls.set(id, p); }
		return p;
	}
	async _pull(id) {
		const found = await this.call('session.find', { id });
		if (!found) { await this._drop(id); return null; }
		const file = this.local(found.rel);
		const have = await fsp.stat(file).then((s) => s.size, () => -1);
		if (have === found.size) return { ...found, file };
		await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
		// grown: keep what we have if its last bytes still match the machine's, and fetch only the rest
		if (have > 0 && have < found.size) {
			const n = Math.min(4096, have);
			const mine = Buffer.alloc(n), fh = await fsp.open(file, 'r');
			try { await fh.read(mine, 0, n, have - n); } finally { await fh.close(); }
			const theirs = await this._read(found.rel, have - n, have);
			if (theirs.equals(mine)) { await fsp.appendFile(file, await this._read(found.rel, have, found.size)); return { ...found, file }; }
		}
		const tmp = `${file}.${process.pid}.tmp`;
		await fsp.writeFile(tmp, await this._read(found.rel, 0, found.size), { mode: 0o600 });
		await fsp.rename(tmp, file);
		return { ...found, file };
	}
	async _read(rel, start, end) {
		const parts = [];
		for (let at = start; at < end;) {
			const r = await this.call('session.read', { rel, start: at, end: Math.min(end, at + READ_MAX) });
			const b = Buffer.from(r.data, 'base64');
			if (!b.length) break;
			parts.push(b); at += b.length;
		}
		return Buffer.concat(parts);
	}
	async _drop(id) {
		const root = path.join(this.root, 'projects');
		for (const d of await fsp.readdir(root).catch(() => [])) await fsp.rm(path.join(root, d, `${id}.jsonl`), { force: true }).catch(() => {});
	}
	// sizes of the transcripts in one project folder here, to tell afterwards what a reader wrote
	async sizes(dir) {
		const out = new Map();
		for (const f of await fsp.readdir(dir).catch(() => [])) if (f.endsWith('.jsonl')) out.set(f, await fsp.stat(path.join(dir, f)).then((s) => s.size, () => 0));
		return out;
	}
	// sends what changed in `dir` since `before` to the machine: new transcripts (a fork) whole, grown ones (a rename) by their new bytes
	async push(dir, before) {
		const folder = path.basename(dir);
		for (const [f, size] of await this.sizes(dir)) {
			const was = before.get(f), rel = `${folder}/${f}`;
			if (was == null) await this.call('session.create', { rel, data: (await fsp.readFile(path.join(dir, f))).toString('base64') });
			else if (size > was) {
				const fh = await fsp.open(path.join(dir, f), 'r'), buf = Buffer.alloc(size - was);
				try { await fh.read(buf, 0, buf.length, was); } finally { await fh.close(); }
				await this.call('session.append', { rel, data: buf.toString('base64') });
			}
		}
	}
}

/* ---------- the machine ---------- */
export class RemoteMachine {
	constructor({ id, machines, cacheRoot, inAccount }) {
		this.id = id; this.remote = true; this.machines = machines; this.inAccount = inAccount;
		this.cache = new TranscriptCache((m, p) => this.call(m, p), path.join(cacheRoot, id));
		this.info = null; // the agent's answer to `info` (its node, build-mcp.mjs and control port), refreshed by checkCwd before every start
		this.listRoot = path.join(cacheRoot, id, 'list'); this.lastRows = null;
		this.index = new SessionIndex({
			configDir: () => this.listRoot, infoFor: (_a, sid) => getSessionInfo(sid), deep: async () => null,
			list: async () => (await this.call('sessions.files', {})).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, LIST_MAX)
				.map((f) => ({ file: path.join(this.listRoot, 'projects', ...f.rel.split('/')), id: path.basename(f.rel, '.jsonl'), size: f.size, mtime: f.mtimeMs, rel: f.rel })),
			prepare: async (_a, todo) => {
				for (let i = 0; i < todo.length; i += ENDS_BATCH) {
					const batch = todo.slice(i, i + ENDS_BATCH), got = await this.call('session.ends', { rels: batch.map((f) => f.rel) });
					await Promise.all(batch.map((f, j) => (got[j]?.size >= 0 ? writeEnds(f.file, got[j], f.mtime) : null)));
				}
			}
		});
	}
	// This machine's chats for the chat list, each with `machine` and the profile it is listed under. Offline: the rows it had, marked
	// offline (so its chats stay findable, and opening one says the machine is away); never listed yet: none.
	async rows(account) {
		const off = () => (this.lastRows || []).map((r) => ({ ...r, offline: true }));
		if (!this.online) return off();
		try {
			const rows = await this.index.rows(account, (fn) => this.inAccount(account, fn, this.listRoot));
			this.lastRows = rows.map((r) => ({ ...r, machine: this.id, account }));
			return this.lastRows;
		} catch { return off(); }
	}
	get online() { return this.machines.online.has(this.id); }
	get label() { return this.machines.get(this.id)?.name || this.id; }
	async mux() {
		try { return await this.machines.connect(this.id); }
		catch (e) { throw fail(e.status === 404 ? 409 : 503, `${this.label} is not reachable right now (${e.message}). Start build-agent there, or check its network.`, 'EMACHINEOFFLINE'); }
	}
	async call(method, params, opts) { return (await this.mux()).call(method, params, opts); }

	spawner() {
		return ({ command, args, cwd, env, signal }) => {
			const p = new RemoteProcess(this.mux(), { args: claudeArgs(command, args), ...(cwd ? { cwd } : {}), env: remoteEnv(env) });
			if (signal) {
				const onAbort = () => p.kill('SIGTERM');
				if (signal.aborted) queueMicrotask(onAbort); else { signal.addEventListener('abort', onAbort, { once: true }); p.once('exit', () => signal.removeEventListener('abort', onAbort)); }
			}
			return p;
		};
	}
	async checkCwd(cwd) {
		const [r, info] = await Promise.all([this.call('cwd.check', { path: cwd }), this.call('info', {})]);
		this.info = info;
		if (!r?.dir) throw fail(409, `This chat's folder ${cwd} does not exist on ${this.label}. Move the chat to another folder there (chat settings, Move), or make that folder again.`, 'NO_CWD');
	}
	// fn(opts) is an SDK transcript reader; id: the chat it is about (its transcript is fetched first). Profiles share the machine's
	// own Claude login and folder for now: the account only orders the call with others (lib/chat.mjs inAccount).
	async sdk(account, cwd, fn, id) {
		const found = id ? await this.cache.pull(id) : null;
		const dir = found ? path.dirname(found.file) : null;
		const before = dir ? await this.cache.sizes(dir) : null;
		const result = await this.inAccount(account, () => fn({}), this.cache.root);
		if (dir) await this.cache.push(dir, before);
		return result;
	}
	// build's control tools (buildctl) for a chat here: build-mcp.mjs runs on the machine beside the agent and reaches build through the
	// agent's loopback port, which the agent carries over the channel to build's control handler, gated by this chat's own token
	// (lib/ctl-tokens.mjs, revoked when the process ends: Live.closed). No entry when the agent did not say where those are.
	buildctl(view, env, live) {
		const i = this.info;
		if (!i?.ctlPort || !i.mcp || !i.execPath) return {};
		const token = ctlTokens.mint(view.id);
		env.BUILD_CTL_TOKEN = token; live.ctlToken = token;
		return { buildctl: { type: 'stdio', command: i.execPath, args: [i.mcp], env: { BUILD_CTL_URL: `tcp://127.0.0.1:${i.ctlPort}`, BUILD_CTL_TOKEN: '${BUILD_CTL_TOKEN}', CLAUDE_CODE_SESSION_ID: view.id, PUBLIC_ORIGIN, USER_NAME } } };
	}
	// an attachment build saved under DATA_DIR/uploads: copied to the machine, and the path Claude is told becomes the machine's
	async place(sessionId, saved) {
		if (!saved?.path) return saved;
		return { ...saved, path: await this.put(sessionId, path.basename(saved.path), await fsp.readFile(saved.path)) };
	}
	async put(sessionId, name, buf) { return (await this.call('upload.put', { session: sessionId, name, data: Buffer.from(buf).toString('base64') }, { timeoutMs: 120_000 })).path; }
}

// The paired machines as Machines, for ChatManager.remotes: get(id) answers null for an id that is not (or no longer) paired.
export class RemoteMachines {
	constructor({ machines, cacheRoot, inAccount }) { this.machines = machines; this.cacheRoot = cacheRoot; this.inAccount = inAccount; this.byId = new Map(); }
	// every paired machine's chats (RemoteMachine.rows), for ChatManager.sessions()
	async rows(account) { return (await Promise.all([...this.machines.machines.keys()].map((id) => this.get(id)?.rows(account) || []))).flat(); }
	get(id) {
		if (!this.machines.get(id)) { this.byId.delete(id); return null; }
		let m = this.byId.get(id);
		if (!m) { m = new RemoteMachine({ id, machines: this.machines, cacheRoot: this.cacheRoot, inAccount: this.inAccount }); this.byId.set(id, m); }
		return m;
	}
}
