// Build's own job runner (packaging, 2026-11-30: Ben, "lets build the scheduler"). The packaged build has no cjob and no
// systemd timers (it runs in Docker), so this module owns the jobs itself: same job.toml format as cjob, same page (the
// Jobs panel and its routes cannot tell the two apart: lib/jobs.mjs is the cjob backend, this is `JOBS_BACKEND=builtin`).
//
//   JOBS_DIR/<name>/job.toml        the truth, edited in the panel or by hand (re-read when it changes)
//   JOBS_STATE/<name>/paused        pause flag
//   JOBS_STATE/<name>/runs/<ts>.log one run's output; <ts>.json its record once it ends (the 200 newest are kept)
//   JOBS_STATE/_sched.json          when each job last fired, so a time missed while build was down runs once on start
//                                   (persistent = true, as in cjob)
//
// Two kinds, as in cjob:
//   type = "cmd"     bash -lc COMMAND in cwd, with timeout; the summary is the last line of output. In Docker it runs
//                    inside the build container (host mode too: the runner only ever starts claude).
//   type = "claude"  a real build chat: a new chat in cwd on the job's account and model, sent the prompt. Its reply,
//                    turns and cost are the run's record, and the chat stays in the sidebar (you can read or answer it).
//                    A question card waits for you like any chat; timeout interrupts the turn.
//                    machine = "<name or id>": the chat runs on that paired machine, in a folder of its own. Due while it is offline, the
//                    run waits (JOBS_STATE/_waiting.json) and starts once when it is back, however many times were missed.
// Schedules: lib/calendar.mjs (systemd OnCalendar subset or cron), one or a list. Missing schedule = manual only.
// Pushes: notify = "failure" (default) | "always" | "never", through the server's notification router.
// Defaults are cjob's (DEFAULTS below, 2026-12-01: Ben, "bring parity to defaults"), so one job.toml means the same thing
// under either runner: persistent = true, needs_nas = true (skip quietly, no record, when the NAS_PROBE command exists and
// fails), model = "sonnet", permission_mode = "bypassPermissions", timeout = "15min", cmd jobs at nice 10, unknown keys refused.
import { promises as fs, watch, createWriteStream } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parse as parseSchedule, next as nextFire, upcoming as calUpcoming } from './calendar.mjs';
import { NAS_PROBE, JOBS_READ_TIMEOUT_MS, JOBS_RELOAD_MS, JOBS_RUNNER_DEFAULT } from './config.mjs';
import { parseDuration, stamp, clip, KEEP_RUNS, cwdOf, nasOk, runCmd, finishRun, pruneRuns, lastRun, markPushed, pushArgs, bounded, checkFields, jobWarnings, needsPrint, runClaudeJob, UNTRUSTED_MODES, maxTurnsOf } from './job-exec.mjs';
import { markRunChat } from './job-chats.mjs';
import { folderThere } from './machine-projects.mjs'; import { jobNote, NOTE_SEGMENTS } from './task-notes.mjs'; // a chat job's note, editable (issue #148)
const WATCH_RETRY_MS = 60_000, WATCH_SLOW_MS = 1000, SHARE_ERRS = new Set(['ENODEV', 'ETIMEDOUT', 'EIO', 'ESTALE', 'ENOTCONN', 'EHOSTDOWN']); // syncWatchers: after a share-level failure or a slow watch() call, wait WATCH_RETRY_MS
export { parseDuration };

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RUN_RE = /^\d{8}-\d{6}$/;
const TICK_MS = 15_000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const exists = (p) => fs.access(p).then(() => true, () => false);
const readJson = async (p) => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } }; // state-ok: job and run records, read only here
// TOML through Python's tomllib (in the image and on any modern Linux): no extra npm dependency, one exact TOML reader
const TOML_PY = 'import json,sys,tomllib\ntry:\n  print(json.dumps({"ok":True,"data":tomllib.loads(sys.stdin.read())},default=str))\nexcept Exception as e:\n  print(json.dumps({"ok":False,"error":str(e)}))';
export function parseToml(text) {
	return new Promise((resolve) => {
		const p = execFile('python3', ['-I', '-c', TOML_PY], { timeout: 10_000, maxBuffer: 4 << 20 }, (err, out) => {
			try { const r = JSON.parse(String(out).trim()); resolve(r.ok ? r : { ok: false, error: `job.toml: ${r.error}` }); } catch { resolve({ ok: false, error: err ? `could not read TOML (${err.message})` : 'could not read TOML' }); }
		});
		p.stdin.end(text);
	});
}

// cjob's DEFAULTS (tools/cjob/cjob), key for key; `account` and `effort` are build's own additions for claude jobs.
// session / if_busy / if_asking / if_gone (cjob's "wake an existing chat", 2026-12-01) are known keys, but this runner
// refuses a job that sets `session` until it implements it, rather than quietly starting a new chat instead.
export const DEFAULTS = Object.freeze({
	description: '', type: 'cmd', schedule: null, command: null, prompt: null, cwd: '~', model: 'sonnet', max_turns: null, allowed_tools: [],
	permission_mode: 'bypassPermissions', timeout: '15min', notify: 'failure', enabled: true, needs_nas: true, persistent: true, env: {},
	session: null, if_busy: 'queue', if_asking: 'send', if_gone: 'new',
	runner: JOBS_RUNNER_DEFAULT, // (lib/config.mjs; "cjob" unless set) who owns the job's clock (G14): "cjob" = cjob's timer, "build" = build-job's timer (JOBS_CLOCK=systemd); a job never has both
});
// build's own keys (cjob refuses them as unknown, so a job left on cjob's clock fails loudly rather than running unguarded): the untrusted-input guard, the spend cap and the two-pass shape (lib/job-exec.mjs)
export const GUARD_DEFAULTS = Object.freeze({ untrusted_input: false, max_cost_usd: null, input_command: null, fields: null, extract_prompt: null, max_items: null });
const EXTRA_KEYS = ['account', 'effort', 'machine', ...Object.keys(GUARD_DEFAULTS)];
const isHere = (m) => m == null || String(m).trim().toLowerCase() === 'local';
const PERMISSION_MODES = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'];

// the same rules cjob applies, plus `account` (a build profile name) for claude jobs
export function checkJob(name, raw, { accounts = [] } = {}) {
	if (!NAME_RE.test(name)) throw new Error('bad job name (a-z, 0-9 and -, up to 41 characters)');
	const unknown = Object.keys(raw || {}).filter((k) => !(k in DEFAULTS) && !EXTRA_KEYS.includes(k)).sort();
	if (unknown.length) throw new Error(`${name}: unknown keys ${unknown.join(', ')}`);
	const j = { ...DEFAULTS, ...GUARD_DEFAULTS, allowed_tools: [], env: {}, ...raw };
	if (j.schedule === null) delete j.schedule;
	if (!['cmd', 'claude'].includes(j.type)) throw new Error(`${name}: type must be "cmd" or "claude"`);
	if (j.type === 'cmd' && (typeof j.command !== 'string' || !j.command.trim())) throw new Error(`${name}: a cmd job needs command = "…"`);
	if (j.type === 'claude' && (typeof j.prompt !== 'string' || !j.prompt.trim())) throw new Error(`${name}: a claude job needs prompt = """…"""`);
	if (!['failure', 'always', 'never'].includes(j.notify)) throw new Error(`${name}: notify must be failure|always|never`);
	if (typeof j.enabled !== 'boolean') throw new Error(`${name}: enabled must be true or false`);
	if (typeof j.env !== 'object' || Array.isArray(j.env)) throw new Error(`${name}: env must be a table, e.g. env = { FOO = "bar" }`);
	for (const k of ['needs_nas', 'persistent']) if (typeof j[k] !== 'boolean') throw new Error(`${name}: ${k} must be true or false`);
	if (!PERMISSION_MODES.includes(j.permission_mode)) throw new Error(`${name}: permission_mode must be one of ${PERMISSION_MODES.join('|')}`);
	if (j.max_turns != null && !(Number.isInteger(j.max_turns) && j.max_turns > 0)) throw new Error(`${name}: max_turns must be a whole number above 0`);
	if (!Array.isArray(j.allowed_tools) || j.allowed_tools.some((t) => typeof t !== 'string')) throw new Error(`${name}: allowed_tools must be a list of strings`);
	if (j.session != null) throw new Error(`${name}: session (waking an existing chat) is cjob-only for now; build's runner starts a new chat each run`);
	if (!['cjob', 'build'].includes(j.runner)) throw new Error(`${name}: runner must be "cjob" or "build"`);
	checkGuard(name, j, raw);
	parseDuration(j.timeout);
	const scheds = j.schedule == null ? [] : Array.isArray(j.schedule) ? j.schedule : [j.schedule];
	for (const s of scheds) { if (typeof s !== 'string') throw new Error(`${name}: schedule must be a string or a list of strings`); try { parseSchedule(s); } catch (e) { throw new Error(`${name}: schedule "${s}": ${e.message}`); } }
	if (j.account != null && accounts.length && !accounts.includes(j.account)) throw new Error(`${name}: unknown account "${j.account}" (have: ${accounts.join(', ')})`);
	if (j.machine != null) {
		if (typeof j.machine !== 'string' || !j.machine.trim()) throw new Error(`${name}: machine must be a paired machine's name or id`);
		if (j.type !== 'claude') throw new Error(`${name}: machine works for claude jobs only; a command runs on build's own computer`);
		if (!isHere(j.machine) && !/^(~|\/|[A-Za-z]:[\\/])/.test(j.cwd)) throw new Error(`${name}: with machine, cwd must be a full path on that machine, or start with ~`);
	}
	if (j.model != null && typeof j.model !== 'string') throw new Error(`${name}: model must be a string`);
	return { ...j, schedule: scheds.length === 1 ? scheds[0] : scheds.length ? scheds : undefined };
}

// the untrusted-input keys (design audit JOBS-1/5/6): the same refusal under either clock, since both read jobs through checkJob
function checkGuard(name, j, raw) {
	const set = Object.keys(GUARD_DEFAULTS).filter((k) => raw?.[k] != null && raw[k] !== false);
	if (!set.length) return;
	if (j.type !== 'claude') throw new Error(`${name}: ${set.join(', ')} ${set.length > 1 ? 'are' : 'is'} for claude jobs`);
	// untrusted_input and input_command run the job as claude -p on build's own computer (needsPrint): never with machine, where it would be a plain chat
	if (!isHere(j.machine) && (j.untrusted_input || j.input_command != null)) throw new Error(`${name}: untrusted_input and input_command run the job as claude -p on build's own computer, so they do not go with machine = "${j.machine}"`);
	if (typeof j.untrusted_input !== 'boolean') throw new Error(`${name}: untrusted_input must be true or false`);
	if (j.max_cost_usd != null && !(typeof j.max_cost_usd === 'number' && j.max_cost_usd > 0 && j.max_cost_usd <= 1000)) throw new Error(`${name}: max_cost_usd must be a number of dollars above 0 (e.g. 0.5)`);
	if (j.max_items != null && !(Number.isInteger(j.max_items) && j.max_items > 0 && j.max_items <= 500)) throw new Error(`${name}: max_items must be a whole number from 1 to 500`);
	if (j.extract_prompt != null && (typeof j.extract_prompt !== 'string' || j.extract_prompt.length > 8000)) throw new Error(`${name}: extract_prompt must be a string of at most 8000 characters`);
	if (j.input_command != null && (typeof j.input_command !== 'string' || !j.input_command.trim())) throw new Error(`${name}: input_command must be a shell command`);
	if ((j.input_command != null) !== (j.fields != null)) throw new Error(`${name}: input_command and fields go together (the first pass turns the command's output into those fields)`);
	if ((j.extract_prompt != null || j.max_items != null) && j.input_command == null) throw new Error(`${name}: extract_prompt and max_items need input_command and fields`);
	if (j.input_command != null && !j.untrusted_input) throw new Error(`${name}: input_command is for untrusted input: set untrusted_input = true`);
	if (j.fields != null) try { checkFields(j.fields); } catch (e) { throw new Error(`${name}: ${e.message}`); }
	if (j.untrusted_input && !UNTRUSTED_MODES.includes(j.permission_mode)) throw new Error(`${name}: untrusted_input = true refuses permission_mode = "${j.permission_mode}" (it would let tools through that allowed_tools does not list); use ${UNTRUSTED_MODES.join(', ')}: it runs in dontAsk either way`);
	if (j.untrusted_input && j.permission_mode === 'bypassPermissions' && !j.allowed_tools.length) throw new Error(`${name}: untrusted_input = true refuses bypassPermissions without allowed_tools: list the tools the job may use (it then runs in dontAsk mode, every other tool refused)`);
}

/* A claude job's account (G6): \`account\`, else cjob's env.CLAUDE_CONFIG_DIR matched to the build profile whose folder it is, else the first.
   from: { accounts: [names], accountDirs: { name: dir | null }, home }. Shared by the server clock and \`build-job exec\`. */
export function accountOf(job, { accounts = [], accountDirs = {}, home = os.homedir() } = {}) {
	if (job?.account) return job.account;
	const d = job?.env?.CLAUDE_CONFIG_DIR;
	if (!d) return accounts[0] || null;
	const norm = (p) => path.resolve(String(p).replace(/^~(?=\/|$)/, home)).replace(/\/+$/, '');
	const hit = accounts.find((a) => norm(accountDirs[a] || path.join(home, '.claude')) === norm(d));
	if (!hit) throw new Error(`env CLAUDE_CONFIG_DIR = ${d} is not the folder of any build profile (${accounts.join(', ')}); set account = "<profile>"`);
	return hit;
}

export class BuiltinJobs {
	/* units: a lib/jobs-systemd.mjs JobUnits (JOBS_CLOCK=systemd): systemd is the clock then (no loop, no catch-up here), the unit files follow the
	   job.toml files, and Run / Stop go through systemctl. autostart is false in that mode.
	   chat: the chat manager (create, message, views, store, mayRun); push(args, {failed}): a phone/web push in notify's argv
	   form; link(id): a chat's link; accounts: profile names; home/projects: where "~" and relative cwds point; dir/state:
	   JOBS_DIR / JOBS_STATE; now/tick: injectable for tests; autostart: false = no timer (tests drive tick() themselves). */
	constructor({ dir, state, chat = null, push = () => {}, link = (id) => `/#/s/${id}`, accounts = [], accountDirs = {}, home = os.homedir(), projects = null,
		onChange = () => {}, now = () => Date.now(), autostart = true, tickMs = TICK_MS, units = null, nasProbe = NAS_PROBE, readTimeoutMs = JOBS_READ_TIMEOUT_MS, reloadMs = JOBS_RELOAD_MS, makeDir = true, reader = {}, claude = null, dataDir = null, find = null } = {}) { // dataDir: build's state, which a guarded job may never write (lib/job-exec.mjs guardDenies); find: a transcript lookup for markJobChat (tests)
		this.claudeFn = claude; // a stand-in for runner.mjs claudeRun (tests): the `claude -p` runs of guarded jobs
		this.gen = 0; this.jw = new Map(); // gen: bumped by a Save and by an abandoned read; a reload from an older generation applies nothing
		Object.assign(this, { makeDir, dir, state, dataDir, findTranscript: find, chat, push, link, accounts, accountDirs, home, projects, onChange, now, tickMs, units, nasProbe, readTimeoutMs, reloadMs });
		this.rd = { readdir: reader.readdir || fs.readdir, stat: reader.stat || fs.stat, watch: reader.watch || watch }; // injectable so a test can stall the share
		this.backend = 'builtin'; this.bootAt = now();
		this.jobs = new Map(); // name -> { job, error, toml, mtime }
		this.running = new Map(); // name -> { id, start, kill(), log }
		this.waiting = new Map(); // name -> { since, missed }: due while its machine was offline (hold)
		this.inflight = new Set(); // runs started by the clock or a tap, not awaited by their caller (settle() waits for them)
		// the jobs folder: made only where its parent exists (DATA_DIR/jobs), never mkdir -p into an absent share's mount path
		// (a folder named in JOBS_DIR is the user's: never created, so a share that is not mounted cannot grow a local empty one under its mount point)
		this.loaded = (async () => { if (makeDir) await fs.mkdir(dir).catch(() => {}); await fs.mkdir(state, { recursive: true }); for (const [n, w] of Object.entries((await readJson(path.join(state, '_waiting.json'))) || {})) this.waiting.set(n, w); await this.load(); })();
		if (units) this.loaded.then(() => { this.watch(); return this.syncUnits(); }).catch((e) => console.error('[jobs]', e.message));
		if (autostart) this.loaded.then(() => { this.watch(); return this.catchUp(); }).catch((e) => console.error('[jobs]', e.message)).finally(() => this.loop());
	}
	stopTimers() { this.stopped = true; clearTimeout(this.timer); for (const w of this.jw.values()) w.close(); this.jw.clear(); }
	// the clock: wakes at the next due time (so 08:00 runs at 08:00), and at least every tickMs to see edits and new jobs
	async loop() {
		if (this.stopped) return;
		try { await this.tick(); } catch (e) { console.error('[jobs] tick', e.message); }
		const now = this.now(); let soon = now + this.tickMs;
		for (const [name, { job }] of this.jobs) if (job?.enabled && !(await this.paused(name))) { const t = this.nextOf(job, now); if (t != null && t < soon) soon = t; }
		if (this.stopped) return;
		this.timer = setTimeout(() => this.loop(), Math.max(250, soon - now + 50)); this.timer.unref?.();
	}
	// start a run without waiting for it (the clock, the panel's Run button)
	launch(name, trigger) { const p = this.start(name, trigger).catch((e) => console.error('[jobs]', name, e.message)).finally(() => this.inflight.delete(p)); this.inflight.add(p); return p; }
	// what a restart would cut (every run here lives in build's process): /healthz busy[], which deploy.sh waits on, same shape as ChatManager.busy()
	busyCached() { return this.busy(); } // the page's restart bar (restartInfo), same as busy(): runs here are in memory
	busy() { return [...this.running.keys()].sort().map((n) => ({ id: `job:${n}`, title: `job ${n}`, why: 'scheduled job running' })); }
	async settle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

	/* Watching: NOT fs.watch's recursive mode, which walks the whole tree synchronously inside the call (measured 35 ms for 35 jobs on a healthy share;
	   on a stalled one it would block the event loop). One non-recursive watcher on the jobs folder plus one per job folder, each a single inotify call,
	   and only installed while the share has just answered (syncWatchers runs after a good read). On NFS inotify sees only THIS client's edits: an edit made
	   from another machine is picked up by the clock's fallback re-read (JOBS_RELOAD_MS). Each call is still synchronous, and on an autofs share that
	   is not mounted it waits out the mount timeout (often 10 s) before ENODEV: the first failure or slow call ends the round until WATCH_RETRY_MS
	   (2026-12-23: a cold boot with the NAS down tried all 51 folders, 10 s each; /healthz went silent and build-selfheal restarted build 3 times). */
	watch() { this.watching = true; this.syncWatchers(); }
	syncWatchers() {
		if (!this.watching || this.stopped || this.stalled || this.dirError || this.now() < (this.watchRetryAt || 0)) return;
		if (!this.poke) { let t = 0; this.poke = () => { clearTimeout(t); t = setTimeout(() => this.load().then(() => { this.onChange(); return this.syncUnits(); }).catch(() => {}), 500); }; }
		const later = (why) => { if (why) console.error(`[jobs] watch ${why}; not watching the other job folders for now (the clock's re-read still sees edits)`); this.watchRetryAt = this.now() + WATCH_RETRY_MS; return false; };
		const add = (key, p) => { if (this.jw.has(key)) return true;
			const t0 = performance.now(); let err = null; try { const w = this.rd.watch(p, this.poke); w.on('error', () => {}); this.jw.set(key, w); } catch (e) { err = e; }
			if (err && err.code !== 'ENOENT') { if (SHARE_ERRS.has(err.code)) return later(err.message); console.error('[jobs] watch', err.message); } // one folder's own trouble (EACCES, the inotify limit): carry on
			return performance.now() - t0 <= WATCH_SLOW_MS || later(''); // a slow share (also a slow ENOENT): do the rest later
		};
		if (!add('', this.dir) || [...this.jobs.keys()].some((n) => !add(n, path.join(this.dir, n)))) return;
		for (const [k, w] of this.jw) if (k && !this.jobs.has(k)) { w.close(); this.jw.delete(k); }
	}

	/* (re)read every job.toml whose file changed. One read in flight at a time (the jobs folder can be on the NAS: a stalled
	   share must not pile up reads), and an unreadable folder keeps what is known instead of dropping every job, so jobs with
	   needs_nas = false still run while the NAS is down. Each valid job is cached on local disk (STATE/<name>/job.json, as
	   cjob does): build starts from the cache when the folder can't be read, and a runner outside the server can use it. */
	load() {
		if (this.loadP) return this.loadP;
		if (this.reading) return Promise.resolve(false); // a read abandoned on a stalled share is still out there: do not pile another on top of it
		this.reading = true;
		const real = this.reload().finally(() => { this.reading = false; this.loadedAt = this.now(); });
		let abandoned = false;
		const p = bounded(real, this.readTimeoutMs, `reading ${this.dir}`).catch(async (e) => {
			if (e.code !== 'ETIMEDOUT') throw e;
			abandoned = true; this.gen++; // what the stuck read finds later is stale: it applies nothing
			if (!this.stalled) console.error(`[jobs] ${e.message}; carrying on with the jobs already known (and the local cache)`);
			this.stalled = true;
			if (!this.jobs.size) await this.loadCache();
			return false;
		}).finally(() => { if (this.loadP === p) this.loadP = null; });
		this.loadP = p;
		real.then(() => { if (abandoned) this.stalled = false; this.syncWatchers(); }, () => {});
		return p;
	}
	// the page's reads: what is in memory, with a reload started (not awaited) when it is older than maxAge
	refresh(maxAge = Math.min(this.reloadMs, 15_000)) { if (!this.loadP && !this.reading && this.now() - (this.loadedAt || 0) > maxAge) this.load().then((ch) => ch && this.onChange()).catch(() => {}); }
	async reload() {
		const gen = this.gen, cur = () => gen === this.gen;
		let ents; try { ents = await this.rd.readdir(this.dir, { withFileTypes: true }); if (cur()) this.dirError = null; }
		catch (e) {
			// a failed read is a fact about the folder even from a stale (abandoned) read: record it, so syncWatchers does not block on the share
			if (!cur()) { this.dirError = e.code || 'error'; return false; }
			if (this.dirError !== e.code) console.error(`[jobs] cannot read ${this.dir} (${e.code || e.message}); keeping the jobs already known`);
			this.dirError = e.code || 'error';
			if (!this.jobs.size) await this.loadCache();
			return false;
		}
		if (!cur()) return false;
		// a listing that succeeds but is empty (an autofs mount point that is not mounted, a local empty folder under it) or that loses most of the known
		// jobs at once is a read error in disguise: keep the jobs and their caches, sync no removals, log once. A cache goes only when a sane listing lacks the job.
		const listed = new Set(ents.filter((e) => e.isDirectory() && NAME_RE.test(e.name)).map((e) => e.name)), known = this.jobs.size;
		const lost = [...this.jobs.keys()].filter((n) => !listed.has(n)).length;
		if (known > 0 && (listed.size === 0 || (known >= 4 && lost * 2 > known))) {
			if (this.dirError !== 'SUSPECT') console.error(`[jobs] ${this.dir} lists ${listed.size} of ${known} known jobs; treating it as unreadable and keeping them`);
			this.dirError = 'SUSPECT';
			return false;
		}
		// built aside and swapped in only if no Save (or abandoned read) has moved the generation meanwhile
		const draft = new Map(this.jobs), seen = new Set(), writes = []; let changed = false, errors = 0;
		for (const e of ents) {
			if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
			const f = path.join(this.dir, e.name, 'job.toml');
			// only ENOENT means "no job here"; any other error (ESTALE, EIO, a stalled share) keeps the job known and its timer in place
			let st; try { st = await this.rd.stat(f); } catch (x) { if (x.code === 'ENOENT') continue; errors++; seen.add(e.name); continue; }
			seen.add(e.name);
			const had = draft.get(e.name);
			if (had && had.mtime === st.mtimeMs) { const re = this.recheck(had); if (re) { draft.set(e.name, re); changed = true; } continue; }
			let toml; try { toml = await fs.readFile(f, 'utf8'); } catch (x) { if (x.code !== 'ENOENT') errors++; else seen.delete(e.name); continue; }
			const r = await parseToml(toml);
			const ent = r.ok ? this.evalJob(e.name, r.data) : { job: null, error: r.error };
			draft.set(e.name, { ...ent, toml, mtime: st.mtimeMs }); changed = true;
			if (ent.job) writes.push([e.name, { job: ent.job, toml, mtime: st.mtimeMs }]);
		}
		const gone = [...draft.keys()].filter((n) => !seen.has(n)); for (const n of gone) draft.delete(n);
		if (gone.length) changed = true;
		if (!cur()) return false; // a Save or an abandoned read got in: this view is stale, apply nothing
		this.jobs.clear(); for (const [n, v] of draft) this.jobs.set(n, v); this.reloadErrors = errors;
		for (const [n, c] of writes) await this.writeCache(n, c);
		for (const n of gone) await fs.rm(path.join(this.state, n, 'job.json'), { force: true }).catch(() => {});
		return changed;
	}
	// checkJob + the account check as an entry: a claude job whose account resolves to no profile is shown as an error, its checked job kept in `pending`
	evalJob(name, raw) {
		let job; try { job = checkJob(name, raw, { accounts: this.accounts }); } catch (x) { return { job: null, error: x.message }; }
		if (this.units && !isHere(job.machine)) return { job: null, error: `${name}: machine needs build's own clock (JOBS_CLOCK=systemd starts jobs outside build)` };
		if (job.type === 'claude') try { this.accountOf(job); } catch (x) { return { job: null, error: x.message, pending: job }; }
		return { job, error: null };
	}
	// the account check again for an unchanged entry (ACCOUNTS changed, or it came from the cache): -> a new entry, or null when nothing changed
	recheck(ent) {
		const j = ent.job || ent.pending;
		if (j?.type !== 'claude') return null;
		try { this.accountOf(j); if (ent.job) return null; const { pending, ...rest } = ent; return { ...rest, job: pending, error: null }; }
		catch (x) { return ent.job ? { ...ent, job: null, pending: ent.job, error: x.message } : null; }
	}
	// checkJob plus what only the server can know: a claude job's account must resolve to a build profile (G6), shown as the job's error rather than found at run time
	checkFull(name, raw) { const e = this.evalJob(name, raw); if (!e.job) throw new Error(e.error); return e.job; }
	async writeCache(name, c) {
		try { const d = path.join(this.state, name); await fs.mkdir(d, { recursive: true }); const f = path.join(d, 'job.json'); await fs.writeFile(f + '.tmp', JSON.stringify(c)); await fs.rename(f + '.tmp', f); }
		catch (e) { console.error('[jobs] cache', name, e.message); }
	}
	async loadCache() {
		let ents = []; try { ents = await fs.readdir(this.state, { withFileTypes: true }); } catch {}
		for (const e of ents) {
			if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
			const c = await readJson(path.join(this.state, e.name, 'job.json'));
			if (c?.job) { const ent = { job: c.job, error: null, toml: c.toml || '', mtime: c.mtime ?? null, cached: true }; this.jobs.set(e.name, this.recheck(ent) || ent); }
		}
		if (this.jobs.size) console.log(`[jobs] started from the local cache: ${this.jobs.size} job(s)`);
	}

	// a job's account: \`account\`, else cjob's env.CLAUDE_CONFIG_DIR matched to the build profile using that folder, else the first
	accountOf(job) { return accountOf(job, this); }

	// JOBS_CLOCK=systemd: make the timers match the jobs (never throws; failures are logged by JobUnits)
	async syncUnits(only = null) {
		if (!this.units) return null;
		const entries = await Promise.all([...this.jobs].filter(([n]) => !only || n === only).map(async ([name, e]) => ({ name, job: e.job, error: e.error, paused: await this.paused(name) })));
		// a folder that could not be read (or was read with errors) never removes a timer: partial = add and change only
		const r = await this.units.sync(entries, { only, partial: Boolean(this.dirError) || this.reloadErrors > 0 });
		if (r?.errors) { let ch = false; for (const [n, e] of this.jobs) { if (only && n !== only) continue; const m = r.errors[n] || null; if ((e.unitError || null) !== m) { e.unitError = m; ch = true; } } if (ch) this.onChange(); }
		return r;
	}

	async names() { await this.loaded; return [...this.jobs.keys()].sort(); }
	scheds(job) { return !job?.schedule ? [] : Array.isArray(job.schedule) ? job.schedule : [job.schedule]; }
	paused(name) { return exists(path.join(this.state, name, 'paused')); }
	nextOf(job, after = this.now()) {
		let best = null;
		for (const s of this.scheds(job)) { try { const t = nextFire(parseSchedule(s), after); if (t != null && (best == null || t < best)) best = t; } catch {} }
		return best;
	}

	/* ----- the clock ----- */
	async schedState() { return (await readJson(path.join(this.state, '_sched.json'))) || { last: {}, tick: null }; }
	async saveSched(s) { const f = path.join(this.state, '_sched.json'); await fs.writeFile(f + '.tmp', JSON.stringify(s)); await fs.rename(f + '.tmp', f); }

	// every TICK_MS: a job whose next time (after the last time it was due) has come runs once
	async tick() {
		await this.loaded; this.refresh(this.reloadMs); // the schedule check below is in memory; the folder is re-read at most every reloadMs (the watcher drives it in between)
		const now = this.now(), s = await this.schedState();
		const from = s.tick ?? now - this.tickMs, fired = new Set();
		for (const [name, { job }] of this.jobs) {
			if (!job || !job.enabled || (await this.paused(name)) || !this.scheds(job).length) continue;
			const after = Math.max(from, s.last[name] || 0);
			const due = this.nextOf(job, after);
			if (due != null && due <= now) { s.last[name] = due; fired.add(name); if (!this.running.has(name)) this.launch(name, 'timer'); }
		}
		await this.late(fired);
		s.tick = now; await this.saveSched(s);
	}

	// on start: a time missed while build was down runs once, for jobs that ask for it (persistent = true); others skip ahead
	async catchUp() {
		await this.loaded;
		const now = this.now(), s = await this.schedState();
		if (s.tick != null) for (const [name, { job }] of this.jobs) {
			if (!job || !job.enabled || !job.persistent || (await this.paused(name)) || !this.scheds(job).length) continue;
			const missed = this.nextOf(job, Math.max(s.tick, s.last[name] || 0));
			if (missed != null && missed <= now) { s.last[name] = now; this.launch(name, 'catch-up'); }
		}
		s.tick = now; await this.saveSched(s);
	}

	/* ----- jobs on a paired machine (machine = "...") ----- */
	// { id, name, online } of the job's machine; null = build's own computer. By exact name or id only: a job must never land on another
	// machine because its own was removed and a similar name is left
	machineOf(job) {
		if (isHere(job?.machine)) return null;
		const s = job.machine.trim().toLowerCase(), ms = this.chat?.machineProjects?.machines() || [];
		const m = ms.find((x) => x.id.toLowerCase() === s) || ms.find((x) => x.name.toLowerCase() === s);
		if (!m) throw fail(422, `No paired machine is named "${job.machine}"${ms.length ? ` (have: ${ms.map((x) => x.name).join(', ')})` : ''}`);
		return m;
	}
	// the machine when it is offline. An unknown one is not away: the run fails and says so, except in the first minutes, when the list may not be read yet
	away(job) {
		if (!isHere(job?.machine) && !this.chat?.machineProjects?.machines().length && this.now() - this.bootAt < 120_000) return { name: job.machine, online: false };
		try { const m = this.machineOf(job); return m && !m.online ? m : null; } catch { return null; }
	}
	saveWaiting() { const f = path.join(this.state, '_waiting.json'), text = JSON.stringify(Object.fromEntries(this.waiting)); return (this.waitSave = (this.waitSave || Promise.resolve()).then(async () => { await fs.writeFile(f + '.tmp', text); await fs.rename(f + '.tmp', f); }).catch((e) => console.error('[jobs] waiting', e.message))); }
	unwait(name) { return this.waiting.delete(name) ? this.saveWaiting().then(() => this.onChange()) : null; }
	// due, but its machine is offline: remembered as one start, or skipped as persistent = false asks for any missed time
	async hold(name, job, m) {
		if (!job.persistent) { console.log(`[jobs] ${name}: ${m.name} is offline; skipping`); return { ok: true, skipped: `${m.name} is offline` }; }
		const w = this.waiting.get(name); this.waiting.set(name, { since: w?.since || this.now(), missed: (w?.missed || 0) + 1 });
		await this.saveWaiting(); this.onChange();
		return { ok: true, waiting: m.name };
	}
	// every tick: the held jobs whose machine is back start, once each. One that was paused, disabled or moved to this computer is let go
	async late(fired) {
		for (const name of [...this.waiting.keys()]) {
			const ent = this.jobs.get(name), job = ent?.job;
			if (ent && !job) continue; // its job.toml has errors for now
			if (!job || !job.enabled || isHere(job.machine) || (await this.paused(name))) { await this.unwait(name); continue; }
			if (!fired.has(name) && !this.running.has(name) && !this.away(job)) this.launch(name, 'late');
		}
	}

	/* ----- runs ----- */
	cwdOf(job) { return cwdOf(job, this.home, this.projects); }

	async start(name, trigger = 'manual') {
		await this.loaded;
		const ent = this.jobs.get(name);
		if (!ent) throw fail(404, 'no such job');
		if (!ent.job) throw fail(422, ent.error || 'this job.toml has errors');
		if (this.running.has(name)) throw fail(409, 'already running');
		const job = ent.job, off = this.away(job);
		if (off && trigger === 'manual') throw fail(409, `${off.name} is offline: this job runs there. Try again when it is back.`);
		if (off) return this.hold(name, job, off);
		// hold the slot before anything awaits (the NAS probe can take seconds), so a tick and a tap can't both start it
		this.running.set(name, { id: null, start: this.now(), trigger, log: null, kill: () => {}, stopped: false });
		// as cjob: NAS down -> a scheduled run is skipped quietly, no record and no push (the probe is on local disk and is
		// bounded); a run asked for by hand gets a record saying so, or the tap would seem to do nothing (cjob prints it instead)
		let nas = true; try { nas = !job.needs_nas || (await this.nasOk()); } catch { nas = false; }
		if (!nas && trigger !== 'manual') { this.running.delete(name); console.log(`[jobs] ${name}: NAS unreachable; skipping`); return { ok: true, skipped: 'NAS unreachable' }; }
		const start = this.now(), id = stamp(start);
		const dir = path.join(this.state, name, 'runs');
		let log, logPath;
		try { await fs.mkdir(dir, { recursive: true }); logPath = path.join(dir, `${id}.log`); log = createWriteStream(logPath, { flags: 'a' }); }
		catch (e) { this.running.delete(name); throw e; }
		const run = { id, start, trigger, log: logPath, kill: () => {}, stopped: false };
		this.running.set(name, run); await this.unwait(name); this.onChange();
		let rec;
		try { rec = !nas ? (log.write('[build] NAS unreachable (the NAS_PROBE command failed); skipped\n'), { ok: true, rc: 0, summary: 'skipped: NAS unreachable', skipped: true }) : job.type === 'claude' ? await this.runClaude(name, job, run, log) : await this.runCmd(name, job, run, log); }
		catch (e) {
			const gone = !run.chat && trigger !== 'manual' && this.away(job); // its machine left between the check and the start: nothing ran, so it waits
			if (gone) { log.end(); await fs.rm(logPath, { force: true }); this.running.delete(name); return this.hold(name, job, gone); }
			log.write(`\n[build] ${e.message}\n`); rec = { ok: false, rc: -1, summary: e.message }; }
		const prev = await lastRun(dir), prevOk = prev.ok == null ? null : prev.ok || prev.owed; // an owed failure push (build-job's or ours) counts as "was ok", as in build-job
		const out = await finishRun({ dir, id, logPath, log, trigger, start, end: this.now(), rec });
		this.running.delete(name);
		if (needsPrint(job)) await markRunChat(this, name, out, start); this.notifyRun(name, job, out, prevOk, { dir, id }); // a claude -p run's chat is marked before the push links it (lib/job-chats.mjs)
		this.onChange();
		return out;
	}

	nasOk() { return nasOk(this.nasProbe, this.home); }
	guardDirs(job = null) { let cfg = null; if (job) try { const a = this.accountOf(job); cfg = (a != null && this.accountDirs?.[a]) || path.join(this.home, '.claude'); } catch {} return [this.dir, this.state, this.dataDir, cfg].filter(Boolean); } // the folders a guarded job never writes (lib/job-exec.mjs guardDenies): the jobs folder, build's state and, for the page's warning, the job's profile's Claude folder

	// the command itself is lib/job-exec.mjs's, shared with `build-job exec`
	runCmd(name, job, run, log) {
		const cwd = this.cwdOf(job);
		return fs.access(cwd).then(() => runCmd({ name, job, cwd, log, run, nice: true }), () => { log.write(`[build] cwd ${cwd} does not exist\n`); return { ok: false, rc: -1, summary: `cwd ${cwd} does not exist` }; });
	}

	// a claude job is a build chat: created, named, sent the prompt; done when its turn's result arrives
	async runClaude(name, job, run, log) {
		if (!this.chat && !needsPrint(job)) throw new Error('claude jobs need the chat manager');
		const account = this.accountOf(job);
		// untrusted_input or two passes: a plain `claude -p`, as build-job exec runs it under systemd, so the keys mean the same under either clock (JOBS-6).
		// Only on build's own computer: checkGuard refuses such a job with machine, and so does this (never a guarded job run unguarded elsewhere)
		if (needsPrint(job)) {
			if (!isHere(job.machine)) throw new Error(`untrusted_input and input_command run the job as claude -p on build's own computer; it cannot run on ${job.machine}`);
			const cwd = this.cwdOf(job);
			if (!(await exists(cwd))) throw new Error(`cwd ${cwd} does not exist`);
			const dirs = this.accountDirs || {};
			if (account != null && !(account in dirs)) throw new Error(`account "${account}" has no config folder known to the server clock (restart build after adding a profile)`);
			log.write('[build] runs as claude -p (untrusted_input and input_command are enforced there, not in a chat)\n');
			return runClaudeJob({ name, job, cwd, log, run, account, cfgDir: account == null ? undefined : dirs[account], protect: this.guardDirs(), home: this.home, beforeAct: (sid) => markRunChat(this, name, { session_id: sid, account, cwd, guarded: true }, run.start, { pending: true }), ...(this.claudeFn ? { claude: this.claudeFn } : {}) });
		}
		const at = this.machineOf(job), m = at && this.chat.paired?.get(at.id);
		if (at && !m) throw new Error(`${at.name} cannot be reached`);
		const cwd = m ? await folderThere(this.chat, m, job.cwd) : this.cwdOf(job);
		if (!m && !(await exists(cwd))) throw new Error(`cwd ${cwd} does not exist`);
		const v = await this.chat.create({ cwd, account, ...(m ? { machine: m.id } : {}) }); run.chat = v.id;
		const when = new Date(run.start).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
		this.chat.store.upsertSession(v.id, { title: clip(`${job.description || name} · ${when}`, 80), titleByUser: true, origin: 'job', job: name, mode: job.permission_mode, ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}) });
		log.write(`[build] chat ${v.id} (${this.link(v.id)}), account ${account}${job.model ? `, model ${job.model}` : ''}, ${job.permission_mode}, in ${cwd}${at ? ` on ${at.name}` : ''}\n`);
		for (const w of jobWarnings(job, { chat: true })) log.write(`[build] warning: ${w}\n`); // a chat run applies none of allowed_tools, max_turns, max_cost_usd: the warning says so
		log.write('\n');
		const seq0 = v.seq || 0;
		await this.chat.message(v, { src: 'job', text: `${jobNote(name, { seg: (id) => this.chat.prompts?.segment(id)?.text ?? NOTE_SEGMENTS[id].text })}\n\n${job.prompt}` });
		const ms = parseDuration(job.timeout, '30min');
		const deadline = this.now() + ms;
		let timedOut = false;
		run.kill = () => { run.stopped = true; v.live?.interrupt?.().catch?.(() => {}); };
		for (;;) {
			await new Promise((r) => setTimeout(r, this.pollMs ?? 2000));
			const res = (v.events || []).find((e) => e.t === 'result' && (e.seq || 0) > seq0);
			const state = v.live ? v.live.state() : 'asleep';
			if (res && state !== 'running') {
				const meta = this.chat.store.session(v.id) || {};
				const reply = String(meta.preview || '').trim();
				log.write(reply + '\n');
				const why = timedOut ? `timed out after ${job.timeout || '30min'}` : run.stopped ? 'stopped' : null;
				return { ok: !res.isError && !why, rc: res.isError || why ? 1 : 0, summary: why ? `${why}${reply ? ': ' + reply.split('\n').at(-1) : ''}` : reply.split('\n').filter(Boolean).at(-1) || '', cost: res.cost ?? null, turns: res.turns ?? null, session: v.id };
			}
			if (!timedOut && this.now() > deadline) { timedOut = true; log.write(`\n[build] timed out after ${job.timeout || '30min'}; interrupting the chat\n`); run.kill(); }
			if (timedOut && this.now() > deadline + 60_000) return { ok: false, rc: 1, summary: `timed out after ${job.timeout || '30min'} (the chat did not stop)`, session: v.id };
		}
	}

	// the same push rules as `build-job exec` (job-exec.mjs pushArgs: a failure on the ok -> failed transition only, one "recovered", always = successes)
	notifyRun(name, job, r, prevOk, { dir, id } = {}) { // a failure push records whether it reached anything (pushed / push_args, lib/job-exec.mjs markPushed), as build-job's do
		if (r.skipped) return;
		const args = pushArgs(name, job, r, prevOk); if (!args) return;
		const body = args.pop(); args.push('--click', r.session_id ? this.link(r.session_id) : this.link(null), clip(body, 300));
		let p; try { p = this.push(args, { failed: !r.ok }); } catch (e) { console.error('[jobs] push', e.message); p = Promise.resolve(0); } if (!r.ok && dir && id) Promise.resolve(p).then((n) => n !== 0, () => false).then((sent) => markPushed(dir, id, sent, args));
	}

	prune(dir) { return pruneRuns(dir); }

	/* ----- what the panel reads (same shapes as lib/jobs.mjs) ----- */
	async runs(name, limit = 30) {
		const dir = path.join(this.state, name, 'runs');
		let files = []; try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, limit); } catch {}
		const out = [];
		for (const f of files) { const r = await readJson(path.join(dir, f)); if (r) out.push(runOut(f.slice(0, -5), r)); }
		return out;
	}

	async one(name, hist = 20) {
		const ent = this.jobs.get(name) || {}, job = ent.job;
		const runs = await this.runs(name, hist);
		const last = runs[0] || null, cur = this.running.get(name), paused = await this.paused(name);
		const status = !job ? 'unsynced' : cur ? 'running' : paused ? 'paused' : job.enabled === false ? 'disabled' : this.waiting.has(name) ? 'waiting' : !last ? 'new' : last.ok ? 'ok' : 'failed';
		const scheds = this.scheds(job);
		const fails = (() => { let n = 0; for (const r of runs) { if (r.ok) break; n++; } return n; })();
		return {
			name, synced: Boolean(job), error: ent.error || ent.unitError || null, status, paused, enabled: job?.enabled !== false,
			type: job?.type || '?', description: job?.description || '', schedule: scheds, manual: Boolean(job) && !scheds.length,
			model: job?.type === 'claude' ? job.model || null : null, cwd: job?.cwd || null, notify: job?.notify || null, timeout: job?.timeout || null,
			account: job?.type === 'claude' ? (() => { try { return this.accountOf(job); } catch { return null; } })() : null,
			warnings: jobWarnings(job, { chat: !this.units, cwd: job ? this.cwdOf(job) : null, home: this.home, protect: this.guardDirs(job) }), guard: job?.type === 'claude' ? ((print) => ({ untrusted: Boolean(job.untrusted_input), twoPass: Boolean(job.input_command), maxTurns: print ? maxTurnsOf(job) : null, maxCost: print ? job.max_cost_usd ?? null : null }))(Boolean(this.units) || needsPrint(job)) : null, // Guard: only the limits this clock applies (a chat run applies none; the warning says so, DJOB-3)
			...(job && !isHere(job.machine) ? { machine: (() => { try { const m = this.machineOf(job); return { id: m.id, name: m.name, online: m.online }; } catch { return { name: job.machine, missing: true }; } })(), waiting: this.waiting.get(name) || null } : {}),
			next: job && job.enabled && !paused && scheds.length ? (() => { const t = this.nextOf(job); return t ? Math.round(t / 1000) : null; })() : null,
			last, fails, history: runs.map((r) => ({ ok: r.ok, rc: r.rc, at: r.start, dur: r.duration, cost: r.cost })).reverse(),
			current: cur ? { id: cur.id, start: cur.start, log: cur.log } : null,
		};
	}

	async list() {
		await this.loaded; this.refresh();
		const names = await this.names();
		const jobs = await Promise.all(names.map((n) => this.one(n)));
		const spent = jobs.reduce((s, j) => s + j.history.filter((h) => h.at > this.now() - 7 * 864e5).reduce((a, h) => a + (h.cost || 0), 0), 0);
		const ms = this.units ? [] : this.chat?.machineProjects?.machines() || []; // where a claude job can run, for the page's picker
		return { jobs, ...(ms.length ? { machines: ms.map((m) => ({ id: m.id, name: m.name, online: m.online })) } : {}), now: this.now(), dir: this.dir, dry: false, backend: 'builtin', help: HELP(this.dir), week: { cost: Math.round(spent * 100) / 100 } };
	}

	async detail(name) {
		this.check(name); await this.loaded; this.refresh();
		if (!this.jobs.has(name)) throw fail(404, 'no such job');
		const j = await this.one(name, 50), ent = this.jobs.get(name);
		return { ...j, backend: 'builtin', runsDir: path.join(this.state, name, 'runs'), runs: await this.runs(name, 50), toml: ent.toml, tomlPath: path.join(this.dir, name, 'job.toml'), prompt: ent.job?.prompt || null, command: ent.job?.command || null, upcoming: await upcoming(j.schedule) };
	}

	async log(name, run, from) {
		this.check(name);
		let id = run; if (!id) id = this.running.get(name)?.id || (await this.runs(name, 1))[0]?.id;
		if (!id || !RUN_RE.test(id)) throw fail(404, 'no runs yet');
		const p = path.join(this.state, name, 'runs', `${id}.log`);
		let fh; try { fh = await fs.open(p, 'r'); } catch { throw fail(404, `that log is gone (the ${KEEP_RUNS} newest runs are kept)`); }
		try {
			const { size } = await fh.stat(), MAX = 96 << 10;
			const start = from != null && from >= 0 && from <= size ? Math.max(Number(from), size - MAX) : Math.max(0, size - MAX);
			const buf = Buffer.alloc(size - start); await fh.read(buf, 0, buf.length, start);
			return { id, path: p, size, from: start, cut: start > 0 && from == null, text: buf.toString('utf8'), done: await exists(p.replace(/\.log$/, '.json')) };
		} finally { await fh.close(); }
	}

	check(name) { if (!NAME_RE.test(String(name || ''))) throw fail(400, 'bad job name'); }

	async act(name, action, b = {}) {
		this.check(name); await this.loaded;
		if (action === 'save') await this.load(); else this.refresh(); // the buttons work from memory: a stalled share must not stall them
		const known = this.jobs.has(name);
		if (!known && action !== 'save') throw fail(404, 'no such job');
		if (action === 'run' && this.units) { const ent = this.jobs.get(name); if (!ent.job) throw fail(422, ent.error || 'this job.toml has errors'); if (ent.job.runner !== 'build') throw fail(409, 'this job belongs to cjob (runner = "cjob"); its timer is not build\'s'); await this.units.run(name).catch((e) => { throw fail(e.status || 502, e.message); }); }
		else if (action === 'stop' && this.units) await this.units.stop(name).catch((e) => { throw fail(e.status || 502, e.message); });
		else if (action === 'run') { if (this.running.has(name)) throw fail(409, 'already running'); const ent = this.jobs.get(name); if (!ent.job) throw fail(422, ent.error || 'this job.toml has errors'); const off = this.away(ent.job); if (off) throw fail(409, `${off.name} is offline: this job runs there. Try again when it is back.`); this.launch(name, 'manual'); }
		else if (action === 'stop') { const r = this.running.get(name); if (!r) throw fail(409, 'not running'); r.kill(); }
		else if (action === 'pause') { await fs.mkdir(path.join(this.state, name), { recursive: true }); await fs.writeFile(path.join(this.state, name, 'paused'), ''); await this.unwait(name); void this.syncUnits(name); }
		else if (action === 'resume') { await fs.rm(path.join(this.state, name, 'paused'), { force: true }); void this.syncUnits(name); }
		else if (action === 'save') return this.save(name, b.toml, { create: !known });
		else throw fail(400, 'unknown action');
		setTimeout(() => this.onChange(), 300);
		return { ok: true };
	}

	async save(name, toml, { create }) {
		if (typeof toml !== 'string' || !toml.trim() || toml.length > 100_000) throw fail(400, 'job.toml is empty or too big');
		const v = await this.validate(name, toml);
		if (!v.ok) throw fail(422, v.error);
		const dir = path.join(this.dir, name), file = path.join(dir, 'job.toml');
		const B = (p) => bounded(p, this.readTimeoutMs, 'the jobs folder');
		const down = () => fail(503, 'jobs folder unavailable');
		let mtime = null;
		try {
			if (!(await B(fs.stat(this.dir)).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; }))) { // never create the jobs folder (or the mount point above it) from here, unless it is build's own
				if (!this.makeDir) throw down();
				await B(fs.mkdir(this.dir));
			}
			if (create && (await B(exists(file)))) throw fail(409, 'a job with that name exists');
			await B(fs.mkdir(dir)).catch((e) => { if (e.code !== 'EEXIST') throw e; }); // the job's own folder only, never the path above it
			if (await B(exists(file))) await B(fs.copyFile(file, path.join(dir, '.job.toml.prev'))); // one step of undo, next to the file
			await B(fs.writeFile(file + '.tmp', toml)); await B(fs.rename(file + '.tmp', file));
			mtime = await B(fs.stat(file)).then((st) => st.mtimeMs, () => null);
		} catch (e) { throw e.status ? e : e.code === 'ETIMEDOUT' || e.code === 'ENOENT' ? down() : e; }
		this.gen++; // a reload that started before this Save must not overwrite it
		this.jobs.set(name, { job: v.job, error: null, toml, mtime }); await this.writeCache(name, { job: v.job, toml, mtime });
		this.onChange(); void this.syncUnits(name); this.syncWatchers();
		return { ok: true, job: v.job, sync: this.units ? 'saved; the timer follows in a moment' : 'saved; the schedule is live' };
	}

	async validate(name, toml) {
		try { this.check(name); } catch (e) { return { ok: false, error: e.message }; }
		const r = await parseToml(String(toml || ''));
		if (!r.ok) return { ok: false, error: r.error };
		try { const job = this.checkFull(name, r.data); if (this.chat?.machineProjects) this.machineOf(job); return { ok: true, job }; } catch (e) { return { ok: false, error: e.message }; }
	}
}

const runOut = (id, r) => ({ id, ok: Boolean(r.ok), rc: r.rc, trigger: r.trigger, start: Math.round((r.start || 0) * 1000), duration: r.duration, cost: r.cost_usd ?? null, turns: r.turns ?? null, summary: String(r.summary || '').slice(0, 2000), session: r.session_id || null, log: r.log, limit: r.limit || null });

// the next few times each schedule fires (the page's preview), like lib/jobs.mjs's systemd-analyze version
export async function upcoming(scheds, n = 3) { return (scheds || []).slice(0, 6).map((s) => calUpcoming(s, n)); }

export const HELP = (dir) => `Jobs are run by build itself: one folder per job under ${dir} with a job.toml (type = "cmd" runs a shell command; type = "claude" starts a build chat with the prompt). Schedules: systemd calendar ("daily", "Mon..Fri 08:00", "*:0/15", "Sat 10:00 Europe/London") or cron ("0 8 * * 1-5"); a list is allowed; none = manual only. Other keys (defaults as in cjob): description, cwd ("~"), timeout ("15min"), notify ("failure" | "always" | "never"), enabled (true), persistent (true: run once after build was down at the time), needs_nas (true: skip quietly while the NAS_PROBE command fails), env, and for claude jobs model ("sonnet"), permission_mode ("bypassPermissions"), effort, account, machine (a paired machine's name: the chat runs there, cwd is a path there; due while it is offline, it starts once when it is back), max_turns and max_cost_usd (a spend cap per run, in dollars). A claude job that reads mail, texts or web pages should set untrusted_input = true: it then needs allowed_tools (every other tool is refused) and gets a turn limit; input_command plus fields = { name = "string:200", urgent = "boolean", kind = ["a", "b"] } splits it in two passes, a first one with no tools that turns the command's output into those fields and the acting one that sees only the fields. Jobs with untrusted_input run on build's own computer only (not with machine). Unknown keys are refused. Edits are picked up as soon as the file is saved.`;
