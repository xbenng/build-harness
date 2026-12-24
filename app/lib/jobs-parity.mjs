// jobs-parity (cjob migration wave 0, plan 3.6): is every moved job (runner = "build") still running on time, and did cjob
// also run it after the move? Pure checks here; app/tools/jobs-parity.mjs is the hourly job around them.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parse, next } from './calendar.mjs';
import { parseToml, NAME_RE } from './jobs-builtin.mjs';
import { nasOk } from './job-exec.mjs';
import { RUN_ID } from './cjob-import.mjs';

const DAY = 864e5, MIN = 6e4, DAILY_GRACE = 10 * MIN;
const readJson = async (p) => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } }; // state-ok: run records, read only
const idMs = (id) => { const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(id); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };

/* The most recent scheduled time at or before `now`, and the gap to the one after it (the period). Several schedules merge.
   Looks back 2 days, then 9, 40, 400 (a monthly job). null = no schedule or none in range (manual only). */
export function lastDue(schedules, now) {
	const specs = []; for (const s of schedules) { try { specs.push(parse(s)); } catch {} }
	if (!specs.length) return null;
	const nextAny = (t) => specs.reduce((b, sp) => { const x = next(sp, t); return x != null && (b == null || x < b) ? x : b; }, null);
	for (const back of [2, 9, 40, 400]) {
		let t = nextAny(now - back * DAY), last = null, n = 0;
		while (t != null && t <= now && n++ < 100000) { last = t; t = nextAny(t); }
		if (last != null) return { last, period: t != null ? t - last : back * DAY };
	}
	return null;
}

// newest run's start (ms) of a job in jobs-state: the newest record or log id, or the newest log's mtime if later (a run still
// going has only a .log, and writes to it)
export async function lastRunMs(runsDir) {
	let files = []; try { files = await fs.readdir(runsDir); } catch { return null; }
	const ids = files.map((f) => f.replace(/\.(json|log)$/, '')).filter((i) => RUN_ID.test(i)).sort();
	if (!ids.length) return null;
	let best = idMs(ids.at(-1));
	const newestLog = files.filter((f) => f.endsWith('.log') && RUN_ID.test(f.slice(0, -4))).sort().at(-1);
	if (newestLog) { try { best = Math.max(best, (await fs.stat(path.join(runsDir, newestLog))).mtimeMs); } catch {} }
	return best;
}
// when the job moved (ms): the marker jobs-state/<name>/moved_at (epoch seconds, written by `cjob move`); without it the oldest
// build record that is neither imported nor a manual run (a hand-started test run says nothing about the timer having moved)
export async function movedAt(jobState) {
	try { const n = parseFloat(await fs.readFile(path.join(jobState, 'moved_at'), 'utf8')); if (Number.isFinite(n) && n > 0) return Math.floor(n * 1000); } catch {}
	const runs = path.join(jobState, 'runs');
	let files = []; try { files = (await fs.readdir(runs)).filter((f) => f.endsWith('.json') && RUN_ID.test(f.slice(0, -5))).sort(); } catch { return null; }
	for (const f of files) { const r = await readJson(path.join(runs, f)); if (r && !r.imported && r.trigger !== 'manual') return Number.isFinite(+r.start) ? Math.floor(+r.start * 1000) : idMs(f.slice(0, -5)); }
	return null;
}
// cjob run records that started after `since` (ms), newest first: [{ id, ms }]
export async function cjobRunsAfter(cjobRuns, since) {
	let files = []; try { files = (await fs.readdir(cjobRuns)).filter((f) => f.endsWith('.json') && RUN_ID.test(f.slice(0, -5))).sort().reverse(); } catch { return []; }
	const out = [];
	for (const f of files.slice(0, 50)) { const r = await readJson(path.join(cjobRuns, f)); const ms = r && Number.isFinite(+r.start) ? +r.start * 1000 : null; if (ms != null && ms > since) out.push({ id: f.slice(0, -5), ms }); else if (ms != null) break; }
	return out;
}

// every job with runner = "build" and enabled != false: [{ name, schedule: [..], mtime, needsNas }]. An unreadable JOBS_DIR throws:
// a monitor that cannot see its jobs must fail, not report all well.
export async function movedJobs(jobsDir) {
	const ents = await fs.readdir(jobsDir, { withFileTypes: true });
	const out = [];
	for (const e of ents) {
		if (!e.isDirectory() || !NAME_RE.test(e.name)) continue;
		const f = path.join(jobsDir, e.name, 'job.toml');
		let text, st; try { [text, st] = [await fs.readFile(f, 'utf8'), await fs.stat(f)]; } catch { continue; }
		const r = await parseToml(text); // raw keys: checkJob may not know `runner` yet
		if (!r.ok || r.data.runner !== 'build' || r.data.enabled === false) continue;
		const s = r.data.schedule; out.push({ name: e.name, schedule: s == null ? [] : Array.isArray(s) ? s : [s], mtime: st.mtimeMs, needsNas: r.data.needs_nas !== false });
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

/* { found, notes } for every moved job. found: [{ name, kind: 'overdue'|'double', msg, upto? }]; healthy jobs produce none.
   overdue: the newest run (a record, or a log still being written: its id and its mtime both count) is older than the latest
   scheduled time by more than 2x the period, i.e. two or more times missed; for a period of a day or more by more than 10 min, and
   only once that time is itself 10 min past (so a run about to start is not flagged). A job never run counts from its job.toml's
   mtime. Paused jobs are left alone. While the NAS probe fails, needs_nas jobs are not flagged (their skipped runs leave no record).
   double: cjob runs that started after max(moved, seen[name]); `seen` = the newest double run already pushed, so each new one
   is a finding once and the finding clears. `upto` = the newest such run (ms).
   Throws when jobsDir is unreadable, or jobs-state has job folders but no moved job is found (a wrong JOBS_DIR). */
export async function check({ jobsDir, state, cjobDir, now = Date.now(), nasProbe = '', home = '', seen = {} }) {
	const found = [], notes = [], jobs = await movedJobs(jobsDir);
	if (!jobs.length) {
		let dirs = []; try { dirs = (await fs.readdir(state, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name !== 'jobs-parity' && NAME_RE.test(e.name)).map((e) => e.name); } catch {}
		if (dirs.length) throw new Error(`no job with runner = "build" in ${jobsDir}, but ${state} has ${dirs.length} job folder(s) (${dirs.slice(0, 3).join(', ')}${dirs.length > 3 ? ', …' : ''}): wrong JOBS_DIR?`);
	}
	let nas = null; // probed once, only if a needs_nas job would be flagged
	for (const j of jobs) {
		const js = path.join(state, j.name), runs = path.join(js, 'runs');
		const paused = await fs.access(path.join(js, 'paused')).then(() => true, () => false);
		const due = lastDue(j.schedule, now);
		if (due && !paused) {
			const thr = due.period >= DAY ? DAILY_GRACE : 2 * due.period, ran = await lastRunMs(runs), lastRun = ran ?? j.mtime;
			if (due.last - lastRun > thr && (due.period < DAY || now - due.last > DAILY_GRACE)) {
				if (j.needsNas && nas == null) nas = await nasOk(nasProbe, home);
				if (j.needsNas && nas === false) notes.push(`${j.name}: looks overdue, but the NAS probe fails: not flagged`);
				else found.push({ name: j.name, kind: 'overdue', msg: `${j.name} is overdue: due ${new Date(due.last).toISOString().slice(0, 16)}Z, ${ran == null ? 'never run since installed' : `last run ${new Date(ran).toISOString().slice(0, 16)}Z`}` });
			}
		}
		const moved = await movedAt(js);
		if (moved != null && cjobDir) {
			const dup = await cjobRunsAfter(path.join(cjobDir, j.name, 'runs'), Math.max(moved, seen[j.name] || 0));
			if (dup.length) found.push({ name: j.name, kind: 'double', upto: dup[0].ms, msg: `${j.name} also ran under cjob after it moved (${dup.length} new run${dup.length > 1 ? 's' : ''}, newest ${dup[0].id}): is its cjob timer still on?` });
		}
	}
	return { found, notes };
}
