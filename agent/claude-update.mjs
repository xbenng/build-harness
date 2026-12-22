// Which Claude Code this machine runs, and updating it (issue #42). build's own chats use the claude its Agent SDK bundles; a machine
// runs whatever is installed (claude-proc.mjs findClaude), which may be older than build expects, and then chats can fail to start.
// The server compares (app/lib/claude-version.mjs) and shows it in Settings → Machines with an Update button, which runs Claude Code's
// own `claude update` here. A running chat keeps its process; the next one starts the new claude.
//   claude.version -> {path, version}        claude.update -> {ok, code, out, version}
import { execFile } from 'node:child_process';

const versionOf = (out) => (/\d+\.\d+\.\d+/.exec(String(out || '')) || [null])[0];
const run = (bin, args, timeout) => new Promise((resolve) => execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (e, so, se) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: `${so || ''}${se || ''}`, err: e && typeof e.code !== 'number' ? e.message : '' })));
let updating = null;
export function claudeUpdate(claudeBin) {
	const version = async () => { const bin = await claudeBin; if (!bin) return { path: null, version: null }; const r = await run(bin, ['--version'], 20_000); return { path: bin, version: r.code ? null : versionOf(r.out) }; };
	const update = () => (updating ||= (async () => {
		const bin = await claudeBin; if (!bin) throw new Error('Claude Code is not installed on this machine');
		const r = await run(bin, ['update'], 10 * 60_000);
		return { ok: r.code === 0, code: r.code, out: (r.err || r.out).trim().slice(-4000), version: (await version()).version };
	})().finally(() => { updating = null; }));
	return { version, update };
}
