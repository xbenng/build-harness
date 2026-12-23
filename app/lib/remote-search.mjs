// Searching the chats of a paired machine (issue #31): word and meaning search (lib/search.mjs) read whole transcripts, and a machine's
// are on the machine. So build keeps a full copy of each listed one in the machine's transcript cache (TranscriptCache in
// lib/remote-machine.mjs, the same copies an opened chat reads), fetched in the background, newest first, one at a time, only what
// changed, within a size limit: a transcript over FILE_MAX is left out, and copies stop at MACHINE_SEARCH_MB per machine (default 1024;
// 0 = no copies, so a machine's chats are found by title only, as before). The copies stay when the machine goes offline, so its chats
// are still found by what was said in them.
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { machineSearchBytes } from './config.mjs';

export const FILE_MAX = 64 << 20, WARM_EVERY_MS = 60_000;

export class SearchCopies {
	// cache: the machine's TranscriptCache (pull(id), local(rel), root)
	constructor(cache, { fileMax = FILE_MAX, totalMax = machineSearchBytes(), everyMs = WARM_EVERY_MS, now = Date.now } = {}) {
		Object.assign(this, { cache, fileMax, totalMax, everyMs, now }); this.warming = null; this.lastWarm = -Infinity; this.map = null;
	}
	// id -> the full copy here, read from the cache folder (so it also answers after a restart while the machine is offline); a few seconds old at most
	async copies() {
		if (this.map && this.now() - this.map.at < 5000) return this.map.files;
		const files = new Map(), root = path.join(this.cache.root, 'projects');
		const dirs = (await fsp.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory());
		for (const d of dirs) for (const n of await fsp.readdir(path.join(root, d.name)).catch(() => [])) if (n.endsWith('.jsonl')) files.set(n.slice(0, -6), path.join(root, d.name, n));
		this.map = { at: this.now(), files }; return files;
	}
	async file(id) { return (await this.copies()).get(id) || null; }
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
				const have = await fsp.stat(this.cache.local(f.rel)).then((st) => st.size, () => -1);
				if (have === f.size) continue;
				try { await this.cache.pull(f.id, { max: this.fileMax }); } catch (e) { if (e?.code === 'ETOOBIG' || e?.code === 'EMACHINEANSWER') continue; break; } // bigger than listed, or a bad answer: skip it; the machine went away: try again next time
				this.map = null;
			}
		})().finally(() => { this.warming = null; });
	}
}
