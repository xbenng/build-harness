// agent/install.sh on a Mac (stand-ins for uname, launchctl and curl): always the agent's own Node, an existing install moved over with its
// pairing kept, safe to run from the install itself and from a process that ends with the old agent; on Linux a new enough node on PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
const run = promisify(execFile), ROOT = path.join(import.meta.dirname, '..', '..'), skip = process.platform === 'win32' && 'a bash script';
const until = async (f, ms = 15_000) => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };
const read = (f) => fsp.readFile(f, 'utf8').catch(() => '');

async function rig({ mac = true, own = true } = {}) {
	const home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-install-'))), bin = path.join(home, 'stubs'), prefix = path.join(home, '.local/share/build-agent'), src = path.join(home, 'bundle'), log = path.join(home, 'launchctl.log');
	const put = async (f, text, mode = 0o755) => { await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, text, { mode }); };
	for (const f of (await read(path.join(ROOT, 'agent/FILES'))).split(/\r?\n/).filter((l) => l && !l.startsWith('#'))) { await fsp.mkdir(path.dirname(path.join(src, f)), { recursive: true }); await fsp.copyFile(path.join(ROOT, f), path.join(src, f)); }
	if (mac) await put(path.join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin arm64 ;; esac\n');
	// bootout ends whoever runs the old agent (KILL_PID), as launchd does; bootstrap is refused twice, as while the old one is put away
	await put(path.join(bin, 'launchctl'), `#!/bin/sh\necho "$@" >> '${log}'\ncase "$1" in bootout) [ -n "$KILL_PID" ] && kill -9 -"$KILL_PID"; exit 0 ;; bootstrap) [ "$(grep -c bootstrap '${log}')" -gt 2 ] ;; esac\n`);
	await put(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`); // "a node on PATH", Homebrew's say
	const mine = path.join(prefix, 'node/bin/node');
	if (own) { await fsp.mkdir(path.dirname(mine), { recursive: true }); await fsp.symlink(process.execPath, mine); }
	const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, USER: 'lab' }, plist = path.join(home, 'Library/LaunchAgents/dev.build.agent.plist');
	return { home, bin, prefix, src, log, put, mine, env, plist, sh: (from = src, args = [], more = {}) => run('bash', [path.join(from, 'agent/install.sh'), ...args], { env: { ...env, ...more } }), done: () => fsp.rm(home, { recursive: true, force: true }) };
}

test('a Mac: the agent\'s own Node, not the one on PATH; run again from the install itself it moves an older one over and keeps the pairing', { skip }, async () => {
	const r = await rig();
	try {
		const state = path.join(r.home, 'Library/Application Support/build-agent/state.json'); await r.put(state, '{"cert":"kept"}', 0o600);
		await r.put(r.plist, '<string>/opt/homebrew/bin/node</string>', 0o644);
		const { stdout } = await r.sh(); const p = await read(r.plist);
		assert.ok(p.includes(`<array><string>${r.mine}</string>`), p); assert.ok(!p.includes('homebrew')); assert.ok((await read(path.join(r.home, '.local/bin/build-agent'))).includes(r.mine));
		assert.match(stdout, /Full Disk Access/); assert.ok(stdout.includes(r.mine)); assert.match(stdout, /Don't Allow/); assert.match(stdout, /Mail and Messages included/);
		const calls = (await read(r.log)).trim().split('\n').map((l) => l.split(' ')[0]); assert.deepEqual(calls, ['bootout', 'bootstrap', 'bootstrap', 'bootstrap'], 'tried until launchd takes it');
		await r.sh(path.join(r.prefix, 'app')); // its own copy
		assert.ok(await read(path.join(r.prefix, 'app/agent/build-agent.mjs')), 'its files are still there'); assert.equal(await read(state), '{"cert":"kept"}');
	} finally { await r.done(); }
});

// 2026-12-22: tools/ joined agent/FILES (#86) but not the installers' copy, so a fresh install could not read its own bundle id and
// Settings → Machines called it "an agent too old to update itself"
test('a fresh install has every file agent/FILES lists, so it reports the same bundle id as its server', { skip }, async () => {
	const { readBundle } = await import('../../agent/bundle-id.mjs');
	const r = await rig();
	try {
		await r.sh();
		const mine = await readBundle(path.join(r.prefix, 'app')).catch((e) => e), want = await readBundle(ROOT);
		assert.ok(mine && !(mine instanceof Error), `the install reads its bundle: ${mine?.message || mine}`); assert.equal(mine.id, want.id);
	} finally { await r.done(); }
});
test('install.ps1 copies every folder agent/FILES names, like install.sh', async () => {
	const dirs = [...new Set((await read(path.join(ROOT, 'agent/FILES'))).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split('/')[0]))];
	const ps = /foreach \(\$d in ([^)]*)\)/.exec(await read(path.join(ROOT, 'agent/install.ps1')))?.[1] || '', sh = /for d in ([^;]*);/.exec(await read(path.join(ROOT, 'agent/install.sh')))?.[1] || '';
	for (const d of dirs) { assert.ok(ps.includes(`'${d}'`), `install.ps1 copies ${d}/`); assert.ok(sh.split(/\s+/).includes(d), `install.sh copies ${d}/`); }
});
test('a Mac: run from a chat there, the new agent starts although the old one takes the installer down with it', { skip }, async () => {
	const r = await rig();
	try {
		const sh = spawn('bash', ['-c', `KILL_PID=$$ exec bash '${path.join(r.src, 'agent/install.sh')}'`], { env: r.env, detached: true, stdio: 'ignore' }), gone = new Promise((res) => sh.once('exit', (_c, sig) => res(sig)));
		assert.equal(await gone, 'SIGKILL'); await until(async () => (await read(r.log)).split('bootstrap').length - 1 >= 3); await until(async () => fsp.access(path.join(r.prefix, '.restarted')).then(() => true, () => false));
	} finally { await r.done(); }
});
test('a Mac with no Node of its own: nodejs.org\'s build is fetched and checked, whatever is on PATH; a wrong checksum stops it', { skip }, async () => {
	const r = await rig({ own: false });
	try {
		const name = 'node-v24.9.0-darwin-arm64', dir = path.join(r.home, 'dl'); await r.put(path.join(dir, name, 'bin/node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
		await run('tar', ['-czf', path.join(dir, `${name}.tar.gz`), '-C', dir, name]); const sum = createHash('sha256').update(await fsp.readFile(path.join(dir, `${name}.tar.gz`))).digest('hex');
		await r.put(path.join(r.bin, 'curl'), `#!/bin/sh\ncp '${dir}'/"$(basename "$2")" "$4"\n`);
		await r.put(path.join(dir, 'SHASUMS256.txt'), `${'0'.repeat(64)}  ${name}.tar.gz\n`, 0o644);
		await assert.rejects(r.sh(), /does not match nodejs.org's checksum/); assert.equal(await read(r.plist), '');
		await r.put(path.join(dir, 'SHASUMS256.txt'), `${sum}  ${name}.tar.gz\n`, 0o644);
		await r.sh(); assert.ok((await read(r.plist)).includes(`<array><string>${r.mine}</string>`));
	} finally { await r.done(); }
});
test('Linux: a new enough node on PATH is used, as before', { skip: skip || (process.platform !== 'linux' && 'Linux only') }, async () => {
	const r = await rig({ mac: false });
	try {
		const { stdout } = await r.sh(r.src, ['--no-service']); assert.ok(stdout.includes(`Node: ${path.join(r.bin, 'node')} `), stdout); assert.doesNotMatch(stdout, /Full Disk Access/);
	} finally { await r.done(); }
});
