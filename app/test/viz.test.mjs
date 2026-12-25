// Agent visualizer feed (lib/viz.mjs): paths and kinds from tool calls, one agent's summary, cgroup readings.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { parseSs, nameOf, isLan, isLoop, cmdType, shellRemote, editLines, gitState, pathsOf, kindOf, labelOf, agentFrom, agentFromFile, tailEvents, planFrom, scopeUsage, vizSnapshot } from '../lib/viz.mjs';

const HOME = os.homedir();
test('pathsOf: file tools, folders, shell commands', () => {
	assert.deepEqual(pathsOf('Read', { file_path: '/a/b.txt' }, '/w'), [{ path: '/a/b.txt', op: 'read' }]);
	assert.deepEqual(pathsOf('Edit', { file_path: 'lib/x.mjs' }, '/w/p'), [{ path: '/w/p/lib/x.mjs', op: 'edit' }]);
	assert.deepEqual(pathsOf('Write', { file_path: '~/n.md' }, '/w'), [{ path: HOME + '/n.md', op: 'write' }]);
	assert.deepEqual(pathsOf('Grep', { pattern: 'x' }, '/w/p'), [{ path: '/w/p', op: 'search' }]);
	assert.deepEqual(pathsOf('Glob', { pattern: '/w/p/app/**/*.js' }, '/w'), [{ path: '/w/p/app', op: 'search' }]);
	const sh = pathsOf('Bash', { command: 'cd /w/p && cat app/x.js /w/p/notes.md; rm /tmp/old.txt; ls /usr/bin' }, '/w');
	assert.deepEqual(sh, [{ path: '/w/p', op: 'bash' }, { path: '/w/p/notes.md', op: 'bash' }, { path: '/tmp/old.txt', op: 'write' }]);
	assert.deepEqual(pathsOf('Bash', { command: 'cd sub && make' }, '/w'), [{ path: '/w/sub', op: 'bash' }]);
	assert.deepEqual(pathsOf('Bash', { command: 'echo hi' }, '/w'), []);
	assert.deepEqual(pathsOf('Read', { file_path: 'x\ny' }, '/w'), []);
	assert.deepEqual(pathsOf('Read', null, '/w'), []);
	// other machines, the web, services
	const far = (n, i) => pathsOf(n, i, '/w').map((x) => x.path);
	assert.deepEqual(far('Bash', { command: 'ssh mac-pro-lab.lan "ls ~/Desktop" && scp out.txt ben@winbox0142:/Users/ben/x.txt' }), ['@mac-pro-lab:~/Desktop', '@winbox0142:Users/ben/x.txt']);
	assert.deepEqual(far('Bash', { command: 'vstun exec winbox0132 dir; curl -s https://api.github.com/repos/x/y' }), ['@winbox0132:', '@web:api.github.com/repos']);
	assert.deepEqual(far('Bash', { command: 'curl http://127.0.0.1:3009/x http://x/api/viz; git log --format=%H:%s; echo a:b' }), []);
	assert.deepEqual(far('WebFetch', { url: 'https://docs.anthropic.com/en/api/x' }), ['@web:docs.anthropic.com/en']);
	assert.deepEqual(pathsOf('mcp__claude_ai_Gmail__search_threads', { q: 'x' }, '/w'), [{ path: '@web:mail.google.com/search_threads', op: 'read', remote: 'Gmail' }]);
	assert.deepEqual(pathsOf('Read', { file_path: '/Users/ben/notes.md' }, '/w'), [{ path: '@mac:Users/ben/notes.md', op: 'read', remote: 'mac' }]);
	assert.deepEqual(pathsOf('Read', { file_path: 'rel.txt' }, ''), []);
});
test('cmdType: the family of a shell command', () => {
	const t = (c) => cmdType(c);
	assert.deepEqual(['git status', 'cd /w/p && git log -3', 'FOO=1 BAR="a b" npm test', 'sudo -E systemctl restart x', 'build-progress run -l "unit tests" -- node --test a.mjs', 'env -u HOST PORT=1 node s.mjs', '/usr/bin/python3 -m x', 'rg foo | head', 'sed -i s/a/b/ f', 'curl -s http://x', 'cd a; ./run.sh', '(cd x && make)', '', 'for f in *; do echo; done', 'timeout 30 python3 x.py', '-d foo', 'echo hi'].map(t),
		['git', 'git', 'node', 'system', 'node', 'node', 'python', 'search', 'files', 'net', 'run.sh', 'build', 'shell', 'shell', 'python', 'shell', 'shell']);
});
test('shellRemote: the machine and the paths of ssh, scp, rsync and vstun commands', () => {
	const R = (c) => shellRemote(c).hosts.map((x) => [x.where, ...x.paths.map((q) => q.op + ' ' + q.p)]);
	assert.deepEqual(R('ssh -n -o BatchMode=yes -o ConnectTimeout=6 -F /tmp/cfg -p 2222 ben@mac-pro-lab.lan "cat /Users/ben/notes.md; rm ~/old.txt"'), [['mac-pro-lab.lan', 'read /Users/ben/notes.md', 'write ~/old.txt']]);
	assert.deepEqual(R("ssh root@pve-host.lan 'pct exec 107 -- ls /etc/caddy'"), [['pve-host.lan', 'read /etc/caddy']]);
	assert.deepEqual(R('ssh lab@10.50.1.120'), [['10.50.1.120']]);
	assert.deepEqual(R('rsync -a build/ pod12:/srv/app/ && scp ben@mac.lan:/Users/ben/a.png .'), [['pod12', 'write /srv/app/'], ['mac.lan', 'read /Users/ben/a.png']]);
	assert.deepEqual(R("vstun run winbox0132 'Get-Content C:\\Users\\ben\\log.txt' --timeout 30"), [['winbox0132', 'read C:/Users/ben/log.txt']]);
	assert.deepEqual(R('vstun cat winbox0142 /Users/ben/x.md; vstun put linuxbox-srv100 ./a.txt /tmp/a.txt; vstun ls winbox0142/1 /Users'), [['winbox0142', 'read /Users/ben/x.md', 'search /Users'], ['linuxbox-srv100', 'write /tmp/a.txt']]);
	assert.deepEqual(R('ssh $POD ls; echo ssh host; git push origin main; ssh-keygen -t ed25519'), []);
	assert.equal(shellRemote('cd /w/p && ssh mac.lan "cat /Users/ben/x" ; cat /w/p/local.txt').local, 'cd /w/p ; cat /w/p/local.txt');
	assert.deepEqual(pathsOf('Bash', { command: 'cd /w/p && ssh mac.lan "cat /Users/ben/x" ; cat /w/p/local.txt' }, '/w').map((x) => x.path), ['/w/p', '/w/p/local.txt', '@mac:Users/ben/x']);
});
test('editLines, call length, failed touches', () => {
	assert.equal(editLines('Edit', { old_string: 'a\nb', new_string: 'a\nb\nc\nd' }), 4);
	assert.equal(editLines('Write', { content: 'x\ny\nz' }), 3);
	assert.equal(editLines('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: '1\n2\n3', new_string: '' }] }), 5);
	assert.equal(editLines('Edit', null), 0);
	const a = agentFrom(fakeView([
		{ t: 'assistant', at: 1000, parent: null, blocks: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'a.js', old_string: 'x', new_string: 'x\ny\nz' } }] }, { t: 'tool_result', at: 1400, id: 'e1', isError: true },
		{ t: 'assistant', at: 2000, parent: null, blocks: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'sleep 3' } }] }, { t: 'tool_result', at: 5200, id: 'b1' }
	], { working: false, tasks: [] }));
	assert.deepEqual(a.calls.map((c) => [c.id, c.dur, c.err]), [['b1', 3200, false], ['e1', 400, true]]);
	assert.deepEqual(a.touches.map((t) => [t.path, t.lines, t.err]), [['/w/p/a.js', 3, true]]);
});
test('gitState: the codes and branch of a repository, never waited for', async () => {
	const { execFileSync } = await import('node:child_process');
	const d = mkdtempSync(path.join(os.tmpdir(), 'viz-git-')), g = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
	try {
		g('init', '-q', '-b', 'trunk'); writeFileSync(path.join(d, 'kept.txt'), 'a'); writeFileSync(path.join(d, 'changed.txt'), 'a'); g('add', '.'); g('commit', '-qm', 'x');
		writeFileSync(path.join(d, 'changed.txt'), 'b'); writeFileSync(path.join(d, 'new.txt'), 'n');
		const paths = ['kept.txt', 'changed.txt', 'new.txt'].map((f) => path.join(d, f));
		const first = await gitState(paths, 1_000_000); assert.equal(first.files.size, 0, 'the first answer does not wait for git');
		// the background git run answers the next call (it is inside the 20 s throttle, so these calls start no new git): wait for it, not a fixed time
		let second = await gitState(paths, 1_000_500);
		for (const end = Date.now() + 10_000; !second.files.size && Date.now() < end;) { await new Promise((r) => setTimeout(r, 20)); second = await gitState(paths, 1_000_500); }
		assert.deepEqual([...second.files].sort(), [[paths[1], 'M'], [paths[2], '?']]); assert.equal(second.repos[d], 'trunk');
		assert.equal((await gitState(['/nonexistent/x'], 1_000_600)).files.size, 0);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('parseSs and nameOf: sockets with their far ends, and who that is', () => {
	const text = 'ESTAB 0 0 10.50.1.142:51000 160.79.104.10:443 users:(("claude",pid=11,fd=20))\n\t cubic bytes_sent:10 bytes_acked:900 bytes_received:5000 segs_out:3\n' +
		'ESTAB 0 0 [::ffff:10.50.1.142]:3009 [::ffff:10.50.1.1]:43726 users:(("node",pid=12,fd=9),("node",pid=13,fd=9))\n\t cubic bytes_acked:7 bytes_received:8\n' +
		'ESTAB 0 0 127.0.0.1:8110 127.0.0.1:40000 users:(("python",pid=14,fd=3))\n\t cubic bytes_acked:1 bytes_received:2\n' +
		'ESTAB 0 0 10.50.1.142:700 10.50.1.21:2049\n\t cubic bytes_acked:1 bytes_received:2\n';
	const s = [...parseSs(text).values()];
	assert.deepEqual(s.map((x) => [x.ip, x.port, x.pids, x.tx, x.rx]), [['160.79.104.10', 443, [11], 900, 5000], ['10.50.1.1', 43726, [12, 13], 7, 8], ['127.0.0.1', 40000, [14], 1, 2]], 'a socket nobody owns is left out');
	assert.deepEqual(nameOf('160.79.104.10'), { name: 'Anthropic API', kind: 'known' });
	assert.equal(nameOf('140.82.114.4').name, 'GitHub');
	assert.equal(nameOf('203.0.113.9').kind, 'ip', 'an unknown address is itself until its reverse name arrives');
	assert.equal(isLan('10.50.1.21') && isLan('192.168.1.5') && !isLan('160.79.104.10'), true); assert.equal(isLoop('127.0.0.1') && isLoop('::1') && !isLoop('10.50.0.1'), true);
});
test('kindOf and labelOf', () => {
	const k = (n) => kindOf(n);
	assert.deepEqual(['Read', 'Edit', 'Write', 'Grep', 'Bash', 'WebSearch', 'Agent', 'AskUserQuestion', 'TodoWrite', 'mcp__x__y', 'mcp__build__run_script'].map(k),
		['read', 'edit', 'write', 'search', 'command', 'web', 'agent', 'ask', 'plan', 'other', 'command']);
	assert.equal(labelOf('Bash', { command: 'npm test', description: 'Run tests' }), 'Run tests');
	assert.equal(labelOf('Read', { file_path: '/a/b/c.txt' }), 'c.txt');
	assert.equal(labelOf('WebFetch', { url: 'https://example.com/a/b' }), 'example.com');
	assert.equal(labelOf('mcp__srv__do_thing', {}), 'do_thing');
	assert.equal(labelOf('Grep', null), '');
});
const fakeView = (events, live = null, histSeq = 0) => ({ id: 'abcdef12-0000-0000-0000-000000000000', cwd: '/w/p', account: 'personal', events: events.map((e, i) => ({ seq: i + 1, ...e })), seq: events.length, histSeq, live,
	status() { return { title: 'T', state: live ? 'running' : 'asleep', mark: null, tasks: live ? live.tasks : [], progress: [], since: null, activity: null, model: 'm' }; } });
test('agentFrom: touches, calls, thinking, open calls, subagents', () => {
	const ev = [
		{ t: 'assistant', at: 100, parent: null, blocks: [{ type: 'thinking', text: 'old thought' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.js' } }] },
		{ t: 'tool_result', at: 110, id: 't1', isError: false },
		{ t: 'assistant', at: 200, parent: null, blocks: [{ type: 'thinking', text: 'new thought' }, { type: 'text', text: 'saying' }, { type: 'tool_use', id: 't2', name: 'Agent', input: { description: 'look around' } }] },
		{ t: 'assistant', at: 210, parent: 't2', blocks: [{ type: 'text', text: 'sub says' }, { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'false' } }] },
		{ t: 'tool_result', at: 220, id: 't3', isError: true, parent: 't2' },
		{ t: 'assistant', at: 230, parent: 't2', blocks: [{ type: 'tool_use', id: 't4', name: 'Edit', input: { file_path: '/w/p/b.js' } }] }
	];
	const a = agentFrom(fakeView(ev, { working: true, tasks: [] }));
	assert.equal(a.thinking.text, 'new thought'); assert.equal(a.said.text, 'saying'); assert.equal(a.lastAt, 230);
	assert.equal(a.awake, true); assert.equal(a.working, true);
	assert.deepEqual(a.touches.map((t) => [t.path, t.op, t.open, t.by, t.call]), [['/w/p/b.js', 'edit', true, 't2', 't4'], ['/w/p/a.js', 'read', false, null, 't1']]);
	assert.deepEqual(a.calls.map((c) => [c.id, c.kind, c.open, c.err, c.by]), [['t4', 'edit', true, false, 't2'], ['t3', 'command', false, true, 't2'], ['t2', 'agent', true, false, null], ['t1', 'read', false, false, null]]);
	assert.equal(a.calls[1].cmd, 'shell'); assert.equal(a.calls[3].cmd, undefined);
	assert.deepEqual(a.subagents.map((s) => [s.id, s.desc, s.said]), [['t2', 'look around', 'sub says']]);
	assert.equal(a.subagents[0].background, false);
	const asleep = agentFrom(fakeView(ev));
	assert.equal(asleep.awake, false); assert.equal(asleep.state, 'asleep');
	assert.deepEqual(asleep.subagents, [], 'no running subagents on a chat that is asleep');
	// replayed history (seq <= histSeq) has no time: its `at` is when it was loaded
	const h = agentFrom(fakeView(ev, { working: false, tasks: [] }, 4));
	assert.deepEqual(h.calls.map((c) => c.at), [230, null, null, null]); assert.equal(h.thinking.at, null); assert.equal(h.lastAt, 230);
	assert.deepEqual(h.calls.map((c) => c.open), [true, false, false, false], 'a replayed call without a result is not running'); assert.deepEqual(h.subagents, []);
	// odd shapes do not throw
	const odd = agentFrom(fakeView([{ t: 'assistant' }, { t: 'assistant', blocks: [null, { type: 'tool_use', id: 'x' }, { type: 'tool_use', id: 'y', name: 'Read' }] }, null], { working: false, tasks: [] }));
	assert.deepEqual(odd.calls.map((c) => c.id), ['y']);
	assert.equal(agentFrom(fakeView([])).touches.length, 0);
});
test('planFrom and the plan in an agent: TodoWrite, TaskCreate/TaskUpdate, per author', () => {
	assert.deepEqual(planFrom([{ name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } }, { name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }, { content: 'c', status: 'weird' }] } }]),
		[{ text: 'a', status: 'completed', by: null }, { text: 'b', status: 'completed', by: null }, { text: 'c', status: 'pending', by: null }]);
	const steps = [{ name: 'TaskCreate', input: { subject: 'one' }, result: 'Task #7 created successfully: one' }, { name: 'TaskCreate', input: { subject: 'two' } }, { name: 'TaskCreate', input: { subject: 'sub job' }, by: 's1' },
		{ name: 'TaskUpdate', input: { taskId: '7', status: 'in_progress' } }, { name: 'TaskUpdate', input: { taskId: '2', status: 'deleted' } }, { name: 'TaskUpdate', input: { taskId: '99', status: 'completed' } }, { name: 'TaskUpdate', input: null }, { name: 'TaskCreate', input: { subject: 'failed' }, err: true }, { name: 'TaskUpdate', input: { taskId: '7', subject: 'one!' }, by: 's1' }];
	assert.deepEqual(planFrom(steps), [{ text: 'one!', status: 'in_progress', by: null }, { text: 'sub job', status: 'pending', by: 's1' }]);
	const a = agentFrom(fakeView([
		{ t: 'assistant', parent: null, blocks: [{ type: 'tool_use', id: 'p1', name: 'TaskCreate', input: { subject: 'first' } }] }, { t: 'tool_result', id: 'p1', text: 'Task #1 created successfully: first' },
		{ t: 'assistant', parent: null, blocks: [{ type: 'tool_use', id: 'p2', name: 'TaskCreate', input: { subject: 'second' } }] }, { t: 'tool_result', id: 'p2', text: 'Task #2 created successfully: second' },
		{ t: 'assistant', parent: null, blocks: [{ type: 'tool_use', id: 'p3', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } }, { type: 'tool_use', id: 'p4', name: 'Agent', input: { description: 'dig', prompt: 'Find the bug in x', subagent_type: 'Explore', run_in_background: true } }] },
		{ t: 'tool_result', id: 'p4', text: 'started' }
	], { working: true, tasks: [{ id: 'k', toolUseId: 'p4', type: 'local_agent', description: 'dig', agent: 'Explore', background: true, lastTool: 'Grep', toolUses: 3, since: 5 }] }));
	assert.deepEqual(a.plan, [{ text: 'first', status: 'completed', by: null }, { text: 'second', status: 'pending', by: null }]);
	assert.deepEqual(a.subagents, [{ id: 'p4', desc: 'dig', prompt: 'Find the bug in x', agent: 'Explore', background: true, said: null, lastTool: 'Grep', toolUses: 3, since: 5 }], 'a background subagent stays listed through its task');
});
test('scopeUsage: sums a chat\'s scopes, cpu from two readings', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'viz-cg-'));
	const put = (n, usec, mem) => { mkdirSync(path.join(d, n), { recursive: true }); writeFileSync(path.join(d, n, 'cpu.stat'), `usage_usec ${usec}\nuser_usec 1\n`); writeFileSync(path.join(d, n, 'memory.current'), mem + '\n'); };
	try {
		put('build-chat-abcdef12-m1.scope', 1_000_000, 100); put('build-chat-abcdef12-m2.scope', 0, 50); put('build-chat-99999999-m3.scope', 5, 7); mkdirSync(path.join(d, 'other.scope'));
		const a0 = Date.now(); let u = await scopeUsage(d); const a1 = Date.now();
		assert.equal(u.get('abcdef12').ram, 150); assert.equal(u.get('abcdef12').cpu, null); assert.equal(u.get('99999999').ram, 7); assert.equal(u.size, 2);
		await new Promise((r) => setTimeout(r, 150));
		put('build-chat-abcdef12-m1.scope', 1_075_000, 100); // 75 ms of CPU
		const b0 = Date.now(); u = await scopeUsage(d); const b1 = Date.now();
		// each reading happened somewhere inside its call, so the share lies between these two however slow the machine is (2 ms and 1 % for rounding)
		const c = u.get('abcdef12').cpu, lo = 7500 / (b1 - a0 + 2) - 1, hi = 7500 / (b0 - a1 - 2) + 1;
		assert.ok(c >= lo && c <= hi, `75 ms of CPU is ${lo.toFixed(1)} to ${hi.toFixed(1)} % here, got ${c}`);
		assert.equal(u.get('99999999').cpu, 0);
		assert.equal((await scopeUsage(path.join(d, 'missing'))).size, 0);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('a conversation from its transcript alone: real times, nothing running', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'viz-tr-')), f = path.join(d, 't.jsonl');
	const L = (o) => JSON.stringify(o) + '\n';
	try {
		writeFileSync(f, L({ type: 'api-request', big: 'x'.repeat(2000) }) +
			L({ type: 'assistant', timestamp: '2026-11-18T10:00:00.000Z', message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'tool_use', id: 'a1', name: 'Read', input: { file_path: 'x.js' } }] } }) +
			L({ type: 'user', timestamp: '2026-11-18T10:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 'a1', content: 'ok' }] } }) +
			L({ type: 'assistant', isSidechain: true, timestamp: '2026-11-18T10:00:02.000Z', message: { content: [{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'x' } }] } }) +
			L({ type: 'assistant', timestamp: '2026-11-18T10:00:05.000Z', message: { content: [{ type: 'tool_use', id: 'a2', name: 'Edit', input: { file_path: '/w/p/y.js' } }] } }) + 'not json\n');
		const a = await agentFromFile({ id: 'sid', cwd: '/w/p', title: 'Old chat', account: 'personal', last: 5 }, f);
		assert.deepEqual(a.calls.map((c) => [c.id, c.kind, c.open, c.at]), [['a2', 'edit', false, Date.parse('2026-11-18T10:00:05.000Z')], ['a1', 'read', false, Date.parse('2026-11-18T10:00:00.000Z')]]);
		assert.equal(a.awake, false); assert.equal(a.lastAt, Date.parse('2026-11-18T10:00:05.000Z')); assert.equal(a.thinking.text, 'hm'); assert.equal(a.touches[1].path, '/w/p/x.js');
		assert.equal((await tailEvents(f)).times.get('a1'), Date.parse('2026-11-18T10:00:00.000Z'));
		assert.equal(await agentFromFile({ id: 'q' }, path.join(d, 'none.jsonl')), null);
		// a live view's replayed history takes its times from there
		const v = agentFrom(fakeView([{ t: 'assistant', at: 999, parent: null, blocks: [{ type: 'tool_use', id: 'a1', name: 'Read', input: { file_path: 'x.js' } }] }, { t: 'tool_result', id: 'a1' }], { working: false, tasks: [] }, 2), (await tailEvents(f)).times);
		assert.equal(v.calls[0].at, Date.parse('2026-11-18T10:00:00.000Z')); assert.equal(v.touches[0].at, v.calls[0].at);
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('vizSnapshot: a file that no longer exists leaves the feed', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'viz-rm-')), here = path.join(d, 'here.txt'), gone = path.join(d, 'gone.txt');
	writeFileSync(here, 'x');
	try {
		const v = fakeView([{ t: 'assistant', at: Date.now(), parent: null, blocks: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: here } }, { type: 'tool_use', id: 'r2', name: 'Write', input: { file_path: gone } }, { type: 'tool_use', id: 'r3', name: 'WebFetch', input: { url: 'https://example.com/a' } }] }], { working: false, tasks: [] });
		const s = await vizSnapshot({ views: new Map([['a', v]]) });
		assert.deepEqual(s.agents[0].touches.map((t) => t.path).sort(), ['@web:example.com/a', here, d].sort(), 'the removed file is gone, its folder keeps the touch');
		assert.equal(s.agents[0].touches.find((t) => t.path === d).was, gone); assert.deepEqual(s.removed, [gone]); assert.equal(s.agents[0].calls.length, 3, 'the calls themselves stay');
	} finally { rmSync(d, { recursive: true, force: true }); }
});
test('vizSnapshot: live views, then recent conversations from the list', async () => {
	const now = Date.now(), d = mkdtempSync(path.join(os.tmpdir(), 'viz-sn-')), f = path.join(d, 'r.jsonl');
	writeFileSync(f, JSON.stringify({ type: 'assistant', timestamp: new Date(now - 60_000).toISOString(), message: { content: [{ type: 'tool_use', id: 'z1', name: 'Read', input: { file_path: f } }] } }) + '\n');
	try {
		const awake = fakeView([], { working: false, tasks: [] }), asleepView = { ...fakeView([{ t: 'note', at: now - 1000 }]), id: 'asleep-view' }, broken = { ...fakeView([], { working: false, tasks: [] }), id: 'broken', status() { throw new Error('boom'); } };
		const rows = [{ id: awake.id, last: now, cwd: '/w' }, { id: 'recent', last: now - 60_000, cwd: '/w', title: 'Recent one', account: 'personal' }, { id: 'old', last: now - 9 * 3600_000, cwd: '/w' }, { id: 'nofile', last: now - 5000, cwd: '/w' }];
		const chat = { views: new Map([['a', awake], ['s', asleepView], ['b', broken]]), list: async () => rows, pathFor: (id) => id === 'recent' ? f : path.join(d, id + '.jsonl') };
		const s = await vizSnapshot(chat);
		assert.deepEqual(s.agents.map((a) => [a.id, a.awake]), [[awake.id, true], ['recent', false]]);
		assert.equal(s.agents[1].title, 'Recent one'); assert.equal(s.agents[1].calls[0].at, Date.parse(new Date(now - 60_000).toISOString())); assert.equal(s.agents[1].cpu, null);
		assert.equal(s.host, null); assert.ok(s.cores > 0); assert.ok(s.recentMs > 0);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('netOf: what a call reaches over the network, with a clean link', async () => {
	const { netOf, cleanUrl, siteName, pageOfRemote } = await import('../lib/viz.mjs');
	const row = (n, i) => netOf(n, i).map((x) => [x.site, x.url || '', x.what]);
	assert.deepEqual(row('WebFetch', { url: 'https://docs.anthropic.com/en/api?x=1&token=abc' }), [['docs.anthropic.com', 'https://docs.anthropic.com/en/api?x=1&token=%E2%80%A6', 'fetched the page']]);
	assert.deepEqual(row('WebSearch', { query: 'safari css' }), [['Web search', 'https://duckduckgo.com/?q=safari%20css', 'searched: safari css']]);
	assert.deepEqual(row('Bash', { command: 'curl -s https://user:pw@api.github.com/repos/a/b | jq . && git push origin HEAD' }), [['GitHub', 'https://api.github.com/repos/a/b', 'curl: requested by a command'], [null, '', 'git push']]);
	assert.deepEqual(netOf('Bash', { command: 'gh pr view 12 --json title' }), [{ host: 'github.com', site: 'GitHub', what: 'gh pr view #12', git: true, ref: 'pull/12' }]);
	assert.deepEqual(row('Bash', { command: 'git fetch -q . && git push -q . HEAD:master' }), [], 'a push to this folder is not the network');
	assert.deepEqual(row('Bash', { command: 'npm install playwright @scope/pkg@1.2 --save-dev' }).map((x) => x[1]), ['https://www.npmjs.com/package/playwright', 'https://www.npmjs.com/package/@scope/pkg']);
	assert.deepEqual(row('Bash', { command: 'pip install requests==2.31' }), [['PyPI', 'https://pypi.org/project/requests/', 'pip: requests==2.31']]);
	assert.deepEqual(row('Bash', { command: 'ssh mac-air-lab.lan ls; curl http://127.0.0.1:3971/api http://x/y' }), [['mac-air-lab.lan', '', 'ran on mac-air-lab.lan']], 'loopback and made-up hosts are left out');
	assert.deepEqual(row('Bash', { command: "node -e 'fetch(\"https://evil.example/a\")'" }), [], 'a URL in a script is not a call the command made');
	assert.deepEqual(row('Bash', { command: "cat > t.mjs <<'EOF'\nconst u = 'https://example.com/x';\ncurl https://example.net/y\nEOF" }).map((x) => x[1]), [], 'nor anything inside a heredoc');
	assert.deepEqual(row('Bash', { command: "node -e 't(\"curl -s https://quoted.example.com/a\")'; timeout 20 curl -sS 'https://example.org/real?a=1' -o /tmp/x" }).map((x) => x[1]), ['https://example.org/real?a=1'], 'a client named inside quotes is not a client');
	assert.deepEqual(row('mcp__claude_ai_Gmail__search_threads', { q: 'x' }), [['mail.google.com', 'https://mail.google.com/', 'search threads']]);
	assert.deepEqual(row('Read', { file_path: '/x' }), []);
	assert.equal(netOf('Bash', { command: 'curl ' + [...Array(9)].map((_, k) => `https://a${k}.example.com/`).join(' ') }).length, 4);
	assert.equal(cleanUrl('javascript:alert(1)'), null); assert.equal(cleanUrl('file:///etc/passwd'), null); assert.equal(cleanUrl('https://$HOST/x'), null);
	assert.equal(cleanUrl('https://a:b@example.com/p?api_key=123&q=ok'), 'https://example.com/p?api_key=%E2%80%A6&q=ok');
	assert.equal(siteName('www.github.com'), 'GitHub'); assert.equal(siteName('api.anthropic.com'), 'Anthropic API'); assert.equal(siteName('Example.COM:443'), 'example.com');
	assert.equal(pageOfRemote('git@github.com:someone/build.git'), 'https://github.com/someone/build'); assert.equal(pageOfRemote('https://tok@github.com/a/b.git\n'), 'https://github.com/a/b'); assert.equal(pageOfRemote('/local/path'), null);
});

test('netOf after the review: per simple command, secrets in links, an odd remote never throws', async () => {
	const { netOf, cleanUrl, pageOfRemote, fillGit } = await import('../lib/viz.mjs');
	const urls = (cmd) => netOf('Bash', { command: cmd }).map((x) => x.url || x.what);
	assert.deepEqual(urls('git commit -m "fix npm install step; then git push"'), [], 'words inside a quoted message are not commands');
	assert.deepEqual(urls('npx playwright test'), []); assert.deepEqual(urls('npm view react versions'), []);
	assert.deepEqual(urls('pip install -r requirements.txt'), []); assert.deepEqual(urls('pip install -e . "requests[socks]>=2"'), ['https://pypi.org/project/requests/']);
	assert.deepEqual(urls('git clone https://github.com/a/b'), ['https://github.com/a/b'], 'the clone URL, not the folder\'s remote too');
	assert.deepEqual(netOf('Bash', { command: 'cd /other/repo && git push' }).map((x) => x.dir), ['/other/repo']);
	assert.deepEqual(netOf('Bash', { command: 'git -C /o/r push origin main' }).map((x) => x.dir), ['/o/r']);
	assert.deepEqual(netOf('Bash', { command: 'cd sub && git push' }).map((x) => x.nodir), [true]);
	assert.deepEqual(urls('gh pr view 12 -R other/repo'), ['https://github.com/other/repo/pull/12']);
	assert.deepEqual(urls("cat <<< 'x'; curl https://example.org/a"), ['https://example.org/a'], 'a here-string is not a heredoc');
	assert.equal(netOf('WebFetch', { url: 5 }).length, 0);
	assert.equal(cleanUrl('https://example.com/cb#access_token=SECRET'), 'https://example.com/cb');
	assert.equal(cleanUrl('https://api.telegram.org/bot123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/sendMessage'), 'https://api.telegram.org/%E2%80%A6/sendMessage');
	assert.equal(cleanUrl('https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX'), 'https://hooks.slack.com/services/%E2%80%A6'); // secret-scan:fake
	assert.equal(cleanUrl('https://x.example.com/a?code=1&jwt=2&pwd=3&private_key=4&author=me&design=flat'), 'https://x.example.com/a?code=%E2%80%A6&jwt=%E2%80%A6&pwd=%E2%80%A6&private_key=%E2%80%A6&author=me&design=flat');
	assert.equal(cleanUrl('https://github.com/a/b/commit/0123456789abcdef0123456789abcdef01234567'), 'https://github.com/a/b/commit/0123456789abcdef0123456789abcdef01234567', 'a commit id is not a secret');
	const long = cleanUrl('https://example.com/p?q=' + 'a'.repeat(900)); assert.equal(long, 'https://example.com/p');
	assert.equal(pageOfRemote('ssh://git@host.example.com:2222/a/b.git'), 'https://host.example.com/a/b');
	const g = { git: true, what: 'git push', host: null, site: null };
	assert.equal(fillGit(g, '/w', 0, () => 'https://1.2.3.999/x/y').url, undefined); assert.equal(fillGit(g, '/w', 0, () => 'https://h.example.com:99999/a/b').site, 'git remote');
	assert.equal(fillGit({ ...g, ref: 'pull/3', host: 'github.com' }, '/w', 0, () => 'https://github.com/a/b').url, 'https://github.com/a/b/pull/3');
	assert.equal(fillGit({ ...g, ref: 'pull/3' }, '/w', 0, () => 'https://gitlab.example.com/a/b').url, 'https://gitlab.example.com/a/b');
	assert.equal(fillGit({ ...g, dir: '/other' }, '/w', 0, (d) => (d === '/other' ? 'https://github.com/o/r' : null)).url, 'https://github.com/o/r');
	assert.equal(fillGit({ ...g, nodir: true }, '/w', 0, () => 'https://github.com/a/b').url, undefined);
});

test('NetLedger: every network call counted once, per site, kept on disk; any claude.ai connector is a site', async () => {
	const { NetLedger, netOf } = await import('../lib/viz.mjs');
	const os = await import('node:os'), fsp = (await import('node:fs')).promises, pth = await import('node:path');
	assert.deepEqual(netOf('mcp__claude_ai_Atlassian__searchConfluenceUsingCql', { cql: 'x' }).map((x) => [x.site, x.url || '', x.what]), [['Atlassian', '', 'searchConfluenceUsingCql']]);
	assert.deepEqual(netOf('mcp__claude_ai_Microsoft_365__outlook_email_search', {}).map((x) => [x.site, x.url]), [['office.com', 'https://www.office.com/']]);
	assert.deepEqual(netOf('mcp__apple-notes__list_notes', {}), [], 'a local MCP server is not the network');
	const dir = await fsp.mkdtemp(pth.join(os.tmpdir(), 'vizled-')), file = pth.join(dir, 'viz-net.json');
	try {
		const call = (id, at, url, extra = {}) => ({ id, at, open: false, err: false, net: [{ host: new URL(url).host, site: new URL(url).host, url, what: 'fetched the page' }], ...extra });
		const a = { id: 'chat1', title: 'Look things up', calls: [call('c1', 1000, 'https://example.org/a'), call('c2', 2000, 'https://example.org/a'), call('c3', 3000, 'https://example.org/b', { err: true }), call('c4', 4000, 'https://example.org/c', { open: true }), call('c5', null, 'https://example.org/d'), { id: 'c6', at: 5000, open: false }] };
		const L = new NetLedger(file); await L.load(); L.add([a]); L.add([a]);
		const s1 = L.out()[0];
		assert.deepEqual([s1.site, s1.n, s1.fails, s1.first, s1.last], ['example.org', 3, 1, 1000, 3000], 'finished, timed calls only, once each');
		assert.deepEqual(s1.links.map((l) => [l.url, l.n, Boolean(l.err)]), [['https://example.org/b', 1, true], ['https://example.org/a', 2, false]]);
		assert.deepEqual(s1.chats.map((c) => [c.id, c.n, c.title]), [['chat1', 3, 'Look things up']]);
		a.calls[3].open = false; L.add([a]); assert.equal(L.out()[0].n, 4, 'counted when it finishes');
		await L.save(1e12); const L2 = new NetLedger(file); await L2.load(); L2.add([a]);
		assert.equal(L2.out()[0].n, 4, 'after a restart nothing is counted twice'); assert.equal((await fsp.stat(file)).mode & 0o777, 0o600);
		const g = { id: 'chat2', title: 'Push', calls: [{ id: 'g1', at: 9000, open: false, net: [{ host: null, site: null, what: 'git push', git: true }] }] };
		L2.add([g]); assert.equal(L2.out().some((s) => s.site === 'git remote'), false, 'a remote still being looked up waits one round'); L2.add([g]); assert.equal(L2.out().find((s) => s.site === 'git remote').n, 1);
		const b = { id: 'chat3', title: 'Newest first', calls: [call('n3', 9300, 'https://order.example.com/a'), call('n2', 9200, 'https://order.example.com/b'), call('n1', 9100, 'https://order.example.com/a', { err: true })] };
		const L4 = new NetLedger(pth.join(dir, 'o.json')); L4.loaded = true; L4.add([b]); const so = L4.out()[0];
		assert.deepEqual(so.links.map((l) => [l.url.slice(-1), l.at, l.n, Boolean(l.err)]), [['a', 9300, 2, false], ['b', 9200, 1, false]], 'the feed is newest first: the latest call still wins');
		assert.equal(so.chats[0].at, 9300);
		await fsp.writeFile(file, '{"sites":{"x.example.com":{"n":2,"links":[{"url":"javascript:alert(1)"},{"url":"https://x.example.com/ok"}]}}}'); const L3 = new NetLedger(file); await L3.load();
		assert.deepEqual(L3.out()[0].links.map((l) => l.url), ['https://x.example.com/ok'], 'only clean http(s) links are read back');
		await fsp.writeFile(file, '{"sites":{"y.example.com":{"n":1,"chats":[null,{"id":5},{"id":"ok"}]}},"seen":{}}'); const L5 = new NetLedger(file); await L5.load(); L5.add([b]); assert.deepEqual(L5.sites.get('y.example.com').chats.map((c) => c.id), ['ok'], 'odd entries in the file are dropped');
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});
