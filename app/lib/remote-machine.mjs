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
import crypto from 'node:crypto';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { promises as fsp } from 'node:fs';
import { forgetMachine, sweepMachines } from './machine-cache.mjs';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { SessionIndex } from './session-index.mjs';
import { claudeArgs } from './runner.mjs';
import { lastMessageAt } from './transcripts.mjs';
import { ctlTokens } from './ctl-tokens.mjs';
import { remoteTermCommand } from './remote-term.mjs';
import { SearchCopies } from './remote-search.mjs';
import { Kept } from './machine-kept.mjs';
import { ClaudeLogin } from './login.mjs';
import { sdkClaudeVersion, machineVerdict } from './claude-version.mjs';
import { PUBLIC_ORIGIN, USER_NAME } from './site.mjs';
import { machineListMax, machineCacheBytes, machineSearchBytes } from './config.mjs';
import { parseRel, relPath, size, transcriptAnswer, safeDir, plainSize, openNew, openCopy, COPY_MAX } from './machine-answers.mjs';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const READ_MAX = 4 << 20;
export const PIECE = 8 << 20; // an upload piece: 8 MiB is about 11 MiB of base64, inside a frame's 16 MiB
const gunzip = promisify(zlib.gunzip);
export const LIST_MAX = machineListMax(); // the newest transcripts per machine the chat list reads (issue #47: Settings → Machines says when there are more)
export const WHOAMI_MS = 10 * 60_000;
const TRIM_MS = 10 * 60_000; // the transcript cache is trimmed at most this often
const ENDS_BATCH = 32;
const ENDS_MAX = 256 << 10; // an end the machine sends: the agent sends 64 KB (agent/handlers.mjs ENDS); more is not used

// The first and last 64 KB of a transcript (what getSessionInfo reads) at their places in a sparse file of the transcript's size and
// mtime: enough for the chat list's rows, and never mistaken for the transcript (these live in their own folder, `list/`).
// root: the folder the copies go under; file: checked by transcriptAnswer. An answer with a size out of range or ends longer than it is not written.
async function writeEnds(root, file, e, mtimeMs) {
	const n = size(e?.size); if (n == null) return false;
	const unz = async (b64) => { const b = Buffer.from(typeof b64 === 'string' ? b64 : '', 'base64'); return e.gz && b.length ? gunzip(b, { maxOutputLength: ENDS_MAX }) : b; };
	const [head, tail] = await Promise.all([unz(e.head), unz(e.tail)]);
	if (head.length > Math.min(n, ENDS_MAX) || tail.length > Math.min(n, ENDS_MAX)) return false;
	const fh = await openNew(root, file);
	try {
		await fh.truncate(n);
		if (head.length) await fh.write(head, 0, head.length, 0);
		if (tail.length) await fh.write(tail, 0, tail.length, n - tail.length);
		const t = new Date(mtimeMs); await fh.utimes(t, t);
	} finally { await fh.close(); }
	return true;
}
// What a chat's environment may carry to another machine: Claude Code's and the SDK's own switches and the chat's control token.
// Not config locations or anything describing this server (PATH, HOME, ...), and no credential from this server's environment: a spare
// login's token or API key goes only when that spare pays for the chat (payEnv), as it would for a chat here. The channel is end-to-end
// encrypted, and the agent keeps it in that one process's environment, never on disk.
// A build profile's own Claude folder on a machine (issue #41, step 2) is named by this key (agent/folders.mjs: ~/.claude-build-<key>);
// its transcripts' rels start @<key>/. The machine's own sign-in (its CLAUDE_CONFIG_DIR or ~/.claude) has none.
export const profileKey = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const keyOfRel = (rel) => parseRel(rel)?.key || ''; // a rel the machine gave: checked (lib/machine-answers.mjs)
export const payEnv = (pay) => (!pay?.token ? {} : pay.kind === 'api' ? { ANTHROPIC_API_KEY: pay.token } : { CLAUDE_CODE_OAUTH_TOKEN: pay.token });
const PASS = /^(CLAUDE_CODE_(?!OAUTH_TOKEN$)|CLAUDE_AGENT_|MCP_|DISABLE_|ENABLE_|MAX_THINKING_TOKENS$|BASH_(DEFAULT|MAX)_TIMEOUT_MS$|BUILD_CTL_TOKEN$)/;
export const remoteEnv = (env) => Object.fromEntries(Object.entries(env || {}).filter(([k, v]) => typeof v === 'string' && PASS.test(k)));

/* ---------- a claude process on another machine ---------- */
// Frames: a letter, a u32 sequence number, a body (agent/claude-proc.mjs has the protocol). The connection to the machine may drop
// while claude works: the process keeps running there, and this reconnects (backoff 1 s doubling to 15 s, for up to resumeMs) and
// resumes the stream from the last output frame it has, sending again any input the agent had not confirmed. Only when that fails
// (the agent restarted, the output it kept was lost, or the machine stayed away) does the process end here, as a failure.
export const RESUME_MS = 10 * 60_000;
const ACK_BYTES = 256 << 10;
function rframe(letter, seq, body = Buffer.alloc(0)) {
	const h = Buffer.alloc(5); h.write(letter, 0, 'latin1'); h.writeUInt32BE(seq >>> 0, 1);
	return Buffer.concat([h, Buffer.isBuffer(body) ? body : Buffer.from(String(body))]);
}

export class RemoteProcess extends EventEmitter {
	// connect(): resolves the machine's Mux (a new one after a drop); onEnd(): the process is over (RemoteMachine forgets it)
	constructor(connect, header, { resumeMs = RESUME_MS, onEnd = () => {} } = {}) {
		super();
		this.pid = undefined; this.exitCode = null; this.signalCode = null; this.killed = false; this.proto = 0;
		this.spawnfile = 'claude'; this.spawnargs = ['claude', ...header.args];
		this.key = crypto.randomBytes(16).toString('hex');
		this._connect = connect; this._resumeMs = resumeMs; this._onEnd = onEnd;
		this._done = false; this._started = false; this._stream = null; this._signals = [];
		this._inSeq = 0; this._inBuf = []; this._outSeq = 0; this._unacked = 0; this.reconnects = 0;
		this.stdout = new Readable({ read: () => {} });
		this.stderr = new Readable({ read: () => {} });
		this.stdin = new Writable({
			write: (chunk, _enc, cb) => { this._input('I', chunk); cb(); },
			final: (cb) => { this._input('E'); cb(); },
			destroy: (err, cb) => cb(err)
		});
		connect().then((mux) => this._attach(mux.open('claude', { ...header, key: this.key })), (e) => this._fail(e));
	}
	_input(letter, body) {
		if (this._done) return;
		const f = rframe(letter, ++this._inSeq, body);
		this._inBuf.push({ seq: this._inSeq, f });
		if (this._stream && !this._stream.closed) this._stream.write(f);
	}
	_attach(s) {
		if (this._done) return s.reset('already over');
		this._stream = s;
		s.on('data', (d) => { try { this._frame(d); } catch (e) { this._fail(new Error(`the machine sent something this server cannot read (${e.message})`)); } });
		s.once('close', (err) => { if (this._stream === s) { this._stream = null; if (!this._done) void this._resume(err); } });
		if (!this.reconnects) for (const b of this._inBuf) s.write(b.f); // input written before the stream opened
	}
	async _resume(why) {
		const until = Date.now() + this._resumeMs;
		let wait = 1000;
		this.emit('detached', why);
		while (!this._done) {
			try {
				const mux = await this._connect();
				this.reconnects++;
				const s = mux.open('claude.resume', { key: this.key, out: this._outSeq });
				this._attach(s);
				this.emit('resumed');
				return;
			} catch (e) {
				if (Date.now() + wait > until) return this._fail(new Error(`the machine stayed unreachable while claude was running (${e.message})`));
				await new Promise((r) => setTimeout(r, wait).unref?.());
				wait = Math.min(15_000, wait * 2);
			}
		}
	}
	_frame(d) {
		if (d.length < 5) return;
		const letter = String.fromCharCode(d[0]), seq = d.readUInt32BE(1), body = d.subarray(5);
		if (letter === 'Z') { // the agent has every input up to `in`: send the rest again (after a resume), forget the confirmed ones
			const have = JSON.parse(body).in | 0;
			this._inBuf = this._inBuf.filter((b) => b.seq > have);
			if (this.reconnects) for (const b of this._inBuf) this._stream?.write(b.f);
			return;
		}
		if (letter === 'F' && seq === 0) return this._fail(new Error(JSON.parse(body).error || 'the machine lost this claude process'));
		if (seq <= this._outSeq) return; // replayed after a resume: already handled
		this._outSeq = seq; this._unacked += d.length;
		if (letter === 'O') this.stdout.push(Buffer.from(body));
		else if (letter === 'R') this.stderr.push(Buffer.from(body));
		else if (letter === 'P') {
			const st = JSON.parse(body); this.pid = st.pid; this.proto = Number(st.proto) || 0; this._started = true; this.emit('spawn');
			for (const s of this._signals.splice(0)) this._input('K', s);
		} else if (letter === 'X') { const x = JSON.parse(body); this._ack(); this._finish(x.code ?? null, x.signal ?? null); return; }
		else if (letter === 'F') { this._ack(); return this._fail(new Error(JSON.parse(body).error || 'the machine could not start claude')); }
		if (this._unacked >= ACK_BYTES) this._ack();
	}
	_ack() { this._unacked = 0; this._stream?.write(rframe('A', 0, JSON.stringify({ out: this._outSeq }))); }
	_finish(code, signal) {
		if (this._done) return;
		this._done = true; this.exitCode = code; this.signalCode = signal;
		this.stdout.push(null); this.stderr.push(null);
		this._stream?.end(); this._onEnd(this);
		this.emit('exit', code, signal); this.emit('close', code, signal);
	}
	_fail(err) {
		if (this._done) return;
		this._done = true;
		this.stdout.push(null); this.stderr.push(null);
		try { this._stream?.reset(err.message); } catch {}
		this._onEnd(this);
		if (this.listenerCount('error')) this.emit('error', err); else console.error('[remote]', err.message);
		this.exitCode = 1;
		this.emit('exit', 1, null); this.emit('close', 1, null);
	}
	kill(signal = 'SIGTERM') {
		if (this._done) return false;
		const name = typeof signal === 'number' ? ({ 2: 'SIGINT', 9: 'SIGKILL', 15: 'SIGTERM' }[signal] || 'SIGTERM') : String(signal);
		this.killed = true;
		if (this._started) this._input('K', name); else this._signals.push(name);
		return true;
	}
}

/* ---------- transcripts, fetched on demand ---------- */
export class TranscriptCache {
	// call(method, params): the machine's calls; root: this machine's cache folder, laid out like a Claude config folder
	// search's full copies (lib/remote-search.mjs) live in this folder too: the cap leaves room for them, or the trim and search would delete and fetch each other's files for ever
	constructor(call, root, { maxBytes = machineCacheBytes() + machineSearchBytes() } = {}) { this.call = call; this.root = root; this.pulls = new Map(); this.holds = new Map(); this.maxBytes = maxBytes; this.trimAt = 0; }
	local(rel, id = null) { return relPath(this.root, rel, id); } // null: not a transcript path (lib/machine-answers.mjs)

	// Brings the session's transcript up to date here. Resolves { rel, file, size } or null when the machine has none (any cached
	// copy is then dropped, so a reader cannot find a transcript the machine no longer has).
	// max: the most bytes it may be (a bigger one fails with ETOOBIG, nothing fetched). A pull already on its way with a smaller max is
	// waited for, and asked again with this one if it was too small for its own (search copies ask for less than an open does)
	pull(id, { max = COPY_MAX } = {}) {
		const held = this.holds.get(id); if (held) return held.then(() => this.pull(id, { max })); // an SDK call is reading or writing it (hold)
		const on = this.pulls.get(id);
		if (on) return on.max >= max ? on.p : on.p.catch((e) => (e?.code === 'ETOOBIG' ? this.pull(id, { max }) : Promise.reject(e)));
		const p = this._pull(id, max).finally(() => { if (this.pulls.get(id)?.p === p) this.pulls.delete(id); });
		this.pulls.set(id, { p, max });
		return p;
	}
	async _pull(id, max = COPY_MAX) {
		const answer = await this.call('session.find', { id });
		if (!answer) { await this._drop(id); return null; }
		const found = transcriptAnswer(this.root, answer, id); // its path, size and time checked: a machine's answer never leaves the cache folder
		if (!found) throw Object.assign(new Error('the machine answered with a transcript path or size this server does not use'), { status: 502, code: 'EMACHINEANSWER' });
		const mb = (n) => `${(n / 2 ** 20).toFixed(1).replace(/\.0$/, '')} MB`;
		if (found.size > max) throw Object.assign(new Error(`this chat's transcript is ${mb(found.size)}, more than build copies from a machine (${mb(max)})`), { status: 413, code: 'ETOOBIG' });
		const { file } = found;
		await safeDir(this.root, file);
		const have = await plainSize(file);
		this.trimSoon(id);
		if (have === found.size) { const t = new Date(); await fsp.lutimes(file, t, t).catch(() => {}); return found; } // its time says when it was last opened (trim)
		// grown: keep what we have if its last bytes still match the machine's, and fetch only the rest
		if (have > 0 && have < found.size) {
			const n = Math.min(4096, have);
			const mine = Buffer.alloc(n), fh = await openCopy(file, 'r');
			try { await fh.read(mine, 0, n, have - n); } finally { await fh.close(); }
			const theirs = await this._read(found.rel, have - n, have);
			if (theirs.equals(mine)) {
				const fa = await openCopy(file, 'a');
				try { await this._read(found.rel, have, found.size, (b) => fa.write(b)); } catch (e) { await fa.truncate(have).catch(() => {}); throw e; } finally { await fa.close(); } // all or nothing: no cut line for search copies
				return found;
			}
		}
		const tmp = `${file}.${process.pid}.tmp`, fw = await openNew(this.root, tmp);
		try { await this._read(found.rel, 0, found.size, (b) => fw.write(b)); } catch (e) { await fw.close(); await fsp.rm(tmp, { force: true }); throw e; }
		await fw.close();
		await fsp.rename(tmp, file);
		return found;
	}
	// bytes [start, end) of a transcript there; never more than asked for, whatever the machine sends. sink(piece): each piece written as
	// it comes (at most READ_MAX held at once) and nothing returned; without one, the bytes (only for the few KB compared above)
	async _read(rel, start, end, sink = null) {
		const parts = [];
		for (let at = start; at < end;) {
			const r = await this.call('session.read', { rel, start: at, end: Math.min(end, at + READ_MAX) });
			const b = Buffer.from(typeof r?.data === 'string' ? r.data : '', 'base64').subarray(0, end - at);
			if (!b.length) break;
			if (sink) await sink(b); else parts.push(b);
			at += b.length;
		}
		return Buffer.concat(parts);
	}
	// Opened transcripts' copies stay under maxBytes (issue #47): the least recently opened go first, never one being fetched or `keep`
	trimSoon(keep) { if (Date.now() - this.trimAt < TRIM_MS) return; this.trimAt = Date.now(); this.trim(keep).catch(() => {}); }
	async trim(keep = null) {
		const root = path.join(this.root, 'projects'), all = [];
		for (const d of await fsp.readdir(root).catch(() => [])) for (const f of await fsp.readdir(path.join(root, d)).catch(() => [])) {
			if (!f.endsWith('.jsonl')) continue;
			const p = path.join(root, d, f), st = await fsp.stat(p).catch(() => null); if (st?.isFile()) all.push({ p, id: f.slice(0, -6), size: st.size, at: st.mtimeMs });
		}
		let total = all.reduce((n, x) => n + x.size, 0); const gone = [];
		for (const x of all.sort((a, b) => a.at - b.at)) {
			if (total <= this.maxBytes) break;
			if (x.id === keep || this.pulls.has(x.id) || this.holds.has(x.id)) continue;
			await fsp.rm(x.p, { force: true }).catch(() => {}); await fsp.rm(x.p.slice(0, -6), { recursive: true, force: true }).catch(() => {}); // and its subagents folder
			total -= x.size; gone.push(x.id);
		}
		return gone;
	}
	async _drop(id) {
		const root = path.join(this.root, 'projects');
		for (const d of await fsp.readdir(root).catch(() => [])) await fsp.rm(path.join(root, d, `${id}.jsonl`), { force: true }).catch(() => {});
	}
	// sizes of the transcripts in one project folder here, to tell afterwards what a reader wrote
	async sizes(dir) {
		const out = new Map();
		for (const f of await fsp.readdir(dir).catch(() => [])) if (f.endsWith('.jsonl')) { const st = await fsp.lstat(path.join(dir, f)).catch(() => null); if (st?.isFile()) out.set(f, st.size); } // a link is not ours: never sent
		return out;
	}
	// bytes onto a transcript there, in pieces of at most PIECE ending at a line's end where one fits (a frame is 16 MiB at most: a
	// long chat's fork is more; issue #64), so a piece that fails leaves whole lines. create: the first piece makes the file
	async send(rel, buf, create) {
		for (let at = 0, first = create; at < buf.length || first; first = false) {
			let end = Math.min(buf.length, at + PIECE);
			if (end < buf.length) { const nl = buf.lastIndexOf(10, end - 1); if (nl >= at) end = nl + 1; }
			await this.call(first ? 'session.create' : 'session.append', { rel, data: buf.subarray(at, end).toString('base64') }, { timeoutMs: 120_000 });
			at = end;
		}
	}
	// hold(id, fn): fn runs with no pull of that transcript under way or started (a search copy's or an open's wait for it), so whatever
	// the copy gains meanwhile was written here (audit DMST-3: the background search copies landed inside sdk()'s window and were
	// sent back to the machine as local writes)
	async hold(id, fn) {
		while (this.holds.has(id)) await this.holds.get(id);
		let done; const p = new Promise((r) => { done = r; }); this.holds.set(id, p);
		try { await this.pulls.get(id)?.p.catch(() => {}); return await fn(); } finally { this.holds.delete(id); done(); }
	}
	// sends what an SDK call wrote in `dir` to the machine: the chat's own transcript's new bytes (a rename) and a transcript it made
	// (a fork: `made`, not in `before`) whole; nothing else in the folder (other copies there come and go with search)
	// pre: the Claude folder there the chat's transcript is in ("@<key>/" for a profile's, "" for the machine's own)
	async push(dir, before, pre = '', { own, made } = {}) {
		const folder = path.basename(dir), now = await this.sizes(dir);
		for (const id of [own, made]) {
			const f = id ? `${id}.jsonl` : null, size = f ? now.get(f) : null; if (size == null) continue;
			const was = before.get(f), rel = `${pre}${folder}/${f}`;
			if (was == null) { if (id === made) await this.send(rel, await fsp.readFile(path.join(dir, f)), true); }
			else if (size > was) {
				const fh = await fsp.open(path.join(dir, f), 'r'), buf = Buffer.alloc(size - was);
				try { await fh.read(buf, 0, buf.length, was); } finally { await fh.close(); }
				await this.send(rel, buf, false);
			}
		}
	}
}

/* ---------- the machine ---------- */
const SLOW_MS = 8000;
const LINK_LOST = new Set(['EMESHCLOSED', 'ETIMEDOUT']); // lib/mesh/mux.mjs: the channel closed, or a call got no answer in time
export class RemoteMachine {
	constructor({ id, machines, cacheRoot, inAccount, profileOf = async () => null, keyNames = async () => new Map() }) {
		this.id = id; this.remote = true; this.slowMs = SLOW_MS; this.machines = machines; this.inAccount = inAccount;
		this.cache = new TranscriptCache((m, p, o) => this.call(m, p, o), path.join(cacheRoot, id)); this.copies = new SearchCopies(this.cache); // full copies for search (lib/remote-search.mjs)
		this.info = null; // the agent's answer to `info` (its node, build-mcp.mjs and control port), refreshed by checkCwd before every start
		this.listRoot = path.join(cacheRoot, id, 'list'); this.lastRows = null;
		this.keptRows = new Kept(path.join(cacheRoot, id, 'rows.json')); // the last list, for after a restart while the machine is offline (lib/machine-kept.mjs)
		this.rowsLoaded = this.keptRows.load().then((rows) => { if (!this.lastRows && Array.isArray(rows)) this.lastRows = rows; });
		this.procs = new Set(); // claude processes running there for this server (RemoteProcess), named to the agent at every new link
		this.auth = null; this.profile = null; this.profileOf = profileOf; this.authGen = 0; this.asking = null; // whoami(): its Claude account and the profile here that uses it
		this.keyNames = keyNames; this.folderAuth = new Map(); this.folderKeys = null; this.keyOfView = new Map(); // a profile's own Claude folder there (issue #41)
		this.index = new SessionIndex({
			configDir: () => this.listRoot, infoFor: (_a, sid) => getSessionInfo(sid), deep: async () => null,
			list: async () => { const got = await this.call('sessions.files', {}), all = (Array.isArray(got) ? got : []).map((f) => transcriptAnswer(this.listRoot, f)).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs); // each path, size and time checked (lib/machine-answers.mjs)
				this.listCut = all.length > LIST_MAX ? { total: all.length, shown: LIST_MAX } : null; const files = all.slice(0, LIST_MAX).map((f) => ({ file: f.file, id: f.id, size: f.size, mtime: f.mtimeMs, rel: f.rel }));
				this.listFiles = new Map(files.map((f) => [f.id, f.file])); this.listed = files; this.pruneEnds(files).catch(() => {}); return files; }, // id -> its copy, for rows()' message times
			prepare: async (_a, todo) => {
				for (let i = 0; i < todo.length; i += ENDS_BATCH) {
					const batch = todo.slice(i, i + ENDS_BATCH), got = await this.call('session.ends', { rels: batch.map((f) => f.rel) });
					await Promise.all(batch.map((f, j) => (Array.isArray(got) && got[j]?.size >= 0 ? writeEnds(this.listRoot, f.file, got[j], f.mtime).catch(() => false) : null))); // one bad answer: that row only
				}
			}
		});
	}
	// This machine's chats for the chat list, each with `machine` and the profile it is listed under. Offline: the rows it had, marked
	// offline (so its chats stay findable, and opening one says the machine is away), also after a restart of build (rows.json); never listed yet: none.
	async rows(account) {
		const off = async () => { await this.rowsLoaded; return (this.lastRows || []).map((r) => ({ ...r, offline: true })); };
		if (!this.online) return off();
		try {
			const rows = await this.index.rows(account, (fn) => this.inAccount(account, fn, this.listRoot));
			// a row's time is its last real message, read from the copy of the transcript's end (lib/transcripts.mjs lastMessageAt, as for a
			// local chat), not the file's time: Claude Code appends bookkeeping lines to idle chats that would move them up Recent
			const msgAt = (r) => { const f = this.listFiles?.get(r.sessionId); return (f && lastMessageAt(f)) || r.lastModified; };
			// listed under the profile its account is: a profile's own Claude folder there is that profile's (issue #41)
			const keys = new Map((this.listed || []).map((f) => [f.id, keyOfRel(f.rel)])), names = await this.keyNames().catch(() => new Map());
			const acct = (r) => { const k = keys.get(r.sessionId); return (k && names.get(k)) || this.profile || account; };
			this.lastRows = rows.map((r) => ({ ...r, lastModified: msgAt(r), machine: this.id, account: acct(r) }));
			this.copies.warm(this.listed).catch(() => {});
			this.keptRows.save(this.lastRows);
			return this.lastRows;
		} catch { return off(); }
	}
	// the list's copies of transcript ends (writeEnds) for chats no longer listed (deleted there, or past LIST_MAX) go (issue #47)
	async pruneEnds(files) {
		if (Date.now() - (this.prunedAt || 0) < TRIM_MS) return; this.prunedAt = Date.now();
		const keep = new Set(files.map((f) => f.file)), root = path.join(this.listRoot, 'projects');
		for (const d of await fsp.readdir(root).catch(() => [])) for (const f of await fsp.readdir(path.join(root, d)).catch(() => [])) {
			const p = path.join(root, d, f); if (f.endsWith('.jsonl') && !keep.has(p)) await fsp.rm(p, { force: true }).catch(() => {});
		}
	}
	searchFile(id) { return this.copies.file(id); } // (a promise of) the full copy here that word and meaning search read, or null
	get online() { return this.machines.online.has(this.id); }
	get label() { return this.machines.get(this.id)?.name || this.id; }
	get platform() { return this.machines.get(this.id)?.platform || ''; }
	async mux() {
		try { return await this.machines.connect(this.id); }
		catch (e) { throw fail(e.status === 404 ? 409 : 503, `${this.label} is not reachable right now (${e.message}). Start build-agent there, or check its network.`, 'EMACHINEOFFLINE'); }
	}
	// no answer after SLOW_MS: the machine is checked (Machines.suspect), so one that is connected but deaf does not stay "online"
	async call(method, params, opts) {
		const t = setTimeout(() => void this.machines.suspect?.(this.id), this.slowMs); t.unref?.();
		try { return await (await this.mux()).call(method, params, opts); }
		catch (e) { throw LINK_LOST.has(e?.code) && !e.status ? fail(503, `${this.label} stopped answering (${e.message}). Try again once it is back.`, e.code) : e; } // a link lost mid-call: not a server bug
		finally { clearTimeout(t); }
	}
	// a new channel to the machine: any claude process left there that this server no longer has (it restarted) is stopped, so a chat
	// woken again never has two processes writing its transcript
	onLink(mux) { mux.call('claude.keep', { keys: [...this.procs].map((p) => p.key) }).catch(() => {}); this.forgetAccount(); this.whoami().catch(() => {}); }

	// pay: the spare login paying for this chat (ChatManager.choosePayer), or none: the machine's own sign-in
	spawner(_viewId, { pay = null } = {}) {
		return ({ command, args, cwd, env, signal }) => {
			const key = this.keyOfView.get(_viewId); // the chat's profile has its own Claude folder there (bindAccount)
			const p = new RemoteProcess(() => this.mux(), { args: claudeArgs(command, args), ...(cwd ? { cwd } : {}), env: { ...remoteEnv(env), ...payEnv(pay) }, ...(key ? { profile: key } : {}) }, { onEnd: (x) => this.procs.delete(x) });
			this.procs.add(p);
			if (signal) {
				const onAbort = () => p.kill('SIGTERM');
				if (signal.aborted) queueMicrotask(onAbort); else { signal.addEventListener('abort', onAbort, { once: true }); p.once('exit', () => signal.removeEventListener('abort', onAbort)); }
			}
			return p;
		};
	}
	// view: the chat about to start here; it learns which account this machine is signed in to (bindAccount)
	async checkCwd(cwd, view = null) {
		const [r, info] = await Promise.all([this.call('cwd.check', { path: cwd }), this.call('info', {})]);
		this.info = info;
		if (view) await this.bindAccount(view);
		if (!r?.dir) throw fail(409, `This chat's folder ${cwd} does not exist on ${this.label}. Make that folder there, or start a new chat on ${this.label} in another folder.`, 'NO_CWD');
	}
	// fn(opts) is an SDK transcript reader; id: the chat it is about (its transcript is fetched first). Profiles share the machine's
	// Claude folder there is the one its transcript is in (a fork goes beside it); the account only orders the call with others.
	async sdk(account, cwd, fn, id) {
		const found = id ? await this.cache.pull(id) : null;
		if (!found) return this.inAccount(account, () => fn({}), this.cache.root);
		const dir = path.dirname(found.file);
		return this.cache.hold(id, async () => { // no copy of this transcript lands meanwhile: what it gains, this call wrote
			const before = await this.cache.sizes(dir);
			const result = await this.inAccount(account, () => fn({}), this.cache.root);
			const made = typeof result?.sessionId === 'string' && result.sessionId !== id ? result.sessionId : null; // forkSession's new transcript
			await this.cache.push(dir, before, keyOfRel(found.rel) ? `@${keyOfRel(found.rel)}/` : '', { own: id, made });
			return result;
		});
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
		return { ...saved, path: await this.put(sessionId, path.basename(saved.path), { file: saved.path }) };
	}
	// a rewind to the first message: the transcript is set aside on the machine (its agent keeps it under rewound/), so the next message
	// starts the same session id over there; the cached copy goes too
	// Move (lib/chat.mjs move): the transcript into `to`'s projects folder on the machine, its cwd lines rewritten; the cached copy is dropped
	async moveSession(id, from, to) { await this.checkCwd(to); const r = await this.call('session.move', { id, from, to }); await this.cache._drop(id); return r; }
	async shelve(id) { const r = await this.call('session.shelve', { id }); await this.cache._drop(id); return r?.path || null; }
	// the file viewer (routes/files.mjs serveRemote): the same shape lib/remote.mjs fetchInfo gives for an ssh host. Paths are this
	// machine's; a relative one is taken in the chat's folder.
	async fileInfo(p, { len = 0, cwd = '' } = {}) {
		const abs = /^([A-Za-z]:[\\/]|\/|~([\\/]|$))/.test(p) || !cwd ? p : `${cwd.replace(/[\\/]+$/, '')}${/^[A-Za-z]:/.test(cwd) ? '\\' : '/'}${p}`;
		const r = await this.call('file.info', { path: abs, len }).catch((e) => { throw fail(e.code === 'ENOENT' || /not found/.test(e.message) ? 404 : e.status || (e.code === 'EACCES' ? 403 : 502), e.message, e.code); });
		return { host: this.label, machine: this.id, win: Boolean(r.win), type: r.type, size: r.size, mtime: r.mtime, lex: r.lex, real: r.real, entries: r.entries || null, data: Buffer.from(r.data || '', 'base64') };
	}
	// bytes [start, stop] (inclusive) into res, a few MB at a time, waiting for the browser between them. A browser that goes away
	// (a video seek drops its request) ends the loop: 'drain' never comes on a closed response, so the wait also ends on 'close', and is
	// not begun at all when the response is already closed (its 'close' has been and gone).
	async pipeBytes(p, start, stop, res) {
		const gone = () => res.destroyed || res.writableEnded;
		for (let at = start; at <= stop && !gone();) {
			const r = await this.call('file.read', { path: p, start: at, end: Math.min(stop + 1, at + READ_MAX) });
			const b = Buffer.from(r.data, 'base64'); if (!b.length || gone()) break;
			at += b.length;
			if (!res.write(b) && !gone()) await new Promise((resolve) => { const done = () => { res.off?.('drain', done); res.off?.('close', done); resolve(); }; res.once('drain', done); res.once?.('close', done); });
		}
		if (!gone()) res.end();
	}
	// Signing this machine in to Claude (docs/dev/remote-machines.md, milestone 9): build's own sign-in helper (lib/login.mjs: the link,
	// then the code from claude.com), with `claude auth login` run on the machine through its agent. The credential is written there by
	// claude; build only carries the link out and the code back.
	// key: a build profile's own Claude folder there (profileKey; issue #41), signed in on its own; none: the machine's own sign-in
	claudeRun(args, key = '') { const p = new RemoteProcess(() => this.mux(), { args, env: {}, ...(key ? { profile: key } : {}) }, { onEnd: (x) => this.procs.delete(x) }); this.procs.add(p); p.on('error', () => {}); return p; }
	login(key = '') {
		this._logins ||= new Map();
		if (!this._logins.has(key)) this._logins.set(key, new ClaudeLogin({
			onSignedIn: () => { if (key) { this.folderAuth.delete(key); this.folderKeys = null; } else { this.forgetAccount(); this.whoami().catch(() => {}); } }, // a new account maybe: learn it again
			spawn: (args) => this.claudeRun(args, key),
			exec: (args) => new Promise((resolve, reject) => {
				const p = this.claudeRun(args, key); let out = '';
				const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('timed out')); }, 20_000); t.unref?.();
				p.stdout.on('data', (d) => { out += d; }); p.once('exit', (code) => { clearTimeout(t); resolve({ stdout: out, code }); });
			})
		}));
		return this._logins.get(key);
	}
	/* A build profile's own Claude folder there (issue #41, step 2): the profile signs in on that machine with its own account, and its
	   chats there run in that folder and stay that profile's, instead of becoming the profile of the machine's own sign-in. Answers the
	   folder's sign-in { key, known, loggedIn, email, profile } for `account` (null: it has no folder there, or it is the machine's own
	   profile), asked at most every WHOAMI_MS. An older agent (no claude.folders) has none. */
	async folderFor(account, { fresh = false } = {}) {
		const key = profileKey(account);
		if (!key || !account || account === this.profile) return null;
		if (fresh || !this.folderKeys || Date.now() - this.folderKeys.at > WHOAMI_MS) this.folderKeys = { at: Date.now(), keys: (await this.call('claude.folders', {}).catch(() => null))?.keys || [] };
		if (!this.folderKeys.keys.includes(key)) return null;
		const had = this.folderAuth.get(key);
		if (!fresh && had && Date.now() - had.at < WHOAMI_MS) return had;
		const st = await this.login(key).status();
		const a = { at: Date.now(), key, known: st.known, loggedIn: st.loggedIn, email: st.email || null, profile: st.email ? await this.profileOf(st.email) : null };
		this.folderAuth.set(key, a); return a;
	}
	/* Which Claude account this machine is signed in to, and which of build's profiles that is. Usage limits belong to the account, and
	   several machines (and build itself) may share one, so a chat here is that profile's chat: its limits, spare logins, fallback model
	   and usage meter are the profile's, shared with every other computer on the same account. Asked of the machine (`claude auth status`)
	   at most every WHOAMI_MS, again at each new channel and after a sign-in. */
	async whoami({ fresh = false } = {}) {
		if (!fresh && this.auth && Date.now() - this.auth.at < WHOAMI_MS) return this.auth;
		if (this.asking?.gen === this.authGen) return this.asking.p; // one question at a time
		const gen = this.authGen;
		const p = (async () => {
			const st = await this.login().status();
			const profile = st.email ? await this.profileOf(st.email) : null;
			const auth = { at: Date.now(), known: st.known, loggedIn: st.loggedIn, email: st.email || null, plan: st.plan || null };
			if (gen === this.authGen) { this.auth = auth; this.profile = profile; } // asked before a sign-in or a new channel: stale, not kept
			return auth;
		})().finally(() => { if (this.asking?.p === p) this.asking = null; });
		this.asking = { gen, p };
		return p;
	}
	// the account this machine is signed in to when none of build's profiles uses it (its chats are then not that profile's), else null
	get foreignAccount() { return this.auth?.email && !this.profile ? this.auth.email : null; }
	// what whoami() knew is out of date (a new channel, a sign-in): the next call asks again, and an answer already on its way is dropped
	forgetAccount() { this.authGen++; this.auth = null; }
	// before a chat starts here: its profile becomes this machine's account's, or, for an account none of build's profiles uses, it is
	// tracked on its own (view.payKey "account:<email>": no spare logins, its own limits; lib/failover.mjs machineLimit)
	// A chat moved to another profile says so in the chat, once, when it happens (issue #41: it used to move without a word).
	// A profile with its own Claude folder there, signed in to that profile's account, keeps its chats (a chat whose transcript is in a
	// folder stays in it, so a resume finds it).
	async bindAccount(view) {
		const a = await this.whoami().catch(() => null);
		const answer = view.id ? await this.call('session.find', { id: view.id }).catch(() => null) : null, found = answer && parseRel(answer.rel, view.id) ? answer : null;
		const at = found ? keyOfRel(found.rel) : null; // null: a new chat; '': in the machine's own folder
		const own = at ? { key: at } : at === null ? await this.folderFor(view.account).catch(() => null) : null;
		if (own && (at || (own.loggedIn && own.profile === view.account))) {
			this.keyOfView.set(view.id, own.key); view.payKey = null;
			if (at) { const n = (await this.keyNames().catch(() => new Map())).get(at); if (n) view.account = n; }
			return;
		}
		this.keyOfView.delete(view.id);
		if (this.profile) {
			const was = view.account; view.account = this.profile; view.payKey = null;
			if (was && was !== this.profile) view.emit?.({ t: 'note', text: `This chat runs under the “${this.profile}” profile, not “${was}”: ${this.label} is signed in to Claude as ${a?.email || 'the account'} “${this.profile}” uses, and a machine has one Claude login. Its usage limits and spare logins are “${this.profile}”’s.` });
		}
		else view.payKey = a?.email ? `account:${a.email.toLowerCase()}` : `machine:${this.id}`;
	}
	// Which Claude Code runs there, against what this build expects (issue #42): asked at most every 10 minutes; update() runs
	// `claude update` there and asks again. An agent from before this answers ENOMETHOD: unknown, nothing to offer.
	async claudeVersion({ fresh = false } = {}) {
		if (!fresh && this.claudeV && Date.now() - this.claudeV.at < 10 * 60_000) return this.claudeV.v;
		const [{ claude: expect }, r] = await Promise.all([sdkClaudeVersion(), this.call('claude.version', {}, { timeoutMs: 30_000 }).catch((e) => (e?.code === 'ENOMETHOD' ? { old: true } : Promise.reject(e)))]);
		const v = { ...machineVerdict({ have: r.version || null, expect, label: this.label }), ...(r.old ? { oldAgent: true } : {}) };
		this.claudeV = { at: Date.now(), v }; return v;
	}
	async updateClaude() {
		const r = await this.call('claude.update', {}, { timeoutMs: 11 * 60_000 }).catch((e) => { throw e?.code === 'ENOMETHOD' ? fail(409, `${this.label} has an older build agent; it updates itself when no chat is running there, then this works.`) : e; });
		this.claudeV = null; const v = await this.claudeVersion({ fresh: true }).catch(() => null);
		return { ok: r.ok, out: r.out, claude: v };
	}
	// the command a terminal pane runs for a shell in `cwd` on this machine (lib/remote-term.mjs)
	termCommand(cwd, { cols, rows } = {}) { return remoteTermCommand({ mux: () => this.mux(), label: this.label, cwd, cols, rows }); }
	// an attachment onto the machine: in one call up to PIECE, else in pieces (a frame is 16 MiB at most, lib/mesh/mux.mjs; issue #36).
	// `src` is a Buffer or { file }: a file is read one piece at a time, so a big upload is never in memory whole (issue #169)
	async put(sessionId, name, src) {
		const fh = src?.file ? await fsp.open(src.file, 'r') : null, buf = fh ? null : Buffer.from(src);
		const size = fh ? (await fh.stat()).size : buf.length, part = crypto.randomBytes(8).toString('hex'), base = { session: sessionId, name, part };
		const piece = async (at) => { if (!fh) return buf.subarray(at, at + PIECE); const b = Buffer.alloc(Math.min(PIECE, size - at)), { bytesRead } = await fh.read(b, 0, b.length, at); return b.subarray(0, bytesRead); };
		try {
			if (size <= PIECE) return (await this.call('upload.put', { session: sessionId, name, data: (await piece(0)).toString('base64') }, { timeoutMs: 120_000 })).path;
			for (let at = 0; ; at += PIECE) {
				const last = at + PIECE >= size, r = await this.call('upload.part', { ...base, at, last, data: (await piece(at)).toString('base64') }, { timeoutMs: 120_000 });
				if (last) return r.path;
			}
		} catch (e) {
			if (size > PIECE) this.call('upload.part', { ...base, abort: true }).catch(() => {});
			if (e?.code === 'ENOMETHOD') throw fail(409, `${this.label} has an older build agent that takes files up to ${PIECE >> 20} MB; it updates itself when no chat is running there.`);
			throw e;
		} finally { await fh?.close(); }
	}
}

// The paired machines as Machines, for ChatManager.paired: get(id) answers null for an id that is not (or no longer) paired.
// profiles(): build's profiles and the account each is signed in to, [{ name, email }] (server.mjs: each profile's `claude auth status`)
export class RemoteMachines {
	constructor({ machines, cacheRoot, inAccount, profiles = async () => [] }) {
		this.machines = machines; this.cacheRoot = cacheRoot; this.inAccount = inAccount; this.byId = new Map();
		this.profiles = profiles; this.known = null;
	}
	// the profile signed in to `email`, or null (cached for WHOAMI_MS: a profile's account changes only with a sign-in)
	async profileOf(email) {
		const e = String(email || '').toLowerCase();
		return (await this.list()).find((p) => p.email && p.email.toLowerCase() === e)?.name || null;
	}
	async list() { if (!this.known || Date.now() - this.known.at > WHOAMI_MS) this.known = { at: Date.now(), list: await this.profiles().catch(() => []) }; return this.known.list; }
	// profileKey -> profile name, for the Claude folders profiles have on machines (issue #41)
	async keyNames() { return new Map((await this.list()).map((p) => [profileKey(p.name), p.name])); }
	// every paired machine's chats (RemoteMachine.rows), for ChatManager.sessions()
	async rows(account) { return (await Promise.all([...this.machines.machines.keys()].map((id) => this.get(id)?.rows(account) || []))).flat(); }
	// a removed machine's folder here, and those of machines no longer paired: lib/machine-cache.mjs
	forget(id, also = []) { return forgetMachine(this, id, also); } sweep(paired) { return sweepMachines(this, paired); }
	get(id) {
		if (!this.machines.get(id)) { this.byId.delete(id); return null; }
		let m = this.byId.get(id);
		if (!m) { m = new RemoteMachine({ id, machines: this.machines, cacheRoot: this.cacheRoot, inAccount: this.inAccount, profileOf: (e) => this.profileOf(e), keyNames: () => this.keyNames() }); this.byId.set(id, m); }
		return m;
	}
}
