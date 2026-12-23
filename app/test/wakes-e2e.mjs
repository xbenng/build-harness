// Wake hooks end to end against a THROWAWAY instance it starts itself (its own control socket): the HTTP routes, the build-wake CLI,
// the deploy.sh rehearsal (DEPLOY_TEST + BUILD_CTL_SOCKET) and a restart of the instance that fires an after-restart hook.
// No Claude turn is run: a restart-pending.json holds the delivery, so the fired wake shows as a queued chip. `node app/test/wakes-e2e.mjs` (about 25 s)
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDeployDir } from './find-deploy.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(here, '..', '..');
const DEPLOY = findDeployDir(ROOT);
// no deploy.sh to rehearse: say so and do nothing (a labeled block, so the script needs no process.exit for it)
run: {
if (!DEPLOY) { console.log('skip  wakes-e2e: no deploy/ here and no ops repo (git config build.opsTree, default <main checkout>/ops) with deploy/deploy.sh'); break run; }
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const D = mkdtempSync('/tmp/build-test-wk-'); for (const d of ['data', 'scratch', 'claude']) mkdirSync(`${D}/${d}`);
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SOCK = `${D}/ctl.sock`, PORT = await freePort();
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'PORT']) delete env[k];
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CODE_')) delete env[k];
let srv, log = '';
const start = async () => {
	log = '';
	srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, ACCOUNTS: `personal:${D}/claude`, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: SOCK, BOARD_TRIAGE: 'rules', BOARD_NOTIFY: '0', VOICE_NOTIFY: '0', SHARE_NOTIFY: '0', SEARCH_WARM: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
	for (let i = 0; i < 200 && !(/control socket/.test(log) && /build on /.test(log)); i++) await new Promise((r) => setTimeout(r, 100));
};
const stop = async () => { try { process.kill(-srv.pid, 'SIGTERM'); } catch {} await new Promise((r) => setTimeout(r, 1500)); try { process.kill(-srv.pid, 'SIGKILL'); } catch {} };
process.on('exit', () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch {} });
const api = (method, p, body) => new Promise((resolve) => { const data = body ? JSON.stringify(body) : null; const r = http.request({ socketPath: SOCK, path: p, method, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ status: res.statusCode, j }); }); }); r.on('error', (e) => resolve({ status: 0, j: { error: e.code } })); r.end(data); });
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', env: { ...env, BUILD_CTL_SOCKET: SOCK, ...(o.env || {}) }, cwd: o.cwd, timeout: 60000 });
try {
	await start();
	const make = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
	const ID = make.j?.id; check('a chat to wake', make.status === 201 && /^[0-9a-f-]{36}$/.test(ID || ''), make.status);
	// hold deliveries: a pending restart (from another chat) turns every new turn into a restart chip, so no claude runs
	const hold = { until: Date.now() + 3600_000, since: Date.now(), by: `${D}/x`, from: 'someone-else' };
	writeFileSync(`${D}/data/restart-pending.json`, JSON.stringify(hold)); await new Promise((r) => setTimeout(r, 1800));
	const W = `/api/sessions/${ID}/wakes`;
	console.log('-- HTTP over the control socket');
	check('empty list', (await api('GET', W)).j?.wakes?.length === 0);
	check('no trigger: 400', (await api('POST', W, { message: 'x' })).status === 400);
	check('bad unit: 400', (await api('POST', W, { message: 'x', when: { unit: '-rf' } })).status === 400);
	check('bad wake id: 400', (await api('DELETE', `${W}/zz`)).status === 400);
	const a = await api('POST', W, { message: 'look at it', when: { in_s: 600 }, deadline_s: 3600 });
	check('POST makes one', a.status === 201 && /^[0-9a-f]{8}$/.test(a.j?.id) && a.j.label === 'in 10 min', JSON.stringify(a.j));
	const st = await api('GET', `/api/sessions/${ID}`);
	check('status carries it', st.j?.status?.wakes?.[0]?.id === a.j.id && st.j.status.wakes[0].label === 'in 10 min' && st.j.status.wakes[0].due > Date.now());
	const rowOf = async () => (await api('GET', '/api/sessions?scope=main&limit=50')).j?.sessions?.find((x) => x.id === ID);
	let rw = await rowOf(); // the sidebar's clock (js/wake-marks.js, 2026-12-11)
	check('the sidebar row carries it (wakes, wakeList)', rw?.wakes === 1 && rw.wakeList?.[0]?.id === a.j.id && rw.wakeList[0].kinds.join() === 'time' && rw.wakeList[0].message === 'look at it' && rw.wakeList[0].next === rw.wakeList[0].at, JSON.stringify(rw?.wakeList));
	check('the status carries wakeList for the header', st.j.status.wakeList?.[0]?.id === a.j.id);
	check('GET lists it', (await api('GET', W)).j.wakes[0].state === 'waiting');
	check('DELETE cancels', (await api('DELETE', `${W}/${a.j.id}`)).status === 200 && (await api('GET', W)).j.wakes[0].state === 'cancelled');
	rw = await rowOf(); check('a cancelled one leaves the row', rw?.wakes === 0 && !('wakeList' in rw), JSON.stringify(rw?.wakeList));
	check('cancel again: 409', (await api('DELETE', `${W}/${a.j.id}`)).status === 409);
	const b = await api('POST', W, { message: 'carry on', when: { after_restart: true, commit: 'abcdef1' } });
	const f = await api('POST', `${W}/${b.j.id}/fire`, { note: 'it ended' });
	check('fire now', f.status === 200 && f.j.wake.state === 'fired' && f.j.wake.reason === 'it ended');
	let q = (await api('GET', `/api/sessions/${ID}`)).j.status.queued;
	check('the wake-up reached the chat as a queued message after the restart', q.length === 1 && q[0].reason === 'restart' && q[0].text === '[Wake-up ' + b.j.id + ' from build: it ended]\ncarry on', JSON.stringify(q));
	console.log('-- build-wake CLI');
	const CLI = path.join(ROOT, 'tools/build-wake');
	let r = sh(CLI, ['--chat', ID, '--in', '10m', '--deadline', '2h', 'from the cli']);
	const cid = r.stdout.trim(); check('CLI makes one and prints the id', r.status === 0 && /^[0-9a-f]{8}$/.test(cid), r.stdout + r.stderr);
	r = sh(CLI, ['--chat', ID, '--list']); check('CLI --list', r.stdout.includes(cid) && /in 10 min/.test(r.stdout), r.stdout);
	r = sh(CLI, ['--chat', ID, '--unit', 'weird;unit', 'x']); check('CLI shows the server error', r.status !== 0 && /unit/.test(r.stderr), r.stderr);
	r = sh(CLI, ['--chat', ID, '--path', '/tmp/x', '--gone', '--unit', 'a.service', 'both']); check('CLI path+unit', r.status === 0, r.stderr);
	r = sh(CLI, ['--chat', ID, '--cancel', cid]); check('CLI --cancel', r.status === 0 && (await api('GET', W)).j.wakes.find((w) => w.id === cid).state === 'cancelled');
	r = sh(CLI, ['--chat', ID, '--fire', (await api('GET', W)).j.wakes.find((w) => w.state === 'waiting').id, 'fired by hand']); check('CLI --fire', r.status === 0 && /fired/.test(r.stdout), r.stderr);
	r = sh(CLI, ['--in', '5m', 'x'], { env: { BUILD_PROGRESS: '' } }); check('outside build it prints a note and exits 0', r.status === 0 && /not inside a build chat/.test(r.stdout));
	r = sh(CLI, ['--in', '5m', 'by env'], { env: { BUILD_PROGRESS: `/x/progress/${ID}.jsonl` } }); check('the session comes from $BUILD_PROGRESS', r.status === 0 && /^[0-9a-f]{8}$/.test(r.stdout.trim()), r.stderr);
	console.log('-- deploy.sh rehearsal');
	const repo = mkdtempSync('/tmp/wake-deploy-repo-'), run = mkdtempSync('/tmp/wake-deploy-run-');
	const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
	mkdirSync(`${repo}/deploy`); mkdirSync(`${repo}/app/lib`, { recursive: true }); mkdirSync(`${repo}/tools`); mkdirSync(`${repo}/app/public`); mkdirSync(`${repo}/app/test`);
	copyFileSync(`${DEPLOY}/deploy.sh`, `${repo}/deploy/deploy.sh`); copyFileSync(`${DEPLOY}/build.service`, `${repo}/deploy/build.service`);
	for (const f of ['build-progress', 'build_progress.py', 'build-wake']) copyFileSync(`${ROOT}/tools/${f}`, `${repo}/tools/${f}`);
	writeFileSync(`${repo}/app/server.mjs`, 'export {};\n'); writeFileSync(`${repo}/app/public/app.js`, '1;\n'); writeFileSync(`${repo}/app/package.json`, '{}\n'); writeFileSync(`${repo}/app/package-lock.json`, '{}\n');
	git('init', '-q', '-b', 'master'); git('add', '-A'); git('commit', '-qm', 'one'); const head = git('rev-parse', 'HEAD').trim();
	const bin = mkdtempSync('/tmp/wake-deploy-bin-'); writeFileSync(`${bin}/npm`, '#!/bin/sh\nmkdir -p node_modules\nexit 0\n'); chmodSync(`${bin}/npm`, 0o755);
	const dep = (args, extra = {}) => sh('bash', [`${repo}/deploy/deploy.sh`, ...args], { env: { PATH: `${bin}:${process.env.PATH}`, DEPLOY_TEST: run, BUILD_HEALTH: `http://127.0.0.1:${PORT}/healthz`, HEALTH_WAIT: '5', HOME: run, BUILD_CTL_SOCKET: SOCK, ...extra } });
	let d = dep([`--from=${ID}`, '--restart', '--force']); // --force: restart without waiting
	const wid = /wake-up ([0-9a-f]{8}) set/.exec(d.stdout)?.[1];
	check('deploy prints the wake id and exits 0', d.status === 0 && Boolean(wid), d.stdout.slice(-400) + d.stderr.slice(-300));
	let w = (await api('GET', W)).j.wakes.find((x) => x.id === wid);
	check('it is an after-restart hook on the installed commit, set by the deploy', w?.state === 'waiting' && w.by === 'deploy' && w.when.after_restart && w.when.commit === head && w.deadline - w.created === (2 * 2700 + 1200) * 1000 && !w.when.unit, JSON.stringify(w));
	// the delayed job's hook is on its own unit (DEPLOY_UNIT, set by --delayed): rehearsed with a live transient unit
	const unit = `wk-e2e-${process.pid}`; sh('systemd-run', ['--user', '--quiet', '--collect', `--unit=${unit}`, 'sleep', '120']);
	try {
		d = dep([`--from=${ID}`, '--restart', '--force'], { DEPLOY_UNIT: unit });
		const uid = /wake-up ([0-9a-f]{8}) set/.exec(d.stdout)?.[1], uw = (await api('GET', W)).j.wakes.find((x) => x.id === uid);
		check('a deploy job with DEPLOY_UNIT waits on that unit as well, and on the restart onto the commit', uw?.state === 'waiting' && uw.when.unit === unit && uw.when.after_restart && uw.when.commit === head && uw.deadline - uw.created === (2 * 2700 + 1200) * 1000, JSON.stringify(uw) + d.stderr.slice(-200));
		await api('DELETE', `${W}/${uid}`);
	} finally { sh('systemctl', ['--user', 'stop', unit]); }
	// the real flow: the OUTER run registered the hook on the job's unit and passes its id to the job (--wake=ID)
	const jobUnit = `build-deploy-rehearsal-${process.pid}`, outerWake = (message) => api('POST', W, { message, by: 'deploy', when: { after_restart: true, commit: head, unit: jobUnit }, deadline_s: 2 * 2700 + 1200 });
	const e1 = await outerWake('job end');
	d = dep(['--job', `--from=${ID}`, `--wake=${e1.j.id}`]);
	w = (await api('GET', W)).j.wakes.find((x) => x.id === e1.j.id);
	check('a deploy that ends without a restart fires its hook with the outcome', d.status === 0 && w.state === 'fired' && /without restarting build/i.test(w.reason), `${d.status} ${JSON.stringify(w)} ${d.stdout.slice(-200)}`);
	// a refused deploy in the job run (dirty tree)
	writeFileSync(`${repo}/app/new.txt`, 'x\n');
	const e2 = await outerWake('refused');
	d = dep(['--job', `--from=${ID}`, `--wake=${e2.j.id}`], { DEPLOY_GUARD: '1' });
	w = (await api('GET', W)).j.wakes.find((x) => x.id === e2.j.id);
	check('a refused deploy fires its hook too', d.status === 1 && w.state === 'fired' && /refused: app\/ or deploy\/ has uncommitted/.test(w.reason), JSON.stringify(w) + d.stderr.slice(-200));
	// a job run WITHOUT --wake= into a refusing guard still registers (at the start, before the guard) and fires
	const before = new Set((await api('GET', W)).j.wakes.map((x) => x.id));
	d = dep(['--job', `--from=${ID}`], { DEPLOY_GUARD: '1', DEPLOY_UNIT: jobUnit });
	const made = (await api('GET', W)).j.wakes.find((x) => !before.has(x.id));
	check('a job without --wake= registers before its guard and a refusal fires it', d.status === 1 && made?.state === 'fired' && made.when.unit === jobUnit && /refused/.test(made.reason), `${d.status} ${JSON.stringify(made)} ${d.stderr.slice(-200)}`);
	check('no wake without a session', !/wake-up/.test(dep(['--restart', '--force']).stdout));
	rmSync(repo, { recursive: true, force: true }); rmSync(run, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true });
	console.log('-- a restart of build fires the after-restart hook');
	const keep = await api('POST', W, { message: 'still here after a restart', when: { in_s: 3600 } });
	const c = await api('POST', W, { message: 'did it come back?', by: 'deploy', when: { after_restart: true, commit: head } });
	await stop(); await start();
	rw = await rowOf(); check('a waiting wake-up is still on the row after the restart (wakes.json)', rw?.wakeList?.some((x) => x.id === keep.j.id && x.message === 'still here after a restart'), JSON.stringify(rw?.wakeList));
	let fired = null; for (let i = 0; i < 40 && !fired; i++) { await new Promise((r) => setTimeout(r, 500)); const x = (await api('GET', W)).j?.wakes?.find((y) => y.id === c.j.id); if (x?.state === 'fired') fired = x; }
	check('fired once the new build was up', Boolean(fired) && /build restarted/.test(fired.reason), JSON.stringify(fired));
	q = (await api('GET', `/api/sessions/${ID}`)).j.status.queued;
	check('and it waits in the chat as a message', q.some((m) => m.text.startsWith(`[Wake-up ${c.j.id} from build: build restarted`)), JSON.stringify(q.map((m) => m.text.slice(0, 60))));
	check('the wake file survived the restart', JSON.parse(readFileSync(`${D}/data/wakes.json`, 'utf8')).wakes.length >= 6);
} catch (e) { failed++; console.log('FAIL exception', e.stack); }
finally { await stop(); rmSync(D, { recursive: true, force: true }); }
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
}
