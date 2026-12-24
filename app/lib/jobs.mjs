// Scheduled jobs (Ben, 2026-11-17: "prototype schedule job management (build harness and cjob)").
// cjob (workspace/tools/cjob) stays the owner of jobs: job.toml in JOBS_DIR is the truth, `cjob sync` writes the timers,
// `cjob exec` (the cjob@ unit) records each run under STATE/<name>/runs/<ts>.{json,log}. This module only READS those files
// and systemd's timer list, and acts through the same doors the CLI uses:
//   run     systemctl --user start --no-block cjob@<name>.service   (= cjob run)
//   stop    systemctl --user stop cjob@<name>.service
//   pause   cjob pause <name> / cjob resume <name>
//   save    the new job.toml is checked by cjob's own load_job() and `systemd-analyze calendar` in a temporary copy of
//           JOBS_DIR first, then written, then `cjob sync` (which validates everything again and rewrites the timers)
// Every command is execFile with an argv array (no shell). JOBS_DRYRUN=1 (test instances) logs the action instead of
// running it, because `cjob sync` against a sandbox JOBS_DIR would disable every real timer.
import { promises as fs, existsSync, watch } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { baseEnv } from './bootenv.mjs';

const HOME = os.homedir();
export const JOBS_DIR = process.env.CJOB_JOBS || '';
export const STATE = process.env.CJOB_STATE || path.join(HOME, '.local/state/cjob');
const CJOB = process.env.CJOB_BIN || path.join(HOME, '.local/bin/cjob');
const DRY = process.env.JOBS_DRYRUN === '1';
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RUN_RE = /^\d{8}-\d{6}$/;

const sh = (cmd, args, { timeout = 30_000, env } = {}) => new Promise((resolve) => execFile(cmd, args, { timeout, killSignal: 'SIGKILL', maxBuffer: 4 << 20, env: env || baseEnv() }, (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout || ''), err: String(stderr || '') })));
const readJson = async (p) => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } }; // state-ok: job.json and run records, read only (jobs are saved as job.toml)
const fail = (status, message) => Object.assign(new Error(message), { status });

// cjob's own validator, so build and the CLI can never disagree about what a valid job is
const VALIDATE = `
import importlib.machinery, importlib.util, json, subprocess, sys
spec = importlib.util.spec_from_loader("cjob", importlib.machinery.SourceFileLoader("cjob", sys.argv[1]))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
try:
    job = m.load_job(sys.argv[2])
    for s in m.schedules(job):
        if subprocess.run(["systemd-analyze", "calendar", s], capture_output=True).returncode:
            raise ValueError(f"bad schedule {s!r} (systemd OnCalendar syntax)")
    print(json.dumps({"ok": True, "job": job}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}))
`;

export class Jobs {
	// titleOf(sessionId): a chat's title, for jobs that wake an existing chat (session = "<id>")
	constructor({ onChange = () => {}, titleOf = () => null } = {}) { this.onChange = onChange; this.titleOf = titleOf; this.timersAt = 0; this.timers = null; if (JOBS_DIR) this.watch(); } // CJOB_JOBS unset = no jobs panel, nothing watched

	// a run starting or ending writes into STATE/<name>/runs: tell open pages (debounced), no polling needed for the list
	watch() {
		let t = 0; const poke = () => { clearTimeout(t); t = setTimeout(() => { this.timersAt = 0; this.onChange(); }, 400); };
		try { watch(STATE, { recursive: true }, poke); } catch (e) { console.error('[jobs] watch', e.message); }
	}

	async names() {
		const out = new Set(); if (!JOBS_DIR) return [];
		for (const [dir, file] of [[JOBS_DIR, 'job.toml'], [STATE, 'job.json']]) {
			let ents = []; try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch {}
			for (const e of ents) if (e.isDirectory() && NAME_RE.test(e.name) && existsSync(path.join(dir, e.name, file))) out.add(e.name);
		}
		return [...out].sort();
	}

	// one systemctl call for every timer and one for running units, cached 5 s
	// concurrent callers share one lookup in flight (a hung user manager must not pile up systemctl processes)
	systemd() {
		if (this.timers && Date.now() - this.timersAt < 5000) return Promise.resolve(this.timers);
		return (this.sdP ||= this.lookup().finally(() => { this.sdP = null; }));
	}
	async lookup() {
		const [t, u] = await Promise.all([
			sh('systemctl', ['--user', 'list-timers', 'cjob-*', '--all', '-o', 'json']),
			sh('systemctl', ['--user', 'list-units', 'cjob@*', '--all', '--plain', '--no-legend']),
		]);
		const timers = {}, running = new Set(), failedUnit = new Set();
		if (!u.ok && Date.now() - (this.failLogged || 0) > 60_000) { this.failLogged = Date.now(); console.error('[jobs] systemctl list-units cjob@* failed: running jobs unknown', (u.err || '').trim().slice(0, 200)); }
		try { for (const x of JSON.parse(t.out || '[]')) { const n = x.unit.replace(/^cjob-|\.timer$/g, ''); timers[n] = { next: x.next ? Math.round(x.next / 1000) : null, last: x.last ? Math.round(x.last / 1000) : null }; } } catch {}
		for (const l of u.out.split('\n')) { const m = /^cjob@([a-z0-9-]+)\.service\s+\S+\s+(\S+)\s+(\S+)/.exec(l.trim()); if (!m) continue; if (m[2] === 'active' || m[2] === 'activating') running.add(m[1]); if (m[2] === 'failed') failedUnit.add(m[1]); }
		this.timers = { timers, running, failedUnit }; this.timersAt = Date.now();
		return this.timers;
	}

	// what a deploy restart waits for (deploy.sh reads /healthz busy[]; Ben, 2026-12-01: "make deploy job aware"): every running
	// job, in the shape of ChatManager.busy(). A cjob run has its own unit, but one may lean on build (memory-dream-chats uses
	// the control socket, cjob's wake jobs send through build), so all of them count. Test instances (JOBS_DRYRUN) report none:
	// they read the real user manager and would wait on Ben's live jobs.
	// At most BUSY_WAIT_MS: deploy.sh gives /healthz 10 s and reads silence as "build is down, restart it", so a slow user
	// manager must never hold /healthz up; past the limit it answers from the last lookup (reviewer, 2026-12-01).
	async busy() {
		if (DRY) return [];
		let t; const late = new Promise((r) => { t = setTimeout(() => r(null), this.busyWaitMs ?? BUSY_WAIT_MS); t.unref?.(); });
		const s = await Promise.race([this.systemd(), late]).finally(() => clearTimeout(t));
		return busyRows(s ? s.running : this.timers?.running);
	}
	// the last known running jobs, no lookup (the page's restart bar, restartInfo() in lib/restart-hold.mjs)
	busyCached() { return DRY ? [] : busyRows(this.timers?.running); }

	async runs(name, limit = 30) {
		const dir = path.join(STATE, name, 'runs');
		let files = []; try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, limit); } catch {}
		const out = [];
		for (const f of files) { const r = await readJson(path.join(dir, f)); if (r) out.push(runOut(f.slice(0, -5), r)); }
		return out;
	}

	// a run in progress has its .log but not yet its .json
	async current(name) {
		const dir = path.join(STATE, name, 'runs');
		try { const logs = (await fs.readdir(dir)).filter((f) => f.endsWith('.log')).sort(); const last = logs.at(-1); if (last && !existsSync(path.join(dir, last.replace(/\.log$/, '.json')))) { const st = await fs.stat(path.join(dir, last)); return { id: last.slice(0, -4), start: st.birthtimeMs || st.ctimeMs, log: path.join(dir, last) }; } } catch {}
		return null;
	}

	async one(name, sd, hist = 20) {
		const job = await readJson(path.join(STATE, name, 'job.json'));
		const synced = Boolean(job);
		const paused = existsSync(path.join(STATE, name, 'paused'));
		const runs = await this.runs(name, hist);
		const last = runs[0] || null, running = sd.running.has(name);
		const real = runs.find((r) => !r.skipped); // a skipped run (wake jobs) says nothing about health: it must not hide a failure
		const status = !synced ? 'unsynced' : running ? 'running' : paused ? 'paused' : job.enabled === false ? 'disabled' : !last ? 'new' : real && !real.ok ? 'failed' : last.skipped ? 'skipped' : 'ok';
		// a claude job with session = "<id>" wakes that existing chat with its prompt (cjob, 2026-12-01) instead of a new claude -p
		const wake = job?.type === 'claude' && job.session ? { session: job.session, title: safeTitle(this.titleOf, job.session), ifBusy: job.if_busy || 'queue', ifAsking: job.if_asking || 'send', ifGone: job.if_gone || 'new' } : null;
		const scheds = !job?.schedule ? [] : Array.isArray(job.schedule) ? job.schedule : [job.schedule];
		const fails = (() => { let n = 0; for (const r of runs) { if (r.skipped) continue; if (r.ok) break; n++; } return n; })();
		return {
			name, synced, status, paused, enabled: job?.enabled !== false,
			type: job?.type || '?', description: job?.description || '', schedule: scheds, manual: synced && !scheds.length,
			model: job?.type === 'claude' ? job.model : null, wake, cwd: job?.cwd || null, notify: job?.notify || null, timeout: job?.timeout || null,
			account: accountOf(job), next: sd.timers[name]?.next || null,
			last, fails, history: runs.map((r) => ({ ok: r.ok, rc: r.rc, at: r.start, dur: r.duration, cost: r.cost, ...(r.skipped ? { skipped: true } : {}) })).reverse(),
			current: running ? await this.current(name) : null,
		};
	}

	async list() {
		const [names, sd] = await Promise.all([this.names(), this.systemd()]);
		const jobs = await Promise.all(names.map((n) => this.one(n, sd)));
		const spent = jobs.reduce((s, j) => s + j.history.filter((h) => h.at > Date.now() - 7 * 864e5).reduce((a, h) => a + (h.cost || 0), 0), 0);
		return { jobs, now: Date.now(), dir: JOBS_DIR, dry: DRY, week: { cost: Math.round(spent * 100) / 100 } };
	}

	async detail(name) {
		this.check(name);
		const sd = await this.systemd();
		const j = await this.one(name, sd, 50);
		let toml = null; try { toml = await fs.readFile(path.join(JOBS_DIR, name, 'job.toml'), 'utf8'); } catch {}
		const job = await readJson(path.join(STATE, name, 'job.json'));
		return { ...j, runs: await this.runs(name, 50), toml, tomlPath: path.join(JOBS_DIR, name, 'job.toml'), prompt: job?.prompt || null, command: job?.command || null, upcoming: await upcoming(j.schedule) };
	}

	// the tail of one run's log (or the running one's); 'from' lets a following page fetch only what was appended
	async log(name, run, from) {
		this.check(name);
		let id = run; if (!id) { const c = await this.current(name); id = c?.id || (await this.runs(name, 1))[0]?.id; }
		if (!id || !RUN_RE.test(id)) throw fail(404, 'no runs yet');
		const p = path.join(STATE, name, 'runs', `${id}.log`);
		let fh; try { fh = await fs.open(p, 'r'); } catch { throw fail(404, 'that log is gone (cjob keeps the 200 newest runs)'); }
		try {
			const { size } = await fh.stat(), MAX = 96 << 10;
			const start = from != null && from >= 0 && from <= size ? Math.max(Number(from), size - MAX) : Math.max(0, size - MAX);
			const buf = Buffer.alloc(size - start); await fh.read(buf, 0, buf.length, start);
			return { id, path: p, size, from: start, cut: start > 0 && from == null, text: buf.toString('utf8'), done: existsSync(p.replace(/\.log$/, '.json')) };
		} finally { await fh.close(); }
	}

	check(name) { if (!NAME_RE.test(String(name || ''))) throw fail(400, 'bad job name'); }

	async act(name, action, b = {}) {
		this.check(name);
		const known = (await this.names()).includes(name);
		if (!known && action !== 'save') throw fail(404, 'no such job');
		const doit = async (cmd, args) => {
			if (DRY) { console.log('[jobs] dry run:', cmd, args.join(' ')); return { ok: true, out: '', err: '' }; }
			const r = await sh(cmd, args, { timeout: 60_000 }); if (!r.ok) throw fail(500, (r.err || r.out || 'failed').trim().split('\n').slice(-3).join('\n')); return r;
		};
		if (action === 'run') { if ((await this.systemd()).running.has(name)) throw fail(409, 'already running'); await doit('systemctl', ['--user', 'start', '--no-block', `cjob@${name}.service`]); }
		else if (action === 'stop') await doit('systemctl', ['--user', 'stop', '--no-block', `cjob@${name}.service`]);
		else if (action === 'pause' || action === 'resume') await doit(CJOB, [action, name]);
		else if (action === 'save') return this.save(name, b.toml, { create: !known });
		else throw fail(400, 'unknown action');
		this.timersAt = 0; setTimeout(() => this.onChange(), 600);
		return { ok: true };
	}

	// write a job.toml (edit or new): checked first in a throwaway copy, so a bad file never reaches JOBS_DIR or the timers
	async save(name, toml, { create }) {
		if (typeof toml !== 'string' || !toml.trim() || toml.length > 100_000) throw fail(400, 'job.toml is empty or too big');
		const v = await this.validate(name, toml);
		if (!v.ok) throw fail(422, v.error);
		const dir = path.join(JOBS_DIR, name), file = path.join(dir, 'job.toml');
		if (create && existsSync(file)) throw fail(409, 'a job with that name exists');
		if (DRY) { console.log('[jobs] dry run: write', file, `(${toml.length} chars), cjob sync`); return { ok: true, dry: true, job: v.job }; }
		await fs.mkdir(dir, { recursive: true });
		if (existsSync(file)) await fs.copyFile(file, path.join(dir, '.job.toml.prev')); // one step of undo, next to the file
		await fs.writeFile(file + '.tmp', toml); await fs.rename(file + '.tmp', file);
		const r = await sh(CJOB, ['sync'], { timeout: 90_000 });
		this.timersAt = 0; this.onChange();
		return { ok: r.ok, job: v.job, sync: (r.out + r.err).trim() };
	}

	async validate(name, toml) {
		this.check(name);
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'build-cjob-'));
		try {
			await fs.mkdir(path.join(tmp, name)); await fs.writeFile(path.join(tmp, name, 'job.toml'), toml);
			const r = await sh('python3', ['-I', '-c', VALIDATE, CJOB, name], { env: { ...baseEnv(), CJOB_JOBS: tmp, CJOB_STATE: path.join(tmp, '_state') } });
			try { return JSON.parse(r.out.trim().split('\n').at(-1)); } catch { return { ok: false, error: (r.err || 'could not check the file').trim().split('\n').at(-1) }; }
		} finally { await fs.rm(tmp, { recursive: true, force: true }); }
	}
}

const BUSY_WAIT_MS = 3000;
const busyRows = (running) => [...(running || [])].sort().map((n) => ({ id: `job:${n}`, title: `job ${n}`, why: 'scheduled job running' }));
const runOut = (id, r) => ({ id, ok: Boolean(r.ok), rc: r.rc, trigger: r.trigger, start: Math.round((r.start || 0) * 1000), duration: r.duration, cost: r.cost_usd ?? null, turns: r.turns ?? null, summary: String(r.summary || '').slice(0, 2000), session: r.session_id || null, log: r.log, ...(r.wake ? { wake: true } : {}), ...(r.skipped ? { skipped: String(r.skipped) } : {}), ...(r.timed_out ? { timedOut: true } : {}) });
const safeTitle = (f, id) => { try { return f(id) || null; } catch { return null; } };
// claude jobs on another account carry CLAUDE_CONFIG_DIR in env (acme-daily: ~/.claude-work)
const accountOf = (job) => { const d = job?.env?.CLAUDE_CONFIG_DIR; if (!d) return job?.type === 'claude' ? 'personal' : null; const m = /\.claude-([a-z0-9-]+)\/?$/.exec(d); return m ? m[1] : d; };

// the next few times a schedule fires, from systemd itself
export async function upcoming(scheds, n = 3) {
	const out = [];
	for (const s of (scheds || []).slice(0, 6)) {
		const r = await sh('systemd-analyze', ['calendar', `--iterations=${n}`, s], { timeout: 5000 });
		const norm = /Normalized form:\s*(.+)/.exec(r.out)?.[1]?.trim() || null;
		const times = [...r.out.matchAll(/(?:Next elapse|Iteration #\d+):\s*(.+)/g)].map((m) => m[1].trim()).filter((x) => x !== 'never');
		const local = [...r.out.matchAll(/\(in UTC\):\s*(.+)/g)].map((m) => Date.parse(m[1].replace(' UTC', 'Z').replace(/^\w+ /, '').replace(' ', 'T')));
		out.push({ expr: s, ok: r.ok, normalized: norm, times, at: local.filter(Number.isFinite), error: r.ok ? null : (r.err || r.out).trim().split('\n')[0] });
	}
	return out;
}
