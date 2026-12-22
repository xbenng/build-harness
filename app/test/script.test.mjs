// run_script (lib/script.mjs) against a stand-in session: tools, permission modes, sandbox, limits, side file.
// node app/test/script.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
// A fast clock and a short minimum limit, so the timeout cases take tenths of a second (read when the module loads).
process.env.SCRIPT_TICK_MS = '50'; process.env.SCRIPT_MIN_TIMEOUT_S = '0.2';
const { runScript, scriptSteps, decide } = await import('../lib/script.mjs');

const dir = mkdtempSync(path.join(os.tmpdir(), 'rs-test-'));
const data = path.join(dir, 'data'); const work = path.join(dir, 'work');
mkdirSync(work, { recursive: true });
writeFileSync(path.join(work, 'a.txt'), 'alpha\nbeta\ngamma\n'); writeFileSync(path.join(work, 'b.md'), 'beta again\n');

function fakeLive(mode = 'bypassPermissions', approve = 'allow') {
	const events = [], asked = [];
	return { events, asked, mode, env: process.env, dangerReasons: new Map(), lastActivity: 0,
		view: { id: 'sess1', cwd: work, emit: (e) => events.push(e) }, mgr: { dataDir: data },
		canUseTool: async (name, input) => { asked.push(name); return approve === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'no' }; } };
}
const run = (live, code, extra = {}, more = {}) => runScript(live, { code, ...more }, { _meta: { 'claudecode/toolUseId': extra.id || 'toolu_test' }, signal: extra.signal });
const text = (r) => r.content[0].text;
let n = 0; const ok = (name) => { n++; console.log('ok', name); };

// The blocks bound by time limits start first and run alongside the rest (all are awaited at the end). None of them
// leaves a file in the work folder (the started1 marker goes in its parent), so the other blocks' globs are not disturbed.
const slow = [];
slow.push((async () => { // errors, time limit, Stop
	const live = fakeLive();
	const e = await run(live, `print('before'); throw new Error('boom')`, { id: 't6' });
	assert.equal(e.isError, true); assert.match(text(e), /Script error: Error: boom[\s\S]*before/);
	const t = await run(live, `while (true) {}`, { id: 't7' }, { timeout_s: 0.3 });
	assert.equal(t.isError, true); assert.match(text(t), /Timed out after 0\.3 s/);
	const ac = new AbortController(); setTimeout(() => ac.abort(), 150);
	const s = await run(live, `await tools.bash('sleep 30')`, { id: 't8', signal: ac.signal });
	assert.match(text(s), /Stopped/);
	ok('errors, timeout, stop');
})());
slow.push((async () => { // nothing outlives the script: a timeout, and a call the script never awaited
	const live = fakeLive();
	const t = await run(live, `await tools.bash('echo s > ${dir}/started1; sleep 1.2; echo late > late1.txt')`, { id: 't15' }, { timeout_s: 0.5 });
	assert.match(text(t), /Timed out after 0\.5 s/);
	await run(live, `tools.bash('sleep 0.6; echo late > late2.txt'); return 1`, { id: 't16' });
	const ac = new AbortController(); ac.abort();
	const pre = await run(live, `await tools.write('pre.txt', 'x')`, { id: 't17', signal: ac.signal });
	assert.match(text(pre), /Stopped/);
	await new Promise((r) => setTimeout(r, 1300)); // past both sleeps (late1 would land ~0.7 s from now, late2 ~0.6 s)
	for (const f of ['late1.txt', 'late2.txt', 'pre.txt']) assert.equal(existsSync(path.join(work, f)), false, f);
	assert.ok(existsSync(path.join(dir, 'started1')), 'the timed-out command had started'); // else the check above proves nothing
	ok('nothing outlives the script');
})());
slow.push((async () => { // a card still up when the script ends is withdrawn
	const live = fakeLive('default'); let cancelled = false;
	live.canUseTool = (name, input, opts) => new Promise((resolve) => opts.signal.addEventListener('abort', () => { cancelled = true; resolve({ behavior: 'deny', message: 'cancelled' }); }));
	live.pending = { size: 0 }; // not counted as waiting, so the limit applies
	const r = await run(live, `await tools.bash('true')`, { id: 't18' }, { timeout_s: 1 }); // 1 s: under load the child may take a while to ask for its card
	assert.match(text(r), /Timed out/); assert.equal(cancelled, true);
	ok('card withdrawn');
})());

{ // every tool, only printed output comes back
	const live = fakeLive();
	const r = await run(live, `
		const files = await tools.glob('*');
		const hits = await tools.grep('beta');
		const a = await tools.read('a.txt', { offset: 2, limit: 1 });
		await tools.write('c.txt', 'one two two');
		const e = await tools.edit('c.txt', 'two', 'three', { all: true });
		const b = await tools.bash('echo hi; echo err >&2; exit 3');
		print(files.sort().join(','), hits.length, a, e.replaced, b.code, b.stdout.trim(), b.stderr.trim());
		return { done: true };`);
	assert.equal(r.isError, undefined, text(r));
	assert.match(text(r), /^a\.txt,b\.md 2 beta 2 3 hi err/);
	assert.match(text(r), /\[returned\] \{\n  "done": true\n\}/);
	assert.match(text(r), /\(6 tool calls, /);
	assert.equal(readFileSync(path.join(work, 'c.txt'), 'utf8'), 'one three three');
	assert.deepEqual(live.asked, []);
	const uses = live.events.filter((e) => e.t === 'assistant').map((e) => e.blocks[0].name);
	assert.deepEqual(uses, ['Glob', 'Grep', 'Read', 'Write', 'Edit', 'Bash']);
	assert.ok(live.events.every((e) => e.parent === 'toolu_test'));
	assert.equal(scriptSteps(data, 'sess1', 'toolu_test').length, 12);
	ok('tools + side file');
}
{ // plan mode: reads run, effects are refused with .denied
	const live = fakeLive('plan');
	const r = await run(live, `print(await tools.read('a.txt')); try { await tools.bash('touch nope'); } catch (e) { print('denied', e.denied, e.message); }`, { id: 't2' });
	assert.match(text(r), /alpha[\s\S]*denied true bash: not allowed in plan mode/);
	assert.deepEqual(live.asked, []);
	ok('plan mode');
}
{ // default mode asks for effects, not reads; a Deny throws inside the script
	const live = fakeLive('default', 'deny');
	const r = await run(live, `await tools.read('a.txt'); try { await tools.write('d.txt', 'x'); } catch (e) { print(e.denied, e.message); }`, { id: 't3' });
	assert.deepEqual(live.asked, ['Write']);
	assert.match(text(r), /true write: the user tapped Deny/);
	assert.ok(live.events.some((e) => e.t === 'tool_result' && e.isError));
	ok('default mode asks');
}
{ // acceptEdits: edits through, commands asked
	const live = fakeLive('acceptEdits');
	await run(live, `await tools.write('e.txt', 'x'); await tools.bash('true');`, { id: 't4' });
	assert.deepEqual(live.asked, ['Bash']);
	ok('acceptEdits');
}
{ // the sandbox: no fs, child_process or network of its own
	const live = fakeLive();
	const r = await run(live, `
		const fs = await import('node:fs'); const cp = await import('node:child_process');
		const t = (f) => { try { f(); return 'ALLOWED'; } catch (e) { return e.code || e.message; } };
		print(t(() => fs.readFileSync('/etc/hostname')), t(() => cp.execSync('true')), t(() => fs.writeFileSync('/tmp/rs-escape', 'x')));
		const real = (await import('node:process')).default;
		print(typeof process, typeof real.env.HOME, t(() => real.kill(real.ppid, 0)), t(() => real.exit(0)));`, { id: 't5' });
	assert.match(text(r), /ERR_ACCESS_DENIED ERR_ACCESS_DENIED ERR_ACCESS_DENIED\nundefined undefined process\.kill is not available in a script process\.exit is not available in a script/);
	ok('sandbox');
}
{ // output is capped
	const live = fakeLive();
	const r = await run(live, `print('x'.repeat(50000))`, { id: 't9' });
	assert.ok(text(r).length < 21000); assert.match(text(r), /more characters/);
	ok('output cap');
}
{ // MCP tools go through the CLI's mcp_call with check_permissions, and only when the CLI can check
	const live = fakeLive(); const sent = [];
	live.q = { initializationResult: async () => ({ capabilities: ['mcp_call_check_permissions_v1'] }), request: async (req) => {
		sent.push(req);
		if (req.tool === 'mcp__x__structured') return { response: { content: [{ type: 'text', text: '{}' }], structuredContent: { n: 3 } } };
		if (req.tool === 'mcp__x__broken') return { response: { isError: true, content: [{ type: 'text', text: 'server said no' }] } };
		if (req.tool === 'mcp__x__refused') throw new Error('The tool did not run: denied by a permission rule');
		return { response: { content: [{ type: 'text', text: 'hi ' + req.arguments.who }, { type: 'image', mimeType: 'image/png', data: 'AA' }] } };
	} };
	const r = await run(live, `
		print(await tools.mcp('mcp__x__hello', { who: 'ben' }));
		print((await tools.mcp('mcp__x__structured')).n);
		for (const t of ['mcp__x__broken', 'mcp__x__refused', 'mcp__build__run_script', 'Bash']) { try { await tools.mcp(t); } catch (e) { print(t, e.denied, e.message); } }`, { id: 't10' });
	assert.match(text(r), /^hi ben\n\[image image\/png\]\n3\n/);
	assert.match(text(r), /mcp__x__broken false mcp: server said no/);
	assert.match(text(r), /mcp__x__refused true mcp: The tool did not run/);
	assert.match(text(r), /mcp__build__run_script false mcp: a script cannot call run_script/);
	assert.match(text(r), /Bash false mcp: "Bash" is not an MCP tool name/);
	assert.equal(sent.length, 4); assert.ok(sent.every((x) => x.subtype === 'mcp_call' && x.check_permissions === true && x.result_not_for_model === true));
	assert.deepEqual(live.asked, []); // the CLI asks, not run_script
	assert.deepEqual(live.events.filter((e) => e.t === 'assistant').map((e) => e.blocks[0].name), ['mcp__x__hello', 'mcp__x__structured', 'mcp__x__broken', 'mcp__x__refused']);
	const old = fakeLive(); old.q = { initializationResult: async () => ({ capabilities: [] }), request: async () => { throw new Error('must not be called'); } };
	const o = await run(old, `try { await tools.mcp('mcp__x__hello'); } catch (e) { print(e.message); }`, { id: 't11' });
	assert.match(text(o), /cannot check MCP calls/);
	ok('mcp relay');
}
{ // outside the session's folder: only skip-permissions goes unasked, reads included
	assert.equal(decide('bypassPermissions', 'edit', null, true), 'allow');
	assert.equal(decide('acceptEdits', 'edit', null, true), 'ask');
	assert.equal(decide('acceptEdits', 'edit', null, false), 'allow');
	assert.equal(decide('plan', null, null, true), 'ask');
	assert.equal(decide('dontAsk', null, null, true), 'deny');
	assert.equal(decide('auto', 'run', null, false), 'allow'); // issue #96: the classifier judged the whole script
	assert.equal(decide('auto', 'edit', null, true), 'allow');
	assert.equal(decide('auto', 'run', { reason: 'x' }, false), 'ask'); // the danger list still pauses
	assert.equal(decide('bypassPermissions', null, { reason: 'x' }, false), 'ask');
	writeFileSync(path.join(dir, 'secret.txt'), 'outside');
	const live = fakeLive('acceptEdits', 'deny');
	const r = await run(live, `
		for (const f of [() => tools.write('../out.txt', 'x'), () => tools.read('../secret.txt'), () => tools.glob('../*'), () => tools.grep('x', { path: '..' }), () => tools.read('sub/../../secret.txt')]) { try { await f(); print('RAN'); } catch (e) { print(e.denied); } }
		print((await tools.glob('**/*.txt')).length > 0, (await tools.read('./a.txt')).length);`, { id: 't12' });
	assert.match(text(r), /^true\ntrue\ntrue\ntrue\ntrue\ntrue 17/);
	assert.deepEqual(live.asked, ['Write', 'Read', 'Glob', 'Grep', 'Read']);
	assert.equal(existsSync(path.join(dir, 'out.txt')), false);
	// symlinks out of the folder, and globs whose reach is not in their prefix
	mkdirSync(path.join(dir, 'out')); writeFileSync(path.join(dir, 'out', 'secret.txt'), 'SECRET'); mkdirSync(path.join(work, 'sub'));
	symlinkSync('../out', path.join(work, 'link')); symlinkSync('../out/secret.txt', path.join(work, 'flink'));
	for (const mode of ['default', 'plan', 'acceptEdits']) {
		const l = fakeLive(mode, 'deny');
		const x = await run(l, `
			for (const f of [() => tools.read('link/secret.txt'), () => tools.read('flink'), () => tools.grep('SECRET', { path: 'link' }), () => tools.glob('link/*'),
				() => tools.glob('sub/*/../../../out/*'), () => tools.glob('*/../../out/*'), () => tools.glob('{../out,sub}/*'), () => tools.glob('{/etc/host,x}*')]) { try { await f(); print('RAN'); } catch (e) { print(e.denied); } }
			print(JSON.stringify(await tools.glob('*/secret.txt')));`, { id: 'sym-' + mode });
		assert.match(text(x), /^(true\n){8}\[\]/, mode + ': ' + text(x));
		assert.equal(l.asked.length, 8, mode);
	}
	const ae = fakeLive('acceptEdits', 'deny');
	await run(ae, `try { await tools.write('link/w.txt', 'x') } catch {} try { await tools.write('link/new/deep/w.txt', 'x') } catch {} await tools.write('sub/new/ok.txt', 'x');`, { id: 'sym-w' });
	assert.deepEqual(ae.asked, ['Write', 'Write']); assert.equal(existsSync(path.join(dir, 'out', 'w.txt')), false); assert.equal(existsSync(path.join(work, 'sub/new/ok.txt')), true);
	rmSync(path.join(work, 'link')); rmSync(path.join(work, 'flink'));
	const free = fakeLive('bypassPermissions');
	assert.match(text(await run(free, `print(await tools.read('../secret.txt'))`, { id: 't13' })), /^outside/);
	assert.deepEqual(free.asked, []);
	ok('outside the folder');
}
{ // a FIFO is refused instead of parking a thread; a glob stops at its walk limit
	execFileSync('mkfifo', [path.join(work, 'pipe')]);
	const live = fakeLive();
	const r = await run(live, `try { await tools.read('pipe'); } catch (e) { print(e.message); }`, { id: 't14' }, { timeout_s: 5 });
	assert.match(text(r), /is not a regular file/);
	rmSync(path.join(work, 'pipe'));
	ok('special files');
}
{ // a run cut short returns what it printed; a secret-form file is refused; inner reads log a byte count; the side file is private (architecture review, 2026-11-25)
	const l1 = fakeLive();
	const r1 = await run(l1, `print('first'); print('second'); await tools.bash('sleep 5');`, { id: 'p1' }, { timeout_s: 0.5 });
	assert.match(text(r1), /Timed out/); assert.match(text(r1), /first\nsecond/);
	writeFileSync(path.join(work, 'sec.txt'), 'TOPSECRETVALUE');
	const l2 = fakeLive(); l2.mgr.isSecretFile = (p) => p === path.join(work, 'sec.txt');
	const r2 = await run(l2, `for (const f of [() => tools.read('sec.txt'), () => tools.grep('TOP', { path: 'sec.txt' })]) { try { await f(); print('RAN'); } catch (e) { print(e.denied, /secret form/.test(e.message)); } } print((await tools.read('a.txt')).length);`, { id: 'p2' });
	assert.match(text(r2), /^true true\ntrue true\n17/); assert.doesNotMatch(text(r2), /TOPSECRET/);
	// the real isSecretFile is async (engine review): an unrelated file must still be read, the secret still refused
	const l3 = fakeLive(); l3.mgr.isSecretFile = async (p) => p === path.join(work, 'sec.txt');
	const r3 = await run(l3, `try { await tools.read('sec.txt'); print('RAN'); } catch (e) { print(e.denied); } print((await tools.read('a.txt')).length);`, { id: 'p3' });
	assert.match(text(r3), /^true\n17/); assert.doesNotMatch(text(r3), /TOPSECRET/);
	const side = readFileSync(path.join(data, 'scripts', 'sess1', 'p2.jsonl'), 'utf8');
	assert.doesNotMatch(side, /alpha|TOPSECRET/); assert.match(side, /17 bytes read/);
	assert.equal(statSync(path.join(data, 'scripts', 'sess1', 'p2.jsonl')).mode & 0o077, 0);
	rmSync(path.join(work, 'sec.txt'));
	ok('partial output, secret files, private side file');
}
await Promise.all(slow);
rmSync(dir, { recursive: true, force: true });
console.log(`${n} passed`);
