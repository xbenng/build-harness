// lib/commands.mjs: the / list of a chat whose process is not running
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { CommandMemory } from '../lib/commands.mjs';

const view = (cwd, o = {}) => ({ machine: 'lab-pc', account: 'personal', cwd, live: null, ...o });
const names = (l) => l.map((c) => c.name);

test('an asleep chat lists what its folder last had, with descriptions, also after a restart', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'commands-'));
	try {
		const m = new CommandMemory(dir, { saveMs: 1 });
		m.learn(view('/p/a'), ['review', 'mine', 'review', 'bad name', 7], async () => [{ name: 'review', description: 'Review\n  the changes' }, { name: 'gone', description: 'not in the list' }]);
		await new Promise((r) => setTimeout(r, 30)); await m.flush();
		const again = new CommandMemory(dir);
		assert.deepEqual(again.for(view('/p/a')), [{ name: 'review', desc: 'Review the changes' }, { name: 'mine', desc: '' }]);
		assert.deepEqual(again.for(view('/p/a', { live: { commands: ['now'] } })), [{ name: 'now', desc: '' }], 'a running chat: its own list');
		assert.deepEqual(names(again.for(view('/p/a', { live: { commands: [] } }))), ['review', 'mine'], 'a process that has not said yet');
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('a folder never seen gets what most folders of that machine and profile have; other machines and profiles stay apart', () => {
	const m = new CommandMemory(null);
	m.learn(view('/p/a'), ['review', 'only-a']); m.learn(view('/p/b'), ['review', 'only-b']); m.learn(view('/p/c'), ['review', 'most']); m.learn(view('/p/d'), ['review', 'most']);
	assert.deepEqual(names(m.for(view('/p/new'))).sort(), ['most', 'review']);
	assert.deepEqual(m.for(view('/p/a', { machine: 'other' })), []); assert.deepEqual(m.for(view('/p/a', { account: 'work' })), []); assert.deepEqual(m.for(view('/p/a', { machine: null })), []);
});

test('an empty list, or a failing description request, changes nothing', async () => {
	const m = new CommandMemory(null);
	m.learn(view('/p/a'), ['review'], () => { throw new Error('old claude'); }); m.learn(view('/p/a'), []);
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(m.for(view('/p/a')), [{ name: 'review', desc: '' }]);
});

test('before any chat ran there, claude is asked once per machine and profile; a known folder is never asked for', async () => {
	let t = 1e12, asked = [], answer = [{ name: 'review', description: 'Review it (user)', descriptionEnding: ' (user)' }, { name: 'bad name' }]; const m = new CommandMemory(null, { now: () => t });
	assert.equal(m.wants(view('/p/a')), false, 'nobody to ask');
	m.ask = async (w) => { asked.push(w); if (!answer) throw new Error('offline'); return answer; };
	await Promise.all([m.fill(view('/p/a')), m.fill(view('/p/b'))]);
	assert.deepEqual(asked, [{ machine: 'lab-pc', account: 'personal' }], 'two chats, one question');
	assert.deepEqual(m.for(view('/p/a')), [{ name: 'review', desc: 'Review it' }]); assert.deepEqual(m.for(view('/p/a', { machine: 'other' })), [], 'another machine has its own');
	m.learn(view('/p/a'), ['review', 'only-a']); await m.fill(view('/p/a')); assert.deepEqual(names(m.for(view('/p/a'))), ['review', 'only-a']);
	await m.fill(view('/p/b')); assert.deepEqual(names(m.for(view('/p/b'))), ['review'], "not the one known project's own skills"); assert.equal(asked.length, 1);
	t += 25 * 3600_000; await m.fill(view('/p/b')); assert.equal(asked.length, 2, 'asked again a day later'); m.learn(view('/p/c'), ['review']); t += 25 * 3600_000; await m.fill(view('/p/b')); assert.equal(asked.length, 2, 'two folders known: no need');
	await m.fill(view('/p/a', { machine: 'local' })); assert.equal(asked.at(-1).machine, null, "'local' is this computer, not a paired one"); asked.pop();
	answer = null; const far = view('/p/a', { machine: 'other' }); await m.fill(far); await m.fill(far); assert.equal(asked.length, 3, 'a failed question waits'); assert.deepEqual(m.for(far), []);
	t += 11 * 60_000; answer = [{ name: 'theirs' }]; await m.fill(far); assert.deepEqual(names(m.for(far)), ['theirs']);
	await m.fill(view('/p/z', { machine: 'third', live: { commands: ['now'] } })); assert.equal(asked.length, 4, 'a running chat has its own list');
});

test('skills for Tools & connectors: only skills, per machine or profile, and which belong to one folder', () => {
	const m = new CommandMemory(null);
	for (const f of ['a', 'b', 'c']) m.learn(view(`/p/${f}`), ['clear', 'review', `own-${f}`], null, ['review', ...(f === 'a' ? ['own-a'] : [])]);
	m.learn(view('/p/x', { machine: null }), ['here'], null, ['here']);
	assert.deepEqual(m.skills({ machine: 'lab-pc' }), [{ name: 'own-a', desc: '', folder: '/p/a' }, { name: 'review', desc: '', folder: null }]);
	assert.deepEqual(names(m.skills({ account: 'personal' })), ['here']);
});
