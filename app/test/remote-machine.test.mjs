// Remote machines, milestone 3 (docs/dev/remote-machines.md): a chat's claude, folder checks, transcripts, attachments and build's
// control tools on a paired machine, through a real build-relay and build-agent on loopback (the agent runs a fake claude).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { promises as fsp } from 'node:fs';
import { once, EventEmitter } from 'node:events'; import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { getSessionInfo, getSessionMessages, renameSession, forkSession } from '@anthropic-ai/claude-agent-sdk';
import { ensureIdentity } from '../lib/mesh/keys.mjs';
import { Machines } from '../lib/machines.mjs';
import { RemoteMachines, remoteEnv } from '../lib/remote-machine.mjs';
import { wireMachines } from '../lib/machines-wire.mjs';
import { inAccount } from '../lib/chat.mjs';
import { ctlTokens } from '../lib/ctl-tokens.mjs';
import { Relay } from '../../relay/build-relay.mjs';
import { pair, AgentLoop } from '../../agent/agent.mjs';
import { serve, resetProcs, inChatFolder } from '../../agent/handlers.mjs';
import { ClaudeProcs, frame, parseFrame } from '../../agent/claude-proc.mjs';
import { filesRoutes } from '../routes/files.mjs';
import * as FV from '../lib/files.mjs';

const WIN = process.platform === 'win32';
const until = async (fn, ms = 10_000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
const SID = '3f6d2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f';
const line = (o) => JSON.stringify(o) + '\n';
const userLine = (uuid, parent, text, cwd) => line({ type: 'user', uuid, parentUuid: parent, sessionId: SID, cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: text } });
const botLine = (uuid, parent, text, cwd) => line({ type: 'assistant', uuid, parentUuid: parent, sessionId: SID, cwd, timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'x', content: [{ type: 'text', text }] } });

// a stand-in for claude: reports how it was started, echoes stdin lines back as {echo}, exits 0 on EOF
const FAKE = `#!/usr/bin/env node
// \`claude auth status|login\`: signed in once a login was given the code "good" (a marker file beside this script)
if (process.argv[2] === 'auth') {
	const fs = require('node:fs'), mark = __filename + '.in';
	if (process.argv[3] === 'status') { const on = fs.existsSync(mark); process.stdout.write(JSON.stringify({ loggedIn: on, email: on ? 'lab@example.com' : null })); process.exit(0); }
	process.stdout.write('Open https://claude.com/oauth/authorize?code=true&state=abc in your browser\\nPaste code here: ');
	let b = ''; process.stdin.on('data', (d) => { b += d; if (b.includes('\\n')) { if (b.trim() === 'good') { fs.writeFileSync(mark, '1'); process.stdout.write('Login successful\\n'); process.exit(0); } process.stderr.write('Login failed: the code wasn\\'t accepted\\n'); process.exit(1); } });
	return;
}
process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: { entry: process.env.CLAUDE_CODE_ENTRYPOINT || null, oauth: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, home: process.env.HOME || process.env.USERPROFILE, path: process.env.PATH, ctl: process.env.BUILD_CTL_TOKEN || null } }) + '\\n');
let buf = '', n = 0; const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1);
	const m = /^burst (\\d+)$/.exec(l); if (m) { let k = 0; const t = setInterval(() => { say({ tick: ++k }); if (k >= Number(m[1])) clearInterval(t); }, 20); } else say({ echo: l }); } });
process.stdin.on('end', () => process.exit(0));
process.on('SIGTERM', () => process.exit(143));
`;

async function world({ handle, procOpts = {}, profiles } = {}) {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'remote-test-'));
	const relay = await new Relay({ dataDir: path.join(root, 'relay') }).load();
	const srv = relay.server(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const url = `http://127.0.0.1:${srv.address().port}`;
	const env = { MESH_RELAY: url, MESH_DIR: path.join(root, 'server') };
	const id = await ensureIdentity(path.join(root, 'server', 'identity.json'));
	relay.addOwner(id.pub);
	const rdp = { rdp: true }, chat = { remotes: rdp }; // server.mjs's RDP/VNC computers (lib/remoteconnect.mjs) live on chat.remotes: never replaced
	let mesh = null; // handle(req, res, mesh): server.mjs's handler runs the door's gate first; a test handler does the same through `mesh`
	mesh = wireMachines({ DATA: path.join(root, 'data'), chat, inAccount, handle: (req, res) => (handle ? handle(req, res, mesh) : (res.writeHead(200), res.end('ok'))), http, who: { ip: 'ctl-socket', ok: true, local: true, ctl: true }, env, profiles });
	await mesh.ready;
	assert.equal(chat.remotes, rdp, 'the paired machines do not replace the RDP/VNC computers'); assert.ok(chat.paired);
	await until(() => mesh.machines.info().connected, 5000, 'relay');
	const machines = mesh.machines;
	const p = await machines.startPairing();
	const agentDir = path.join(root, 'agent'), claudeDir = path.join(root, 'agent-claude'), work = path.join(root, 'work dir');
	await fsp.mkdir(work, { recursive: true });
	const st = await pair({ dir: agentDir, relay: url, pairingKey: p.key, name: 'Lab PC', platform: `${process.platform}-${process.arch}` });
	const bin = path.join(root, 'fake-claude.cjs'); // CommonJS: it uses require and a top-level return
	await fsp.writeFile(bin, FAKE, { mode: 0o755 });
	resetProcs();
	const loop = (await AgentLoop.open(agentDir, { serve: (mux) => serve(mux, { dir: agentDir, bin, claudeDir, procOpts }), minBackoffMs: 20, maxBackoffMs: 200 })).start();
	await until(() => machines.online.has(st.machine), 5000, 'agent online');
	const m = chat.paired.get(st.machine);
	const done = async () => { loop.stop(); resetProcs(); machines.stop(); srv.closeAllConnections?.(); srv.close(); await fsp.rm(root, { recursive: true, force: true }); };
	return { root, relay, machines, m, st, loop, claudeDir, work, chat, bin, done };
}

test('remoteEnv: Claude Code switches and the chat token pass; credentials and this server\'s paths never do', () => {
	assert.deepEqual(remoteEnv({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_OAUTH_TOKEN: 'secret', ANTHROPIC_API_KEY: 'k', PATH: '/srv/bin', HOME: '/srv', CLAUDE_CONFIG_DIR: '/srv/.claude', BUILD_CTL_TOKEN: 't', BUILD_PROGRESS: '/srv/p', CLAUDE_AGENT_SDK_VERSION: '1', MAX_THINKING_TOKENS: '9' }),
		{ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', BUILD_CTL_TOKEN: 't', CLAUDE_AGENT_SDK_VERSION: '1', MAX_THINKING_TOKENS: '9' });
});

test('a chat\'s claude runs on the machine: in its folder, with its own environment, streaming both ways, stoppable', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const spawn = w.m.spawner('chat', {});
		const p = spawn({ command: '/srv/node_modules/claude', args: ['--output-format', 'stream-json'], cwd: w.work, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_OAUTH_TOKEN: 'secret', PATH: '/srv/bin', HOME: '/srv' } });
		const lines = [];
		let buf = '';
		p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
		await once(p, 'spawn');
		assert.ok(p.pid > 0); assert.equal(p.proto, 3);
		p.stdin.write('hello\n');
		await until(() => lines.length >= 2, 5000, 'echo');
		const [started, echo] = lines;
		assert.deepEqual(started.args, ['--output-format', 'stream-json']);
		assert.equal(await fsp.realpath(started.cwd), await fsp.realpath(w.work));
		assert.equal(started.env.entry, 'sdk-ts'); assert.equal(started.env.oauth, null, 'no token crosses');
		assert.equal(started.env.home, os.homedir(), 'the machine\'s own HOME, not the server\'s');
		assert.notEqual(started.env.path, '/srv/bin');
		assert.deepEqual(echo, { echo: 'hello' });
		p.stdin.end();
		const [code] = await once(p, 'exit');
		assert.equal(code, 0);
		// a stop
		const q = spawn({ command: 'claude', args: [], cwd: w.work, env: {} });
		await once(q, 'spawn'); q.kill('SIGTERM');
		const [c2, sig2] = await once(q, 'exit');
		assert.ok(c2 === 143 || sig2 === 'SIGTERM', `stopped (${c2}, ${sig2})`);
		// a folder that is not there: the process fails, not hangs
		const r = spawn({ command: 'claude', args: [], cwd: path.join(w.work, 'nope'), env: {} });
		let err = null; r.on('error', (e) => { err = e; });
		const c3 = await new Promise((res) => r.once('exit', res)); // not events.once: it rejects on the 'error' that comes first
		assert.equal(c3, 1); assert.match(err.message, /could not start claude/);
	} finally { await w.done(); }
});

test('folders are checked on the machine, and an offline machine says so instead of hanging', async () => {
	const w = await world();
	try {
		await w.m.checkCwd(w.work);
		assert.ok(w.m.info?.ctlPort > 0, 'checkCwd also learns where the agent\'s control bridge is');
		await assert.rejects(w.m.checkCwd(path.join(w.work, 'gone')), (e) => e.status === 409 && e.code === 'NO_CWD' && /Lab PC/.test(e.message));
		let seen; w.chat.listCache = { list: ['from before'] }; w.chat.pingFeed = () => { seen = w.chat.listCache; };
		w.loop.stop();
		await until(() => !w.machines.online.has(w.st.machine), 5000, 'offline');
		assert.equal(seen, null, 'the pages refetch a list made after the change, not the cached one');
		for (const mux of w.machines.links.values()) (await mux).close('test');
		await assert.rejects(w.m.checkCwd(w.work), (e) => e.status === 503 && e.code === 'EMACHINEOFFLINE');
	} finally { await w.done(); }
});

test('transcripts are read on demand, only what grew is fetched, and renames and forks are written back to the machine', async () => {
	const w = await world();
	try {
		const cwd = WIN ? 'C:\\Users\\lab\\proj' : '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
		await fsp.mkdir(folder, { recursive: true });
		const file = path.join(folder, `${SID}.jsonl`);
		await fsp.writeFile(file, userLine('u1', null, 'first question', cwd) + botLine('a1', 'u1', 'first answer', cwd));
		const info = await w.m.sdk('personal', cwd, (o) => getSessionInfo(SID, o), SID);
		assert.equal(info.sessionId, SID); assert.equal(info.firstPrompt, 'first question');
		let msgs = await w.m.sdk('personal', cwd, (o) => getSessionMessages(SID, o), SID);
		assert.equal(msgs.length, 2);
		// it grows on the machine: the next read has it, and fetched only the new part
		await fsp.appendFile(file, userLine('u2', 'a1', 'second question', cwd));
		const reads = [];
		const orig = w.m.call.bind(w.m); w.m.call = (method, p, o) => { if (method === 'session.read') reads.push([p.start, p.end]); return orig(method, p, o); };
		msgs = await w.m.sdk('personal', cwd, (o) => getSessionMessages(SID, o), SID);
		assert.equal(msgs.length, 3);
		const before = (userLine('u1', null, 'first question', cwd) + botLine('a1', 'u1', 'first answer', cwd)).length;
		assert.ok(reads.every(([s]) => s >= before - 4096), `only the tail was read: ${JSON.stringify(reads)}`);
		w.m.call = orig;
		// a rename is a line appended by the SDK: it reaches the machine's file
		await w.m.sdk('personal', cwd, (o) => renameSession(SID, 'Renamed on build', o), SID);
		assert.match(await fsp.readFile(file, 'utf8'), /Renamed on build/);
		// a fork is a new file: it is created on the machine
		const res = await w.m.sdk('personal', cwd, (o) => forkSession(SID, { ...o, title: 'The fork' }), SID);
		assert.ok(await fsp.stat(path.join(folder, `${res.sessionId}.jsonl`)).then(() => true, () => false), 'the fork exists on the machine');
		// gone on the machine: the cached copy is not served
		await fsp.rm(file);
		assert.equal(await w.m.sdk('personal', cwd, (o) => getSessionInfo(SID, o), SID), undefined);
	} finally { await w.done(); }
});

test('copies fetched while an SDK call runs are not sent back to the machine (audit DMST-3): no doubled lines, no failed create', async () => {
	const w = await world();
	try {
		const cwd = WIN ? 'C:\\Users\\lab\\proj' : '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
		await fsp.mkdir(folder, { recursive: true });
		const Y = '33333333-4444-4555-8666-777777777777', Z = '44444444-5555-4666-8777-888888888888';
		const file = (id) => path.join(folder, `${id}.jsonl`);
		await fsp.writeFile(file(SID), userLine('u1', null, 'mine', cwd) + botLine('a1', 'u1', 'answer', cwd));
		await fsp.writeFile(file(Y), userLine('y1', null, 'another chat', cwd));
		await w.m.cache.pull(Y); // a search copy from an earlier pass
		// on the machine meanwhile: Y grows, Z is new, and this chat grows too
		await fsp.appendFile(file(Y), botLine('y2', 'y1', 'its answer', cwd));
		await fsp.writeFile(file(Z), userLine('z1', null, 'a new chat', cwd));
		await fsp.appendFile(file(SID), userLine('u2', 'a1', 'more', cwd));
		const writes = []; const orig = w.m.call.bind(w.m); w.m.call = (method, p, o) => { if (method === 'session.create' || method === 'session.append') writes.push(`${method} ${p.rel}`); return orig(method, p, o); };
		// the background search pass fetches inside the reader's window (as copies.warm does on a list refresh)
		let late = null;
		const msgs = await w.m.sdk('personal', cwd, async (o) => { await w.m.cache.pull(Y); await w.m.cache.pull(Z); late = w.m.cache.pull(SID); return getSessionMessages(SID, o); }, SID);
		assert.equal(msgs.length, 3, 'the read sees the chat as it is on the machine');
		await late;
		assert.deepEqual(writes, [], 'a read writes nothing back');
		const lines = (f) => fsp.readFile(f, 'utf8').then((t) => t.trim().split('\n').length);
		assert.equal(await lines(file(Y)), 2, 'the grown copy was not appended to the machine a second time');
		assert.equal(await lines(file(SID)), 3);
		// a rename still reaches the machine, and only its own line; a search copy landing meanwhile is not sent
		await fsp.appendFile(file(Y), userLine('y3', 'y2', 'and more', cwd));
		await w.m.sdk('personal', cwd, async (o) => { await w.m.cache.pull(Y); return renameSession(SID, 'Renamed during a copy', o); }, SID);
		assert.equal(writes.length, 1, JSON.stringify(writes)); assert.match(writes[0], /^session\.append /); assert.ok(writes[0].endsWith(`${SID}.jsonl`), writes[0]);
		assert.equal((await fsp.readFile(file(SID), 'utf8')).match(/Renamed during a copy/g)?.length, 1);
		assert.equal(await lines(file(Y)), 3);
		w.m.call = orig;
	} finally { await w.done(); }
});

test('removing a machine deletes its copies here; the cache folder is tagged so backups leave it out', async () => {
	const w = await world();
	try {
		const cacheRoot = path.join(w.root, 'server', 'cache');
		assert.match(await fsp.readFile(path.join(cacheRoot, 'CACHEDIR.TAG'), 'utf8'), /^Signature: 8a477f597d28d172789f06886806bc55\n/, 'borg --exclude-caches skips a folder with this tag');
		const cwd = WIN ? 'C:\\Users\\lab\\proj' : '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'kept here', cwd));
		const found = await w.m.cache.pull(SID);
		const mine = path.join(cacheRoot, w.st.machine);
		assert.ok(found.file.startsWith(mine + path.sep), found.file);
		await fsp.mkdir(path.join(cacheRoot, 'other-machine'), { recursive: true }); // another machine's folder stays
		const m = w.m, gone = once(w.machines, 'removed');
		await w.machines.remove(w.st.machine); await gone;
		await until(() => fsp.stat(mine).then(() => false, () => true), 5000, 'its folder removed');
		// a list refresh or a projects refresh that was under way and saves afterwards does not make the folder again
		await m.keptRows.save([{ sessionId: SID, late: true }]);
		assert.equal(w.chat.machineProjects.keptOf(w.st.machine), null, 'no kept projects file for a removed machine');
		assert.ok(await fsp.stat(mine).then(() => false, () => true), 'a late save wrote nothing');
		// at start, folders of machines no longer paired go; a paired one's stays
		await fsp.mkdir(path.join(cacheRoot, 'gone-machine', 'projects'), { recursive: true });
		assert.deepEqual(await w.chat.paired.sweep(new Set(['other-machine'])), ['gone-machine']);
		assert.ok(await fsp.stat(path.join(cacheRoot, 'other-machine')).then(() => true, () => false), 'only that machine\'s folder goes');
		assert.ok(await fsp.stat(path.join(cacheRoot, 'CACHEDIR.TAG')).then(() => true, () => false));
		assert.equal(await w.chat.paired.forget('..'), false, 'never a folder above a machine\'s own');
		assert.ok(await fsp.stat(cacheRoot).then(() => true, () => false));
	} finally { await w.done(); }
});

test('attachments land on the machine; build\'s control tools reach build with the chat\'s token only', async () => {
	let seen = null;
	const w = await world({ handle: (req, res, mesh) => { const g = mesh.door.gate(req); if (g?.status) { res.writeHead(g.status); return res.end(g.msg); } seen = { url: req.url, chat: req.ctlChat }; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); } });
	try {
		const up = path.join(w.root, 'upload.txt'); await fsp.writeFile(up, 'attached bytes');
		const placed = await w.m.place(SID, { name: 'upload.txt', path: up, url: '/uploads/x' });
		assert.notEqual(placed.path, up); assert.equal(await fsp.readFile(placed.path, 'utf8'), 'attached bytes');
		await w.m.checkCwd(w.work);
		const env = {}, live = {};
		const entry = w.m.buildctl({ id: SID }, env, live).buildctl;
		assert.equal(entry.type, 'stdio'); assert.equal(entry.env.BUILD_CTL_TOKEN, '${BUILD_CTL_TOKEN}');
		assert.ok(env.BUILD_CTL_TOKEN && live.ctlToken === env.BUILD_CTL_TOKEN, 'the token goes in the environment, not the entry');
		const port = Number(entry.env.BUILD_CTL_URL.split(':').pop());
		const get = (token) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/sessions?from=' + SID, headers: token ? { authorization: `Bearer ${token}` } : {} }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => resolve({ status: r.statusCode, body: b })); }).on('error', reject));
		const ok = await get(env.BUILD_CTL_TOKEN);
		assert.equal(ok.status, 200); assert.deepEqual(seen, { url: '/api/sessions?from=' + SID, chat: SID });
		seen = null;
		assert.equal((await get('')).status, 401); assert.equal(seen, null);
		ctlTokens.revoke(SID, env.BUILD_CTL_TOKEN);
		assert.equal((await get(env.BUILD_CTL_TOKEN)).status, 401, 'a revoked token stops working');
	} finally { await w.done(); }
});

/* ---------- milestone 4: the chat list and opening chats ---------- */
test('the chat list shows a machine\'s chats from the ends of their transcripts, refreshes what changed, and marks them offline', async () => {
	const w = await world();
	try {
		const cwd = WIN ? 'C:\\Users\\lab\\proj' : '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
		await fsp.mkdir(folder, { recursive: true });
		const big = 'x'.repeat(200 << 10); // longer than both ends together: the middle never crosses
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'list me', cwd) + botLine('a1', 'u1', big, cwd) + botLine('a2', 'a1', 'the end', cwd));
		w.m.copies.totalMax = 0; // counting the list's own calls: no full copies for search (the next test)
		const calls = [];
		const orig = w.m.call.bind(w.m); w.m.call = (method, p, o) => { calls.push(method); return orig(method, p, o); };
		let rows = await w.chat.paired.rows('personal');
		assert.equal(rows.length, 1);
		assert.equal(rows[0].sessionId, SID); assert.equal(rows[0].machine, w.st.machine); assert.equal(rows[0].firstPrompt, 'list me');
		assert.equal(rows[0].cwd, cwd); assert.equal(rows[0].account, 'personal');
		assert.ok(!calls.includes('session.read'), 'listing reads only the ends');
		calls.length = 0;
		rows = await w.chat.paired.rows('personal');
		assert.deepEqual(calls, ['sessions.files'], 'nothing changed: nothing fetched');
		await fsp.appendFile(path.join(folder, `${SID}.jsonl`), userLine('u2', 'a2', 'again', cwd));
		calls.length = 0;
		rows = await w.chat.paired.rows('personal');
		assert.deepEqual(calls, ['sessions.files', 'session.ends']);
		// bookkeeping appended to an idle chat (no message) does not move it: its time is its last real message, not the file's
		const msgTime = rows[0].lastModified;
		await new Promise((r) => setTimeout(r, 30));
		await fsp.appendFile(path.join(folder, `${SID}.jsonl`), line({ type: 'cost-state', sessionId: SID, timestamp: new Date(Date.now() + 60_000).toISOString() }));
		rows = await w.chat.paired.rows('personal');
		assert.equal(rows[0].lastModified, msgTime);
		w.loop.stop();
		await until(() => !w.machines.online.has(w.st.machine), 5000, 'offline');
		rows = await w.chat.paired.rows('personal');
		assert.equal(rows.length, 1); assert.equal(rows[0].offline, true);
	} finally { await w.done(); }
});

test('listing a machine\'s chats also copies their whole transcripts here, in the background, for search (issue #31)', async () => {
	const w = await world();
	try {
		const cwd = WIN ? 'C:\\Users\\lab\\proj' : '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), file = path.join(folder, `${SID}.jsonl`);
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(file, userLine('u1', null, 'find the zebra', cwd) + botLine('a1', 'u1', 'x'.repeat(200 << 10), cwd) + botLine('a2', 'a1', 'the end', cwd));
		await w.chat.paired.rows('personal'); await w.m.copies.warming;
		const copy = await w.m.searchFile(SID);
		assert.ok(copy && !copy.startsWith(w.claudeDir), 'a copy in build\'s cache'); assert.deepEqual(await fsp.readFile(copy), await fsp.readFile(file));
		const listed = await w.chat.paired.rows('personal'), { ChatManager } = await import('../lib/chat.mjs');
		const rows = await ChatManager.prototype.searchRows.call({ list: async () => listed.map((r) => ({ id: r.sessionId, machine: r.machine })), pathFor: () => null, paired: w.chat.paired }, false);
		assert.equal(rows.find((r) => r.id === SID)?.file, copy, 'search reads the copy');
	} finally { await w.done(); }
});

test('an attachment over a frame\'s 16 MiB reaches the machine in pieces, whole; a small one in one call (issue #36)', async () => {
	const w = await world();
	try {
		const { PIECE } = await import('../lib/remote-machine.mjs');
		const calls = []; const orig = w.m.call.bind(w.m); w.m.call = (method, p, o) => { if (method.startsWith('upload.')) calls.push(method); return orig(method, p, o); }; // only the upload: a health probe ('info') may land mid-upload on a busy box
		const big = crypto.randomBytes(2 * PIECE + 12345);
		const where = await w.m.put(SID, 'big video.mp4', big);
		assert.ok(where.startsWith(path.join(w.root, 'agent')), where); assert.equal(path.basename(where), 'big_video.mp4');
		assert.ok((await fsp.readFile(where)).equals(big), 'the same bytes');
		assert.deepEqual(calls, ['upload.part', 'upload.part', 'upload.part']);
		assert.deepEqual((await fsp.readdir(path.dirname(where))).filter((f) => f.includes('.part-')), [], 'no piece file left');
		calls.length = 0;
		assert.ok((await fsp.readFile(await w.m.put(SID, 'small.txt', Buffer.from('hi')))).equals(Buffer.from('hi'))); assert.deepEqual(calls, ['upload.put']);
		// an agent from before pieces: a clear refusal, not a frame error
		w.m.call = async (method) => { if (method === 'upload.part') throw Object.assign(new Error('no method upload.part'), { code: 'ENOMETHOD' }); return {}; };
		await assert.rejects(w.m.put(SID, 'big.bin', big), (e) => e.status === 409 && /older build agent/.test(e.message));
	} finally { await w.done(); }
});

test('upload.part refuses pieces out of order and drops an aborted upload', async () => {
	const w = await world();
	try {
		const part = 'ab'.repeat(8), base = { session: SID, name: 'x.bin', part };
		await w.m.call('upload.part', { ...base, at: 0, data: Buffer.from('12345').toString('base64') });
		await assert.rejects(w.m.call('upload.part', { ...base, at: 3, data: 'AA==' }), (e) => e.code === 'EORDER');
		await assert.rejects(w.m.call('upload.part', { ...base, part: '../x', at: 0, data: '' }), (e) => e.code === 'EBADID');
		const dir = path.join(w.root, 'agent', 'uploads', SID);
		assert.equal((await fsp.readdir(dir)).length, 1);
		await w.m.call('upload.part', { ...base, abort: true });
		assert.deepEqual(await fsp.readdir(dir), []);
	} finally { await w.done(); }
});

test('ChatManager lists a remote chat with its machine and opens its history from the machine', async () => {
	const w = await world();
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const cwd = '/home/lab/proj';
		const folder = path.join(w.claudeDir, 'projects', '-home-lab-proj');
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'from the lab', cwd) + botLine('a1', 'u1', 'hello from the lab', cwd));
		const store = new Store(path.join(w.root, 'meta.json'));
		const mgr = new ChatManager({ store, dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } });
		mgr.paired = w.chat.paired;
		const rows = await mgr.list({});
		const row = rows.find((r) => r.id === SID);
		assert.ok(row, 'the remote chat is listed');
		assert.equal(row.machine, w.st.machine); assert.equal(row.offline, false); assert.equal(row.project, 'proj');
		const v = await mgr.view(SID);
		assert.equal(v.machine, w.st.machine);
		const texts = v.events.filter((e) => e.t === 'user' || e.t === 'assistant').map((e) => JSON.stringify(e));
		assert.ok(texts.some((t) => t.includes('from the lab')) && texts.some((t) => t.includes('hello from the lab')), 'history came from the machine');
	} finally { await w.done(); }
});

test('a chat found on a machine and touched here stays on that machine, offline, after a restart while the machine is away', async () => {
	const w = await world();
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const cwd = '/home/lab/proj', folder = path.join(w.claudeDir, 'projects', '-home-lab-proj'), file = path.join(w.root, 'meta.json');
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'from the lab', cwd) + botLine('a1', 'u1', 'hello from the lab', cwd));
		const boot = () => { const store = new Store(file), mgr = new ChatManager({ store, dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } }); mgr.paired = w.chat.paired; return { store, mgr }; };
		const one = boot();
		await one.mgr.list({}); // found, not in the store yet
		one.store.upsertSession(SID, { pins: [], origin: 'adopted', cwd }); // a write with no View open: the last list says where it is
		assert.equal(one.store.session(SID).machine, w.st.machine, 'written from the list');
		delete one.store.data.sessions[SID];
		const v1 = await one.mgr.view(SID); await one.mgr.pin(v1, true); // the first write of an open chat's entry
		assert.equal(one.store.session(SID).machine, w.st.machine, 'written with the pin');
		one.store.upsertSession('00000000-0000-4000-8000-000000000001', { origin: 'adopted', cwd: w.root });
		assert.ok(!('machine' in one.store.session('00000000-0000-4000-8000-000000000001')), 'a chat on this computer gets none');
		one.store.session(SID).createdAt = Date.now() - 2 * 86400_000; // not the "created, never spoken to" that is dropped after a day
		assert.ok(one.store.flush());

		w.loop.stop(); await until(() => !w.machines.online.has(w.st.machine), 5000, 'offline');
		for (const mux of w.machines.links.values()) (await mux).close('test');
		w.chat.paired.byId.clear(); // build restarted: what the machine last listed is gone too
		const two = boot();
		const row = (await two.mgr.list({})).find((r) => r.id === SID);
		assert.ok(row, 'still in the list'); assert.equal(row.machine, w.st.machine); assert.equal(row.offline, true); assert.equal(row.pinned, true);
		assert.ok(two.store.session(SID), 'its entry is kept');
		const v2 = await two.mgr.view(SID);
		assert.equal(v2.machine, w.st.machine, 'not a chat on this computer'); assert.equal(v2.historyMissing, true, 'read again once the machine is back');
		await assert.rejects(two.mgr.machineOf(v2).checkCwd(v2.cwd, v2), (e) => e.status === 503 && e.code === 'EMACHINEOFFLINE'); // what a message sent now is told
	} finally { await w.done(); }
});

test('a machine that is connected but does not answer is shown offline, its chats with it, and comes back when it answers; a running chat goes on', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world(), seen = [];
	const { ChatManager } = await import('../lib/chat.mjs'); const { Store } = await import('../lib/store.mjs');
	try {
		const id = w.st.machine, cwd = '/home/lab/proj', folder = path.join(w.claudeDir, 'projects', '-home-lab-proj'); await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'from the lab', cwd) + botLine('a1', 'u1', 'hello', cwd));
		const mgr = new ChatManager({ store: new Store(path.join(w.root, 'meta.json')), dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } }); mgr.paired = w.chat.paired;
		assert.equal((await mgr.list({})).find((r) => r.id === SID).offline, false);
		const p = w.m.spawner('chat', {})({ command: 'claude', args: [], cwd: w.work, env: {} }), out = lines(p); await once(p, 'spawn');
		Object.assign(w.machines, { checkMs: 120, recheckMs: 150 }); w.m.slowMs = 60; w.machines.on('presence', (x) => seen.push(x.online));
		const amux = w.loop.mux, real = amux.methods.get('cwd.check'); let held = true; const never = new Promise(() => {});
		amux.handle('cwd.check', (a) => (held ? never : real(a))); // what a held file read looks like from here
		w.m.call('cwd.check', { path: w.work }, { timeoutMs: 5000 }).catch(() => {});
		await until(() => !w.m.online, 3000, 'shown offline'); assert.deepEqual(seen, [false]);
		mgr.listCache = mgr.listing = null; const row = (await mgr.list({})).find((r) => r.id === SID); assert.equal(row.machine, id, 'not a chat on this computer'); assert.equal(row.offline, true);
		p.stdin.write('still here\n'); await until(() => out.some((o) => o.echo === 'still here'), 3000, 'the running chat'); assert.equal(p.reconnects || 0, 0, 'over the same link'); assert.equal(w.loop.mux, amux);
		await new Promise((r) => setTimeout(r, 500)); assert.equal(w.m.online, false, 'still offline while it does not answer');
		held = false; await until(() => w.m.online, 3000, 'back'); assert.deepEqual(seen, [false, true]);
		p.stdin.end(); await once(p, 'exit');
	} finally { await w.done(); }
});
test('a link that went dead under a connected machine is made again; a slow answer alone changes nothing', async () => {
	const w = await world(), seen = [];
	try {
		await w.m.call('cwd.check', { path: w.work }); // the link is made by the first call
		Object.assign(w.machines, { checkMs: 150, recheckMs: 150 }); w.m.slowMs = 50; w.machines.on('presence', (x) => seen.push(x.online));
		w.loop.mux.handle('slow', () => new Promise((r) => setTimeout(() => r('done'), 300)));
		assert.equal(await w.m.call('slow', {}), 'done'); await new Promise((r) => setTimeout(r, 100)); assert.deepEqual(seen, [], 'it answered the check');
		const old = w.loop.mux; old._serve = async () => {}; // takes every request, answers none
		w.m.call('cwd.check', { path: w.work }, { timeoutMs: 400 }).catch(() => {});
		await until(() => w.loop.mux && w.loop.mux !== old, 5000, 'a fresh link'); await until(() => w.m.online, 5000, 'online');
		assert.equal((await w.m.call('cwd.check', { path: w.work })).dir, true);
	} finally { await w.done(); }
});

/* ---------- milestone 5: surviving disconnects ---------- */
function lines(p) {
	const out = []; let buf = '';
	p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
	return out;
}
const dropAgent = (w) => w.relay.agents.get(`${w.machines.identity.id}:${w.st.machine}`).ws.close('test: the network dropped');

test('a dropped connection mid-output loses nothing and repeats nothing; input sent meanwhile arrives once', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const p = w.m.spawner('chat', {})({ command: 'claude', args: [], cwd: w.work, env: {} });
		const out = lines(p);
		await once(p, 'spawn');
		p.stdin.write('burst 40\n');
		await until(() => out.some((o) => o.tick >= 5), 5000, 'first ticks');
		const resumed = once(p, 'resumed');
		dropAgent(w);
		p.stdin.write('while away\n'); // written while the link is down
		await resumed;
		await until(() => out.some((o) => o.tick === 40) && out.some((o) => o.echo === 'while away'), 10_000, 'everything after the resume');
		const ticks = out.filter((o) => o.tick).map((o) => o.tick);
		assert.deepEqual(ticks, Array.from({ length: 40 }, (_, i) => i + 1), 'every tick once, in order');
		assert.equal(out.filter((o) => o.echo === 'while away').length, 1);
		assert.ok(p.reconnects >= 1);
		p.stdin.end();
		const [code] = await once(p, 'exit'); assert.equal(code, 0);
	} finally { await w.done(); }
});

test('a process build no longer knows (build restarted) is stopped when build connects again; a resume of it then fails cleanly', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const p = w.m.spawner('chat', {})({ command: 'claude', args: [], cwd: w.work, env: {} });
		await once(p, 'spawn');
		const key = p.key;
		w.m.procs.delete(p); // as if build restarted: it no longer has this process
		p._resume = async () => {}; // and nothing here resumes it
		dropAgent(w);
		await until(async () => { try { await (await w.machines.connect(w.st.machine)).call('ping', {}); return true; } catch { return false; } }, 8000, 'a new link');
		await new Promise((r) => setTimeout(r, 200)); // claude.keep runs right after the link
		const mux = await w.machines.connect(w.st.machine);
		const s = mux.open('claude.resume', { key, out: 0 });
		const [d] = await once(s, 'data');
		assert.equal(String.fromCharCode(d[0]), 'F'); assert.match(JSON.parse(d.subarray(5)).error, /no longer on this machine/);
	} finally { await w.done(); }
});

test('a machine that stays away past the resume window ends the process as a failure, not a hang', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const { RemoteProcess } = await import('../lib/remote-machine.mjs');
		let first = true;
		const p = new RemoteProcess(async () => { if (first) { first = false; return w.m.mux(); } throw new Error('offline'); }, { args: [], cwd: w.work, env: {} }, { resumeMs: 1500 });
		let err = null; p.on('error', (e) => { err = e; });
		await once(p, 'spawn');
		dropAgent(w);
		const code = await new Promise((r) => p.once('exit', r));
		assert.equal(code, 1); assert.match(err.message, /stayed unreachable/);
	} finally { await w.done(); }
});

/* ---------- milestone 6: actions that move transcripts ---------- */
test('a rewind to the first message sets the transcript aside on the machine; Move moves a remote chat there, never to another account', async () => {
	const w = await world();
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const cwd = '/home/lab/proj', folder = path.join(w.claudeDir, 'projects', '-home-lab-proj');
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'q', cwd) + botLine('a1', 'u1', 'a', cwd));
		const store = new Store(path.join(w.root, 'meta.json'));
		const mgr = new ChatManager({ store, dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } });
		mgr.paired = w.chat.paired;
		store.upsertSession(SID, { cwd, machine: w.st.machine, origin: 'build' });
		const v = await mgr.view(SID);
		await assert.rejects(mgr.move(v, { account: 'work' }), (e) => e.status === 409 && /cannot move to another account/.test(e.message));
		await assert.rejects(mgr.move(v, { cwd: '/home/lab/gone' }), /does not exist on Lab PC/, 'the new folder must exist on the machine');
		// moved on the machine: into the new folder's projects dir, its cwd lines rewritten (the shelve below finds it there by id)
		await mgr.move(v, { cwd: w.work });
		const moved = path.join(w.claudeDir, 'projects', w.work.replace(/[^a-zA-Z0-9]/g, '-'), `${SID}.jsonl`);
		assert.ok((await fsp.readFile(moved, 'utf8')).includes(`"cwd":${JSON.stringify(w.work)}`) && !(await fsp.stat(path.join(folder, `${SID}.jsonl`)).then(() => true, () => false)));
		assert.equal(v.cwd, w.work); assert.equal(store.session(SID).cwd, w.work);
		const shelved = await mgr.shelveTranscript(v);
		assert.ok(shelved && shelved.includes(`${path.sep}rewound${path.sep}`));
		assert.equal(await fsp.stat(path.join(folder, `${SID}.jsonl`)).then(() => true, () => false), false, 'gone from projects/ on the machine');
		assert.equal(await fsp.readFile(shelved, 'utf8').then((t) => t.includes('"q"'), () => false), true, 'kept under rewound/');
	} finally { await w.done(); }
});

test('a fork of a remote chat is a chat on the same machine, its transcript written there', async () => {
	const w = await world();
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const cwd = '/home/lab/proj', folder = path.join(w.claudeDir, 'projects', '-home-lab-proj');
		await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'q', cwd) + botLine('a1', 'u1', 'a', cwd));
		const store = new Store(path.join(w.root, 'meta.json'));
		const mgr = new ChatManager({ store, dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } });
		mgr.paired = w.chat.paired;
		store.upsertSession(SID, { cwd, machine: w.st.machine, origin: 'build' });
		const id = (await mgr.fork(await mgr.view(SID))).id;
		assert.equal(store.session(id).machine, w.st.machine, 'the fork keeps its machine');
		assert.equal((await mgr.view(id)).machine, w.st.machine);
		assert.ok(await fsp.stat(path.join(folder, `${id}.jsonl`)).then(() => true, () => false), 'its transcript is on the machine');
	} finally { await w.done(); }
});

test('a remote chat\'s terminal is a shell on the machine, in the chat\'s folder', { skip: WIN && 'no pty on Windows agents yet' }, async () => {
	const { spawn } = await import('node:child_process');
	const w = await world();
	try {
		const cmd = await w.m.termCommand(w.work, { cols: 80, rows: 24 });
		assert.match(cmd[1], /machine-pty\.mjs$/); assert.equal(cmd[3], 'Lab PC');
		const pane = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
		let out = '';
		pane.stdout.on('data', (d) => { out += d; });
		await until(() => out.length > 0 || pane.exitCode != null, 8000, 'a prompt');
		pane.stdin.write('echo "here:$(pwd):$((40+2))"\n');
		const real = await fsp.realpath(w.work);
		await until(() => out.includes(`here:${real}:42`) || out.includes(`here:${w.work}:42`), 8000, 'the command\'s output');
		pane.stdin.write('exit\n');
		await until(() => pane.exitCode != null, 8000, 'the pane to end');
		assert.match(out, /the shell on Lab PC ended/);
	} finally { await w.done(); }
});

test('a machine\'s VS Code: build asks its agent; no VS Code there is an answer, not an error', async () => {
	const was = process.env.BUILD_AGENT_CODE; process.env.BUILD_AGENT_CODE = path.join(os.tmpdir(), 'no-such-code');
	const w = await world();
	try {
		const v = await w.chat.machineCode.view(w.st.machine);
		assert.deepEqual([v.name, v.online, v.found.cli, v.found.configured, v.target], ['Lab PC', true, null, false, null]);
		await assert.rejects(w.chat.machineCode.act(w.st.machine, 'start', 'lab'), /not installed/);
	} finally { await w.done(); if (was == null) delete process.env.BUILD_AGENT_CODE; else process.env.BUILD_AGENT_CODE = was; }
});

test('the file viewer reads a remote chat\'s files on its machine, only inside the folders it shares, never the agent\'s key', async () => {
	const prev = process.env.BUILD_AGENT_ROOTS;
	const w0 = await fsp.mkdtemp(path.join(os.tmpdir(), 'remote-roots-'));
	process.env.BUILD_AGENT_ROOTS = os.tmpdir(); // the test's folders live in the temp folder, not in home
	const w = await world();
	try {
		await fsp.writeFile(path.join(w.work, 'notes.md'), '# from the lab\n');
		const f = await w.m.fileInfo(path.join(w.work, 'notes.md'), { len: 1000 });
		assert.equal(f.type, 'f'); assert.equal(f.data.toString(), '# from the lab\n'); assert.equal(f.host, 'Lab PC');
		const rel = await w.m.fileInfo('notes.md', { len: 1000, cwd: w.work });
		assert.equal(rel.data.toString(), '# from the lab\n', 'a relative path is taken in the chat folder');
		const d = await w.m.fileInfo(w.work, {});
		assert.equal(d.type, 'd'); assert.ok(d.entries.some((e) => e.name === 'notes.md'));
		await assert.rejects(w.m.fileInfo(path.join(w.work, 'missing.txt'), {}), (e) => e.status === 404);
		await assert.rejects(w.m.fileInfo(path.join(w.root, 'agent', 'identity.json'), { len: 100 }), (e) => e.status === 403, 'the agent\'s key is never served');
		const chunks = []; const res = { write: (b) => { chunks.push(b); return true; }, end: () => {}, once: () => {} };
		await w.m.pipeBytes(path.join(w.work, 'notes.md'), 2, 5, res);
		assert.equal(Buffer.concat(chunks).toString(), 'from');
		if (process.platform !== 'win32') {
			process.env.BUILD_AGENT_ROOTS = w.work; // a world whose only shared folder is the work folder
			const w2 = await world();
			try {
				await fsp.writeFile(path.join(w2.work, 'ok.txt'), 'ok');
				await assert.rejects(w2.m.fileInfo('/etc/hosts', { len: 10 }), (e) => e.status === 403);
				// the temp folders are shared as on build itself (screenshots, Claude Code's scratchpad), and ~ is this user's home
				const tmpFile = path.join(os.tmpdir(), `remote-tmp-${process.pid}.txt`); await fsp.writeFile(tmpFile, 'tmp');
				try { assert.equal((await w2.m.fileInfo(tmpFile, { len: 10 })).data.toString(), 'tmp'); } finally { await fsp.rm(tmpFile, { force: true }); }
				assert.equal((await w2.m.fileInfo('~', {})).type, 'd', '~ is the home folder, not a folder named ~ in the chat folder');
			} finally { await w2.done(); }
		}
	} finally { if (prev === undefined) delete process.env.BUILD_AGENT_ROOTS; else process.env.BUILD_AGENT_ROOTS = prev; await w.done(); await fsp.rm(w0, { recursive: true, force: true }); }
});

// a one-page PDF poppler reads (hand-written, offsets computed), for the page pictures a remote PDF now gets
function tinyPdf() {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>'];
	const stream = 'BT /F1 12 Tf 20 50 Td (lab) Tj ET'; objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	let out = '%PDF-1.4\n'; const at = [];
	objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}
// poppler (PDF pages) and vips (shrunk pictures) are on the maintainer's server and in the checks workflow; a contributor's machine may lack
// them, so those parts are skipped there rather than failing (as picsize.test does)
test('input that arrives with the opening of a claude stream is not lost', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'early-')), bin = path.join(root, 'cat'); await fsp.writeFile(bin, '#!/bin/sh\nexec cat\n', { mode: 0o755 });
	const procs = new ClaudeProcs({ bin: new Promise((r) => setTimeout(r, 30, bin)) }), s = new EventEmitter(), got = [];
	Object.assign(s, { write: (f) => { const x = parseFrame(f); got.push(x.letter + x.body); }, end() {}, reset(e) { got.push(`reset ${e}`); } });
	try {
		const up = procs.start(s, { key: 'a'.repeat(32), args: [], cwd: root }); s.emit('data', frame('I', 1, 'first ')); await up; s.emit('data', frame('I', 2, 'second')); s.emit('data', frame('E', 3));
		await until(() => got.some((x) => x[0] === 'X'), 5000, 'the exit');
		assert.equal(got.filter((x) => x[0] === 'O').map((x) => x.slice(1)).join(''), 'first second');
	} finally { procs.stopAll(); await fsp.rm(root, { recursive: true, force: true }); }
});

const onPath = (cmd, arg) => spawnSync(cmd, [arg], { stdio: 'ignore' }).error?.code !== 'ENOENT';
const hasPoppler = onPath('pdfinfo', '-v') && onPath('pdftoppm', '-v'), hasVips = onPath('vipsthumbnail', '--version');
test('a bare or relative name in a chat on a machine opens the file the chat worked on; its folder is never searched, and the machine still decides what may be read', async () => {
	const prev = process.env.BUILD_AGENT_ROOTS;
	process.env.BUILD_AGENT_ROOTS = path.join(os.tmpdir(), 'nothing-shared'); // os.tmpdir() itself is always shared
	const w = await world();
	try {
		const cwd = w.work, put = async (rel, text) => { const f = path.join(cwd, rel); await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, text); return f; };
		const deep = await put('van/docs/wet-area.md', '# wet\n'); await put('plans/roof.md', '# roof\n'); await put('here.md', '# here\n'); await put('plans/here.md', '# other\n');
		const folder = path.join(w.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); await fsp.mkdir(folder, { recursive: true });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), userLine('u1', null, 'edit it', cwd) + line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: SID, cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path: deep } }, { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: path.join(w.root, 'agent', 'identity.json') } }] } }));
		const v = { id: SID, cwd, account: 'personal', machine: w.st.machine }, home = os.homedir(), roots = FV.roots({ home, projects: w.root, tmp: '' });
		const chat = Object.assign(w.chat, { view: async () => v, machineOf: () => w.m, pathFor: () => null });
		const routes = filesRoutes({ chat, DATA: path.join(w.root, 'data'), HOME: home, PROJECTS: w.root, DEFAULT_ACCOUNT: 'personal', UUID: /^[0-9a-f-]{36}$/, REAL: (p) => p, FILE_ROOTS: roots, FILE_RULES: { home, roots }, HIDDEN: () => null });
		const run = (p) => routes.find((r) => r[1] === p)[2], res = () => { const r = { writeHead(c) { r.code = c; }, setHeader() {}, end(b) { r.body = b; } }; return r; };
		const open = async (p) => { const r = res(); try { await run('/api/file')({ req: { method: 'GET', headers: {} }, res: r, url: new URL(`http://x/api/file?session=${SID}&path=${encodeURIComponent(p)}`) }); } catch (e) { return { status: e.status }; } return JSON.parse(r.body); };
		const asked = [], info = w.m.fileInfo.bind(w.m); w.m.fileInfo = (p, o) => { asked.push(p); return info(p, o); };
		const wet = await open('wet-area.md'); assert.equal(wet.text, '# wet\n', 'the file its tools edited'); assert.equal(wet.path, `${w.st.machine}:${deep}`); assert.equal(wet.guessed, true);
		assert.equal((await open('docs/wet-area.md')).text, '# wet\n'); assert.equal((await open('wet-area.md:1')).line, 1);
		asked.length = 0; assert.equal((await open('roof.md')).status, 404, 'never named in the chat: not found');
		assert.deepEqual(asked, ['roof.md'], 'and no folder was opened to look for it (on a Mac, Desktop or Documents would hang the agent on a permission prompt)');
		const here = await open('here.md'); assert.equal(here.text, '# here\n', 'the chat\'s own folder first'); assert.ok(!here.guessed);
		assert.equal((await open('gone.md')).status, 404); assert.equal((await open('identity.json')).status, 404, 'the agent\'s key stays unreadable, however the chat named it');
		const q = Readable.from([Buffer.from(JSON.stringify({ session: SID, paths: ['wet-area.md', 'roof.md', 'gone.md'] }))]); Object.assign(q, { method: 'POST', headers: { 'content-type': 'application/json' } });
		const r = res(); await run('/api/files/check')({ req: q, res: r }); const st = JSON.parse(r.body).states;
		assert.deepEqual([st['wet-area.md'].ok, st['roof.md'].ok, st['gone.md'].ok], [true, false, false], 'the page\'s link check agrees with the viewer');
		assert.deepEqual([await chat.fileRef('wet-area.md', v), await chat.fileRef('here.md', v), await chat.fileRef('gone.md', v)], [null, path.join(cwd, 'here.md'), null], 'written out in full for another chat only where the chat wrote it, never the guess the viewer opens (lib/file-carry.mjs)');
		const mine = path.join(w.root, 'server.md'); await fsp.writeFile(mine, '# server\n');
		assert.equal((await open(`local:${mine}`)).text, '# server\n', 'local: is this server, also from a chat on a machine'); assert.equal((await open('local:/etc/hostname')).status, 403);
	} finally { if (prev === undefined) delete process.env.BUILD_AGENT_ROOTS; else process.env.BUILD_AGENT_ROOTS = prev; await w.done(); }
});

test('the viewer names a machine\'s files "<machine id>:<path>" so they open from any chat or none, and previews PDFs and pictures from a local copy', async () => {
	const prev = process.env.BUILD_AGENT_ROOTS; process.env.BUILD_AGENT_ROOTS = os.tmpdir();
	const w = await world();
	const data = path.join(w.root, 'data'), home = os.homedir();
	const roots = FV.roots({ home, projects: w.root, tmp: '' });
	const chat = Object.assign(w.chat, { view: async () => null, pathFor: () => null });
	const routes = filesRoutes({ chat, DATA: data, HOME: home, PROJECTS: w.root, DEFAULT_ACCOUNT: 'personal', UUID: /^[0-9a-f-]{36}$/, REAL: (p) => p, FILE_ROOTS: roots, FILE_RULES: { home, roots }, HIDDEN: () => null });
	const fileRoute = routes.find((r) => r[1] === '/api/file')[2];
	const srv = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); try { await fileRoute({ req, res, url }); } catch (e) { if (!res.headersSent) { res.writeHead(e.status || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } else res.destroy(); } });
	srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const base = `http://127.0.0.1:${srv.address().port}/api/file?path=`, id = w.st.machine;
	const get = (p, q = '') => fetch(base + encodeURIComponent(p) + q);
	try {
		await fsp.writeFile(path.join(w.work, 'notes.md'), '# from the lab\n');
		await fsp.writeFile(path.join(w.work, 'paper.pdf'), tinyPdf());
		// no session at all: the machine is in the path
		const md = await (await get(`${id}:${path.join(w.work, 'notes.md')}`)).json();
		assert.equal(md.kind, 'markdown'); assert.equal(md.text, '# from the lab\n'); assert.equal(md.machine, id); assert.equal(md.host, 'Lab PC');
		assert.equal(md.path, `${id}:${path.join(w.work, 'notes.md')}`, 'the answer names the file with its machine, for the back stack, pins and new tabs');
		const dir = await (await get(`${id}:${w.work}`)).json();
		assert.equal(dir.kind, 'dir'); assert.ok(dir.entries.some((e) => e.name === 'paper.pdf'));
		const lined = await (await get(`${id}:${path.join(w.work, 'notes.md')}:1`)).json();
		assert.equal(lined.line, 1, ':LINE still works after the machine part');
		// a PDF: page count from a local copy, page pictures, the outline (needs poppler)
		const pdf = await (await get(`${id}:${path.join(w.work, 'paper.pdf')}`)).json();
		assert.equal(pdf.kind, 'pdf');
		let png = Buffer.from('not a picture, only bytes for the raw and range checks');
		if (hasPoppler) {
			assert.equal(pdf.pages, 1, 'a remote PDF gets pages, so the viewer zooms pages instead of a browser frame');
			const page = await get(`${id}:${path.join(w.work, 'paper.pdf')}`, '&page=1&w=400');
			assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /png/);
			png = Buffer.from(await page.arrayBuffer());
			assert.equal((await (await get(`${id}:${path.join(w.work, 'paper.pdf')}`, '&outline=1')).json()).pages, 1);
			assert.equal((await fsp.readdir(path.join(data, 'cache', 'remote'))).length, 1, 'one local copy for all three');
		}
		// a picture asked for at a box comes back shrunk (needs poppler for the picture and vips to shrink it); raw without a box is the
		// file itself, streamed with ranges
		await fsp.writeFile(path.join(w.work, 'shot.png'), png);
		if (hasPoppler && hasVips) {
			const small = await get(`${id}:${path.join(w.work, 'shot.png')}`, '&raw=1&w=100&h=100');
			assert.equal(small.status, 200); const sb = Buffer.from(await small.arrayBuffer());
			assert.ok(sb.length > 0 && sb.length < png.length, `shrunk (${sb.length} < ${png.length})`);
		}
		const whole = await get(`${id}:${path.join(w.work, 'shot.png')}`, '&raw=1');
		assert.equal(Buffer.compare(Buffer.from(await whole.arrayBuffer()), png), 0);
		const part = await fetch(base + encodeURIComponent(`${id}:${path.join(w.work, 'notes.md')}`) + '&raw=1', { headers: { range: 'bytes=2-5' } });
		assert.equal(part.status, 206); assert.equal(await part.text(), 'from');
		// a browser that goes away mid-stream ends the read loop instead of waiting for a 'drain' that never comes
		await fsp.writeFile(path.join(w.work, 'big.bin'), Buffer.alloc(10 << 20, 7));
		let writes = 0; const res = { destroyed: false, writableEnded: false, write() { writes++; this.destroyed = true; return false; }, end() { this.writableEnded = true; }, once() {}, off() {} };
		await Promise.race([w.m.pipeBytes(path.join(w.work, 'big.bin'), 0, (10 << 20) - 1, res), new Promise((_, rej) => setTimeout(() => rej(new Error('pipeBytes kept waiting on a closed response')), 5000))]);
		assert.equal(writes, 1, 'one chunk, then it stopped');
	} finally { srv.close(); if (prev === undefined) delete process.env.BUILD_AGENT_ROOTS; else process.env.BUILD_AGENT_ROOTS = prev; await w.done(); }
});

test('a machine shares the folders its chats ran in, wherever they are, but never a whole disk', async () => {
	const claude = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-claude-'));
	try {
		const key = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
		const chatDir = path.join(path.parse(claude).root, 'srv', 'app');
		await fsp.mkdir(path.join(claude, 'projects', key(chatDir)), { recursive: true });
		assert.equal(await inChatFolder(path.join(chatDir, 'src', 'main.js'), claude), true);
		assert.equal(await inChatFolder(chatDir, claude), true);
		assert.equal(await inChatFolder(path.join(path.parse(claude).root, 'srv', 'other.txt'), claude), false);
		await fsp.mkdir(path.join(claude, 'projects', key(path.parse(claude).root)), { recursive: true }); // a chat once run in / (or C:\)
		assert.equal(await inChatFolder(path.join(path.parse(claude).root, 'etc', 'hosts'), claude), false);
		assert.equal(await inChatFolder('/anything', ''), false);
	} finally { await fsp.rm(claude, { recursive: true, force: true }); }
});

/* ---------- milestone 9: signing a machine in ---------- */
test('a machine is signed in to Claude from build: the link comes from claude on the machine, the code goes back to it', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const login = w.m.login();
		assert.deepEqual(await login.status().then((s) => [s.known, s.loggedIn]), [true, false]);
		const { url } = await login.start();
		assert.match(url, /^https:\/\/claude\.com\/oauth\/authorize\?/);
		await assert.rejects(login.finish('wrong'), (e) => e.restart === true && /did not accept that code/.test(e.message));
		await login.start();
		const st = await login.finish('good');
		assert.equal(st.loggedIn, true); assert.equal(st.email, 'lab@example.com');
	} finally { await w.done(); }
});

/* ---------- usage limits and accounts ---------- */
test('a machine is matched to the profile signed in to the same account; a chat there becomes that profile\'s, or is tracked on its own', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world({ profiles: async () => [{ name: 'personal', email: 'me@example.com' }, { name: 'work', email: 'LAB@example.com' }] });
	try {
		const view = { id: SID, account: 'personal', machine: w.st.machine };
		await w.m.checkCwd(w.work, view);
		assert.equal(view.payKey, `machine:${w.st.machine}`, 'signed out: nothing to match yet');
		await fsp.writeFile(w.bin + '.in', '1'); // the fake claude is now signed in as lab@example.com
		w.m.forgetAccount(); // as a sign-in through build does
		await w.m.checkCwd(w.work, view);
		assert.equal(view.account, 'work'); assert.equal(view.payKey, null); assert.equal(w.m.foreignAccount, null);
		const rowsAs = (await w.chat.paired.rows('personal')).every((r) => r.account === 'work');
		assert.ok(rowsAs, 'its chats are listed under the work profile');
		w.chat.paired.known = { at: Date.now(), list: [{ name: 'personal', email: 'me@example.com' }] }; w.m.forgetAccount();
		const v2 = { id: SID, account: 'personal', machine: w.st.machine };
		await w.m.checkCwd(w.work, v2);
		assert.equal(v2.account, 'personal', 'no profile uses that account: the chat keeps its profile'); assert.equal(v2.payKey, 'account:lab@example.com');
		assert.equal(w.m.foreignAccount, 'lab@example.com', 'and its chats show that account, not the profile');
	} finally { await w.done(); }
});

test('a spare login paying for a remote chat reaches its process; the server\'s own credentials never do', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const w = await world();
	try {
		const run = async (opts, env) => {
			const p = w.m.spawner('chat', opts)({ command: 'claude', args: [], cwd: w.work, env });
			const out = lines(p); await once(p, 'spawn'); await until(() => out.length, 5000, 'start line');
			p.stdin.end(); await new Promise((r) => p.once('exit', r)); return out[0].env;
		};
		assert.equal((await run({ pay: { login: 'spare:max2', token: 'sk-ant-oat01-spare', kind: 'oauth' } }, {})).oauth, 'sk-ant-oat01-spare');
		assert.equal((await run({}, { CLAUDE_CODE_OAUTH_TOKEN: 'server-own', ANTHROPIC_API_KEY: 'server-key' })).oauth, null);
	} finally { await w.done(); }
});

test('each machine lists its own projects: home, its projects folders, its chats\' folders; folders complete on the machine', async () => {
	const w = await world();
	const was = process.env.BUILD_AGENT_PROJECTS;
	try {
		const projs = path.join(w.root, 'projs');
		for (const d of ['beta', 'alpha', '.hidden']) await fsp.mkdir(path.join(projs, d), { recursive: true });
		process.env.BUILD_AGENT_PROJECTS = projs; // the agent runs in this process
		const mp = w.chat.machineProjects, id = w.st.machine;
		assert.deepEqual(mp.machines().map((m) => [m.id, m.name, m.online]), [[id, 'Lab PC', true]]);
		await mp.refresh(id);
		w.m.lastRows = [{ cwd: '/srv/older', lastModified: 1 }, { cwd: '/srv/newest', lastModified: 2 }];
		const list = mp.list();
		assert.deepEqual(list.map((p) => [p.name, p.path, p.machine, p.machineName]), [
			['Home', os.homedir(), id, 'Lab PC'], ['alpha', path.join(projs, 'alpha'), id, 'Lab PC'], ['beta', path.join(projs, 'beta'), id, 'Lab PC'],
			['newest', '/srv/newest', id, 'Lab PC'], ['older', '/srv/older', id, 'Lab PC']]);
		assert.equal(await mp.home(id), os.homedir());
		assert.deepEqual((await mp.complete(id, path.join(projs, 'al'))).map((f) => f.path), [path.join(projs, 'alpha')]);
		assert.deepEqual((await mp.complete(id, projs + path.sep)).map((f) => f.name), ['alpha', 'beta'], 'hidden folders only when typed');
		assert.deepEqual(await mp.complete(id, 'relative/path'), []);
		assert.equal(mp.resolve('lab pc').id, id); assert.equal(mp.resolve('Lab').id, id); assert.equal(mp.resolve('local'), null); assert.equal(mp.resolve('nowhere'), undefined);
		assert.equal(await w.chat.newMachineFor('personal'), 'local', 'no pick: this server');
		// offline: what it had, marked offline, and nothing is asked of it
		w.loop.stop(); await until(() => !w.machines.online.has(id), 5000, 'offline');
		assert.ok(mp.list().every((p) => p.offline) && mp.list().some((p) => p.name === 'alpha'));
	} finally { if (was == null) delete process.env.BUILD_AGENT_PROJECTS; else process.env.BUILD_AGENT_PROJECTS = was; await w.done(); }
});

test('the machine a profile\'s new chats start on: saved per profile, only a paired machine, "local" when it is gone', async () => {
	const { putNewMachine, newMachineFor } = await import('../lib/machine-projects.mjs');
	const P = {}, ev = {}, accounts = [{ name: 'personal' }, { name: 'work' }], ids = () => ['lab-pc-1a2b3c'];
	assert.equal(putNewMachine(P, {}, ev, { accounts, machineIds: ids }), false);
	assert.throws(() => putNewMachine(P, { newMachine: { account: 'nope', machine: 'local' } }, ev, { accounts, machineIds: ids }), /unknown account/);
	assert.throws(() => putNewMachine(P, { newMachine: { account: 'work', machine: 'other' } }, ev, { accounts, machineIds: ids }), /paired machine/);
	putNewMachine(P, { newMachine: { account: 'work', machine: 'lab-pc-1a2b3c' } }, ev, { accounts, machineIds: ids });
	assert.deepEqual(ev.newMachines, { work: 'lab-pc-1a2b3c' });
	assert.equal(newMachineFor(P, 'work', ids), 'lab-pc-1a2b3c'); assert.equal(newMachineFor(P, 'personal', ids), 'local');
	assert.equal(newMachineFor(P, 'work', () => []), 'local', 'a removed machine: back to this server');
	putNewMachine(P, { newMachine: { account: 'work', machine: 'local' } }, ev, { accounts, machineIds: ids });
	assert.deepEqual(P.newMachines, {});
});

test('agent updates: the bundle id covers every listed file; a swap keeps only the new files; build sends its own and a checkout refuses', async (t) => {
	const { readBundle, replaceBundle, idOf } = await import('../../agent/bundle-id.mjs');
	const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
	const own = await readBundle(repo);
	assert.ok(own && own.files.some((f) => f.path === 'agent/handlers.mjs') && own.files.some((f) => f.path === 'runner/windows/build-mcp.mjs'));
	const changed = own.files.map((f) => (f.path === 'agent/pty.mjs' ? { ...f, data: Buffer.concat([f.data, Buffer.from('\n')]) } : f));
	assert.notEqual(idOf(changed), own.id, 'one byte changes the id');
	// the swap, on a copy of an install
	const root = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-upd-')), 'app');
	try {
		for (const f of own.files) { await fsp.mkdir(path.dirname(path.join(root, f.path)), { recursive: true }); await fsp.writeFile(path.join(root, f.path), f.data); }
		await fsp.writeFile(path.join(root, 'agent', 'stale.mjs'), 'old');
		await replaceBundle(root, changed);
		assert.equal((await readBundle(root)).id, idOf(changed));
		assert.equal(await fsp.stat(path.join(root, 'agent', 'stale.mjs')).then(() => true, () => false), false, 'files no longer listed are gone');
		await assert.rejects(replaceBundle(root, [...changed, { path: '../evil.mjs', data: Buffer.from('x') }]), /outside its list/);
	} finally { await fsp.rm(path.dirname(root), { recursive: true, force: true }); }
	// build → agent over the channel: the test agent runs from this checkout, which it never overwrites
	// ...only because a checkout has .git. Run from an export (pkg-check's export-tests, an unpacked release) there is none, and the agent
	// would really update itself: it replaced the whole exported tree with its 17 files (2026-12-18, pkg-check of PRs #2-#4). Skipped there.
	if (!(await fsp.stat(path.join(repo, '.git')).then(() => true, () => false))) { t.diagnostic('not a git checkout: the update over the channel would replace this tree; skipped'); return; }
	const w = await world();
	try {
		const { AgentUpdater } = await import('../lib/agent-update.mjs');
		const fake = await fsp.mkdtemp(path.join(os.tmpdir(), 'build-root-'));
		for (const f of changed) { await fsp.mkdir(path.dirname(path.join(fake, f.path)), { recursive: true }); await fsp.writeFile(path.join(fake, f.path), f.data); }
		const logs = [], u = new AgentUpdater({ remotes: () => w.chat.paired, root: fake, retryMs: 60_000, log: (l) => logs.push(l) });
		assert.equal((await w.m.call('info', {})).bundle, own.id, 'the agent says which code it runs');
		await until(async () => { await u.onLink(w.st.machine); return u.state.get(w.st.machine) !== 'busy'; }, 10_000, 'the account check to end'); // build\'s claude auth status right after the link
		assert.match(u.state.get(w.st.machine), /development checkout/); u.stop();
		const same = new AgentUpdater({ remotes: () => w.chat.paired, root: repo, log: () => {} });
		await same.onLink(w.st.machine); assert.equal(same.state.get(w.st.machine), 'current'); same.stop();
		await fsp.rm(fake, { recursive: true, force: true });
	} finally { await w.done(); }
});

/* ---------- desktops on machines (agent/desktop.mjs, lib/machine-desk.mjs) ---------- */
test('machine desktops: the action language is checked the same as on the build host', async () => {
	const { normalize } = await import('../../agent/desktop.mjs');
	assert.deepEqual(normalize([{ click: [1, 2], button: 'right', double: true }, { type: 'hi' }, { key: 'ctrl+l' }, { scroll: 'down', at: [3, 4] }, { wait: 99999 }]).map((x) => x.k), ['click', 'type', 'key', 'scroll', 'wait']);
	assert.throws(() => normalize([]), /non-empty/); assert.throws(() => normalize([{ click: [1] }]), /click needs/);
	assert.throws(() => normalize([{ key: 'ctrl+l; rm -rf /' }]), /key names/); assert.throws(() => normalize([{ fly: true }]), /unknown action/);
	assert.throws(() => normalize(Array(101).fill({ wait: 1 })), /at most 100/);
});

const HAS_XVNC = !WIN && (await import('node:child_process')).spawnSync('which', ['Xvnc']).status === 0;
test('machine desktops: a virtual desktop on a Linux machine starts, is listed, takes screenshots and actions, streams VNC, and stops', { skip: !HAS_XVNC && 'needs TigerVNC (Xvnc), xauth, xdotool and ffmpeg' }, async () => {
	const w = await world();
	const { machineDriver } = await import('../lib/machine-desk.mjs');
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mdesk-'));
	const D = { recs: new Map(), dir, sock: (id) => path.join(dir, `${id}.sock`), changed() {}, touch() {}, pubViewers: new Map(), paired: () => w.chat.paired };
	const drv = machineDriver(D);
	let rec;
	try {
		rec = await drv.start(w.st.machine, { width: 640, height: 480, session: 'chat-1' });
		assert.match(rec.id, new RegExp(`^m-${w.st.machine}\\.3\\d\\d$`)); assert.equal(rec.virtual, true); assert.match(rec.env.DISPLAY, /^:3\d\d$/);
		await drv.sync();
		assert.ok(D.recs.has(rec.id), 'the agent lists it'); assert.equal(drv.caps(rec).stop, 'end'); assert.equal(drv.pub(rec).vnc, true);
		const jpg = await drv.shot(rec, {});
		assert.deepEqual([jpg[0], jpg[1]], [0xff, 0xd8], 'a JPEG'); assert.deepEqual([rec.width, rec.height], [640, 480]);
		const small = await drv.shot(rec, { width: 320 }); assert.ok(small.length < jpg.length || small.length > 0);
		const done = await drv.act(rec, [{ move: [10, 10] }, { click: [20, 20] }, { type: 'hi' }, { key: 'Return' }, { scroll: 'down', amount: 1 }], { shot: true });
		assert.deepEqual(done.slice(0, 5), ['moved to 10,10', 'clicked 20,20', 'typed 2 characters', 'pressed Return', 'scrolled down 1']); assert.ok(done.picture?.length);
		await drv.ensure(rec);
		const hello = await new Promise((res, rej) => { const s = net.connect(D.sock(rec.id)); s.once('data', (b) => { res(b.toString('latin1')); s.destroy(); }); s.once('error', rej); setTimeout(() => rej(new Error('no RFB greeting')), 5000); });
		assert.match(hello, /^RFB 003\.00\d\n/, 'the live view reaches the desktop\'s VNC server through the channel');
		await drv.kill(rec); await drv.gone(rec); D.recs.delete(rec.id);
		await drv.sync(); assert.ok(!D.recs.has(rec.id), 'stopped on the machine: no longer listed');
		rec = null;
	} finally { if (rec) { await drv.kill(rec).catch(() => {}); await drv.gone(rec).catch(() => {}); } await w.done(); await fsp.rm(dir, { recursive: true, force: true }); }
});

test('a compacted chat on a paired machine shows what came before its compaction too (lib/pre-compact.mjs reads build\'s copy)', async () => {
	const w = await world();
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const cwd = '/home/lab/proj', folder = path.join(w.claudeDir, 'projects', '-home-lab-proj');
		await fsp.mkdir(folder, { recursive: true });
		const L = (o) => JSON.stringify({ sessionId: SID, cwd, timestamp: new Date().toISOString(), isSidechain: false, ...o });
		await fsp.writeFile(path.join(folder, `${SID}.jsonl`), [
			L({ type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'before the compaction' } }),
			L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', model: 'x', content: [{ type: 'text', text: 'old answer' }] } }),
			L({ type: 'system', subtype: 'compact_boundary', uuid: 'b1', parentUuid: null, logicalParentUuid: 'a1', compactMetadata: { trigger: 'auto', preTokens: 1 } }),
			L({ type: 'user', uuid: 's1', parentUuid: 'b1', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } }),
			L({ type: 'user', uuid: 'u2', parentUuid: 's1', message: { role: 'user', content: 'after the compaction' } }),
		].join('\n') + '\n');
		const store = new Store(path.join(w.root, 'meta.json'));
		const mgr = new ChatManager({ store, dataDir: path.join(w.root, 'data'), warmCwd: w.root, query: () => { throw new Error('no claude here'); } });
		mgr.paired = w.chat.paired;
		store.upsertSession(SID, { cwd, machine: w.st.machine, origin: 'build' });
		const v = await mgr.view(SID);
		const said = v.events.filter((e) => e.t === 'user').map((e) => e.text);
		assert.ok(said.includes('before the compaction'), `the earlier message is shown (got ${JSON.stringify(said)})`);
		assert.ok(said.includes('after the compaction'));
		assert.ok(said.indexOf('before the compaction') < said.indexOf('after the compaction'), 'in order');
	} finally { await w.done(); }
});
