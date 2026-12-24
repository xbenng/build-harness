// A build profile's own Claude folder on a paired machine (issue #41, step 2): the profile signs in there on its own
// (~/.claude-build-<key>, agent/folders.mjs), its chats there run in that folder and stay that profile's, and their transcripts are
// listed, read and written back from it. The machine is a real agent over a real relay, with a stand-in claude that answers per
// Claude folder. node --test test/machine-profile-folder.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { promises as fsp } from 'node:fs';
import { once } from 'node:events';

const HOME = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'pf-home-')));
process.env.HOME = HOME; // the agent's home: where profile folders are made (os.homedir reads it at each call)
const { ensureIdentity } = await import('../lib/mesh/keys.mjs');
const { wireMachines } = await import('../lib/machines-wire.mjs');
const { inAccount } = await import('../lib/chat.mjs');
const { profileKey } = await import('../lib/remote-machine.mjs');
const { Relay } = await import('../../relay/build-relay.mjs');
const { pair, AgentLoop } = await import('../../agent/agent.mjs');
const { serve, resetProcs } = await import('../../agent/handlers.mjs');

const WIN = process.platform === 'win32';
const until = async (fn, ms = 10_000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
const A = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e01', B = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e02', C = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e03';
const lines = (sid, cwd, text) => [{ type: 'user', uuid: `${sid}-u`, parentUuid: null, sessionId: sid, cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: text } },
	{ type: 'assistant', uuid: `${sid}-a`, parentUuid: `${sid}-u`, sessionId: sid, cwd, timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'x', content: [{ type: 'text', text: 'ok' }] } }].map((o) => JSON.stringify(o) + '\n').join('');

// claude, per Claude folder: `auth status` says whether that folder was signed in (the code "good") and as whom (a profile folder
// as work@, the machine's own as lab@); otherwise it prints the folder it ran with and exits
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(path.dirname(__filename), 'own'), mark = path.join(cfg, '.in');
if (process.argv[2] === 'auth') {
	const email = cfg.includes('.claude-build-') ? 'work@example.com' : 'lab@example.com';
	if (process.argv[3] === 'status') { const on = fs.existsSync(mark); process.stdout.write(JSON.stringify({ loggedIn: on, email: on ? email : null })); process.exit(0); }
	process.stdout.write('Open https://claude.com/oauth/authorize?code=true&state=abc in your browser\\nPaste code here: ');
	let b = ''; process.stdin.on('data', (d) => { b += d; if (b.includes('\\n')) { if (b.trim() === 'good') { fs.mkdirSync(cfg, { recursive: true }); fs.writeFileSync(mark, '1'); process.stdout.write('Login successful\\n'); process.exit(0); } process.exit(1); } });
	return;
}
process.stdout.write(JSON.stringify({ config: process.env.CLAUDE_CONFIG_DIR || null }) + '\\n');
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
`;

async function world() {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'pf-test-'));
	const relay = await new Relay({ dataDir: path.join(root, 'relay') }).load();
	const srv = relay.server(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const url = `http://127.0.0.1:${srv.address().port}`, env = { MESH_RELAY: url, MESH_DIR: path.join(root, 'server') };
	relay.addOwner((await ensureIdentity(path.join(root, 'server', 'identity.json'))).pub);
	const chat = { remotes: {} };
	const profiles = async () => [{ name: 'personal', email: 'lab@example.com' }, { name: 'work', email: 'work@example.com' }];
	const mesh = wireMachines({ DATA: path.join(root, 'data'), chat, inAccount, handle: (req, res) => { res.writeHead(200); res.end('ok'); }, http, who: { ip: 'ctl-socket', ok: true, local: true, ctl: true }, env, profiles });
	await mesh.ready; await until(() => mesh.machines.info().connected, 5000, 'relay');
	const p = await mesh.machines.startPairing();
	const agentDir = path.join(root, 'agent'), claudeDir = path.join(HOME, '.claude'), work = path.join(HOME, 'work');
	await fsp.mkdir(work, { recursive: true });
	const st = await pair({ dir: agentDir, relay: url, pairingKey: p.key, name: 'Lab PC', platform: `${process.platform}-${process.arch}` });
	const bin = path.join(root, 'fake-claude.cjs'); await fsp.writeFile(bin, FAKE, { mode: 0o755 });
	await fsp.mkdir(path.join(root, 'own'), { recursive: true }); await fsp.writeFile(path.join(root, 'own', '.in'), '1'); // the machine is signed in, as personal's account
	resetProcs();
	const loop = (await AgentLoop.open(agentDir, { serve: (mux) => serve(mux, { dir: agentDir, bin, claudeDir }), minBackoffMs: 20, maxBackoffMs: 200 })).start();
	await until(() => mesh.machines.online.has(st.machine), 5000, 'agent online');
	const m = chat.paired.get(st.machine);
	const run = async (id) => { // what Claude folder a chat's claude ran with
		const pr = m.spawner(id, {})({ command: 'claude', args: [], cwd: work, env: {} });
		let out = ''; pr.stdout.on('data', (d) => { out += d; });
		await until(() => out.includes('\n'), 5000, 'claude output'); pr.stdin.end(); await once(pr, 'exit');
		return JSON.parse(out).config;
	};
	const done = async () => { loop.stop(); resetProcs(); mesh.machines.stop(); srv.closeAllConnections?.(); srv.close(); await fsp.rm(root, { recursive: true, force: true }); await fsp.rm(path.join(HOME, '.claude-build-work'), { recursive: true, force: true }); await fsp.rm(claudeDir, { recursive: true, force: true }); };
	return { m, chat, work, claudeDir, run, done };
}

test('profileKey names a folder safely', () => {
	assert.equal(profileKey('Work'), 'work'); assert.equal(profileKey('My Team!'), 'my-team'); assert.equal(profileKey('../x'), 'x'); assert.equal(profileKey(''), '');
});

test('a profile signs in on its own Claude folder there; its new chats run in it and stay its own; the machine’s login is untouched', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		assert.equal(await w.m.folderFor('work'), null, 'no folder yet');
		assert.equal(await w.m.folderFor('personal'), null, 'the machine’s own profile never gets one');
		const login = w.m.login('work');
		await login.start(); const st = await login.finish('good');
		assert.equal(st.email, 'work@example.com');
		assert.ok((await fsp.stat(path.join(HOME, '.claude-build-work'))).isDirectory(), 'the folder is on the machine, in its home');
		const f = await w.m.folderFor('work', { fresh: true });
		assert.deepEqual([f.key, f.loggedIn, f.email, f.profile], ['work', true, 'work@example.com', 'work']);
		assert.equal((await w.m.whoami({ fresh: true })).email, 'lab@example.com', 'the machine’s own sign-in is unchanged');
		const notes = [], v = { id: A, account: 'work', machine: 'x', emit: (e) => notes.push(e) };
		await w.m.checkCwd(w.work, v);
		assert.equal(v.account, 'work', 'stays the work profile’s chat'); assert.equal(v.payKey, null); assert.equal(notes.length, 0, 'nothing to say');
		assert.equal(await w.run(A), path.join(HOME, '.claude-build-work'));
		const v2 = { id: B, account: 'personal', machine: 'x' };
		await w.m.checkCwd(w.work, v2);
		assert.equal(v2.account, 'personal'); assert.notEqual(await w.run(B), path.join(HOME, '.claude-build-work'), 'the machine’s own folder');
	} finally { await w.done(); }
});

test('a chat stays in the Claude folder its transcript is in; the list, history and forks use that folder', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const proj = w.work.replace(/[^a-zA-Z0-9]/g, '-');
		const inWork = path.join(HOME, '.claude-build-work', 'projects', proj), inOwn = path.join(w.claudeDir, 'projects', proj);
		await fsp.mkdir(inWork, { recursive: true }); await fsp.mkdir(inOwn, { recursive: true });
		await fsp.writeFile(path.join(inWork, `${A}.jsonl`), lines(A, w.work, 'from work'));
		await fsp.writeFile(path.join(inOwn, `${C}.jsonl`), lines(C, w.work, 'from the machine'));
		const rows = await w.chat.paired.rows('personal');
		assert.equal(rows.find((r) => r.sessionId === A)?.account, 'work', 'listed under the profile whose folder it is in');
		assert.equal(rows.find((r) => r.sessionId === C)?.account, 'personal', 'the machine’s own: its profile');
		// a chat in the work folder whose view says personal (it was opened from the list before): back to work, run there
		const v = { id: A, account: 'personal', machine: 'x' };
		await w.m.checkCwd(w.work, v);
		assert.equal(v.account, 'work'); assert.equal(await w.run(A), path.join(HOME, '.claude-build-work'));
		// history: read from that folder, kept in the cache's one layout
		const got = await w.m.cache.pull(A);
		assert.match(got.rel, /^@work\//); assert.match(await fsp.readFile(got.file, 'utf8'), /from work/);
		assert.ok(!got.file.includes('@work'), 'the cache keeps one layout for the SDK');
		// a fork made here is written back beside it, in the work folder
		const D = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e04';
		await w.m.sdk('work', w.work, async () => { await fsp.writeFile(path.join(path.dirname(got.file), `${D}.jsonl`), lines(D, w.work, 'fork')); return { sessionId: D }; }, A); // as forkSession answers: only the transcript it names is sent
		assert.match(await fsp.readFile(path.join(inWork, `${D}.jsonl`), 'utf8'), /fork/);
		await assert.rejects(fsp.access(path.join(inOwn, `${D}.jsonl`)));
		// a rel naming a folder that is not a profile key is refused
		await assert.rejects(w.m.call('session.read', { rel: `@../x/${proj}/${A}.jsonl` }), /not a transcript path/);
	} finally { await w.done(); }
});
