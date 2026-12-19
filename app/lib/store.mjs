// Tiny JSON store for the little that the SDK's own session files do not hold:
// which sessions were started from build, pins, archive flags, what Sean has seen,
// and the model/mode to use the next time a session wakes. The conversation
// itself is never stored here; ~/.claude/projects/*.jsonl is the source of truth.

import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

// A state file that is missing gives the fallback; one that is unreadable or not JSON is set aside as <name>.corrupt-<time>
// (never silently overwritten, never a boot crash) and the fallback is used (architecture review, 2026-11-25).
export function readJson(file, fallback) {
	let text;
	try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') console.error(`[store] cannot read ${file}:`, e.message); return fallback; }
	try { return JSON.parse(text); } catch (e) {
		const keep = `${file}.corrupt-${Date.now()}`;
		try { renameSync(file, keep); console.error(`[store] ${file} is not valid JSON (${e.message}); kept as ${keep}`); } catch (e2) { console.error(`[store] ${file} is not valid JSON and could not be set aside:`, e2.message); }
		return fallback;
	}
}
// tmp file next to it, then rename; the tmp file is removed when the write fails (throws)
export function writeJsonAtomic(file, data, mode = 0o644) {
	const tmp = `${file}.${process.pid}.tmp`;
	try { writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 1), { mode }); renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}

export class Store {
	constructor(file) {
		this.file = file;
		mkdirSync(path.dirname(file), { recursive: true });
		this.data = readJson(file, {});
		if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) this.data = {};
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
		try { writeJsonAtomic(this.file, this.data); this.failed = false; return true; } catch (e) {
			if (!this.failed) console.error(`[store] could not write ${this.file}, will retry:`, e.message);
			this.failed = true;
			if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.flush(true); }, 5000); this.timer.unref?.(); }
			return false;
		}
	}
}
