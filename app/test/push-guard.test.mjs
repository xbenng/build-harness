// .githooks/push-guard.mjs: the commits of a push to a public remote are read for private values before anything leaves.
// Real git, a throwaway repo and a bare "remote" beside it; the hooks are copied to a folder of their own, as the ship lane installs them.
// The private values here are made up (a host "zorgon-nas", a person "Quentin Zed").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isLocalUrl, isGuarded, buildMatcher, scanLog, scanPaths, format } from '../../.githooks/push-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|BUILD_PRIVATE_|BUILD_PUSH_GUARD_)/.test(k)));
let T, HOOKS, WORDS, NAMES, n = 0;
before(() => {
	T = fs.mkdtempSync(path.join(os.tmpdir(), 'push-guard-test-'));
	HOOKS = path.join(T, 'hooks'); fs.mkdirSync(HOOKS);
	for (const f of ['pre-push', 'push-guard.mjs']) { fs.copyFileSync(path.join(ROOT, '.githooks', f), path.join(HOOKS, f)); fs.chmodSync(path.join(HOOKS, f), 0o755); }
	WORDS = path.join(T, 'words.txt'); fs.writeFileSync(WORDS, 'zorgon-(nas|vm)|(^|[^0-9.])10\\.99\\.[0-9]{1,3}\\.[0-9]{1,3}\n');
	NAMES = path.join(T, 'names.txt'); fs.writeFileSync(NAMES, '# people\nQuentin Zed\nZed\n');
});
after(() => fs.rmSync(T, { recursive: true, force: true }));

const ME = { GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test' };
function g(cwd, args, env = {}) {
	const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...clean, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...ME, BUILD_PRIVATE_WORDS_FILE: WORDS, BUILD_PRIVATE_NAMES_FILE: NAMES, BUILD_PUSH_GUARD_ALL: '1', ...env } });
	return { code: r.status, out: r.stdout, err: r.stderr };
}
// a repo with one clean commit already on its remote `pub` (a bare repo), hooks on
function repo() {
	const d = path.join(T, `r${++n}`), bare = path.join(T, `r${n}.git`);
	g(T, ['init', '-q', '--bare', '-b', 'trunk', bare]); g(T, ['init', '-q', '-b', 'trunk', d]);
	g(d, ['config', 'core.hooksPath', HOOKS]); g(d, ['remote', 'add', 'pub', bare]);
	fs.writeFileSync(path.join(d, 'a.txt'), 'one\n'); g(d, ['add', '-A']); g(d, ['commit', '-qm', 'first']);
	assert.equal(g(d, ['push', '-q', 'pub', 'trunk']).code, 0);
	return { d, bare };
}
function commit(d, file, text, msg, env) { fs.mkdirSync(path.dirname(path.join(d, file)), { recursive: true }); fs.writeFileSync(path.join(d, file), text); g(d, ['add', '-A']); assert.equal(g(d, ['commit', '-qm', msg], env).code, 0); }
const onRemote = (bare, ref) => g(bare, ['rev-parse', '-q', '--verify', ref]).code === 0;

test('which remotes are publications: everything that is not a folder on this machine', () => {
	const none = () => false;
	for (const u of ['https://github.com/o/r.git', 'git@github.com:o/r.git', 'ssh://git@host/o/r', 'github.com:o/r.git', 'gh:o/r.git', 'localhost:foo', 'ext::ssh h x', 'hg::https://h/x', 'r.git']) assert.equal(isLocalUrl(u, none), false, u);
	for (const u of ['.', '..', '/tmp/x.git', '../x', './x', '~/x', 'file:///tmp/x.git', '']) assert.equal(isLocalUrl(u, none), true, u);
	assert.equal(isLocalUrl('r.git', (p) => p === 'r.git'), true);   // a folder that exists, named without ./
	assert.equal(isLocalUrl(T), true);
	assert.equal(isGuarded('git@github.com:o/r.git'), true);
	assert.equal(isGuarded('git@github.com:o/r-private.git', { exempt: 'o/r-private' }), false);
	assert.equal(isGuarded('/tmp/x.git'), false);
	assert.equal(isGuarded('/tmp/x.git', { all: true }), true);
	assert.equal(isGuarded('/tmp/x.git', { all: true, exempt: 'x\\.git$' }), false);
	assert.equal(isGuarded('git@github.com:o/r.git', { exempt: '(' }), true);   // a broken exempt expression exempts nothing
});

test('names match as whole words, the words file as an expression; no list is no matcher', () => {
	const re = buildMatcher({ words: 'zorgon-(nas|vm)\n', names: '# c\nZed\n' });
	assert.ok(re.test('on zorgon-vm now')); assert.ok(re.test('ask Zed.')); assert.ok(!re.test('Zedekiah')); assert.ok(!re.test('zorgon'));
	assert.equal(buildMatcher({ words: '\n', names: '# only a comment\n' }), null);
	assert.ok(buildMatcher({ names: 'a.b (c)\n' }).test('x a.b (c) y')); assert.ok(!buildMatcher({ names: 'a.b\n' }).test('axb'));
});

test('scanLog and scanPaths: fields by this run\'s marker, every + line inside a hunk, CRLF, paths apart from the patch', () => {
	const re = buildMatcher({ words: 'zorgon-nas$', names: 'Zed' }), M = '\x01abc';
	const log = [`${M}C abc`, `${M}AN Zed`, `${M}AE zed@example.test`, `${M}CN Dev`, `${M}CE dev@example.test`, `${M}M`, 'Subject', '', 'moved to zorgon-nas', '\x01E', 'after a forged end: zorgon-nas', `${M}E`,
		'diff --git a/x.js b/x.js', '--- a/x.js', '+++ b/x.js', '@@ -3,1 +7,4 @@', '-old zorgon-nas', '+fine', '+host = zorgon-nas\r', '+++zorgon-nas', '++ b/not-a-header zorgon-nas',
		'diff --git a/p.png b/p.png', 'Binary files a/p.png and b/p.png differ'].join('\n');
	const { hits, binary } = scanLog(log, re, M);
	assert.deepEqual(hits.map((h) => h.where), ['message', 'message', 'x.js:8', 'x.js:9', 'x.js:10']);
	assert.equal(binary, 1);
	const mine = scanLog(log.replace(`${M}CN Dev`, `${M}CN Zed`), re, M).hits.map((h) => h.where);
	assert.deepEqual(mine.slice(0, 2), ['committer', 'author']);
	const paths = scanPaths(`${M}abc\0\nok.txt\0notes/Zed.md\0${M}def\0\nzorgon-nas\0`, re, M);
	assert.deepEqual(paths.map((h) => `${h.sha} ${h.text}`), ['abc notes/Zed.md', 'def zorgon-nas']);
	assert.ok(format(M).startsWith(`${M}C %H`));
});

test('a clean push goes through; a private value in a message, a line or a path stops it', () => {
	const { d, bare } = repo();
	commit(d, 'b.txt', 'two\n', 'second');
	assert.equal(g(d, ['push', '-q', 'pub', 'trunk']).code, 0);
	commit(d, 'c.txt', 'three\n', 'copied from zorgon-nas');
	let r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/m']);
	assert.equal(r.code, 1); assert.match(r.err, /NOT pushed/); assert.match(r.err, /message: "zorgon-nas"/); assert.ok(!onRemote(bare, 'refs/heads/m'));
	g(d, ['commit', '-q', '--amend', '-m', 'third']);
	commit(d, 'd.txt', 'a\nb\nserver 10.99.1.7 here\n', 'fourth');
	r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/l']);
	assert.equal(r.code, 1); assert.match(r.err, /d\.txt:3: /); assert.ok(!onRemote(bare, 'refs/heads/l'));
	// taking the line out in a later commit does not help: the earlier commit still carries it
	commit(d, 'd.txt', 'a\nb\n', 'fifth');
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/l']).code, 1);
	g(d, ['reset', '-q', '--hard', 'HEAD~2']);
	commit(d, 'notes/Quentin Zed.md', 'hello\n', 'sixth');
	r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/p']);
	assert.equal(r.code, 1); assert.match(r.err, / path: /);
});

test('only commits the remote lacks are read; a branch pushed by URL is measured against what the remote holds', () => {
	const { d, bare } = repo();
	commit(d, 'b.txt', 'x\n', 'from zorgon-vm');
	assert.equal(g(d, ['push', '-q', '--no-verify', 'pub', 'trunk']).code, 0);   // it got there some other day
	commit(d, 'c.txt', 'y\n', 'clean');
	assert.equal(g(d, ['push', '-q', 'pub', 'trunk']).code, 0);
	commit(d, 'e.txt', 'z\n', 'clean too');
	assert.equal(g(d, ['push', '-q', bare, 'HEAD:refs/heads/by-url']).code, 0);
	assert.ok(onRemote(bare, 'refs/heads/by-url'));
	commit(d, 'f.txt', 'zorgon-nas\n', 'not clean');
	assert.equal(g(d, ['push', '-q', bare, 'HEAD:refs/heads/by-url']).code, 1);
	assert.equal(g(d, ['push', '-q', 'pub', ':refs/heads/by-url']).code, 0);   // a delete publishes nothing
});

test('the committer is read, and the author when it is the same person; someone else\'s authorship is theirs', () => {
	const { d } = repo();
	commit(d, 'b.txt', 'x\n', 'their work', { GIT_AUTHOR_NAME: 'Quentin Zed', GIT_AUTHOR_EMAIL: 'q@elsewhere.test' });
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/a']).code, 0);
	commit(d, 'c.txt', 'x\n', 'my work', { GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@zorgon-vm.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@zorgon-vm.test' });
	const r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/b']);
	assert.equal(r.code, 1); assert.match(r.err, /committer: /); assert.match(r.err, /author: /);
});

test('exempt remotes, a missing list, and a named list that cannot be read', () => {
	const { d, bare } = repo();
	commit(d, 'b.txt', 'x\n', 'on zorgon-nas');
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/local'], { BUILD_PUSH_GUARD_ALL: '' }).code, 0);   // a folder on this machine
	g(d, ['config', 'build.pushGuardExempt', `${path.basename(bare).replace('.', '\\.')}$`]);
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/exempt']).code, 0);
	g(d, ['config', '--unset', 'build.pushGuardExempt']);
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/nolist'], { BUILD_PRIVATE_WORDS_FILE: '', BUILD_PRIVATE_NAMES_FILE: '' }).code, 0);   // nothing to guard
	const r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/gone'], { BUILD_PRIVATE_WORDS_FILE: path.join(T, 'missing.txt') });
	assert.equal(r.code, 1); assert.match(r.err, /cannot be read/); assert.ok(!onRemote(bare, 'refs/heads/gone'));
	// the commit above is on the remote by now (the pushes that went through), so each case below needs a new one
	commit(d, 'c.txt', 'x\n', 'again on zorgon-nas');
	g(d, ['config', 'build.privateWordsFile', WORDS]);   // the setting works like the variable
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/conf'], { BUILD_PRIVATE_WORDS_FILE: '', BUILD_PRIVATE_NAMES_FILE: '' }).code, 1);
	g(d, ['push', '-q', '--no-verify', 'pub', 'HEAD:refs/heads/seen']); commit(d, 'e.txt', 'x\n', 'and again on zorgon-vm');
	fs.mkdirSync(path.join(d, 'scripts')); fs.copyFileSync(WORDS, path.join(d, 'scripts/private-words.txt')); g(d, ['config', '--unset', 'build.privateWordsFile']);
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/tree'], { BUILD_PRIVATE_WORDS_FILE: '', BUILD_PRIVATE_NAMES_FILE: '' }).code, 1);   // the list kept in the tree
});

test('what a patch does not show as text: a renamed file, a binary file, a line that starts with ++, a forged marker, CRLF', () => {
	const { d, bare } = repo();
	const refused = (ref, re) => { const r = g(d, ['push', '-q', 'pub', `HEAD:refs/heads/${ref}`]); assert.equal(r.code, 1, ref); assert.match(r.err, re, ref); assert.ok(!onRemote(bare, `refs/heads/${ref}`), ref); g(d, ['reset', '-q', '--hard', 'pub/trunk']); };
	g(d, ['mv', 'a.txt', 'zorgon-nas.txt']); g(d, ['commit', '-qm', 'renamed']);
	refused('rename', / path: "zorgon-nas"/);
	commit(d, 'zorgon-vm.bin', Buffer.from([0, 1, 2, 0, 255]), 'a picture');
	refused('binary', / path: "zorgon-vm"/);
	commit(d, 'b.txt', 'x\n++zorgon-nas\n', 'plus plus');
	refused('plusplus', /b\.txt:2: /);
	commit(d, 'b.txt', 'x\n', 'subject\n\n\x01E\nthen zorgon-nas');
	refused('marker', /message: "zorgon-nas"/);
	fs.writeFileSync(WORDS, 'zorgon-(nas|vm)$\n');
	try { commit(d, 'b.txt', 'on zorgon-nas\r\n', 'crlf'); refused('crlf', /b\.txt:1: /); }
	finally { fs.writeFileSync(WORDS, 'zorgon-(nas|vm)|(^|[^0-9.])10\\.99\\.[0-9]{1,3}\\.[0-9]{1,3}\n'); }
	// deleting a file with such a name publishes nothing new
	g(d, ['mv', 'a.txt', 'zorgon-nas.txt']); g(d, ['commit', '-qm', 'renamed']); assert.equal(g(d, ['push', '-q', '--no-verify', 'pub', 'trunk']).code, 0);
	g(d, ['rm', '-q', 'zorgon-nas.txt']); g(d, ['commit', '-qm', 'gone']);
	assert.equal(g(d, ['push', '-q', 'pub', 'trunk']).code, 0);
});

test('names that are pushed, and annotated tags: the branch or tag name, the tagger and the tag message', () => {
	const { d, bare } = repo();
	let r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/for-zorgon-nas']);
	assert.equal(r.code, 1); assert.match(r.err, /the name pushed/); assert.ok(!onRemote(bare, 'refs/heads/for-zorgon-nas'));
	g(d, ['tag', '-a', 'v1', '-m', 'cut on zorgon-vm']);
	r = g(d, ['push', '-q', 'pub', 'v1']);
	assert.equal(r.code, 1); assert.match(r.err, / tag: "zorgon-vm"/); assert.ok(!onRemote(bare, 'refs/tags/v1'));
	g(d, ['tag', '-a', 'v2', '-m', 'second'], { GIT_COMMITTER_NAME: 'Quentin Zed' });
	assert.equal(g(d, ['push', '-q', 'pub', 'v2']).code, 1);
	g(d, ['tag', '-a', 'v3', '-m', 'third']);
	assert.equal(g(d, ['push', '-q', 'pub', 'v3']).code, 0);
});

test('a repo that must have a list refuses without one', () => {
	const { d, bare } = repo();
	commit(d, 'b.txt', 'x\n', 'second');
	g(d, ['config', 'build.pushGuard', 'required']);
	const r = g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/req'], { BUILD_PRIVATE_WORDS_FILE: '', BUILD_PRIVATE_NAMES_FILE: '' });
	assert.equal(r.code, 1); assert.match(r.err, /must have a private list/); assert.ok(!onRemote(bare, 'refs/heads/req'));
	assert.equal(g(d, ['push', '-q', 'pub', 'HEAD:refs/heads/req']).code, 0);
});

// the hook run directly, as git would: `pre-push <remote> <url>` with the refs on stdin
function hook(d, remote, url, refs, env = {}) {
	const r = spawnSync('bash', [path.join(HOOKS, 'pre-push'), remote, url], { cwd: d, input: refs, encoding: 'utf8', env: { ...clean, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', BUILD_PRIVATE_WORDS_FILE: WORDS, BUILD_PRIVATE_NAMES_FILE: NAMES, ...env } });
	return { code: r.status, err: r.stderr };
}
test('an ssh alias is a publication; a guard that cannot run stops only a push that leaves this machine', () => {
	const { d, bare } = repo();
	commit(d, 'b.txt', 'x\n', 'from zorgon-nas');
	const head = g(d, ['rev-parse', 'HEAD']).out.trim(), refs = `refs/heads/x ${head} refs/heads/x ${'0'.repeat(40)}\n`;
	g(d, ['remote', 'add', 'alias', 'gh:o/r.git']);   // named, so nothing is asked of the network
	let r = hook(d, 'alias', 'gh:o/r.git', refs);
	assert.equal(r.code, 1); assert.match(r.err, /NOT pushed to gh:o\/r\.git/);
	assert.equal(hook(d, 'pub', bare, refs).code, 0);   // a folder
	// no node on PATH: only git, bash, cat and dirname
	const bin = path.join(T, 'bin'); fs.mkdirSync(bin, { recursive: true });
	for (const tool of ['git', 'bash', 'cat', 'dirname']) { const w = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8', env: clean }).stdout.trim(); try { fs.symlinkSync(w, path.join(bin, tool)); } catch { /* there already */ } }
	r = hook(d, 'alias', 'gh:o/r.git', refs, { PATH: bin });
	assert.equal(r.code, 1); assert.match(r.err, /could not run .*not pushed/);
	r = hook(d, 'pub', bare, refs, { PATH: bin });
	assert.equal(r.code, 0); assert.match(r.err, /could not run .*goes on/);
	assert.equal(hook(d, '.', '.', refs, { PATH: bin }).code, 0);
	g(d, ['config', 'build.pushGuardExempt', 'o/r\\.git$']);
	assert.equal(hook(d, 'alias', 'gh:o/r.git', refs, { PATH: bin }).code, 0);   // exempt: goes on without the guard
	// a guard file that does not even load (node exits 1 by itself) is the same case: it must not lock pushes that stay here
	const broken = path.join(T, 'hooks-broken'); fs.mkdirSync(broken);
	fs.copyFileSync(path.join(HOOKS, 'pre-push'), path.join(broken, 'pre-push')); fs.writeFileSync(path.join(broken, 'push-guard.mjs'), 'this is not javascript(\n');
	const run2 = (remote, url) => spawnSync('bash', [path.join(broken, 'pre-push'), remote, url], { cwd: d, input: refs, encoding: 'utf8', env: { ...clean, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
	assert.equal(run2('.', '.').status, 0); assert.equal(run2('pub', bare).status, 0); assert.equal(run2('alias', 'gh:o/r.git').status, 0);   // exempt just above
	g(d, ['config', '--unset', 'build.pushGuardExempt']);
	const r2 = run2('alias', 'gh:o/r.git'); assert.equal(r2.status, 1); assert.match(r2.stderr, /could not run .*not pushed/);
});
