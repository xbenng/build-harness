// Control socket + MCP tools (tools/build-mcp.mjs) against a THROWAWAY instance it starts itself: `node app/test/build-ctl.test.mjs`.
// The instance has a (fake) passkey and LOCK_LOCAL=1, so TCP callers are locked out and only the socket gets in. No Claude turn is run.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };

const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-ctl-'); mkdirSync(`${D}/data`); mkdirSync(`${D}/scratch`); mkdirSync(`${D}/claude`);
writeFileSync(`${D}/data/auth.json`, JSON.stringify({ passkeys: [{ id: 'fake', publicKey: '', counter: 0, transports: [], deviceName: 'x', createdAt: 1 }] }));
// a port the OS says is free now (a random pick from 9 collided when several worktrees ran the suite at once)
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SOCK = `${D}/ctl.sock`, PORT = await freePort(), PORT2 = await freePort();
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT']) delete env[k];
// one account with an EMPTY config dir: the instance does not list (and the first request does not read) every real transcript
env.ACCOUNTS = `personal:${D}/claude`;
const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PUBLIC_ORIGIN: 'https://build.example', PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: '/srv/projects/build-harness/scratch', RESTRICT_CWD: D, BUILD_CTL_SOCKET: SOCK, LOCK_LOCAL: '1', VOICE_NOTIFY: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
// detached, so a Ctrl-C on the test no longer reaches the instance: kill its whole group however this process ends
const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
process.on('exit', () => group('SIGKILL'));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { group('SIGKILL'); process.exit(130); });
let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
// ready as soon as both lines are out (event-driven, not a 100 ms poll); 10 s at most
await new Promise((r) => { const t = setTimeout(r, 10000); const f = () => { if (/control socket/.test(log) && /build on /.test(log)) { clearTimeout(t); srv.stdout.off('data', f); srv.stderr.off('data', f); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); f(); });

const raw = (opts, body) => new Promise((resolve) => { const r = http.request(opts, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s })); }); r.on('error', (e) => resolve({ status: 0, body: e.code })); r.end(body); });
const viaSock = (p, o = {}) => raw({ socketPath: SOCK, path: p, method: 'GET', ...o });
const viaTcp = (p, o = {}) => raw({ host: '127.0.0.1', port: PORT, path: p, method: 'GET', ...o });

try {
	// the second instance boots while the checks below run; it only has to find this one's socket taken
	const second = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PUBLIC_ORIGIN: 'https://build.example', PORT: String(PORT2), HOST: '127.0.0.1', DATA_DIR: `${D}/data2`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: D, BUILD_CTL_SOCKET: SOCK }, stdio: ['ignore', 'pipe', 'pipe'] });
	let l2 = ''; const inUse = new Promise((r) => { const t = setTimeout(r, 5000); const f = (c) => { l2 += c; if (/in use by another instance/.test(l2)) { clearTimeout(t); r(); } }; second.stdout.on('data', f); second.stderr.on('data', f); second.once('exit', r); });
	console.log('-- auth path');
	check('socket exists, mode 0600', (statSync(SOCK).mode & 0o777) === 0o600);
	check('TCP is locked out (passkey exists, LOCK_LOCAL=1)', (await viaTcp('/api/sessions')).status === 401);
	check('socket is let in', (await viaSock('/api/sessions')).status === 200);
	check('socket may not manage passkeys', (await viaSock('/api/auth/state')).status === 403);
	check('socket may not approve a danger prompt', (await viaSock(`/api/sessions/00000000-0000-4000-8000-000000000000/respond`, { method: 'POST' })).status === 403);
	const Z = '00000000-0000-4000-8000-000000000000';
	for (const sfx of ['/respond/', '/%72espond', '/secret/']) check(`socket refuses ${sfx} (decoded segments, architecture review)`, (await viaSock(`/api/sessions/${Z}${sfx}`, { method: 'POST' })).status === 403);
	const mk = await raw({ socketPath: SOCK, path: '/api/sessions', method: 'POST', headers: { 'content-type': 'application/json' } }, JSON.stringify({ cwd: `${D}/scratch` }));
	const sid = (() => { try { return JSON.parse(mk.body).id; } catch { return ''; } })();
	const patch = (b) => raw({ socketPath: SOCK, path: `/api/sessions/${sid}`, method: 'PATCH', headers: { 'content-type': 'application/json' } }, JSON.stringify(b));
	check('socket created a real session for the PATCH checks', mk.status === 201 && /^[0-9a-f-]{36}$/.test(sid), mk.body);
	check('socket refuses PATCH {mode} with exactly 403', (await patch({ mode: 'bypassPermissions' })).status === 403);
	check('socket still allows PATCH {title}', (await patch({ title: 'ctl patch ok' })).status === 200);
	const rawGet = (target, sock) => new Promise((resolve) => { const c = sock ? net.connect(sock) : net.connect(PORT, '127.0.0.1'); let s = ''; c.on('data', (d) => (s += d)); c.on('close', () => resolve(s)); c.on('error', () => resolve('')); c.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`); });
	check('GET // on the socket answers 400, no crash', /^HTTP\/1.1 400/.test(await rawGet('//', SOCK)));
	check('GET // on TCP does not crash the server', (await rawGet('//')).startsWith('HTTP/1.1 4') && (await viaSock('/healthz')).status === 200);
	check('browsers (Origin header) are refused on the socket', (await viaSock('/api/sessions', { headers: { origin: 'https://evil.example' } })).status === 403);
	await inUse; second.kill();
	check('a second instance does not steal a live socket', /in use by another instance/.test(l2) && (await viaSock('/healthz')).status === 200);

	console.log('-- MCP server (stdio) -> socket');
	const mcp = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...env, PUBLIC_ORIGIN: 'https://build.example', BUILD_CTL_SOCKET: SOCK, CLAUDE_CODE_SESSION_ID: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
	let buf = ''; const waiting = new Map(); let nid = 0;
	mcp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
	const rpc = (method, params) => new Promise((res) => { const id = ++nid; waiting.set(id, res); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
	const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.result.content[0].text; return { err: Boolean(r.result.isError), v: r.result.isError ? t : JSON.parse(t) }; };
	const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
	check('initialize', init.result.serverInfo.name === 'build');
	const names = (await rpc('tools/list')).result.tools.map((t) => t.name);
	check('old hand-off tools are gone (send replaced them, 2026-12-11)', !['dispatch', 'new_chat', 'send_message', 'send_message_with_reply'].some((n) => names.includes(n)), names.join(','));
	check('tools listed', ['list_chats', 'chat_status', 'rename_chat', 'set_model', 'set_effort', 'pin_chat', 'send', 'get_reply', 'get_chat_summary', 'ask_chat'].every((n) => names.includes(n)), names.join(','));

	// an empty chat to work on (agents can no longer make one: send needs text, 2026-12-11), straight over the socket
	const made = JSON.parse((await raw({ socketPath: SOCK, path: '/api/sessions', method: 'POST', headers: { 'content-type': 'application/json' } }, JSON.stringify({ cwd: `${D}/scratch` }))).body || '{}');
	check('an empty chat over the socket', /^[0-9a-f-]{36}$/.test(made.id || ''), JSON.stringify(made).slice(0, 200));
	const id = made.id;
	// send to "new": a chat with its first message; the started block (2026-11-30) the transcript links from
	const nc = await call('send', { to: 'new', project: 'scratch', text: 'hello from the ctl test' });
	check('send to "new" names the chat: id, url, started {id, title, link}', !nc.err && /^[0-9a-f-]{36}$/.test(nc.v.id) && nc.v.started?.id === nc.v.id && 'title' in nc.v.started && nc.v.started.link === nc.v.url && /^https?:\/\/[^/]+\/#\/s\/[0-9a-f-]{36}$/.test(nc.v.url), nc.err ? nc.v : JSON.stringify(nc.v));
	check('send to "new" with an unknown project is an error naming the choices', (await call('send', { to: 'new', project: 'nope', text: 'hi' })).err);
	check('send to "new" without project is an error', /needs project/.test((await call('send', { to: 'new', text: 'hi' })).v));
	check('send to a chat with project is an error', /only with to "auto" or "new"/.test((await call('send', { to: id, text: 'hi', project: 'scratch' })).v));
	check('send to "auto" with track: false is an error', /always tracked/.test((await call('send', { to: 'auto', text: 'hi', track: false })).v));
	check('send to "auto" with reply is an error', /only with to: a chat id/.test((await call('send', { to: 'auto', text: 'hi', reply: true })).v));
	check('send background without reply is an error', /only with reply: true/.test((await call('send', { to: id, text: 'hi', background: true })).v));
	const sc = await call('send', { chat: id, text: 'hi' });
	check('send with chat instead of to is an error suggesting to', sc.err && /did you mean to\?/.test(sc.v), String(sc.v));
	// track: true on a named chat: a board card in Doing on that chat, listed in recent_updates
	const tr = await call('send', { to: nc.v.id, text: 'a tracked follow-up', track: true });
	check('send with track: true makes a board card on that chat', !tr.err && tr.v.tracked === true && /^[0-9a-f]{8}$/.test(tr.v.card || '') && tr.v.sent === true, tr.err ? tr.v : JSON.stringify(tr.v).slice(0, 300));
	const ru = await call('recent_updates', { since: 1 });
	check('…and recent_updates lists it', !ru.err && ru.v.updates.some((u) => u.card === tr.v.card && u.chat === nc.v.id), JSON.stringify(ru.v).slice(0, 300));
	const rn = await call('rename_chat', { chat: id, title: 'ctl test title' });
	check('rename_chat', !rn.err && rn.v.title === 'ctl test title', JSON.stringify(rn.v));
	check('set_effort', !(await call('set_effort', { chat: id, effort: 'low' })).err);
	check('pin_chat', (await call('pin_chat', { chat: id })).v?.pinned === true);
	// 2026-11-30: tools about one other chat link it (linked {id, title, link}; the page draws "Open chat" from it), lists link each row
	const isLinked = (v, t) => v?.linked?.id === id && v.linked.link === `https://build.example/#/s/${id}` && (t === undefined || v.linked.title === t);
	check('rename_chat links the chat, with its new title', isLinked(rn.v, 'ctl test title'), JSON.stringify(rn.v));
	const pn = await call('pin_chat', { chat: id, pinned: false }); await call('pin_chat', { chat: id });
	check('pin_chat links the chat', isLinked(pn.v), JSON.stringify(pn.v));
	const st = await call('chat_status', { chat: id });
	check('chat_status (one chat) links it', isLinked(st.v, 'ctl test title'), JSON.stringify(st.v));
	check('chat_status (one chat)', !st.err && st.v.title === 'ctl test title' && st.v.state && st.v.effort === 'low', JSON.stringify(st.v));
	check('chat_status (build-wide)', Array.isArray((await call('chat_status', {})).v.chats));
	const ls = await call('list_chats', { q: 'ctl test' });
	check('list_chats finds it', ls.v.chats.some((s) => s.id === id && s.pinned), JSON.stringify(ls.v).slice(0, 300));
	check('list_chats rows each carry a link', ls.v.chats.length && ls.v.chats.every((s) => s.link === `https://build.example/#/s/${s.id}`), JSON.stringify(ls.v.chats[0]));
	const lt = await call('list_chats', { since: '1h', by: 'created' });
	check('list_chats by time (created in the last hour) has it, with times', lt.v.chats.some((s) => s.id === id && s.created && s.last && s.ago), JSON.stringify(lt.v).slice(0, 300));
	check('list_chats until long ago leaves it out', !(await call('list_chats', { until: '2020-01-01' })).v.chats.some((s) => s.id === id));
	check('list_chats with an unreadable time is an error', (await call('list_chats', { since: 'blah' })).err);
	const gq = await call('list_chats', { query: 'ctl test' });
	check('list_chats with a guessed parameter (query) is an error suggesting q', gq.err && /did you mean q\?/.test(gq.v), String(gq.v));
	const one = await call('list_chats', { limit: 1 });
	check('list_chats limit 1: matched is the true total, with a more note when cut', !one.err && one.v.shown === 1 && (one.v.matched === 1 ? !one.v.more : /more not shown/.test(one.v.more || '')), JSON.stringify(one.v).slice(0, 300));
	check('"this chat" without a session id is a clear error', (await call('set_model', { model: 'haiku' })).err);
	check('send refuses a malformed target', (await call('send', { to: 'x', text: 'hi' })).err);
	check('send reply refuses a malformed target', (await call('send', { to: 'x', text: 'hi', reply: true })).err);
	check('send refuses empty text', (await call('send', { to: id, text: '  ', reply: true })).err);
	const gr = await call('get_reply', { chat: id, ask: 'abcde12345', timeout_s: 0 });
	check('get_reply on an ask that was never sent: unknown, at once', !gr.err && gr.v.status === 'unknown', JSON.stringify(gr.v));
	check('get_reply links the chat', isLinked(gr.v), JSON.stringify(gr.v));
	check('get_reply with a bad ask id is an error', (await call('get_reply', { chat: id, ask: '../x', timeout_s: 0 })).err);
	check('/reply over TCP is refused', [401, 403].includes((await viaTcp(`/api/sessions/${id}/reply?ask=abcde12345`)).status));
	check('/ask refuses the calling chat as its own target', (await raw({ socketPath: SOCK, path: `/api/sessions/${id}/ask`, method: 'POST', headers: { 'content-type': 'application/json' } }, JSON.stringify({ text: 'hi', from: id }))).status === 400);
	// background replies (lib/bgreply.mjs): need the calling chat; /watch is socket-only and refuses an ask it cannot find
	check('send reply background outside a build chat is an error', /inside a build chat/.test((await call('send', { to: id, text: 'hi', reply: true, background: true })).v));
	check('get_reply background outside a build chat is an error', (await call('get_reply', { chat: id, ask: 'abcde12345', background: true })).err);
	const post = (p, b) => raw({ socketPath: SOCK, path: p, method: 'POST', headers: { 'content-type': 'application/json' } }, JSON.stringify(b));
	check('/ask background without from is refused', (await post(`/api/sessions/${id}/ask`, { text: 'hi', background: true })).status === 400);
	check('/watch over TCP is refused', [401, 403].includes((await viaTcp(`/api/sessions/${id}/watch`, { method: 'POST' })).status));
	check('/watch from a chat build is not running is refused', (await post(`/api/sessions/${id}/watch`, { ask: 'abcde12345', from: '11111111-2222-4333-8444-555555555555' })).status === 400);
	check('/ask background from a chat build is not running is refused', (await post(`/api/sessions/${id}/ask`, { text: 'hi', background: true, from: '11111111-2222-4333-8444-555555555555' })).status === 400);
	check('/watch from the chat itself is refused', (await post(`/api/sessions/${id}/watch`, { ask: 'abcde12345', from: id })).status === 400);
	// the default background from a process that looks like a build chat (BUILD_PROGRESS + a session id) but is not one build
	// runs (a claude started from a chat's shell): the server refuses the background and the tool falls back to waiting. It does
	// send the test chat a message, whose claude cannot run here (empty, signed-out config dir), so no model is called
	{
		const fake = '33333333-3333-4333-8333-333333333333';
		const m2 = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...env, PUBLIC_ORIGIN: 'https://build.example', BUILD_CTL_SOCKET: SOCK, CLAUDE_CODE_SESSION_ID: fake, BUILD_PROGRESS: `${D}/p.jsonl` }, stdio: ['pipe', 'pipe', 'inherit'] });
		let b2 = ''; const w2 = new Map(); let n2 = 0;
		m2.stdout.on('data', (c) => { b2 += c; let i; while ((i = b2.indexOf('\n')) >= 0) { const m = JSON.parse(b2.slice(0, i)); b2 = b2.slice(i + 1); w2.get(m.id)?.(m); } });
		const rpc2 = (method, params) => new Promise((res) => { const i = ++n2; w2.set(i, res); m2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
		await rpc2('initialize', {});
		const r = await rpc2('tools/call', { name: 'send', arguments: { to: id, text: 'hi', reply: true, timeout_s: 0 } });
		const t = r.result.content[0].text; let v = null; try { v = JSON.parse(t); } catch {}
		check('default background from a non-build claude falls back to waiting (no error)', !r.result.isError && v && v.status !== 'sent' && /^[a-z0-9]{10}$/.test(v.ask || ''), t.slice(0, 160));
		check('send reply links the chat it asked', isLinked(v), t.slice(0, 400));
		const r2 = await rpc2('tools/call', { name: 'send', arguments: { to: id, text: 'hi', reply: true, background: true } });
		check('…but an explicit background: true there is still refused', r2.result.isError, r2.result.content[0].text.slice(0, 120));
		m2.kill();
	}
	{ // a tool about the calling chat itself adds no link: an MCP process run AS the test chat sets its own effort
		const m3 = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...env, PUBLIC_ORIGIN: 'https://build.example', BUILD_CTL_SOCKET: SOCK, CLAUDE_CODE_SESSION_ID: id }, stdio: ['pipe', 'pipe', 'inherit'] });
		let b3 = ''; const w3 = new Map(); let n3 = 0;
		m3.stdout.on('data', (c) => { b3 += c; let i; while ((i = b3.indexOf('\n')) >= 0) { const m = JSON.parse(b3.slice(0, i)); b3 = b3.slice(i + 1); w3.get(m.id)?.(m); } });
		const rpc3 = (method, params) => new Promise((res) => { const i = ++n3; w3.set(i, res); m3.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
		await rpc3('initialize', {});
		const self = await rpc3('tools/call', { name: 'set_effort', arguments: { effort: 'low' } });
		const t3 = self.result.content[0].text;
		check('a tool about the calling chat itself adds no link', !self.result.isError && t3.includes(id) && !/"linked"/.test(t3), t3.slice(0, 200));
		m3.kill();
	}
	// a chat of its own: the one above was sent "hi", which reaches its transcript sooner or later (it did first on a GitHub runner, 2026-12-25)
	const quiet = JSON.parse((await raw({ socketPath: SOCK, path: '/api/sessions', method: 'POST', headers: { 'content-type': 'application/json' } }, JSON.stringify({ cwd: `${D}/scratch` }))).body || '{}').id;
	const sm = await call('get_chat_summary', { chat: quiet });
	check('get_chat_summary of a chat with no messages: a clear error, no model call', sm.err && /nothing in this chat/i.test(sm.v), JSON.stringify(sm.v));
	check('get_chat_summary refuses a malformed target', (await call('get_chat_summary', { chat: 'x' })).err);
	const ak = await call('ask_chat', { chat: quiet, question: 'what did you decide?' });
	check('ask_chat of a chat with no messages: a clear error, no model call', ak.err && /nothing to ask about/i.test(ak.v), JSON.stringify(ak.v));
	check('ask_chat refuses no chat, a malformed one and an empty question', (await call('ask_chat', { question: 'q' })).err && (await call('ask_chat', { chat: 'x', question: 'q' })).err && (await call('ask_chat', { chat: id, question: ' ' })).err);
	mcp.kill();
} finally {
	// the instance runs in its own process group, so its children (the model warm-up's claude, which writes into $D/claude)
	// go with it before $D is removed; signalCode: a server killed by a signal has exitCode null too
	if (srv.exitCode === null && srv.signalCode === null) await new Promise((r) => { srv.once('exit', r); group('SIGTERM'); setTimeout(r, 3000); });
	group('SIGKILL'); await new Promise((r) => setTimeout(r, 50));
	rmSync(D, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
