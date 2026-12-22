// The Machine seam (lib/machine.mjs; docs/dev/remote-machines.md, milestone 2): a chat with no machine runs here exactly as before,
// and a chat on a machine build no longer knows fails with a clear error instead of running locally.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { LocalMachine, MissingMachine, isRemote, LOCAL } from '../lib/machine.mjs';
import { ChatManager } from '../lib/chat.mjs';
import { Store } from '../lib/store.mjs';

test('LocalMachine: SDK readers get the chat folder and run in the profile; folders are checked on this disk', async () => {
	const calls = [];
	const m = new LocalMachine({ inAccount: (account, fn) => { calls.push(account); return fn(); } });
	assert.equal(m.id, LOCAL); assert.equal(m.online, true); assert.equal(m.remote, false);
	assert.deepEqual(await m.sdk('work', '/some/folder', (o) => o), { dir: '/some/folder' });
	assert.deepEqual(calls, ['work']);
	const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'machine-test-'));
	await m.checkCwd(d);
	await assert.rejects(m.checkCwd(path.join(d, 'gone')), (e) => e.status >= 400);
	await fsp.rm(d, { recursive: true });
});

test('MissingMachine: every use fails with a status, never falls back to this computer', async () => {
	const m = new MissingMachine('lab-pc-123456');
	assert.equal(m.online, false);
	assert.throws(() => m.spawner('x', {}), (e) => e.code === 'EMACHINEGONE' && /lab-pc-123456/.test(e.message));
	await assert.rejects(m.checkCwd('/x'), (e) => e.status === 409);
	await assert.rejects(m.sdk('personal', '/x', () => 1), (e) => e.code === 'EMACHINEGONE');
	assert.equal(isRemote('local'), false); assert.equal(isRemote(undefined), false); assert.equal(isRemote('lab-pc-123456'), true);
});

test('ChatManager: views pick their machine from the store; unknown machines are MissingMachine', async () => {
	const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'machine-mgr-'));
	const store = new Store(path.join(d, 'meta.json'));
	const mgr = new ChatManager({ store, dataDir: path.join(d, 'data'), warmCwd: d, query: () => { throw new Error('no claude in this test'); } });
	const local = await mgr.create({ cwd: d });
	assert.equal(local.machine, 'local'); assert.equal(mgr.machineOf(local), mgr.local);
	assert.equal(store.session(local.id).machine, undefined, 'a local chat stores no machine (old stores stay as they are)');
	const far = await mgr.create({ cwd: '/home/lab/proj', machine: 'lab-pc-123456' });
	assert.equal(store.session(far.id).machine, 'lab-pc-123456');
	assert.ok(mgr.machineOf(far) instanceof MissingMachine);
	mgr.paired = new Map([['lab-pc-123456', { id: 'lab-pc-123456', sdk: async () => 'remote answer' }]]);
	assert.equal(await mgr.sdk(far, () => 'local answer'), 'remote answer');
	await fsp.rm(d, { recursive: true, force: true });
});

test('a chat on another machine is offered run_script and request_secret (done there) but not the vault, which acts on this server', async () => {
	const { scriptServer } = await import('../lib/script.mjs');
	const { vaultTools } = await import('../lib/vaulttools.mjs');
	const names = (machine) => { const live = { view: { machine, id: 'x', cwd: os.tmpdir() }, mgr: {} }; return Object.keys(scriptServer(live, [...vaultTools(live)]).instance._registeredTools || {}); };
	const local = names('local'), far = names('lab-pc-123456');
	assert.ok(local.includes('run_script') && local.includes('vault_run'), 'a local chat keeps them');
	assert.ok(far.includes('run_script'), 'run_script works there (issue #40: agent/script.mjs)');
	assert.ok(far.includes('request_secret'), 'request_secret writes on that machine (issue #40: agent/secret.mjs)');
	for (const t of ['vault_list', 'vault_run', 'vault_type', 'vault_file', 'vault_generate', 'vault_report']) assert.ok(!far.includes(t), `${t} is not offered remotely`);
});
