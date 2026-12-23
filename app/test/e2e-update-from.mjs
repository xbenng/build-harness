// An update FROM a published release TO this tree, by that release's own updater, on a REAL throwaway Docker install (needs Docker and the
// published release's images, pulled when missing; about 5-10 minutes):
//   node app/test/e2e-update-from.mjs [--from VERSION] [--owner OWNER] [--repo NAME] [--keep]
// Why (2026-12-18): 2026.12.18-2 and -3 put the Tailscale and Cloudflare services in compose.yaml; the updater of 2026.12.17-1 (stable,
// and every edge install until then) refused every update from then on. e2e-updater.mjs builds its releases from THIS tree, so its updater
// is always the new one and could not see that. This one installs the published bundle and images of --from (default: the stable release
// the public index names) and lists a candidate built from this tree; the OLD updater must take it.
// 1. downloads build-FROM.tar.gz from the public repo's release (no token), checks it against its .sha256, installs it with its own
//    install.sh (--local-images, project "updfrom", its own subnet, a throwaway port);
// 2. exports this tree (scripts/export-public.sh --owner --repo), builds the app image as CANDIDATE (a version no release uses), re-tags
//    FROM's voice image, and makes the bundle as release.sh does (its file list, its version defaults), signed with a THROWAWAY key that
//    compose.override.yaml mounts over the images' release keys;
// 3. serves the index and bundles locally and lists CANDIDATE on edge: FROM's updater must check, prepare and apply it (page version,
//    BUILD_TAG, the bundle files laid over, COMPOSE_FILE kept) and recreate itself on CANDIDATE;
// 4. (keys by role, #36) the keys mounted over the images' carry keys.json as release-keys/ does: the throwaway key may sign edge only, a second
//    throwaway key stable only. FROM ignores keys.json (it trusts every .pem), so it still takes the candidate; the candidate's own updater
//    must then take a stable version only from a stable.json the STABLE key signed (asked through its /prepare: a refusal names the key,
//    a pass gets as far as the download, which does not exist);
// 5. removes every container, volume, network, CANDIDATE image and folder it made (FROM's images are left: they are the published ones).
import { spawnSync, execFileSync, execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, cpSync, existsSync, appendFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const KEEP = process.argv.includes('--keep');
// the public repo: --owner/--repo, else GITHUB_REPOSITORY (the release-gate workflow), else RELEASE_SLUG (release.sh passes it to pkg-check)
const [OWNER, NAME] = [arg('--owner', ''), arg('--repo', '')].every(Boolean) ? [arg('--owner'), arg('--repo')] : (process.env.GITHUB_REPOSITORY || process.env.RELEASE_SLUG || '').split('/');
const SLUG = `${OWNER}/${NAME}`;
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(SLUG)) throw new Error('e2e-update-from: which public repo? --owner O --repo R, or RELEASE_SLUG=O/R');
const APP = `ghcr.io/${OWNER}/${NAME}-app`, VOICE = `ghcr.io/${OWNER}/${NAME}-voice`;
// the files release.sh puts in a bundle (its "for f in compose.yaml ..." list, $SIDECAR_FILES spelled out): release.test.mjs checks they
// agree. A copy here because the public repo's checkout, where the release-gate workflow runs this, has no scripts/release.sh.
const BUNDLE_FILES = ['compose.yaml', 'compose.host.yaml', 'compose.history.yaml', 'compose.windows.yaml', 'compose.history-windows.yaml',
	'compose.host-windows.yaml', 'compose.remote.yaml', 'compose.tailscale.yaml', 'compose.cloudflare.yaml', '.env.example', 'install.sh', 'install.ps1',
	'docs/windows.md', 'runner', 'docker/Caddyfile', 'docker/Caddyfile.lan', 'README.md', 'LICENSE', 'SECURITY.md'];
const CAND = '2026.12.31-900'; // newer than any release, and never one release.sh would make (it counts up from 1 per day)
const P = 'updfrom', GW = '172.29.87.1'; // a subnet of its own (compose.yaml's 172.29.88.0/24 and e2e-updater's .89 may be in use)
const KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const sign = (data, k = KEY) => crypto.sign('sha256', Buffer.from(data), k.privateKey);
const SKEY = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); // the stable-only key
const keyId = (k) => crypto.createHash('sha256').update(k.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
const CAND2 = '2026.12.31-901'; // a stable version that is named, never built
const W = mkdtempSync('/tmp/e2e-update-from-');
const log = (...a) => console.log('[e2e-update-from]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => { if (c) log('ok  ', m); else { failures++; log('FAIL', m); } };
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...o });
const must = (cmd, args, o = {}) => { const r = sh(cmd, args, o); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}\n${(r.stdout || '') + (r.stderr || '')}`.slice(-3000)); return r.stdout.trim(); };
const clean = () => {
	sh('docker', ['compose', '-p', P, 'down', '-v', '--remove-orphans', '-t', '5'], { cwd: path.join(W, 'install') });
	const ids = (...a) => sh('docker', [...a, '--filter', `label=com.docker.compose.project=${P}`]).stdout.split('\n').filter(Boolean);
	for (const id of ids('ps', '-aq')) sh('docker', ['rm', '-f', '-v', id]);
	for (const id of ids('volume', 'ls', '-q')) sh('docker', ['volume', 'rm', '-f', id]);
	for (const id of ids('network', 'ls', '-q')) sh('docker', ['network', 'rm', id]);
	// (the updater's self-recreate helper, build-updater-self-*, carries no project label and removes itself: never matched by name here,
	// a real install's helper could be running at the same moment)
	for (const r of [APP, VOICE]) sh('docker', ['rmi', '-f', `${r}:${CAND}`]);
	if (KEEP) return;
	sh('docker', ['run', '--rm', '-v', `${W}:/w`, 'busybox', 'sh', '-c', 'rm -rf /w/install /w/export /w/bundle']); // files the containers (root) made
	rmSync(W, { recursive: true, force: true });
};
const fetchText = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); };

let server;
async function main() {
	// ---- the published release we update FROM ----
	let FROM = arg('--from', '');
	if (!FROM) FROM = JSON.parse(String(await fetchText(`https://raw.githubusercontent.com/${SLUG}/main/releases.json`))).channels?.stable;
	if (!/^\d{4}\.\d{2}\.\d{2}-\d+$/.test(FROM || '')) throw new Error(`no published release to start from (${FROM})`);
	log(`from ${FROM} (published) to ${CAND} (this tree)`);
	const REL = path.join(W, 'releases'); mkdirSync(REL, { recursive: true });
	const dl = `https://github.com/${SLUG}/releases/download/v${FROM}`;
	const tgz0 = await fetchText(`${dl}/build-${FROM}.tar.gz`), sha0 = String(await fetchText(`${dl}/build-${FROM}.tar.gz.sha256`)).split(/\s+/)[0];
	if (crypto.createHash('sha256').update(tgz0).digest('hex') !== sha0) throw new Error(`build-${FROM}.tar.gz does not match its .sha256`);
	for (const r of [APP, VOICE]) if (sh('docker', ['image', 'inspect', `${r}:${FROM}`]).status !== 0) { log(`pulling ${r}:${FROM}`); must('docker', ['pull', '-q', `${r}:${FROM}`], { timeout: 3_600_000 }); }
	// ---- the candidate: this tree, exported, built, bundled the way release.sh does ----
	const EXP = path.join(W, 'export');
	if (existsSync(path.join(ROOT, 'scripts/export-public.sh'))) {
		log('exporting this tree');
		must('bash', [path.join(ROOT, 'scripts/export-public.sh'), EXP, '--owner', OWNER, '--repo', NAME], { cwd: ROOT });
	} else { // the public repo's checkout (its release-gate workflow): this tree already is the export
		log('copying this tree (already exported)');
		mkdirSync(EXP, { recursive: true });
		must('bash', ['-c', 'git -C "$1" archive HEAD | tar -x -C "$2"', '_', ROOT, EXP]);
	}
	log(`building ${APP}:${CAND} (minutes the first time)`);
	must('docker', ['build', '--platform', 'linux/amd64', '-f', path.join(EXP, 'docker/Dockerfile'), '--build-arg', `BUILD_VERSION=${CAND}`, '-t', `${APP}:${CAND}`, EXP], { cwd: EXP, timeout: 3_000_000 });
	must('docker', ['tag', `${VOICE}:${FROM}`, `${VOICE}:${CAND}`]);
	const files = BUNDLE_FILES;
	const B = path.join(W, 'bundle', `build-${CAND}`); mkdirSync(B, { recursive: true });
	for (const f of files) if (existsSync(path.join(EXP, f))) { mkdirSync(path.dirname(path.join(B, f)), { recursive: true }); cpSync(path.join(EXP, f), path.join(B, f), { recursive: true }); }
	const sed = (f, a, b) => writeFileSync(path.join(B, f), readFileSync(path.join(B, f), 'utf8').replace(a, b));
	sed('.env.example', /^BUILD_TAG=latest$/m, `BUILD_TAG=${CAND}`); sed('compose.yaml', /BUILD_TAG:-latest/g, `BUILD_TAG:-${CAND}`); sed('install.sh', 'TAG=latest YES=0', `TAG=${CAND} YES=0`);
	writeFileSync(path.join(B, 'VERSION'), `${CAND}\n`);
	must('tar', ['-C', path.join(W, 'bundle'), '-czf', path.join(REL, `build-${CAND}.tar.gz`), `build-${CAND}`]);
	const shaText = `${crypto.createHash('sha256').update(readFileSync(path.join(REL, `build-${CAND}.tar.gz`))).digest('hex')}  build-${CAND}.tar.gz\n`;
	writeFileSync(path.join(REL, `build-${CAND}.tar.gz.sha256`), shaText); writeFileSync(path.join(REL, `build-${CAND}.tar.gz.sha256.sig`), sign(shaText));
	// ---- the release site ----
	let listed = [FROM], edge = FROM, stableDoc = null, stableBy = SKEY;
	const index = () => ({ keyId: 'e2e', channels: { edge, stable: FROM }, releases: listed.slice().reverse().map((v) => ({ version: v, date: '2026-12-31', changes: [`Change in ${v}`] })) });
	server = http.createServer((req, res) => {
		const u = req.url.split('?')[0], t = JSON.stringify(index());
		if (/^\/(main|releases\/latest\/download)\/releases\.json$/.test(u)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(t); }
		if (/^\/(main|releases\/latest\/download)\/releases\.json\.sig$/.test(u)) { res.writeHead(200); return res.end(sign(t)); }
		if (stableDoc && u === '/main/stable.json') { res.writeHead(200); return res.end(stableDoc); }
		if (stableDoc && u === '/main/stable.json.sig') { res.writeHead(200); return res.end(sign(stableDoc, stableBy)); }
		const m = /^\/releases\/download\/v([\d.-]+)\/(.+)$/.exec(u);
		if (m && existsSync(path.join(REL, m[2]))) { res.writeHead(200); return res.end(readFileSync(path.join(REL, m[2]))); }
		res.writeHead(404); res.end('no');
	});
	await new Promise((r) => server.listen(0, '0.0.0.0', r));
	const SITE = `http://${GW}:${server.address().port}`;
	// ---- install FROM with its own install.sh ----
	const port = [...Array(20).keys()].map((i) => 3940 + i).find((p) => sh('bash', ['-c', `exec 3<>/dev/tcp/127.0.0.1/${p}`], { stdio: 'ignore' }).status !== 0);
	const IN = path.join(W, 'install'); mkdirSync(IN, { recursive: true });
	writeFileSync(path.join(W, 'from.tar.gz'), tgz0); must('tar', ['-xzf', path.join(W, 'from.tar.gz'), '-C', IN, '--strip-components=1']);
	writeFileSync(path.join(IN, 'compose.override.yaml'), `networks:\n  default:\n    ipam: !override\n      config:\n        - subnet: 172.29.87.0/24\n          gateway: ${GW}\nservices:\n  build:\n    volumes:\n      - ./testkeys:/opt/build/release-keys:ro\n  updater:\n    volumes:\n      - ./testkeys:/opt/build/release-keys:ro\n`);
	mkdirSync(path.join(IN, 'testkeys')); writeFileSync(path.join(IN, 'testkeys/test.pem'), KEY.publicKey.export({ type: 'spki', format: 'pem' }));
	writeFileSync(path.join(IN, 'testkeys/stable.pem'), SKEY.publicKey.export({ type: 'spki', format: 'pem' }));
	writeFileSync(path.join(IN, 'testkeys/keys.json'), JSON.stringify({ keys: [{ file: 'test.pem', id: keyId(KEY), roles: ['edge'] }, { file: 'stable.pem', id: keyId(SKEY), roles: ['stable'] }], revoked: [] }));
	const env0 = { PATH: process.env.PATH, HOME: process.env.HOME, COMPOSE_PROJECT_NAME: P, BUILD_RELEASE_BASE: `${SITE}/releases`, BUILD_RELEASE_RAW: `${SITE}/main`, ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}) };
	log(`installing ${FROM} on port ${port}`);
	must('env', ['-i', ...Object.entries(env0).map(([k, v]) => `${k}=${v}`), path.join(IN, 'install.sh'), '--yes', '--local-images', '--port', String(port), '--owner', OWNER, '--tag', FROM, '--channel', 'edge', '--name', 'e2e'], { cwd: IN, timeout: 600_000 });
	writeFileSync(path.join(IN, '.env'), readFileSync(path.join(IN, '.env'), 'utf8').replace(/^DIRECT_ALLOW=.*$/m, `DIRECT_ALLOW=${GW}`));
	appendFileSync(path.join(IN, '.env'), 'UPDATE_WINDOW=any\nUPDATE_IDLE_MIN=0\nUPDATE_PULL=0\nUPDATE_TICK_MS=2000\nUPDATE_CHECK_MS=3000\nUPDATE_FIRST_MS=1000\nUPDATE_HEALTH_TIMEOUT_S=60\nUPDATE_WAIT_MIN=1\n');
	const filesBefore = /^COMPOSE_FILE=(.*)$/m.exec(readFileSync(path.join(IN, '.env'), 'utf8'))?.[1] ?? '';
	must('docker', ['compose', '-p', P, 'up', '-d'], { cwd: IN });
	const base = `http://127.0.0.1:${port}`;
	const get = async (p) => { try { return await (await fetch(base + p, { signal: AbortSignal.timeout(5000) })).json(); } catch { return null; } };
	const until = async (what, fn, ms) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(2000); } log(`timed out waiting for ${what}`); return null; };
	ok(await until(`${FROM} to answer`, async () => (await get('/api/site'))?.version === FROM, 180_000), `the install runs ${FROM}`);
	ok(Boolean(await until('/api/updates', async () => (await get('/api/updates'))?.supported, 60_000)), `${FROM}'s updater is reachable`);
	// ---- list the candidate: FROM's own updater must take it ----
	listed = [FROM, CAND]; edge = CAND;
	log(`listing ${CAND}`);
	const moved = await until(`the page to report ${CAND}`, async () => (await get('/api/site'))?.version === CAND, 420_000);
	ok(moved, `${FROM}'s updater moved the install to ${CAND}`);
	if (!moved) {
		const u = await get('/api/updates'); log('updates:', JSON.stringify({ phase: u?.phase, error: u?.error, history: u?.history?.slice(0, 2), job: u?.job }).slice(0, 800));
		log('updater log:', sh('docker', ['logs', '--tail', '30', `${P}-updater-1`]).stdout.slice(-2500));
		return;
	}
	const envNow = readFileSync(path.join(IN, '.env'), 'utf8');
	ok(new RegExp(`^BUILD_TAG=${CAND}$`, 'm').test(envNow), 'BUILD_TAG moved to the candidate');
	ok((/^COMPOSE_FILE=(.*)$/m.exec(envNow)?.[1] ?? '') === filesBefore, `COMPOSE_FILE kept (${filesBefore || 'unset'})`);
	ok(readFileSync(path.join(IN, 'VERSION'), 'utf8').trim() === CAND && existsSync(path.join(IN, 'compose.tailscale.yaml')) && !/tailscale|cloudflared/.test(readFileSync(path.join(IN, 'compose.yaml'), 'utf8').replace(/^\s*#.*$/gm, '')), "the candidate's bundle files were laid over (the tunnel files beside compose.yaml, not in it)");
	await sleep(15_000); // the detached helper recreates the updater itself
	const ub = sh('docker', ['exec', `${P}-updater-1`, 'printenv', 'BUILD_VERSION']).stdout.trim();
	ok(ub === CAND, `the updater recreated itself on ${CAND} (is ${ub || 'gone'})`);
	const h = await until('the new app to record the update', async () => { const v = await get('/api/updates'); return v?.history?.[0]?.type === 'updated' ? v : null; }, 120_000);
	ok(h?.history?.[0]?.from === FROM && h.history[0].to === CAND, `history says updated ${FROM} -> ${CAND}`);
	// ---- the candidate's updater under keys.json: stable only from the stable key ----
	if (sh('docker', ['exec', `${P}-updater-1`, 'printenv', 'BUILD_VERSION']).stdout.trim() !== CAND) { // (its own recreate is checked above; this part needs the new one)
		log('starting the candidate\'s updater by hand for the key checks');
		sh('docker', ['compose', '-p', P, 'up', '-d', '--no-deps', 'updater'], { cwd: IN, env: { ...process.env, COMPOSE_PROJECT_NAME: P } });
		await until('the candidate updater', async () => sh('docker', ['exec', `${P}-updater-1`, 'printenv', 'BUILD_VERSION']).stdout.trim() === CAND, 60_000);
		await sleep(3000);
	}
	const prep = (v, ch) => { // the updater's own /prepare, from inside its container (its token is in its env): the finished job
		const code = `const h={authorization:'Bearer '+process.env.UPDATER_TOKEN,'content-type':'application/json'},B='http://127.0.0.1:3010';(async()=>{const r=await fetch(B+'/prepare',{method:'POST',headers:h,body:JSON.stringify({version:'${v}',channel:'${ch}'})});if(r.status!==202){console.log(JSON.stringify({http:r.status,error:await r.text()}));return}for(let i=0;i<120;i++){const j=(await(await fetch(B+'/status',{headers:h})).json()).job;if(j&&j.version==='${v}'&&j.state!=='running'){console.log(JSON.stringify(j));return}await new Promise(x=>setTimeout(x,1000))}console.log('{"error":"timeout"}')})()`;
		// async: a spawnSync here would block this process, and with it the release site the updater is reading
		return new Promise((resolve) => execFile('docker', ['exec', `${P}-updater-1`, 'node', '-e', code], { timeout: 180_000 }, (e, out) => { try { resolve(JSON.parse(String(out).trim().split('\n').pop() || '{}')); } catch { resolve({ error: String(e?.message || out).slice(0, 200) }); } }));
	};
	stableDoc = JSON.stringify({ channel: 'stable', version: CAND2, bundle: `build-${CAND2}.tar.gz`, sha256: 'b'.repeat(64), issued: new Date().toISOString(), expires: new Date(Date.now() + 864e5).toISOString() }, null, 2);
	stableBy = KEY; let j = await prep(CAND2, 'stable');
	ok(/not signed by a stable release key/.test(j.error || ''), `the edge key's stable.json is refused (${(j.error || JSON.stringify(j)).slice(0, 120)})`);
	stableBy = SKEY; j = await prep(CAND2, 'stable');
	ok(j.state === 'failed' && !/release key|keys\.json|expired|not the stable release/.test(j.error || '') && /404|download|answered/.test(j.error || ''), `the stable key's stable.json is taken (it fails only at the download: ${(j.error || JSON.stringify(j)).slice(0, 120)})`);
}
let failed = false;
try { await main(); } catch (e) { failed = true; console.error(e.stack || e.message); }
finally { try { server?.close(); } catch {} log(KEEP ? `keeping everything (--keep): ${W}` : 'cleaning up'); clean(); }
log(failures || failed ? `FAILED (${failures} checks${failed ? ', and an error' : ''})` : 'all checks passed');
process.exitCode = failures || failed ? 1 : 0;
