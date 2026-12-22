// Settings → Machines (issue #43): a machine is renamed without pairing it again, and each row says which agent it runs and when an
// update waits for its chats. node --test test/machine-rename.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Machines } from '../lib/machines.mjs';
import { AgentUpdater } from '../lib/agent-update.mjs';

test('rename keeps the id, is saved, and refuses a bad name', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mrename-'));
	try {
		await fsp.writeFile(path.join(dir, 'machines.json'), JSON.stringify({ v: 1, machines: [{ id: 'lab-pc-1a2b3c', name: 'Lab PC', platform: 'linux-x64', key: Buffer.from('k').toString('base64'), paired: new Date().toISOString() }] }));
		const m = await new Machines({ relay: '', dir }).start();
		const seen = []; m.on('renamed', (e) => seen.push(e));
		assert.deepEqual(await m.rename('lab-pc-1a2b3c', '  Bench PC (2) '), { id: 'lab-pc-1a2b3c', name: 'Bench PC (2)' });
		assert.deepEqual(seen, [{ id: 'lab-pc-1a2b3c', name: 'Bench PC (2)' }]);
		await assert.rejects(m.rename('lab-pc-1a2b3c', 'no/slashes'), /up to 64 letters/);
		await assert.rejects(m.rename('nope-000000', 'x'), /no such machine/);
		await m._write; m.stop();
		const again = await new Machines({ relay: '', dir }).start();
		assert.equal(again.get('lab-pc-1a2b3c').name, 'Bench PC (2)', 'saved'); again.stop();
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('the agent line: up to date, an update waiting for chats, or an agent too old to update itself', async () => {
	let runs = '2222222bbbbbbb', answer = { ok: true };
	const machine = { online: true, label: 'Lab PC', call: async (method) => (method === 'info' ? { bundle: runs } : answer) };
	const u = new AgentUpdater({ remotes: () => ({ get: () => machine }), retryMs: 60_000, log: () => {} });
	u.own = Promise.resolve({ id: '2222222bbbbbbb', files: [] });
	try {
		assert.equal(await u.status('lab'), null, 'never asked');
		await u.onLink('lab');
		assert.deepEqual(await u.status('lab'), { runs: '2222222bbbbbbb', latest: '2222222bbbbbbb', state: 'current', text: 'agent 2222222, up to date' });
		runs = '1111111aaaaaaa'; answer = { busy: true };
		await u.onLink('lab');
		assert.match((await u.status('lab')).text, /^agent 1111111: an update to 2222222 waits until no chat runs there$/);
		runs = null; await u.onLink('lab');
		assert.match((await u.status('lab')).text, /too old to update itself/);
	} finally { u.stop(); }
});
