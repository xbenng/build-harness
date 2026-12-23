#!/usr/bin/env node
// build-job: run build's scheduled jobs without the server (lane 2 of the cjob migration, 2026-12-01; cjob's `exec_job()` ported).
//   build-job exec <name> [--trigger timer|manual] [--force]   run ONE job end to end and exit with its exit code. This is what the
//                                       systemd timers start (lib/jobs-systemd.mjs), so a run needs no build server.
//   build-job sync [<name>]                      write the timers for every job with runner = "build" (what the server does on start and on edits)
//   build-job run <name> | stop <name>  systemctl --user start --no-block | stop <prefix>@<name>
// Folders: DATA_DIR (default: the app's data folder) and JOBS_DIR (default DATA_DIR/jobs), read through lib/config.mjs.
// exec: job.toml is read from JOBS_DIR with a timeout (the folder is on the NAS) and a checked copy is kept in DATA_DIR/jobs-state/<name>/job.json;
// when the NAS read fails or times out that copy is used. The run, its record and its prune are lib/job-exec.mjs's, shared with the
// server clock. A "claude" job (lane 3) runs `claude -p` as cjob did, in the account's config folder (lib/job-exec.mjs runClaudeJob); an ok run's transcript is
// then archived and tagged origin 'job' through the control socket (best effort; the server's start-up catch-up covers a build that was down).
// A job that wakes an existing chat (`session`) is refused by checkJob. The push rules are cjob's (pushArgs); a failure push that did not
// arrive is recorded (pushed: false) and sent again by the next run or the server's start (job-exec.mjs catchUpPushes).
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkJob, parseToml, accountOf, NAME_RE } from '../lib/jobs-builtin.mjs';
import { stamp, bounded, cwdOf, nasOk, runCmd, runClaudeJob, accountList, accountSpec, openLog, finishRun, lastRun, markPushed, pushArgs, takeManual } from '../lib/job-exec.mjs';
import { JobUnits, loadAll } from '../lib/jobs-systemd.mjs';
import { api } from './build-mcp.mjs';
import { serverPush } from './server-push.mjs';
import { DATA_DIR, JOBS_DIR, NAS_PROBE, CTL_SOCKET, jobsUnitConfig } from '../lib/config.mjs'; import { scheduledSettings } from '../lib/compaction.mjs';

const pathsFor = () => { const dataDir = DATA_DIR; return { dataDir, jobsDir: JOBS_DIR || path.join(dataDir, 'jobs'), stateDir: path.join(dataDir, 'jobs-state') }; };

/* The job: job.toml from JOBS_DIR (every call bounded by a timer: a stalled share hangs open/stat/read for good), checked, cached as
   STATE/<name>/job.json. The cache stands in only when the folder itself is unavailable (timeout, EIO, ESTALE ...): a job.toml that is
   gone (ENOENT) or broken is an error, never a reason to keep running an old copy. */
// a job with machine runs a chat on a paired machine, which only build's own clock can start; this runner would run it here instead
// (public sync review 2026-12-22: a timer left from before machine was added kept firing). Refused, as jobs-builtin evalJob does under units.
const localOnly = (name, job) => { if (job.machine != null && String(job.machine).trim().toLowerCase() !== 'local') throw new Error(`${name}: machine = "${job.machine}" needs build's own clock (JOBS_CLOCK=systemd runs jobs on this computer); not run`); return job; };

export async function loadJob(name, { jobsDir, stateDir, readTimeoutMs = 15_000, warn = () => {} }) {
	const cache = path.join(stateDir, name, 'job.json'), file = path.join(jobsDir, name, 'job.toml');
	let toml = null, mtime = null;
	try { toml = await bounded(fs.readFile(file, 'utf8'), readTimeoutMs, `reading ${file}`); mtime = await bounded(fs.stat(file), readTimeoutMs, `stat ${file}`).then((st) => st.mtimeMs, () => null); }
	catch (e) {
		// ENOENT means "deleted" only while the jobs folder itself answers; with the share unmounted the whole path is ENOENT, and that is the cache's case
		if (e.code === 'ENOENT' && (await bounded(fs.stat(jobsDir), readTimeoutMs, `stat ${jobsDir}`).then(() => true, () => false))) throw new Error(`${file} does not exist (the job was deleted?)`);
		let raw; try { raw = JSON.parse(await fs.readFile(cache, 'utf8')).job; if (!raw) throw new Error('empty'); } catch { throw new Error(`cannot read ${file} (${e.message}) and there is no cached copy`); }
		warn(`[build-job] ${name}: job.toml unreadable (${e.message}); using the cached copy`);
		return { job: localOnly(name, checkJob(name, raw)), source: 'cache' };
	}
	const r = await parseToml(toml);
	if (!r.ok) throw new Error(r.error);
	const job = localOnly(name, checkJob(name, r.data));
	// the cache is jobs-builtin.mjs's own (STATE/<name>/job.json = { job, toml, mtime }), refreshed here too so a run keeps it current
	try { await fs.mkdir(path.dirname(cache), { recursive: true }); await fs.writeFile(cache + '.tmp', JSON.stringify({ job, toml, mtime })); await fs.rename(cache + '.tmp', cache); } catch {}
	return { job, source: 'toml' };
}

// the push goes to the running build (its router; sw JOBS_NOTIFY). -> false when it did not arrive (build down or restarting, or the
// router reached nothing): finish() records that, and the next run or the server's start sends it again. The run itself is unaffected.
const sendPush = async (args, failed = false) => {
	try { const r = await serverPush(args, { failed }); if (r?.reached === 0) { console.error(`[build-job] push reached nothing (kept for later): ${args[1] || ''}`); return false; } return true; }
	catch (e) { console.error(`[build-job] push not sent (build not reachable: ${e.message}; kept for later): ${args[1] || ''}`); return false; }
};
const poke = async () => { if (CTL_SOCKET) try { await api('POST', '/api/jobs/poke', {}, CTL_SOCKET, 2000); } catch {} }; // best effort: build may be down
// tell build a claude run's transcript is a job chat: archive it, tag origin 'job', lock a guarded one (POST /api/jobs/chat-mark). Best effort: build may be
// down (its start-up catch-up reads the run records); -> null, or why it failed (the caller logs it)
const markChat = async (m, sock = CTL_SOCKET) => { if (!sock) return null; try { await api('POST', '/api/jobs/chat-mark', m, sock, 5000); return null; } catch (e) { return e.message || String(e); } };
const rcOf = (r) => (r.ok ? 0 : r.rc > 0 && r.rc < 256 ? r.rc : 1);

/* Run one job. -> the exit code (the job's rc; 0 for a quiet skip). opts: trigger ('timer' | 'manual'; default: manual when a run by hand left its marker),
   force (run a job whose runner is "cjob"), home, paths ({ jobsDir, stateDir }), readTimeoutMs, nasProbe, out (where messages go), push/pokeFn (tests).
   The signal handlers are in place before anything is read or opened, so a stop at any point still ends in a record. */
export async function execJob(name, opts = {}) {
	const out = opts.out || ((m) => console.error(m));
	if (!NAME_RE.test(String(name || ''))) { out(`build-job: bad job name "${name}"`); return 2; }
	const run = { id: null, stopped: false, kill: () => { run.stopped = true; } };
	const onSig = () => run.kill();
	process.on('SIGTERM', onSig); process.on('SIGINT', onSig);
	try { return await execInner(name, opts, run, out); }
	catch (e) { out(`build-job: ${name}: ${e.stack || e.message}`); return 1; }
	finally { process.off('SIGTERM', onSig); process.off('SIGINT', onSig); }
}

async function execInner(name, opts, run, out) {
	const home = opts.home || os.homedir(), P = { ...pathsFor(), ...opts.paths }, push = opts.push || sendPush, pokeFn = opts.pokeFn || poke, markFn = opts.markFn || ((m) => markChat(m, opts.ctlSocket ?? CTL_SOCKET));
	const trigger = opts.trigger || ((await takeManual(P.stateDir, name)) ? 'manual' : 'timer');
	const start = Date.now(), id = stamp(start); run.id = id;
	// a record for a run that did not get as far as running the command (the log is opened first, its errors recorded, never thrown)
	const open = async () => { const o = await openLog(P.stateDir, name, id); o.log.on('error', (e) => out(`build-job: ${name}: log write failed: ${e.message}`)); return o; };
	const finish = async (o, rec, job) => {
		// a failure whose push never arrived counts as "was ok": this failure pushes (and a success after it is no "recovered")
		const prev = await lastRun(o.dir), prevOk = prev.ok == null ? null : prev.ok || prev.owed;
		const result = await finishRun({ dir: o.dir, id, logPath: o.logPath, log: o.log, trigger, start, end: Date.now(), rec });
		// an ok claude run's chat is filed away; a failed or timed-out one stays visible in the sidebar for Ben to see. A guarded run's (untrusted_input) is
		// marked on every outcome, so continuing it is refused (lib/job-chats.mjs); its first pass keeps no transcript. extract.session: records from before 12-23
		if (((result.ok && result.account) || result.guarded) && !rec.skipped) for (const session of new Set([result.extract?.session, result.session_id].filter(Boolean))) { const why = await markFn({ session, account: result.account, cwd: result.cwd || null, job: name, at: start, ...(result.ok ? {} : { ok: false }), ...(result.guarded ? { guarded: true } : {}) }); if (why) out(`build-job: ${name}: could not mark its run's chat ${session} (${why}); build's start-up catch-up tries again`); }
		if (!rec.skipped) { const args = pushArgs(name, job, result, prevOk); if (args) { const sent = await push(args, !result.ok); if (!result.ok) await markPushed(o.dir, id, sent !== false, args); } }
		await pokeFn();
		return rcOf(result);
	};
	let loaded;
	try { loaded = await loadJob(name, { ...P, readTimeoutMs: opts.readTimeoutMs, warn: out }); }
	catch (e) { // a job that cannot be loaded fails like any run: a record, and a push by the normal rules (failure notifications default on)
		out(`build-job: ${name}: ${e.message}`);
		const o = await open(); o.log.write(`[build] ${e.message}\n`);
		await finish(o, { ok: false, rc: 2, summary: clipMsg(e.message) }, { notify: 'failure' });
		return 2;
	}
	const job = loaded.job;
	if (job.runner !== 'build' && !opts.force) { out(`build-job: ${name} has runner = "${job.runner}", not "build"; its timer belongs to ${job.runner}. Refusing (--force overrides)`); return 3; }
	const nas = !job.needs_nas || (await nasOk(opts.nasProbe ?? NAS_PROBE, home));
	if (!nas && trigger !== 'manual') { out(`[build-job] ${name}: NAS unreachable; skipping`); return 0; } // as cjob: no record, no push
	const o = await open();
	await pokeFn();
	let rec;
	if (run.stopped) { o.log.write('[build] stopped before it started\n'); rec = { ok: false, rc: 143, summary: 'stopped' }; }
	else if (!nas) { o.log.write('[build] NAS unreachable (the NAS_PROBE command failed); skipped\n'); rec = { ok: true, rc: 0, summary: 'skipped: NAS unreachable', skipped: true }; }
	else {
		const cwd = cwdOf(job, home);
		// the job's account and its config folder (G6): `account`, else env.CLAUDE_CONFIG_DIR matched to a profile; no ACCOUNTS setting = the one default profile
		const claudeRec = async (o) => {
			let account, cfgDir; const accts = opts.accounts || await accountList(P.dataDir, { home });
			try { const names = accts.map((a) => a.name); account = accountOf(job, { accounts: names, accountDirs: Object.fromEntries(accts.map((a) => [a.name, a.dir])), home }); }
			catch (e) { o.log.write(`[build] ${e.message}\n`); return { ok: false, rc: 2, summary: e.message }; }
			if (account) { const a = accts.find((x) => x.name === account); if (!a) { const m = `unknown account "${account}" (have: ${accts.map((x) => x.name).join(', ')})`; o.log.write(`[build] ${m}\n`); return { ok: false, rc: 2, summary: m }; } cfgDir = a.dir; }
			return runClaudeJob({ name, job, cwd, log: o.log, run, account, cfgDir, settings: await scheduledSettings(P.dataDir), protect: [P.jobsDir, P.stateDir, P.dataDir], home, beforeAct: async (session) => { const why = await markFn({ session, account, cwd, job: name, guarded: true, pending: true }); if (why) throw new Error(why); }, ...(opts.claude ? { claude: opts.claude } : {}) });
		};
		if (!(await bounded(fs.access(cwd), 15_000, 'cwd check').then(() => true, () => false))) { o.log.write(`[build] cwd ${cwd} does not exist\n`); rec = { ok: false, rc: -1, summary: `cwd ${cwd} does not exist` }; }
		else try { rec = job.type === 'claude' ? await claudeRec(o) : await runCmd({ name, job, cwd, log: o.log, run, nice: false }); } catch (e) { o.log.write(`\n[build] ${e.message}\n`); rec = { ok: false, rc: -1, summary: e.message }; }
	}
	return finish(o, rec, job);
}
const clipMsg = (m) => String(m).slice(0, 300);

const unitsFor = async (home = os.homedir()) => { const P = pathsFor(); return new JobUnits({ ...jobsUnitConfig(), accounts: accountSpec(await accountList(P.dataDir, { home })), dataDir: P.dataDir, jobsDir: P.jobsDir, stateDir: P.stateDir }); };

export async function main(argv) {
	const [cmd, ...rest] = argv, args = [];
	let trigger, force = false;
	for (let i = 0; i < rest.length; i++) { if (rest[i] === '--force') force = true; else if (rest[i] === '--trigger') trigger = rest[++i]; else args.push(rest[i]); }
	const name = args[0];
	if (trigger && !['timer', 'manual'].includes(trigger)) { console.error('build-job: --trigger is timer or manual'); return 2; }
	if (cmd === 'exec' && name) return execJob(name, { trigger, force });
	if (cmd === 'sync') {
		const P = pathsFor(), only = name && NAME_RE.test(name) ? name : null;
		if (name && !only) { console.error(`build-job: bad job name "${name}"`); return 2; }
		let entries; try { entries = await loadAll(P.jobsDir, P.stateDir, { only }); } catch (e) { console.error(`build-job: cannot list the jobs, nothing changed: ${e.message}`); return 1; }
		const r = await (await unitsFor()).sync(entries, { only });
		if (!r) { console.error('build-job: sync failed (see the log above)'); return 1; }
		// what failed: a schedule or claude refusal from the sync, or a job.toml that is broken or unreadable
		const failed = new Set([...Object.keys(r.errors), ...entries.filter((e) => e.error).map((e) => e.name)]);
		if (r.refused) console.error(`build-job: ${r.refused}`);
		for (const n of failed) console.error(`build-job: ${n}: ${r.errors[n] || entries.find((e) => e.name === n)?.error}`);
		console.log(`synced: ${r.written.length} written, ${r.removed.length} removed, ${r.enabled.length} enabled, ${r.disabled.length} disabled, ${r.restarted.length} restarted`);
		// `sync <name>`: that job's result alone (another job's error must not fail it: cjob move rolls back on non-zero). `sync`: fails only when every job failed.
		return only ? (failed.has(only) ? 1 : 0) : (r.refused || (entries.length && failed.size >= entries.length) ? 1 : 0);
	}
	if ((cmd === 'run' || cmd === 'stop') && name) { try { await (await unitsFor())[cmd](name); console.log(`${cmd}: ${name}`); return 0; } catch (e) { console.error(`build-job: ${e.message}`); return 1; } }
	console.error('usage: build-job exec <name> [--trigger timer|manual] [--force] | sync | run <name> | stop <name>');
	return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((rc) => { process.exitCode = rc; setTimeout(() => process.exit(rc), 50).unref(); }, (e) => { console.error(`build-job: ${e.stack || e.message}`); process.exit(1); });
