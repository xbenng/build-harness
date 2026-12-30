// The smoke runner: `sh test/smoke.sh` (npm run smoke) execs this. It runs the same checks smoke.sh used to run one after the
// other (a node --check pass over public/**/*.js, then the stub scripts and the scripted-backend e2e scripts), several at once.
//
// Output: for every check, in LIST order (not finishing order): "== <name> (<seconds> s)", then its last line when it passed, or
// its non-ok lines (lines that start with "ok" are dropped; the last 25 are shown) and "FAILED: <name>" when it failed or timed
// out ("timed out after N s"). Then "total: ..." and the last line "smoke: all passed" or "smoke: FAILED". Exit 0 / 1. Before all that, a
// "smoke: <folder> lacks <packages>" line when the node_modules the checks read (VENDOR_MODULES, else app/node_modules) is a stale install.
//
// Environment (all optional):
//   SMOKE_JOBS        checks running at once. Default: min(CPUs / 2, MemAvailable / MEM_PER_CHECK_MB, 8); 1 = one at a time as before, in
//                     list order, each block printed as it ends (a run with 1 job takes about 11 min: give it 15 min, in the background).
//   SMOKE_TIMEOUT_S   per-check limit, default 200. On a timeout the check's WHOLE process tree is killed (see killAll:
//                     its node, and Chromium, which sits in process groups of its own and wipes its environment).
//   SMOKE_TMP         set by the runner for each check: that check's own scratch folder (a mkdtemp folder per run, a folder per check
//                     inside it; also its TMPDIR, so Chromium profiles land there). Scripts that write a real file use it when set.
//   SMOKE_KEEP=1      keep the scratch folder (its path is printed) instead of removing it at the end.
//   --changed[=base]  run only the checks the change needs (test/scope.mjs: files changed against base, default master; plus uncommitted
//                     and untracked). A file the whole page shares (app.js, app.css, index.html, js/core.js, the harness) or one the map does
//                     not know: the full list. Nothing on the page touched: no checks, "smoke: nothing to run for this change". SMOKE_CHANGED=base
//                     does the same. e2e-glide (60 s, alone at the end) then runs only for the transcript, session and glide code (2026-12-01).
//   SMOKE_ONLY        comma-separated check names: run only those (with --changed: both lists apply, the union).
//   SMOKE_CHECKS      path of a JSON list [{ "name", "argv": [...], "port": true?, "serial": true?, "secs": 12? }] replacing the
//                     built-in list (and skipping the syntax pass); for test/smoke-run.test.mjs only, smoke.sh never sets it.
// A check marked port gets a free port from the OS as its last argument: the runner asks for port 0, closes it and passes the number
// (the five e2e scripts then bind it; the window between the two is a few hundred ms: the script loads Playwright first). Two runs at once (two worktrees) cannot collide on a
// fixed port, and share no file: each run has its own scratch folder, each check its own folder inside it.
// Ctrl-C / SIGTERM / SIGHUP: every running check's tree is killed, the scratch folder removed, then the runner ends killed by that same
// signal (a shell shows 130 / 143 / 129). A reader that goes away (EPIPE, `npm run smoke | head`): the same stop, exit 141. The runner never
// calls process.exit(), which can deadlock on Node 26.13 (see the note at the signal handlers). Status 137 with "the runner did not end by
// itself; killing it" on stderr means the runner's own failsafe fired: something held its event loop 15 s after the end (a runner bug).
// As PID 1 (a container entry point) the failsafe aborts instead: status 139 with a stack trace, and a core dump where they are enabled.
// e2e-glide measures every block's movement frame by frame and fails on any jump over 6 px in a frame: a dropped frame on a loaded box can
// fail it, which is why it runs alone after the parallel batch (SERIAL). Any other timing check that fails in a full run: rerun it alone
// (node test/<name>.mjs) before believing it.
//
// Start order is longest first (DURATIONS), so the long checks do not start last (with SMOKE_JOBS=1: list order). SERIAL checks run alone
// after the parallel batch.
// DURATIONS: seconds each check took ALONE on the maintainer's server (24 cores, ~8 GB available, idle-ish), measured 2026-11-28 on master 09a0699 with
// sampling of RSS over the check's process tree every 250 ms (peak MB is node plus Chromium, an RSS sum that over-counts shared pages): smoke-stub 0.7 s/576 MB, boot-stub 0.8/634, views-stub 5.3/652, cards-stub 26.5/695, viewer-stub 4.3/686, theme-md-stub 11.6/712, sheets-stub 37.5/1052, sheets-more-stub 23.4/976, activity-stub 36.4/718, workflow-stub 10.4/710, e2e-wake-panel 5.8/654, convo-stub 33.6/721, convo-extra-stub 55.8/781, composer-stub 44.8/726, sidebar-stub 40.4/818, transcript-stub 34.3/865, session-stub 90.6/804, shell-stub 73.1/896, e2e-inline 3.2/878, e2e-glide 59.9/812, e2e-applinks 2.9/786, e2e-zoom 23.4/1060, e2e-questions 50.1/1258; sequential sum 676 s.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, openSync, closeSync, existsSync, realpathSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const APP = path.join(import.meta.dirname, '..');
const PW = process.env.PLAYWRIGHT_DIR;

// name, script (under test/), port?, seconds alone, peak MB (alone)
const CHECKS = [
	['tap-targets-stub', 0, 12], ['ipad-stub', 0, 10], ['pane-edges-stub', 0, 10], ['pull-interrupt-stub', 0, 10], ['pane-sweep-stub', 0, 10], ['side-pull-stub', 0, 30], ['split-pull-stub', 0, 10], ['boot-stub', 0, 0.8], ['views-stub', 0, 5.3], ['cards-stub', 0, 26.5], ['viewer-stub', 0, 4.3], ['viewer-split-stub', 0, 6], ['viewer-follow-stub', 0, 8], ['e2e-mac-popout-bar', 0, 20], ['e2e-frame-open', 0, 12], ['popout-chat-stub', 0, 6], ['native-windows-stub', 0, 10], ['files-arrows-stub', 0, 15], ['files-sort-stub', 0, 8], ['theme-md-stub', 0, 11.6],
	['sheets-stub', 0, 37.5], ['marks-title-stub', 0, 10], ['move-stub', 0, 15], ['sheets-more-stub', 0, 23.4], ['vault-sheet-stub', 0, 15], ['vault-page-stub', 0, 20], ['notice-swipe-stub', 0, 8], ['e2e-notice-dismiss', 0, 25], ['gesture-conflicts-stub', 0, 12], ['swipe-close-stub', 0, 12], ['effort-slider-stub', 0, 8], ['activity-stub', 0, 36.4], ['workflow-stub', 0, 16], ['e2e-wake-marks', 0, 12],
	['convo-stub', 0, 33.6], ['convo-extra-stub', 0, 55.8], ['composer-stub', 0, 44.8], ['swipe-send-stub', 0, 27], ['swipe-down-stub', 0, 8], ['stream-scroll-stub', 0, 12], ['coast-tap-stub', 0, 10], ['typing-jitter-stub', 0, 14], ['stash-stub', 0, 10], ['btw-shade-stub', 0, 14], ['thought-fly-stub', 0, 10], ['send-centre-stub', 0, 12], ['composer-scroll-stub', 0, 14], ['focus-return-stub', 0, 12], ['sidebar-stub', 0, 40.4], ['status-chip-stub', 0, 6], ['header-fit-stub', 0, 6], ['sidebar-fit-stub', 0, 6], ['transcript-stub', 0, 34.3], ['spoken-view-stub', 0, 6],
	['compaction-stub', 0, 20], ['turnplan-fold-stub', 0, 15], ['session-phone-stub', 0, 45.4], ['session-desktop-stub', 0, 45.5], ['shell-desktop-stub', 0, 37.4], ['shell-phone-stub', 0, 35.6],
	['e2e-remote-access', 0, 15], ['e2e-remote-lan', 0, 20], ['e2e-meetings-ui', 0, 12], ['e2e-keys-platform', 1, 15], ['e2e-shortcuts', 0, 32], ['e2e-whats-new', 0, 20], ['e2e-wall-power', 0, 25], ['e2e-default-folder', 0, 25], ['e2e-login-expiry', 0, 20], ['e2e-sections', 0, 40], ['e2e-group-more', 0, 33], ['e2e-sidebar-jump', 0, 25], ['e2e-meeting-host', 0, 25], ['e2e-meeting-audio', 0, 30], ['e2e-search-all', 0, 15], ['e2e-quick-find', 0, 30], ['e2e-quick-find-refs', 0, 30], ['e2e-inline', 1, 3.2], ['e2e-office', 1, 12], ['e2e-machine-files', 0, 15], ['e2e-text-layer', 0, 15], ['e2e-outline', 1, 30], ['e2e-link-rclick', 1, 3], ['e2e-glide', 1, 59.9], ['e2e-applinks', 1, 2.9], ['e2e-not-from-ben', 1, 8], ['e2e-zoom', 1, 23.4], ['e2e-md-zoom', 1, 15], ['e2e-md-tasks', 1, 10], ['e2e-md-inline', 1, 12], ['e2e-media-overlay', 1, 15], ['e2e-csv', 0, 30], ['e2e-live-keep', 0, 62], ['e2e-file-places', 0, 90], ['e2e-file-guess', 0, 5], ['e2e-model-view', 0, 25], ['e2e-dbc-view', 0, 30], ['e2e-questions', 1, 50.1], ['e2e-questions-scroll', 1, 90], ['e2e-card-drafts', 0, 20], ['e2e-uploads', 1, 15], ['usage-pace-stub', 0, 20], ['chatterbox-voice-stub', 0, 15], ['e2e-speech-vol', 0, 12], ['updates-voice-stub', 0, 6], ['e2e-qt-panel', 0, 15],
].map(([name, port, secs]) => ({ name, argv: ['node', `test/${name}.mjs`], port: Boolean(port), secs }));
export const CHECK_NAMES = CHECKS.map((c) => c.name);
/* run alone after the parallel batch: e2e-glide fails on any dropped frame (see the header) */
const SERIAL = new Set(['e2e-glide']);
const MEM_PER_CHECK_MB = 800; /* measured peaks 580-1260 MB RSS summed over node + Chromium (over-counts shared pages), typically ~750 */

export function defaultJobs() {
	let avail = 0;
	try { avail = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]) / 1024; } catch {}
	const byCpu = Math.floor(os.availableParallelism() / 2), byMem = avail ? Math.floor(avail / MEM_PER_CHECK_MB) : 4;
	return Math.max(1, Math.min(byCpu, byMem, 8));
}

// Kill a check's whole process tree. Chromium starts in process groups of its own, and clears its environment (so SMOKE_TMP is not in
// /proc/<pid>/environ), so neither kill(-pid) nor an environ scan reaches it. Roots: the check's pid, every process whose environ
// carries SMOKE_TMP=<dir>, and every process whose command line carries `--user-data-dir=<dir>/` (Chromium's profile lives under
// TMPDIR = dir; this catches the ones already reparented to init; a viewer such as `tail -f <dir>/out.txt` is not matched). Their
// descendants are added; a process that leads its own group brings its whole group, any other matched process is killed alone (never a
// group we do not lead). FREEZE FIRST: every process found is SIGSTOPped and the scan repeated until nothing new turns up (a stopped
// parent cannot fork, and its children keep their parent link), only then is everything SIGKILLed. Never the runner's own group.
const OWN_PGID = (() => { try { const t = readFileSync('/proc/self/stat', 'latin1'); return Number(t.slice(t.lastIndexOf(')') + 2).split(' ')[2]); } catch { return -1; } })();
function killAll(pid, dir) {
	const mark = `SMOKE_TMP=${dir}\0`, cmdMark = `--user-data-dir=${dir}/`;
	const all = new Set([pid]), groups = new Set([pid]);
	const sig = (s) => {
		for (const g of groups) if (g !== OWN_PGID) try { process.kill(-g, s); } catch {}
		for (const n of all) if (n !== process.pid) try { process.kill(n, s); } catch {}
	};
	for (let round = 0; round < 10; round++) {
		const info = new Map(), found = new Set();
		for (const d of readdirSync('/proc')) {
			if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
			const n = Number(d);
			try {
				const t = readFileSync(`/proc/${d}/stat`, 'latin1'), f = t.slice(t.lastIndexOf(')') + 2).split(' ');
				info.set(n, { ppid: Number(f[1]), pgid: Number(f[2]) });
			} catch { continue; }
			try { if (readFileSync(`/proc/${d}/environ`, 'latin1').includes(mark)) found.add(n); } catch {}
			try { if (readFileSync(`/proc/${d}/cmdline`, 'latin1').includes(cmdMark)) found.add(n); } catch {}
		}
		const before = all.size + groups.size;
		for (const n of found) all.add(n);
		for (let grew = true; grew;) {
			grew = false;
			for (const [n, v] of info) {
				if (!all.has(n) && (all.has(v.ppid) || groups.has(v.pgid))) { all.add(n); grew = true; }
				if (all.has(n) && v.pgid === n && n !== OWN_PGID && !groups.has(n)) { groups.add(n); grew = true; }
			}
		}
		sig('SIGSTOP');
		if (all.size + groups.size === before && round > 0) break;
	}
	sig('SIGKILL');
	sig('SIGCONT');
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const fmt = (ms) => (ms / 1000).toFixed(1);
const sh = (cmd, args, opts) => new Promise((res) => { const c = spawn(cmd, args, opts); let o = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (o += d)); c.on('error', () => res({ code: 127, out: o })); c.on('close', (code) => res({ code, out: o })); });

function listJs(dir, out = []) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) { if (!(dir === 'public' && e.name === 'fonts')) listJs(p, out); } else if (e.name.endsWith('.js')) out.push(p);
	}
	return out;
}

/* once the exit code is set: if anything still holds the event loop 15 s later, say so and end the runner hard (the timer is unref'd, so
   it never keeps the process alive by itself) */
/* as PID 1 (a container entry point) the kernel drops a SIGKILL the runner sends itself, so there it aborts (a forced fault ends even an init) */
const failsafe = () => { setTimeout(() => { try { process.stderr.write('smoke: the runner did not end by itself; killing it\n'); } catch {} if (process.pid === 1) process.abort(); process.kill(process.pid, 'SIGKILL'); }, 15000).unref(); };

async function main() {
	process.chdir(APP);
	const timeoutS = Number(process.env.SMOKE_TIMEOUT_S) || 200;
	const custom = process.env.SMOKE_CHECKS ? JSON.parse(readFileSync(process.env.SMOKE_CHECKS, 'utf8')) : null;
	let checks = custom || CHECKS;
	const changedArg = process.argv.slice(2).find((a) => a === '--changed' || a.startsWith('--changed='));
	const changedBase = changedArg ? changedArg.split('=')[1] || 'default' : process.env.SMOKE_CHANGED || '';
	const only = (process.env.SMOKE_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
	if (changedBase || only.length) {
		const want = new Set(only);
		if (changedBase) {
			const { scopeOf, changedFiles, defaultBase } = await import('./scope.mjs');
			let files; try { files = changedFiles(changedBase === 'default' ? defaultBase(APP) : changedBase, APP); } catch { console.log(`smoke: cannot list the changes against ${changedBase} (no such branch?)`); process.exitCode = 1; return; }
			const sc = scopeOf(files, checks.map((c) => c.name));
			if (sc.smoke === 'all') { console.log(`smoke: --changed: ${Object.keys(sc.why).filter((f) => /full smoke/.test(sc.why[f])).join(', ')} needs the full list`); for (const c of checks) want.add(c.name); }
			else for (const n of sc.smoke) want.add(n);
		}
		const unknown = only.filter((n) => !checks.some((c) => c.name === n));
		if (unknown.length) { console.log(`smoke: SMOKE_ONLY names no such check: ${unknown.join(', ')}`); process.exitCode = 1; return; }
		checks = checks.filter((c) => want.has(c.name));
		if (!checks.length) { console.log('smoke: nothing to run for this change (no page file touched); smoke: all passed'); process.exitCode = 0; return; }
		if (checks.length < CHECKS.length) console.log(`smoke: running ${checks.length} of ${CHECKS.length} checks: ${checks.map((c) => c.name).join(' ')}`);
	}
	const jobs = Math.max(1, Number(process.env.SMOKE_JOBS) || defaultJobs());
	/* the smoke gate (test/smoke-gate.mjs): the tree this run tests, so a pass can be recorded for deploy/ship.sh to stamp as a Smoke: trailer */
	let gate = null, tree0 = '';
	if (!custom) try { gate = await import('./smoke-gate.mjs'); tree0 = gate.worktreeTree(APP); } catch { gate = null; }
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
	const running = new Set(); let stopping = false, fail = 0, cleaned = false;
	const dirs = new Map(); /* pid -> scratch folder of each running check */
	const timers = new Set(); /* each running check's timeout. Defensive: runOne clears its own once the killed check exits, and a stop starts no new check, so clearing them in stopAll only matters if a check outlives its kill */
	const cleanup = () => { if (cleaned) return; cleaned = true; if (process.env.SMOKE_KEEP === '1') console.log(`smoke: scratch kept in ${tmp}`); else rmSync(tmp, { recursive: true, force: true }); };
	const stopAll = () => { stopping = true; for (const pid of running) killAll(pid, dirs.get(pid)); for (const t of timers) clearTimeout(t); timers.clear(); cleanup(); };
	/* NEVER process.exit(): on Node 26.13 it can deadlock (the main thread joins a V8 worker that waits for the main thread), so a runner
	   printed its verdict and then hung, deaf to SIGINT and SIGTERM (12 of 456 runs in a burst test; 0 of 432 with process.exitCode). The
	   normal end and the error paths set process.exitCode and let the event loop empty; a signal is handled, then raised again with its
	   default action, so the kernel ends the process (a shell shows 130 / 143 / 129) with no Node exit path in between. */
	/* also during a stop already under way (a gone reader, a throw), so Ctrl-C always ends the runner at once. The exit code is set first:
	   as PID 1 (a container whose entry point is sh test/smoke.sh, which execs node) the kernel ignores the re-raised signal, and the
	   emptied loop then still ends with 130 / 143 / 129 */
	const onSignal = (sig) => () => { if (!stopping) stopAll(); process.exitCode = 128 + os.constants.signals[sig]; failsafe(); process.removeAllListeners(sig); process.kill(process.pid, sig); };
	process.on('SIGINT', onSignal('SIGINT')); process.on('SIGTERM', onSignal('SIGTERM')); process.on('SIGHUP', onSignal('SIGHUP'));
	process.on('exit', () => { if (!stopping) { for (const pid of running) killAll(pid, dirs.get(pid)); if (process.env.SMOKE_KEEP !== '1') try { rmSync(tmp, { recursive: true, force: true }); } catch {} } });
	/* the reader went away (EPIPE, as in `npm run smoke | head`): stop everything, end with 141 (128 + SIGPIPE, which node itself ignores) */
	process.stdout.on('error', () => { if (!stopping) { stopAll(); process.exitCode = 141; failsafe(); } });
	const t00 = Date.now();

	if (!custom) { /* a stale node_modules (the main checkout's lacked katex and the highlight library from 11-15 to 11-30) made stubs fail
		   for no reason, and agents logged them as failing on master: name any dependency the checks' node_modules lacks, up front */
		const nm = process.env.VENDOR_MODULES || path.join(APP, 'node_modules'); /* where page-stub and the e2e scripts read vendor files */
		let deps = []; try { deps = Object.keys(JSON.parse(readFileSync(path.join(APP, 'package.json'), 'utf8')).dependencies || {}); } catch {}
		const missing = deps.filter((d) => !existsSync(path.join(nm, d, 'package.json')));
		if (missing.length) {
			let real = nm; try { real = realpathSync(nm); } catch {}
			const how = process.env.VENDOR_MODULES ? 'point VENDOR_MODULES at a complete install, or unset it'
				: real.startsWith(path.join(os.homedir(), '.local/opt/build') + '/') ? "that is the live runtime's install, which only deploy.sh changes: link the main checkout's app/node_modules instead"
				: `run npm ci in ${path.dirname(real)}`;
			console.log(`smoke: ${real} lacks ${missing.join(', ')}: a stale install (${how}); checks that need them fail for that reason`);
		}
	}

	if (!custom) { // the syntax pass, a few files at once
		const ts = Date.now(), files = listJs('public'), bad = []; let i = 0;
		await Promise.all(Array.from({ length: Math.min(jobs, 8) }, async () => { while (i < files.length && !stopping) { const f = files[i++]; const r = await sh('node', ['--check', f]); if (r.code !== 0) bad.push([f, r.out.trimEnd()]); } }));
		if (stopping) return; /* stopped during the pass (as PID 1 a signal does not end the runner at once): print nothing, start nothing */
		console.log(`== node --check public JS (${fmt(Date.now() - ts)} s)`);
		bad.sort((a, b) => (a[0] < b[0] ? -1 : 1));
		for (const [, o] of bad) if (o) console.log(o);
		for (const [f] of bad) { console.log(`FAIL syntax: ${f}`); fail = 1; }
	}

	// one check: spawn detached (its own process group), output to a file, kill the group on timeout and when it ends
	const runOne = async (c) => {
		const dir = path.join(tmp, c.name); mkdirSync(dir);
		const argv = [...c.argv]; if (c.port) argv.push(String(await freePort()));
		if (stopping) return { c, code: 1, timedOut: false, out: '', ms: 0 }; /* stopped while it waited for its port: start nothing */
		const outFile = path.join(dir, 'out.txt'), fd = openSync(outFile, 'w');
		const env = { ...process.env, SMOKE_TMP: dir, TMPDIR: dir }; if (PW) env.PLAYWRIGHT_DIR = PW;
		const t0 = Date.now();
		/* under timeout(1), so a check is still bounded if the runner itself is SIGKILLed */
		const child = spawn('timeout', ['-k', '5', String(timeoutS + 10), ...argv], { cwd: APP, env, detached: true, stdio: ['ignore', fd, fd] });
		closeSync(fd); running.add(child.pid); dirs.set(child.pid, dir);
		let timedOut = false;
		const timer = setTimeout(() => { timedOut = true; killAll(child.pid, dir); }, timeoutS * 1000); timers.add(timer);
		const code = await new Promise((res) => { child.on('error', () => res(127)); child.on('exit', (cd, sig) => res(cd ?? (sig ? 128 : 1))); });
		clearTimeout(timer); timers.delete(timer); killAll(child.pid, dir); running.delete(child.pid); /* a passing check may leave a child behind */
		let out = ''; try { out = readFileSync(outFile, 'utf8'); } catch {}
		return { c, code, timedOut, out, ms: Date.now() - t0 };
	};

	// the in-order printer: block i is printed once blocks 0..i-1 have been
	const results = new Array(checks.length); let printed = 0;
	const flush = () => {
		if (stopping) return; /* after a stop nothing more is printed, so the verdict (or nothing, for a gone reader) stays the last line */
		while (printed < checks.length && results[printed]) {
			const { c, code, timedOut, out, ms } = results[printed++];
			console.log(`== ${c.name} (${fmt(ms)} s)`);
			const lines = out.replace(/\n+$/, '').split('\n');
			if (code === 0 && !timedOut) { if (lines[lines.length - 1]) console.log(lines[lines.length - 1]); }
			else {
				const shown = lines.filter((l) => !/^ *[0-9.]*s* *ok {2}/.test(l)).slice(-25).join('\n');
				if (shown) console.log(shown);
				if (timedOut) console.log(`timed out after ${timeoutS} s`);
				console.log(`FAILED: ${c.name}`); fail = 1;
			}
		}
	};

	const indexed = checks.map((c, i) => [c, i]); /* the index is the block's place in the list, kept through the split into batch and serial */
	const order = (list) => list.slice().sort(jobs === 1 ? (a, b) => a[1] - b[1] : (a, b) => (b[0].secs || 0) - (a[0].secs || 0) || a[1] - b[1]);
	const isSerial = ([c]) => jobs > 1 && (c.serial || SERIAL.has(c.name)); /* with one job everything runs in list order anyway */
	const batch = order(indexed.filter((x) => !isSerial(x))), serial = order(indexed.filter(isSerial));
	const pool = async (items, n) => {
		let k = 0;
		await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
			while (k < items.length && !stopping) { const [c, i] = items[k++]; results[i] = await runOne(c); flush(); }
		}));
	};
	try { await pool(batch, jobs); await pool(serial, 1); } catch (e) { stopAll(); throw e; }
	if (stopping) return; /* stopped by a gone reader: its exit code is set, and there is nobody to print to */
	flush();
	const sum = results.reduce((s, r) => s + (r ? r.ms : 0), 0);
	console.log(`total: ${fmt(Date.now() - t00)} s, ${jobs} at once (the checks alone add up to ${fmt(sum)} s)`);
	cleanup();
	/* the pass is for the tree as it was when the run started: a page file edited during the run differs from it, so the gate asks for a fresh run */
	if (gate && tree0 && !fail) {
		const names = checks.length === CHECKS.length ? 'all' : checks.map((c) => c.name);
		try { console.log(`smoke: pass recorded; deploy/ship.sh stamps it on HEAD as "${gate.recordPass(APP, tree0, names).slice(0, 100)}"`); }
		catch (e) { console.log(`smoke: could not record the pass for the smoke gate: ${e.message.split('\n')[0]}`); }
	}
	console.log(fail ? 'smoke: FAILED' : 'smoke: all passed');
	process.exitCode = fail ? 1 : 0; failsafe(); /* not process.exit(): see the note at the signal handlers */
}
/* a throw inside the pool has already stopped every check (stopAll); one before the pool has nothing running, and the exit hook removes
   the scratch folder */
/* run when started as a script (not when test/scope.mjs imports CHECK_NAMES); realpath: a path through a symlink (~/workspace) must still run */
const invoked = (() => { try { return realpathSync(process.argv[1]) === import.meta.filename; } catch { return false; } })();
if (invoked) main().catch((e) => { console.error(e); console.log('smoke: FAILED'); process.exitCode = process.exitCode || 1; failsafe(); });
