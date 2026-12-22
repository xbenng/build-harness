// Which Claude Code this machine runs, and updating it (issue #42). build's own chats use the claude its Agent SDK bundles; a machine
// runs whatever is installed (claude-proc.mjs findClaude), which may be older than build expects, and then chats can fail to start.
// The server compares (app/lib/claude-version.mjs) and shows it in Settings → Machines with an Update button, which runs Claude Code's
// own `claude update` here. A running chat keeps its process; the next one starts the new claude.
//   claude.version -> {path, version}        claude.update -> {ok, code, out, version}
// Installed by Homebrew (issue #91): `claude update` changes nothing and names `brew upgrade <cask>`; that is run instead, with the brew
// beside that claude, else Homebrew's usual places.
import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

const versionOf = (out) => (/\d+\.\d+\.\d+/.exec(String(out || '')) || [null])[0];
const run = (bin, args, timeout, env) => new Promise((resolve) => execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 4 << 20, ...(env ? { env } : {}) }, (e, so, se) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: `${so || ''}${se || ''}`, err: e && typeof e.code !== 'number' ? e.message : '' })));
let updating = null;
export function claudeUpdate(claudeBin) {
	const version = async () => { const bin = await claudeBin; if (!bin) return { path: null, version: null }; const r = await run(bin, ['--version'], 20_000); return { path: bin, version: r.code ? null : versionOf(r.out) }; };
	const update = () => (updating ||= (async () => {
		const bin = await claudeBin; if (!bin) throw new Error('Claude Code is not installed on this machine');
		let r = await run(bin, ['update'], 10 * 60_000);
		const cask = /managed by Homebrew/i.test(r.out) && (/brew upgrade ([a-z0-9][a-z0-9@._+-]{0,63})\s*$/m.exec(r.out) || [])[1];
		if (cask) r = await brewUpgrade(bin, cask);
		return { ok: r.code === 0, code: r.code, out: (r.err || r.out).trim().slice(-4000), version: (await version()).version };
	})().finally(() => { updating = null; }));
	return { version, update };
}

const BREWS = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew', '/home/linuxbrew/.linuxbrew/bin/brew'];
async function brewUpgrade(bin, cask) {
	const brew = await [path.join(path.dirname(bin), 'brew'), ...BREWS].reduce((p, f) => p.then((got) => got || fsp.access(f).then(() => f, () => null)), Promise.resolve(null));
	if (!brew) return { code: 1, out: `Homebrew manages Claude Code here, and brew was not found to run brew upgrade ${cask}.`, err: '' };
	// launchd and systemd give the agent a short PATH; brew needs its own folder on it
	const r = await run(brew, ['upgrade', cask], 10 * 60_000, { ...process.env, PATH: [path.dirname(brew), process.env.PATH].filter(Boolean).join(path.delimiter) });
	return { ...r, out: `brew upgrade ${cask}\n${r.out}` };
}
