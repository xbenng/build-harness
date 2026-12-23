// node test/restart-wakes-e2e.mjs: a deploy restart wakes the chats it cut short (lib/restart-wakes.mjs). Its own instance, a REAL
// working chat (Haiku, running `sleep 60`) and an idle one; a deploy.sh rehearsal (DEPLOY_TEST, --force) whose `systemctl restart`
// really restarts the instance (DEPLOY_TEST_RESTART: SIGTERM to the server only, as systemd does: the chats live in their own scopes).
// Then: the marker says what was recorded, deploy.sh prints it, the new server fires the after-restart wake into the working chat and
// a new turn starts with the "cut short" message; the idle chat gets nothing. A second rehearsal with --no-wake-chats records nothing.
// About 60 to 90 s; costs two short Haiku turns.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDeployDir } from './find-deploy.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(here, '..', '..');
const DEPLOY = findDeployDir(ROOT);
// no deploy.sh to rehearse: say so and do nothing (a labeled block, so the script needs no process.exit for it)
run: {
if (!DEPLOY) { console.log('skip  restart-wakes-e2e: no deploy/ here and no ops repo (git config build.opsTree, default <main checkout>/ops) with deploy/deploy.sh'); break run; }
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = mkdtempSync('/tmp/build-test-rw-'); for (const d of ['data', 'scratch']) mkdirSync(`${D}/${d}`);
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const PORT = await freePort(), BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'PORT', 'BUILD_LIVE', 'INVOCATION_ID']) delete env[k];
for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CODE_') || k.startsWith('CJOB_') || k.startsWith('JOBS_')) delete env[k];
let srv = null, log = '';
const start = async () => {
	log = '';
	srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, ACCOUNTS: 'personal:', PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: '', DEFAULT_MODEL: 'claude-haiku-4-5-20251001', BOARD_TRIAGE: 'rules', BOARD_NOTIFY: '0', VOICE_NOTIFY: '0', SHARE_NOTIFY: '0', SEARCH_WARM: '0', JOBS_DRYRUN: '1', CHAT_SCOPE: '0', DESKTOPS: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
	for (let i = 0; i < 200 && !/build on /.test(log); i++) await sleep(100);
};
const killAll = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch {} };
process.on('exit', killAll);
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, j }; };
const st = async (id) => (await api('GET', `/api/sessions/${id}`)).j?.status || {};
const wakesOf = () => { try { return JSON.parse(readFileSync(`${D}/data/wakes.json`, 'utf8')).wakes; } catch { return []; } };

// a minimal git tree for deploy.sh, as in wakes-e2e.mjs
const repo = mkdtempSync('/tmp/rw-deploy-repo-'), bin = mkdtempSync('/tmp/rw-deploy-bin-');
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
mkdirSync(`${repo}/deploy`); mkdirSync(`${repo}/app/lib`, { recursive: true }); mkdirSync(`${repo}/tools`); mkdirSync(`${repo}/app/public`); mkdirSync(`${repo}/app/test`);
copyFileSync(`${DEPLOY}/deploy.sh`, `${repo}/deploy/deploy.sh`); copyFileSync(`${DEPLOY}/build.service`, `${repo}/deploy/build.service`);
for (const f of ['build-progress', 'build_progress.py', 'build-wake']) copyFileSync(`${ROOT}/tools/${f}`, `${repo}/tools/${f}`);
writeFileSync(`${repo}/app/server.mjs`, 'export {};\n'); writeFileSync(`${repo}/app/public/app.js`, '1;\n'); writeFileSync(`${repo}/app/package.json`, '{}\n'); writeFileSync(`${repo}/app/package-lock.json`, '{}\n');
git('init', '-q', '-b', 'master'); git('add', '-A'); git('commit', '-qm', 'one'); const head = git('rev-parse', 'HEAD').trim();
writeFileSync(`${bin}/npm`, '#!/bin/sh\nmkdir -p node_modules\nexit 0\n'); chmodSync(`${bin}/npm`, 0o755);
// one rehearsal; its `systemctl restart` SIGTERMs the server (not its group: the chats' claude would die first) and drops a flag
// file; this script then starts the next server, which deploy.sh's health check waits for
const deploy = (args) => new Promise((resolve) => {
	const flag = `${D}/restarted`; rmSync(flag, { force: true });
	const restart = `kill -TERM ${srv.pid}; for i in $(seq 1 100); do kill -0 ${srv.pid} 2>/dev/null || break; sleep 0.2; done; touch ${flag}`;
	const p = spawn('bash', [`${repo}/deploy/deploy.sh`, ...args], { env: { ...env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_TEST: D, BUILD_HEALTH: `${BASE}/healthz`, HEALTH_WAIT: '30', HOME: D, DEPLOY_TEST_RESTART: restart }, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = ''; p.stdout.on('data', (c) => (out += c)); p.stderr.on('data', (c) => (out += c));
	const poll = setInterval(() => { if (existsSync(flag)) { clearInterval(poll); rmSync(flag, { force: true }); killAll(); start(); } }, 200);
	p.on('exit', (code) => { clearInterval(poll); resolve({ code, out }); });
});

try {
	await start();
	check('instance up', /build on /.test(log), log.slice(-300));
	const A = (await api('POST', '/api/sessions', { cwd: `${D}/scratch`, account: 'personal' })).j?.id;
	const B = (await api('POST', '/api/sessions', { cwd: `${D}/scratch`, account: 'personal' })).j?.id;
	check('two chats', /^[0-9a-f-]{36}$/.test(A || '') && /^[0-9a-f-]{36}$/.test(B || ''));
	await api('POST', `/api/sessions/${A}/messages`, { text: 'Use the Bash tool to run exactly `sleep 60` (foreground, not in the background), then reply with the single word: done.' });
	let busy = false; for (let i = 0; i < 90 && !busy; i++) { await sleep(1000); const h = (await api('GET', '/healthz')).j; busy = (h?.busy || []).some((b) => b.id === A && /working/.test(b.why)); }
	check('chat A is working (a real turn)', busy);
	await sleep(4000); // well into the sleep
	console.log('-- deploy.sh rehearsal, --force: the restart cuts chat A short');
	const d = await deploy(['--restart', '--force']);
	check('deploy finished', d.code === 0, d.out.slice(-600));
	const m = JSON.parse(readFileSync(`${D}/data/restart-wakes.json`, 'utf8'));
	check('the marker carries the commit and what the old server recorded', m.commit === head && m.recordedAt && m.chats.length === 1 && m.chats[0].id === A && m.max === 10, JSON.stringify(m));
	check('deploy.sh says it', /the restart cut 1 working chat\(s\) short: build wakes 1 of them/.test(d.out), d.out.slice(-400));
	const hook = wakesOf().find((w) => w.chat === A && w.by === 'restart');
	check('an after-restart hook on the deployed commit for A, none for B', hook?.when.after_restart && hook.when.commit === head && !wakesOf().some((w) => w.chat === B), JSON.stringify(wakesOf()));
	let fired = null; for (let i = 0; i < 40 && !fired; i++) { await sleep(500); fired = wakesOf().find((w) => w.id === hook?.id && w.state === 'fired'); }
	check('the new server fired it at boot with the restart reason', Boolean(fired) && /^build restarted/.test(fired.reason) && fired.delivered, JSON.stringify(fired));
	// the transcript Claude Code writes is the proof the message went into a real turn
	const tx = (id) => { try { return readFileSync(path.join(os.homedir(), '.claude', 'projects', `${D}/scratch`.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`), 'utf8'); } catch { return ''; } };
	let woke = false, sawWorking = false;
	for (let i = 0; i < 60 && !woke; i++) { await sleep(1000); if ((await st(A)).state === 'working') sawWorking = true; woke = tx(A).includes('Your turn was cut short: build restarted to install a deploy'); }
	check('chat A got the "cut short" message as a new turn (in its transcript)', woke, tx(A).slice(-300));
	const answered = () => /"type":"assistant"/.test(tx(A).split('Your turn was cut short').slice(1).join('') || '');
	for (let i = 0; i < 60 && !(sawWorking && answered()); i++) { if ((await st(A)).state === 'working') sawWorking = true; if (answered()) break; await sleep(1000); }
	check('and a turn ran for it (Claude answered it)', answered(), `working seen: ${sawWorking}`);
	check('chat B got nothing', !tx(B).includes('cut short') && !(await st(B)).queued?.length);
	// let A's woken turn finish quietly before the next restart (it may rerun the sleep: interrupt it)
	await api('POST', `/api/sessions/${A}/interrupt`, {}).catch(() => null);
	console.log('-- --no-wake-chats: nothing is recorded');
	await sleep(1500);
	const d2 = await deploy(['--restart', '--force', '--no-wake-chats']);
	check('second deploy finished and says it is off', d2.code === 0 && /not waking chats this restart cuts short \(switched off\)/.test(d2.out), d2.out.slice(-400));
	check('no marker left, no new hook', !existsSync(`${D}/data/restart-wakes.json`) && wakesOf().filter((w) => w.by === 'restart').length === 1);
} catch (e) { failed++; console.log('FAIL exception', e.stack); }
finally {
	killAll(); await sleep(500);
	try { execFileSync('node', [path.join(here, 'cleanup.mjs'), D], { stdio: 'inherit' }); } catch {}
	rmSync(D, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exitCode = failed ? 1 : 0;
}
