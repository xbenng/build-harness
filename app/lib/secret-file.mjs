// The file side of a secret form: where a value may be written (checkFile) and writing it (writeSecret). Nothing here reads
// build's settings or the environment, so the build agent bundles it (agent/FILES) and a form for a chat on a paired machine is
// checked and written on that machine (agent/secret.mjs), with the same rules as on the server (lib/secrets.mjs, issue #40).
import { promises as fsp, constants as FS } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export class SecretError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const inside = (p, root) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };

// realpath of the nearest existing ancestor, plus the part that does not exist yet
export async function realAsync(p) {
	for (let q = p, rest = ''; ; ) {
		try { return path.join(await fsp.realpath(q), rest); } catch {
			const up = path.dirname(q); if (up === q) return p;
			rest = path.join(path.basename(q), rest); q = up;
		}
	}
}

// Never written by a form, wherever the roots are: keys and logins, build's own state and install, things that run or are
// read at startup (systemd units, autostart, ~/.local/bin, Claude Code's settings and shared notes), and the projects folder's
// web-served pages (an artifacts site serves workspace/pages and workspace/artifacts). `h` and `pd` are real paths, `names`
// the home folder's entries (other profiles' config folders, ~/.claude-work), `dataDir` build's (or the agent's) own folder.
const IN_HOME = ['.ssh', '.gnupg', '.local/opt/build', '.local/bin', '.config/systemd', '.config/autostart', '.config/claude-shared', '.claude'];
export function deniedOf({ h, pd, names = [], dataDir = null }) {
	const list = IN_HOME.map((x) => path.join(h, x));
	for (const n of names) if (/^\.claude-/.test(n)) list.push(path.join(h, n));
	list.push(path.join(pd, 'pages'), path.join(pd, 'artifacts'));
	if (dataDir) list.push(dataDir);
	return list;
}

// Where a requested secret would be written, or why it may not be. `p` is absolute, ~/…, or relative to `cwd`; `roots` and
// `denied` are real paths; `real` resolves a path (sync or async). Answers { path (real parent + name), exists, size }.
export async function checkFile(p, { cwd, home, roots, denied, real = realAsync }) {
	const s = typeof p === 'string' ? p.trim() : '';
	if (!s) throw new SecretError('path: where to save the secret is required');
	if (/[\0\r\n]/.test(s)) throw new SecretError('path: no line breaks');
	if (s.endsWith('/') || (path.sep === '\\' && s.endsWith('\\'))) throw new SecretError('path: give a file name, not a folder');
	const abs = path.resolve(cwd || home, s === '~' ? home : (s.startsWith('~/') || (path.sep === '\\' && s.startsWith('~\\'))) ? path.join(home, s.slice(2)) : s);
	const name = path.basename(abs);
	if (!name || name === '.' || name === '..') throw new SecretError('path: give a file name');
	// the parent by its real path; the name itself is not followed (a symlink there is refused below)
	const dir = await real(path.dirname(abs)), target = path.join(dir, name);
	const rhome = await real(home);
	if (!roots.some((r) => inside(target, r))) throw new SecretError(`${target} is outside the folders a secret may go to (${roots.join(', ')})`, 403);
	if (dir === rhome) throw new SecretError(`${target} would sit straight in the home folder; put it in a folder such as ~/.config/<service>/`, 403);
	const hit = denied.find((x) => inside(target, x));
	if (hit) throw new SecretError(`${target} is inside ${hit}, where a secret form may not write`, 403);
	if (['.credentials.json', '.claude.json'].includes(name)) throw new SecretError(`${name} is Claude Code's own login file; a secret form may not write it`, 403);
	let st = null;
	try { st = await fsp.lstat(target); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new SecretError(`${target}: ${e.code || e.message}`); }
	if (st?.isSymbolicLink()) throw new SecretError(`${target} is a symbolic link; give the path of the file it points to`);
	if (st?.isDirectory()) throw new SecretError(`${target} is a folder; give a file name inside it`);
	if (st && !st.isFile()) throw new SecretError(`${target} is not a regular file`);
	return { path: target, exists: Boolean(st), size: st ? st.size : 0 };
}

// Write it: a fresh 0600 file (O_EXCL, O_NOFOLLOW) in the same folder, synced, then moved into place: rename() when replacing
// (it replaces the name, never follows it), link() when not (fails if something appeared there meanwhile). Missing folders
// are made 0700. Answers { path, replaced }.
export async function writeSecret(target, body, { replace = false, mkdir = true } = {}) {
	const dir = path.dirname(target);
	if (mkdir) await fsp.mkdir(dir, { recursive: true, mode: 0o700 }); // a RAM-only form passes false: a shredded folder must not come back
	// a temp file left by a write that was killed half-way (it may hold a value): gone before a new one is made. Only one older
	// than a minute, so a second form saving to the same name at the same moment keeps its own.
	const stale = new RegExp(`^\\.${path.basename(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.[0-9a-f]{12}\\.secret-tmp$`);
	for (const n of await fsp.readdir(dir).catch(() => [])) {
		if (!stale.test(n)) continue;
		const st = await fsp.lstat(path.join(dir, n)).catch(() => null);
		if (st?.isFile() && Date.now() - st.mtimeMs > 60_000) await fsp.unlink(path.join(dir, n)).catch(() => {});
	}
	const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.secret-tmp`);
	let fh = null, placed = false;
	try {
		fh = await fsp.open(tmp, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW ?? 0), 0o600);
		await fh.chmod(0o600); // whatever the umask
		await fh.writeFile(body, 'utf8');
		await fh.sync();
		await fh.close(); fh = null;
		let st = null;
		try { st = await fsp.lstat(target); } catch (e) { if (e.code !== 'ENOENT') throw e; }
		if (st && !replace) throw new SecretError(`${target} appeared meanwhile; nothing was written over it`, 409);
		if (st && !st.isFile()) throw new SecretError(`${target} is no longer a regular file; nothing was written`, 409);
		if (st) await fsp.rename(tmp, target);
		else {
			try { await fsp.link(tmp, target); } catch (e) {
				if (e.code === 'EEXIST') throw new SecretError(`${target} appeared meanwhile; nothing was written over it`, 409);
				if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(e.code)) throw e;
				await fsp.rename(tmp, target); // a filesystem without hard links: the lstat above is the check
			}
			await fsp.unlink(tmp).catch(() => {});
		}
		placed = true;
		try { const d = await fsp.open(dir, 'r'); await d.sync().catch(() => {}); await d.close(); } catch {}
		return { path: target, replaced: Boolean(st) };
	} finally {
		if (fh) await fh.close().catch(() => {});
		if (!placed) await fsp.unlink(tmp).catch(() => {});
	}
}
