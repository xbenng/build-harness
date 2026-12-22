// lib/jobs-builtin.mjs: build's own job runner (no cjob, no systemd).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, chmodSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BuiltinJobs, checkJob, parseDuration, parseToml } from '../lib/jobs-builtin.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(jobs = {}, opts = {}) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-jobs-test-'));
	const dir = path.join(root, 'jobs'), state = path.join(root, 'state'), home = path.join(root, 'home');
	mkdirSync(home, { recursive: true });
	for (const [n, toml] of Object.entries(jobs)) { mkdirSync(path.join(dir, n), { recursive: true }); writeFileSync(path.join(dir, n, 'job.toml'), toml); }
	const pushes = [];
	const j = new BuiltinJobs({ dir, state, home, autostart: false, push: (args, o) => pushes.push({ args, ...o }), accounts: ['personal', 'work'], ...opts });
	return { j, root, dir, state, home, pushes, done: () => rmSync(root, { recursive: true, force: true }) };
}
async function waitIdle(j) { await j.settle(); }

test('durations', () => {
	assert.equal(parseDuration('30s'), 30_000); assert.equal(parseDuration('10min'), 600_000); assert.equal(parseDuration('2h'), 7_200_000);
	assert.equal(parseDuration('1h30min'), 5_400_000); assert.equal(parseDuration('45'), 45_000);
	assert.throws(() => parseDuration('soon'), /duration/);
});

test('TOML and the job rules', async () => {
	const r = await parseToml('type = "cmd"\ncommand = "echo hi"\nschedule = ["daily", "Mon 08:00"]\nenv = { A = "1" }\n');
	assert.equal(r.ok, true); assert.deepEqual(r.data.schedule, ['daily', 'Mon 08:00']);
	assert.equal((await parseToml('type = ')).ok, false);
	assert.throws(() => checkJob('x', { type: 'cmd' }), /needs command/);
	assert.throws(() => checkJob('x', { type: 'claude' }), /needs prompt/);
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', schedule: 'Funday 08:00' }), /schedule "Funday 08:00".*weekday/);
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', notify: 'sometimes' }), /notify/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', account: 'nope' }, { accounts: ['personal'] }), /unknown account/);
	assert.throws(() => checkJob('Bad_Name', { type: 'cmd', command: 'true' }), /bad job name/);
	assert.equal(checkJob('ok', { type: 'cmd', command: 'true', schedule: '0 8 * * 1-5' }).schedule, '0 8 * * 1-5');
});

test('a cmd job runs, logs, records and lists', async () => {
	const t = setup({ hello: 'description = "say hi"\ntype = "cmd"\ncommand = "echo starting; echo \\"$GREETING from $BUILD_JOB\\""\nenv = { GREETING = "hi" }\nschedule = "daily"\n' });
	try {
		const out = await t.j.start('hello', 'manual');
		assert.equal(out.ok, true); assert.equal(out.rc, 0); assert.equal(out.summary, 'hi from hello');
		const l = await t.j.list(); const job = l.jobs.find((x) => x.name === 'hello');
		assert.equal(l.backend, 'builtin'); assert.equal(job.status, 'ok'); assert.equal(job.type, 'cmd'); assert.ok(job.next > Date.now() / 1000);
		assert.equal(job.history.length, 1); assert.equal(job.last.trigger, 'manual');
		const log = await t.j.log('hello', '', null); assert.match(log.text, /starting\nhi from hello/); assert.equal(log.done, true);
		const d = await t.j.detail('hello'); assert.match(d.toml, /say hi/); assert.equal(d.upcoming[0].ok, true); assert.equal(d.upcoming[0].at.length, 3);
		assert.equal(t.pushes.length, 0, 'notify = failure (default): a success is quiet');
	} finally { t.done(); }
});

test('failure, timeout and stop', async () => {
	const t = setup({
		bad: 'type = "cmd"\ncommand = "echo oops; exit 3"\nnotify = "failure"\n',
		slow: 'type = "cmd"\ncommand = "sleep 30"\ntimeout = "1s"\n',
		long: 'type = "cmd"\ncommand = "echo going; sleep 30"\nnotify = "never"\n',
		nocwd: 'type = "cmd"\ncommand = "true"\ncwd = "/no/such/folder"\n',
	});
	try {
		const b = await t.j.start('bad'); assert.equal(b.ok, false); assert.equal(b.rc, 3); assert.equal(b.summary, 'oops');
		assert.equal(t.pushes.length, 1); assert.equal(t.pushes[0].failed, true); assert.match(t.pushes[0].args[1], /job ✗ bad/);
		const s = await t.j.start('slow'); assert.equal(s.ok, false); assert.match(s.summary, /timed out after 1s/);
		const p = t.j.start('long'); while (!t.j.running.get('long')?.id) await new Promise((r) => setImmediate(r)); await sleep(100);
		await assert.rejects(t.j.start('long'), /already running/);
		assert.equal((await t.j.list()).jobs.find((x) => x.name === 'long').status, 'running');
		await t.j.act('long', 'stop'); const r = await p; assert.equal(r.ok, false); assert.match(r.summary, /stopped/);
		assert.equal(t.pushes.length, 2, 'notify = never stays quiet; the timeout pushed');
		const n = await t.j.start('nocwd'); assert.equal(n.ok, false); assert.match(n.summary, /does not exist/);
	} finally { t.done(); }
});

test('the clock: due jobs run once, paused and disabled ones do not, manual-only never', async () => {
	let now = Date.parse('2026-11-30T09:59:00Z');
	const t = setup({
		every: 'type = "cmd"\ncommand = "echo tick"\nschedule = "*:0/5 UTC"\n',
		held: 'type = "cmd"\ncommand = "echo no"\nschedule = "*:0/5 UTC"\n',
		off: 'type = "cmd"\ncommand = "echo no"\nschedule = "*:0/5 UTC"\nenabled = false\n',
		manual: 'type = "cmd"\ncommand = "echo no"\n',
	}, { now: () => now });
	try {
		await t.j.act('held', 'pause');
		await t.j.tick(); // first tick: nothing due between 09:58:45 and 09:59
		assert.equal(t.j.running.size, 0);
		now = Date.parse('2026-11-30T10:00:10Z'); await t.j.tick();
		await waitIdle(t.j, 'every');
		const runs = (n) => existsSync(path.join(t.state, n, 'runs')) ? readdirSync(path.join(t.state, n, 'runs')).filter((f) => f.endsWith('.json')).length : 0;
		assert.equal(runs('every'), 1); assert.equal(runs('held'), 0); assert.equal(runs('off'), 0); assert.equal(runs('manual'), 0);
		now = Date.parse('2026-11-30T10:01:00Z'); await t.j.tick(); await waitIdle(t.j, 'every');
		assert.equal(runs('every'), 1, 'not again before 10:05');
		await t.j.act('held', 'resume'); assert.equal((await t.j.list()).jobs.find((x) => x.name === 'held').paused, false);
	} finally { t.done(); }
});

test('catch-up after downtime: persistent jobs run once, others skip ahead', async () => {
	let now = Date.parse('2026-11-30T07:00:00Z');
	const jobs = { keep: 'type = "cmd"\ncommand = "echo caught"\nschedule = "08:00 UTC"\npersistent = true\n', skip: 'type = "cmd"\ncommand = "echo no"\nschedule = "08:00 UTC"\npersistent = false\n' };
	const t = setup(jobs, { now: () => now });
	try {
		await t.j.tick(); // build ran at 07:00, then was down over 08:00
		now = Date.parse('2026-11-30T09:30:00Z');
		const j2 = new BuiltinJobs({ dir: t.dir, state: t.state, home: t.home, autostart: false, push: () => {}, now: () => now });
		await j2.loaded; await j2.catchUp(); await waitIdle(j2, 'keep');
		const runs = (n) => existsSync(path.join(t.state, n, 'runs')) ? readdirSync(path.join(t.state, n, 'runs')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(t.state, n, 'runs', f)))) : [];
		assert.equal(runs('keep').length, 1); assert.equal(runs('keep')[0].trigger, 'catch-up'); assert.equal(runs('skip').length, 0);
		now = Date.parse('2026-11-30T09:31:00Z'); await j2.tick(); await waitIdle(j2, 'keep');
		assert.equal(runs('keep').length, 1, 'not run twice for the same missed time');
	} finally { t.done(); }
});

test('save and validate through act(), like the panel', async () => {
	const t = setup({});
	try {
		assert.equal((await t.j.validate('new-job', 'type = "cmd"\n')).ok, false);
		await assert.rejects(t.j.act('new-job', 'save', { toml: 'type = "cmd"\nschedule = "nope"\ncommand = "true"' }), (e) => e.status === 422);
		const r = await t.j.act('new-job', 'save', { toml: 'description = "made in the panel"\ntype = "cmd"\ncommand = "echo made"\nschedule = "Mon..Fri 08:00"\n' });
		assert.equal(r.ok, true);
		assert.ok(existsSync(path.join(t.dir, 'new-job', 'job.toml')));
		assert.equal((await t.j.list()).jobs[0].name, 'new-job');
		await t.j.act('new-job', 'save', { toml: 'description = "edited"\ntype = "cmd"\ncommand = "echo made"\n' });
		assert.ok(existsSync(path.join(t.dir, 'new-job', '.job.toml.prev')), 'one step of undo');
		assert.equal((await t.j.detail('new-job')).manual, true);
		await assert.rejects(t.j.act('nope', 'run'), (e) => e.status === 404);
		await assert.rejects(t.j.act('new-job', 'explode'), (e) => e.status === 400);
		// a broken file on disk shows as an error, not a crash
		writeFileSync(path.join(t.dir, 'new-job', 'job.toml'), 'type = "cmd"\ncommand = \n'); await sleep(20); while (t.j.loadP) await t.j.loadP; await t.j.load(); // the server's watcher does this; a reload refresh() began before the write would read the old file, so a fresh one
		const j = (await t.j.list()).jobs[0]; assert.equal(j.status, 'unsynced'); assert.match(j.error, /TOML|job.toml/);
		await assert.rejects(t.j.start('new-job'), (e) => e.status === 422);
	} finally { t.done(); }
});

test('a claude job runs as a build chat', async () => {
	// a fake chat manager: create() + message(); the "turn" ends with a result event and a preview
	const sessions = {}; let created = null;
	const chat = {
		store: { upsertSession: (id, m) => { sessions[id] = { ...sessions[id], ...m }; }, session: (id) => sessions[id] },
		async create({ cwd, account }) { created = { cwd, account }; const v = { id: 'c0ffee00-0000-4000-8000-000000000001', seq: 0, events: [], live: { state: () => 'running', interrupt: async () => {} } }; this.v = v; return v; },
		async message(v, { text }) { this.text = text; setTimeout(() => { sessions[v.id].preview = 'Checked the feeds.\nAll 3 feeds fresh.'; v.events.push({ t: 'result', seq: 1, isError: false, cost: 0.042, turns: 5 }); v.live.state = () => 'idle'; }, 100); },
	};
	const t = setup({ brief: 'description = "Morning brief"\ntype = "claude"\nprompt = "Check the feeds."\nmodel = "haiku"\naccount = "work"\ncwd = "~"\nnotify = "always"\n' }, { chat, link: (id) => `https://b.example/#/s/${id}` });
	t.j.pollMs = 50;
	try {
		const r = await t.j.start('brief');
		assert.equal(r.ok, true); assert.equal(r.summary, 'All 3 feeds fresh.'); assert.equal(r.cost_usd, 0.042); assert.equal(r.turns, 5); assert.equal(r.session_id, chat.v.id);
		assert.deepEqual(created, { cwd: t.home, account: 'work' });
		const m = sessions[chat.v.id]; assert.equal(m.model, 'haiku'); assert.equal(m.mode, 'bypassPermissions'); assert.equal(m.origin, 'job'); assert.equal(m.job, 'brief'); assert.match(m.title, /^Morning brief · /);
		assert.match(chat.text, /Scheduled job "brief"/); assert.match(chat.text, /Check the feeds\.$/);
		assert.equal(t.pushes.length, 1); assert.match(t.pushes[0].args[1], /job ✓ brief/); assert.equal(t.pushes[0].args.at(-2), `https://b.example/#/s/${chat.v.id}`);
		const d = await t.j.detail('brief'); assert.equal(d.last.session, chat.v.id); assert.equal(d.account, 'work'); assert.equal(d.model, 'haiku'); assert.equal(d.last.cost, 0.042);
	} finally { t.done(); }
});

test('defaults are cjob\'s, key for key (parity, 2026-12-01)', () => {
	const c = checkJob('c', { type: 'claude', prompt: 'p' }), k = checkJob('k', { type: 'cmd', command: 'true' });
	for (const j of [c, k]) { assert.equal(j.persistent, true); assert.equal(j.needs_nas, true); assert.equal(j.timeout, '15min'); assert.equal(j.notify, 'failure'); assert.equal(j.enabled, true); assert.equal(j.cwd, '~'); assert.deepEqual(j.env, {}); }
	assert.equal(c.model, 'sonnet'); assert.equal(c.permission_mode, 'bypassPermissions'); assert.equal(c.max_turns, null); assert.deepEqual(c.allowed_tools, []);
	assert.equal(k.schedule, undefined, 'no schedule = manual only');
	assert.equal(checkJob('p', { type: 'cmd', command: 'true', persistent: false, needs_nas: false }).persistent, false);
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', persistant: true }), /unknown keys persistant/);
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', needs_nas: 'yes' }), /needs_nas must be true or false/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', permission_mode: 'yolo' }), /permission_mode/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', max_turns: 0 }), /max_turns/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', allowed_tools: 'Bash' }), /allowed_tools/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', session: '00000000-0000-4000-8000-000000000000' }), /session .*cjob-only/);
	assert.equal(checkJob('x', { type: 'claude', prompt: 'p', max_turns: 30, allowed_tools: ['Bash(ls:*)'], account: 'work', effort: 'low' }).max_turns, 30);
	const s = checkJob('s', { type: 'cmd', command: 'true', schedule: 'daily' }); assert.equal(s.schedule, 'daily');
});

test('needs_nas: nas-ok failing skips quietly (no record, no push); passing or needs_nas = false runs', async () => {
	const t = setup({ a: 'type = "cmd"\ncommand = "echo ran"\nnotify = "always"\n', b: 'type = "cmd"\ncommand = "echo ran"\nneeds_nas = false\n' });
	const probe = path.join(t.home, '.local/bin/nas-ok'); mkdirSync(path.dirname(probe), { recursive: true }); t.j.nasProbe = '~/.local/bin/nas-ok';
	const runs = (n) => existsSync(path.join(t.state, n, 'runs')) ? readdirSync(path.join(t.state, n, 'runs')).filter((f) => f.endsWith('.json')).length : 0;
	try {
		writeFileSync(probe, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		const r = await t.j.start('a', 'timer'); assert.equal(r.skipped, 'NAS unreachable'); assert.equal(runs('a'), 0); assert.equal(t.pushes.length, 0);
		assert.equal((await t.j.start('b')).ok, true); assert.equal(runs('b'), 1, 'needs_nas = false runs with the NAS down');
		const m = await t.j.start('a', 'manual'); assert.equal(m.summary, 'skipped: NAS unreachable'); assert.equal(runs('a'), 1, 'a run by hand leaves a record'); assert.equal(t.pushes.length, 0, 'a skip says nothing about health: no push even with notify = always'); rmSync(path.join(t.state, 'a'), { recursive: true }); t.pushes.length = 0;
		// the slot is held while the probe runs: a second start meanwhile is refused
		writeFileSync(probe, '#!/bin/sh\nsleep 0.3; exit 0\n', { mode: 0o755 });
		const first = t.j.start('a', 'timer'); await sleep(50);
		await assert.rejects(t.j.start('a', 'timer'), /already running/); assert.deepEqual(t.j.busy(), [{ id: 'job:a', title: 'job a', why: 'scheduled job running' }]); assert.equal((await first).ok, true); rmSync(path.join(t.state, 'a'), { recursive: true });
		writeFileSync(probe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
		assert.equal((await t.j.start('a')).summary, 'ran'); assert.equal(runs('a'), 1);
	} finally { t.done(); }
});

test('cmd jobs run at nice 10, like cjob\'s unit', async () => {
	const t = setup({ n: 'type = "cmd"\ncommand = "ps -o ni= -p $$"\n' });
	try { const r = await t.j.start('n'); assert.equal(r.ok, true); assert.equal(Number(r.summary), Math.max(10, os.getPriority())); } finally { t.done(); }
});

test('the jobs folder unreadable (NAS down): known jobs stay; a fresh start uses the local cache', async () => {
	const t = setup({ keep: 'type = "cmd"\ncommand = "echo still here"\nneeds_nas = false\n', other: 'type = "cmd"\ncommand = "true"\n' });
	try {
		await t.j.loaded;
		const cache = JSON.parse(readFileSync(path.join(t.state, 'keep', 'job.json'), 'utf8')); assert.equal(cache.job.command, 'echo still here');
		chmodSync(t.dir, 0o000); // the share can't be read
		await t.j.load(); assert.deepEqual(await t.j.names(), ['keep', 'other'], 'not dropped');
		assert.equal((await t.j.start('keep')).summary, 'still here', 'needs_nas = false runs with the folder unreadable');
		const j2 = new BuiltinJobs({ dir: t.dir, state: t.state, home: t.home, autostart: false, push: () => {} });
		await j2.loaded; assert.deepEqual(await j2.names(), ['keep', 'other'], 'started from the cache');
		chmodSync(t.dir, 0o755); rmSync(path.join(t.dir, 'keep'), { recursive: true }); await t.j.load();
		assert.deepEqual(await t.j.names(), ['other']); assert.equal(existsSync(path.join(t.state, 'keep', 'job.json')), false, 'a removed job leaves no cache (a sane listing lacked it)');
	} finally { t.done(); }
});

test('account: account =, else env.CLAUDE_CONFIG_DIR matched to a profile folder (cjob jobs), else the first profile', () => {
	const j = Object.assign(Object.create(BuiltinJobs.prototype), { accounts: ['personal', 'work'], accountDirs: { personal: null, work: '/h/.claude-work' }, home: '/h' });
	assert.equal(j.accountOf({ account: 'work' }), 'work');
	assert.equal(j.accountOf({ env: { CLAUDE_CONFIG_DIR: '/h/.claude-work/' } }), 'work');
	assert.equal(j.accountOf({ env: { CLAUDE_CONFIG_DIR: '~/.claude' } }), 'personal');
	assert.equal(j.accountOf({}), 'personal');
	assert.throws(() => j.accountOf({ env: { CLAUDE_CONFIG_DIR: '/elsewhere' } }), /not the folder of any build profile/);
});

test('both clocks push by the same rules: a failure once (ok -> failed), then recovered', async () => {
	const t = setup({ f: 'type = "cmd"\ncommand = "[ -e $FLAG ] && echo fine || exit 1"\nenv = { FLAG = "/nonexistent-flag" }\n' });
	try {
		await t.j.load();
		await t.j.start('f'); await t.j.start('f'); assert.equal(t.pushes.length, 1, 'the second failure is quiet');
		writeFileSync(path.join(t.dir, 'f/job.toml'), 'type = "cmd"\ncommand = "echo fine"\n'); await t.j.load();
		await t.j.start('f'); assert.equal(t.pushes.length, 2); assert.match(t.pushes[1].args[1], /recovered/);
	} finally { t.done(); }
});

test('reload: a stat error other than ENOENT keeps the job and its place (no timer removal); an empty listing keeps it too', async () => {
	const t = setup({ k: 'type = "cmd"\ncommand = "true"\n' });
	try {
		await t.j.load(); assert.ok(t.j.jobs.has('k'));
		const f = path.join(t.dir, 'k/job.toml'); rmSync(f); mkdirSync(f); // readable directory entry whose read fails (EISDIR) like a transient share error
		t.j.jobs.get('k').mtime = -1; await t.j.load();
		assert.ok(t.j.jobs.has('k'), 'kept'); assert.ok(t.j.reloadErrors > 0, 'and flagged, so syncUnits removes no timer');
		rmSync(path.join(t.dir, 'k'), { recursive: true }); await t.j.load(); assert.ok(t.j.jobs.has('k'), 'an empty listing with a known job is kept (an unmounted share looks like that)');
	} finally { t.done(); }
});

// ---- a stalled share, an empty or shrunk listing (lane 2 review) ----
const never = () => new Promise(() => {});
const mk = (n, extra = '') => `type = "cmd"\ncommand = "echo ${n}"\nneeds_nas = false\n${extra}`;

test('a hung jobs folder: loaded still resolves (from the cache), the panel buttons and the clock do not wait for it', async () => {
	const t = setup({ a: mk('a'), b: mk('b') });
	try {
		await t.j.loaded; // caches written
		const j = new BuiltinJobs({ dir: t.dir, state: t.state, home: t.home, autostart: false, push: () => {}, readTimeoutMs: 50, reader: { readdir: never } });
		await j.loaded; assert.deepEqual(await j.names(), ['a', 'b'], 'the cache stands in');
		await j.act('a', 'pause'); assert.ok(existsSync(path.join(t.state, 'a/paused'))); await j.act('a', 'resume');
		await j.tick(); // does not wait for the stalled read
		const r = await j.act('b', 'run'); assert.equal(r.ok, true); await j.settle();
		assert.equal((await j.list()).jobs.length, 2);
		j.refresh(0); assert.equal(await j.load(), false, 'one abandoned read at a time, no pile-up');
	} finally { t.done(); }
});

test('an empty listing with known jobs, and a listing that loses most of them, keep the jobs and their caches', async () => {
	const t = setup({ a: mk('a'), b: mk('b'), c: mk('c'), d: mk('d'), e: mk('e') });
	try {
		await t.j.loaded; const real = fs.readdir;
		let list = []; t.j.rd.readdir = async () => list;
		await t.j.load(); assert.deepEqual(await t.j.names(), ['a', 'b', 'c', 'd', 'e'], 'empty listing: kept'); assert.equal(t.j.dirError, 'SUSPECT');
		assert.ok(existsSync(path.join(t.state, 'a/job.json')), 'cache kept');
		const dirent = (n) => ({ name: n, isDirectory: () => true }); list = [dirent('a')];
		await t.j.load(); assert.equal((await t.j.names()).length, 5, 'lost 4 of 5 at once: kept');
		list = ['a', 'b', 'c', 'd'].map(dirent); t.j.rd.stat = (f) => fs.stat(f);
		await t.j.load(); assert.deepEqual(await t.j.names(), ['a', 'b', 'c', 'd'], 'a sane listing lacking one drops it'); assert.equal(existsSync(path.join(t.state, 'e/job.json')), false); assert.equal(t.j.dirError, null);
	} finally { t.done(); }
});

test('a configured jobs folder is never created (makeDir: false)', async () => {
	const t = setup({}); const d = path.join(t.root, 'not-mounted/jobs');
	try {
		const j = new BuiltinJobs({ dir: d, state: t.state, home: t.home, autostart: false, push: () => {}, makeDir: false });
		await j.loaded; assert.equal(existsSync(d), false); assert.equal(existsSync(path.dirname(d)), false);
	} finally { t.done(); }
});

test('a claude job whose account matches no profile shows that as its error when read and when saved', async () => {
	const t = setup({}, { accounts: ['personal'], accountDirs: { personal: '/p' } });
	try {
		const toml = 'type = "claude"\nprompt = "p"\nenv = { CLAUDE_CONFIG_DIR = "/elsewhere" }\n';
		const v = await t.j.validate('cl', toml); assert.equal(v.ok, false); assert.match(v.error, /not the folder of any build profile/);
		mkdirSync(path.join(t.dir, 'cl')); writeFileSync(path.join(t.dir, 'cl/job.toml'), toml); await t.j.load();
		assert.equal(t.j.jobs.get('cl').job, null); assert.match((await t.j.detail('cl')).error, /build profile/);
	} finally { t.done(); }
});

// ---- second stalled-share review ----
test('save: an absent jobs folder answers 503 and nothing is created (only the job\'s own folder, never the path above it)', async () => {
	const t = setup({}); const d = path.join(t.root, 'not-mounted/jobs');
	try {
		const j = new BuiltinJobs({ dir: d, state: t.state, home: t.home, autostart: false, push: () => {}, makeDir: false });
		await j.loaded;
		await assert.rejects(j.act('x', 'save', { toml: 'type = "cmd"\ncommand = "true"\n' }), (e) => e.status === 503 && /jobs folder unavailable/.test(e.message));
		assert.equal(existsSync(path.dirname(d)), false);
		await t.j.act('y', 'save', { toml: 'type = "cmd"\ncommand = "true"\n' }); assert.ok(existsSync(path.join(t.dir, 'y/job.toml')), 'build\'s own folder: fine');
	} finally { t.done(); }
});

test('a reload that began before a Save (or was abandoned) applies nothing: the saved job and its cache stay', async () => {
	const t = setup({ a: mk('a') });
	try {
		await t.j.loaded; t.j.readTimeoutMs = 100; // the Save waits on the pending reload: its read timeout (8 s by default) is what ends the wait
		let release; const gate = new Promise((r) => { release = r; });
		const dirent = (n) => ({ name: n, isDirectory: () => true });
		t.j.rd.readdir = async () => { await gate; return [dirent('a')]; }; // the late answer does not list the job saved meanwhile
		const p = t.j.load();
		await t.j.act('n', 'save', { toml: mk('n') }); // bumps the generation
		release(); await p;
		assert.ok(t.j.jobs.has('n'), 'the Save survived the stale reload'); assert.ok(existsSync(path.join(t.state, 'n/job.json')), 'and its cache');
		// abandoned: the read times out, then answers with a listing lacking 'n'
		let rel2; const gate2 = new Promise((r) => { rel2 = r; }); t.j.readTimeoutMs = 30;
		t.j.rd.readdir = async () => { await gate2; return [dirent('a')]; };
		assert.equal(await t.j.load(), false); rel2(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
		assert.ok(t.j.jobs.has('n'), 'an abandoned read changes nothing');
	} finally { t.done(); }
});

test('claude jobs\' account errors are checked again on every reload (ACCOUNTS changed) and on a cache start', async () => {
	const t = setup({}, { accounts: ['personal'], accountDirs: { personal: '/p' } });
	try {
		await t.j.loaded; mkdirSync(path.join(t.dir, 'cl')); writeFileSync(path.join(t.dir, 'cl/job.toml'), 'type = "claude"\nprompt = "p"\nenv = { CLAUDE_CONFIG_DIR = "/w" }\n');
		await t.j.load(); assert.match(t.j.jobs.get('cl').error, /build profile/); assert.equal(t.j.jobs.get('cl').job, null);
		t.j.accounts = ['personal', 'work']; t.j.accountDirs = { personal: '/p', work: '/w' };
		assert.equal(await t.j.load(), true); assert.equal(t.j.jobs.get('cl').error, null); assert.equal(t.j.jobs.get('cl').job.type, 'claude');
		t.j.accounts = ['personal']; await t.j.load(); assert.match(t.j.jobs.get('cl').error, /build profile/);
	} finally { t.done(); }
});

// ---- a cold boot with the NAS down (2026-12-23): watch() is synchronous and waits out the autofs mount timeout ----
const enodev = () => Object.assign(new Error("ENODEV: no such device, watch"), { code: 'ENODEV' });
test('a read abandoned on a stalled share that then fails installs no watchers (it used to try every job folder, 10 s each)', async () => {
	const t = setup({ a: mk('a'), b: mk('b'), c: mk('c') });
	try {
		await t.j.loaded;
		let calls = 0; const watch = () => { calls++; throw enodev(); };
		const readdir = () => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('ENODEV'), { code: 'ENODEV' })), 60));
		const j = new BuiltinJobs({ dir: t.dir, state: t.state, home: t.home, autostart: false, push: () => {}, readTimeoutMs: 20, reader: { readdir, watch } });
		await j.loaded; j.watch(); // as autostart does once loaded: the read was abandoned, so nothing is watched yet
		await sleep(300); // the abandoned read (60 ms) has now failed with ENODEV
		assert.equal(calls, 0, 'the late failure marks the folder unreadable: no watch() on the share');
		assert.equal(j.dirError, 'ENODEV'); assert.deepEqual(await j.names(), ['a', 'b', 'c'], 'the cache still stands in');
		j.stopTimers();
	} finally { t.done(); }
});

test('the first failed watch() ends the round, and the folders are tried again after the retry wait', async () => {
	let clock = 1_000_000;
	const t = setup({ a: mk('a'), b: mk('b'), c: mk('c') }, { now: () => clock });
	try {
		await t.j.loaded;
		let calls = 0, fail = true; const fake = { on() {}, close() {} };
		t.j.rd.watch = () => { calls++; if (fail) throw enodev(); return fake; };
		t.j.watch(); assert.equal(calls, 1, 'one blocking call, not one per job folder');
		t.j.syncWatchers(); assert.equal(calls, 1, 'not again inside the retry wait');
		fail = false; clock += 61_000; t.j.syncWatchers();
		assert.equal(calls, 5, 'after the wait: the jobs folder and the 3 job folders (1 failed call before)');
		assert.equal(t.j.jw.size, 4);
		t.j.stopTimers();
	} finally { t.done(); }
});

test('one job folder\'s own watch error (EACCES) is logged and the others are still watched', async () => {
	const t = setup({ a: mk('a'), b: mk('b'), c: mk('c') });
	try {
		await t.j.loaded; let calls = 0; const fake = { on() {}, close() {} };
		t.j.rd.watch = (p) => { calls++; if (p.endsWith('/b')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return fake; };
		t.j.watch(); assert.equal(calls, 4); assert.equal(t.j.jw.size, 3); assert.ok(!t.j.watchRetryAt, 'no retry wait for a per-folder error');
		t.j.stopTimers();
	} finally { t.done(); }
});
