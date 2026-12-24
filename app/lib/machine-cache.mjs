// Paired machines' cache folders (<MESH_DIR>/cache/<id>: transcript copies, the chat list's ends, kept rows and projects; audit DMST-5,
// 2026-12-23): a removed machine's folder goes, folders of machines no longer paired go at start, and the cache folder is tagged so
// backups leave it out. The size trim of the copies is TranscriptCache.trim (lib/remote-machine.mjs, issues #47 and #111).
import { promises as fsp } from 'node:fs';
import path from 'node:path';

// A removed machine (Machines 'removed'): its folder goes once the fetches and saves already under way have settled (its link is
// closed, so they end at once) and its kept rows are stopped, so none writes into it again. `also`: other writes into that folder to
// wait for (MachineProjects.forget). Only a machine's own folder, never above it -> whether one was removed
export async function forgetMachine(remotes, id, also = []) {
	const m = remotes.byId.get(id); remotes.byId.delete(id);
	if (m) await Promise.allSettled([m.copies.warming, m.keptRows.stop(), ...[...m.cache.pulls.values()].map((x) => x.p), ...(m.cache.holds?.values() || [])]);
	await Promise.allSettled(also);
	const root = path.resolve(remotes.cacheRoot), dir = path.resolve(root, String(id)); // resolved: MESH_DIR may be relative
	if (!id || path.dirname(dir) !== root || path.basename(dir).startsWith('.')) return false;
	await fsp.rm(dir, { recursive: true, force: true });
	return true;
}

// At start: folders of machines no longer paired (removed before their folder was deleted on removal, or while build was down) -> their ids
export async function sweepMachines(remotes, paired) {
	const gone = [];
	for (const d of await fsp.readdir(remotes.cacheRoot, { withFileTypes: true }).catch(() => [])) if (d.isDirectory() && !paired.has(d.name) && await forgetMachine(remotes, d.name)) gone.push(d.name);
	return gone;
}

// CACHEDIR.TAG (https://bford.info/cachedir/): backup tools that honour it (borg --exclude-caches, build-offsite-borg) leave the folder out
const CACHE_TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# Paired machines\' copies (transcripts, chat lists, projects): build fetches them again.\n';
export async function tagCache(dir) {
	try { await fsp.mkdir(dir, { recursive: true, mode: 0o700 }); await fsp.writeFile(path.join(dir, 'CACHEDIR.TAG'), CACHE_TAG, { flag: 'wx', mode: 0o600 }); } catch (e) { if (e?.code !== 'EEXIST') console.error('[machines] could not tag the cache folder:', e?.message || e); }
}
