// Progress bars for chats on this machine (issue #44). On the server, build-progress appends JSON lines to $BUILD_PROGRESS and build
// reads them twice a second; here the agent gives each claude process its own file (<agent dir>/progress/<session>.jsonl, emptied at
// its start) and puts the bundle's tools/ (build-progress, build_progress.py) on its PATH, and the server reads what was appended with
// progress.read (app/lib/remote-progress.mjs). The bars look the same as for a chat on the server.
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { fileURLToPath } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 256 << 10; // as the server's own reader: at most the last 256 KB of what was appended
export const TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools');
export const progressFile = (dir, session) => (UUID.test(String(session || '')) ? path.join(dir, `${session}.jsonl`) : null);

// before a claude process starts: its env points at a fresh file, and build-progress is on its PATH
export async function progressEnv(env, dir, session) {
	const f = progressFile(dir, session); if (!f) return env;
	try { await fsp.mkdir(dir, { recursive: true, mode: 0o700 }); await fsp.writeFile(f, '', { mode: 0o600 }); } catch { return env; }
	env.BUILD_PROGRESS = f;
	await fsp.chmod(path.join(TOOLS_DIR, 'build-progress'), 0o755).catch(() => {}); // an update written by an older agent left it 0644
	const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
	if (!String(env[key] || '').split(path.delimiter).includes(TOOLS_DIR)) env[key] = [TOOLS_DIR, env[key]].filter(Boolean).join(path.delimiter);
	return env;
}
// progress.read {session, off}: what was appended since `off` -> { size, from, data (base64) }; size 0 and no data when there is none
export async function readProgress(dir, { session, off = 0 } = {}) {
	const f = progressFile(dir, session); if (!f) throw Object.assign(new Error('not a session id'), { code: 'EBADID' });
	const fh = await fsp.open(f, 'r').catch(() => null); if (!fh) return { size: 0, from: 0, data: '' };
	try {
		const size = (await fh.stat()).size, o = Math.max(0, Number(off) || 0);
		if (size <= o) return { size, from: size, data: '' };
		const from = Math.max(o, size - CHUNK), buf = Buffer.alloc(size - from);
		await fh.read(buf, 0, buf.length, from);
		return { size, from, data: buf.toString('base64') };
	} finally { await fh.close(); }
}
