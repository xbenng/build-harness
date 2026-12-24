// What build last knew about a paired machine, kept on disk (issue #34): its chat list rows (lib/remote-machine.mjs) and its projects
// (lib/machine-projects.mjs) were only in memory, so after a restart of build while a machine was offline its chats and projects
// were gone until it came back. One small JSON file each, in the machine's cache folder, written only when it changed.
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export class Kept {
	constructor(file) { this.file = file; this.last = null; this.writing = Promise.resolve(); }
	async load() {
		try { const text = await fsp.readFile(this.file, 'utf8'); this.last = text; return JSON.parse(text); } catch { return null; }
	}
	// written one after another, each through a temporary file (a crash leaves the old one whole); unchanged = not written
	stop() { this.off = true; return this.writing; } // the machine was removed: nothing more is written (its folder is being deleted)
	save(value) {
		if (this.off) return this.writing;
		const text = JSON.stringify(value);
		if (text === this.last) return this.writing;
		this.last = text;
		return this.writing = this.writing.then(async () => {
			const tmp = `${this.file}.${process.pid}.tmp`;
			await fsp.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
			await fsp.writeFile(tmp, text, { mode: 0o600 }); await fsp.rename(tmp, this.file);
		}).catch((e) => console.error('[machines] could not keep', this.file, e?.message || e));
	}
}
