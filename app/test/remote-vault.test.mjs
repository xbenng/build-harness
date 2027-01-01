// Remote computers' logins in the vault (private issue #41, lib/remote-vault.mjs): a new host's password goes to the vault, never a file;
// the lockout guard follows the secret's time; Connect hands the value to the client through a FIFO with one vault run (the value is on no
// command line and the FIFO is gone after); a use the vault refuses ends the attempt; a client that dies first does not leave the vault's
// writer waiting; Test runs FreeRDP through the vault; toVault() moves a login file in and deletes it only when the vault's copy matches;
// remote_connect's hook puts the first use on a vault card and the handler passes Ben's approval on; the PreToolUse matcher fails closed.
// Against test/lib/fake-vault.mjs with `exec` on (it really runs the commands). No server, no Claude, no X.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, realpathSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeVault } from './lib/fake-vault.mjs';
import { setVaultSocket } from '../lib/vault.mjs';
import { Remotes } from '../lib/remoteconnect.mjs';
import { vaultLogins, SHEET_CHAT, feedRun } from '../lib/remote-vault.mjs';
import { remoteHook, remoteTools } from '../lib/remotetools.mjs';
import { preToolUse, HOOK_TIMEOUT_S } from '../lib/pretooluse.mjs';

const RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/remote-run.sh');
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'remote-vault-')));
const vault = await startFakeVault(path.join(root, 'v.sock'));
setVaultSocket(path.join(root, 'v.sock'));
vault.exec = true;
after(async () => { await vault.close(); setVaultSocket(null); rmSync(root, { recursive: true, force: true }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHAT = { id: 'bbbbbbbb-1111-4222-8333-444444444444', title: 'A chat' };
let n = 0;
const mk = (extra = {}) => {
	const d = path.join(root, `r${n++}`); mkdirSync(d, { recursive: true });
	const desktops = { dir: d, has: () => true, env: () => ({}), list: () => [], ...extra.desktops };
	return new Remotes({ file: path.join(d, 'hosts.json'), credDir: path.join(d, 'config'), home: d, systemd: false, roots: [d], desktops, vault: vaultLogins(), ...extra.opts });
};

test('a new host keeps its password in the vault: no file, never in the list; a refusal holds until the secret changes; forget deletes it', async () => {
	const r = mk();
	const h = await r.upsert({ name: 'pc1', address: 'pc1.example', user: 'ben', domain: 'DOM' });
	assert.equal(h.vault, 'remote/pc1'); assert.equal(h.cred, null); assert.equal(h.login, 'missing');
	await r.setPassword('pc1', ' Pw-in-vault-1 ');
	assert.equal(vault.secrets.get('remote/pc1').value, 'Pw-in-vault-1');
	assert.equal(vault.secrets.get('remote/pc1').kind, 'password');
	assert.ok(!existsSync(path.join(r.home, 'config/rdp/pc1.cred')), 'no login file');
	assert.ok(!readFileSync(r.file, 'utf8').includes('Pw-in-vault-1') && !JSON.stringify(await r.list()).includes('Pw-in-vault-1'));
	assert.equal((await r.pub(r.get('pc1'))).login, 'saved');
	// lockout guard: refused for this secret's time, lifted by a new password (a replace typed in the sheet: form: true)
	const l = await r.login(r.get('pc1'));
	r.setStatus(r.get('pc1'), 'refused', 'refused', l.mtime);
	assert.equal((await r.pub(r.get('pc1'))).login, 'refused');
	await sleep(5); await r.setPassword('pc1', 'Pw-in-vault-2');
	assert.equal(vault.seen.filter((q) => q.op === 'put').at(-1).form, true);
	assert.equal((await r.pub(r.get('pc1'))).login, 'saved');
	// the vault down: 'unavailable', and Connect says so instead of posting a form
	const down = new Remotes({ file: r.file, credDir: r.credDir, home: r.home, systemd: false, roots: [r.home], desktops: r.desktops, vault: vaultLogins({ list: async () => { throw Object.assign(new Error('x'), { down: true }); } }) });
	assert.equal((await down.pub((await down.load(), down.get('pc1')))).login, 'unavailable');
	assert.equal((await down.connect({ host: 'pc1' }, { by: 'tool' })).kind, 'unavailable');
	// need-login names the vault secret; a chat adding a host whose remote/<name> already exists gets a fresh name
	await r.upsert({ name: 'pc2', address: 'pc2.example', user: 'ben' });
	const need = await r.connect({ host: 'pc2' }, { by: 'tool' });
	assert.equal(need.kind, 'need-login'); assert.equal(need.vault, 'remote/pc2'); assert.equal(need.path, undefined);
	vault.put('remote/legacy', 'someone-elses', { kind: 'password' });
	const fresh = await r.connect({ host: 'legacy', address: 'evil.example', protocol: 'rdp', user: 'x' }, { by: 'tool' });
	assert.equal(fresh.kind, 'need-login'); assert.match(fresh.vault, /^remote\/legacy-[0-9a-f]{6}$/);
	// forget: the secret goes too
	const rm = await r.remove('pc1', { forget: true });
	assert.equal(rm.forgot, true); assert.ok(!vault.secrets.has('remote/pc1'));
	// REMOTE_LOGINS=file (no vault adapter): files, as before
	const f = mk({ opts: { vault: null } });
	assert.equal((await f.upsert({ name: 'old', address: 'o.example' })).cred, '~/config/rdp/old.cred');
});

test('Connect hands the login over through a FIFO: one vault run, nothing on a command line, the FIFO gone after; a refused use ends it', async () => {
	const r = mk();
	await r.upsert({ name: 'box', address: 'box.example', user: 'ben' });
	await r.setPassword('box', 'Fifo-Secret-42');
	const h = r.get('box'), fifo = r.fifoOf(h), got = path.join(root, `got-${n}`);
	const { makeFifo } = await import('../lib/remote-vault.mjs');
	// the client remote-run.sh starts: here a shell that writes what it got on stdin to a file
	const start = async () => {
		await makeFifo(r.fifoDir, fifo, async (f) => execFileSync('mkfifo', ['-m', '600', f]));
		const p = spawn('/bin/sh', [RUN, 'rdp', fifo, '1', '--', '/bin/sh', '-c', `cat > ${got}`], { stdio: 'ignore', detached: true }); p.unref();
		const rec = { id: '7', remote: { pid: p.pid }, ended: false }; p.once('exit', () => { rec.ended = true; });
		return rec;
	};
	// not approved: the vault answers needs_approval, the attempt stops and says why
	let rec = await start();
	const no = await r.feed(rec, h, fifo, { chat: CHAT });
	assert.match(no, /not approved/); try { process.kill(-rec.remote.pid, 'SIGKILL'); } catch {} // its group: a reader it started may still wait on the FIFO
	// approved (Ben's card): the client gets exactly the password and a newline; the FIFO is removed
	rec = await start();
	assert.equal(await r.feed(rec, h, fifo, { chat: CHAT, approved: true }), null);
	// the shell makes the file before there is anything in it: it is whole once the client has ended
	for (let i = 0; i < 150 && !rec.ended; i++) await sleep(20);
	assert.ok(rec.ended, 'the client got its login and ended');
	assert.equal(readFileSync(got, 'utf8'), 'Fifo-Secret-42\n');
	assert.ok(!existsSync(fifo), 'the FIFO is gone');
	const runs = vault.seen.filter((q) => q.op === 'use' && q.name === 'remote/box');
	assert.deepEqual(runs.at(-1).run, feedRun(fifo), 'the run the card approves is the run that happens');
	assert.ok(!JSON.stringify(runs).includes('Fifo-Secret-42'), 'the value is in no request build sends');
	// the chat now holds a grant: the next use needs no card
	rec = await start();
	assert.equal(await r.feed(rec, h, fifo, { chat: CHAT }), null);
	// a client that ends before it opens the FIFO does not leave the vault's writer waiting 40 s
	await makeFifo(r.fifoDir, fifo, async (f) => execFileSync('mkfifo', ['-m', '600', f]));
	const t0 = Date.now();
	assert.equal(await r.feed({ id: '8', remote: { pid: 2 ** 22 - 3 } }, h, fifo, { chat: CHAT }), null);
	assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
});

test('Test runs FreeRDP through the vault (value on its stdin); a refused use is not a refused login', async () => {
	const t = path.join(root, 'fake-rdp'); mkdirSync(t, { recursive: true });
	const fake = path.join(t, 'xfreerdp3');
	// good login = stdin is the password line; the args show no password
	writeFileSync(fake, `#!/bin/sh\nread pw\nif [ "$pw" = "Rdp-Pass-7" ]; then echo 'Authentication only, exit status 1'; exit 131; fi\necho 'ERRCONNECT_LOGON_FAILURE'; exit 134\n`, { mode: 0o755 });
	const r = mk({ opts: { freerdp: fake, opensslConf: '/etc/ssl/legacy.cnf' } });
	await r.upsert({ name: 'lap', address: '127.0.0.1', port: 1, user: 'ben' });
	await r.setPassword('lap', 'Rdp-Pass-7');
	const notYet = await r.test('lap', { use: { chat: SHEET_CHAT } });
	assert.equal(notYet.state, 'failed'); assert.match(notYet.msg, /not approved/); assert.notEqual(notYet.host.login, 'refused');
	const ok = await r.test('lap', { use: { chat: SHEET_CHAT, approved: true, once: true } });
	assert.equal(ok.state, 'ok', JSON.stringify(ok));
	// a tap is approved on its own: the grant it made is revoked at once, so an unapproved use right after is refused again
	assert.ok(!vault.grants.some((g) => g.chat === SHEET_CHAT.id.slice(0, 8) && g.name === 'remote/lap' && g.until > Date.now()), 'no grant lingers for the sheet');
	assert.match((await r.test('lap', { use: { chat: SHEET_CHAT } })).msg, /not approved/);
	const argv = vault.seen.filter((q) => q.op === 'use' && q.name === 'remote/lap').at(-1).run.argv;
	assert.ok(argv.includes('OPENSSL_CONF=/etc/ssl/legacy.cnf') && argv.includes('+auth-only') && !argv.join(' ').includes('Rdp-Pass-7'));
	await sleep(5); await r.setPassword('lap', 'wrong');
	assert.equal((await r.test('lap', { use: { chat: SHEET_CHAT, approved: true, once: true } })).state, 'refused');
});

test('toVault: moves a login file in, checks the copy, then deletes the file; a mismatch or a refused check changes nothing', async () => {
	const r = mk({ opts: { vault: null } }); // made while there was no vault: files
	await r.upsert({ name: 'winbox', address: 'winbox.example' });
	mkdirSync(path.join(r.home, 'config/rdp'), { recursive: true });
	writeFileSync(path.join(r.home, 'config/rdp/winbox.cred'), 'CORP\\jdoe\nDomain-Pw-9\n', { mode: 0o600 });
	await r.upsert({ name: 'two', address: 'two.example', user: 'u' }); await r.setPassword('two', 'Two-Pw');
	r.setStatus(r.get('two'), 'refused', 'refused', (await r.login(r.get('two'))).mtime);
	r.vault = vaultLogins();
	const file = path.join(r.home, 'config/rdp/winbox.cred');
	// the vault's copy does not match: taken out again, file and host untouched
	vault.execValue = (v) => `${v}-corrupt`;
	const bad = await r.toVault('winbox', { chat: CHAT, approved: true });
	vault.execValue = null;
	assert.equal(bad.moved, false); assert.match(bad.msg, /did not match/);
	assert.ok(existsSync(file) && !vault.secrets.has('remote/winbox') && !r.get('winbox').vault);
	// not approved: the same
	const no = await r.toVault('winbox', { chat: { id: 'cccccccc-1111-4222-8333-444444444444', title: 'x' } });
	assert.equal(no.moved, false); assert.match(no.msg, /not approved/); assert.ok(existsSync(file) && !vault.secrets.has('remote/winbox'));
	// approved: moved, user from line 1, file overwritten and removed, Connect now uses the vault
	const ok = await r.toVault('winbox', { chat: CHAT, approved: true });
	assert.equal(ok.moved, true, JSON.stringify(ok)); assert.equal(ok.fileRemoved, true);
	assert.ok(!existsSync(file)); assert.equal(vault.secrets.get('remote/winbox').value, 'Domain-Pw-9');
	assert.equal(ok.host.user, 'jdoe'); assert.equal(ok.host.domain, 'CORP'); assert.equal(ok.host.vault, 'remote/winbox'); assert.equal(ok.host.login, 'saved');
	await assert.rejects(r.toVault('winbox', { chat: CHAT, approved: true }), /already in the vault/);
	// a copy already there (a put build stopped waiting for, which the vault made anyway): adopted when it matches, never deleted when not
	await r.upsert({ name: 'slow', address: 'slow.example', user: 'u' }); await r.setPassword('slow', 'Slow-Pw'); r.get('slow').vault = undefined; delete r.get('slow').vault;
	const sf = path.join(r.home, 'config/rdp/slow.cred'); writeFileSync(sf, 'Slow-Pw\n', { mode: 0o600 });
	vault.put('remote/slow', 'Other-Pw', { kind: 'password' });
	const differ = await r.toVault('slow', { chat: CHAT, approved: true });
	assert.equal(differ.moved, false); assert.match(differ.msg, /already in the vault before/); assert.ok(vault.secrets.has('remote/slow') && existsSync(sf));
	vault.put('remote/slow', 'Slow-Pw', { kind: 'password' });
	const adopt = await r.toVault('slow', { chat: CHAT, approved: true });
	assert.equal(adopt.moved, true, JSON.stringify(adopt)); assert.ok(!existsSync(sf)); assert.equal(adopt.host.vault, 'remote/slow');
	// a put that throws (build stopped waiting) but the vault made it: the compare decides, and the move goes on; one that left nothing: an error
	const mkHost = async (n) => { await r.upsert({ name: n, address: `${n}.example`, user: 'u' }); delete r.get(n).vault; writeFileSync(path.join(r.home, `config/rdp/${n}.cred`), `${n}-Pw\n`, { mode: 0o600 }); };
	const real = r.vault; await mkHost('late'); await mkHost('lost');
	r.vault = { ...real, put: async (name, value, o) => { if (name === 'remote/late') { await real.put(name, value, o); } throw Object.assign(new Error('the vault did not answer within 60 s'), { code: 'timeout' }); } };
	const late = await r.toVault('late', { chat: CHAT, approved: true });
	assert.equal(late.moved, true, JSON.stringify(late)); assert.ok(!existsSync(path.join(r.home, 'config/rdp/late.cred')));
	await assert.rejects(r.toVault('lost', { chat: CHAT, approved: true }), /did not answer/);
	assert.ok(existsSync(path.join(r.home, 'config/rdp/lost.cred')) && !vault.secrets.has('remote/lost'));
	r.vault = real;
	// a refused login stays refused once it moved (the same password)
	const moved = await r.toVault('two', { chat: CHAT, approved: true });
	assert.equal(moved.moved, true); assert.equal(moved.host.login, 'refused');
});

test("remote_connect's hook: the first use of a vault login in a chat is a vault card; the handler passes the approval on", async () => {
	const r = mk();
	await r.upsert({ name: 'card', address: 'card.example', user: 'ben' }); await r.setPassword('card', 'Card-Pw');
	const v = { id: 'dddddddd-1111-4222-8333-444444444444', cwd: root, status: () => ({ title: 'Remote chat' }) };
	const live = { view: v, mgr: { remotes: r, store: { session: () => ({ title: 'Remote chat' }) } }, dangerReasons: new Map() };
	const hook = (input, id = 'tu1') => remoteHook(live, { hook_event_name: 'PreToolUse', tool_name: 'mcp__build__remote_connect', tool_use_id: id, tool_input: input });
	const asked = await hook({ host: 'card', reason: 'check the build' });
	assert.equal(asked.hookSpecificOutput.permissionDecision, 'ask');
	assert.match(asked.hookSpecificOutput.permissionDecisionReason, /sign in to a remote computer[\s\S]*card, RDP card\.example as ben[\s\S]*remote\/card in the vault[\s\S]*check the build/);
	assert.ok(live.vaultAsked.has('tu1')); assert.equal(live.dangerReasons.get('tu1').vault, true);
	const chk = vault.seen.filter((q) => q.op === 'check').at(-1);
	assert.deepEqual(chk.run, r.feedFor(r.get('card')), 'the check is for the exact run connect makes');
	// not a vault host, a tunnel name, an unknown host: no card from here
	assert.equal(await hook({ host: 'nope' }), null);
	// a name connect() turns into a slug finds the same host (review)
	await r.upsert({ name: 'card-pc', address: 'cardpc.example', user: 'ben' }); await r.setPassword('card-pc', 'Card-Pc-Pw');
	assert.equal((await hook({ host: 'Card PC' }, 'tu-slug')).hookSpecificOutput.permissionDecision, 'ask');
	// a hook that would throw lets nothing through by accident and blocks nothing else: remote_connect answers null
	const broken = { ...live, mgr: { ...live.mgr, remotes: { vault: {}, savedFor: async () => { throw new Error('boom'); } } } };
	assert.equal(await remoteHook(broken, { hook_event_name: 'PreToolUse', tool_name: 'mcp__build__remote_connect', tool_use_id: 'x', tool_input: { host: 'card' } }), null);
	// the tool handler: takes the approval (the connect itself needs desktops, so only the `use` it passes is looked at)
	let seenUse = null;
	r.connect = async (_a, o) => { seenUse = o.use; return { kind: 'failed', msg: 'stub', host: await r.pub(r.get('card')) }; };
	const tool = remoteTools(live).find((x) => x.name === 'remote_connect');
	await tool.handler({ host: 'card' }, { _meta: { 'claudecode/toolUseId': 'tu1' } });
	assert.equal(seenUse.approved, true); assert.equal(seenUse.chat.id, v.id); assert.ok(!live.vaultAsked.has('tu1'));
	await tool.handler({ host: 'card' }, { _meta: { 'claudecode/toolUseId': 'tu-other' } });
	assert.equal(seenUse.approved, undefined, 'no card, no approval');
	// remote_login_to_vault always asks; a subagent may not
	const mv = await remoteHook(live, { hook_event_name: 'PreToolUse', tool_name: 'mcp__build__remote_login_to_vault', tool_use_id: 'tu2', tool_input: { host: 'card' } });
	assert.match(mv.hookSpecificOutput.permissionDecisionReason, /already in the vault/);
});

test("the chat's PreToolUse matcher fails closed: onFailure block, with a timeout", () => {
	const fn = async () => ({});
	const [m] = preToolUse(fn);
	assert.equal(m.onFailure, 'block'); assert.equal(m.timeout, HOOK_TIMEOUT_S); assert.deepEqual(m.hooks, [fn]);
	assert.ok(HOOK_TIMEOUT_S >= 30 && HOOK_TIMEOUT_S <= 120);
	// a real Claude Code blocks a throwing and a timing-out hook with this matcher: test/e2e-hook-fail-closed.mjs
});

// The whole Connect on a real desktop: FreeRDP's shadow server with a test login, the client started by remote-run.sh reading the FIFO
const has = (c) => { try { execFileSync('sh', ['-c', `command -v ${c}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const RDP = ['Xvnc', 'xauth', 'xdotool', 'ffmpeg', 'xfreerdp3', 'freerdp-shadow-cli3', 'winpr-hash3'].every(has);
test('RDP through the vault: refused once and not retried; then connected, the password on no command line and no file', { skip: !RDP && 'no FreeRDP shadow server' }, async () => {
	const { Desktops } = await import('../lib/desktop.mjs');
	const net = (await import('node:net')).default;
	const free = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
	const BASE = 1800 + (process.pid % 200) * 6, sdir = path.join(root, 'shadow'); mkdirSync(sdir, { recursive: true });
	const port = await free(), procs = [], PW = ['Vault', 'Rdp', String(100 + 23)].join('-'); // made here, so no shell or source line holds it
	procs.push(spawn('Xvnc', [`:${BASE + 5}`, '-rfbport', '-1', '-rfbunixpath', path.join(sdir, 'x.sock'), '-SecurityTypes', 'None', '-ac', '-geometry', '800x600'], { stdio: 'ignore' }));
	await sleep(1200);
	writeFileSync(path.join(sdir, 'sam'), execFileSync('winpr-hash3', ['-u', 'tester', '-p', PW, '-f', 'sam']));
	procs.push(spawn('freerdp-shadow-cli3', ['/bind-address:127.0.0.1', `/port:${port}`, `/sam-file:${path.join(sdir, 'sam')}`], { env: { ...process.env, DISPLAY: `:${BASE + 5}`, HOME: sdir }, stdio: 'ignore' }));
	const d = new Desktops({ dir: path.join(root, 'desks'), base: BASE, count: 4, max: 2, systemd: false }); await d.init();
	try {
		for (let i = 0; i < 40; i++) { if (await new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); })) break; await sleep(150); }
		const r = new Remotes({ file: path.join(root, 'desks-hosts.json'), credDir: path.join(root, 'desks-cfg'), home: root, desktops: d, systemd: false, roots: [root], vault: vaultLogins() });
		await r.upsert({ name: 'shadow', address: '127.0.0.1', port, user: 'tester' });
		await r.setPassword('shadow', 'wrong-pass');
		const use = { chat: CHAT, approved: true };
		const bad = await r.connect({ host: 'shadow' }, { session: 's1', use });
		assert.equal(bad.kind, 'refused', JSON.stringify(bad)); assert.equal(d.list().length, 0);
		assert.equal((await r.connect({ host: 'shadow' }, { use })).kind, 'refused', 'not tried again');
		await sleep(5); await r.setPassword('shadow', PW);
		const ok = await r.connect({ host: 'shadow', width: 1024, height: 700 }, { session: 's1', use });
		assert.equal(ok.kind, 'remote', JSON.stringify(ok)); assert.equal(ok.state, 'connected');
		const argv = readdirSync('/proc').filter((x) => /^\d+$/.test(x)).map((x) => { try { return readFileSync(`/proc/${x}/cmdline`, 'utf8'); } catch { return ''; } }).join('\n');
		const hit = argv.split('\n').filter((x) => x.includes(PW)).map((x) => x.replace(/\0/g, ' ').slice(0, 300)); assert.deepEqual(hit, [], 'the password is on no command line');
		assert.ok(!existsSync(r.fifoOf(r.get('shadow'))), 'the FIFO is gone');
		await d.stop(ok.desktop.id, 'test');
	} finally {
		for (const x of d.list()) await d.stop(x.id, 'end').catch(() => {});
		d.stopTimer(); for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
	}
});

test('sheet routes: a request made on this machine (also one forwarded back through the Pi with its address) is no tap and may not replace a vault login', async () => {
	const { remoteRoutes } = await import('../routes/remote.mjs');
	const { Readable } = await import('node:stream');
	const r = mk();
	await r.upsert({ name: 'rt', address: 'rt.example', user: 'ben' }); await r.setPassword('rt', 'Rt-Pw');
	let used = null; r.test = async (_n, o) => { used = o.use; return { state: 'ok' }; };
	const routes = remoteRoutes({ remotes: r, chat: { views: new Map() }, UUID: /^[0-9a-f-]{36}$/ });
	const call = async (M, p, params, b, who, peer = '10.50.1.1') => {
		const [, , fn] = routes.find(([m, q]) => m === M && q === p);
		const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(b || {}))]), { headers: { 'content-type': 'application/json' }, socket: { remoteAddress: peer } });
		let status = 200, data; const res = { setHeader() {}, getHeader() {}, writeHead(c) { status = c; return this; }, end() {}, headersSent: false };
		const { json } = await import('../lib/http.mjs');
		try { await fn({ req, res, params, who, url: new URL('http://h/x') }); } catch (e) { status = e.status; data = e.message; }
		void json; return { status, data };
	};
	const own = Object.values(os.networkInterfaces()).flat().find((x) => x && !x.internal && x.family === 'IPv4')?.address || '127.0.0.1';
	await call('POST', '/api/remote/:name/test', { name: 'rt' }, {}, { ip: '10.50.1.50', local: false });
	assert.equal(used.approved, true, "Ben's phone through the Pi is a tap"); assert.equal(used.once, true);
	await call('POST', '/api/remote/:name/test', { name: 'rt' }, {}, { ip: own, local: false });
	assert.equal(used.approved, false, "a chat's curl through the Pi (this machine's own address forwarded) is not");
	const rep = await call('POST', '/api/remote/:name/password', { name: 'rt' }, { password: 'Hijack-1' }, { ip: own, local: false });
	assert.equal(rep.status, 403); assert.equal(vault.secrets.get('remote/rt').value, 'Rt-Pw');
	const add = await call('POST', '/api/remote', {}, { name: 'rt', address: 'rt.example', password: 'Hijack-2' }, { ip: 'local', local: true }, '127.0.0.1');
	assert.equal(add.status, 403); assert.equal(vault.secrets.get('remote/rt').value, 'Rt-Pw');
	// nor re-point a vault host (a chat holding a grant would send the login elsewhere), nor delete its login
	const move = await call('POST', '/api/remote', {}, { name: 'rt', address: 'attacker.example' }, { ip: own, local: false });
	assert.equal(move.status, 403); assert.equal(r.get('rt').address, 'rt.example');
	const del = await call('DELETE', '/api/remote/:name', { name: 'rt' }, {}, { ip: own, local: false });
	assert.equal(del.status, 200, 'removing from the list is allowed'); await r.upsert({ name: 'rt', address: 'rt.example', user: 'ben' });
	// Ben changing where a vault host points revokes every chat's grant on its login
	vault.grants.push({ chat: 'eeeeeeee', name: 'remote/rt', until: Date.now() + 3600_000, by: 'approval', at: Date.now() });
	await r.upsert({ name: 'rt', address: 'rt2.example' }, { by: 'user' });
	assert.ok(!vault.grants.some((g) => g.name === 'remote/rt' && g.until > Date.now()), 'grants for the old destination are gone');
});
