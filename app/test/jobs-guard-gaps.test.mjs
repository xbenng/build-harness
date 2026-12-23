// The gaps around the untrusted-input guard found by the delta audit of 2026-12-23 (private issue #39): DJOB-2 (a guarded run's transcripts must
// not become ordinary chats that resume with every tool), DJOB-3 (a trusted job's allowed_tools and caps that are not applied must be said so, and
// the Guard row shows only what applies), DJOB-5 (every tool that makes the guard meaningless is warned about; writes into the jobs folder, build's
// state, Claude's settings and home dot-entries are refused outright). Claude is a stand-in throughout; the CLI flags were checked by hand (see the doc).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import os from 'node:os';
import { checkJob, BuiltinJobs } from '../lib/jobs-builtin.mjs';
import { runClaudeJob, jobWarnings, riskyTools, guardDenies, inputFiles, finishRun, openLog } from '../lib/job-exec.mjs';
import { markJobChat, pruneJobChats, catchUpJobChats } from '../lib/job-chats.mjs';
import { ChatManager } from '../lib/chat.mjs';
import { askChat } from '../lib/askchat.mjs';
import { execJob } from '../tools/build-job.mjs';

const claudeJob = (extra = {}) => ({ type: 'claude', prompt: 'Do the thing.', ...extra });
const sink = () => { const s = new PassThrough(); let text = ''; s.on('data', (b) => (text += b)); return { log: s, text: () => text }; };
function fakeClaude(replies) {
	const calls = [];
	const fn = async (args, opts) => { calls.push({ args, opts }); const r = replies[calls.length - 1] || { subtype: 'success', result: 'ok', total_cost_usd: 0, num_turns: 1 }; return { code: r.is_error ? 1 : 0, stdout: JSON.stringify({ type: 'result', is_error: false, ...r }), stderr: '' }; };
	fn.calls = calls;
	return fn;
}
const arg = (args, flag) => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'jobs-guard-gaps-test-'));
const fakeChat = () => { const sessions = {}, c = { sessions, pings: 0, listCache: 1, listing: null, pingFeed() { c.pings++; }, store: { session: (id) => sessions[id], data: { sessions }, saveSoon() {}, upsertSession(id, p) { sessions[id] = Object.assign(sessions[id] || { createdAt: 1 }, p); return sessions[id]; } } }; return c; };
const SID = '11111111-2222-4333-8444-555555555555', W = ['personal', 'work'];
const found = async () => '/some/transcript.jsonl';
const two = (extra = {}) => checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Read'], input_command: 'echo hi', fields: { a: 'string' }, ...extra }));

/* ----- DJOB-2 ----- */

test('DJOB-2: pass 1 keeps no transcript, and a record from before the acting pass links no session', async () => {
	const d = tmp();
	try {
		const fails = [
			[{ subtype: 'error_during_execution', is_error: true, result: 'quoted input' }], // pass 1 fails
			[{ subtype: 'success', structured_output: { items: ['x', 3] }, num_turns: 1 }], // every item dropped
			[{ subtype: 'success', structured_output: { items: [] }, num_turns: 1 }], // nothing to act on
		];
		for (const replies of fails) {
			const c = fakeClaude(replies);
			const r = await runClaudeJob({ name: 'm', job: two(), cwd: d, log: sink().log, run: {}, claude: c, env: { PATH: process.env.PATH } });
			assert.equal(c.calls.length, 1); const a1 = c.calls[0].args;
			assert.ok(a1.includes('--no-session-persistence')); assert.equal(arg(a1, '--session-id'), undefined);
			assert.equal(r.session, undefined, 'no chat to open for a run whose acting pass never ran'); assert.equal(r.extract?.session, undefined); assert.equal(r.guarded, true);
		}
		// the record: guarded, with item counts only
		const c = fakeClaude([{ subtype: 'success', structured_output: { items: [{ a: 'y' }] }, num_turns: 1 }, { subtype: 'error_max_turns', is_error: true, num_turns: 31 }]);
		const r = await runClaudeJob({ name: 'm', job: two(), cwd: d, log: sink().log, run: {}, claude: c, env: { PATH: process.env.PATH } });
		assert.equal(r.ok, false); assert.equal(r.session, arg(c.calls[1].args, '--session-id'));
		const o = await openLog(path.join(d, 'state'), 'm', '20261223-000000');
		const out = await finishRun({ ...o, id: '20261223-000000', trigger: 'manual', start: Date.now(), end: Date.now(), rec: r });
		assert.equal(out.guarded, true); assert.deepEqual(out.extract, { items: 1 }); assert.equal(out.session_id, r.session);
		// a trusted job's record says nothing about a guard
		const t = await runClaudeJob({ name: 't', job: checkJob('t', claudeJob()), cwd: d, log: sink().log, run: {}, claude: fakeClaude([]), env: {} });
		assert.equal(t.guarded, undefined);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('DJOB-2: markJobChat marks a guarded run on every outcome: dontAsk, guarded; archived only when ok; idempotent', async () => {
	const chat = fakeChat();
	assert.equal(await markJobChat(chat, W, { session: SID, account: 'work', cwd: '/w', job: 'mail', at: 5, ok: false, guarded: true }, { find: found }), true);
	assert.deepEqual(chat.sessions[SID], { createdAt: 1, origin: 'job', guarded: true, mode: 'dontAsk', account: 'work', cwd: '/w', jobName: 'mail', lastUserAt: 5 }); // a failed one stays in the main list
	assert.equal(await markJobChat(chat, W, { session: SID, account: 'work', ok: false, guarded: true }, { find: found }), false);
	// our own earlier mark can be completed (an ok mark after it), never a chat of his
	assert.equal(await markJobChat(chat, W, { session: SID, account: 'work', job: 'mail', guarded: true }, { find: found }), true);
	assert.equal(chat.sessions[SID].archived, true); assert.equal(chat.sessions[SID].guarded, true);
	const his = '22222222-2222-4333-8444-555555555555'; chat.sessions[his] = { origin: 'job', title: 'renamed' };
	assert.equal(await markJobChat(chat, W, { session: his, account: 'work', guarded: true }, { find: found }), true); // locked, not archived over his title
	assert.deepEqual(chat.sessions[his], { origin: 'job', title: 'renamed', guarded: true, mode: 'dontAsk' });
	// a plain ok run is marked as before: no guard keys
	const plain = '33333333-2222-4333-8444-555555555555';
	await markJobChat(chat, W, { session: plain, account: 'work' }, { find: found });
	assert.deepEqual(Object.keys(chat.sessions[plain]).sort(), ['account', 'archived', 'createdAt', 'lastUserAt', 'origin']);
});

test('DJOB-2: the lock goes on whatever the entry holds and whether or not the transcript exists; pending locks before the run', async () => {
	const chat = fakeChat(), none = async () => null;
	// he pinned the row (or archived it, rang its bell) while the run went on: the lock still goes on, his keys stay, nothing is archived over him
	const pinned = '44444444-2222-4333-8444-555555555555'; chat.sessions[pinned] = { pinned: true, origin: 'adopted', section: 's1' };
	assert.equal(await markJobChat(chat, W, { session: pinned, account: 'work', job: 'mail', guarded: true }, { find: found }), true);
	assert.deepEqual(chat.sessions[pinned], { pinned: true, origin: 'adopted', section: 's1', guarded: true, mode: 'dontAsk' });
	// a lookup that cannot tell (stalled): locked anyway, no row made; a definite "no transcript" (the run never wrote one): the lock-only entry goes
	const gone = '55555555-2222-4333-8444-555555555555';
	assert.equal(await markJobChat(chat, W, { session: gone, account: 'work', guarded: true }, { find: () => new Promise(() => {}), timeoutMs: 20 }), true);
	assert.deepEqual(chat.sessions[gone], { createdAt: 1, guarded: true, mode: 'dontAsk' });
	assert.equal(await markJobChat(chat, W, { session: gone, account: 'work', guarded: true }, { find: none }), true);
	assert.equal(chat.sessions[gone], undefined);
	assert.equal(await markJobChat(chat, W, { session: pinned, account: 'work', guarded: true }, { find: none }), false); // his entry is never deleted
	assert.equal(chat.sessions[pinned].pinned, true);
	// the lock needs no account (a profile added after build started); a chat build or the concierge made is never locked (a wrong id)
	const newer = '99999999-2222-4333-8444-555555555555';
	await assert.rejects(markJobChat(chat, W, { session: newer, account: 'later', guarded: true }, { find: found }), /unknown account/);
	assert.equal(chat.sessions[newer].guarded, true);
	for (const m of [{ origin: 'build' }, { origin: 'concierge' }, { origin: 'adopted', concierge: true }]) {
		const b = 'aaaaaaaa-2222-4333-8444-555555555555'; chat.sessions[b] = { ...m };
		await assert.rejects(markJobChat(chat, W, { session: b, account: 'work', guarded: true, pending: true }, { find: found }), (e) => e.status === 409);
		assert.deepEqual(chat.sessions[b], m);
	}
	await assert.rejects(markJobChat(chat, W, { session: '66666666-2222-4333-8444-555555555555', account: 'work' }, { find: none }), (e) => e.status === 404); // unguarded: as before
	// pending: the lock alone, before the acting pass writes anything; the mark after the run completes it
	const sid = '77777777-2222-4333-8444-555555555555'; let looked = 0;
	assert.equal(await markJobChat(chat, W, { session: sid, account: 'work', job: 'mail', guarded: true, pending: true }, { find: async () => { looked++; return '/t'; } }), true);
	assert.deepEqual(chat.sessions[sid], { createdAt: 1, guarded: true, mode: 'dontAsk' }); assert.equal(looked, 0);
	assert.equal(await markJobChat(chat, W, { session: sid, account: 'work', job: 'mail', at: 9, ok: false, guarded: true }, { find: found }), true);
	assert.deepEqual(chat.sessions[sid], { createdAt: 1, guarded: true, mode: 'dontAsk', origin: 'job', account: 'work', jobName: 'mail', lastUserAt: 9 });
	// a mode he set on a trusted job's chat is not taken for our lock (it stays his, never pruned or re-marked)
	const his = '88888888-2222-4333-8444-555555555555'; chat.sessions[his] = { origin: 'job', archived: true, jobName: 'mail', lastUserAt: 1, mode: 'default' };
	assert.equal(await pruneJobChats(chat, 'mail', 0, { find: async () => null }), 1); // keep 0, no transcripts: our guarded entry goes, his stays
	assert.ok(chat.sessions[his], 'his mode makes the entry his: never pruned');
});

test('DJOB-2: build refuses to continue, fork or wake a guarded chat (message, fork, wake, and so every wake-up and ask)', async () => {
	const mgr = Object.assign(Object.create(ChatManager.prototype), { store: { session: (id) => (id === SID ? { guarded: true, origin: 'job', mode: 'dontAsk' } : {}) }, mayRun: null });
	const v = { id: SID, cwd: '/w', account: 'personal' };
	const refused = (e) => e.status === 409 && /scheduled job's run that read text from outside/.test(e.message);
	await assert.rejects(mgr.message(v, { text: 'what happened?' }), refused);
	await assert.rejects(mgr.fork(v, {}), refused);
	await assert.rejects(mgr.wake(v), refused);
	await assert.rejects(ChatManager.prototype.summarize.call(Object.assign(Object.create(mgr), { guard() {}, pathFor: () => '/t' }), v), refused); // the transcript is there: refused before any model reads it // get_chat_summary: Haiku's summary would carry the text out
	await assert.rejects(askChat(mgr, v, { question: 'what did it read?' }, { query: () => { throw new Error('must not run'); } }), refused); // ask_chat resumes the transcript itself
});

test('DJOB-2: a guarded entry is pruned only once its transcript is gone; a few lookups per call', async () => {
	const chat = fakeChat(), id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
	for (let i = 0; i < 10; i++) chat.sessions[id(i)] = { origin: 'job', jobName: 'mail', archived: true, guarded: true, mode: 'dontAsk', account: 'work', cwd: '/w', lastUserAt: i };
	const seen = [], gone = new Set([id(0), id(1), id(5)]);
	const find = async (sid) => { seen.push(sid); return gone.has(sid) ? null : '/t'; };
	assert.equal(await pruneJobChats(chat, 'mail', 4, { find, look: 3 }), 2); // over the limit: 0..5; the 3 oldest are looked at: 0, 1 gone, 2 kept
	assert.deepEqual(seen.sort(), [id(0), id(1), id(2)]);
	assert.equal(chat.sessions[id(5)]?.guarded, true, 'not looked at this time, so kept');
	assert.equal(chat.sessions[id(0)], undefined);
	// a stalled lookup keeps the entry, and so does an unreadable projects folder (the lookup is asked to say so, not "gone")
	assert.equal(await pruneJobChats(chat, 'mail', 4, { find: () => new Promise(() => {}), timeoutMs: 20, look: 2 }), 0);
	const asked = []; assert.equal(await pruneJobChats(chat, 'mail', 4, { find: async (sid, cwd, acct, o) => { asked.push(o); return o?.unreadable; }, look: 2 }), 0);
	assert.deepEqual(asked[0], { unreadable: 'unknown' });
});

test('DJOB-2: the start-up catch-up marks a failed guarded run too (build-job could not reach build)', async () => {
	const root = tmp(), chat = fakeChat(), now = Date.now();
	try {
		const d = path.join(root, 'mail', 'runs'); mkdirSync(d, { recursive: true });
		writeFileSync(path.join(d, '20261223-000000.json'), JSON.stringify({ ok: false, rc: 1, guarded: true, start: now / 1000 - 60, session_id: SID, account: 'work', cwd: '/w' }));
		assert.equal(await catchUpJobChats(chat, { stateDir: root, accounts: W, now, log: () => {}, find: found }), 1);
		assert.equal(chat.sessions[SID].guarded, true); assert.equal(chat.sessions[SID].mode, 'dontAsk'); assert.equal(chat.sessions[SID].archived, undefined);
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('DJOB-2: the server clock marks a guarded claude -p run\'s chat, ok or not, before the push', async () => {
	const root = tmp(), dir = path.join(root, 'jobs'), state = path.join(root, 'state'), home = path.join(root, 'home');
	mkdirSync(home, { recursive: true }); mkdirSync(path.join(dir, 'mail'), { recursive: true });
	writeFileSync(path.join(dir, 'mail', 'job.toml'), 'type = "claude"\nprompt = "Read the mail."\nuntrusted_input = true\nallowed_tools = ["Read"]\nneeds_nas = false\n');
	const chat = fakeChat(), order = [];
	const base = fakeClaude([{ subtype: 'error_max_turns', is_error: true, num_turns: 31 }]);
	const claude = async (args, o) => { const sid = arg(args, '--session-id'); order.push(chat.sessions[sid]?.guarded ? 'locked' : 'unlocked'); return base(args, o); }; claude.calls = base.calls;
	const j = new BuiltinJobs({ dir, state, home, autostart: false, accounts: W, accountDirs: { personal: null, work: null }, chat, claude, find: async () => { order.push('mark'); return '/t'; }, push: () => { order.push('push'); return 1; } });
	try {
		const r = await j.start('mail', 'manual');
		assert.equal(r.ok, false); assert.equal(r.guarded, true);
		const sid = arg(claude.calls[0].args, '--session-id');
		assert.equal(chat.sessions[sid].guarded, true); assert.equal(chat.sessions[sid].mode, 'dontAsk'); assert.equal(chat.sessions[sid].jobName, 'mail');
		assert.deepEqual(order, ['locked', 'mark', 'push']); // locked before the acting pass ran, marked before the push
	} finally { j.stopTimers(); rmSync(root, { recursive: true, force: true }); }
});

/* ----- DJOB-3 ----- */

test('DJOB-3: a trusted job\'s allowed_tools in bypassPermissions is said to do nothing; the warning never goes quiet', () => {
	const j = checkJob('a', claudeJob({ allowed_tools: ['Read'], max_turns: 30, max_cost_usd: 2 })); // the audit's experiment: this returned []
	const w = jobWarnings(j);
	assert.equal(w.length, 1); assert.match(w[0], /allowed_tools does nothing here: bypassPermissions lets every tool and connector through/); assert.match(w[0], /dontAsk/);
	assert.deepEqual(jobWarnings(checkJob('a', claudeJob({ permission_mode: 'dontAsk', allowed_tools: ['Read'], max_turns: 5 }))), [], 'dontAsk under claude -p applies the list');
});

test('DJOB-3: on a chat run (server clock) the unapplied keys are a warning, and the Guard row shows no limit that does not apply', async () => {
	const w = jobWarnings(checkJob('a', claudeJob({ permission_mode: 'dontAsk', allowed_tools: ['Read'], max_turns: 30, max_cost_usd: 2 })), { chat: true });
	assert.equal(w.length, 1); assert.match(w[0], /^not applied: max_turns = 30, max_cost_usd = 2, allowed_tools \(1\)\. This clock runs a trusted claude job as a build chat/);
	assert.deepEqual(jobWarnings(checkJob('a', claudeJob({ permission_mode: 'dontAsk' })), { chat: true }), ['no turn or spend limit (max_turns, max_cost_usd)']);
	// a guarded job never runs as a chat, so { chat: true } changes nothing for it
	assert.deepEqual(jobWarnings(checkJob('g', claudeJob({ untrusted_input: true, allowed_tools: ['Read'], max_cost_usd: 1 })), { chat: true }), []);
	const root = tmp(), dir = path.join(root, 'jobs'), home = path.join(root, 'home'); mkdirSync(home, { recursive: true });
	const put = (n, toml) => { mkdirSync(path.join(dir, n), { recursive: true }); writeFileSync(path.join(dir, n, 'job.toml'), toml); };
	put('capped', 'type = "claude"\nprompt = "x"\nallowed_tools = ["Read"]\nmax_turns = 30\nmax_cost_usd = 2.0\n');
	put('guarded', 'type = "claude"\nprompt = "x"\nuntrusted_input = true\nallowed_tools = ["Read"]\nmax_cost_usd = 1.0\n');
	const j = new BuiltinJobs({ dir, state: path.join(root, 'state'), home, autostart: false, push: () => {}, accounts: ['personal'], accountDirs: { personal: null } });
	try {
		await j.loaded; j.refresh?.();
		const c = await j.one('capped');
		assert.deepEqual(c.guard, { untrusted: false, twoPass: false, maxTurns: null, maxCost: null });
		assert.ok(c.warnings.some((x) => /^not applied: max_turns = 30, max_cost_usd = 2, allowed_tools \(1\)/.test(x)), c.warnings.join(' | '));
		assert.ok(c.warnings.some((x) => /allowed_tools does nothing here/.test(x)));
		const g = await j.one('guarded');
		assert.deepEqual(g.guard, { untrusted: true, twoPass: false, maxTurns: 30, maxCost: 1 }); assert.deepEqual(g.warnings, []);
	} finally { j.stopTimers(); rmSync(root, { recursive: true, force: true }); }
});

test('DJOB-3: a chat run writes the same warning into its log (no separate "not applied yet" line)', async () => {
	const root = tmp(), dir = path.join(root, 'jobs'), home = path.join(root, 'home'), cwd = path.join(root, 'w'); mkdirSync(home, { recursive: true }); mkdirSync(cwd);
	mkdirSync(path.join(dir, 'c'), { recursive: true }); writeFileSync(path.join(dir, 'c', 'job.toml'), `type = "claude"\nprompt = "x"\ncwd = "${cwd}"\nmax_turns = 9\nneeds_nas = false\ntimeout = "1s"\n`);
	const { log, text } = sink();
	const v = { id: SID, events: [{ t: 'result', seq: 1, isError: false }], seq: 0 };
	const chat = { store: { upsertSession() {}, session: () => ({ preview: 'done' }) }, create: async () => v, message: async () => {} };
	const j = new BuiltinJobs({ dir, state: path.join(root, 'state'), home, autostart: false, push: () => {}, accounts: ['personal'], accountDirs: { personal: null }, chat });
	j.pollMs = 1;
	try {
		await j.loaded; const job = j.jobs.get('c').job;
		await j.runClaude('c', job, { start: Date.now() }, log);
		assert.match(text(), /\[build\] warning: not applied: max_turns = 9\./); assert.doesNotMatch(text(), /not applied to a chat run yet/);
	} finally { j.stopTimers(); rmSync(root, { recursive: true, force: true }); }
});

/* ----- DJOB-5 ----- */

test('DJOB-5: riskyTools flags every tool that makes the guard meaningless, and leaves scoped ones alone', () => {
	const home = '/home/u', jobs = '/home/u/.local/state/build/jobs', o = { cwd: '/home/u', home, protect: [jobs, '/home/u/.local/state/build', '/home/u/.claude'] };
	const risky = ['Bash', 'Bash()', 'Bash(*)', 'Bash(*:*)', 'Bash(bash:*)', 'Bash(sh -c:*)', 'Bash(/bin/zsh:*)', 'Bash(env:*)', 'Bash(env FOO=1 python3:*)', 'Bash(xargs:*)', 'Bash(timeout 60 bash:*)', 'Bash(python3:*)', 'Bash(python3 -c:*)', 'Bash(node -e:*)', 'Bash(perl -e *)', 'Bash(sudo:*)',
		'Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Edit(*)', 'Edit(**)', 'Edit(//**)', 'Edit(~/**)', 'Edit(//home/**)', 'Edit(~/.config/**)', 'Edit(~/.bashrc)', `Edit(/${jobs}/x/**)`, 'Edit(//home/u/.local/state/build/**)', 'Write(~/.claude/settings.json)',
		'WebFetch', 'WebFetch(*)', 'WebSearch', 'Task', 'Agent', 'mcp__gmail', 'mcp__claude_ai_Gmail', 'mcp__claude_ai_Gmail__*', 'mcp__srv(*)', '*'];
	const fine = ['Read', 'Glob', 'Grep', 'Bash(python3 -I /p/s.py:*)', 'Bash(git status:*)', 'Bash(timeout 60 python3 /x.py:*)', 'Bash(ls:*)', 'Edit(//tmp/out/**)', 'Edit(./notes/**)', 'Edit(~/projects/x/**)', 'WebFetch(domain:example.com)', 'mcp__claude_ai_Gmail__search_threads'];
	for (const t of risky) assert.equal(riskyTools([t], o).length, 1, `${t} should be flagged`);
	for (const t of fine) assert.deepEqual(riskyTools([t], o), [], `${t} should pass`);
	assert.match(riskyTools(['Bash(bash:*)'], o)[0].why, /starts a shell or interpreter/);
	assert.match(riskyTools(['Edit'], o)[0].why, /could plant a job or a command that later runs as you/);
	assert.match(riskyTools(['mcp__claude_ai_Gmail'], o)[0].why, /every tool of that connector/);
});

test('DJOB-5: jobWarnings warns an untrusted job about each risky tool, with the job\'s folder and the jobs folder', () => {
	const job = checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Read', 'Edit(./out/**)', 'WebFetch', 'Bash(sh -c:*)'], max_cost_usd: 1 }));
	const w = jobWarnings(job, { cwd: '/srv/jobs-out', home: '/home/u', protect: ['/srv/jobs'] });
	assert.equal(w.length, 2); assert.match(w[0], /"WebFetch"/); assert.match(w[1], /"Bash\(sh -c:\*\)"/);
	// a scope that holds the jobs folder is flagged
	assert.equal(jobWarnings(checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Edit(./**)'], max_cost_usd: 1 })), { cwd: '/srv', home: '/home/u', protect: ['/srv/jobs'] }).length, 1);
	// a trusted job gets no tool-list advice (its list is the other warning's business)
	assert.ok(!jobWarnings(checkJob('t', claudeJob({ permission_mode: 'dontAsk', allowed_tools: ['Edit'], max_turns: 3 }))).some((x) => /allowed_tools has/.test(x)));
});

test('DJOB-5: an untrusted run never gets writes into the jobs folder, build\'s state, the profile\'s Claude folder or home dot-entries', async () => {
	assert.deepEqual(guardDenies({ dirs: ['/j', '/d/', '/j', null], home: '/h' }).slice(0, 4), ['Edit(//j/**)', 'Edit(//d/**)', 'Edit(~/.*)', 'Edit(~/.*/**)']);
	const c = fakeClaude([]);
	await runClaudeJob({ name: 'm', job: checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Edit'] })), cwd: os.tmpdir(), log: sink().log, run: {}, claude: c, env: { CLAUDE_CONFIG_DIR: '/cfg/work' }, protect: ['/data/jobs', '/data/jobs-state', '/data'], home: '/h' });
	const a = c.calls[0].args, i = a.indexOf('--disallowedTools');
	assert.ok(i > a.indexOf('--allowedTools')); assert.deepEqual(a.slice(i + 1, i + 7), ['Edit(//data/jobs/**)', 'Edit(//data/jobs-state/**)', 'Edit(//data/**)', 'Edit(//cfg/work/**)', 'Edit(~/.*)', 'Edit(~/.*/**)']); assert.ok(a.includes('Read(//cfg/work/.credentials.json)'));
	// the default profile folder when CLAUDE_CONFIG_DIR is unset; a trusted job gets no deny list
	const c2 = fakeClaude([]); await runClaudeJob({ name: 'm', job: checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Read'] })), cwd: os.tmpdir(), log: sink().log, run: {}, claude: c2, env: {}, home: '/h' });
	assert.ok(c2.calls[0].args.includes('Edit(//h/.claude/**)'));
	const c3 = fakeClaude([]); await runClaudeJob({ name: 't', job: checkJob('t', claudeJob({ allowed_tools: ['Edit'], permission_mode: 'dontAsk' })), cwd: os.tmpdir(), log: sink().log, run: {}, claude: c3, env: {}, protect: ['/data'] });
	assert.ok(!c3.calls[0].args.includes('--disallowedTools'));
});

test('DJOB-2: build-job (the systemd clock) locks the acting pass before it runs and marks a failed guarded run, before its push', async () => {
	const root = tmp(), home = path.join(root, 'home'), jobsDir = path.join(root, 'jobs'), stateDir = path.join(root, 'state'), cwd = path.join(root, 'work');
	mkdirSync(home, { recursive: true }); mkdirSync(cwd); mkdirSync(path.join(jobsDir, 'mail'), { recursive: true });
	writeFileSync(path.join(jobsDir, 'mail/job.toml'), `type = "claude"\nrunner = "build"\nneeds_nas = false\ncwd = "${cwd}"\nprompt = "triage"\nuntrusted_input = true\nallowed_tools = ["Read"]\n`);
	const order = [], marks = [], msgs = [];
	const claude = async (args) => { order.push('claude'); return { code: 1, signal: null, stderr: '', timedOut: false, stdout: JSON.stringify({ subtype: 'error_max_turns', is_error: true, num_turns: 31, session_id: arg(args, '--session-id') }) }; };
	const opts = { home, paths: { jobsDir, stateDir, dataDir: root }, accounts: [{ name: 'personal', dir: null }], out: (m) => msgs.push(m), push: async () => { order.push('push'); return true; }, pokeFn: async () => {},
		markFn: async (m) => { order.push(m.pending ? 'lock' : 'mark'); marks.push(m); return marks.length === 2 ? 'build is not running' : null; }, claude };
	try {
		assert.notEqual(await execJob('mail', opts), 0);
		assert.deepEqual(order, ['lock', 'claude', 'mark', 'push']);
		assert.deepEqual([marks[0].guarded, marks[0].pending, marks[0].account], [true, true, 'personal']);
		assert.deepEqual([marks[1].session, marks[1].ok, marks[1].guarded], [marks[0].session, false, true]);
		assert.ok(msgs.some((m) => /could not mark its run's chat .*build is not running.*catch-up tries again/.test(m)), msgs.join('\n')); // said, not swallowed
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('DJOB-5: the deny list also covers CLAUDE.md anywhere, the files input_command runs, and key folders for Read; risky prefixes include other agents and runners', () => {
	const d = guardDenies({ dirs: ['/data/jobs', '/da(ta)'], configDir: '/h/.claude-work', files: ['/srv/mailbot/fetch.py'] });
	for (const r of ['Edit(//data/jobs/**)', 'Edit(//h/.claude-work/**)', 'Edit(~/.*)', 'Edit(//**/CLAUDE.md)', 'Edit(//**/CLAUDE.local.md)', 'Edit(//srv/mailbot/fetch.py)', 'Read(~/.ssh/**)', 'Read(//h/.claude-work/.credentials.json)']) assert.ok(d.includes(r), r);
	assert.ok(!d.some((r) => r.includes('da(ta)')), d.join(' ')); // a path with parens cannot be a rule
	const o = { cwd: '/h', home: '/h', protect: [] };
	for (const t of ['Bash(claude:*)', 'Bash(sudo -u root bash:*)', 'Bash(git:*)', 'Bash(find:*)', 'Bash(npx:*)', 'Bash(source:*)', 'Bash(tmux:*)', 'Bash(build-job:*)']) assert.equal(riskyTools([t], o).length, 1, t);
	for (const t of ['Bash(git status:*)', 'Bash(git log --oneline:*)', 'Bash(npm run test:*)']) assert.deepEqual(riskyTools([t], o), [], t);
});

test('DJOB-5: only regular files input_command names are denied, never a folder, the home folder or a URL (a job keeps writing where it works)', async () => {
	const root = tmp(), home = path.join(root, 'home'), job = path.join(root, 'mailbot'); mkdirSync(path.join(home, 'bin'), { recursive: true }); mkdirSync(path.join(job, 'out'), { recursive: true });
	writeFileSync(path.join(job, 'fetch.py'), 'print(1)'); writeFileSync(path.join(home, 'bin', 'clean.sh'), 'true');
	try {
		const f = await inputFiles(`cd ${job} && python3 -I fetch.py --out ./out --since=1d | ~/bin/clean.sh; ls ~/ / ; curl https://x.example/feed; ./missing.py $HOME/y`, { cwd: job, home });
		assert.deepEqual(f.sort(), [path.join(home, 'bin', 'clean.sh'), path.join(job, 'fetch.py')].sort());
		// and the acting pass gets them as denies
		const c = fakeClaude([{ subtype: 'success', structured_output: { items: [{ a: 'x' }] } }]);
		await runClaudeJob({ name: 'm', job: checkJob('m', claudeJob({ untrusted_input: true, allowed_tools: ['Edit(./out/**)'], input_command: `cd ${job} && python3 fetch.py`, fields: { a: 'string' } })), cwd: job, log: sink().log, run: {}, claude: c, env: { PATH: process.env.PATH }, home });
		const no = c.calls[1].args.slice(c.calls[1].args.indexOf('--disallowedTools') + 1);
		assert.ok(no.includes(`Edit(/${path.join(job, 'fetch.py')})`), no.join(' ')); assert.ok(!no.some((r) => r === `Edit(/${job})` || r === `Edit(/${job}/**)`), 'the job\'s own folder stays writable');
	} finally { rmSync(root, { recursive: true, force: true }); }
});
