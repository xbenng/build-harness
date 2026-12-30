// Characterisation of the HTTP routes (architecture review stage 3): for a table of requests, the status, content type and the
// top-level keys of the answer, as seen by four callers on a THROWAWAY instance this test starts itself:
//   tcp     a process on this box over TCP (no X-Forwarded-For: local, past the passkey lock)
//   sock    the control socket (tools/build-mcp.mjs)
//   proxy   what Caddy sends: loopback peer with an X-Forwarded-For on the allow list, no Face ID cookie (locked out)
//   user    the same with an allowed Origin and a valid Face ID cookie (a signed-in browser)
//   proxyO  the same with the Origin but no cookie (locked out)
// plus the control-socket bans (respond, secret, /api/auth/*, PATCH {mode}). Run: `node app/test/routes.test.mjs`
// RECORD=1 prints the observed table instead of comparing (to re-record after a deliberate change).
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));

const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-routes-'); mkdirSync(`${D}/data`); mkdirSync(`${D}/scratch`); mkdirSync(`${D}/claude`); mkdirSync(`${D}/jobs`);
const SECRET = 'ab'.repeat(32);
writeFileSync(`${D}/data/auth.json`, JSON.stringify({ secret: SECRET, passkeys: [{ id: 'fake', publicKey: '', counter: 0, transports: [], deviceName: 'x', createdAt: 1 }] }));
const VTOKEN = 'routes-test-shortcut-token';
writeFileSync(`${D}/data/voice.json`, JSON.stringify({ token: VTOKEN }));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SOCK = `${D}/ctl.sock`, PORT = await freePort();
// run from a build chat, the service's own settings come along (build.service: the live jobs folder and backend, the wall plug): never theirs
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'JOBS_DIR', 'JOBS_BACKEND', 'CJOB_STATE', 'WALL_POWER_URL', 'WALL_POWER_ENTITY', 'WALL_POWER_TOKEN_FILE']) delete env[k];
env.ACCOUNTS = `personal:${D}/claude`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: SOCK, ALLOW_IPS: '203.0.113.0/24', CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-rt-${PORT}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', SEARCH_WARM: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
process.on('exit', () => group('SIGKILL'));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { group('SIGKILL'); process.exit(130); });
let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
await new Promise((r) => { const t = setTimeout(r, 15000); const f = () => { if (/control socket/.test(log) && /build on /.test(log)) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); f(); });

// a Face ID session cookie, signed as lib/auth.mjs does (the instance's auth.json holds the secret and the fake passkey 'fake')
import { createHmac } from 'node:crypto';
const COOKIE = (() => { const body = Buffer.from(JSON.stringify({ kid: 'fake', exp: Date.now() + 3600_000 })).toString('base64url'); return `build_session=${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`; })();
const send = (caller, method, p, body, extra = {}) => new Promise((resolve) => {
	const headers = {};
	let payload;
	if (Buffer.isBuffer(body)) { payload = body; headers['content-length'] = body.length; }
	else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
	if (caller === 'proxy' || caller === 'proxyO' || caller === 'user') headers['x-forwarded-for'] = '203.0.113.9';
	if (caller === 'proxyO' || caller === 'user') headers.origin = ORIGIN;
	if (caller === 'user') headers.cookie = COOKIE;
	Object.assign(headers, extra);
	const opts = caller === 'sock' ? { socketPath: SOCK, path: p, method, headers } : { host: '127.0.0.1', port: PORT, path: p, method, headers };
	const r = http.request(opts, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => {
		const ct = String(res.headers['content-type'] || '').split(';')[0];
		let keys = '';
		if (ct === 'application/json') { try { const j = JSON.parse(s); keys = Array.isArray(j) ? '[]' : Object.keys(j).sort().join(','); } catch { keys = '(bad json)'; } }
		resolve(`${res.statusCode} ${ct}${keys ? ' {' + keys + '}' : ''}${res.headers.location ? ' -> ' + res.headers.location : ''}`);
	}); });
	r.on('error', (e) => resolve('ERR ' + e.code)); r.setTimeout(6000, () => { resolve('TIMEOUT'); r.destroy(); }); r.end(payload);
});

// an event stream: the status line and the first data frame's type (the frames' contents carry versions and clocks)
const sendSSE = (caller, p) => new Promise((resolve) => {
	const headers = {};
	if (caller === 'proxy' || caller === 'proxyO' || caller === 'user') headers['x-forwarded-for'] = '203.0.113.9';
	if (caller === 'proxyO' || caller === 'user') headers.origin = ORIGIN;
	if (caller === 'user') headers.cookie = COOKIE;
	const opts = caller === 'sock' ? { socketPath: SOCK, path: p, method: 'GET', headers } : { host: '127.0.0.1', port: PORT, path: p, method: 'GET', headers };
	let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
	const r = http.request(opts, (res) => {
		const ct = String(res.headers['content-type'] || '').split(';')[0];
		let s = ''; const t = setTimeout(() => { fin(`${res.statusCode} ${ct} (no data frame)`); r.destroy(); }, 4000);
		res.on('data', (c) => { s += c; const m = /^data: (.*)$/m.exec(s); if (m) { clearTimeout(t); let ty = '?'; try { ty = JSON.parse(m[1]).t; } catch {} fin(`${res.statusCode} ${ct} first frame ${ty}`); r.destroy(); } });
		res.on('end', () => { clearTimeout(t); fin(`${res.statusCode} ${ct}${s && !/^data:/m.test(s) ? ' (no data frame)' : ''}`); });
	});
	r.on('error', () => fin('ERR')); r.end();
});

const Z = '00000000-0000-4000-8000-000000000000';
// [caller, method, path, body, extra headers]
const CASES = [];
const add = (callers, method, p, body, extra) => { for (const c of callers.split(' ')) CASES.push([c, method, p, body, extra]); };
const GETS = ['/healthz', '/api/me', '/api/models', '/api/sessions', '/api/prefs', '/api/board', '/api/restart', '/api/nope',
	'/api/jobs', '/api/jobs/nosuchjob', '/api/jobs/nosuchjob/log', '/api/jobs/Not%20A%20Name',
	'/api/term', '/api/term/bt-zzzz/stream', '/api/term/bad!name',
	'/api/voices', '/api/push/state', '/api/host', '/api/auth/state', '/api/vscode', '/api/font', '/userfonts/nofont/font.css', '/userfonts/..%2Fx/y.css'];
for (const g of GETS) add('tcp sock proxy user', 'GET', g);
// the memory explorer (routes/memory.mjs, 2026-11-30): reads for every caller; changes refused on the control socket, each checked before it writes
add('tcp sock proxy user', 'GET', '/api/memory');
add('tcp sock user', 'GET', '/api/memory/folder?account=personal&folder=..%2Fx');
add('tcp user', 'GET', '/api/memory/folder?account=nobody&folder=-x');
add('tcp user', 'GET', '/api/memory/note?account=personal&folder=-x&file=..%2Fy.md');
add('tcp sock user', 'PUT', '/api/memory/note', { account: 'personal', folder: '-x', file: 'a.md', mtime: 1, body: '' });
add('tcp sock user', 'POST', '/api/memory/delete', { account: 'personal', folder: '-x', file: 'a.md' });
add('tcp sock user', 'POST', '/api/memory/undo', { id: 'bad' });
add('tcp sock user', 'POST', '/api/memory/move', { account: 'nobody', folder: '-x', file: 'a.md', toFolder: '-y' });
add('tcp user', 'POST', '/api/memory/fix', { account: 'personal', folder: '-x', kind: 'zzz', file: 'a.md' });
add('tcp sock user', 'POST', '/api/memory/drop', { account: 'personal', folder: '-x' });
add('tcp user', 'POST', '/api/memory/merge', 'not an object');
add('proxy', 'POST', '/api/memory/delete', { account: 'personal', folder: '-x', file: 'a.md' });
add('tcp sock user', 'POST', '/api/memory/promote', { account: 'personal', folder: '-x', file: 'a.md', mtime: 1, text: 'x' });
add('tcp sock user', 'GET', '/api/memory/project?key=..%2Fx');
add('tcp user', 'GET', '/api/memory/project?key=nosuchproject');
add('tcp sock user', 'PUT', '/api/memory/project', { key: 'nosuchproject', change: { bogus: 1 }, before: {} });
add('tcp sock user', 'GET', '/api/memory/links');
add('tcp sock user', 'POST', '/api/memory/link', { members: [{ account: 'personal', folder: '-x' }] });
add('tcp sock user', 'POST', '/api/memory/unlink', { account: 'personal' });
// the weekly recap (routes/recap.mjs, 2026-12-03): reads for every caller; a post only from this box (control socket or local TCP), validated before anything is written
add('tcp sock proxy user', 'GET', '/api/recaps'); add('tcp sock user', 'GET', '/api/recaps/2026-12-01'); add('tcp user', 'GET', '/api/recaps/not-a-week'); add('tcp user', 'GET', '/api/recaps/2026-02-30');
add('tcp sock', 'POST', '/api/recap', { week: '2026-02-30', headline: 'x', profiles: [] }); add('tcp sock', 'POST', '/api/recap', { week: '2026-12-01', headline: 'x', profiles: 'no' }); add('tcp', 'POST', '/api/recap', 'not an object');
add('user', 'POST', '/api/recap', { week: '2026-12-01', headline: 'x', profiles: [] }); add('proxy', 'POST', '/api/recap', { week: '2026-12-01', headline: 'x', profiles: [] });
add('proxyO', 'GET', '/api/jobs'); add('proxyO', 'POST', '/api/jobs/calendar', { expr: '0 * * * *' }); add('proxyO', 'POST', '/api/push/test', {}); add('proxyO', 'POST', '/api/term', {});
// writes that fail validation before doing anything (nothing is sent, fetched or started)
add('tcp sock proxy user', 'POST', '/api/jobs/calendar', { expr: '0 * * * *' });
add('tcp sock user', 'POST', '/api/jobs/check', { name: 'x', toml: '' });
add('tcp user', 'POST', '/api/jobs/nosuchjob/pause', {});
add('tcp user', 'POST', '/api/jobs/calendar', 'not an object'); // a string body is not a JSON object
add('tcp user', 'POST', '/api/term/bt-zzzz/input', { cid: 'x', d: 'ls' });
add('tcp user', 'POST', '/api/term/bt-zzzz/resize', { cid: 'x', cols: 80, rows: 24 });
add('tcp user', 'DELETE', '/api/term/bt-zzzz');
add('tcp sock', 'PUT', '/api/term', {});
add('tcp sock user', 'POST', '/api/vscode', { path: 'relative.txt' });
add('tcp user', 'POST', '/api/vscode', { path: '/etc/shadow-nonexistent' });
add('tcp user', 'POST', '/api/font', { link: '!!!' });
add('tcp user', 'POST', '/api/voices/merge', { keep: 'a', drop: 'b' });
add('tcp user', 'POST', '/api/voices/different', { a: 'a', b: 'b' });
add('tcp user', 'DELETE', '/api/voices/nobody');
add('tcp sock user', 'POST', '/api/push/subscribe', { subscription: { endpoint: 'x' } });
add('tcp sock user', 'POST', '/api/push/unsubscribe', { endpoint: 'https://example.invalid/none' });
add('tcp user', 'PUT', '/api/push/state', {});
add('proxy', 'POST', '/api/push/test', {}); // refused (locked) before it could send
// a non-GET without Origin: a browser-less proxied caller is refused, a local process is let in
add('proxy', 'POST', '/api/jobs/calendar', { expr: '0 * * * *' });
add('proxy', 'POST', '/api/term', {});
add('proxy', 'POST', '/api/vscode', { path: 'x' });
add('proxy', 'POST', '/api/font', { link: '!!!' });
add('proxy', 'POST', '/api/voices/merge', {});
add('proxy', 'POST', '/api/push/subscribe', {});
add('proxy', 'POST', '/api/auth/lock', {});
add('tcp sock user', 'POST', '/api/jobs/calendar', { expr: '0 * * * *' }, { origin: 'https://evil.example' });
// the passkey routes: open while locked, refused on the socket, Origin and unlock rules
add('tcp sock proxy user', 'POST', '/api/auth/lock', {});
add('tcp sock user proxyO', 'POST', '/api/auth/register/options', {});
add('tcp sock user proxyO', 'POST', '/api/auth/register/verify', {});
add('tcp sock user proxyO', 'POST', '/api/auth/remove', { id: 'nobody' });
add('tcp sock user', 'POST', '/api/auth/login/options', { purpose: 'unlock' });
add('tcp user', 'POST', '/api/auth/login/verify', { response: {} });
add('tcp user', 'POST', '/api/auth/nonsense', {});
add('tcp sock user', 'PUT', '/api/auth/lock', {});
add('tcp sock user', 'GET', '/api/auth/');
add('sock', 'GET', '/api/auth');
add('sock', 'POST', '/api/auth/lock/', {});
// edges of the moved groups: odd methods, unknown tails, extra segments, a trailing slash
add('tcp user', 'POST', '/api/push/zzz', {});
add('tcp user', 'GET', '/api/push/zzz');
add('tcp user', 'DELETE', '/api/push/state');
add('tcp user', 'POST', '/api/push/state', {});
add('tcp', 'POST', '/api/push/unsubscribe/', { endpoint: 'https://example.invalid/none' });
add('tcp', 'GET', '/api/push/state/');
add('tcp user', 'GET', '/api/jobs/calendar');
add('tcp user', 'POST', '/api/jobs/nosuchjob/pause/extra', {});
add('tcp user', 'GET', '/api/jobs/nosuchjob/log/extra');
add('tcp user', 'DELETE', '/api/jobs/nosuchjob');
add('tcp user', 'GET', '/api/term/bt-zzzz/stream/extra');
add('tcp user', 'GET', '/api/term/bt-zzzz/input');
add('tcp user', 'GET', '/api/term/bt-zzzz');
add('tcp user', 'POST', '/api/term/bt-zzzz/stream', {});
add('tcp user', 'GET', '/api/voices/nobody');
add('tcp user', 'DELETE', '/api/voices');
add('tcp user', 'DELETE', '/api/voices/merge');
add('tcp user', 'GET', '/userfonts/a/b/c');
add('tcp user', 'POST', '/userfonts/a/b.css', {});
add('tcp user', 'HEAD', '/userfonts/nofont/font.css');
add('tcp user', 'GET', '/userfonts/a%20b/c.css');
add('tcp user', 'PUT', '/api/host', {});
add('tcp user', 'GET', '/api/vscode/');
add('tcp user', 'POST', '/api/vscode', {});
add('tcp proxyO', 'POST', '/api/auth/login/options', { purpose: 'approve', reqId: 'x' });
add('tcp user', 'POST', '/api/auth/login/options', { purpose: 'approve', reqId: 'x' });
add('tcp user', 'POST', '/api/auth/state', {});
add('tcp proxyO', 'POST', '/api/auth/lock/', {});
add('tcp proxyO', 'POST', '/api/auth', {});
add('proxyO', 'POST', '/api/auth/remove', { id: 'fake' });
add('proxyO', 'POST', '/api/auth/register/options', {});
// stage 3, part 2 groups: tools, prompts, shared-prompt, accounts (+ spares, claude-login), mics, models, usage, projects, pins,
// concierge, share, search, previews, follows, restart, me, app login, files. Only requests that fail validation or read state.
const ALL = 'tcp sock proxy user';
for (const g of ['/api/tools', '/api/prompts', '/api/shared-prompt', '/api/accounts', '/api/spares', '/api/claude-login', '/api/projects', '/api/folders', '/api/folders?q=%2F', '/api/folders?q=%2Fnonexistent-routes-test%2Fx', '/api/share', '/api/concierge', '/api/usage', '/api/follows', '/api/follows/', '/api/file', '/api/file?path=%2Fetc%2Fhostname', '/api/file?path=%2Fnonexistent-routes-test', '/api/file?path=', '/api/file?path=x.txt', '/api/files/check', '/api/app/login', '/api/restart-now', '/api/pins', '/api/mics', '/api/search', '/api/previews', '/api/tools/check', '/api/concierge/thought', '/api/prompts/segment', '/api/prompts/kind', '/api/spares/start', '/api/claude-login/start', '/api/models/', '/api/me/', '/api/restart/', '/api/projects/', '/api/share/', '/api/accounts/']) add(ALL, 'GET', g);
add('tcp user', 'HEAD', '/api/file?path=%2Fetc%2Fhostname'); add('tcp user', 'HEAD', '/api/models'); add('tcp user', 'HEAD', '/api/me');
add('tcp user', 'POST', '/api/file', {}); add('tcp user', 'PUT', '/api/file', {}); add('tcp user', 'GET', '/api/file/extra'); add('tcp user', 'GET', '/api/files/check/extra');
add('tcp sock proxy user', 'POST', '/api/files/check', {}); add('tcp user', 'POST', '/api/files/check', { paths: ['/etc/hostname', '/nonexistent-routes-test'] }); add('tcp user', 'PUT', '/api/files/check', {});
for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) { add('tcp user', m, '/api/models', {}); add('tcp user', m, '/api/me', {}); add('tcp user', m, '/api/projects', {}); add('tcp user', m, '/api/usage', {}); }
add('tcp user', 'POST', '/api/restart', {}); add('tcp user', 'GET', '/api/restart-now/'); add('tcp user', 'PUT', '/api/restart-now', {});
add(ALL, 'GET', '/api/sections'); add('tcp sock user', 'POST', '/api/sections', {}); add('tcp user', 'PUT', '/api/sections', {}); add('tcp user', 'PATCH', '/api/sections/zzzzzz1', { name: 'X' }); add('tcp user', 'DELETE', '/api/sections/zzzzzz1'); add('tcp user', 'POST', '/api/sections/zzzzzz1/chats', { ids: [] }); add('tcp user', 'PUT', '/api/sections/layout', { keys: [] }); add('tcp user', 'PUT', '/api/sections/layout', { keys: 'x' }); add('tcp user', 'PUT', '/api/sections/zzzzzz1/order', { ids: [] }); add('proxy', 'PUT', '/api/sections/layout', { keys: [] }); add('proxy', 'POST', '/api/sections', { name: 'X' }); // custom sidebar sections (routes/sections.mjs)
add('tcp user', 'POST', '/api/pins', {}); add('tcp sock user', 'PUT', '/api/pins', {}); add('tcp sock user', 'PUT', '/api/pins', { ids: 'x' }); add('tcp sock user', 'PUT', '/api/pins', { ids: [] }); add('tcp user', 'PUT', '/api/pins/', { ids: [] });
add('tcp sock user', 'POST', '/api/mics', {}); add('tcp user', 'POST', '/api/mics', { session: Z, kind: 'convo' }); add('tcp user', 'PUT', '/api/mics', {}); add('proxy', 'POST', '/api/mics', {});
add('tcp sock user', 'POST', '/api/search', { q: '' }); add('tcp user', 'PUT', '/api/search', {}); add('tcp user', 'GET', '/api/search?q=x');
add('tcp sock user', 'POST', '/api/previews', { ids: [] }); add('tcp user', 'POST', '/api/previews', { ids: 'x' }); add('tcp user', 'POST', '/api/previews', { ids: ['not-a-uuid', Z] }); add('tcp user', 'GET', '/api/previews');
add('tcp sock user', 'PUT', '/api/tools', {}); add('tcp user', 'PUT', '/api/tools', { account: 'nosuch' }); add('tcp sock user', 'POST', '/api/tools/check', {}); add('tcp user', 'POST', '/api/tools/check', { account: 'nosuch' }); add('tcp user', 'POST', '/api/tools', {}); add('tcp user', 'GET', '/api/tools/check'); add('tcp user', 'GET', '/api/tools?account=nosuch'); add('tcp user', 'GET', '/api/tools?account=personal'); add('tcp', 'POST', '/api/tools/plugins', { account: 'nosuch', action: 'install', id: 'x@y' }); add('sock', 'POST', '/api/tools/plugins', {}); add('tcp', 'GET', '/api/tools/plugins?account=nosuch'); add('tcp', 'GET', '/api/machines/lab-pc/tools'); add('sock', 'PUT', '/api/machines/lab-pc/tools', {}); add('tcp user', 'DELETE', '/api/tools');
add('tcp sock user', 'PUT', '/api/prompts/segment', {}); add('tcp sock user', 'PUT', '/api/prompts/kind', {}); add('tcp user', 'POST', '/api/prompts/segment', {}); add('tcp user', 'PUT', '/api/prompts', {}); add('tcp user', 'PUT', '/api/prompts/other', {}); add('tcp user', 'PUT', '/api/prompts/segment/', {});
add('tcp sock user', 'PUT', '/api/shared-prompt', {}); add('tcp user', 'POST', '/api/shared-prompt', {}); add('tcp user', 'DELETE', '/api/shared-prompt');
add('tcp sock user', 'POST', '/api/accounts', {}); add('tcp user', 'POST', '/api/accounts', { name: 'personal' }); add('tcp user', 'POST', '/api/accounts', { name: '1bad' }); add('tcp user', 'PUT', '/api/accounts', {}); add('tcp user', 'DELETE', '/api/accounts'); add('proxy', 'POST', '/api/accounts', {}); add('proxyO', 'POST', '/api/accounts', { name: '1bad' });
add('tcp sock user', 'PUT', '/api/spares', {}); add('tcp user', 'PUT', '/api/spares', { on: 'x' }); add('tcp user', 'PATCH', '/api/spares', {}); add('tcp user', 'DELETE', '/api/spares'); add('tcp user', 'POST', '/api/spares', {}); add('tcp user', 'GET', '/api/spares/start'); add('tcp user', 'PATCH', '/api/spares/start', {});
for (const sfx of ['remove', 'cancel', 'nonsense', 'key']) add('tcp user', 'POST', `/api/spares/${sfx}`, { name: 'zz-nosuch', key: 'x' });
add('tcp user', 'POST', '/api/spares/remove/', { name: 'zz-nosuch' }); add('tcp user', 'POST', '/api/spares/remove/extra', { name: 'zz-nosuch' }); add('tcp user', 'PUT', '/api/spares/remove', {});
add('tcp sock user', 'GET', '/api/claude-login?account=personal'); add('tcp user', 'GET', '/api/claude-login?account=nosuch'); add('tcp user', 'GET', '/api/claude-login/start'); add('tcp user', 'PUT', '/api/claude-login', {}); add('tcp user', 'DELETE', '/api/claude-login'); add('tcp user', 'POST', '/api/claude-login', {}); add('tcp user', 'POST', '/api/claude-login/nonsense', {}); add('tcp user', 'POST', '/api/claude-login/cancel', {}); add('tcp user', 'POST', '/api/claude-login/cancel', { account: 'nosuch' }); add('tcp user', 'POST', '/api/claude-login/code', { account: 'nosuch' }); add('proxy', 'POST', '/api/claude-login/cancel', {}); add('tcp user', 'GET', '/api/claude-login/expiry'); add('tcp user', 'POST', '/api/claude-login/expiry', {}); add('tcp user', 'POST', '/api/claude-login/expiry', { account: 'nosuch' }); add('proxy', 'GET', '/api/claude-login/expiry'); // when each sign-in ends (lib/login-expiry.mjs)
add('tcp sock user', 'PUT', '/api/share', {}); add('tcp sock user', 'PUT', '/api/share', { enabled: false }); add('tcp user', 'POST', '/api/share', {}); add('tcp user', 'DELETE', '/api/share'); add('proxy', 'PUT', '/api/share', { enabled: false }); add('proxyO', 'PUT', '/api/share', {});
add('tcp sock user', 'POST', '/api/concierge/thought', {}); add('tcp user', 'POST', '/api/concierge/thought', { text: 'x'.repeat(4001) }); add('tcp user', 'PUT', '/api/concierge', {}); add('tcp user', 'DELETE', '/api/concierge'); add('tcp user', 'PUT', '/api/concierge/thought', {}); add('tcp user', 'GET', '/api/concierge/other');
add('tcp sock user', 'POST', '/api/follows', {}); add('tcp sock user', 'POST', '/api/follows', { from: 'x' }); add('tcp sock user', 'POST', '/api/follows', { from: Z }); add('tcp sock user', 'POST', '/api/follows', { target: 'x', from: Z }); add('tcp user', 'PUT', '/api/follows', {}); add('tcp user', 'DELETE', '/api/follows');
add('tcp sock user', 'GET', `/api/follows?watcher=${Z}`); add('tcp user', 'GET', '/api/follows?watcher=x');
add('tcp sock user', 'PATCH', '/api/follows/abcd1234', {}); add('tcp user', 'PATCH', '/api/follows/abcd1234', { on: 'x' }); add('tcp user', 'PATCH', '/api/follows/ABCD1234', {}); add('tcp user', 'PATCH', '/api/follows/abcd1234/extra', {}); add('tcp user', 'GET', '/api/follows/abcd1234'); add('tcp user', 'POST', '/api/follows/abcd1234', {}); add('tcp user', 'PATCH', '/api/follows/abcd1234/', { stop: true });
add('tcp sock user proxyO', 'PATCH', '/api/follows/abcd1234', { stop: true });
add('proxy', 'POST', '/api/follows', {}); add('proxy', 'POST', '/api/search', { q: '' }); add('proxy', 'POST', '/api/files/check', {}); add('proxy', 'PUT', '/api/pins', {}); add('proxy', 'PUT', '/api/tools', {}); add('proxy', 'PUT', '/api/shared-prompt', {}); add('proxy', 'POST', '/api/restart-now', {});
add('proxyO', 'GET', '/api/file?path=%2Fetc%2Fhostname'); add('proxyO', 'GET', '/api/tools'); add('proxyO', 'GET', '/api/me'); add('proxyO', 'GET', '/api/usage');
add('tcp sock user', 'GET', '/api/app/login?state=abc');
for (const [u, ck] of [['?state=abc', 'access_token=aaa.bbb.ccc'], ['', 'access_token=aaa.bbb.ccc'], ['?state=a%20b%2Fc', 'jwt_access_token=aaa.bbb.ccc; other=1'], ['?state=abc', 'my_token=aaa.bbb.ccc'], ['?state=abc', 'access_token=notajwt'], ['/?state=abc', 'access_token=aaa.bbb.ccc']]) add('tcp sock', 'GET', '/api/app/login' + u, undefined, { cookie: ck });
add('tcp user', 'POST', '/api/app/login', {});
add(ALL, 'GET', '/api/app/info'); // native apps' server probe (docs/features/native-apps-server.md): open even to the locked-out proxy caller
// stage 3, part 4: board, viz, pulse, prefs, feed, meeting, voice
add('tcp sock proxy user', 'GET', '/api/viz'); add('tcp sock proxy user', 'GET', '/api/viz/history?max=20'); add('tcp user', 'GET', '/api/viz/history?since=x&max=5'); add('tcp user', 'POST', '/api/viz', {}); add('tcp user', 'GET', '/api/viz/other'); add('tcp user', 'GET', '/api/viz/history/extra');
add('tcp sock proxy user', 'GET', '/api/pulse'); add('tcp user', 'POST', '/api/pulse', {}); add('tcp user', 'GET', '/api/pulse/x');
add('tcp sock proxy user', 'GET', '/api/board'); add('tcp user', 'GET', '/api/board/'); add('tcp user', 'PUT', '/api/board', {}); add('tcp user', 'DELETE', '/api/board'); add('tcp user', 'PUT', '/api/board/mode', {});
add('tcp sock user', 'POST', '/api/board', {}); add('tcp user', 'POST', '/api/board', { text: '   ' }); add('proxy', 'POST', '/api/board', {}); add('proxyO', 'POST', '/api/board', {});
add('tcp sock user proxyO', 'GET', '/api/board/updates'); add('tcp user', 'GET', '/api/board/updates?since=1&from=x'); add('sock', 'GET', '/api/board/updates?since=1&from=' + Z); add('tcp user', 'POST', '/api/board/updates', {});
add('tcp sock user proxyO', 'POST', '/api/board/dispatch', {}); add('tcp user', 'POST', '/api/board/dispatch', { text: 'x' }); add('sock', 'POST', '/api/board/dispatch', { text: '' }); add('tcp user', 'GET', '/api/board/dispatch');
add('tcp user', 'POST', '/api/board/abcd1234/cancel', {}); add('tcp sock user', 'POST', '/api/board/abcd1234/answer', { a: 'x' }); add('tcp user', 'POST', '/api/board/ABCD1234/cancel', {}); add('tcp user', 'POST', '/api/board/abcd123/cancel', {}); add('tcp user', 'POST', '/api/board/abcd1234/cancel/x', {}); add('tcp user', 'GET', '/api/board/abcd1234/cancel'); add('tcp user', 'POST', '/api/board/abcd1234', {}); add('proxyO', 'POST', '/api/board/abcd1234/drop', {});
add('tcp sock user proxyO', 'PUT', '/api/prefs', {}); add('tcp user', 'PUT', '/api/prefs', { accent: 'red' }); add('tcp user', 'PUT', '/api/prefs', { working: 100 }); add('tcp user', 'PUT', '/api/prefs', { restartHold: 'x' }); add('tcp user', 'PUT', '/api/prefs', { draft: { id: 'x', text: 'y' } }); add('tcp user', 'PUT', '/api/prefs', { newModel: 'bad model!' }); add('tcp user', 'PUT', '/api/prefs', { newModel: 'x', account: 'nosuch' }); add('tcp user', 'PUT', '/api/prefs', { acctColor: { account: 'nosuch', color: '#ffffff' } }); add('tcp user', 'PUT', '/api/prefs', { acctColor: { account: 'personal', color: 'blue' } });
add('tcp user', 'PUT', '/api/prefs', { followDefault: 'x' }); add('tcp user', 'PUT', '/api/prefs', { hideScratch: 1 }); add('tcp user', 'POST', '/api/prefs', {}); add('tcp user', 'DELETE', '/api/prefs'); add('tcp user', 'GET', '/api/prefs/'); add('proxy', 'PUT', '/api/prefs', { accent: '#112233' });
add('tcp user', 'POST', '/api/feed', {}); add('tcp user', 'GET', '/api/feed/x'); add('tcp user', 'DELETE', '/api/feed');
// the meeting routes with meeting mode off (the session is made in the run itself; a bad id falls through)
add('tcp user', 'GET', '/api/meeting/x/events'); add('tcp user', 'GET', `/api/meeting/${Z}/events`); add('tcp user', 'POST', `/api/meeting/${Z}/line`, { text: 'x' }); add('tcp user', 'GET', `/api/meeting/${Z}`); add('proxy', 'POST', `/api/meeting/${Z}/line`, {});
// meeting records (routes/meetings.mjs): the list, and the by-mid routes for a meeting that does not exist (a bad mid falls through)
add('tcp sock proxy user', 'GET', '/api/meetings'); add('tcp user', 'GET', '/api/meetings?q=x&project=p&limit=3'); add('tcp user', 'GET', '/api/meetings/deadbeef'); add('tcp user', 'GET', '/api/meetings/deadbeef/shots/1-a.jpg'); add('tcp user', 'GET', '/api/meetings/deadbeef/audio/3'); add('tcp user', 'DELETE', '/api/meetings/deadbeef/audio'); add('tcp user', 'POST', '/api/meetings/deadbeef/retranscribe', {}); add('tcp user', 'GET', '/api/meetings/nope'); add('tcp sock user', 'POST', '/api/meetings/deadbeef', { title: 'x' }); add('tcp user', 'POST', '/api/meetings/deadbeef/minutes', {}); add('proxy', 'POST', '/api/meetings/deadbeef', {}); add('tcp user', 'GET', '/api/meetings/glossary/nope'); add('tcp user', 'PUT', '/api/meetings/glossary/nope', { text: 5 }); add('proxy', 'PUT', '/api/meetings/glossary/nope', {}); add('tcp user', 'POST', '/api/meetings/deadbeef/speakers', { action: 'rename', spk: 1, name: 'x' }); add('proxy', 'POST', '/api/meetings/deadbeef/speakers', {});
// meetings with no chat (routes/meetings.mjs, lib/meeting-host.mjs): nothing here creates a host; a bad folder name is refused, an unknown host or meeting is a 404
const NOHOST = '11111111-1111-4111-8111-111111111111';
add('tcp user', 'POST', '/api/meetings', { project: 'a/b' }); add('proxy', 'POST', '/api/meetings', {}); add('tcp user', 'POST', '/api/meetings/deadbeef/chat', {}); add('tcp user', 'GET', `/api/meetings/host/${NOHOST}`); add('tcp user', 'POST', `/api/meetings/host/${NOHOST}`, { title: 'x' }); add('tcp user', 'POST', `/api/meetings/host/${NOHOST}/chat`, {}); add('proxy', 'POST', `/api/meetings/host/${NOHOST}/chat`, {});
// voice: the engine-less and validation paths
add('tcp sock proxy user', 'GET', '/api/voice/state'); add('tcp user', 'POST', '/api/voice/state', {}); add('tcp user', 'GET', '/api/voice/events'); add('tcp user', 'GET', `/api/voice/events?session=${Z}`); add('tcp user', 'GET', '/api/voice/nonsense'); add('tcp user', 'POST', '/api/voice/nonsense', {}); add('tcp user', 'PUT', '/api/voice/session', {}); add('tcp user', 'GET', '/api/voice');
add('tcp user', 'GET', '/api/voice/ask'); add('tcp user', 'GET', '/api/voice/more'); add('tcp user', 'GET', '/api/voice/read'); add('tcp user', 'GET', '/api/voice/settings'); add('tcp user', 'DELETE', '/api/voice/settings');
add('tcp user', 'POST', '/api/voice/read', {}); add('tcp user', 'POST', '/api/voice/read', { session: Z, last: 1 }); add('tcp user', 'POST', '/api/voice/session', { attach: true, id: Z }); add('tcp user', 'POST', '/api/voice/turn', {}); add('tcp user', 'POST', '/api/voice/turn?session=' + Z, { text: 'x' }); add('tcp user', 'POST', '/api/voice/warm', {}); add('tcp user', 'POST', '/api/voice/stt', {}); add('tcp user', 'POST', '/api/voice/endcheck', {});
add('tcp sock user', 'POST', '/api/voice/settings', { engine: 'bogus' }); add('tcp user', 'POST', '/api/voice/settings', { engine: 'local' }); /* an old page's no-op: must stay 200 */ add('tcp user', 'POST', '/api/voice/settings', { openaiVoice: 'bogus' }); add('tcp user', 'POST', '/api/voice/settings', { engine: 'openai' }); add('tcp user', 'POST', '/api/voice/settings', { speed: 9 }); add('proxy', 'POST', '/api/voice/settings', { speed: 9 }); add('proxyO', 'POST', '/api/voice/settings', { speed: 9 });
// the Siri Shortcut gate: a caller that is not on this box needs the bearer, whatever Origin it sends; a process here does not
const BEARER = { authorization: 'Bearer ' + VTOKEN }, WRONG = { authorization: 'Bearer wrong' };
for (const sp of ['/api/voice/ask', '/api/voice/more']) {
	for (const c of ['proxy', 'proxyO', 'user']) { add(c, 'POST', sp, { text: '' }); add(c, 'POST', sp, { text: '' }, WRONG); add(c, 'POST', sp, { text: '' }, { origin: 'https://evil.example' }); add(c, 'POST', sp, { text: '' }, { origin: 'https://evil.example', ...WRONG }); add(c, 'POST', sp, { text: '' }, { authorization: VTOKEN }); }
	add('proxy', 'POST', sp, { text: '' }, { origin: 'https://evil.example', ...BEARER });
	add('proxy', 'POST', sp, { text: '' }, BEARER); add('proxyO', 'POST', sp, { text: '' }, BEARER); add('user', 'POST', sp, { text: '' }, BEARER);
	add('tcp sock', 'POST', sp, { text: '' }); add('tcp', 'POST', sp, { text: '' }, WRONG); add('tcp', 'POST', sp, { text: '' }, { origin: 'https://evil.example' });
	add('proxy', 'GET', sp); add('proxy', 'GET', sp, undefined, BEARER); add('proxy', 'GET', sp + '/', undefined, BEARER);
}
add('proxy', 'POST', '/api/voice/ask/', { text: '' }); add('proxy', 'POST', '/api/voice/ask/', { text: '' }, BEARER); add('proxy', 'POST', '/api/voice/ask/x', { text: '' }, BEARER);
add('proxy', 'POST', '/api/voice/state', {}, BEARER); add('proxy', 'POST', '/api/voice/settings', { speed: 9 }, BEARER); add('proxy', 'GET', '/api/voice/state', undefined, BEARER); add('proxyO', 'POST', '/api/voice/settings', { speed: 9 }, BEARER);
// the moved rows whose answer differs from the fall-through 404: a content-type check or a body check that only the row makes
const TXT = { 'content-type': 'text/plain' };
for (const a of ['cancel', 'answer', 'drop', 'dispatch', 'retry', 'done']) add('tcp user', 'POST', `/api/board/abcd1234/${a}`, undefined, TXT);
add('tcp user', 'POST', '/api/board/ABCD1234/cancel', undefined, TXT); add('tcp user', 'POST', '/api/board/abcd123/cancel', undefined, TXT); add('tcp user', 'POST', '/api/board/abcd1234/cancel/x', undefined, TXT); add('tcp user', 'POST', '/api/board/abcd1234', undefined, TXT);
for (const v of ['turn', 'read', 'warm', 'sample', 'session']) add('tcp user', 'POST', `/api/voice/${v}`, undefined, TXT);
add('tcp user', 'POST', '/api/voice/turn', Buffer.from('xx'), { 'content-type': 'audio/webm' }); add('tcp user', 'POST', '/api/voice/turn/', Buffer.from('xx'), { 'content-type': 'audio/webm' }); add('tcp user', 'POST', '/api/voice/%74urn', Buffer.from('xx'), { 'content-type': 'audio/webm' });
add('tcp user', 'POST', '/api/voice/stt', Buffer.from('xx'), { 'content-type': 'audio/webm' }); add('tcp user', 'POST', '/api/voice/endcheck', Buffer.from('xx'), { 'content-type': 'audio/webm' }); add('tcp user', 'POST', '/api/voice/endcheck/', Buffer.from('xx'), { 'content-type': 'audio/webm' });
for (const v of ['read/', 'warm/', 'sample/', 'sample']) add('tcp user', 'GET', `/api/voice/${v}`);
// the Shortcut paths are matched on the RAW path: a %-escape or a trailing slash is not the endpoint, so the bearer gate cannot be walked around by a signed-in browser
for (const sp of ['/api/voice/%61sk', '/api/voice/ask/', '/api/voice/m%6Fre', '/api/voice/more/', '/api/voice//ask']) { add('user', 'POST', sp, { text: '' }); add('tcp', 'POST', sp, { text: '' }); add('user', 'GET', sp); }
add('tcp user', 'GET', '/api/voice/%73tate'); add('tcp user', 'GET', '/api/voice/state/'); add('tcp user', 'POST', '/api/voice/settings/', { speed: 9 }); add('tcp user', 'POST', '/api/voice/%73ettings', { speed: 9 }); add('tcp user', 'POST', '/api/voice/stt/', {});
add('tcp sock', 'POST', '/api/voice/ask', {}); add('tcp', 'POST', '/api/voice/ask', { text: 5 }); add('tcp', 'POST', '/api/voice/ask', 'str');
// control-socket bans
for (const sfx of ['/respond', '/respond/', '/%72espond', '/secret', '/secret/']) add('sock tcp', 'POST', `/api/sessions/${Z}${sfx}`, {});
add('sock', 'GET', '/api/sessions/' + Z);
// the locked-out proxy caller sees only the open paths
for (const g of ['/', '/app.js', '/api/auth/state', '/api/jobs', '/api/sessions', '/api/host']) add('proxy', 'GET', g);
// remote access (routes/devices.mjs, docs/features/remote-access.md; 2026-12-15, rows added, none re-recorded): no REMOTE_PORT on this instance, so the
// list says remote: false, a pairing code is 409 for everyone (the control socket 403 first: ctl 'never'), pairing itself only happens on a remote port
add('tcp sock proxy user', 'GET', '/api/devices'); add('tcp sock user proxyO', 'POST', '/api/devices/pair-code', {}); add('tcp user', 'DELETE', '/api/devices/pair-code'); add('tcp user', 'POST', '/api/devices/qr', { text: 'x' });
add('tcp sock user', 'POST', '/api/devices/pair', { code: 'ZZZZ-ZZZZ' }); add('tcp sock user', 'POST', '/api/devices/AAAAAAAAAAAAAAAA/revoke', {}); add('tcp user', 'POST', '/api/devices/AAAAAAAAAAAAAAAA/rename', { name: 'x' }); add('tcp user', 'POST', '/api/devices/short/revoke', {});
// a session for PATCH {mode}: created over the socket in the run itself
let scrub = (x) => x.replaceAll(D, '<D>'); // random ids and the temp dir out of the labels
const label = (c) => `${c[0].padEnd(6)} ${c[1].padEnd(6)} ${c[2]}${c[3] !== undefined ? ' ' + (Buffer.isBuffer(c[3]) ? `<${c[3].length} bytes>` : scrub(JSON.stringify(c[3])).slice(0, 40)) : ''}${c[4]?.['content-type'] ? ' (CT ' + c[4]['content-type'] + ')' : ''}${c[4]?.origin ? ' (Origin ' + c[4].origin + ')' : ''}${c[4]?.cookie ? ' (Cookie ' + c[4].cookie + ')' : ''}${c[4]?.authorization ? ' (Auth ' + (c[4].authorization === 'Bearer ' + VTOKEN ? 'right' : c[4].authorization === VTOKEN ? 'bare' : 'wrong') + ')' : ''}`;

let failed = 0, n = 0;
const observed = [];
try {
	for (const c of CASES) observed.push([label(c), await send(c[0], c[1], c[2], c[3], c[4])]);
	// PATCH {mode}: needs a session
	const mkReq = await new Promise((resolve) => { const r = http.request({ socketPath: SOCK, path: '/api/sessions', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve(s)); }); r.end(JSON.stringify({ cwd: `${D}/scratch` })); });
	const sid = (() => { try { return JSON.parse(mkReq).id; } catch { return ''; } })();
	const patch = (caller, b) => send(caller, 'PATCH', `/api/sessions/${sid}`, b, caller === 'user' ? {} : {});
	observed.push(['sock   PATCH {mode}', await patch('sock', { mode: 'bypassPermissions' })]);
	observed.push(['sock   PATCH {title}', await patch('sock', { title: 'routes test' })]);
	observed.push(['tcp    PATCH {mode: bogus}', await patch('tcp', { mode: 'bogus' })]);
	// meeting mode and conversation mode on this session
	const rows = async (label, list) => { for (const [c, m, p, b, x] of list) observed.push([`${c.padEnd(6)} ${m.padEnd(6)} ${p.replace(sid, '<sid>')}${b !== undefined ? ' ' + JSON.stringify(b).replace(sid, '<sid>').slice(0, 40) : ''}${x?.origin ? ' (Origin ' + x.origin + ')' : ''} [${label}]`, await send(c, m, p, b, x)]); };
	const MP = `/api/meeting/${sid}`, VP = `?session=${sid}`;
	await rows('off', [['user', 'GET', `${MP}/events`], ['user', 'POST', `${MP}/audio`], ['user', 'POST', `${MP}/line`, { text: 'x' }]]);
	observed.push(['sock   PATCH {meeting:true}', await patch('sock', { meeting: true })]);
	await rows('on', [['tcp', 'POST', `${MP}/audio`], ['user', 'GET', `${MP}/shot/nosuch`], ['user', 'POST', `${MP}/line`, { src: 'note', who: 'A', text: 'hello' }], ['sock', 'POST', `${MP}/line`, { text: 'again' }], ['proxy', 'POST', `${MP}/line`, { text: 'x' }], ['proxyO', 'POST', `${MP}/line`, { text: 'x' }],
		['user', 'POST', `${MP}/speaker`, { spk: 'nobody', name: 'B' }], ['user', 'POST', `${MP}/card`, { id: 'nobody' }], ['user', 'GET', `${MP}/nonsense`], ['user', 'POST', `${MP}/nonsense`, {}], ['user', 'GET', MP], ['user', 'PUT', `${MP}/line`, {}], ['user', 'GET', `${MP}/line`], ['user', 'POST', `${MP}/events`, {}], ['user', 'POST', `${MP}/shot`, undefined]]);
	for (const c of ['tcp', 'sock', 'proxy', 'user']) observed.push([`${c.padEnd(6)} SSE    /api/feed`, await sendSSE(c, '/api/feed')]);
	for (const c of ['tcp', 'sock', 'user', 'proxy']) observed.push([`${c.padEnd(6)} SSE    ${MP.replace(sid, '<sid>')}/events`, await sendSSE(c, `${MP}/events`)]);
	observed.push(['sock   PATCH {meeting:false}', await patch('sock', { meeting: false })]);
	await rows('off again', [['user', 'GET', `${MP}/events`]]);
	await rows('convo off', [['user', 'GET', `/api/voice/events${VP}`], ['user', 'POST', '/api/voice/session', { attach: true, id: sid }], ['user', 'POST', '/api/voice/read', { session: sid, last: 1 }], ['user', 'POST', `/api/voice/turn${VP}`, { text: 'x' }], ['user', 'POST', `/api/voice/stt${VP}`, undefined], ['user', 'POST', `/api/voice/endcheck${VP}`, undefined]]);
	observed.push(['sock   PATCH {convo:true}', await patch('sock', { convo: true })]);
	await rows('convo on', [['user', 'POST', '/api/voice/session', { attach: true, id: sid }], ['sock', 'POST', '/api/voice/session', { attach: true, id: sid }], ['proxy', 'POST', '/api/voice/session', { attach: true, id: sid }], ['user', 'POST', '/api/voice/read', { session: sid, last: 1 }], ['user', 'POST', '/api/voice/read', { session: sid, uuid: 'nope' }], ['user', 'POST', `/api/voice/stt${VP}`, undefined], ['user', 'POST', '/api/voice/turn?session=nope', { text: 'x' }]]);
	for (const c of ['tcp', 'sock', 'user', 'proxy']) observed.push([`${c.padEnd(6)} SSE    /api/voice/events`, await sendSSE(c, `/api/voice/events${VP}`)]);
	observed.push(['sock   PATCH {convo:false}', await patch('sock', { convo: false })]);
	// GET /older gzips a stretch over 2 KB when the browser takes it (the helper boundary the route table does not reach)
	{
		const zid = '11111111-1111-4111-8111-111111111111', cwd = `${D}/scratch`;
		const dir = `${D}/claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}`; mkdirSync(dir, { recursive: true });
		const lines = []; let prev = null;
		for (let i = 0; i < 12; i++) { const role = i % 2 ? 'assistant' : 'user', u = `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`; const text = `message ${i} ` + 'lorem ipsum '.repeat(60); lines.push(JSON.stringify({ type: role, uuid: u, parentUuid: prev, sessionId: zid, cwd, timestamp: new Date(1700000000000 + i * 1000).toISOString(), message: role === 'user' ? { role, content: text } : { role, model: 'x', content: [{ type: 'text', text }] } })); prev = u; }
		writeFileSync(`${dir}/${zid}.jsonl`, lines.join('\n') + '\n');
		const hdr = { cookie: COOKIE, origin: ORIGIN, 'x-forwarded-for': '203.0.113.9', 'accept-encoding': 'gzip' };
		const epoch = await new Promise((resolve) => { const r = http.get({ host: '127.0.0.1', port: PORT, path: `/api/sessions/${zid}/events`, headers: hdr }, (res) => { let s = ''; res.on('data', (c) => { s += c; const m = /"epoch":"([^"]+)"/.exec(s); if (m) { r.destroy(); resolve(m[1]); } }); res.on('end', () => resolve('')); }); r.on('error', () => resolve('')); setTimeout(() => { r.destroy(); resolve(''); }, 8000); });
		const got = await new Promise((resolve) => { http.get({ host: '127.0.0.1', port: PORT, path: `/api/sessions/${zid}/older?before=999999&epoch=${encodeURIComponent(epoch)}`, headers: hdr }, (res) => { res.resume(); res.on('end', () => resolve(`${res.statusCode} ${res.headers['content-encoding'] || ''}`.trim())); }).on('error', (e) => resolve('ERR ' + e.code)); });
		observed.push(['user   GET    /older gzip (12 events > 2 KB)', got]);
	}

	// Stage 3 part 3: every /api/sessions route on a real (empty) session, for each caller. Nothing here starts Claude: bodies fail
	// validation or the chat has no transcript yet (409). Labels carry <S> for the session id.
	{
		const S = sid, ALL4 = ['tcp', 'sock', 'proxy', 'user'], mark = (x) => x.replaceAll(S, '<S>');
		scrub = (x) => x.replaceAll(D, '<D>').replaceAll(S, '<S>');
		const sess = async (callers, method, suffix, body, extra) => { for (const c of callers.split(' ')) { const pth = `/api/sessions${suffix}`; observed.push([mark(label([c, method, pth, body, extra])), await send(c, method, pth, body, extra)]); } };
		const hdrs = (caller) => { const h = {}; if (caller !== 'tcp' && caller !== 'sock') h['x-forwarded-for'] = '203.0.113.9'; if (caller === 'proxyO' || caller === 'user') h.origin = ORIGIN; if (caller === 'user') h.cookie = COOKIE; return h; };
		const events = (caller, qs) => new Promise((resolve) => {
			const opts = caller === 'sock' ? { socketPath: SOCK, path: `/api/sessions/${S}/events${qs}`, headers: {} } : { host: '127.0.0.1', port: PORT, path: `/api/sessions/${S}/events${qs}`, headers: hdrs(caller) };
			let done = false;
			const r = http.get(opts, (res) => { let t = ''; const fin = () => { if (done) return; done = true; r.destroy(); const hello = /data: (\{"t":"hello".*)/.exec(t); let keys = ''; try { keys = Object.keys(JSON.parse(hello[1])).sort().join(','); } catch {} resolve(`${res.statusCode} ${String(res.headers['content-type'] || '').split(';')[0]} hello{${keys}} caughtup=${/"t":"caughtup"/.test(t)}`); }; res.on('data', (c) => { t += c; if (/"t":"caughtup"/.test(t)) fin(); }); res.on('end', fin); setTimeout(fin, 6000); });
			r.on('error', (e) => { if (!done) { done = true; resolve('ERR ' + e.code); } });
		});
		for (const c of ALL4) observed.push([`${c.padEnd(6)} GET    /api/sessions/<S>/events (hello, caughtup)`, await events(c, '')]);
		observed.push(['tcp    GET    /api/sessions/<S>/events?tail=1&after=5', await events('tcp', '?tail=1&after=5')]);
		await sess(ALL4.join(' '), 'GET', `/${S}`);
		await sess('tcp user', 'GET', `/${S}/`);
		for (const c of ['tcp', 'user']) observed.push([`${c.padEnd(6)} GET    /api/sessions/<S upper-case>`, await send(c, 'GET', `/api/sessions/${S.toUpperCase()}`)]);
		await sess('tcp user', 'GET', `/${Z}`); await sess('sock', 'GET', `/${Z}/events`); await sess('tcp user', 'POST', `/${Z}/messages`, { text: 'x' }); await sess('tcp', 'PATCH', `/${Z}`, {}); await sess('tcp user', 'GET', `/${Z}/wakes`);
		await sess('tcp user', 'GET', '/not-a-uuid'); await sess('tcp user', 'GET', '/not-a-uuid/events'); await sess('tcp user', 'POST', '/not-a-uuid/messages', { text: 'x' });
		await sess('tcp user', 'GET', '/'); await sess('tcp user', 'GET', '?scope=archive'); await sess('tcp user', 'GET', '?limit=1&q=zzzz-nothing'); await sess('tcp user', 'PUT', '', {}); await sess('tcp user', 'DELETE', ''); await sess('tcp user', 'PATCH', '', {});
		await sess('tcp sock user', 'POST', '', { cwd: '/etc' }); await sess('tcp user', 'POST', '', { cwd: `${D}/scratch`, account: 'nosuch' }); await sess('tcp user', 'POST', '', 'x'); await sess('proxy', 'POST', '', { cwd: `${D}/scratch` }); await sess('proxyO', 'POST', '', { cwd: '/etc' }); await sess('tcp', 'POST', '/', { cwd: '/etc' });
		await sess(ALL4.join(' '), 'GET', `/${S}/branches`); await sess('tcp user', 'POST', `/${S}/branches`, {}); await sess('tcp', 'GET', `/${S}/branches/`);
		await sess('tcp sock user', 'POST', `/${S}/autoname`, {}); await sess('tcp user', 'GET', `/${S}/autoname`);
		await sess('tcp sock user', 'POST', `/${S}/summary`, {}); await sess('tcp user', 'POST', `/${S}/summary`, { focus: 5 }); await sess('tcp user', 'GET', `/${S}/summary`);
		await sess('tcp sock user', 'GET', `/${S}/commands`); await sess('tcp sock user', 'GET', `/${S}/suggestions`); await sess('tcp user', 'POST', `/${S}/suggestions`, { action: 'dismiss-all' }); await sess('tcp user', 'POST', `/${S}/suggestions`, { id: 'x', action: 'send' }); await sess('tcp user', 'POST', `/${S}/suggestions`, {}); await sess('tcp user', 'PUT', `/${S}/suggestions`, {});
		// PATCH: validation paths and the socket ban on {mode}
		await sess('tcp sock user', 'PATCH', `/${S}`, {}); await sess('tcp sock user', 'PATCH', `/${S}`, { title: 'routes test two' }); await sess('tcp user', 'PATCH', `/${S}`, { title: '   ' });
		await sess('tcp sock user', 'PATCH', `/${S}`, { mode: 'bypassPermissions' }); await sess('tcp user', 'PATCH', `/${S}`, { mode: 'bogus' }); await sess('tcp user', 'PATCH', `/${S}`, { mode: 'plan' }); await sess('sock', 'PATCH', `/${S}`, { mode: 5 });
		await sess('tcp user', 'PATCH', `/${S}`, { mark: 'zzz-not-a-mark' }); await sess('tcp user', 'PATCH', `/${S}`, { systemPrompt: 'x'.repeat(200001) }); await sess('tcp user', 'PATCH', `/${S}`, { systemPrompt: 'be brief' }); await sess('tcp user', 'PATCH', `/${S}`, { systemPrompt: '' });
		await sess('tcp user', 'PATCH', `/${S}`, { model: 'nosuch-model' }); await sess('tcp user', 'PATCH', `/${S}`, { effort: 'nosuch' }); await sess('tcp user', 'PATCH', `/${S}`, { ultracode: true }); await sess('tcp user', 'PATCH', `/${S}`, { ultracode: false });
		await sess('tcp user', 'PATCH', `/${S}`, { convo: true }); await sess('tcp user', 'PATCH', `/${S}`, { convo: false }); await sess('tcp user', 'PATCH', `/${S}`, { meeting: false }); await sess('tcp user', 'PATCH', `/${S}`, { pin: 5 }); await sess('tcp user', 'PATCH', `/${S}`, { hide: 5 });
		await sess('tcp sock user', 'PATCH', `/${S}`, { pinned: true }); await sess('tcp sock user', 'PATCH', `/${S}`, { pinned: false }); await sess('tcp user', 'PATCH', `/${S}`, 'not an object'); await sess('tcp user', 'PATCH', `/${S}`); await sess('proxy', 'PATCH', `/${S}`, { pinned: false }); await sess('proxyO', 'PATCH', `/${S}`, { pinned: false }); await sess('tcp user', 'PATCH', `/${S}/`, { pinned: false });
		// events, older, refs, step
		await sess('tcp user', 'GET', `/${S}/older`); await sess('tcp user', 'GET', `/${S}/older?epoch=zzz&before=1`); await sess('tcp user', 'GET', `/${S}/refs`); await sess('tcp user', 'GET', `/${S}/refs?epoch=zzz`);
		await sess('tcp sock user', 'GET', `/${S}/step?id=nothing`); await sess('tcp user', 'GET', `/${S}/step`); await sess('tcp user', 'POST', `/${S}/step`, {}); await sess('tcp user', 'POST', `/${S}/events`, {}); await sess('tcp user', 'POST', `/${S}/older`, {});
		// reply / ask / watch (control socket only)
		await sess('tcp sock user', 'GET', `/${S}/reply`); await sess('tcp sock user', 'GET', `/${S}/reply?ask=zz`); await sess('sock', 'GET', `/${S}/reply?ask=aaaaaaaa&wait=0`); await sess('tcp user', 'POST', `/${S}/reply`, {});
		await sess('tcp sock user', 'POST', `/${S}/ask`, {}); await sess('tcp sock user', 'POST', `/${S}/ask`, { text: 'x', background: true }); await sess('sock', 'POST', `/${S}/ask`, { text: 'x', from: S }); await sess('sock', 'POST', `/${S}/ask`, { text: 'x'.repeat(200001) }); await sess('tcp user', 'GET', `/${S}/ask`);
		await sess('tcp sock user', 'POST', `/${S}/watch`, {}); await sess('sock', 'POST', `/${S}/watch`, { ask: 'zz' }); await sess('sock', 'POST', `/${S}/watch`, { ask: 'aaaaaaaa', from: S }); await sess('sock', 'POST', `/${S}/watch`, { ask: 'aaaaaaaa', from: Z });
		// messages: failing validation only
		await sess('tcp sock user', 'POST', `/${S}/messages`, {}); await sess('tcp user', 'POST', `/${S}/messages`, { text: '   ' }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x'.repeat(200001) }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', images: 'no' }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', images: Array(13).fill({ mediaType: 'image/png', data: 'AA' }) }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', files: [{ name: 'a' }] }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', files: Array(9).fill({ name: 'a', mediaType: 'text/plain', data: 'AA' }) });
		await sess('tcp user', 'POST', `/${S}/messages`); await sess('tcp user', 'GET', `/${S}/messages`); await sess('tcp user', 'PUT', `/${S}/messages`, {}); await sess('proxy', 'POST', `/${S}/messages`, {}); await sess('proxyO', 'POST', `/${S}/messages`, {}); await sess('tcp user', 'POST', `/${S}/messages/`, {}); await sess('tcp user', 'POST', `/${S}/messages/extra`, {});
		// uploads (issue #169): a raw body streamed to the chat's uploads folder; a file that says PDF but is not is refused; /messages names it as { upload }
		await sess('tcp user', 'POST', `/${S}/uploads?name=a.txt&type=text/plain`, Buffer.from('hello')); await sess('tcp user', 'POST', `/${S}/uploads?name=a.pdf&type=application/pdf`, Buffer.from('hello')); await sess('tcp user', 'POST', `/${Z}/uploads?name=a.txt`, Buffer.from('x')); await sess('tcp user', 'GET', `/${S}/uploads`); await sess('proxy', 'POST', `/${S}/uploads`, Buffer.from('x'));
		await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', files: [{ name: 'a', mediaType: 'text/plain', upload: '../x' }] }); await sess('tcp user', 'POST', `/${S}/messages`, { text: 'x', files: [{ name: 'a', mediaType: 'text/plain', upload: 'abc-1-gone.txt' }] });
		// respond / secret: banned on the socket, validation on tcp
		// a suggested side task's buttons (lib/sidetasks.mjs): the page's only, never the control socket
		await sess('sock tcp', 'POST', `/${S}/sidetask`, { id: '00000000', action: 'start' }); await sess('user', 'POST', `/${S}/sidetask`, { id: '00000000', action: 'dismiss' }); await sess('user', 'POST', `/${S}/sidetask`, {}); await sess('proxy', 'POST', `/${S}/sidetask`, {});
		await sess('tcp user', 'POST', `/${S}/respond`, { reqId: 'x', decision: 'allow' }); await sess('tcp user', 'POST', `/${S}/respond`, { reqId: 'x', answers: {} }); await sess('tcp user', 'POST', `/${S}/respond`, { reqId: 'x', dismiss: true }); await sess('sock', 'POST', `/${S}/respond`, { reqId: 'x' }); await sess('sock', 'POST', `/${S}/respond`); await sess('sock', 'GET', `/${S}/respond`); await sess('tcp user', 'GET', `/${S}/respond`); await sess('proxy', 'POST', `/${S}/respond`, {}); await sess('sock', 'POST', `/${S}/respond/extra`, {});
		await sess('tcp user', 'POST', `/${S}/secret`, { id: 'x' }); await sess('tcp user', 'POST', `/${S}/secret`, {}); await sess('tcp user', 'POST', `/${S}/secret`, { id: 'x', cancel: true }); await sess('sock', 'POST', `/${S}/secret`, { id: 'x' }); await sess('sock', 'GET', `/${S}/secret`); await sess('proxy', 'POST', `/${S}/secret`, {});
		// the rest, one by one
		await sess('tcp sock user', 'POST', `/${S}/interrupt`, {}); await sess('tcp sock user', 'POST', `/${S}/unqueue`, { id: 'nothing' }); await sess('tcp user', 'POST', `/${S}/unqueue`, {}); await sess('tcp sock user', 'POST', `/${S}/seen`, {}); await sess('tcp user', 'POST', `/${S}/%73een`, {}); await sess('tcp user', 'POST', `/${S}/seen/`, {}); await sess('tcp user', 'GET', `/${S}/seen`);
		await sess('tcp sock user', 'POST', `/${S}/sleep`, {}); await sess('tcp user', 'GET', `/${S}/sleep`); await sess('tcp user', 'POST', `/${S}/stop-task`, { taskId: 't' }); await sess('tcp user', 'POST', `/${S}/task-output`, { taskId: 't' }); await sess('tcp user', 'POST', `/${S}/task-output`, {}); await sess('tcp user', 'POST', `/${S}/task-summary`, { taskId: 't' }); await sess('tcp', 'GET', `/${S}/task-summary`);
		await sess('tcp user', 'POST', `/${S}/subagent`, {}); await sess('tcp user', 'POST', `/${S}/subagent`, { agentId: 'abcdef12' }); await sess('tcp user', 'POST', `/${S}/subagent`, { agentId: '../x' }); await sess('tcp user', 'POST', `/${S}/subagent`, { agentId: 'abcdef12', run: 'wf_aaaa1111-b2' }); await sess('tcp user', 'POST', `/${S}/subagent`, { agentId: 'abcdef12', run: '../../x' });
		await sess('tcp user', 'POST', `/${S}/push`, {}); await sess('tcp user', 'POST', `/${S}/push`, { id: 'q' }); await sess('tcp user', 'POST', `/${S}/jump`, {}); await sess('tcp user', 'POST', `/${S}/jump`, { id: 'q' });
		await sess('tcp user', 'POST', `/${S}/share`, { on: false }); await sess('tcp user', 'POST', `/${S}/share`, { suggest: true }); await sess('tcp user', 'GET', `/${S}/share`);
		await sess('sock', 'POST', `/${S}/share`, { desk: true }); await sess('sock', 'POST', `/${S}/share`, { paused: false }); await sess('sock', 'POST', `/${S}/share`, { deskOk: 'tunnel:x', on: true }); await sess('sock tcp user', 'POST', `/${S}/share`, { desk: false }); await sess('tcp user', 'POST', `/${S}/share`, { deskOk: 'tunnel:x' });
		await sess('tcp user', 'POST', `/${S}/move`, { cancel: true }); await sess('tcp user', 'POST', `/${S}/move`, { cwd: '/etc' }); await sess('tcp user', 'POST', `/${S}/move`, { account: 'nosuch' }); await sess('sock', 'POST', `/${S}/move`, { soon: true, cancel: true }); await sess('sock', 'POST', `/${S}/move`, { soon: true, cwd: '/etc' }); await sess('tcp user', 'GET', `/${S}/move`);
		await sess('tcp sock user', 'POST', `/${S}/fork`, {}); await sess('tcp user', 'POST', `/${S}/fork`, { userUuid: Z }); await sess('tcp user', 'POST', `/${S}/rewind`, {}); await sess('tcp user', 'POST', `/${S}/rewind`, { userUuid: Z }); await sess('tcp user', 'POST', `/${S}/rewind`, { userUuid: Z, branch: false }); await sess('tcp user', 'GET', `/${S}/rewind`);
		await sess('tcp user', 'POST', `/${S}/nonsense`, {}); await sess('tcp user', 'POST', `/${S}/nonsense`); await sess('tcp user', 'GET', `/${S}/nonsense`); await sess('tcp user', 'DELETE', `/${S}`); await sess('tcp user', 'PUT', `/${S}`, {}); await sess('tcp user', 'DELETE', `/${S}/messages`); await sess('tcp user', 'GET', `/${S}/a/b/c`);
		await sess('tcp user', 'GET', `/${S}/takeover`);
		// wake-ups (routes/wakes.mjs)
		await sess('tcp sock user', 'GET', `/${S}/wakes`); await sess('proxy', 'GET', `/${S}/wakes`); await sess('tcp sock user', 'POST', `/${S}/wakes`, {}); await sess('tcp user', 'POST', `/${S}/wakes`, { message: 'x', in_s: 1000000 }); await sess('tcp user', 'DELETE', `/${S}/wakes/zzzz`); await sess('tcp user', 'DELETE', `/${S}/wakes/abcdef01`); await sess('tcp user', 'POST', `/${S}/wakes/abcdef01/fire`, {}); await sess('tcp user', 'POST', `/${S}/wakes/zz/fire`, {}); await sess('tcp user', 'PUT', `/${S}/wakes`, {}); await sess('tcp user', 'GET', `/${S}/wakes/abcdef01`); await sess('tcp user', 'GET', `/${S}/wakes/abcdef01/fire`); await sess('tcp user', 'POST', `/${S}/wakes/abcdef01/other`, {}); await sess('tcp user', 'POST', `/${S}/wakes/`, {});
		// archive and back (last: it changes what the session lists as)
		await sess('tcp user', 'PATCH', `/${S}`, { archived: true }); await sess('tcp user', 'GET', `/${S}`); await sess('tcp user', 'PATCH', `/${S}`, { archived: false });
	}
} finally {
	group('SIGKILL');
	await new Promise((r) => { if (srv.exitCode !== null || srv.signalCode) r(); else srv.once('exit', r); });
	try { rmSync(D, { recursive: true, force: true }); } catch {}
}
if (process.env.RECORD) { for (const [k, v] of observed) console.log(JSON.stringify([k, v]) + ','); process.exit(0); }
const { EXPECTED } = await import('./routes.expected.mjs');
const want = new Map(EXPECTED);
for (const [k, v] of observed) { n++; const w = want.get(k); const ok = w === v; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${k}  ->  ${v}${ok ? '' : `   (expected ${w})`}`); }
for (const k of want.keys()) if (!observed.some((o) => o[0] === k)) { failed++; console.log(`FAIL missing case ${k}`); }
console.log(`${n - failed}/${n} routes as recorded`);
process.exit(failed ? 1 : 0);
