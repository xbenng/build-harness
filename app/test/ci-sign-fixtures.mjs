// Shared by ci-sign.test.mjs and release-ci-sign.test.mjs: throwaway P-256 keys, a fake `aws` that signs the way KMS does (a DER ECDSA
// signature over the SHA-256 digest it is given), and sign requests.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
// a file of the public overlay: under packaging/public/ in master, at the root in the public export (scripts/export-public.sh lays it over),
// where pkg-check's export-tests run these tests too (release 2026-12-22 failed its gate on the master-only path)
export const pub = (f) => (existsSync(path.join(ROOT, 'packaging/public', f)) ? path.join(ROOT, 'packaging/public', f) : path.join(ROOT, f));
export const CI_SIGN = pub('scripts/ci-sign.sh');
export const V = '2027.01.05-2';
export const SUM = (name) => `${'ab'.repeat(32)}  ${name}\n`;

export const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'cisign-'));
export const openssl = (...a) => execFileSync('openssl', a, { stdio: 'pipe' });
export const keyId = (pub) => createHash('sha256').update(openssl('pkey', '-pubin', '-in', pub, '-outform', 'DER')).digest('hex').slice(0, 16);
export function makeKey(dir, name) { const k = path.join(dir, `${name}.key`), pub = path.join(dir, `${name}.pem`); openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', k); openssl('pkey', '-in', k, '-pubout', '-out', pub); chmodSync(k, 0o600); return { k, pub, id: keyId(pub) }; }
// a fake `aws` for the two KMS calls ci-sign.sh makes (FAKE_KMS_KEY: the private key standing in for the KMS key)
export function fakeAws(dir) {
	const bin = path.join(dir, 'bin'); mkdirSync(bin, { recursive: true });
	writeFileSync(path.join(bin, 'aws'), `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == kms ]] || exit 9
case $2 in
  get-public-key) openssl pkey -in "$FAKE_KMS_KEY" -pubout -outform DER | base64 -w0; echo ;;
  sign) m=; dt=; alg=; shift 2; while (($#)); do case $1 in --message) m=\${2#fileb://}; shift 2 ;; --message-type) dt=$2; shift 2 ;; --signing-algorithm) alg=$2; shift 2 ;; *) shift ;; esac; done
        [[ $dt == DIGEST && $alg == ECDSA_SHA_256 && $(stat -c %s "$m") -eq 32 ]] || { echo "fake kms: wants a 32-byte DIGEST and ECDSA_SHA_256" >&2; exit 8; }
        openssl pkeyutl -sign -inkey "$FAKE_KMS_KEY" -in "$m" | base64 -w0; echo ;;
  *) exit 9 ;;
esac
`); chmodSync(path.join(bin, 'aws'), 0o755);
	return bin;
}
export const ciSign = (args, env = {}) => spawnSync('bash', [CI_SIGN, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
export function request(dir, files) { const r = path.join(dir, 'sign-request'); rmSync(r, { recursive: true, force: true }); mkdirSync(r, { recursive: true }); for (const [n, body] of Object.entries(files)) { mkdirSync(path.dirname(path.join(r, n)), { recursive: true }); writeFileSync(path.join(r, n), body); } return r; }
export const releaseFiles = () => ({ 'releases.json': '{"channels":{"edge":"' + V + '"},"releases":[]}\n', 'asset/releases.json': '{"channels":{"stable":"' + V + '"},"releases":[]}\n', [`build-${V}.tar.gz.sha256`]: SUM(`build-${V}.tar.gz`), [`build-windows-${V}.exe.sha256`]: SUM(`build-windows-${V}.exe`) });

