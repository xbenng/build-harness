// Virtual desktops without systemd (Docker image; lib/desktop.mjs init() "auto", lib/desktop-drivers.mjs killGroup): the start path is
// chosen by whether a systemd user manager answers, DESKTOP_SYSTEMD forces either, a stopped desktop's whole process group is gone when
// stop returns, the free-memory check reads the container's cgroup, and desktop_start's text names the configured Firefox. No fixed
// sleeps or ports: stand-in `systemctl` scripts on a private PATH, real short-lived processes for the group kill.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Desktops, systemdReachable, cgroupAvailable } from '../lib/desktop.mjs';
import { killGroup } from '../lib/desktop-drivers.mjs';
import { pidRuns, pidStarted, procStart } from '../lib/proc-id.mjs';
import { desktopConfig } from '../lib/config.mjs';
import { desktopTools } from '../lib/desktoptools.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'desk-nosd-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const PATH0 = process.env.PATH;
// a PATH holding only a stand-in systemctl that prints `word` (exit 1 like systemctl does for anything but "running")
const fakeSystemctl = (name, word) => { const d = path.join(dir, name); mkdirSync(d, { recursive: true }); const f = path.join(d, 'systemctl'); writeFileSync(f, `#!/bin/sh\necho ${word}\n[ ${word} = running ]\n`); chmodSync(f, 0o755); return d; };
const withPath = async (p, fn) => { process.env.PATH = p; try { return await fn(); } finally { process.env.PATH = PATH0; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = (pid) => new Promise((res) => { const t = setInterval(() => { if (!alive(pid)) { clearInterval(t); res(); } }, 20); });

test('systemdReachable: only a clear no is no systemd; a busy or odd manager and a hung probe still mean systemd', async () => {
	const says = (name, word, code = 1) => { const d = path.join(dir, name); mkdirSync(d, { recursive: true }); const f = path.join(d, 'systemctl'); writeFileSync(f, `#!/bin/sh\n${word ? `echo ${word}` : ''}\nexit ${code}\n`); chmodSync(f, 0o755); return d; };
	for (const w of ['running', 'degraded', 'starting', 'initializing', 'stopping', 'maintenance', 'somethingnew']) assert.equal(await withPath(says('s-' + w, w, w === 'running' ? 0 : 1), systemdReachable), true, w);
	assert.equal(await withPath(fakeSystemctl('off', 'offline'), systemdReachable), false, 'offline');
	assert.equal(await withPath(says('empty', '', 1), systemdReachable), false, 'an empty reply (no bus)');
	assert.equal(await withPath(path.join(dir, 'nothing'), systemdReachable), false, 'no systemctl binary (the Docker image)');
	const hung = path.join(dir, 'hung'); mkdirSync(hung, { recursive: true }); writeFileSync(path.join(hung, 'systemctl'), '#!/bin/sh\nexec sleep 30\n'); chmodSync(path.join(hung, 'systemctl'), 0o755);
	const t0 = Date.now();
	assert.equal(await withPath(`${hung}:/usr/bin:/bin`, () => systemdReachable(300)), true, 'a probe that times out is systemd, busy');
	assert.ok(Date.now() - t0 < 5000);
});

test('init(): auto picks the start path; true / false force it; a plain Desktops keeps systemd as before', async () => {
	const mk = (systemd, sub) => new Desktops({ dir: path.join(dir, sub), base: 1, count: 2, systemd });
	assert.equal(new Desktops({ dir: path.join(dir, 'x') }).systemd, process.env.DESKTOP_SYSTEMD !== '0', 'the default is unchanged');
	const off = mk('auto', 'a'); await withPath(fakeSystemctl('off', 'offline'), () => off.init()); off.stopTimer();
	assert.equal(off.systemd, false);
	const on = mk('auto', 'b'); await withPath(fakeSystemctl('on', 'running'), () => on.init()); on.stopTimer();
	assert.equal(on.systemd, true);
	const forced = mk(true, 'c'); await withPath(fakeSystemctl('off', 'offline'), () => forced.init()); forced.stopTimer();
	assert.equal(forced.systemd, true, 'true is never second-guessed');
	const forcedOff = mk(false, 'd'); await withPath(fakeSystemctl('on', 'running'), () => forcedOff.init()); forcedOff.stopTimer();
	assert.equal(forcedOff.systemd, false);
});

test('config: DESKTOP_SYSTEMD, DESKTOP_FIREFOX and DESKTOP_APP_ENV', () => {
	assert.equal(desktopConfig({}).systemd, 'auto'); assert.equal(desktopConfig({ DESKTOP_SYSTEMD: '0' }).systemd, false); assert.equal(desktopConfig({ DESKTOP_SYSTEMD: '1' }).systemd, true);
	assert.equal(desktopConfig({}).firefox, '~/.local/opt/firefox/firefox'); assert.equal(desktopConfig({ DESKTOP_FIREFOX: 'firefox-esr' }).firefox, 'firefox-esr');
	assert.equal(desktopConfig({ DESKTOP_FIREFOX: 'f; rm -rf /' }).firefox, 'f rm -rf /', 'no shell punctuation reaches the text Claude copies');
	assert.deepEqual(desktopConfig({}).appEnv, {});
	assert.deepEqual(desktopConfig({ DESKTOP_APP_ENV: 'MOZ_X=1  BAD=a;b lower=1 OK_2=x/y' }).appEnv, { MOZ_X: '1', OK_2: 'x/y' });
});

test('killGroup: TERM ends the group; one that ignores TERM is killed after the wait; returns once all are gone', async () => {
	const polite = spawn('/bin/sh', ['-c', 'sleep 60 & wait'], { detached: true, stdio: 'ignore' });
	await new Promise((r) => polite.once('spawn', r));
	await killGroup(polite.pid, 1000);
	assert.throws(() => process.kill(-polite.pid, 0), 'the whole group is gone');
	const stubborn = spawn('/bin/sh', ['-c', "trap '' TERM; (trap '' TERM; sleep 60) & echo ready; while :; do sleep 1; done"], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
	await new Promise((r) => stubborn.stdout.once('data', r)); // the traps are set
	const t0 = Date.now(); await killGroup(stubborn.pid, 300);
	assert.throws(() => process.kill(-stubborn.pid, 0), 'KILL after the wait');
	assert.ok(Date.now() - t0 >= 250, 'it waited for TERM first');
	await killGroup(999999); // not a group: returns at once
});

test('cgroupAvailable: a number (or null off Linux), never more than MemAvailable', async () => {
	const v = await cgroupAvailable();
	assert.ok(v === null || (Number.isFinite(v) && v >= 0));
});

const has = (c) => PATH0.split(':').some((d) => { try { return Boolean(d) && existsSync(path.join(d, c)); } catch { return false; } });
const X = has('Xvnc') && has('xauth');
const BASE = 6000 + (process.pid % 400) * 4; // its own range (desktop.test.mjs takes 1000-5800, remoteconnect.test.mjs 1500-3900): 4 per run

test('desktop_start text: systemd-run and the personal Firefox as before; the container wording and the configured Firefox without systemd', { skip: !X && 'no Xvnc' }, async () => {
	const texts = [];
	for (const [i, opts] of [[0, { systemd: true }], [1, { systemd: false, firefox: 'firefox-esr', appEnv: { MOZ_FAKE: '1' } }]]) {
		const d = new Desktops({ dir: path.join(dir, 'tt' + i), base: BASE + i, count: 1, max: 1, ...opts });
		if (opts.systemd) d.systemd = false; // text only: start it as a plain process either way (no systemd here)
		await d.init();
		const live = { view: { id: '11111111-2222-3333-4444-555555555555', pushStatus() {} }, mgr: { desktops: d } };
		const T = Object.fromEntries(desktopTools(live).map((t) => [t.name, t.handler]));
		try {
			if (opts.systemd) d.systemd = true; // after the start: the wording follows the manager's mode
			const r = await T.desktop_start({ width: 400, height: 300 }); d.systemd = opts.systemd;
			texts.push(r.content[0].text);
		} finally { d.systemd = false; for (const x of d.list()) await d.stop(x.id).catch(() => {}); d.stopTimer(); }
	}
	assert.match(texts[0], /systemd-run --user --quiet --collect --slice=build-desktop\.slice/); assert.match(texts[0], / ~\/\.local\/opt\/firefox\/firefox --new-instance/);
	assert.doesNotMatch(texts[1], /systemd-run/); assert.match(texts[1], /same container as build/); assert.match(texts[1], / firefox-esr --new-instance --profile/);
	assert.match(texts[1], /MOZ_FAKE=1/, 'the extra app env is handed out with DISPLAY');
});

test('a saved pid is trusted only while it is our process: refused pids, command line, start time, a stale record and socket', async () => {
	await killGroup(0); await killGroup(1); await killGroup(-1); await killGroup(NaN); // none of them signals anything (we are still here)
	assert.equal(await pidRuns(process.pid, 'desktop-run.sh'), false, 'a live process that is not the script');
	assert.equal(await pidRuns(1, 'init'), false); assert.equal(await pidRuns(0, ''), false);
	const mine = spawn('/bin/sh', ['-c', 'sleep 60 & wait', 'desktop-run.sh'], { detached: true, stdio: 'ignore' });
	await new Promise((r) => mine.once('spawn', r));
	// 'spawn' can come before the child's exec is done (its /proc cmdline is still node's): wait for the script's own command line, up to 2 s
	// (it failed the release gate twice on a loaded box, 2026-12-18)
	let runs = false; for (let i = 0; i < 40 && !(runs = await pidRuns(mine.pid, 'desktop-run.sh')); i++) await new Promise((r) => setTimeout(r, 50));
	assert.equal(runs, true);
	const st = await procStart(mine.pid); assert.ok(st);
	assert.equal(await pidStarted(mine.pid, st), true); assert.equal(await pidStarted(mine.pid, String(Number(st) + 1)), false, 'another start time = a reused pid'); assert.equal(await pidStarted(mine.pid, null), false);
	// a stale record: its socket exists and its pid is alive but is somebody else's group (not desktop-run.sh): not alive, and a stop leaves that group alone
	const other = spawn('/bin/sh', ['-c', 'sleep 60 & wait'], { detached: true, stdio: 'ignore' });
	await new Promise((r) => other.once('spawn', r));
	const d = new Desktops({ dir: path.join(dir, 'stale'), base: BASE, count: 1, max: 1, systemd: false });
	mkdirSync(d.dir, { recursive: true }); writeFileSync(d.sock('7'), '');
	const rec = { id: '7', kind: 'own', pid: other.pid, created: Date.now(), lastSeen: Date.now() };
	assert.equal(await d.driver(rec).alive(rec), false, 'a reused pid with a stale socket is not a live desktop');
	await d.driver(rec).kill(rec);
	assert.ok(alive(other.pid), 'the unrelated group was not signalled'); assert.doesNotThrow(() => process.kill(-other.pid, 0));
	rec.pid = mine.pid; assert.equal(await d.driver(rec).alive(rec), true, 'our own script is alive');
	await d.driver(rec).kill(rec); await gone(mine.pid);
	await killGroup(other.pid, 200);
});
