// Local copies of files on other machines (a paired machine's agent, or an ssh host), for the previews that need a file on THIS
// disk: Word/Excel/PowerPoint through LibreOffice, PDF pages and the Outline through poppler, pictures shrunk to their box
// (Ben, 2026-12-19: "close the gaps"; docs/research/2026-12-18-remote-file-viewing.md). Read-only on the far side as before: the
// bytes are fetched with the same pipeBytes the raw answer uses.
//   - a copy is keyed by where it came from + its size + mtime there, so a changed file is a new copy and an old one is never served;
//   - one fetch per key at a time (a second ask waits for the first), written to a .part file and renamed once its size is right;
//   - files over maxFile are not copied (the caller falls back to the plain preview), and the folder is trimmed to maxBytes,
//     least recently used first. Nothing here runs at load or on a timer: the folder is read once, on the first copy.
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const REMOTE_COPY_MAX = 64 << 20;

export const IN_USE_MS = 5 * 60_000; // a copy handed out this recently may still be read (LibreOffice, poppler, vips): never trimmed
export function createRemoteCache({ dir, maxFile = REMOTE_COPY_MAX, maxBytes = 1 << 30, inUseMs = IN_USE_MS }) {
	const known = new Map(); // file name -> { size, used } (insertion order is not use order; trim sorts)
	const flights = new Map(); // key -> Promise<path>
	let loaded = null, total = 0;
	const load = () => (loaded ||= (async () => {
		await fs.mkdir(dir, { recursive: true, mode: 0o700 }); // copies of files from other machines: this user only
		for (const n of await fs.readdir(dir).catch(() => [])) {
			const f = path.join(dir, n);
			if (n.endsWith('.part')) { await fs.rm(f, { force: true }); continue; } // a fetch cut short by a restart
			const st = await fs.stat(f).catch(() => null); if (!st?.isFile()) continue;
			known.set(n, { size: st.size, used: st.atimeMs || st.mtimeMs }); total += st.size;
		}
	})());
	async function trim(keep) {
		if (total <= maxBytes) return;
		const busy = Date.now() - inUseMs;
		for (const [n, e] of [...known].sort((a, b) => a[1].used - b[1].used)) {
			if (total <= maxBytes) break;
			if (n === keep || e.used > busy) continue; // in use (or just handed out): over the limit for a while rather than pulled from under a reader
			known.delete(n); total -= e.size;
			await fs.rm(path.join(dir, n), { force: true });
		}
	}
	// where: a stable name for the file's place ("machine:<id>:<path>", "ssh:<host>:<path>"); ext keeps the extension LibreOffice and
	// the picture code go by; fetch(writable) writes bytes [0, size) into it and resolves when done. → the copy's path, or null when too big.
	async function copy({ where, size, mtime, ext = '' }, fetch) {
		if (!(size >= 0) || size > maxFile) return null;
		const key = createHash('sha1').update(`${where}\0${size}\0${Math.floor(mtime || 0)}`).digest('hex').slice(0, 24);
		const name = `${key}${ext ? '.' + String(ext).replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() : ''}`;
		if (flights.has(name)) return flights.get(name);
		const run = (async () => {
			await load();
			const f = path.join(dir, name);
			const hit = known.get(name);
			if (hit && hit.size === size) { hit.used = Date.now(); return f; }
			const part = `${f}.${process.pid}.${Date.now().toString(36)}.part`;
			// opened before the fetch starts: a stream's own open is async, so a fetch that failed at once could create the .part after its rm
			const ws = (await fs.open(part, 'w', 0o600)).createWriteStream();
			const closed = new Promise((resolve, reject) => { ws.once('close', resolve); ws.once('error', reject); });
			closed.catch(() => {}); // a write error (disk full) while fetching is reported by the await below, never as an unhandled rejection
			try {
				await fetch(ws);
				if (!ws.writableEnded) ws.end();
				await closed;
				const got = (await fs.stat(part)).size;
				if (got !== size) throw Object.assign(new Error(`the copy came out at ${got} of ${size} bytes`), { status: 502 });
				await fs.rename(part, f);
			} catch (e) { // wait for the close, then remove what was written
				if (!ws.closed) { const shut = new Promise((r) => ws.once('close', r)); ws.destroy(); await shut; }
				await fs.rm(part, { force: true }); throw e;
			}
			if (hit) total -= hit.size;
			known.set(name, { size, used: Date.now() }); total += size;
			await trim(name);
			return f;
		})();
		flights.set(name, run);
		try { return await run; } finally { flights.delete(name); }
	}
	return { copy, dir, maxFile };
}
