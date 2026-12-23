// Progress bars for chats on paired machines (issue #44): the agent gives each claude process its own build-progress file and puts
// the tool on its PATH (agent/progress.mjs); the server reads what was appended with progress.read and shows the bars as for a chat
// here (lib/remote-progress.mjs). node --test test/machine-progress.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { progressEnv, readProgress, TOOLS_DIR } from '../../agent/progress.mjs';
import { pollRemote, applyProgress, expireBars } from '../lib/remote-progress.mjs';

const SID = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f';

test('the agent: a fresh file per chat, build-progress on PATH and executable, and what was appended read back', async () => {
	const dir = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'mprog-')), 'progress');
	try {
		const env = await progressEnv({ PATH: '/usr/bin:/bin' }, dir, SID);
		assert.equal(env.BUILD_PROGRESS, path.join(dir, `${SID}.jsonl`));
		assert.equal(env.PATH.split(path.delimiter)[0], TOOLS_DIR);
		assert.ok((await fsp.stat(path.join(TOOLS_DIR, 'build-progress'))).mode & 0o100, 'executable');
		assert.deepEqual(await progressEnv({ PATH: '/bin' }, dir, 'not-a-session'), { PATH: '/bin' }, 'no session id: nothing');
		execFileSync('python3', [path.join(TOOLS_DIR, 'build-progress'), '3', '10', 'copying'], { env: { ...process.env, BUILD_PROGRESS: env.BUILD_PROGRESS } });
		const r = await readProgress(dir, { session: SID, off: 0 });
		assert.ok(r.size > 0); assert.match(Buffer.from(r.data, 'base64').toString(), /"n": ?3/);
		assert.deepEqual(await readProgress(dir, { session: SID, off: r.size }), { size: r.size, from: r.size, data: '' }, 'nothing new');
		await assert.rejects(readProgress(dir, { session: '../x' }), /not a session id/);
		await progressEnv({}, dir, SID); assert.equal((await readProgress(dir, { session: SID })).size, 0, 'a new process starts the file over');
	} finally { await fsp.rm(path.dirname(dir), { recursive: true, force: true }); }
});

test('the server: a machine chat’s bars come from progress.read, once a second at most, and survive the file starting over', async () => {
	let file = '', calls = 0, old = false;
	const mgr = { machineOf: () => ({ call: async (m, p) => { calls++; if (old) throw Object.assign(new Error('no'), { code: 'ENOMETHOD' }); const b = Buffer.from(file); return p.off > b.length ? { size: b.length, from: b.length, data: '' } : { size: b.length, from: p.off, data: b.subarray(p.off).toString('base64') }; } }) };
	const pushed = [], v = { id: SID, machine: 'lab-pc-1a2b3c', live: {}, bars: new Map(), progOff: 0, status: () => ({ bars: [...v.bars.values()] }), emit: (e) => pushed.push(e) };
	file = JSON.stringify({ id: 'main', n: 2, total: 8, label: 'resizing' }) + '\n';
	await pollRemote(mgr, v, 1000);
	assert.equal(v.bars.get('main').n, 2); assert.equal(v.bars.get('main').label, 'resizing'); assert.equal(pushed.length, 1);
	assert.equal(pollRemote(mgr, v, 1500), null, 'asked again within a second: not asked'); assert.equal(calls, 1);
	file += JSON.stringify({ id: 'main', n: 5, total: 8 }) + '\n';
	await pollRemote(mgr, v, 2100); assert.equal(v.bars.get('main').n, 5);
	file = ''; await pollRemote(mgr, v, 3200); assert.equal(v.progOff, 0, 'a shorter file: read from the start next time');
	file = JSON.stringify({ id: 'main', done: true }) + '\n'; await pollRemote(mgr, v, 4300); assert.equal(v.bars.get('main').done, true);
	old = true; v.progAt = 0; await pollRemote(mgr, v, 9000); assert.equal(v.progOld, true, 'an older agent: no more asking');
});

test('the bar rules are the server’s own: at most 8 bars, finished ones go after 6 s', () => {
	const v = { bars: new Map() };
	applyProgress(v, Array.from({ length: 10 }, (_, i) => JSON.stringify({ id: `b${i}`, pct: 10 })).join('\n'), 0);
	assert.equal(v.bars.size, 8);
	applyProgress(v, JSON.stringify({ id: 'b0', done: true }), 0);
	assert.equal(expireBars(v, 7000), true); assert.ok(!v.bars.has('b0'));
});

test('a machine removed while one of its chats is awake: the poll neither throws nor sticks, and a bad answer is ignored', async () => {
	const { MissingMachine } = await import('../lib/machine.mjs');
	const gone = new MissingMachine('m-gone');
	await assert.rejects(gone.call('progress.read', {}), (e) => e.code === 'EMACHINEGONE');
	const view = () => ({ id: SID, machine: 'm-gone', live: {}, bars: new Map(), emit: () => {}, status: () => ({}) });
	// the machine as ChatManager.machineOf gives it once removed, and one without call() at all (an older Missing machine)
	for (const m of [gone, { id: 'm-gone' }, null]) {
		const v = view();
		assert.doesNotThrow(() => pollRemote({ machineOf: () => m }, v, 10_000));
		await new Promise((r) => setImmediate(r));
		assert.ok(!v.progAsking, 'not left asking');
	}
	// a call() that throws at once, and answers that are not what the agent sends
	for (const call of [() => { throw new TypeError('boom'); }, async () => null, async () => ({ size: -3, data: 'eyJ9' }), async () => ({ size: 'x' })]) {
		const v = view();
		assert.doesNotThrow(() => pollRemote({ machineOf: () => ({ call }) }, v, 10_000));
		await new Promise((r) => setTimeout(r, 5));
		assert.ok(!v.progAsking); assert.equal(v.progOff, undefined);
	}
	// ChatManager.pollProgress (lib/chat.mjs) runs every 500 ms on a timer: one bad view never throws out of it
	const { ChatManager } = await import('../lib/chat.mjs');
	const me = { views: new Map([['a', view()]]), machineOf: () => { throw new Error('no such machine'); }, progressFile: () => '/nonexistent' };
	assert.doesNotThrow(() => ChatManager.prototype.pollProgress.call(me));
});
