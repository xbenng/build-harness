// Signed releases: the node verifier, the keys in the repo / install.sh / install.ps1 being the same set, the install.ps1 signature logic (its
// algorithm replayed in JS: no PowerShell here), and the updater's compose refusal rules. node --test app/test/release-sign.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyIdOf, loadKeys, loadTrust, trustFrom, keysFor, withRevoked, revokedFrom, parseStatement, resolveChannel, verifySig, requireSigned } from '../lib/release-sign.mjs';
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
// keys.json lists every shipped PEM, with the roles the installers give it (they carry no revoked or expired key)
const manifest = () => JSON.parse(readFileSync(path.join(KEYS, 'keys.json'), 'utf8'));
const rolesByKey = () => Object.fromEntries(manifest().keys.filter((e) => !(manifest().revoked || []).includes(e.id)).map((e) => [pemsIn(readFileSync(path.join(KEYS, e.file), 'utf8'))[0], [...e.roles].sort().join(' ')]));
test('release-keys/keys.json names every PEM in release-keys/ with its right id, and the shipped trust loads without an error', async () => {
	const t = await loadTrust(KEYS); assert.equal(t.error, null); assert.ok(t.manifest);
	assert.deepEqual(manifest().keys.map((e) => e.file).sort(), readdirSync(KEYS).filter((n) => n.endsWith('.pem')).sort());
	assert.ok(keysFor(t, 'edge').length >= 1 && keysFor(t, 'stable').length >= 1, 'some key may sign each channel');
});
test('install.sh and install.ps1 give each key the roles keys.json gives it', () => {
	const sh = readFileSync(path.join(ROOT, 'install.sh'), 'utf8'), want = rolesByKey();
	const shGot = Object.fromEntries([...sh.matchAll(/cat >"\$t\/key-\d+\.([a-z.]+)\.pem" <<'PEM'\n[^\n]*\n-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)-----END PUBLIC KEY-----/g)].map((m) => [m[2].replace(/\s+/g, ''), m[1].split('.').sort().join(' ')]));
	assert.deepEqual(shGot, want);
	const ps = readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
	const psGot = Object.fromEntries([...ps.matchAll(/@\{ k = "([A-Za-z0-9+/=]{60,})"; roles = "([a-z ]+)" \}/g)].map((m) => [m[1], m[2].split(' ').sort().join(' ')]));
	assert.deepEqual(psGot, want);
});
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
	assert.match(ps, /\$trustedKeys = @\(\s*@\{ k = "MFkw/); assert.match(ps, /\$env:BUILD_RELEASE_PUBKEY -and \(\$env:BUILD_RELEASE_BASE -or \$env:BUILD_RELEASE_RAW\)/);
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
	assert.deepEqual(b.volumes.map((v) => v.source).sort(), ['/home/u/.claude', '/home/u/d', '/home/u/p', '/run/user/1000/build-runner', 'office-socket']);
	// one missing at a time: with both missing, Docker Compose v2 names BUILD_HOME first and 5.x BUILD_RUNTIME_DIR (GitHub runners, 2026-12-19)
	r = run({ ...base, BUILD_HOME: '/home/u' });
	assert.notEqual(r.status, 0); assert.match(r.stderr, /BUILD_RUNTIME_DIR/);
	r = run({ ...base, BUILD_RUNTIME_DIR: '/run/user/1000' });
	assert.notEqual(r.status, 0); assert.match(r.stderr, /BUILD_HOME/);
	r = run(base); assert.notEqual(r.status, 0, 'neither set');
});

// ---- keys by role (audit 2026-12-19, #36) ----
const pem = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
async function trustOf(entries, revoked = []) { // entries: [[name, keypair, roles, notAfter?]]
	const d = tmp();
	try {
		for (const [n, k] of entries) writeFileSync(path.join(d, n), pem(k));
		const pems = await loadKeys(d);
		return trustFrom(pems, { keys: entries.map(([n, k, roles, notAfter]) => ({ file: n, id: keyIdOf(k.publicKey), roles, notAfter: notAfter ?? null })), revoked });
	} finally { rmSync(d, { recursive: true, force: true }); }
}
const EDGE = gen(), STAB = gen(), sig = (k, d) => crypto.sign('sha256', Buffer.from(d), k.privateKey);
const IDX = Buffer.from(JSON.stringify({ channels: { edge: '2026.12.22-3', stable: '2026.12.20-1' }, releases: [{ version: '2026.12.22-3' }, { version: '2026.12.20-1' }] }, null, 2));
const ST = (o = {}) => Buffer.from(JSON.stringify({ channel: 'stable', version: '2026.12.21-2', bundle: 'build-2026.12.21-2.tar.gz', sha256: 'a'.repeat(64), issued: '2026-12-22T00:00:00Z', expires: '2027-06-20T00:00:00Z', ...o }, null, 2));
const NOW = Date.parse('2026-12-22T12:00:00Z');
test('no keys.json: every PEM may sign both channels (an image from before the split)', async () => {
	const d = tmp();
	try { writeFileSync(path.join(d, 'a.pem'), pem(EDGE)); const t = await loadTrust(d); assert.equal(t.manifest, false); assert.deepEqual(keysFor(t, 'stable').map((k) => k.id), [keyIdOf(EDGE.publicKey)]);
		const r = resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), now: NOW }); assert.equal(r.version, '2026.12.20-1'); assert.equal(r.via, 'index');
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('keys.json: a broken manifest trusts nothing; notAfter and revoked take a key out', async () => {
	const d = tmp();
	try {
		writeFileSync(path.join(d, 'a.pem'), pem(EDGE)); writeFileSync(path.join(d, 'keys.json'), '{ nope');
		let t = await loadTrust(d); assert.match(t.error, /keys\.json/); assert.deepEqual(t.keys, []);
		assert.throws(() => resolveChannel({ trust: t, channel: 'edge', index: IDX, indexSig: sig(EDGE, IDX) }), /keys\.json/);
		writeFileSync(path.join(d, 'keys.json'), JSON.stringify({ keys: [{ file: 'a.pem', id: keyIdOf(EDGE.publicKey), roles: ['edge'] }], revoked: ['nothex'] }));
		t = await loadTrust(d); assert.match(t.error, /revoked entry/);
	} finally { rmSync(d, { recursive: true, force: true }); }
	const t = await trustOf([['e.pem', EDGE, ['edge'], '2026-12-21'], ['s.pem', STAB, ['stable']]]);
	assert.deepEqual(keysFor(t, 'edge', NOW), [], 'past its last day'); assert.equal(keysFor(t, 'edge', Date.parse('2026-12-21T23:00:00Z')).length, 1, 'its last day counts');
	assert.deepEqual(keysFor(withRevoked(t, [keyIdOf(STAB.publicKey)]), 'stable', NOW), []);
	assert.equal(keysFor(t, 'any', NOW).length, 1);
});
test('resolveChannel: edge from the index under any trusted key; stable only from what a stable key signed', async () => {
	const t = await trustOf([['e.pem', EDGE, ['edge']], ['s.pem', STAB, ['stable']]]);
	const base = { trust: t, index: IDX, indexSig: sig(EDGE, IDX), now: NOW };
	assert.equal(resolveChannel({ ...base, channel: 'edge' }).version, '2026.12.22-3');
	assert.throws(() => resolveChannel({ ...base, channel: 'stable' }), /not signed by a stable release key/);
	assert.throws(() => resolveChannel({ ...base, channel: 'stable', stable: ST(), stableSig: sig(EDGE, ST()) }), /not signed by a stable release key/);
	const r = resolveChannel({ ...base, channel: 'stable', stable: ST(), stableSig: sig(STAB, ST()) });
	assert.deepEqual([r.version, r.sha256, r.via], ['2026.12.21-2', 'a'.repeat(64), 'stable.json']);
	assert.throws(() => resolveChannel({ ...base, channel: 'stable', stable: ST({ expires: '2026-12-01T00:00:00Z' }), stableSig: sig(STAB, ST({ expires: '2026-12-01T00:00:00Z' })) }), /expired/);
	assert.throws(() => resolveChannel({ ...base, channel: 'stable', stable: ST({ bundle: 'x' }), stableSig: sig(STAB, ST({ bundle: 'x' })) }), /signed but not readable/);
	// the index signed by the stable key (one key for both, in role terms): stable from channels.stable, the checksum by a stable key
	const r2 = resolveChannel({ ...base, indexSig: sig(STAB, IDX), channel: 'stable' }); assert.deepEqual([r2.version, r2.sha256, r2.via], ['2026.12.20-1', null, 'index']);
	assert.deepEqual(r2.checksumKeys.map((k) => k.id), [keyIdOf(STAB.publicKey)]);
	// an index with "expires" in the past is refused
	const old = Buffer.from(JSON.stringify({ channels: { edge: '2026.12.22-3' }, releases: [], expires: '2026-12-01T00:00:00Z' }));
	assert.throws(() => resolveChannel({ ...base, index: old, indexSig: sig(EDGE, old), channel: 'edge' }), /release list expired/);
	assert.equal(parseStatement(Buffer.from('{}')), null);
});
test('revoked.json: only a stable key may revoke; a revoked edge key signs nothing', async () => {
	const t = await trustOf([['e.pem', EDGE, ['edge']], ['s.pem', STAB, ['stable']]]);
	const rv = Buffer.from(JSON.stringify({ revoked: [keyIdOf(EDGE.publicKey)] })), rv2 = Buffer.from(JSON.stringify({ revoked: [keyIdOf(STAB.publicKey)] }));
	assert.deepEqual(revokedFrom(t, rv, sig(STAB, rv)), [keyIdOf(EDGE.publicKey)]);
	assert.deepEqual(revokedFrom(t, rv2, sig(EDGE, rv2)), [], 'the edge key cannot revoke');
	assert.throws(() => resolveChannel({ trust: t, channel: 'edge', index: IDX, indexSig: sig(EDGE, IDX), revoked: rv, revokedSig: sig(STAB, rv), now: NOW }), /not from a trusted release key/);
	assert.equal(resolveChannel({ trust: t, channel: 'edge', index: IDX, indexSig: sig(EDGE, IDX), revoked: rv2, revokedSig: sig(EDGE, rv2), now: NOW }).version, '2026.12.22-3');
});

test('review fixes: stable.json alone carries stable (revoked or unsigned index = no notes); replay, a retiring key revoking, odd days and times', async () => {
	const t = await trustOf([['e.pem', EDGE, ['edge']], ['s.pem', STAB, ['stable']]]);
	// the edge key revoked by the stable key: stable still moves on the stable statement, with no notes from the edge-signed list
	const rv = Buffer.from(JSON.stringify({ revoked: [keyIdOf(EDGE.publicKey)] }));
	let r = resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), stable: ST(), stableSig: sig(STAB, ST()), revoked: rv, revokedSig: sig(STAB, rv), now: NOW });
	assert.deepEqual([r.version, r.index.releases.length], ['2026.12.21-2', 0]);
	r = resolveChannel({ trust: t, channel: 'stable', index: null, indexSig: null, stable: ST(), stableSig: sig(STAB, ST()), now: NOW }); assert.equal(r.version, '2026.12.21-2');
	r = resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), stable: ST(), stableSig: sig(STAB, ST()), now: NOW }); assert.equal(r.index.releases.length, 2, 'notes when the list verifies');
	// an older statement than one already taken is a replay
	assert.throws(() => resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), stable: ST(), stableSig: sig(STAB, ST()), now: NOW, minIssued: '2026-12-22T06:00:00.000Z' }), /before one this install already took/);
	assert.equal(resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), stable: ST(), stableSig: sig(STAB, ST()), now: NOW, minIssued: '2026-12-22T00:00:00Z' }).version, '2026.12.21-2', 'the same one again is fine');
	assert.throws(() => resolveChannel({ trust: t, channel: 'stable', index: IDX, indexSig: sig(EDGE, IDX), stable: ST({ issued: '2026-12-30T00:00:00Z' }), stableSig: sig(STAB, ST({ issued: '2026-12-30T00:00:00Z' })), now: NOW }), /in the future/);
	// times other than ISO-with-Z are not a statement (install.sh compares them as text)
	for (const o of [{ expires: '2099' }, { expires: '1/2/2099' }, { issued: 'yesterday' }]) assert.equal(parseStatement(ST(o)), null, JSON.stringify(o));
	// a key with a last day (one being retired) cannot revoke; a list that would leave no stable key is ignored
	const t2 = await trustOf([['o.pem', EDGE, ['edge', 'stable'], '2027-01-31'], ['s.pem', STAB, ['stable']]]);
	const rv2 = Buffer.from(JSON.stringify({ revoked: [keyIdOf(STAB.publicKey)] }));
	assert.deepEqual(revokedFrom(t2, rv2, sig(EDGE, rv2), NOW), [], 'the retiring key revokes nothing');
	assert.deepEqual(revokedFrom(t2, rv2, sig(STAB, rv2), NOW), [], 'the last stable key cannot revoke itself');
	const rv3 = Buffer.from(JSON.stringify({ revoked: [keyIdOf(EDGE.publicKey)] }));
	assert.deepEqual(revokedFrom(t2, rv3, sig(STAB, rv3), NOW), [keyIdOf(EDGE.publicKey)], 'the new stable key retires the old one');
	// keys.json that is null, and a day that does not exist, trust nothing
	const d = tmp();
	try {
		writeFileSync(path.join(d, 'a.pem'), pem(EDGE));
		for (const body of ['null', JSON.stringify({ keys: [{ file: 'a.pem', id: keyIdOf(EDGE.publicKey), roles: ['edge'], notAfter: '2026-13-45' }] })]) {
			writeFileSync(path.join(d, 'keys.json'), body); const x = await loadTrust(d); assert.ok(x.error, body); assert.deepEqual(x.keys, [], body);
		}
	} finally { rmSync(d, { recursive: true, force: true }); }
	assert.equal(withRevoked(t, { not: 'a list' }).revoked.size, 0, 'a hand-edited revoked-keys.json that is not a list is ignored');
});
