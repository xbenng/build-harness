// What a paired machine answers is checked before this server uses it on its own disk (docs/dev/remote-machines.md, "Security
// model"): a machine may misbehave or be taken over, and the transcript paths, sizes and times it reports become paths, file sizes and
// times here (lib/remote-machine.mjs: the transcript cache and the chat list's copies of transcript ends). Anything that fails is not used.
//   parseRel(rel, id)   the agent's own rule for a transcript path (agent/handlers.mjs REL): an optional @<profile key>/, one folder name
//                       (letters, digits, - _ and inner dots), a session id .jsonl; with id, it must be that session's
//   relPath(root, ...)  where such a path goes under root/projects/, checked to stay there
//   size(n), time(n)    a size (whole bytes, 0..SIZE_MAX) or a time (ms, 0..year 3000, whole ms), else null
//   safeDir / openNew / plainSize   the cache's own file operations, never through a link: a link where a copy or its folder would be
//                       is not followed (a copy is replaced, a folder refused)
import path from 'node:path';
import { constants, promises as fsp } from 'node:fs';

// (stricter on two points: a profile key is lower case, as profileKey makes it, and a folder name is letters, digits, - _ and dots not at
// its end, which is all Claude Code's project folder names are made of: no drive letters, colons or trailing dots on a Windows server)
const REL = /^(?:@([a-z0-9][a-z0-9-]{0,39})\/)?([A-Za-z0-9_.-]{0,254}[A-Za-z0-9_-])\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$/;
export const SIZE_MAX = 8 * 2 ** 30; // a transcript as big as this is already far past anything a chat writes
export const COPY_MAX = 2 ** 30; // a transcript fetched whole into memory for a copy here (TranscriptCache.pull): 1 GiB at most
const TIME_MAX = Date.UTC(3000, 0, 1);
const NOFOLLOW = constants.O_NOFOLLOW || 0; // not on Windows: there plainSize() has removed a link first
const bad = (message) => Object.assign(new Error(message), { status: 502, code: 'EMACHINEANSWER' });

export function parseRel(rel, id = null) {
	const m = typeof rel === 'string' ? REL.exec(rel) : null;
	if (!m || m[2] === '.' || m[2] === '..') return null;
	if (id != null && m[3] !== String(id)) return null;
	return { key: m[1] || '', folder: m[2], id: m[3] };
}
// one folder for all Claude folders there (the @key is dropped): session ids are unique
export function relPath(root, rel, id = null) {
	const r = parseRel(rel, id); if (!r) return null;
	const base = path.join(root, 'projects'), p = path.join(base, r.folder, `${r.id}.jsonl`);
	return path.relative(base, p) === path.join(r.folder, `${r.id}.jsonl`) ? p : null;
}
export const size = (n) => (Number.isSafeInteger(n) && n >= 0 && n <= SIZE_MAX ? n : null);
export const time = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= TIME_MAX ? Math.floor(n) : null);

// a transcript as the machine reported it ({ rel, size, mtimeMs }), checked; id: the session asked for. null: not usable
export function transcriptAnswer(root, f, id = null) {
	const file = f && typeof f === 'object' ? relPath(root, f.rel, id) : null;
	const n = file ? size(f.size) : null, t = file ? time(f.mtimeMs ?? 0) : null;
	return file && n != null && t != null ? { rel: f.rel, id: parseRel(f.rel).id, size: n, mtimeMs: t, file } : null;
}

// the folder a copy goes in, made, and really under root (no link on the way out of it)
export async function safeDir(root, file) {
	const dir = path.dirname(file);
	await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
	const [r, d] = await Promise.all([fsp.realpath(root), fsp.realpath(dir)]);
	if (path.relative(r, d) !== path.relative(root, dir)) throw bad(`a folder in the machine's transcript cache is a link (${dir}): not used`);
	return dir;
}
// the size of the copy at file, or -1 when there is none; anything there that is not a plain file (a link) is removed first, never followed
export async function plainSize(file) {
	const st = await fsp.lstat(file).catch(() => null);
	if (!st) return -1;
	if (st.isFile()) return st.size;
	await fsp.rm(file, { force: true }).catch(() => {});
	return -1;
}
// a file opened for writing, created or emptied, never through a link at it
export async function openNew(root, file) {
	await safeDir(root, file);
	await plainSize(file);
	return fsp.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, 0o600);
}
// a copy opened for reading or appending (flags: 'r' or 'a'), never through a link
export async function openCopy(file, flags) {
	return fsp.open(file, (flags === 'a' ? constants.O_WRONLY | constants.O_APPEND : constants.O_RDONLY) | NOFOLLOW);
}
