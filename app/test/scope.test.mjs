// test/scope.mjs: which perf groups and smoke checks a change needs, from the files it touches; and smoke-run's SMOKE_ONLY filter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scopeOf } from './scope.mjs';
import { CHECK_NAMES } from './smoke-run.mjs';

const S = (...files) => scopeOf(files, CHECK_NAMES);

test('a page module runs the boot checks and its own, and the page perf group', () => {
	const s = S('app/public/js/sidebar.js');
	assert.deepEqual(s.perf, ['page']);
	for (const n of ['boot-stub', 'sidebar-stub', 'status-chip-stub']) assert.ok(s.smoke.includes(n), n);
	assert.ok(!s.smoke.includes('e2e-glide') && !s.smoke.includes('composer-stub'));
});

test('files the whole page shares, the harness, or an unknown page file mean the full smoke', () => {
	for (const f of ['app/public/app.js', 'app/public/index.html', 'app/public/sw.js', 'app/public/js/core.js', 'app/test/page-stub.mjs', 'app/test/lib/browser.mjs', 'app/public/js/brand-new.js'])
		assert.equal(S(f).smoke, 'all', f);
});

test('docs, scripts, unit tests and unmapped server code need no smoke; server code needs the api perf group', () => {
	const s = S('app/lib/wakes.mjs', 'app/routes/board.mjs', 'docs/features/x.md', 'scripts/check.sh', 'app/test/feed.test.mjs');
	assert.deepEqual(s.perf, ['api']); assert.deepEqual(s.smoke, []);
	assert.deepEqual(S('CLAUDE.md').perf, []); assert.deepEqual(S('deploy/ship.sh', 'CLAUDE.md').smoke, []);
});

test('server files the page runs on name instance-backed checks (SERVER_MAP), never stubs and not CORE (2026-12-22, audit CI-7)', () => {
	const s = S('app/lib/chat.mjs', 'app/routes/sessions.mjs', 'app/server.mjs');
	assert.ok(s.smoke.length > 0 && s.smoke.every((n) => n.startsWith('e2e-')), s.smoke.join(' '));
	for (const n of ['e2e-sidebar-jump', 'e2e-shortcuts']) assert.ok(s.smoke.includes(n), n);
	assert.ok(S('app/lib/files.mjs').smoke.includes('e2e-file-guess'));
	assert.ok(S('app/lib/files.mjs').smoke.includes('e2e-office'), 'the SMOKE_MAP entry still counts beside SERVER_MAP');
	assert.deepEqual(S('app/routes/push.mjs').smoke, ['e2e-notice-dismiss']);
});

test('a file in several map entries gets every entry\'s checks, CORE once (audit CI-7: find() took the first only)', () => {
	const cs = S('app/public/js/chat-sheets.js').smoke;
	for (const n of ['boot-stub', 'views-stub', 'e2e-shortcuts', 'sheets-stub', 'btw-shade-stub', 'compaction-stub', 'e2e-wake-marks', 'e2e-quick-find', 'sheets-more-stub'])
		assert.ok(cs.includes(n), `chat-sheets.js: ${n}`);
	assert.equal(cs.filter((n) => n === 'boot-stub').length, 1);
	const se = S('app/public/js/session.js').smoke;
	for (const n of ['compaction-stub', 'e2e-wake-marks', 'marks-title-stub', 'e2e-glide']) assert.ok(se.includes(n), `session.js: ${n}`);
	for (const [f, n] of [['app/public/js/composer.js', 'compaction-stub'], ['app/public/js/sidebar.js', 'e2e-wake-marks'], ['app/public/js/activity.js', 'compaction-stub'], ['app/public/js/sysmsg.js', 'marks-title-stub']])
		assert.ok(S(f).smoke.includes(n), `${f}: ${n}`);
});

test('a changed smoke check runs itself; a * entry matches every check with that prefix; side pages run nothing', () => {
	assert.deepEqual(S('app/test/cards-stub.mjs').smoke, ['cards-stub']);
	const sess = S('app/public/js/session.js').smoke;
	assert.ok(CHECK_NAMES.filter((n) => n.startsWith('session-')).every((n) => sess.includes(n)) && sess.some((n) => n.startsWith('session-')));
	assert.deepEqual(S('app/public/desktop/desk.js').smoke, []);
	assert.ok(S('app/public/js/win-chrome.js').smoke.includes('e2e-frame-open')); // the apps' frame windows (js/frame-open.js, 2026-12-23)
	const vp = S('app/public/voice/index.html'); assert.ok(vp.smoke.includes('e2e-speech-vol')); assert.deepEqual(vp.perf, []); // the voice page: the one check that loads it (2026-12-19)
	assert.equal(S('app/public/js/transcript.js').smoke.includes('e2e-glide'), true);
});

test('every check the map names exists in the runner (a renamed check must be renamed in the map too)', async () => {
	const src = (await import('node:fs')).readFileSync(path.join(import.meta.dirname, 'scope.mjs'), 'utf8');
	const names = new Set([...src.matchAll(/'([a-z][a-z0-9-]*(?:-stub|-\*)|e2e-[a-z0-9-]+)'/g)].map((m) => m[1]));
	for (const n of names) assert.ok(n.endsWith('*') ? CHECK_NAMES.some((c) => c.startsWith(n.slice(0, -1))) : CHECK_NAMES.includes(n), `${n} is not a smoke check`);
});

test('SMOKE_ONLY runs only the named checks, and refuses an unknown name', () => {
	const T = mkdtempSync(path.join(os.tmpdir(), 'scope-test-'));
	try {
		const list = path.join(T, 'l.json'), mk = (n) => ({ name: n, secs: 0, argv: ['node', '-e', `console.log('${n} ran')`] });
		writeFileSync(list, JSON.stringify([mk('a'), mk('b'), mk('c')]));
		const run = (only) => spawnSync('node', [path.join(import.meta.dirname, 'smoke-run.mjs')], { env: { ...process.env, SMOKE_CHECKS: list, SMOKE_ONLY: only, SMOKE_TMP: '' }, encoding: 'utf8', timeout: 20000 });
		const r = run('a,c');
		assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /a ran/); assert.match(r.stdout, /c ran/); assert.doesNotMatch(r.stdout, /b ran/);
		const bad = run('zz'); assert.equal(bad.status, 1); assert.match(bad.stdout, /no such check: zz/);
	} finally { rmSync(T, { recursive: true, force: true }); }
});

test('a golden or a split body runs the checks that own it; the server file that writes the page means the full smoke', () => {
	assert.deepEqual(S('app/test/sidebar-stub.golden.json').smoke, ['sidebar-stub']);
	const g = S('app/test/session-stub.golden.json').smoke, b = S('app/test/lib/shell-stub-body.mjs').smoke;
	assert.ok(g.length >= 2 && g.every((n) => n.startsWith('session-')), g.join(' '));
	assert.ok(b.length >= 2 && b.every((n) => n.startsWith('shell-')), b.join(' '));
	assert.equal(S('app/lib/page-html.mjs').smoke, 'all');
});

test('app.css no longer means the full smoke: the boot checks plus the layout set, and the page perf group', () => {
	const s = S('app/public/app.css');
	assert.notEqual(s.smoke, 'all');
	for (const n of ['boot-stub', 'views-stub', 'sidebar-stub', 'header-fit-stub', 'transcript-stub', 'composer-stub', 'viewer-stub', 'sheets-stub']) assert.ok(s.smoke.includes(n), n);
	assert.ok(s.smoke.length >= 10 && s.smoke.length <= 16, `${s.smoke.length} checks`);
	assert.deepEqual(s.perf, ['page']); assert.equal(s.perfRequired, false);
	assert.equal(S('app/public/app.css', 'app/public/app.js').smoke, 'all'); // another file that needs everything still wins
});

test('perf is required before the merge only for the request path and the page boot', () => {
	for (const f of ['app/server.mjs', 'app/lib/chat.mjs', 'app/lib/feed.mjs', 'app/routes/sessions.mjs', 'app/routes/feed.mjs', 'app/lib/session-index.mjs', 'app/lib/transcripts.mjs', 'app/lib/auth.mjs', 'app/lib/gate.mjs', 'app/lib/http.mjs', 'app/lib/page-html.mjs', 'app/public/app.js', 'app/public/index.html', 'app/public/js/core.js', 'app/public/sw.js']) {
		const s = S(f); assert.equal(s.perfRequired, true, f); assert.ok(s.perf.length, f); assert.deepEqual(s.hot, [f]);
	}
	for (const f of ['app/lib/files.mjs', 'app/routes/files.mjs', 'app/public/js/sidebar.js', 'app/public/app.css', 'app/lib/jobs.mjs']) {
		const s = S(f); assert.equal(s.perfRequired, false, f); assert.ok(s.perf.length, `${f} still names its group for the perf watch`);
	}
	const mixed = S('app/lib/files.mjs', 'app/lib/chat.mjs'); assert.equal(mixed.perfRequired, true); assert.deepEqual(mixed.hot, ['app/lib/chat.mjs']);
	assert.equal(S('docs/features/x.md').perfRequired, false);
});

test('the CLI prints perf: required, perf: after merge or perf: none', () => {
	const run = (f) => { const T = mkdtempSync(path.join(os.tmpdir(), 'scope-cli-')); try {
		const g = (...a) => spawnSync('git', a, { cwd: T, encoding: 'utf8' });
		g('init', '-q', '-b', 'master'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
		spawnSync('mkdir', ['-p', path.join(T, path.dirname(f))]); writeFileSync(path.join(T, f), 'x\n');
		return spawnSync('node', [path.join(import.meta.dirname, 'scope.mjs'), 'master'], { cwd: T, encoding: 'utf8' }).stdout;
	} finally { rmSync(T, { recursive: true, force: true }); } };
	assert.match(run('app/lib/chat.mjs'), /^perf: required api /m);
	assert.match(run('app/lib/files.mjs'), /^perf: after merge \(api;/m);
	assert.match(run('docs/x.md'), /^perf: none$/m);
});
