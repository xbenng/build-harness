// lib/page-html.mjs: index.html is served with versioned module URLs, so a cached old module can never sit next to a new app.js
// (Ben, 2026-11-30: Mac Safari kept an old /js/scroll-memory.js after a deploy and Enter stopped sending).
import { test, after } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pageHtml, versionedPath, keepVersion, keptFile } from '../lib/page-html.mjs';
import { CSP } from '../lib/http.mjs';

const SRC = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('index.html: import map, preloads and app.js all carry the version', () => {
	const { html } = pageHtml(SRC, 'abc123', CSP);
	assert.ok(!html.includes('__BUILD_VERSION__'));
	assert.match(html, /<meta name="build-version" content="abc123">\n<script type="importmap">\{"imports":\{"\/js\/":"\/v\/abc123\/js\/"\}\}<\/script>/);
	assert.ok(html.indexOf('type="importmap"') < html.indexOf('rel="modulepreload"'), 'the map comes before the first preload');
	assert.ok(html.includes('<script type="module" src="/v/abc123/app.js"></script>'));
	assert.ok(!/href="\/js\//.test(html), 'no preload left at a plain /js/ URL');
	assert.equal((html.match(/rel="modulepreload" href="\/v\/abc123\/js\//g) || []).length, (SRC.match(/rel="modulepreload" href="\/js\//g) || []).length);
});

test('CSP allows exactly the import map (by hash) and still no other inline script', () => {
	const { html, csp } = pageHtml(SRC, 'v2', CSP);
	const body = html.match(/<script type="importmap">([^<]*)<\/script>/)[1];
	const hash = createHash('sha256').update(body).digest('base64');
	assert.ok(csp.includes(`script-src 'self' 'sha256-${hash}';`));
	assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
	assert.ok(csp.startsWith("default-src 'self'; script-src"));
	assert.ok(csp.endsWith(CSP.slice(CSP.indexOf("img-src"))));
});

test('a new version gives new URLs and a new hash; the same one is reused', () => {
	const a = pageHtml(SRC, 'one', CSP), b = pageHtml(SRC, 'two', CSP);
	assert.notEqual(a.csp, b.csp);
	assert.ok(b.html.includes('/v/two/js/core.js') && !b.html.includes('/v/one/'));
	assert.equal(pageHtml(SRC, 'two', CSP), b);
	assert.notEqual(pageHtml(SRC + ' ', 'two', CSP), b, 'a changed index.html is not served from the memo');
});

test('versionedPath maps only /v/<version>/app.js and /v/<version>/js/<name>.js', () => {
	assert.deepEqual(versionedPath(['v', 'abc', 'app.js']), ['app.js']);
	assert.deepEqual(versionedPath(['v', 'abc', 'js', 'scroll-memory.js']), ['js', 'scroll-memory.js']);
	for (const seg of [['v', 'abc', 'index.html'], ['v', 'abc', 'js', 'sub', 'a.js'], ['v', 'abc', 'js', '..', 'x.js'], ['v', 'abc', 'js', '../server.mjs'], ['v', 'a/b', 'app.js'], ['v', '..', 'app.js'], ['v', '.x', 'app.js'], ['v', 'abc'], ['js', 'core.js'], ['app.js'], ['v', 'abc', 'js', 'core.css']])
		assert.equal(versionedPath(seg), null, seg.join('/'));
});

// public issue #115: each version's module bytes are kept, so /v/<old>/… still answers the old bytes after a page-only deploy
test('keepVersion: old versions keep their bytes, unchanged files share one Buffer, the oldest go past 8', () => {
	keepVersion('k1', new Map([['app.js', Buffer.from('a1')], ['js/x.js', Buffer.from('x')]]));
	keepVersion('k2', new Map([['app.js', Buffer.from('a2')], ['js/x.js', Buffer.from('x')]]));
	assert.equal(String(keptFile('k1', 'app.js')), 'a1');
	assert.equal(String(keptFile('k2', 'app.js')), 'a2');
	assert.equal(keptFile('k1', 'js/x.js'), keptFile('k2', 'js/x.js')); // the same Buffer
	assert.equal(keptFile('k2', 'js/nope.js'), null);
	assert.equal(keptFile('nope', 'app.js'), null);
	for (let i = 3; i <= 9; i++) keepVersion(`k${i}`, new Map([['app.js', Buffer.from(`a${i}`)]]));
	assert.equal(keptFile('k1', 'app.js'), null);
	assert.equal(String(keptFile('k2', 'app.js')), 'a2');
});

// the real server: / carries the map and its hash in the CSP; /v/ serves only app.js and js/*.js
test('server: / and /v/ paths', async () => {
	const D = mkdtempSync(path.join(os.tmpdir(), 'page-html-')), port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'BUILD_LIVE']) delete env[k];
	const srv = spawn('node', [new URL('../server.mjs', import.meta.url).pathname], { env: { ...env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, ACCOUNTS: `personal:${D}/claude`, BUILD_CTL_SOCKET: `${D}/ctl.sock`, CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-ph-${port}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', SEARCH_WARM: '0', DESKTOPS: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	after(async () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch {} await new Promise((r) => (srv.exitCode !== null || srv.signalCode ? r() : srv.once('exit', r))); rmSync(D, { recursive: true, force: true }); });
	let log = ''; await new Promise((r) => { const t = setTimeout(r, 15000); const f = (c) => { log += c || ''; if (/build on /.test(log)) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); });
	const B = `http://127.0.0.1:${port}`;
	const page = await fetch(B + '/'), html = await page.text(), csp = page.headers.get('content-security-policy') || '';
	const v = html.match(/<meta name="build-version" content="([^"]+)">/)[1];
	assert.ok(html.includes(`{"/js/":"/v/${v}/js/"}`) && html.includes(`src="/v/${v}/app.js"`));
	const body = html.match(/<script type="importmap">([^<]*)<\/script>/)[1];
	assert.ok(csp.includes(`'sha256-${createHash('sha256').update(body).digest('base64')}'`), csp);
	const status = async (p) => (await fetch(B + p)).status;
	for (const p of [`/v/${v}/app.js`, `/v/${v}/js/core.js`, '/app.js', '/js/core.js']) assert.equal(await status(p), 200, p);
	for (const p of [`/v/${v}/index.html`, `/v/${v}/js/..%2Fapp.js`, `/v/${v}/js/nope.js`, '/v/.x/app.js', `/v/${v}/js/sub/a.js`]) assert.equal(await status(p), 404, p);
	assert.match((await fetch(`${B}/v/${v}/js/core.js`)).headers.get('content-type'), /javascript/);
	// public issue #115: the current version's modules are cached for good; another version's are never stored; unversioned files revalidate
	const cur = await fetch(`${B}/v/${v}/js/core.js`), cc = (r) => r.headers.get('cache-control');
	assert.equal(cc(cur), 'private, max-age=31536000, immutable');
	assert.equal(await cur.text(), readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8'));
	assert.equal(cur.headers.get('etag'), null); // immutable: never revalidated, so no validator bytes
	assert.equal(cur.headers.get('x-frame-options'), null); assert.equal(cur.headers.get('x-content-type-options'), 'nosniff'); // a script is never framed; nosniff stays
	assert.equal(cc(await fetch(`${B}/v/${v}/app.js`, { headers: { 'accept-encoding': 'identity' } })), 'private, max-age=31536000, immutable');
	const old = await fetch(`${B}/v/old/js/core.js`); // a version this server does not hold: never today's bytes under its URL
	assert.equal(old.status, 404); assert.equal(cc(old), 'no-store');
	assert.equal(await status(`/v/${v}/app.js/`), 404);
	const css = await fetch(`${B}/app.css`);
	assert.equal(cc(css), 'no-cache');
	assert.equal((await fetch(`${B}/app.css`, { headers: { 'if-none-match': css.headers.get('etag') } })).status, 304);
	assert.equal((await fetch(`${B}/js`, { redirect: 'manual' })).status, 302);
});
