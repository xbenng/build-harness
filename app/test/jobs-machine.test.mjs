// Scheduled Claude jobs on a paired machine (lib/jobs-builtin.mjs `machine`): where the chat starts, and what an offline machine does to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BuiltinJobs, checkJob } from '../lib/jobs-builtin.mjs';

const H = 3600_000, T0 = Date.parse('2026-12-21T12:10:00Z');
function world(toml, { state } = {}) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'jobs-machine-')), dir = path.join(root, 'jobs'), st = state || path.join(root, 'state'), w = { t: T0, made: [], online: true, there: true, pushes: [] };
	mkdirSync(path.join(root, 'home')); mkdirSync(path.join(dir, 'review'), { recursive: true }); writeFileSync(path.join(dir, 'review', 'job.toml'), toml);
	const meta = {}, lab = { id: 'm-lab-1', label: 'Lab', checkCwd: async (c) => { if (w.leaves) { w.online = false; throw Object.assign(new Error('Lab is offline'), { status: 503 }); } if (!w.there) throw Object.assign(new Error(`${c} does not exist on Lab`), { status: 409 }); } };
	const chat = {
		store: { upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; }, session: (id) => meta[id] },
		paired: { get: (id) => (id === lab.id ? lab : null) },
		machineProjects: { machines: () => (w.unread ? [] : [{ id: 'm-lab-1', name: 'Lab', online: w.online }, { id: 'm-lab-2', name: 'Lab-wsl', online: true }]), home: async () => '/Users/me' },
		async create(o) { w.made.push(o); return { id: `chat-${w.made.length}`, seq: 0, events: [], live: { state: () => 'idle' } }; },
		async message(v) { meta[v.id].preview = 'done'; v.events.push({ t: 'result', seq: 1, isError: false }); },
	};
	const make = () => Object.assign(new BuiltinJobs({ dir, state: st, home: path.join(root, 'home'), chat, accounts: ['personal'], nasProbe: '', autostart: false, now: () => w.t, push: (a) => w.pushes.push(a) }), { pollMs: 5 });
	return Object.assign(w, { j: make(), again: () => (w.j = make()), runs: () => { const d = path.join(st, 'review', 'runs'); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(d, f)))) : []; }, logs: () => { const d = path.join(st, 'review', 'runs'); return existsSync(d) ? readdirSync(d).length : 0; },
		tick: async (ms = 0) => { w.t += ms; await w.j.tick(); await w.j.settle(); }, one: () => w.j.one('review'), done: () => rmSync(root, { recursive: true, force: true }) });
}
const JOB = 'type = "claude"\nprompt = "Look."\nschedule = "hourly"\nmachine = "lab"\ncwd = "~/work"\n';

test('it runs on its machine, in a folder there', async () => {
	const w = world(JOB); try {
		await w.tick(); await w.tick(H);
		assert.deepEqual(w.made, [{ cwd: '/Users/me/work', account: 'personal', machine: 'm-lab-1' }]); assert.equal(w.runs()[0].ok, true); assert.equal((await w.one()).machine.name, 'Lab');
		w.there = false; await w.tick(H); assert.equal(w.made.length, 1); const bad = (await w.one()).last; assert.equal(bad.ok, false); assert.match(bad.summary, /does not exist on Lab/, 'a missing folder is a failure, not a wait');
	} finally { w.done(); }
});

test('due while the machine is offline: it waits, over a restart of build too, and starts once when it is back', async () => {
	const w = world(JOB); try {
		await w.tick(); w.online = false; for (let i = 0; i < 3; i++) await w.tick(H);
		let o = await w.one(); assert.equal(o.status, 'waiting'); assert.deepEqual(o.waiting, { since: T0 + H, missed: 3 }); assert.equal(w.logs(), 0, 'no record, no log'); assert.equal(w.pushes.length, 0, 'and no push about a failure');
		await assert.rejects(w.j.act('review', 'run'), /Lab is offline/); assert.equal((await w.one()).waiting.missed, 3);
		w.again(); await w.j.catchUp(); await w.j.settle(); assert.equal((await w.one()).status, 'waiting');
		w.online = true; await w.tick(15_000); assert.equal(w.made.length, 1); assert.equal(w.runs()[0].trigger, 'late'); assert.equal((await w.one()).status, 'ok');
		await w.tick(15_000); assert.equal(w.made.length, 1, 'once');
		w.online = false; await w.tick(H); w.online = true; await w.tick(H); assert.equal(w.made.length, 2, 'back at the very moment it is due again: still one start');
	} finally { w.done(); }
});

test('build itself was down and the machine is offline at the start: caught up once, later', async () => {
	const w = world(JOB); try {
		await w.tick(); w.t += 5 * H; w.again(); w.unread = true; await w.j.catchUp(); await w.j.settle(); assert.equal((await w.one()).status, 'waiting', 'the list of machines is not read yet'); assert.equal(w.runs().length, 0);
		w.unread = false; await w.tick(15_000); assert.equal(w.made.length, 1);
	} finally { w.done(); }
});

test('the machine leaves just as the run starts: nothing ran, so it waits', async () => {
	const w = world(JOB); try {
		await w.tick(); w.leaves = true; await w.tick(H); assert.equal((await w.one()).status, 'waiting'); assert.equal(w.logs(), 0); assert.equal(w.j.running.size, 0);
		w.leaves = false; w.online = true; await w.tick(15_000); assert.equal(w.made.length, 1);
	} finally { w.done(); }
});

test('persistent = false skips; pausing lets a waiting start go', async () => {
	const w = world(`${JOB}persistent = false\n`); try { await w.tick(); w.online = false; await w.tick(H); assert.equal((await w.one()).status, 'new'); w.online = true; await w.tick(15_000); assert.equal(w.made.length, 0); } finally { w.done(); }
	const p = world(JOB); try { await p.tick(); p.online = false; await p.tick(H); await p.j.act('review', 'pause'); await p.j.act('review', 'resume'); p.online = true; await p.tick(15_000); assert.equal(p.made.length, 0); } finally { p.done(); }
});

test('a machine that is no longer paired fails and says so; a similar name is never used instead', async () => {
	const w = world(JOB.replace('"lab"', '"lab-"')); try {
		await w.tick(); await w.tick(H); assert.equal(w.made.length, 0); assert.match(w.runs()[0].summary, /No paired machine is named "lab-" \(have: Lab, Lab-wsl\)/); assert.equal((await w.one()).machine.missing, true);
		const v = await w.j.validate('review', JOB.replace('"lab"', '"nope"')); assert.equal(v.ok, false); assert.match(v.error, /No paired machine/); assert.equal((await w.j.validate('review', JOB)).ok, true);
	} finally { w.done(); }
});

test('the rules', () => {
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', machine: 'lab' }), /claude jobs only/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', machine: 'lab', cwd: 'work' }), /full path/);
	assert.throws(() => checkJob('x', { type: 'claude', prompt: 'p', machine: 3 }), /name or id/);
	for (const cwd of ['~', '/srv/x', 'C:\\work']) assert.equal(checkJob('x', { type: 'claude', prompt: 'p', machine: 'lab', cwd }).machine, 'lab');
	assert.equal(checkJob('x', { type: 'claude', prompt: 'p', machine: 'local', cwd: 'work' }).cwd, 'work');
});
