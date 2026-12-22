// Secret forms for a chat on this machine (issue #40): the card and its value come from the server over the encrypted link; the
// path is judged against THIS machine's home and real paths with the server's own rules (app/lib/secret-file.mjs) and the file
// is written here, mode 0600. Errors carry code HTTP<status> (the server maps it back) and never quote a value.
//   secret.check {path, cwd} -> {path, exists, size}      secret.write {path, body, replace} -> {path, replaced}
//   secret.remove {path}  (a field a failed multi-field save had just made)      secret.real {path, cwd} -> {abs, real}
import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { checkFile, writeSecret, realAsync, deniedOf, SecretError } from '../app/lib/secret-file.mjs';

const MAX_BODY = 64 * 1024 + 2; // the server's MAX_SECRET plus a final newline
export function secretOps({ env = process.env, home = os.homedir(), dataDir = null } = {}) {
	const places = async () => {
		const pd = env.PROJECTS_DIR || path.join(home, 'projects');
		const list = (env.SECRET_ROOTS ? env.SECRET_ROOTS.split(path.delimiter) : [home, pd]).filter(Boolean);
		const h = await realAsync(home);
		return { roots: await Promise.all(list.map((p) => realAsync(path.resolve(p)))),
			denied: deniedOf({ h, pd: await realAsync(path.resolve(pd)), names: await fsp.readdir(h).catch(() => []), dataDir: dataDir ? await realAsync(path.resolve(dataDir)) : null }) };
	};
	const wrap = (fn) => async (p = {}) => { try { return await fn(p || {}); } catch (e) { if (e?.status) e.code = `HTTP${e.status}`; throw e; } };
	const folder = (cwd) => (typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : home);
	const check = (p, cwd) => places().then((o) => checkFile(p, { cwd: folder(cwd), home, ...o }));
	// a path the server already checked: it must still lead to itself (a symlink swapped in meanwhile is refused)
	const same = async (p) => { const t = await check(p, home); if (t.path !== p) throw new SecretError(`${p} now leads somewhere else (${t.path}); nothing was written`, 409); return t; };
	return {
		check: wrap(({ path: p, cwd }) => check(p, cwd)),
		write: wrap(async ({ path: p, body, replace }) => {
			if (typeof body !== 'string' || !body || body.length > MAX_BODY) throw new SecretError('bad secret body');
			await same(p);
			return writeSecret(p, body, { replace: replace === true });
		}),
		remove: wrap(async ({ path: p }) => { const t = await same(p); if (t.exists) await fsp.unlink(t.path); return { ok: true }; }),
		real: wrap(async ({ path: p, cwd }) => {
			const s = String(p || ''), abs = path.resolve(folder(cwd), s.startsWith('~/') || s.startsWith('~\\') ? path.join(home, s.slice(2)) : s);
			return { abs, real: await fsp.realpath(abs).catch(() => null) };
		})
	};
}
