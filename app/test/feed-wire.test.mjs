// Characterisation of the sidebar's event feed (GET /api/feed), architecture roadmap stage 2: what a subscriber receives for each
// kind of change, byte for byte, on a THROWAWAY instance this test starts itself (no Claude is run, no push is sent):
//   the version line first, a chat change ('changed', debounced into one line), a board change, a jobs change, a tools change,
//   a prefs change, a restart notice; a closed page is dropped without errors and the others keep receiving.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));

const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-feed-'); for (const d of ['data', 'scratch', 'claude', 'jobs', 'jstate']) mkdirSync(`${D}/${d}`);
const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'BUILD_CTL_SOCKET', 'BUILD_LIVE', 'PORT']) delete env[k];
// and the live unit's job settings a chat shell inherits (JOBS_BACKEND=builtin would ignore this test's CJOB_* folders: no jobs line)
for (const k of Object.keys(env)) if (/^(JOBS_|CJOB_)/.test(k) || k === 'NAS_PROBE') delete env[k];
const srv = spawn('node', ['--import', path.join(here, 'lib/feed-spy.mjs'), path.join(here, '../server.mjs')], { env: { ...env, PORT: String(port), HOST: '127.0.0.1', ACCOUNTS: `personal:${D}/claude`, DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, CJOB_JOBS: `${D}/jobs`, CJOB_STATE: `${D}/jstate`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-fw-${port}`, TOOLS_WRITE: '1', VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', BOARD_TRIAGE: 'rules', SHARE_NOTIFY: '0', SEARCH_WARM: '0', BUILD_TEST_INSTANCE: D }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
process.on('exit', () => group('SIGKILL'));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { group('SIGKILL'); process.exit(130); });
let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
await new Promise((r) => { const t = setTimeout(r, 20000); const f = () => { if (/control socket/.test(log) && /build on /.test(log)) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); });
// every boot pings the feed once (resumeAfterRestart releases the restart hold: lib/restart-hold.mjs); wait until that debounced
// "changed" has gone out, or the first subscriber may get it as a third line (bounded: a boot without that ping just goes on)
await new Promise((r) => { const t = setTimeout(r, 5000); const f = () => { if (log.includes('[feed-spy] sent changed')) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); f(); });

const call = (method, p, body) => new Promise((resolve, reject) => {
	const payload = body === undefined ? null : JSON.stringify(body);
	const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {} }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s })); });
	r.on('error', reject); if (payload) r.write(payload); r.end();
});
// a feed subscriber: the raw bytes received, so the wire format is compared exactly
function subscribe() {
	const sub = { raw: '', req: null, res: null, errors: 0 };
	sub.ready = new Promise((resolve) => { sub.req = http.get({ host: '127.0.0.1', port, path: '/api/feed' }, (res) => { sub.res = res; res.setEncoding('utf8'); res.on('data', (c) => { sub.raw += c; sub.tick?.(); }); res.on('error', () => sub.errors++); resolve(); }); sub.req.on('error', () => {}); });
	sub.waitFor = (needle, ms = 6000) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error(`no ${needle} in ${JSON.stringify(sub.raw)}`)), ms); const chk = () => { if (sub.raw.includes(needle)) { clearTimeout(t); sub.tick = null; resolve(); } }; sub.tick = chk; chk(); });
	sub.take = () => { const s = sub.raw; sub.raw = ''; return s; };
	return sub;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (raw) => raw.split('\n\n').filter(Boolean);

test.after(() => { group('SIGKILL'); rmSync(D, { recursive: true, force: true }); });

test('the feed: version line first, then one line per kind of change, byte for byte', async () => {
	const a = subscribe(), b = subscribe(); await a.ready; await b.ready;
	await a.waitFor('"t":"version"'); await b.waitFor('"t":"version"');
	const first = lines(a.take());
	assert.equal(first.length, 2); assert.equal(first[0], ': hi'); assert.match(first[1], /^data: \{"t":"version","version":"[^"]+"\}$/);
	assert.equal(a.res.headers['content-type'], 'text/event-stream');
	b.take();

	// a chat change: several changes inside the 150 ms window arrive as ONE line
	let r = await call('POST', '/api/sessions', { cwd: `${D}/scratch`, account: 'personal' }); assert.ok(r.status === 200 || r.status === 201, r.body);
	const id = JSON.parse(r.body).id; assert.ok(id);
	await a.waitFor('"t":"changed"'); await sleep(400);
	assert.equal(a.take(), 'data: {"t":"changed"}\n\n', 'one debounced changed line');
	b.take();

	// a rename (what the page does) pings the feed too
	r = await call('PATCH', `/api/sessions/${id}`, { title: 'Feed wire test' }); assert.ok(r.status < 300, r.body);
	await a.waitFor('"t":"changed"'); await sleep(400);
	assert.equal(a.take(), 'data: {"t":"changed"}\n\n');
	// the listeners server.mjs registers with chat.feed.onPing all ran for the ping (board, background replies, follows)
	await sleep(500);
	for (const tag of ['board', 'bgreplies', 'follows']) assert.ok(log.includes(`[feed-spy] ${tag}`), `${tag} listener not called by a feed ping: ${log.slice(-400)}`);
	await b.waitFor('"t":"changed"'); b.take();

	// a board change
	r = await call('POST', '/api/board', { text: 'note for the feed test', source: 'digest', from: 'test', context: 'x' }); assert.equal(r.status, 201, r.body);
	await a.waitFor('{"t":"board"}'); await sleep(900);
	assert.ok(lines(a.take()).includes('data: {"t":"board"}'), 'board line');
	b.take();

	// a prefs change goes out as the event itself, with the page's tab id
	r = await call('PUT', '/api/prefs', { accent: '#112233', tab: 'tab-1' }); assert.equal(r.status, 200, r.body);
	await a.waitFor('"t":"prefs"');
	const pl = lines(a.take()).find((l) => l.includes('"t":"prefs"'));
	assert.match(pl, /^data: \{"t":"prefs","tab":"tab-1","accent":\{"v":"#112233","at":\d+\}\}$/);
	b.take();

	// a tools change
	r = await call('PUT', '/api/tools', { account: 'personal', kind: 'server', id: 'nope', enabled: true });
	if (r.status < 300) { await a.waitFor('{"t":"tools","account":"personal"}'); assert.ok(lines(a.take()).includes('data: {"t":"tools","account":"personal"}')); }
	else assert.fail(`tools PUT ${r.status} ${r.body}`);
	b.take();

	// a jobs change: a file written under the cjob state folder (debounced 400 ms)
	mkdirSync(`${D}/jstate/j1/runs`, { recursive: true }); writeFileSync(`${D}/jstate/j1/runs/1.json`, '{}');
	await a.waitFor('{"t":"jobs"}'); assert.ok(lines(a.take()).includes('data: {"t":"jobs"}'));
	b.take();

	// a restart notice: the deploy's restart-pending.json appears
	writeFileSync(`${D}/data/restart-pending.json`, JSON.stringify({ since: Date.now(), going: false, now: false }));
	await a.waitFor('{"t":"restart"}', 8000); assert.ok(lines(a.take()).includes('data: {"t":"restart"}'));
	await b.waitFor('{"t":"restart"}');

	// one page closes: no error in the server log, the other still receives
	a.req.destroy(); await sleep(200); b.take();
	await call('PUT', '/api/prefs', { accent: '#445566', tab: 'tab-2' });
	await b.waitFor('#445566');
	assert.ok(!/(Unhandled|ERR_STREAM|write after end)/i.test(log), log.slice(-500));
	b.req.destroy();
});
