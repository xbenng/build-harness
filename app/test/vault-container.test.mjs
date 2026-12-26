// The container vault's own rules (vault/test_vaultd.py), in the unit run wherever python3 has `cryptography`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const have = spawnSync('python3', ['-c', 'import cryptography'], { stdio: 'ignore' }).status === 0;
test('the vault container’s rules (python)', { skip: have ? false : 'no python3 with cryptography here' }, async () => {
	const child = spawn('python3', ['-B', fileURLToPath(new URL('../../vault/test_vaultd.py', import.meta.url))], { stdio: ['ignore', 'pipe', 'pipe'] });
	let out = '';
	child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
	const code = await new Promise((r) => child.on('close', r));
	assert.equal(code, 0, out);
});
