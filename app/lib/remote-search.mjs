// Searching the chats of a paired machine (issue #31): word and meaning search (lib/search.mjs) read whole transcripts, and a machine's
// are on the machine. So build keeps a full copy of each listed one in the machine's transcript cache (TranscriptCache in
// lib/remote-machine.mjs, the same copies an opened chat reads), fetched in the background, newest first, one at a time, only what
// changed, within a size limit: a transcript over FILE_MAX is left out, and copies stop at MACHINE_SEARCH_MB per machine (default 1024;
// 0 = no copies, so a machine's chats are found by title only, as before). The copies stay when the machine goes offline, so its chats
// are still found by what was said in them.
import fs from 'node:fs';
import path from 'node:path';

export const FILE_MAX = 64 << 20, WARM_EVERY_MS = 60_000;
export const totalMax = (env = process.env) => { const n = env.MACHINE_SEARCH_MB === undefined || env.MACHINE_SEARCH_MB === '' ? NaN : Number(env.MACHINE_SEARCH_MB); return (Number.isFinite(n) && n >= 0 ? n : 1024) * (1 << 20); };

export class SearchCopies {
	// cache: the machine's TranscriptCache (pull(id), local(rel), root)
	constructor(cache, { fileMax = FILE_MAX, totalMax = totalMax(), everyMs = WARM_EVERY_MS, now = Date.now } = {}) {
		Object.assign(this, { cache, fileMax, totalMax, everyMs, now }); this.warming = null; this.lastWarm = 0; this.map = null;
	}
	// id -> the full copy here, read from the cache folder (so it also answers after a restart while the machine is offline); a few seconds old at most
	copies() {
		if (this.map && this.now() - this.map.at < 5000) return this.map.files;
		const files = new Map(), root = path.join(this.cache.root, 'projects');
		let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch {}
		for (const d of dirs) { let names = []; try { names = fs.readdirSync(path.join(root, d.name)); } catch {} for (const n of names) if (n.endsWith('.jsonl')) files.set(n.slice(0, -6), path.join(root, d.name, n)); }
		this.map = { at: this.now(), files }; return files;
	}
	file(id) { return this.copies().get(id) || null; }
	// listed: the machine's transcripts [{ id, rel, size }], newest first (sessions.files). Runs at most once a minute and one at a time.
	warm(listed, { force = false } = {}) {
		if (!this.totalMax) return Promise.resolve();
		if (this.warming || (!force && this.now() - this.lastWarm < this.everyMs)) return this.warming || Promise.resolve();
		this.lastWarm = this.now();
		return this.warming = (async () => {
			let total = 0;
			for (const f of listed || []) {
				if (!(f.size > 0) || f.size > this.fileMax) continue;
				if (total + f.size > this.totalMax) break;
				total += f.size;
				const have = fs.statSync(this.cache.local(f.rel), { throwIfNoEntry: false })?.size;
				if (have === f.size) continue;
				try { await this.cache.pull(f.id); } catch { break; } // the machine went away: try again next time
				this.map = null;
			}
		})().finally(() => { this.warming = null; });
	}
}
