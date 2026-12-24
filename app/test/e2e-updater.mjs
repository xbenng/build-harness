// End-to-end test of the updater against a REAL throwaway Docker install (needs Docker, about 6-12 minutes the first time):
//   node app/test/e2e-updater.mjs [--keep]
// 1. exports the committed tree (scripts/export-public.sh), builds the app image three ways (fake releases 2026.12.20-1, -2 and a -3 whose
//    container exits at once), re-tags the voice image that is already on this machine, and makes a release bundle for each (as release.sh does);
// 2. serves releases.json and the bundles from a local HTTP server (BUILD_RELEASE_BASE / BUILD_RELEASE_RAW, as install.sh and the updater read them);
// 3. installs release 1 with the bundle's own install.sh (--local-images, a throwaway port 3970-3989, project name "updtest", env -i);
// 4. lists release 2: the updater must move the install to it (images, bundle files, BUILD_TAG, the page's version, history, what's new,
//    a new updater container) with no chat busy;
// 5. lists release 3 (health check fails): it must be rolled back to release 2, marked bad, and told;
// 5b. signed releases (audit 2026-12-16 H1): every fake release is signed with a THROWAWAY key that is mounted over the image's release-keys in
//    the app and updater containers (compose.override.yaml); then asks the updater to prepare a release whose checksum is signed by another key,
//    and one whose compose.yaml says `privileged: true` (signed correctly): both must be refused with the reason;
// 6. removes every container, volume, image and folder it made.
// The test's own state is under /tmp/e2e-updater-*; `docker ps -a --filter label=com.docker.compose.project=updtest` shows what it owns.
import { execFileSync, spawnSync, execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, cpSync, existsSync, appendFileSync, chmodSync } from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KEEP = process.argv.includes('--keep');
const P = 'updtest', OWNER = 'testowner', GW = '172.29.89.1'; // a subnet of its own: compose.yaml's 172.29.88.0/24 may be in use (pkg-check, another install)
const V = ['2026.12.20-1', '2026.12.20-2', '2026.12.20-3'];
const V_BADSIG = '2026.12.20-4', V_PRIV = '2026.12.20-5'; // refused at prepare: no image is built for them
const KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), OTHER = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const sign = (data, k = KEY) => crypto.sign('sha256', Buffer.from(data), k.privateKey); // DER, like openssl dgst -sha256 -sign
const W = mkdtempSync('/tmp/e2e-updater-');
const sed2 = (f, a, b) => writeFileSync(f, readFileSync(f, 'utf8').replace(a, b));
const log = (...a) => console.log('[e2e-updater]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => { if (c) log('ok  ', m); else { failures++; log('FAIL', m); } };
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...o });
const must = (cmd, args, o = {}) => { const r = sh(cmd, args, o); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}\n${(r.stdout || '') + (r.stderr || '')}`.slice(-3000)); return r.stdout.trim(); };
const docker = (...a) => must('docker', a);
const clean = () => { // everything this run could have made
	sh('docker', ['compose', '-p', P, 'down', '-v', '--remove-orphans', '-t', '5'], { cwd: path.join(W, 'install') });
	for (const l of sh('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${P}`]).stdout.split('\n').filter(Boolean)) sh('docker', ['rm', '-f', '-v', l]);
	for (const l of sh('docker', ['ps', '-aq', '--filter', 'name=build-updater-self-']).stdout.split('\n').filter(Boolean)) sh('docker', ['rm', '-f', l]);
	for (const l of sh('docker', ['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${P}`]).stdout.split('\n').filter(Boolean)) sh('docker', ['volume', 'rm', '-f', l]);
	for (const l of sh('docker', ['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${P}`]).stdout.split('\n').filter(Boolean)) sh('docker', ['network', 'rm', l]);
	for (const v of V) for (const n of ['app', 'voice']) sh('docker', ['rmi', '-f', `ghcr.io/${OWNER}/build-${n}:${v}`]);
	sh('docker', ['rmi', '-f', `ghcr.io/${OWNER}/build-app:latest`]);
	if (!KEEP) sh('rm', ['-rf', W]);
	// folders the containers (root) made inside the install folder
	if (KEEP) return; sh('docker', ['run', '--rm', '-v', `${W}:/w`, 'busybox', 'sh', '-c', 'rm -rf /w/install /w/export']); sh('rm', ['-rf', W]);
};

let server;
async function main() {
	// ---- the committed tree, exported ----
	log('exporting the committed tree');
	if (existsSync(path.join(ROOT, 'scripts/export-public.sh'))) {
		must('bash', [path.join(ROOT, 'scripts/export-public.sh'), path.join(W, 'export'), '--owner', OWNER, '--repo', 'build'], { cwd: ROOT });
	} else { // the public repo's checkout: this tree already is the export (as in e2e-update-from.mjs)
		mkdirSync(path.join(W, 'export'), { recursive: true });
		must('bash', ['-c', 'git -C "$1" archive HEAD | tar -x -C "$2"', '_', ROOT, path.join(W, 'export')]);
	}
	const EXP = path.join(W, 'export');
	// ---- images ----
	const voice = sh('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', 'reference=*build-harness-voice:edge']).stdout.split('\n')[0] || sh('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', 'reference=*build-voice*']).stdout.split('\n')[0]; // the edge voice image if this machine has one, else any build voice image
	if (!voice) throw new Error('no voice image on this machine to re-tag (docker images | grep voice)');
	for (const v of V.slice(0, 2)) {
		log(`building the app image ${v} (the first build takes minutes; later ones reuse its layers)`);
		must('docker', ['build', '--platform', 'linux/amd64', '-f', path.join(EXP, 'docker/Dockerfile'), '--build-arg', `BUILD_VERSION=${v}`, '-t', `ghcr.io/${OWNER}/build-app:${v}`, EXP], { cwd: EXP, timeout: 3_000_000 });
	}
	writeFileSync(path.join(W, 'Dockerfile.bad'), `FROM ghcr.io/${OWNER}/build-app:${V[1]}\nENV BUILD_VERSION=${V[2]}\nCMD ["node","-e","process.exit(1)"]\n`);
	must('docker', ['build', '-f', path.join(W, 'Dockerfile.bad'), '-t', `ghcr.io/${OWNER}/build-app:${V[2]}`, W]);
	for (const v of V) docker('tag', voice, `ghcr.io/${OWNER}/build-voice:${v}`);
	// ---- bundles (the recipe of scripts/release.sh step 5) ----
	const REL = path.join(W, 'releases'); mkdirSync(REL, { recursive: true });
	const makeBundle = (i, v, { mutate = null, shaKey = KEY } = {}) => {
		const B = path.join(W, 'bundle', `build-${v}`); mkdirSync(B, { recursive: true });
		for (const f of ['compose.yaml', 'compose.host.yaml', 'compose.history.yaml', 'compose.windows.yaml', 'compose.history-windows.yaml', 'compose.host-windows.yaml', '.env.example', 'install.sh', 'install.ps1', 'docs/windows.md', 'runner', 'docker/Caddyfile', 'README.md', 'LICENSE', 'SECURITY.md']) {
			if (existsSync(path.join(EXP, f))) { mkdirSync(path.dirname(path.join(B, f)), { recursive: true }); cpSync(path.join(EXP, f), path.join(B, f), { recursive: true }); }
		}
		const sed = (f, a, b) => writeFileSync(path.join(B, f), readFileSync(path.join(B, f), 'utf8').replace(a, b));
		sed('.env.example', /^BUILD_TAG=latest$/m, `BUILD_TAG=${v}`); sed('compose.yaml', /BUILD_TAG:-latest/g, `BUILD_TAG:-${v}`); sed('install.sh', 'TAG=latest YES=0', `TAG=${v} YES=0`);
		writeFileSync(path.join(B, 'VERSION'), `${v}\n`);
		if (i >= 1) appendFileSync(path.join(B, 'runner/windows/build-runner.mjs'), `\n// release ${v}\n`); // a runner file the second release changes
		if (mutate) mutate(B);
		const tgz = path.join(REL, `build-${v}.tar.gz`);
		must('tar', ['-C', path.join(W, 'bundle'), '-czf', tgz, `build-${v}`]);
		const shaText = `${crypto.createHash('sha256').update(readFileSync(tgz)).digest('hex')}  build-${v}.tar.gz\n`;
		writeFileSync(`${tgz}.sha256`, shaText); writeFileSync(`${tgz}.sha256.sig`, sign(shaText, shaKey));
	};
	for (const [i, v] of V.entries()) makeBundle(i, v);
	makeBundle(2, V_BADSIG, { shaKey: OTHER });   // its checksum is signed by a key nobody trusts
	makeBundle(2, V_PRIV, { mutate: (B) => sed2(path.join(B, 'compose.yaml'), /^  build:\n/m, '  build:\n    privileged: true\n') });   // signed correctly, but asks for root on the host
	// ---- the release site ----
	let listed = [V[0]], edge = V[0];
	const index = () => ({ keyId: 'e2e', channels: { edge, stable: null }, releases: listed.slice().reverse().map((v) => ({ version: v, date: '2026-12-20', changes: [`Change in ${v}`, 'Another change'] })) });
	server = http.createServer((req, res) => {
		const u = req.url.split('?')[0], j = (o) => { const t = JSON.stringify(o); res.writeHead(200, { 'content-type': 'application/json' }); res.end(t); };
		if (u === '/main/releases.json' || u === '/releases/latest/download/releases.json') return j(index());
		if (u === '/main/releases.json.sig' || u === '/releases/latest/download/releases.json.sig') { const t = JSON.stringify(index()); res.writeHead(200); return res.end(sign(t)); } // index() is the same text a moment later: nothing in it changes between the two requests
		const m = /^\/releases\/download\/v([\d.-]+)\/(.+)$/.exec(u);
		if (m && existsSync(path.join(REL, m[2]))) { res.writeHead(200); return res.end(readFileSync(path.join(REL, m[2]))); }
		res.writeHead(404); res.end('no');
	});
	await new Promise((r) => server.listen(0, '0.0.0.0', r));
	const SP = server.address().port, SITE = `http://${GW}:${SP}`; // the compose network's gateway: how the containers reach this machine
	// ---- install release 1 with its own install.sh ----
	const port = [...Array(20).keys()].map((i) => 3970 + i).find((p) => sh('bash', ['-c', `exec 3<>/dev/tcp/127.0.0.1/${p}`], { stdio: 'ignore' }).status !== 0);
	const IN = path.join(W, 'install'); mkdirSync(IN, { recursive: true });
	must('tar', ['-xzf', path.join(REL, `build-${V[0]}.tar.gz`), '-C', IN, '--strip-components=1']);
	const env0 = { PATH: process.env.PATH, HOME: process.env.HOME, COMPOSE_PROJECT_NAME: P, BUILD_RELEASE_BASE: `${SITE}/releases`, BUILD_RELEASE_RAW: `${SITE}/main`, DOCKER_HOST: process.env.DOCKER_HOST || '' };
	if (!env0.DOCKER_HOST) delete env0.DOCKER_HOST;
	// compose.override.yaml (read by every docker compose in the folder, the updater's too) moves the network off compose.yaml's fixed subnet
	writeFileSync(path.join(IN, 'compose.override.yaml'), "networks:\n  default:\n    ipam: !override\n      config:\n        - subnet: 172.29.89.0/24\n          gateway: 172.29.89.1\n");
	// the throwaway public key replaces the image's release keys in the app and the updater (the real ones would refuse these fake releases)
	mkdirSync(path.join(IN, 'testkeys')); writeFileSync(path.join(IN, 'testkeys/test.pem'), KEY.publicKey.export({ type: 'spki', format: 'pem' }));
	appendFileSync(path.join(IN, 'compose.override.yaml'), "services:\n  build:\n    volumes:\n      - ./testkeys:/opt/build/release-keys:ro\n  updater:\n    volumes:\n      - ./testkeys:/opt/build/release-keys:ro\n");
	log(`installing ${V[0]} on port ${port}`);
	must('env', ['-i', ...Object.entries(env0).map(([k, v]) => `${k}=${v}`), path.join(IN, 'install.sh'), '--yes', '--local-images', '--port', String(port), '--owner', OWNER, '--tag', V[0], '--channel', 'edge', '--name', 'e2e'], { cwd: IN, timeout: 600_000 });
	// fast timings, window off (idle decides), no registry, health check within 45 s
	writeFileSync(path.join(IN, '.env'), readFileSync(path.join(IN, '.env'), 'utf8').replace(/^DIRECT_ALLOW=.*$/m, `DIRECT_ALLOW=${GW}`)); // this machine reaches the app from the bridge gateway
	appendFileSync(path.join(IN, '.env'), 'UPDATE_WINDOW=any\nUPDATE_IDLE_MIN=0\nUPDATE_PULL=0\nUPDATE_TICK_MS=2000\nUPDATE_CHECK_MS=3000\nUPDATE_FIRST_MS=1000\nUPDATE_HEALTH_TIMEOUT_S=45\nUPDATE_WAIT_MIN=1\n');
	const envNow = readFileSync(path.join(IN, '.env'), 'utf8');
	ok(/^UPDATER_TOKEN=[0-9a-f]{48}$/m.test(envNow) && /^BUILD_INSTALL_MOUNT=\//m.test(envNow) && /^UPDATE_MODE=auto$/m.test(envNow) && envNow.includes(`BUILD_RELEASE_BASE=${SITE}/releases`), 'install.sh wrote the updater keys to .env');
	must('docker', ['compose', '-p', P, 'up', '-d'], { cwd: IN });
	const base = `http://127.0.0.1:${port}`;
	const get = async (p) => { try { return await (await fetch(base + p, { signal: AbortSignal.timeout(5000) })).json(); } catch { return null; } };
	const until = async (what, fn, ms) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(2000); } log(`timed out waiting for ${what}`); return null; };
	ok(await until('the first install to answer', async () => (await get('/api/site'))?.version === V[0], 120_000), `the page reports ${V[0]}`);
	const v0 = await until('/api/updates', async () => { const v = await get('/api/updates'); return v?.supported ? v : null; }, 60_000);
	ok(Boolean(v0), 'the updater is reachable from the app (supported)');
	// ---- release 2: the updater moves the install to it ----
	listed = [V[0], V[1]]; edge = V[1];
	log(`listing ${V[1]}`);
	ok(await until(`the page to report ${V[1]}`, async () => (await get('/api/site'))?.version === V[1], 300_000), `the install moved to ${V[1]} by itself`);
	const tagNow = readFileSync(path.join(IN, '.env'), 'utf8');
	ok(new RegExp(`^BUILD_TAG=${V[1]}$`, 'm').test(tagNow), 'BUILD_TAG in .env moved to the new version'); ok(tagNow.includes('UPDATER_TOKEN=') && tagNow.includes(`BUILD_RELEASE_BASE=${SITE}/releases`), '.env kept its other settings');
	ok(readFileSync(path.join(IN, 'VERSION'), 'utf8').trim() === V[1] && readFileSync(path.join(IN, 'runner/windows/build-runner.mjs'), 'utf8').includes(`release ${V[1]}`), 'the bundle files were laid over the install folder');
	const v1 = await until('the new app to know it was updated', async () => { const v = await get('/api/updates'); return v?.history?.[0]?.type === 'updated' ? v : null; }, 120_000);
	ok(Boolean(v1) && v1.history[0].to === V[1] && v1.history[0].from === V[0], 'history says updated, from -> to');
	ok(v1?.whatsNew?.version === V[1] && v1.whatsNew.changes.includes(`Change in ${V[1]}`), "what's new carries the release notes");
	ok(v1 && v1.runnerNotice === null, 'a sandboxed install gets no runner notice (a runner file changed, but there is no runner)');
	ok(existsSync(path.join(IN, '.updates')), 'the backup of replaced files is kept in .updates');
	const lr = (() => { try { return JSON.parse(readFileSync(path.join(IN, '.updates/last-result.json'), 'utf8')); } catch { return null; } })();
	ok(/^\d+ ms$/.test(lr?.handshake || ''), `the health check ran the SDK handshake in the new app (${lr?.handshake})`);
	ok(!lr?.hostClaude, 'a sandboxed install: no claude put on the host');
	await sleep(15_000); // the detached helper recreates the updater itself
	const ub = sh('docker', ['exec', `${P}-updater-1`, 'printenv', 'BUILD_VERSION']).stdout.trim();
	ok(ub === V[1], `the updater container was recreated on ${V[1]} (is ${ub || 'gone'})`);
	ok(sh('docker', ['ps', '-aq', '--filter', 'name=build-updater-self-']).stdout.trim() === '', 'the self-update helper container removed itself');
	// ---- release 3: fails its health check, is rolled back ----
	listed = [V[0], V[1], V[2]]; edge = V[2];
	log(`listing ${V[2]} (its container exits at once)`);
	const v2 = await until('the rollback to be recorded', async () => { const v = await get('/api/updates'); return v?.history?.[0]?.type === 'rolled back' ? v : null; }, 420_000);
	ok(Boolean(v2) && v2.history[0].to === V[2] && /app|container|running|start/i.test(v2.history[0].reason || ''), `history says rolled back ${V[2]} with a reason (${v2?.history?.[0]?.reason})`);
	ok(v2?.bad?.includes(V[2]), 'the failed version is marked bad (skipped until a newer one)');
	ok(await until(`the page to answer on ${V[1]} again`, async () => (await get('/api/site'))?.version === V[1], 180_000), `the page runs ${V[1]} again`);
	ok(new RegExp(`^BUILD_TAG=${V[1]}$`, 'm').test(readFileSync(path.join(IN, '.env'), 'utf8')), 'BUILD_TAG is back on the previous version');
	await sleep(10_000);
	const v3 = await get('/api/updates'); ok(v3?.available == null && v3.phase === 'idle', 'it does not try the bad version again');
	// ---- signed releases: the updater refuses a bad checksum signature and a privileged compose, with the reason ----
	listed = [V[0], V[1], V[2], V_BADSIG, V_PRIV]; // listed, but the channel still points at V[2]: only this test asks for them
	// (asynchronous: this process also runs the release site, which the updater is fetching from while it works; a spawnSync would freeze it)
	const prep = (v) => new Promise((resolve) => { // ask the updater (no published port) through docker exec; prints the finished job as JSON
		const code = `const h={authorization:'Bearer '+process.env.UPDATER_TOKEN,'content-type':'application/json'},B='http://127.0.0.1:3010';(async()=>{const r=await fetch(B+'/prepare',{method:'POST',headers:h,body:JSON.stringify({version:'${v}'})});if(r.status!==202){console.log(JSON.stringify({http:r.status,error:await r.text()}));return}for(let i=0;i<180;i++){const j=(await(await fetch(B+'/status',{headers:h})).json()).job;if(j&&j.version==='${v}'&&j.state!=='running'){console.log(JSON.stringify(j));return}await new Promise(x=>setTimeout(x,1000))}console.log('{"error":"timeout"}')})()`;
		execFile('docker', ['exec', `${P}-updater-1`, 'node', '-e', code], { encoding: 'utf8', timeout: 240_000 }, (err, out) => { try { resolve(JSON.parse(String(out).trim().split('\n').pop())); } catch { resolve(null); } });
	});
	const jb = await prep(V_BADSIG);
	ok(jb?.state === 'failed' && /checksum is not from a trusted release key/.test(jb.error || ''), `a checksum signed by another key is refused (${jb?.error})`);
	const jp = await prep(V_PRIV);
	ok(jp?.state === 'failed' && /refused.*privileged/.test(jp.error || ''), `a signed release whose compose.yaml is privileged is refused (${jp?.error})`);
	ok(!existsSync(path.join(IN, '.updates/stage', V_BADSIG, '.prepared.json')) && !existsSync(path.join(IN, '.updates/stage', V_PRIV, '.prepared.json')), 'neither was prepared for apply');
	ok((await get('/api/site'))?.version === V[1], `the install still runs ${V[1]}`);
}
let failed = false;
try { await main(); } catch (e) { failed = true; console.error(e.stack || e.message); }
finally { try { server?.close(); } catch {} log(KEEP ? 'keeping everything (--keep)' : 'cleaning up'); clean(); }
log(failures || failed ? `FAILED (${failures} checks${failed ? ', and an error' : ''})` : 'all checks passed');
process.exitCode = failures || failed ? 1 : 0;
