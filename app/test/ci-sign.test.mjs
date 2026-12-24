// Edge releases signed in CI (#36 follow-up, Ben 2026-12-22 "Sign edge off the box (CI)"): scripts/ci-sign.sh as the public repo's
// release-sign.yml runs it (with a fake `aws` that signs the way KMS does: a DER ECDSA signature over the SHA-256 digest it is given),
// the release-build workflow's choice of the Windows update key, and scripts/release-keys.mjs (release.sh's CI mode: release-ci-sign.test.mjs,
// which stays private with release.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, symlinkSync, copyFileSync, readdirSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SIGN_WF = pub('.github/workflows/release-sign.yml');
const BUILD_WF = pub('.github/workflows/release-build.yml');
import { V, SUM, tmp, openssl, keyId, makeKey, fakeAws, ciSign, request, releaseFiles, CI_SIGN, pub } from './ci-sign-fixtures.mjs';

test('ci-sign check: a release or promotion request with only the allowed files for its version passes', () => {
	const d = tmp();
	try {
		let r = ciSign(['check', `sign/${V}`, request(d, releaseFiles())]); assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), V);
		r = ciSign(['check', `sign/${V}-stable-20270106T101500Z`, request(d, { 'releases.json': '{"channels":{},"releases":[]}', 'stable.json': JSON.stringify({ channel: 'stable', version: V }) })]); assert.equal(r.status, 0, r.stderr);
		r = ciSign(['check', `sign/${V}-stable-20270106T101500Z`, request(d, { 'releases.json': '{"channels":{},"releases":[]}' })]); assert.equal(r.status, 0, r.stderr);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('ci-sign check refuses anything else: tag, names, other versions, shapes, links, size, empty', () => {
	const d = tmp();
	try {
		const bad = (tag, files, re, prep) => { const dir = request(d, files); if (prep) prep(dir); const r = ciSign(['check', tag, dir]); assert.notEqual(r.status, 0, `${tag} ${JSON.stringify(Object.keys(files))} passed`); assert.match(r.stderr, re); };
		bad('build/' + V, releaseFiles(), /not a sign tag/);
		bad(`sign/${V}-x`, releaseFiles(), /not a sign tag/);
		bad(`sign/${V}`, { ...releaseFiles(), 'install.sh': 'x' }, /install\.sh may not be signed/);
		bad(`sign/${V}`, { 'build-2027.01.05-1.tar.gz.sha256': SUM('build-2027.01.05-1.tar.gz') }, /may not be signed/);   // another version's checksum
		bad(`sign/${V}`, { [`build-${V}.tar.gz.sha256`]: SUM('build-2027.01.05-1.tar.gz') }, /is not one line/);   // names another file
		bad(`sign/${V}`, { [`build-${V}.tar.gz.sha256`]: SUM(`build-${V}.tar.gz`) + 'more\n' }, /is not one line/);
		bad(`sign/${V}`, { 'stable.json': JSON.stringify({ channel: 'stable', version: V }) }, /only under a sign\/<version>-stable/);
		bad(`sign/${V}-stable-20270106T101500Z`, { 'stable.json': JSON.stringify({ channel: 'stable', version: '2027.01.05-1' }) }, /not the stable statement/);
		bad(`sign/${V}`, { 'releases.json': '[1]' }, /not a release index/);
		bad(`sign/${V}`, { 'releases.json': '{' }, /not a release index/);
		// a stable statement or a revocation list under the index's name (signatures cover bytes, not names)
		bad(`sign/${V}`, { 'releases.json': JSON.stringify({ channel: 'stable', version: V, channels: {}, releases: [] }) }, /not a release index/);
		bad(`sign/${V}`, { 'asset/releases.json': JSON.stringify({ revoked: ['89d9d4a31937a1f0'], channels: {}, releases: [] }) }, /not a release index/);
		bad(`sign/${V}`, { 'releases.json': JSON.stringify({ channels: {} }) }, /not a release index/);
		bad(`sign/${V}`, { 'other/releases.json': '{}' }, /unexpected folder other/);
		bad(`sign/${V}`, { 'releases.json': 'x'.repeat(1048577) }, /larger than/);
		bad(`sign/${V}`, {}, /nothing to sign/);
		bad(`sign/${V}`, { 'x': '' }, /not a plain file/, (dir) => { rmSync(path.join(dir, 'x')); symlinkSync('/etc/hostname', path.join(dir, 'releases.json')); });
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('ci-sign sign: KMS-shaped DER signatures that node and openssl verify, the key id, and a refusal when KMS signs with another key', () => {
	const d = tmp();
	try {
		const kms = makeKey(d, 'kms'), bin = fakeAws(d), dir = request(d, releaseFiles()), out = path.join(d, 'out');
		const r = ciSign(['sign', dir, out], { PATH: `${bin}:${process.env.PATH}`, FAKE_KMS_KEY: kms.k, RELEASE_SIGN_KEY: 'arn:aws:kms:us-west-2:000000000000:key/test' });
		assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, new RegExp(`key ${kms.id}`));
		assert.equal(readFileSync(path.join(out, 'key-id'), 'utf8').trim(), kms.id);
		for (const n of Object.keys(releaseFiles())) assert.ok(verify('sha256', readFileSync(path.join(dir, n)), createPublicKey(readFileSync(kms.pub)), readFileSync(path.join(out, `${n}.sig`))), n);
		assert.ok(existsSync(path.join(out, 'asset/releases.json.sig')));
		// no key configured: a clear refusal
		assert.match(ciSign(['sign', dir, out], { PATH: `${bin}:${process.env.PATH}`, FAKE_KMS_KEY: kms.k }).stderr, /RELEASE_SIGN_KEY .* is not set/);
		// a "KMS" whose public half is not the key it signs with: nothing passes
		const other = makeKey(d, 'other');
		writeFileSync(path.join(bin, 'aws'), readFileSync(path.join(bin, 'aws'), 'utf8').replace('openssl pkeyutl -sign -inkey "$FAKE_KMS_KEY"', 'openssl pkeyutl -sign -inkey "$FAKE_OTHER_KEY"'));
		const r2 = ciSign(['sign', dir, path.join(d, 'out2')], { PATH: `${bin}:${process.env.PATH}`, FAKE_KMS_KEY: kms.k, FAKE_OTHER_KEY: other.k, RELEASE_SIGN_KEY: 'k' });
		assert.notEqual(r2.status, 0); assert.match(r2.stderr, /does not verify/);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('the Windows app is built to trust the one edge key with no end date (today release-2026; during a key change the new one)', () => {
	const d = tmp();
	try {
		const pick = (dir) => ciSign(['edge-key', dir]);
		let r = pick(path.join(ROOT, 'release-keys')); assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), path.join(ROOT, 'release-keys', 'release-2026.pem'));
		const a = makeKey(d, 'old'), b = makeKey(d, 'edge-new'), s = makeKey(d, 'stable-new'), k = path.join(d, 'keys'); mkdirSync(k);
		for (const x of [a, b, s]) copyFileSync(x.pub, path.join(k, path.basename(x.pub)));
		const manifest = (keys, revoked = []) => writeFileSync(path.join(k, 'keys.json'), JSON.stringify({ keys, revoked }));
		manifest([{ file: 'old.pem', id: a.id, roles: ['edge', 'stable'], notAfter: '2027-02-01' }, { file: 'edge-new.pem', id: b.id, roles: ['edge'], notAfter: null }, { file: 'stable-new.pem', id: s.id, roles: ['stable'], notAfter: null }]);
		assert.equal(pick(k).stdout.trim(), path.join(k, 'edge-new.pem'));
		manifest([{ file: 'old.pem', id: a.id, roles: ['edge'], notAfter: null }, { file: 'edge-new.pem', id: b.id, roles: ['edge'], notAfter: null }]);
		r = pick(k); assert.notEqual(r.status, 0); assert.match(r.stderr, /exactly one edge key/);
		manifest([{ file: 'old.pem', id: a.id, roles: ['edge'], notAfter: null }, { file: 'edge-new.pem', id: b.id, roles: ['edge'], notAfter: null }], [a.id]);
		assert.equal(pick(k).stdout.trim(), path.join(k, 'edge-new.pem'));
		// a tree from before keys by role: its single PEM; two PEMs and no manifest: refused
		const o = path.join(d, 'oldtree'); mkdirSync(o); copyFileSync(a.pub, path.join(o, 'release-2026.pem'));
		assert.equal(pick(o).stdout.trim(), path.join(o, 'release-2026.pem'));
		copyFileSync(b.pub, path.join(o, 'x.pem')); assert.notEqual(pick(o).status, 0);
		// the workflow uses it (the old `grep release-keys/*.pem | head -2` broke as soon as there were two keys)
		const wf = readFileSync(BUILD_WF, 'utf8'); assert.match(wf, /pem=\$\(bash scripts\/ci-sign\.sh edge-key release-keys\)/); assert.doesNotMatch(wf, /release-keys\/\*\.pem/);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('release-sign.yml: only sign/* tags, the release-sign environment, an OIDC token only for its one job, no secrets, actions pinned', () => {
	const wf = readFileSync(SIGN_WF, 'utf8');
	assert.match(wf, /^on:\n {2}push:\n {4}tags: \['sign\/\*'\]\npermissions:\n {2}contents: read\n/m);
	assert.equal((wf.match(/^ {2}[a-z-]+:\n {4}runs-on:/gm) || []).length, 1, 'one job');
	assert.match(wf, /^ {4}environment: release-sign$/m); assert.match(wf, /^ {6}id-token: write$/m);
	assert.doesNotMatch(wf, /secrets\./); assert.doesNotMatch(wf, /pull_request|workflow_dispatch|workflow_run/);
	for (const m of wf.matchAll(/uses: (\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, `${m[1]} pinned by commit`);
	assert.match(wf, /bash scripts\/ci-sign\.sh check "\$GITHUB_REF_NAME" sign-request\n[\s\S]*bash scripts\/ci-sign\.sh sign sign-request signatures/);
	assert.match(wf, /--duration-seconds 900/); assert.match(wf, /::add-mask::\$AWS_SESSION_TOKEN/);
	// the export carries the script the workflow runs (export-public.sh refuses a workflow that names a missing scripts/ file)
	assert.ok(existsSync(CI_SIGN));
});

// ---- scripts/release-keys.mjs: one command changes keys.json, the PEMs, install.sh and install.ps1 together ----
const KEYS_TOOL = path.join(ROOT, 'scripts/release-keys.mjs');
const pemsIn = (text) => [...text.matchAll(/-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)-----END PUBLIC KEY-----/g)].map((m) => m[1].replace(/\s+/g, ''));
function treeCopy(d) {
	const t = path.join(d, 'tree'); mkdirSync(path.join(t, 'release-keys'), { recursive: true });
	for (const f of ['install.sh', 'install.ps1', 'release-keys/keys.json', 'release-keys/release-2026.pem']) copyFileSync(path.join(ROOT, f), path.join(t, f));
	return t;
}
// what each client would trust, read the way release-sign.test.mjs reads the real files
function trustOf(t) {
	const m = JSON.parse(readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8'));
	const want = Object.fromEntries(m.keys.filter((e) => !m.revoked.includes(e.id)).map((e) => [pemsIn(readFileSync(path.join(t, 'release-keys', e.file), 'utf8'))[0], [...e.roles].sort().join(' ')]));
	const sh = readFileSync(path.join(t, 'install.sh'), 'utf8');
	const shGot = Object.fromEntries([...sh.matchAll(/cat >"\$t\/key-\d+\.([a-z.]+)\.pem" <<'PEM'\n[^\n]*\n-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)-----END PUBLIC KEY-----/g)].map((x) => [x[2].replace(/\s+/g, ''), x[1].split('.').sort().join(' ')]));
	const ps = readFileSync(path.join(t, 'install.ps1'), 'utf8');
	const psGot = Object.fromEntries([...ps.matchAll(/@\{ k = "([A-Za-z0-9+/=]{60,})"; roles = "([a-z ]+)" \}/g)].map((x) => [x[1], x[2].split(' ').sort().join(' ')]));
	return { m, want, shGot, psGot, sh, ps };
}
const keysTool = (t, ...a) => spawnSync('node', [KEYS_TOOL, ...a, '--root', t], { encoding: 'utf8' });
test('release-keys.mjs: the rotation runbook as commands keeps keys.json, the PEMs and both installers in step', async () => {
	const d = tmp();
	try {
		const t = treeCopy(d), e = makeKey(d, 'e'), s = makeKey(d, 's'), old = '89d9d4a31937a1f0';
		const before = readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8');
		// a no-op rewrite keeps the file byte for byte (retire then nothing else would show up as noise in a diff)
		assert.equal(keysTool(t, 'list').status, 0); assert.equal(readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8'), before);
		// today's tree (one key, both roles): a revocation naming it would be ignored everywhere, and retire/drop point at the standby key (DREL-2)
		let rc = keysTool(t, 'revoke-check', old); assert.equal(rc.status, 1); assert.match(rc.stderr, /IGNORED by every install/); assert.match(rc.stderr, /rotation runbook/);
		assert.match(keysTool(t, 'drop', old).stderr, /it is the only edge key, so a second key made off this machine has to be added first/);
		assert.match(keysTool(t, 'revoke-check', 'ffffffffffffffff').stderr, /no key ffffffffffffffff/);
		assert.equal(readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8'), before, 'checks write nothing');
		// release N: add the CI edge key and the stable key, give release-2026 an end date
		let r = keysTool(t, 'add', e.pub, '--name', 'edge-2027', '--roles', 'edge'); assert.equal(r.status, 0, r.stderr);
		r = keysTool(t, 'add', s.pub, '--name', 'stable-2027', '--roles', 'stable'); assert.equal(r.status, 0, r.stderr);
		r = keysTool(t, 'retire', old, '--not-after', '2027-02-15'); assert.equal(r.status, 0, r.stderr);
		// with the stable key in (and release-2026 retired), a list naming release-2026 is honoured, signed by the stable key
		rc = keysTool(t, 'revoke-check', old); assert.equal(rc.status, 0, rc.stderr); assert.match(rc.stdout, new RegExp(`signed by ${s.id}; ${s.id} stays trusted`));
		assert.match(keysTool(t, 'revoke-check', s.id).stderr, /IGNORED/);
		let x = trustOf(t); assert.deepEqual(x.shGot, x.want); assert.deepEqual(x.psGot, x.want); assert.equal(Object.keys(x.want).length, 3);
		assert.deepEqual(x.m.keys.map((k) => [k.file, k.id, k.roles.join(','), k.notAfter]), [['release-2026.pem', old, 'edge,stable', '2027-02-15'], ['edge-2027.pem', e.id, 'edge', null], ['stable-2027.pem', s.id, 'stable', null]]);
		assert.ok(readFileSync(path.join(t, 'install.ps1'), 'utf8').includes('\r\n') && !/[^\r]\n/.test(readFileSync(path.join(t, 'install.ps1'), 'utf8')), 'install.ps1 stays CRLF');
		// the clients load it: the node trust (image), and openssl reads every key install.sh embeds
		const { loadTrust, keysFor } = await import('../lib/release-sign.mjs');
		const trust = await loadTrust(path.join(t, 'release-keys')); assert.equal(trust.error, null);
		assert.deepEqual(keysFor(trust, 'stable').map((k) => k.id).sort(), [old, s.id].sort());
		for (const b of pemsIn(x.sh)) { writeFileSync(path.join(d, 'k.pem'), `-----BEGIN PUBLIC KEY-----\n${b}\n-----END PUBLIC KEY-----\n`); openssl('pkey', '-pubin', '-in', path.join(d, 'k.pem'), '-noout'); }
		// the Windows app of release N trusts the new edge key (release N itself is still signed by release-2026)
		assert.equal(ciSign(['edge-key', path.join(t, 'release-keys')]).stdout.trim(), path.join(t, 'release-keys/edge-2027.pem'));
		// release N+1: drop release-2026 everywhere; keys.json revokes it
		r = keysTool(t, 'drop', old); assert.equal(r.status, 0, r.stderr);
		x = trustOf(t); assert.deepEqual(x.shGot, x.want); assert.deepEqual(x.psGot, x.want); assert.equal(Object.keys(x.want).length, 2);
		assert.deepEqual(x.m.revoked, [old]); assert.ok(!existsSync(path.join(t, 'release-keys/release-2026.pem')));
		// refusals: a key twice, a revoked key, a non-P-256 key, an end date that leaves a role with none, a drop that leaves a role empty
		assert.match(keysTool(t, 'add', e.pub, '--name', 'again', '--roles', 'edge').stderr, /already listed/);
		assert.match(keysTool(t, 'add', path.join(ROOT, 'release-keys/release-2026.pem'), '--name', 'back', '--roles', 'edge').stderr, /was revoked/);
		openssl('genpkey', '-algorithm', 'ed25519', '-out', path.join(d, 'ed.key')); openssl('pkey', '-in', path.join(d, 'ed.key'), '-pubout', '-out', path.join(d, 'ed.pem'));
		assert.match(keysTool(t, 'add', path.join(d, 'ed.pem'), '--name', 'ed', '--roles', 'edge').stderr, /not an ECDSA P-256/);
		assert.match(keysTool(t, 'add', e.k, '--name', 'priv', '--roles', 'edge').stderr, /a private key never comes here/);
		assert.match(keysTool(t, 'retire', e.id, '--not-after', '2027-03-01').stderr, /would leave no edge key/);
		assert.match(keysTool(t, 'drop', s.id).stderr, /would leave no stable key/);
		assert.match(keysTool(t, 'add', e.pub, '--name', 'Bad Name', '--roles', 'edge').stderr, /--name/);
		assert.match(keysTool(t, 'add', e.pub, '--name', 'x', '--roles', 'admin').stderr, /--roles/);
		// a CRLF PEM is read; a refusal part way leaves every file as it was; other keys.json fields survive a rewrite
		const c = makeKey(d, 'c'); writeFileSync(path.join(d, 'crlf.pem'), readFileSync(c.pub, 'utf8').replace(/\n/g, '\r\n'));
		const snap = () => ['install.sh', 'install.ps1', 'release-keys/keys.json'].map((f) => readFileSync(path.join(t, f), 'utf8')).join('\0') + readdirSync(path.join(t, 'release-keys')).join(',');
		const ps1 = readFileSync(path.join(t, 'install.ps1'), 'utf8'); writeFileSync(path.join(t, 'install.ps1'), ps1.replace('$trustedKeys = @(', '$trustedKeyz = @('));
		const s0 = snap(); assert.match(keysTool(t, 'add', path.join(d, 'crlf.pem'), '--name', 'c-2027', '--roles', 'edge').stderr, /no \$trustedKeys block/); assert.equal(snap(), s0, 'nothing written');
		writeFileSync(path.join(t, 'install.ps1'), ps1);
		const mj = JSON.parse(readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8')); mj.note = 'kept'; writeFileSync(path.join(t, 'release-keys/keys.json'), JSON.stringify(mj));
		r = keysTool(t, 'add', path.join(d, 'crlf.pem'), '--name', 'c-2027', '--roles', 'edge'); assert.equal(r.status, 0, r.stderr);
		assert.equal(JSON.parse(readFileSync(path.join(t, 'release-keys/keys.json'), 'utf8')).note, 'kept');
		// a drop may not leave a role with only a retired key
		assert.equal(keysTool(t, 'retire', e.id, '--not-after', '2027-03-01').status, 0);
		assert.match(keysTool(t, 'drop', c.id).stderr, /would leave no edge key without an end date/);
		x = trustOf(t); assert.deepEqual(x.shGot, x.want); assert.deepEqual(x.psGot, x.want);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
