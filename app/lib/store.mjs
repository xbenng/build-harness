// Tiny JSON store for the little that the SDK's own session files do not hold:
// which sessions were started from build, pins, archive flags, what Sean has seen,
// and the model/mode to use the next time a session wakes. The conversation
// itself is never stored here; ~/.claude/projects/*.jsonl is the source of truth.

import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';

/* One loader for the JSON state files a module owns and rewrites whole (the board, prefs, spare logins, voices, meta.json): a file
   that cannot be read is never replaced by an empty one (design review 2026-12-19; public issue #117).
     missing                          -> the fallback, writable
     not JSON, or not the right shape -> set aside as <file>.corrupt-<time>, logged and told (stateNotices), then the fallback, writable;
                                         if it cannot be set aside, the fallback and NOT writable
     any other read error (permissions, I/O, a folder in its place) -> the fallback, NOT writable: the owner saves nothing this run
   Returns { data, writable }. fallback: a value or a function making one (a fresh object each time); isOk: the shape check (default:
   a plain object). The owner keeps its own write (temp file + rename) and skips it while !writable. */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const pending = []; let noticeFn = null;
// where notices go (server.mjs points it at the notification router once that exists); the ones raised before that are handed over then
export function onStateNotice(fn) { noticeFn = fn; for (const n of pending.splice(0)) try { fn(n); } catch (e) { console.error('[state] notice', e.message); } }
function tell(file, text, quiet) {
	const n = { file, name: path.basename(file), text }; console.error(`[state] ${text}`);
	if (quiet) return;
	if (noticeFn) { try { noticeFn(n); } catch (e) { console.error('[state] notice', e.message); } } else if (pending.length < 20) pending.push(n);
}
const fresh = (fallback) => (typeof fallback === 'function' ? fallback() : fallback);
const readOnlyText = (file, e) => `${path.basename(file)} could not be read (${e.code || e.message}); started without it, and nothing is saved to it until build restarts. The file is left as it is.`;
function parsed(file, text, isOk) { // -> { data } or { bad: why }
	try { const data = JSON.parse(text); return isOk(data) ? { data } : { bad: 'not the expected shape' }; } catch (e) { return { bad: e.message }; }
}
const asideText = (file, why, keep) => `${path.basename(file)} was not valid (${why}); kept as ${path.basename(keep)} and started empty.`;
const stuckText = (file, why, e) => `${path.basename(file)} was not valid (${why}) and could not be set aside (${e.message}); started without it, and nothing is saved to it until build restarts.`;
export const loadStateSync = (file, fallback, { isOk = isObj, quiet = false } = {}) => {
	let text;
	try { text = readFileSync(file, 'utf8'); } catch (e) {
		if (e.code === 'ENOENT') return { data: fresh(fallback), writable: true };
		tell(file, readOnlyText(file, e), quiet); return { data: fresh(fallback), writable: false };
	}
	const r = parsed(file, text, isOk); if (!r.bad) return { data: r.data, writable: true };
	const keep = `${file}.corrupt-${Date.now()}`;
	try { renameSync(file, keep); } catch (e) { tell(file, stuckText(file, r.bad, e), quiet); return { data: fresh(fallback), writable: false }; }
	tell(file, asideText(file, r.bad, keep), quiet); return { data: fresh(fallback), writable: true };
};
export async function loadState(file, fallback, { isOk = isObj } = {}) {
	let text;
	try { text = await readFile(file, 'utf8'); } catch (e) {
		if (e.code === 'ENOENT') return { data: fresh(fallback), writable: true };
		tell(file, readOnlyText(file, e)); return { data: fresh(fallback), writable: false };
	}
	const r = parsed(file, text, isOk); if (!r.bad) return { data: r.data, writable: true };
	const keep = `${file}.corrupt-${Date.now()}`;
	try { await rename(file, keep); } catch (e) { tell(file, stuckText(file, r.bad, e)); return { data: fresh(fallback), writable: false }; }
	tell(file, asideText(file, r.bad, keep)); return { data: fresh(fallback), writable: true };
}
// The older reader (auth, push sign-ups, voice settings, commands): the same set-aside, any JSON value, and only a log line, as before
// (its callers do not check `writable`; moving them to loadState is the follow-up).
export function readJson(file, fallback) { return loadStateSync(file, fallback, { isOk: () => true, quiet: true }).data; }
// tmp file next to it, then rename; the tmp file is removed when the write fails (throws)
export function writeJsonAtomic(file, data, mode = 0o644) {
	const tmp = `${file}.${process.pid}.tmp`;
	try { writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 1), { mode }); renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}

export class Store {
	constructor(file) {
		this.file = file;
		mkdirSync(path.dirname(file), { recursive: true });
		const r = loadStateSync(file, () => ({})); this.data = r.data; this.readOnly = !r.writable; // unreadable: kept as it is, never saved over
		this.data.sessions ||= {};
		this.data.terms ||= {};
		this.timer = null;
		// one flag for conversation mode (Ben, 2026-11-19: "consolidate voice and conversation", "deprecate voice only mode"): a chat
		// made by the voice page or the Siri Shortcut used to carry `voice: true`; it is now a chat with conversation mode on
		let moved = 0;
		for (const m of Object.values(this.data.sessions)) if (m && m.voice) { delete m.voice; m.convo = true; moved++; }
		if (moved) this.saveSoon();
	}
	session(id) { return this.data.sessions[id]; }
	upsertSession(id, patch) {
		const cur = (this.data.sessions[id] ||= { createdAt: Date.now() });
		Object.assign(cur, patch);
		if (!cur.machine) { const m = this.machineFor?.(id); if (m) cur.machine = m; } // the paired machine it runs on, whoever writes the entry (lib/machine-adopt.mjs keepMachine)
		this.saveSoon();
		return cur;
	}
	saveSoon() {
		if (this.timer) return;
		this.timer = setTimeout(() => { this.timer = null; this.flush(true); }, 250);
	}
	// a failed write (disk full, I/O error) is logged and the data stays dirty: the next saveSoon retries. It used to throw out of
	// the timer and take the whole server down. A direct call (shutdown) never throws either.
	flush(quiet) {
		if (this.readOnly) return false; // meta.json could not be read at start: it is left as it is (loadStateSync)
		try { writeJsonAtomic(this.file, this.data); this.failed = false; return true; } catch (e) {
			if (!this.failed) console.error(`[store] could not write ${this.file}, will retry:`, e.message);
			this.failed = true;
			if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.flush(true); }, 5000); this.timer.unref?.(); }
			return false;
		}
	}
}
