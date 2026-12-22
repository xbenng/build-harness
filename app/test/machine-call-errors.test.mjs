// A paired machine whose link closes or times out in the middle of a call (issue #64): a 503 that names the machine, not "Something
// broke on the server" (a route answers an error without a status as a server bug). Other errors pass through as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { RemoteMachine } from '../lib/remote-machine.mjs';

const machine = (err) => {
	const m = new RemoteMachine({ id: 'm1', machines: { online: new Set(['m1']), get: () => ({ name: 'Work laptop' }) }, cacheRoot: os.tmpdir(), inAccount: (a, fn) => fn() });
	m.mux = async () => ({ call: async () => { throw err; } });
	return m;
};
const err = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

test('a link lost mid-call is a 503 naming the machine, with its code kept', async () => {
	for (const code of ['EMESHCLOSED', 'ETIMEDOUT']) {
		await assert.rejects(machine(err('the machine stopped answering', code)).call('session.find', {}),
			(e) => e.status === 503 && e.code === code && /^Work laptop stopped answering \(the machine stopped answering\)\. Try again once it is back\.$/.test(e.message));
	}
});

test('anything else passes through unchanged', async () => {
	const own = err('no method upload.part', 'ENOMETHOD'); await assert.rejects(machine(own).call('upload.part', {}), (e) => e === own);
	const told = err('not found', 'ETIMEDOUT', { status: 404 }); await assert.rejects(machine(told).call('x', {}), (e) => e === told, 'a status of its own is kept');
});
