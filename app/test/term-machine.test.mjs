// POST /api/term { machine } (routes/term.mjs): a new terminal on the paired machine picked in the terminal page, never a shell here in its place
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { termRoutes } from '../routes/term.mjs';

const machine = (id, o = {}) => ({ id, label: 'Lab PC', online: true, platform: 'linux-x64', termCommand: async (cwd, size) => ['pane', id, cwd, size.cols], ...o });
function world(list) {
	const made = [], terms = { create: async (o) => { made.push(o); return 'bt-test1'; }, list: async () => [] };
	const rows = termRoutes({ terms, chat: { view: async () => null }, ACCOUNTS: [{ name: 'personal' }], UUID: /^$a/, RESTRICT: null, HOME: '/home/build', TERM_NAME: /x/, remotes: () => ({ get: (id) => list.find((m) => m.id === id) || null }) });
	const post = async (b) => {
		const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(b))]), { headers: { 'content-type': 'application/json' }, method: 'POST' });
		const res = { status: 0, headersSent: false, writeHead(s) { this.status = s; return this; }, setHeader() {}, end() {} };
		await rows.find(([m, p]) => m === 'POST' && p === '/api/term')[2]({ req, res }); return res.status;
	};
	return { made, post };
}

test('a picked machine: its home folder, or a full path there; the terminal remembers the machine', async () => {
	const w = world([machine('lab-pc-1')]);
	assert.equal(await w.post({ machine: 'lab-pc-1', cols: 90 }), 201);
	assert.deepEqual([w.made[0].command, w.made[0].machine, w.made[0].label], [['pane', 'lab-pc-1', '~', 90], 'lab-pc-1', 'Lab PC']);
	await w.post({ machine: 'lab-pc-1', cwd: '/srv/x' }); assert.equal(w.made[1].command[2], '/srv/x'); assert.equal(w.made[1].label, 'Lab PC: /srv/x');
	await w.post({ machine: 'local', cwd: '/srv' }); assert.equal(w.made[2].command, null, 'this computer: a shell here'); assert.ok(!w.made[2].machine);
});

test('an unknown or offline machine is refused; no shell opens here instead', async () => {
	const w = world([machine('off-1', { online: false }), machine('win-1', { platform: 'win32-x64' })]);
	await assert.rejects(w.post({ machine: 'nope' }), (e) => e.status === 404);
	await assert.rejects(w.post({ machine: 'off-1' }), (e) => e.status === 409 && /offline/.test(e.message));
	assert.equal(w.made.length, 0);
});

test('a Windows machine opens there (agent/conpty.cs): a drive path is kept, anything else is its home', async () => {
	const w = world([machine('win-1', { platform: 'win32-x64' })]);
	await w.post({ machine: 'win-1', cwd: 'C:\\Users\\me\\src' }); assert.deepEqual(w.made[0].command, ['pane', 'win-1', 'C:\\Users\\me\\src', 100]);
	await w.post({ machine: 'win-1', cwd: 'src' }); assert.equal(w.made[1].command[2], '~');
});
