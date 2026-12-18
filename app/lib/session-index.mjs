// An incremental stand-in for the SDK's listSessions (architecture roadmap, stage 7). listSessions reads the head and tail of every
// transcript on each call (0.3-0.4 s and a 120+ ms event-loop stall over ~630 files). This keeps, per account, file -> {size, mtime, row}:
// a refresh lists <config>/projects/*/ and stats each *.jsonl, and asks the SDK for a row (getSessionInfo, the same code listSessions
// uses per file) only for new or changed files. Vanished files drop out.
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { transcriptCwd } from './cwd-scan.mjs';

const STAT_AT_ONCE = 64, INFO_AT_ONCE = 16, DEEP_AT_ONCE = 2, DEEP_RETRY_MS = 60_000, FOUND_MS = 500;
const TAIL = 65536, SCAN_MAX = 16 << 20, SCAN_CHUNK = 1 << 20; // the SDK reads 64 KB at each end of a transcript (Un), scans a successor up to 16 MB
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// listSessions leaves out a session that was continued in another one (its last line is {"type":"continued-in","continuedInSessionId"})
// once that other transcript exists and holds a message ("parentUuid" in it): the same rule as the SDK's uB()/dB()/pB(), which
// getSessionInfo does not apply. Returns the successor's id, or undefined (a message after it, or none).
export function continuedIn(tail) {
	if (!tail.includes('"type":"continued-in"')) return undefined;
	let t = tail.length;
	while (t > 0) {
		const n = tail.lastIndexOf('\n', t - 1), line = tail.slice(n + 1, t); t = n;
		const cont = line.includes('"type":"continued-in"'), msg = line.includes('"type":"user"') || line.includes('"type":"assistant"');
		if (cont || msg) {
			try {
				const o = JSON.parse(line);
				if (cont && o && o.type === 'continued-in' && typeof o.continuedInSessionId === 'string') return UUID.test(o.continuedInSessionId) ? o.continuedInSessionId.toLowerCase() : undefined;
				if (msg && (o?.type === 'assistant' ? o.isApiErrorMessage !== true && typeof o.message?.stop_reason === 'string' : true)) return undefined; // a finished assistant turn or a user line follows it
			} catch {}
		}
		if (n < 0) break;
	}
	return undefined;
}

// a scheduled or other unattended run (Ben, 2026-11-29: "periodic job transcripts ... in their own section"): returns 'cli' for a
// `claude -p` run ("entrypoint":"sdk-cli" without "origin":{"kind":"human"}: Remote Control and Claude app chats are sdk-cli too, but
// their user lines carry that origin; checked over every transcript of 2026-10-30..11-29, both profiles, both marks always in the
// first 64 KB), 'sdk' for an Agent SDK session ("sdk-ts": build's own chats, but also scripts and tests that drive the SDK; jobOf()
// counts it only when build has no record of the chat), else false (terminal "cli", a human-origin chat, no marks).
export function autoRun(head) {
	const i = head.indexOf('"entrypoint":"');
	if (i < 0 || head.includes('"origin":{"kind":"human"')) return false;
	return head.startsWith('sdk-cli"', i + 14) ? 'cli' : head.startsWith('sdk-ts"', i + 14) ? 'sdk' : false;
}

async function readAt(fh, pos, len) { const b = Buffer.allocUnsafe(len), r = await fh.read(b, 0, len, pos); return b.toString('utf8', 0, r.bytesRead); }
// head and tail text of a transcript (as the SDK's xa() reads them)
async function ends(file, size) { const fh = await fsp.open(file, 'r'); try { const head = await readAt(fh, 0, TAIL); return { head, tail: size > TAIL ? await readAt(fh, size - TAIL, TAIL) : head }; } finally { await fh.close(); } }
// does this transcript hold a message at all (a "parentUuid" key at either end, or anywhere in its first 16 MB)
async function hasMessage(file, size) {
	try {
		const { head, tail } = await ends(file, size);
		if (head.includes('"parentUuid":') || tail.includes('"parentUuid":')) return true;
		if (size <= TAIL) return false;
		const fh = await fsp.open(file, 'r');
		try {
			const mark = '"parentUuid":'; let keep = '';
			for (let pos = 0; pos < SCAN_MAX; pos += SCAN_CHUNK) {
				const b = Buffer.allocUnsafe(SCAN_CHUNK), r = await fh.read(b, 0, SCAN_CHUNK, pos); if (!r.bytesRead) return false;
				const text = keep + b.toString('latin1', 0, r.bytesRead); if (text.includes(mark)) return true; keep = text.slice(-(mark.length - 1));
			}
			return false;
		} finally { await fh.close(); }
	} catch { return false; }
}

export class SessionIndex {
	// dirs: account name -> config dir; infoFor(account, id) -> the SDK's row for one session (undefined when it has none)
	// deep(file) -> the folder read further into the transcript (default lib/cwd-scan.mjs; throws when a read failed); onFound() is called
	// when deep reads gave rows their folders (the caller drops its list cache and pings the feed), at most once per foundMs
	// list(account) / prepare(account, files): another computer's transcripts (lib/remote-machine.mjs): list() names them as files here
	// (with that computer's size and mtime) instead of reading the config folder, and prepare() fetches what infoFor will read
	constructor({ configDir, infoFor, deep = transcriptCwd, onFound = () => {}, foundMs = FOUND_MS, list = null, prepare = null }) {
		this.configDir = configDir; this.infoFor = infoFor; this.list = list; this.prepare = prepare; this.files = new Map(); this.deep = deep; this.onFound = onFound; this.foundMs = foundMs;
		this.deepQueue = []; this.deepRunning = new Set(); this.foundTimer = null;
		this.deepAt = new Map(); // file -> when a read that found nothing (or failed) may be repeated
	}

	// A row without a folder (the SDK reads 64 KB of the head, and a chat that opens with a big paste or an image has no "cwd" there) is
	// read further in the background, a few at a time; the row gets its folder when the read finds one, and onFound() says so.
	// Nothing waits for it: rows() returns what it has. Unchanged files are not read again (lib/cwd-scan.mjs caches by size and mtime),
	// and a chat that only grew keeps the folder found before (a transcript's head is append-only; see rows()).
	wantDeep(account, f, e) {
		if (e.deepDone || e.deepQueued || (this.deepAt.get(f) || 0) > Date.now()) return;
		e.deepQueued = true; this.deepQueue.push({ account, file: f, e }); this.pump();
	}
	pump() {
		while (this.deepRunning.size < DEEP_AT_ONCE && this.deepQueue.length) {
			const { account, file, e } = this.deepQueue.shift();
			if (this.files.get(account)?.get(file) !== e) continue; // the file changed since it was queued: its new entry asks for itself
			const done = (async () => {
				let cwd = null, failed = false; try { cwd = await this.deep(file); } catch { failed = true; }
				if (failed) { e.deepQueued = false; this.deepAt.set(file, Date.now() + DEEP_RETRY_MS); return; } // unknown, not "none": asked again after a minute
				e.deepDone = true;
				if (!cwd) { this.deepAt.set(file, Date.now() + DEEP_RETRY_MS); return; }
				e.deepCwd = cwd; e.row.cwd = cwd; // the row is the one rows() hands out
				if (this.files.get(account)?.get(file) === e) this.found();
			})().finally(() => { this.deepRunning.delete(done); this.pump(); });
			this.deepRunning.add(done);
		}
	}
	found() { if (!this.foundTimer) { this.foundTimer = setTimeout(() => this.flush(), this.foundMs); this.foundTimer.unref?.(); } }
	flush() { if (!this.foundTimer) return; clearTimeout(this.foundTimer); this.foundTimer = null; this.onFound(); }
	async idle() { while (this.deepRunning.size || this.deepQueue.length) await Promise.all([...this.deepRunning]); this.flush(); } // tests

	async files_(account) { // every transcript of an account: [{file, id, size, mtime}]
		const projects = path.join(this.configDir(account), 'projects'), out = [];
		let dirs = []; try { dirs = await fsp.readdir(projects, { withFileTypes: true }); } catch { return out; }
		const jobs = [];
		for (const d of dirs) if (d.isDirectory() || d.isSymbolicLink()) jobs.push(d.name); // a link: a Windows host's folder (lib/host-history.mjs)
		for (let i = 0; i < jobs.length; i += STAT_AT_ONCE) await Promise.all(jobs.slice(i, i + STAT_AT_ONCE).map(async (name) => {
			let names = []; try { names = await fsp.readdir(path.join(projects, name)); } catch { return; }
			await Promise.all(names.filter((n) => n.endsWith('.jsonl')).map(async (n) => {
				const file = path.join(projects, name, n);
				try { const st = await fsp.stat(file); if (st.isFile()) out.push({ file, id: n.slice(0, -'.jsonl'.length), size: st.size, mtime: st.mtimeMs }); } catch {}
			}));
		}));
		return out;
	}

	// the account's rows, newest first (as listSessions sorts them); `run(fn)` wraps the SDK calls (the account's environment)
	async rows(account, run = (fn) => fn()) {
		const now = this.list ? await this.list(account) : await this.files_(account), mem = this.files.get(account) || new Map(), next = new Map(), todo = [];
		for (const f of now) {
			const hit = mem.get(f.file);
			// an empty answer (not a chat, or a read that failed: getSessionInfo catches its own errors) is asked again after a minute,
			// so a transient failure cannot hide a chat until its transcript changes (review, 2026-11-26)
			if (hit && hit.size === f.size && hit.mtime === f.mtime && (hit.row || Date.now() < hit.retryAt)) next.set(f.file, hit); else todo.push(f);
		}
		if (todo.length && this.prepare) await this.prepare(account, todo);
		if (todo.length) await run(async () => {
			for (let i = 0; i < todo.length; i += INFO_AT_ONCE) await Promise.all(todo.slice(i, i + INFO_AT_ONCE).map(async (f) => {
				let row; try { row = await this.infoFor(account, f.id); } catch { row = undefined; }
				let succ; if (row) try { const e = await ends(f.file, f.size); succ = continuedIn(e.tail); row.auto = autoRun(e.head); } catch {}
				const ent = { size: f.size, mtime: f.mtime, row, succ, retryAt: row ? 0 : Date.now() + 60_000 };
				// a chat that only grew keeps the folder a deep read found: the head of a transcript does not change when lines are appended,
				// so it stays listed meanwhile (the SDK's new row has no cwd again) and is not read again
				const old = mem.get(f.file);
				if (row && !row.cwd && old?.deepCwd && f.size >= old.size) { row.cwd = ent.deepCwd = old.deepCwd; ent.deepDone = true; }
				next.set(f.file, ent);
			}));
		});
		this.files.set(account, next);
		const t = Date.now(); for (const [f, at] of this.deepAt) if (at <= t) this.deepAt.delete(f);
		for (const [file, e] of next) if (e.row && !e.row.cwd) this.wantDeep(account, file, e);
		const byId = new Map();
		for (const [file, e] of next) {
			if (!e.row) continue;
			if (e.succ) { // continued elsewhere: hidden while that transcript (same folder) holds a message
				const other = next.get(path.join(path.dirname(file), e.succ + '.jsonl'));
				if (other) { other.msg ??= await hasMessage(path.join(path.dirname(file), e.succ + '.jsonl'), other.size); if (other.msg) continue; }
			}
			const had = byId.get(e.row.sessionId); if (!had || e.row.lastModified > had.lastModified) byId.set(e.row.sessionId, e.row);
		}
		return [...byId.values()].sort((a, b) => (a.lastModified !== b.lastModified ? b.lastModified - a.lastModified : a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0));
	}
}
