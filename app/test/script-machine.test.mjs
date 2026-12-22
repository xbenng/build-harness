// run_script for a chat on a paired machine (issue #40): the script runs here and every call is checked here, while its paths and its
// work are the machine's (agent/script.mjs over lib/script-ops.mjs). The machine is stood in by calling the agent's code in-process
// with a different home folder, so a ~ path shows whose home it was. node --test test/script-machine.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
process.env.SCRIPT_TICK_MS = '50'; process.env.SCRIPT_MIN_TIMEOUT_S = '0.2';
const { runScript } = await import('../lib/script.mjs');
const { scriptOps } = await import('../../agent/script.mjs');

async function world({ mode = 'bypassPermissions', approve = true, old = false } = {}) {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rs-machine-'));
	const work = path.join(dir, 'work'); await fsp.mkdir(work); await fsp.writeFile(path.join(work, 'a.txt'), 'alpha\nbeta\n');
	const calls = [], asked = [], events = [];
	const rm = { label: 'Lab PC', call: async (method, p) => { calls.push(method); if (old) throw Object.assign(new Error('no such method'), { code: 'ENOMETHOD' }); return structuredClone(await scriptOps[method.replace('script.', '')](structuredClone(p))); } };
	const live = { mode, env: process.env, dangerReasons: new Map(), lastActivity: 0, pending: { size: 0 },
		view: { id: 'sessM', cwd: work, machine: 'lab-pc-1a2b3c', emit: (e) => events.push(e) },
		mgr: { dataDir: path.join(dir, 'data'), machineOf: () => rm, isSecretFile: async () => { throw new Error('a machine chat is not checked against this server’s secret files'); } },
		canUseTool: async (name, input) => { asked.push(name); return approve ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'no' }; } };
	const run = (code, id = 'toolu_m') => runScript(live, { code }, { _meta: { 'claudecode/toolUseId': id } });
	return { dir, work, calls, asked, events, run, done: () => fsp.rm(dir, { recursive: true, force: true }) };
}
const text = (r) => r.content[0].text;

test('a machine chat’s script reads, writes, edits, globs and runs commands on the machine, each call checked here', async () => {
	const w = await world();
	const r = await w.run(`
		const t = await tools.read('a.txt'); print(t.trim().split('\\n').length);
		await tools.write('b.txt', 'one\\n'); await tools.edit('b.txt', 'one', 'two');
		print((await tools.glob('*.txt')).sort().join(','));
		const b = await tools.bash('cat b.txt; pwd'); print(b.stdout.trim().replace(/\\n/g, '|'));`);
	assert.equal(r.isError, undefined, text(r));
	assert.match(text(r), /^2\na\.txt,b\.txt\ntwo\|/m);
	assert.match(text(r), new RegExp(w.work.replace(/[/.]/g, (c) => '\\' + c)));
	assert.equal(await fsp.readFile(path.join(w.work, 'b.txt'), 'utf8'), 'two\n');
	assert.ok(w.calls.includes('script.prepare') && w.calls.includes('script.op'), w.calls.join());
	assert.ok(w.events.some((e) => e.blocks?.[0]?.name === 'Bash'), 'the steps show in the chat as usual');
	await w.done();
});

test('the machine says what is outside the folder; the mode decides here; Deny holds', async () => {
	const w = await world({ mode: 'default', approve: false });
	const r = await w.run(`try { await tools.write('c.txt', 'x'); } catch (e) { print('denied', e.denied); }`);
	assert.match(text(r), /denied true/); assert.deepEqual(w.asked, ['Write']);
	await assert.rejects(fsp.access(path.join(w.work, 'c.txt')));
	const p = await world({ mode: 'plan' });
	const r2 = await p.run(`print(await tools.read('a.txt')); try { await tools.read('${path.dirname(p.work)}/../x'); } catch (e) { print('no:', e.message); }`);
	assert.match(text(r2), /alpha/); assert.match(text(r2), /no:/);
	await w.done(); await p.done();
});

test('an older agent says it will update', async () => {
	const w = await world({ old: true });
	const r = await w.run(`try { await tools.read('a.txt'); } catch (e) { print(e.message); }`);
	assert.match(text(r), /Lab PC has an older build agent without run_script/);
	await w.done();
});

test('agent: a folder that is not absolute is refused, and Stop ends a running command', async () => {
	await assert.rejects(scriptOps.prepare({ tool: 'read', args: { path: 'a' }, cwd: 'relative' }), /absolute/);
	const cwd = os.tmpdir(), { t } = await scriptOps.prepare({ tool: 'bash', args: { command: 'sleep 20' }, cwd });
	const p = scriptOps.op({ id: 's1', tool: 'bash', a: { _cwd: cwd }, t });
	setTimeout(() => scriptOps.stop({ id: 's1' }), 200);
	const r = await p; assert.notEqual(r.code, 0);
});
