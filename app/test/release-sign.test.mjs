// Signed releases: the node verifier, the keys in the repo / install.sh / install.ps1 being the same set, the install.ps1 signature logic (its
// algorithm replayed in JS: no PowerShell here), and the updater's compose refusal rules. node --test app/test/release-sign.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyIdOf, loadKeys, verifySig, requireSigned } from '../lib/release-sign.mjs';
import { checkCompose, allowedRoots, imageRepo, allowedRepos } from '../lib/compose-check.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const KEYS = path.join(ROOT, 'release-keys');
const gen = () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'rsign-'));

test('the shipped release key is a P-256 key whose id is the one in the docs and the plan', async () => {
	const keys = await loadKeys(KEYS);
	assert.deepEqual(keys.map((k) => k.id), ['89d9d4a31937a1f0']);
	// the id is the first 16 hex of the SHA-256 of the key's DER, as openssl computes it (what release.sh puts in releases.json as keyId)
	const der = execFileSync('openssl', ['pkey', '-pubin', '-in', path.join(KEYS, 'release-2026.pem'), '-outform', 'DER']);
	assert.equal(crypto.createHash('sha256').update(der).digest('hex').slice(0, 16), keys[0].id);
});
test('node verifies what openssl signs (DER, SHA-256), and refuses wrong data, a wrong key and a malformed signature', async () => {
	const d = tmp();
	try {
		const k = path.join(d, 'k.key'); execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', k]); execFileSync('openssl', ['pkey', '-in', k, '-pubout', '-out', path.join(d, 'a.pem')]);
		writeFileSync(path.join(d, 'f'), 'hello\n'); execFileSync('openssl', ['dgst', '-sha256', '-sign', k, '-out', path.join(d, 'f.sig'), path.join(d, 'f')]);
		const keys = await loadKeys(d), data = readFileSync(path.join(d, 'f')), sig = readFileSync(path.join(d, 'f.sig'));
		assert.equal(keys.length, 1); assert.ok(verifySig(keys, data, sig)); assert.ok(verifySig(keys, data, sig, keys[0].id));
		assert.ok(!verifySig(keys, Buffer.from('hello'), sig), 'other data');
		const other = gen(); writeFileSync(path.join(d, 'b.pem'), other.publicKey.export({ type: 'spki', format: 'pem' }));
		assert.ok(!verifySig([{ id: 'x', key: other.publicKey }], data, sig), 'other key');
		for (const bad of [Buffer.alloc(0), Buffer.from('xx'), Buffer.alloc(200, 1), sig.subarray(0, 30), null]) assert.ok(!verifySig(keys, data, bad));
		// rotation: two trusted keys, either may sign
		const keys2 = await loadKeys(d); assert.equal(keys2.length, 2);
		assert.ok(verifySig(keys2, data, sig)); assert.ok(verifySig(keys2, 'y', crypto.sign('sha256', Buffer.from('y'), other.privateKey)));
		assert.throws(() => requireSigned(keys2, data, null, 'the release list'), /no signature/);
		assert.throws(() => requireSigned(keys2, Buffer.from('z'), sig, 'the release list'), /not from a trusted release key/);
		assert.throws(() => requireSigned([], data, sig, 'x'), /no release keys/);
		assert.equal(requireSigned(keys2, data, sig, 'x'), data);
		// non-keys and non-P-256 keys in the folder are ignored
		writeFileSync(path.join(d, 'junk.pem'), 'nope'); writeFileSync(path.join(d, 'rsa.pem'), crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }));
		assert.equal((await loadKeys(d)).length, 2); assert.deepEqual(await loadKeys(path.join(d, 'missing')), []);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

// ---- the same keys everywhere ----
const pemsIn = (text) => [...text.matchAll(/-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)-----END PUBLIC KEY-----/g)].map((m) => m[1].replace(/\s+/g, ''));
const repoKeys = () => readdirSync(KEYS).filter((n) => n.endsWith('.pem')).map((n) => pemsIn(readFileSync(path.join(KEYS, n), 'utf8'))[0]).sort();
test('install.sh embeds exactly the keys in release-keys/ and openssl reads them as embedded', () => {
	const sh = readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
	assert.deepEqual(pemsIn(sh).sort(), repoKeys());
	const d = tmp();
	try { for (const m of sh.matchAll(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g)) { writeFileSync(path.join(d, 'k.pem'), `${m[0]}\n`); execFileSync('openssl', ['pkey', '-pubin', '-in', path.join(d, 'k.pem'), '-noout']); } }
	finally { rmSync(d, { recursive: true, force: true }); }
});
test('install.ps1 embeds exactly the keys in release-keys/', () => {
	const ps = readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
	const block = ps.slice(ps.indexOf('$trustedKeys = @('), ps.indexOf(')', ps.indexOf('$trustedKeys = @(') + 20));
	assert.deepEqual([...block.matchAll(/"([A-Za-z0-9+/=]{60,})"/g)].map((m) => m[1]).sort(), repoKeys());
});
test('the image carries release-keys/ at the path the updater reads', () => {
	const df = readFileSync(path.join(ROOT, 'docker/Dockerfile'), 'utf8');
	assert.match(df, /^COPY release-keys \/opt\/build\/release-keys$/m);
	assert.match(readFileSync(path.join(ROOT, 'app/lib/release-sign.mjs'), 'utf8'), /DEFAULT_KEYS_DIR = '\/opt\/build\/release-keys'/);
});

// ---- install.ps1: the signature code's algorithm, replayed here (the script cannot run without PowerShell) ----
// Convert-DerSignature, Import-P256Key and Test-ReleaseSignature in install.ps1 are written the same way, step by step.
const HEAD = Buffer.from([0x30,0x59,0x30,0x13,0x06,0x07,0x2A,0x86,0x48,0xCE,0x3D,0x02,0x01,0x06,0x08,0x2A,0x86,0x48,0xCE,0x3D,0x03,0x01,0x07,0x03,0x42,0x00,0x04]);
function derToP1363(der) { // the PowerShell function, line by line; null for anything that is not SEQUENCE{INTEGER,INTEGER}
	if (!der || der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] >= 0x80 || der[1] + 2 !== der.length) return null;
	const out = Buffer.alloc(64); let i = 2;
	for (const half of [0, 1]) {
		if (i + 2 > der.length || der[i] !== 0x02) return null;
		let len = der[i + 1]; i += 2;
		if (len < 1 || i + len > der.length) return null;
		let start = i; i += len;
		while (len > 32 && der[start] === 0) { start++; len--; }
		if (len > 32) return null;
		der.copy(out, 32 * half + 32 - len, start, start + len);
	}
	return i === der.length ? out : null;
}
function cngBlob(spki) { // Import-P256Key: the ECCPUBLIC_BLOB "ECS1" + 32 + X + Y
	if (spki.length !== 91 || !spki.subarray(0, 27).equals(HEAD)) return null;
	return Buffer.concat([Buffer.from([0x45, 0x43, 0x53, 0x31, 0x20, 0, 0, 0]), spki.subarray(27, 91)]);
}
test('install.ps1 logic: DER signatures of every length convert to r||s that verifies, malformed ones are refused', () => {
	const { privateKey, publicKey } = gen();
	const spki = publicKey.export({ type: 'spki', format: 'der' }), blob = cngBlob(spki);
	assert.equal(blob.length, 72);
	// the point in the blob is the key's own: rebuild the key from X,Y and verify with it
	const jwk = publicKey.export({ format: 'jwk' }); assert.equal(Buffer.from(jwk.x, 'base64url').toString('hex'), blob.subarray(8, 40).toString('hex')); assert.equal(Buffer.from(jwk.y, 'base64url').toString('hex'), blob.subarray(40, 72).toString('hex'));
	let short = 0, padded = 0;
	for (let n = 0; n < 6000 && (n < 400 || !short || !padded); n++) { // (an integer with a leading zero byte, so a short one, is 1 in 128: run on until both shapes were seen)
		const data = crypto.randomBytes(20), der = crypto.sign('sha256', data, privateKey), p1363 = derToP1363(der);
		assert.ok(p1363, 'converted'); assert.ok(crypto.verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, p1363), 'verifies as r||s');
		assert.equal(crypto.verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, derToP1363(Buffer.concat([der.subarray(0, der.length - 1), Buffer.from([der[der.length - 1] ^ 1])]))), false, 'a changed byte');
		if (der.length < 70) short++; if (der.length === 72) padded++;
	}
	assert.ok(short > 0 && padded > 0, `covered short (${short}) and zero-padded (${padded}) integers`);
	assert.equal(derToP1363(Buffer.from('3006020101020102', 'hex')).toString('hex'), `${'00'.repeat(31)}01${'00'.repeat(31)}02`, 'short integers are left-padded');
	for (const bad of [Buffer.alloc(0), Buffer.from('3006020101020101', 'hex').subarray(0, 5), Buffer.alloc(73), Buffer.from('3009020101020101ff', 'hex'), Buffer.from('3180', 'hex'), Buffer.from('3008030101020101ff', 'hex')]) assert.equal(derToP1363(bad), null);
	assert.equal(cngBlob(spki.subarray(0, 90)), null); assert.equal(cngBlob(Buffer.concat([Buffer.from([0x31]), spki.subarray(1)])), null);
});
test('install.ps1 has the functions the logic above mirrors, stays ASCII with CRLF, and refuses the way install.sh does', () => {
	const raw = readFileSync(path.join(ROOT, 'install.ps1'), 'utf8'), ps = raw.replace(/\r\n/g, '\n');
	assert.ok(!/[^\x00-\x7f]/.test(raw)); assert.ok(!/(^|[^\r])\n/.test(raw));
	for (const f of ['Convert-DerSignature', 'Import-P256Key', 'Test-ReleaseSignature', 'Get-Signed']) assert.match(ps, new RegExp(`function ${f}\\b`));
	for (const w of ['EccPublicBlob', 'ECDsaCng', '0x45,0x43,0x53,0x31,0x20,0x00,0x00,0x00', 'InsecureNoVerify', 'BUILD_RELEASE_PUBKEY', '"$url/$n.sha256"', '"$raw/releases.json"', '"$raw/releases.json"']) assert.ok(ps.includes(w), w);
	assert.match(ps, /\$trustedKeys = @\(\s*"MFkw/); assert.match(ps, /\$env:BUILD_RELEASE_PUBKEY -and \(\$env:BUILD_RELEASE_BASE -or \$env:BUILD_RELEASE_RAW\)/);
	// the index and the checksum are read only through Get-Signed (no unsigned DownloadString left in the bootstrap)
	assert.doesNotMatch(ps, /DownloadString\("\$(base|raw|url)/);
	const pwsh = spawnSync('bash', ['-c', 'command -v pwsh'], { encoding: 'utf8' }).stdout.trim();
	// PowerShell 7 here, on Windows: run the real functions on a real signature (CngKey / ECDsaCng are Windows-only: on Linux pwsh the key
	// import returns nothing and every check is False, as on GitHub's ubuntu runners, 2026-12-19; platforms.yml runs install.ps1 on Windows)
	if (pwsh && process.platform === 'win32') {
		const d = tmp();
		try {
			const k = path.join(d, 'k.key'), pub = path.join(d, 'pub.pem'); execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', k]); execFileSync('openssl', ['pkey', '-in', k, '-pubout', '-out', pub]);
			writeFileSync(path.join(d, 'f'), 'hello'); execFileSync('openssl', ['dgst', '-sha256', '-sign', k, '-out', path.join(d, 'f.sig'), path.join(d, 'f')]);
			const fns = ps.slice(ps.indexOf('  function Convert-DerSignature'), ps.indexOf('  try {\n    try { [Net.ServicePointManager]'));
			const script = `$trustedKeys = @((Get-Content '${pub}' | Where-Object { $_ -notmatch '^-----' }) -join ''); ${fns}\n$d=[IO.File]::ReadAllBytes('${d}/f'); $s=[IO.File]::ReadAllBytes('${d}/f.sig'); Write-Output (Test-ReleaseSignature $d $s); Write-Output (Test-ReleaseSignature ([byte[]](1,2)) $s)`;
			const r = spawnSync(pwsh, ['-NoProfile', '-Command', script], { encoding: 'utf8' });
			assert.equal(r.stdout.trim().split(/\s+/).join(','), 'True,False', r.stdout + r.stderr);
		} finally { rmSync(d, { recursive: true, force: true }); }
	}
});

// ---- compose refusal ----
const OWN = 'ghcr.io/acme/thing-app:2026.12.16-1';
const good = () => ({
	services: {
		build: { image: 'ghcr.io/acme/thing-app@sha256:' + 'a'.repeat(64), volumes: [{ type: 'bind', source: '/srv/build/data', target: '/data' }, { type: 'bind', source: '/srv/build/workspace', target: '/workspace' }, { type: 'volume', source: 'voice-models', target: '/m' }], tmpfs: ['/run/build'] },
		voice: { image: 'ghcr.io/acme/thing-voice:2026.12.16-1' },
		updater: { image: 'ghcr.io/acme/thing-app@sha256:' + 'a'.repeat(64), volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }, { type: 'bind', source: '/srv/build', target: '/srv/build' }] },
		caddy: { image: 'caddy:2@sha256:' + 'c'.repeat(64), volumes: [{ type: 'bind', source: '/srv/build/docker/Caddyfile', target: '/etc/caddy/Caddyfile' }] },
	},
	volumes: { 'voice-models': {} },
});
const chk = (cfg, envText = '') => checkCompose(cfg, { installDir: '/srv/build', envText, ownImage: OWN });
test('compose refusal: the shipped shape passes', () => { assert.deepEqual(chk(good()), []); });
test('compose refusal: privileged, cap_add, host namespaces, devices, unconfined, other images, bad binds, the socket outside the updater', () => {
	const mut = (f) => { const c = good(); f(c.services); return chk(c); };
	assert.match(mut((s) => { s.build.privileged = true; })[0], /privileged/);
	assert.match(mut((s) => { s.voice.cap_add = ['SYS_ADMIN']; })[0], /cap_add/);
	for (const k of ['pid', 'ipc', 'uts', 'network_mode', 'userns_mode']) assert.match(mut((s) => { s.build[k] = 'host'; })[0], new RegExp(`${k}: host`));
	assert.deepEqual(mut((s) => { s.build.network_mode = 'bridge'; }), []);
	assert.match(mut((s) => { s.build.devices = ['/dev/sda:/dev/sda']; })[0], /devices/);
	assert.match(mut((s) => { s.build.volumes_from = ['updater']; })[0], /volumes_from updater/);   // the updater's socket without a bind entry
	for (const k of ['pid', 'ipc', 'network_mode']) assert.match(mut((s) => { s.build[k] = 'container:abc'; })[0], new RegExp(`${k}: container:abc`));
	assert.match(mut((s) => { s.build.network_mode = 'service:updater'; })[0], /network_mode: service:updater/);
	assert.match(mut((s) => { s.build.security_opt = ['seccomp=unconfined']; })[0], /security_opt/);
	assert.match(mut((s) => { s.build.security_opt = ['apparmor:unconfined']; })[0], /security_opt/);
	assert.match(mut((s) => { s.build.volumes.push({ type: 'bind', source: '/', target: '/host' }); })[0], /mounts \/, outside/);
	assert.match(mut((s) => { s.build.volumes.push({ type: 'bind', source: '/etc', target: '/e' }); })[0], /outside/);
	assert.match(mut((s) => { s.build.volumes.push({ type: 'bind', source: '/srv/build/../etc', target: '/e' }); })[0], /outside/, '.. does not escape the check');
	assert.match(mut((s) => { s.build.volumes.push({ type: 'bind', source: '/srv/build-other', target: '/e' }); })[0], /outside/, 'a sibling that starts the same');
	assert.match(mut((s) => { s.build.volumes.push({ type: 'bind', source: '/var/run/docker.sock', target: '/s' }); })[0], /Docker socket/);
	assert.match(mut((s) => { s.voice.image = 'evil/thing-app:1'; })[0], /not one of ours/);
	assert.match(mut((s) => { s.voice.image = 'ghcr.io/acme/thing-other:1'; })[0], /not one of ours/);
	assert.match(mut((s) => { delete s.voice.image; })[0], /no image/);
	assert.match(mut((s) => { s.extra = { image: 'alpine' }; })[0], /not one of ours/);
	assert.deepEqual(mut((s) => { s.caddy.image = 'docker.io/library/caddy:2'; }), [], 'caddy by any spelling');
	// the remote-access sidecars (2026-12-18): every spelling, but only pinned by digest as the signed bundle has them
	const pin = '@sha256:' + 'd'.repeat(64);
	for (const img of ['tailscale/tailscale:v1.106.6' + pin, 'docker.io/tailscale/tailscale:v1.106.6' + pin, 'index.docker.io/tailscale/tailscale:stable' + pin, 'cloudflare/cloudflared:2026.12.2' + pin, 'docker.io/cloudflare/cloudflared:2026.12.2' + pin]) assert.deepEqual(mut((s) => { s.caddy.image = img; }), [], `the remote-access sidecar ${img}`);
	for (const img of ['tailscale/tailscale:v1.106.6', 'cloudflare/cloudflared:latest', 'docker.io/tailscale/tailscale', 'tailscale/tailscale:v1@sha256:abc']) assert.match(mut((s) => { s.caddy.image = img; }).join(' '), /only pinned by digest/, `a sidecar on a tag is refused: ${img}`);
	assert.match(mut((s) => { s.caddy.image = 'tailscale/other:1'; }).join(' '), /not one of ours, caddy, tailscale\/tailscale or cloudflare\/cloudflared/, 'a lookalike is refused and the message names the allowed sidecars');
	assert.match(chk({ services: {}, volumes: {} })[0], /no services/);
	// a named volume bound to a folder, a secret read from outside
	const c = good(); c.volumes.x = { driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/root' } }; assert.match(chk(c)[0], /volume x/);
	const d = good(); d.secrets = { s: { file: '/etc/shadow' } }; assert.match(chk(d)[0], /secret s/);
});
test('compose refusal: folders named in .env are allowed (and only them); host-mode shapes; Windows paths', () => {
	const c = good(); c.services.build.volumes.push({ type: 'bind', source: '/home/u/projects', target: '/p' }, { type: 'bind', source: '/home/u/.claude', target: '/c' }, { type: 'bind', source: '/run/user/1000/build-runner', target: '/r' });
	assert.equal(chk(c).length, 1, 'the projects folder is not in .env yet');
	assert.deepEqual(chk(c, 'BUILD_PROJECTS_DIR=/home/u/projects\n'), []);
	assert.deepEqual(chk(c, 'BUILD_PROJECTS_DIR="/home/u/projects"\n'), []);
	assert.equal(chk(c, 'PROJECTS_HOST_DIR=./workspace\n').length, 1, 'a relative path in .env adds nothing');
	const w = good(); w.services.build.volumes.push({ type: 'bind', source: 'C:/Users/me/code', target: '/workspace' });
	assert.deepEqual(chk(w, 'BUILD_WIN_PROJECTS_DIR=c:\\Users\\Me\\code\n'), []); assert.equal(chk(w).length, 1);
	assert.deepEqual(allowedRoots('/srv/build', 'X=1\nBUILD_DATA_DIR=/d\n'), ['/srv/build', '/d']);
	assert.equal(imageRepo('ghcr.io/a/b-app:1@sha256:abc'), 'ghcr.io/a/b-app'); assert.equal(imageRepo('localhost:5000/a'), 'localhost:5000/a'); assert.equal(imageRepo('caddy:2'), 'caddy');
	assert.deepEqual([...allowedRepos('ghcr.io/o/x-app:t')], ['ghcr.io/o/x-app', 'ghcr.io/o/x-voice']);
});
test('compose refusal: the compose files shipped in this repo pass (checked through the real docker compose config when docker is here)', () => {
	const has = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0; if (!has) return;
	const env = { PATH: process.env.PATH, HOME: '/home/u', XDG_RUNTIME_DIR: '/run/user/1000', BUILD_HOME: '/home/u', BUILD_RUNTIME_DIR: '/run/user/1000', BUILD_UID: '1000', BUILD_GID: '1000', BUILD_DATA_DIR: '/home/u/.local/state/build', BUILD_PROJECTS_DIR: '/home/u/projects', HOST_CLAUDE_PROJECTS: '/home/u/.claude/projects', BUILD_WIN_PROJECTS_DIR: 'C:/Users/u/code', BUILD_RUNNER_TOKEN: 'x', DOCKER_HOST: process.env.DOCKER_HOST || '', ...(process.env.DOCKER_CONFIG ? { DOCKER_CONFIG: process.env.DOCKER_CONFIG } : {}) };
	const envText = ['BUILD_DATA_DIR', 'BUILD_PROJECTS_DIR', 'HOST_CLAUDE_PROJECTS', 'BUILD_WIN_PROJECTS_DIR'].map((k) => `${k}=${env[k]}`).join('\n');
	// our image as this tree's compose.yaml names it: ghcr.io/owner/build-app here, the owner's real name in the public export (the
	// export rewrites the default; a fixed owner/build-app failed every compose there, GitHub runners 2026-12-19)
	const own = /image: ghcr\.io\/\$\{GHCR_OWNER:-([^}]+)\}\/([A-Za-z0-9._-]+-app):/.exec(readFileSync(path.join(ROOT, 'compose.yaml'), 'utf8'));
	assert.ok(own, 'compose.yaml names its app image as ghcr.io/${GHCR_OWNER:-owner}/NAME-app'); const ownImage = `ghcr.io/${own[1]}/${own[2]}:latest`;
	for (const files of [['compose.yaml'], ['compose.yaml', 'compose.host.yaml'], ['compose.yaml', 'compose.history.yaml'], ['compose.yaml', 'compose.windows.yaml'], ['compose.yaml', 'compose.windows.yaml', 'compose.history-windows.yaml'], ['compose.yaml', 'compose.windows.yaml', 'compose.host-windows.yaml'], ['compose.yaml', 'compose.remote.yaml'], ['compose.yaml', 'compose.tailscale.yaml', 'compose.cloudflare.yaml']]) {
		const r = spawnSync('docker', ['compose', '--project-directory', ROOT, '--profile', '*', ...files.flatMap((f) => ['-f', path.join(ROOT, f)]), 'config', '--format', 'json'], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
		assert.equal(r.status, 0, `${files.join('+')}: ${r.stderr}`);
		const cfg = JSON.parse(r.stdout);
		// the repo's sidecar files name a tag; a release bundle pins them by digest (release.sh pin_sidecars), which is what an updater sees
		for (const sv of Object.values(cfg.services)) if (/^(tailscale|cloudflare)\//.test(sv.image)) { assert.match(checkCompose(cfg, { installDir: ROOT, envText, ownImage }).join(' '), /only pinned by digest/); sv.image += '@sha256:' + 'f'.repeat(64); }
		assert.deepEqual(checkCompose(cfg, { installDir: ROOT, envText, ownImage }), [], files.join('+'));
	}
});
test('no compose file nests a required variable inside a default (${A:-${B:?}}): Docker Compose v2 refuses it even when A is set', () => {
	for (const f of readdirSync(ROOT).filter((x) => /^compose.*\.ya?ml$/.test(x))) {
		const bad = readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l) && /\$\{[A-Za-z_][A-Za-z0-9_]*:?-[^}]*\$\{[A-Za-z_][A-Za-z0-9_]*:?\?/.test(l));
		assert.deepEqual(bad, [], f);
	}
});
test('host mode: the updater\'s clean environment (HOME=/tmp, no XDG_RUNTIME_DIR) resolves the right folders from .env, and refuses without them', () => {
	const has = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0; if (!has) return;
	const base = { PATH: process.env.PATH, HOME: '/tmp', DOCKER_HOST: process.env.DOCKER_HOST || '', ...(process.env.DOCKER_CONFIG ? { DOCKER_CONFIG: process.env.DOCKER_CONFIG } : {}), BUILD_UID: '1000', BUILD_GID: '1000', BUILD_DATA_DIR: '/home/u/d', BUILD_PROJECTS_DIR: '/home/u/p' };
	const run = (env) => spawnSync('docker', ['compose', '--project-directory', ROOT, '-f', path.join(ROOT, 'compose.yaml'), '-f', path.join(ROOT, 'compose.host.yaml'), 'config', '--format', 'json'], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
	let r = run({ ...base, BUILD_HOME: '/home/u', BUILD_RUNTIME_DIR: '/run/user/1000' });
	assert.equal(r.status, 0, r.stderr);
	const b = JSON.parse(r.stdout).services.build;
	assert.equal(b.environment.HOME, '/home/u');
	assert.deepEqual(b.volumes.map((v) => v.source).sort(), ['/home/u/.claude', '/home/u/d', '/home/u/p', '/run/user/1000/build-runner']);
	// one missing at a time: with both missing, Docker Compose v2 names BUILD_HOME first and 5.x BUILD_RUNTIME_DIR (GitHub runners, 2026-12-19)
	r = run({ ...base, BUILD_HOME: '/home/u' });
	assert.notEqual(r.status, 0); assert.match(r.stderr, /BUILD_RUNTIME_DIR/);
	r = run({ ...base, BUILD_RUNTIME_DIR: '/run/user/1000' });
	assert.notEqual(r.status, 0); assert.match(r.stderr, /BUILD_HOME/);
	r = run(base); assert.notEqual(r.status, 0, 'neither set');
});
