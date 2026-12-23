// tools/build-job.mjs exec: one job end to end with no server, sharing lib/job-exec.mjs with the server clock.
import { it as test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execJob } from '../tools/build-job.mjs';
import { BuiltinJobs } from '../lib/jobs-builtin.mjs';

const CLI = fileURLToPath(new URL('../tools/build-job.mjs', import.meta.url));
function setup(jobs = {}) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-job-test-'));
	const home = path.join(root, 'home'), jobsDir = path.join(root, 'jobs'), stateDir = path.join(root, 'state');
	mkdirSync(path.join(home, '.local/bin'), { recursive: true }); mkdirSync(home, { recursive: true });
	const put = (n, extra) => { mkdirSync(path.join(jobsDir, n), { recursive: true }); writeFileSync(path.join(jobsDir, n, 'job.toml'), `type = "cmd"\n${/^runner/m.test(extra) ? '' : 'runner = "build"\n'}${extra}\n`); };
	for (const [n, x] of Object.entries(jobs)) put(n, x);
	const msgs = [], pushes = [];
	const opts = { nasProbe: '~/.local/bin/nas-ok', home, paths: { jobsDir, stateDir }, out: (m) => msgs.push(m), push: async (a) => { pushes.push(a); }, pokeFn: async () => {} };
	const runs = (n) => { const d = path.join(stateDir, n, 'runs'); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => ({ id: f.slice(0, -5), ...JSON.parse(readFileSync(path.join(d, f), 'utf8')) })) : []; };
	return { root, home, jobsDir, stateDir, put, msgs, pushes, opts, runs, done: () => rmSync(root, { recursive: true, force: true }) };
}
const nasOk = (home, code) => { const f = path.join(home, '.local/bin/nas-ok'); writeFileSync(f, `#!/bin/sh\nexit ${code}\n`); chmodSync(f, 0o755); };
// a run's stamp has 1 s resolution: two runs inside one second would share an id
const nextSecond = () => new Promise((r) => setTimeout(r, 1100 - (Date.now() % 1000)));

// every test has its own root dir, jobs and state: side by side (the 1 s run-id waits overlap instead of adding up)
describe('build-job exec', { concurrency: true }, () => {
test('an ok job: record, log, cache, env, cwd', async () => {
	const t = setup({ a: 'command = "echo hi from $BUILD_JOB_NAME in $PWD; echo $FOO"\ncwd = "/tmp"\nenv = { FOO = "bar" }' });
	try {
		assert.equal(await execJob('a', t.opts), 0);
		const [r] = t.runs('a');
		assert.equal(r.ok, true); assert.equal(r.rc, 0); assert.equal(r.trigger, 'timer'); assert.equal(r.summary, 'bar'); assert.match(r.id, /^\d{8}-\d{6}$/);
		assert.equal(readFileSync(r.log, 'utf8'), 'hi from a in /tmp\nbar\n');
		const cache = JSON.parse(readFileSync(path.join(t.stateDir, 'a/job.json'), 'utf8'));
		assert.equal(cache.job.command.includes('BUILD_JOB_NAME'), true); assert.equal(typeof cache.toml, 'string'); assert.equal(typeof cache.mtime, 'number');
		assert.deepEqual(t.pushes, []);
	} finally { t.done(); }
});

test('a job with a paired machine is refused by this runner, not run here (public sync review 2026-12-22)', async () => {
	const t = setup();
	try {
		mkdirSync(path.join(t.jobsDir, 'm'), { recursive: true });
		writeFileSync(path.join(t.jobsDir, 'm', 'job.toml'), 'type = "claude"\nrunner = "build"\nprompt = "hi"\nmachine = "laptop"\ncwd = "~/x"\n');
		const ran = [];
		assert.equal(await execJob('m', { ...t.opts, claude: async (a) => { ran.push(a); return { code: 0, stdout: '', stderr: '' }; } }), 2);
		assert.deepEqual(ran, [], 'claude never ran');
		assert.match(t.runs('m')[0].summary, /machine = "laptop" needs build's own clock/);
	} finally { t.done(); }
});

test('a failing job exits with its rc; the push rules are cjob\'s (ok to failed once, then recovered)', async () => {
	const t = setup({ f: 'command = "echo broke; exit 3"' });
	try {
		assert.equal(await execJob('f', t.opts), 3);
		assert.equal(t.runs('f')[0].ok, false); assert.equal(t.runs('f')[0].rc, 3);
		assert.equal(t.pushes.length, 1); assert.equal(t.pushes[0][1], 'job ✗ f'); assert.match(t.pushes[0].at(-1), /exit 3 after .*\nbroke/);
		await nextSecond(); assert.equal(await execJob('f', t.opts), 3); assert.equal(t.pushes.length, 1); // still failing: no second push
	} finally { t.done(); }
});

test('a failure push that did not arrive is recorded and sent again by the next run; once it arrives, still failing is quiet', async () => {
	const t = setup({ f: 'command = "echo broke; exit 3"' });
	let arrive = false; const opts = { ...t.opts, push: async (a) => { t.pushes.push(a); return arrive; } };
	try {
		assert.equal(await execJob('f', opts), 3); assert.equal(t.pushes.length, 1);
		let [r] = t.runs('f'); assert.equal(r.pushed, false); assert.deepEqual(r.push_args, t.pushes[0]);
		await nextSecond(); arrive = true; assert.equal(await execJob('f', opts), 3); assert.equal(t.pushes.length, 2, 'pushed again: the first never arrived');
		r = t.runs('f')[1]; assert.equal(r.pushed, true); assert.equal(r.push_args, undefined);
		await nextSecond(); assert.equal(await execJob('f', opts), 3); assert.equal(t.pushes.length, 2, 'now still failing: quiet');
	} finally { t.done(); }
});

test('an ok run after an unarrived failure push is not "recovered" (that failure was never told)', async () => {
	const t = setup({ g: 'command = "exit 1"' });
	const opts = { ...t.opts, push: async (a) => { t.pushes.push(a); return false; } };
	try {
		assert.equal(await execJob('g', opts), 1); t.put('g', 'command = "echo ok"'); await nextSecond();
		assert.equal(await execJob('g', opts), 0); assert.equal(t.pushes.length, 1);
	} finally { t.done(); }
});

test('recovered, notify = always and never', async () => {
	const t = setup({ r: 'command = "[ -e $BUILD_FLAG ] && echo fine || exit 1"\nenv = { BUILD_FLAG = "/nonexistent" }', al: 'command = "echo yes"\nnotify = "always"', nv: 'command = "exit 1"\nnotify = "never"' });
	try {
		assert.equal(await execJob('r', t.opts), 1); assert.equal(t.pushes.length, 1);
		t.put('r', 'command = "echo fine"'); await nextSecond();
		assert.equal(await execJob('r', t.opts), 0); assert.equal(t.pushes.length, 2); assert.equal(t.pushes[1][1], 'job ↺ r recovered');
		assert.equal(await execJob('al', t.opts), 0); assert.equal(t.pushes[2][1], 'job ✓ al');
		assert.equal(await execJob('nv', t.opts), 1); assert.equal(t.pushes.length, 3);
	} finally { t.done(); }
});

test('a timeout kills the whole process group and says so', async () => {
	const t = setup({ s: 'command = "sleep 30 & wait"\ntimeout = "1s"' });
	try {
		const t0 = Date.now(); const rc = await execJob('s', t.opts);
		assert.ok(Date.now() - t0 < 10_000); assert.notEqual(rc, 0);
		const [r] = t.runs('s'); assert.equal(r.ok, false); assert.match(r.summary, /^timed out after 1s/); assert.match(readFileSync(r.log, 'utf8'), /timed out after 1s/);
	} finally { t.done(); }
});

test('needs_nas: nas-ok failing skips with no record and no push; by hand it leaves a skipped record; passing runs', async () => {
	const t = setup({ n: 'command = "echo ran"\nneeds_nas = true' });
	try {
		nasOk(t.home, 1);
		assert.equal(await execJob('n', t.opts), 0); assert.deepEqual(t.runs('n'), []); assert.deepEqual(t.pushes, []); assert.match(t.msgs.join(), /NAS unreachable; skipping/);
		assert.equal(await execJob('n', { ...t.opts, trigger: 'manual' }), 0);
		const [r] = t.runs('n'); assert.equal(r.skipped, true); assert.equal(r.ok, true); assert.equal(r.summary, 'skipped: NAS unreachable');
		nasOk(t.home, 0); await nextSecond();
		assert.equal(await execJob('n', t.opts), 0); assert.equal(t.runs('n').at(-1).summary, 'ran');
	} finally { t.done(); }
});

test('an unreadable job.toml (not ENOENT) uses the cached job.json; a deleted or broken one fails with a record and a push', async () => {
	const t = setup({ c: 'command = "echo from-cache"' });
	try {
		assert.equal(await execJob('c', t.opts), 0);
		rmSync(path.join(t.jobsDir, 'c/job.toml')); mkdirSync(path.join(t.jobsDir, 'c/job.toml')); await nextSecond(); // EISDIR stands in for EIO / a stalled share
		assert.equal(await execJob('c', t.opts), 0);
		assert.match(t.msgs.join(), /using the cached copy/); assert.equal(t.runs('c').at(-1).summary, 'from-cache');
		rmSync(path.join(t.jobsDir, 'c'), { recursive: true }); await nextSecond(); // ENOENT: the job was deleted, so the cache is not a reason to keep running
		assert.equal(await execJob('c', t.opts), 2);
		const last = t.runs('c').at(-1); assert.equal(last.ok, false); assert.match(last.summary, /does not exist/); assert.equal(t.pushes.at(-1)[1], 'job ✗ c');
		t.put('b', 'command = "true"'); writeFileSync(path.join(t.jobsDir, 'b/job.toml'), 'type = "cmd"\n');
		assert.equal(await execJob('b', t.opts), 2); assert.equal(t.runs('b')[0].ok, false); assert.equal(t.pushes.at(-1)[1], 'job ✗ b');
	} finally { t.done(); }
});

test('with the jobs folder itself missing (share unmounted) ENOENT is not a deletion: the cache runs, and needs_nas skips quietly', async () => {
	const t = setup({ m: 'command = "echo cached"' });
	try {
		assert.equal(await execJob('m', t.opts), 0);
		rmSync(t.jobsDir, { recursive: true }); await nextSecond();
		assert.equal(await execJob('m', t.opts), 0); assert.match(t.msgs.join(), /using the cached copy/); assert.equal(t.runs('m').at(-1).summary, 'cached'); assert.deepEqual(t.pushes, []);
	} finally { t.done(); }
});

test('a stalled read is bounded: the run does not wait for it', async () => {
	const { bounded } = await import('../lib/job-exec.mjs');
	const t0 = Date.now();
	await assert.rejects(bounded(new Promise(() => {}), 50, 'reading'), (e) => e.code === 'ETIMEDOUT');
	assert.ok(Date.now() - t0 < 2000);
});

test('the record has the same keys as the server clock\'s', async () => {
	const t = setup({ k: 'command = "echo same"' });
	try {
		await execJob('k', t.opts);
		const j = new BuiltinJobs({ dir: t.jobsDir, state: path.join(t.root, 'state2'), home: t.home, autostart: false, accounts: ['personal'] });
		await j.start('k', 'timer'); await j.settle();
		const srv = JSON.parse(readFileSync(path.join(t.root, 'state2/k/runs', readdirSync(path.join(t.root, 'state2/k/runs')).find((f) => f.endsWith('.json'))), 'utf8'));
		const mine = t.runs('k')[0]; delete mine.id;
		assert.deepEqual(Object.keys(mine).sort(), Object.keys(srv).sort());
		assert.equal(mine.summary, srv.summary); assert.equal(mine.trigger, srv.trigger);
		j.stopTimers();
	} finally { t.done(); }
});

test('records are pruned to the 200 newest', async () => {
	const t = setup({ p: 'command = "true"' });
	try {
		const d = path.join(t.stateDir, 'p/runs'); mkdirSync(d, { recursive: true });
		for (let i = 0; i < 205; i++) { const id = `20200101-${String(i).padStart(6, '0')}`; writeFileSync(path.join(d, id + '.json'), '{"ok":true}'); writeFileSync(path.join(d, id + '.log'), ''); }
		await execJob('p', t.opts);
		const js = readdirSync(d).filter((f) => f.endsWith('.json')); assert.equal(js.length, 200);
		assert.equal(readdirSync(d).filter((f) => f.endsWith('.log')).length, 200); assert.ok(!js.includes('20200101-000000.json'));
	} finally { t.done(); }
});

test('a cjob-runner job needs --force', async () => {
	const t = setup({ rj: 'command = "echo forced"\nrunner = "cjob"' });
	try {
		assert.equal(await execJob('rj', t.opts), 3); assert.match(t.msgs.join(), /runner = "cjob"/); assert.deepEqual(t.runs('rj'), []);
		assert.equal(await execJob('rj', { ...t.opts, force: true }), 0);
	} finally { t.done(); }
});

test('the CLI: exit code is the job\'s, a failure push is not sent through any CLI (build is down here: logged and dropped), a by-hand marker makes trigger manual', () => {
	const t = setup({ x: 'command = "echo out; exit 4"' });
	try {
		const bin = path.join(t.root, 'bin'); mkdirSync(bin);
		writeFileSync(path.join(bin, 'notify'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(path.join(t.root, 'notify.log'))}\n`); chmodSync(path.join(bin, 'notify'), 0o755);
		mkdirSync(path.join(t.root, 'data/jobs-state/x'), { recursive: true }); writeFileSync(path.join(t.root, 'data/jobs-state/x/manual'), String(Date.now()));
		const env = { PATH: `${bin}:${process.env.PATH}`, HOME: t.home, DATA_DIR: path.join(t.root, 'data'), JOBS_DIR: t.jobsDir, BUILD_CTL_SOCKET: path.join(t.root, 'none.sock') };
		const r = spawnSync(process.execPath, [CLI, 'exec', 'x'], { env, encoding: 'utf8' });
		assert.equal(r.status, 4, r.stderr);
		const rec = path.join(t.root, 'data/jobs-state/x/runs'); const f = readdirSync(rec).find((n) => n.endsWith('.json'));
		assert.equal(JSON.parse(readFileSync(path.join(rec, f), 'utf8')).trigger, 'manual');
		assert.match(r.stderr, /push not sent \(build not reachable.*job ✗ x/); assert.ok(!existsSync(path.join(t.root, 'notify.log')), 'the notify CLI is never run');
		assert.equal(spawnSync(process.execPath, [CLI, 'exec'], { env, encoding: 'utf8' }).status, 2);
		assert.equal(spawnSync(process.execPath, [CLI, 'exec', 'Bad_Name'], { env, encoding: 'utf8' }).status, 2);
	} finally { t.done(); }
});

test('sync <name> reports that job alone; sync with no name fails only when every job failed', () => {
	const t = setup({ ok: 'command = "true"\nschedule = "daily"', bad: 'command = "true"\nschedule = "0 8 1 * 1"', broken: 'command = "true"' });
	try {
		writeFileSync(path.join(t.jobsDir, 'broken/job.toml'), 'type = "cmd"\n');
		const bin = path.join(t.root, 'bin'); mkdirSync(bin); writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 0\n'); chmodSync(path.join(bin, 'systemctl'), 0o755);
		const env = { PATH: `${bin}:${process.env.PATH}`, HOME: t.home, DATA_DIR: path.join(t.root, 'data'), JOBS_DIR: t.jobsDir, JOBS_UNIT_DIR: path.join(t.root, 'units'), JOBS_UNIT_PREFIX: 'tst-job', JOBS_APP_DIR: '/opt/app' };
		const sync = (...a) => spawnSync(process.execPath, [CLI, 'sync', ...a], { env, encoding: 'utf8' });
		assert.equal(sync('ok').status, 0); assert.equal(sync('ok').stderr, '', 'an unrelated job\'s error is not even looked at');
		assert.equal(sync('bad').status, 1); assert.match(sync('bad').stderr, /bad: .*either/);
		assert.equal(sync('broken').status, 1);
		const all = sync(); assert.equal(all.status, 0); assert.match(all.stderr, /bad: /); assert.match(all.stderr, /broken: /);
		rmSync(path.join(t.jobsDir, 'ok'), { recursive: true }); rmSync(path.join(t.jobsDir, 'broken'), { recursive: true });
		assert.equal(sync().status, 1, 'every job failed');
		rmSync(t.jobsDir, { recursive: true }); assert.equal(sync().status, 1, 'the listing failed'); assert.equal(sync('ok').status, 1);
	} finally { t.done(); }
});

test('wave 7: a job with no runner line is build\'s under JOBS_RUNNER_DEFAULT=build (the CLI runs it), refused without it; the template carries it', async () => {
	const t = setup();
	try {
		mkdirSync(path.join(t.jobsDir, 'plain'), { recursive: true }); writeFileSync(path.join(t.jobsDir, 'plain', 'job.toml'), 'type = "cmd"\ncommand = "echo ran"\nneeds_nas = false\n');
		const env = { PATH: process.env.PATH, HOME: t.home, DATA_DIR: path.join(t.root, 'data'), JOBS_DIR: t.jobsDir, BUILD_CTL_SOCKET: path.join(t.root, 'none.sock') };
		const refused = spawnSync(process.execPath, [CLI, 'exec', 'plain'], { env, encoding: 'utf8' });
		assert.equal(refused.status, 3, 'no runner line, default cjob: not build\'s');
		const ran = spawnSync(process.execPath, [CLI, 'exec', 'plain'], { env: { ...env, JOBS_RUNNER_DEFAULT: 'build' }, encoding: 'utf8' });
		assert.equal(ran.status, 0, ran.stderr + ran.stdout);
		const { renderTemplate } = await import('../lib/jobs-systemd.mjs');
		const cfg = { prefix: 'build-job', appDir: '/app', dataDir: '/d', jobsDir: '/j' };
		assert.match(renderTemplate({ ...cfg, runnerDefault: 'build' }), /^Environment=JOBS_RUNNER_DEFAULT=build$/m);
		assert.doesNotMatch(renderTemplate(cfg), /JOBS_RUNNER_DEFAULT/, 'unchanged while cjob is the default (no unit churn before the cut-over)');
	} finally { t.done(); }
});
});

// raises SIGTERM in this very process (the exec's handler), so it must not overlap the others
test('a SIGTERM before the command starts still ends in a record', async () => {
	const t = setup({ s: 'command = "echo should not run"' });
	try {
		const p = execJob('s', t.opts); process.emit('SIGTERM'); // the handler is installed synchronously, before any read
		assert.equal(await p, 143);
		const [r] = t.runs('s'); assert.equal(r.ok, false); assert.equal(r.summary, 'stopped'); assert.match(readFileSync(r.log, 'utf8'), /stopped before it started/);
	} finally { t.done(); }
});

// the server's start: failure pushes build-job could not hand over are sent late, once; old ones and arrived ones are left alone
test('catchUpPushes: an owed failure push from the last day is sent late and marked; old, arrived and reached-nothing cases', async () => {
	const { catchUpPushes } = await import('../lib/job-exec.mjs');
	const t = setup(), now = Date.UTC(2026, 11, 23, 12), rec = (name, id, r) => { const d = path.join(t.stateDir, name, 'runs'); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, `${id}.json`), JSON.stringify(r)); };
	const args = ['-t', 'job ✗ x', '-p', '4', '--tags', 'x', 'exit 1 after 2s\nboom'];
	try {
		rec('owed', '20261223-110000', { ok: false, start: now / 1000 - 3600, pushed: false, push_args: args });
		rec('old', '20261221-110000', { ok: false, start: now / 1000 - 3 * 86400, pushed: false, push_args: args });
		rec('told', '20261223-110000', { ok: false, start: now / 1000 - 3600, pushed: true });
		rec('later', '20261223-100000', { ok: false, start: now / 1000 - 7200, pushed: false, push_args: args }); rec('later', '20261223-110000', { ok: true, start: now / 1000 - 3600 }); // fixed since
		const sent = [];
		assert.equal(await catchUpPushes({ stateDir: t.stateDir, now, push: async (a) => { sent.push(a); return 1; } }), 1);
		assert.equal(sent.length, 1); assert.equal(sent[0][1], 'job ✗ x'); assert.match(sent[0].at(-1), /boom\n\(sent late: build could not be reached when it failed\)$/);
		const owed = JSON.parse(readFileSync(path.join(t.stateDir, 'owed/runs/20261223-110000.json'), 'utf8')); assert.equal(owed.pushed, true); assert.equal(owed.push_args, undefined);
		assert.equal(await catchUpPushes({ stateDir: t.stateDir, now, push: async (a) => { sent.push(a); return 1; } }), 0, 'never twice');
		rec('quiet', '20261223-110000', { ok: false, start: now / 1000 - 60, pushed: false, push_args: args });
		assert.equal(await catchUpPushes({ stateDir: t.stateDir, now, push: async () => 0 }), 0);
		assert.equal(JSON.parse(readFileSync(path.join(t.stateDir, 'quiet/runs/20261223-110000.json'), 'utf8')).pushed, false, 'reached nothing: still owed');
		assert.equal(await catchUpPushes({ stateDir: path.join(t.root, 'nope'), now, push: async () => 1 }), 0);
	} finally { t.done(); }
});
