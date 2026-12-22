// The agent's files and their fingerprint (docs/dev/remote-machines.md, "Updating agents"). agent/FILES lists them, relative to the
// folder that holds agent/, app/ and runner/ (the repository on build's side, the install's app/ folder on a machine). The same id on
// both sides = the agent runs exactly the code its build server has; otherwise build sends these files (agent.update).
import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

export const LIST = 'agent/FILES';
const safe = (rel) => typeof rel === 'string' && rel && !path.isAbsolute(rel) && !rel.split(/[\\/]/).includes('..') && !/^[A-Za-z]:/.test(rel);
export const parseList = (text) => String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && safe(l));
// files: [{ path, data: Buffer }] in list order; the id hashes each path and its bytes, so a rename or an edit both change it
export function idOf(files) {
	const h = crypto.createHash('sha256');
	for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) { h.update(f.path); h.update('\0'); h.update(f.data); h.update('\0'); }
	return h.digest('hex').slice(0, 32);
}
// the bundle under `root`: { id, files } (null when the list is missing: an install or image without it)
export async function readBundle(root) {
	const list = await fsp.readFile(path.join(root, LIST), 'utf8').catch(() => null);
	if (list == null) return null;
	const files = [];
	for (const rel of parseList(list)) files.push({ path: rel, data: await fsp.readFile(path.join(root, rel)) });
	return { id: idOf(files), files };
}
// writes files ([{ path, data: Buffer }]) as the new contents of `root`, keeping the old one beside it until the new one is in place.
// Only paths the new list names, never outside root. The caller restarts the agent afterwards.
export const EXEC = /\.sh$|^tools\/build-progress$/; // run directly: the installers and build-progress (agent/progress.mjs)
export async function replaceBundle(root, files) {
	const listFile = files.find((f) => f.path === LIST); if (!listFile) throw new Error('the update has no file list');
	const allowed = new Set(parseList(listFile.data.toString('utf8')));
	if (files.some((f) => !allowed.has(f.path))) throw new Error('the update names a file outside its list');
	const next = `${root}.new`, old = `${root}.old`;
	await fsp.rm(next, { recursive: true, force: true });
	for (const f of files) { const p = path.join(next, f.path); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p, f.data, { mode: EXEC.test(f.path) ? 0o755 : 0o644 }); }
	await fsp.rm(old, { recursive: true, force: true });
	await fsp.rename(root, old);
	try { await fsp.rename(next, root); } catch (e) { await fsp.rename(old, root).catch(() => {}); throw e; }
	await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
}
