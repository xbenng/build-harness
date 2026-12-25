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

// History that must never be published (git config build.pushGuardNever): told by ancestry, not by what the commits say.
// The rig: an unrelated line of history beside the public trunk, kept under a ref, as a repo has after its trunk moved to a public history.
function withOldHistory() {
	const x = repo(); const { d } = x;
	g(d, ['checkout', '-q', '--orphan', 'old']); commit(d, 'old.txt', 'old one\n', 'old first'); commit(d, 'old.txt', 'old two\n', 'old second'); commit(d, 'old.txt', 'old three\n', 'old third');
	g(d, ['update-ref', 'refs/kept/old-trunk', 'HEAD']); g(d, ['config', '--add', 'build.pushGuardNever', 'refs/kept/old-trunk']);
	g(d, ['checkout', '-q', 'trunk']);
	return x;
}
test('barred history: a branch cut from it is refused though its own commits are clean; the same change on the public trunk goes through', () => {
	const { d, bare } = withOldHistory();
	g(d, ['checkout', '-q', '-b', 'feature', 'refs/kept/old-trunk~1']); commit(d, 'f.txt', 'f\n', 'a clean change');
	const r = g(d, ['push', '-q', 'pub', 'feature']);
	assert.equal(r.code, 1); assert.match(r.err, /history that must never be published/); assert.match(r.err, /refs\/heads\/feature: shares commits with refs\/kept\/old-trunk/); assert.ok(!onRemote(bare, 'refs/heads/feature'));
	// with no list at all the check still runs
	const n = g(d, ['push', '-q', 'pub', 'feature'], { BUILD_PRIVATE_WORDS_FILE: '', BUILD_PRIVATE_NAMES_FILE: '' });
	assert.equal(n.code, 1); assert.match(n.err, /must never be published/); assert.ok(!onRemote(bare, 'refs/heads/feature'));
	// pushed by URL, and as a tag
	assert.equal(g(d, ['push', '-q', bare, 'feature:refs/heads/by-url']).code, 1); assert.ok(!onRemote(bare, 'refs/heads/by-url'));
	g(d, ['tag', '-a', '-m', 'a release', 'v9', 'feature']); assert.equal(g(d, ['push', '-q', 'pub', 'v9']).code, 1); assert.ok(!onRemote(bare, 'refs/tags/v9'));
	// the change made again on the public trunk
	g(d, ['checkout', '-q', '-b', 'feature2', 'trunk']); commit(d, 'f.txt', 'f\n', 'a clean change');
	assert.equal(g(d, ['push', '-q', 'pub', 'feature2']).code, 0); assert.ok(onRemote(bare, 'refs/heads/feature2'));
	// a merge that brings the old history in is that history too
	assert.equal(g(d, ['merge', '-q', '--allow-unrelated-histories', '-m', 'bring it in', 'feature']).code, 0);
	const m = g(d, ['push', '-q', 'pub', 'feature2']); assert.equal(m.code, 1); assert.match(m.err, /must never be published/);
	assert.equal(g(bare, ['rev-parse', 'refs/heads/feature2']).out.trim(), g(d, ['rev-parse', 'feature2~1']).out.trim(), 'the remote still has the commit from before the merge');
});
test('barred history: several pushed at once, each named; history the remote already holds does not count; a name that is gone refuses every push', () => {
	const { d, bare } = withOldHistory();
	// the remote already holds the first old commit (published long ago): a branch on top of it shares nothing new with the barred history
	assert.equal(g(d, ['push', '-q', '--no-verify', 'pub', 'refs/kept/old-trunk~2:refs/heads/published']).code, 0);
	g(d, ['checkout', '-q', '-b', 'fine', 'refs/kept/old-trunk~2']); commit(d, 'g.txt', 'g\n', 'on what is public already');
	assert.equal(g(d, ['push', '-q', 'pub', 'fine']).code, 0); assert.ok(onRemote(bare, 'refs/heads/fine'));
	// one clean branch and one cut from the unpublished part, in one push: refused as a whole, the bad one named
	g(d, ['checkout', '-q', '-b', 'ok', 'trunk']); commit(d, 'h.txt', 'h\n', 'clean');
	g(d, ['checkout', '-q', '-b', 'bad', 'refs/kept/old-trunk']); commit(d, 'i.txt', 'i\n', 'clean too');
	const r = g(d, ['push', '-q', 'pub', 'ok', 'bad']);
	assert.equal(r.code, 1); assert.match(r.err, /refs\/heads\/bad: shares commits/); assert.doesNotMatch(r.err, /refs\/heads\/ok: shares/); assert.ok(!onRemote(bare, 'refs/heads/ok') && !onRemote(bare, 'refs/heads/bad'));
	// a second barred history is checked as well
	g(d, ['checkout', '-q', '--orphan', 'other']); commit(d, 'o.txt', 'o\n', 'another private line'); g(d, ['update-ref', 'refs/kept/other', 'HEAD']); g(d, ['config', '--add', 'build.pushGuardNever', 'refs/kept/other']);
	const o = g(d, ['push', '-q', 'pub', 'other']); assert.equal(o.code, 1); assert.match(o.err, /shares commits with refs\/kept\/other/);
	// the ref deleted: nothing can be told apart any more, so nothing is pushed, a clean branch included
	g(d, ['update-ref', '-d', 'refs/kept/old-trunk']);
	const gone = g(d, ['push', '-q', 'pub', 'ok']); assert.equal(gone.code, 1); assert.match(gone.err, /build\.pushGuardNever names refs\/kept\/old-trunk, which is no commit/); assert.ok(!onRemote(bare, 'refs/heads/ok'));
	assert.match(gone.err, /Put the ref back/);
	// an exempt remote and a folder on this machine are no publication: not checked
	g(d, ['update-ref', 'refs/kept/old-trunk', 'bad~1']);
	assert.equal(g(d, ['push', '-q', 'pub', 'bad']).code, 1);
	g(d, ['config', 'build.pushGuardExempt', `${path.basename(bare).replace(/\./g, '\\.')}$`]);
	assert.equal(g(d, ['push', '-q', 'pub', 'bad:refs/heads/to-exempt']).code, 0); assert.ok(onRemote(bare, 'refs/heads/to-exempt'));
	g(d, ['config', '--unset', 'build.pushGuardExempt']);
	assert.equal(g(d, ['push', '-q', 'pub', 'bad'], { BUILD_PUSH_GUARD_ALL: '' }).code, 0); assert.ok(onRemote(bare, 'refs/heads/bad'));
});
test('barred history: a replace ref or a grafts file that makes an old commit look like a root does not hide what the push sends', () => {
	for (const how of ['replace', 'grafts']) {
		const { d, bare } = withOldHistory();
		g(d, ['checkout', '-q', '-b', 'onpart', 'refs/kept/old-trunk~1']); commit(d, 'f.txt', 'f\n', 'a clean change');
		const old = (r) => g(d, ['rev-parse', r]).out.trim();
		if (how === 'replace') { assert.equal(g(d, ['replace', '--graft', old('refs/kept/old-trunk')]).code, 0); assert.equal(g(d, ['replace', '--graft', old('refs/kept/old-trunk~1')]).code, 0); }
		else fs.writeFileSync(path.join(d, '.git/info/grafts'), `${old('refs/kept/old-trunk')}\n${old('refs/kept/old-trunk~1')}\n`);
		const r = g(d, ['push', '-q', 'pub', 'onpart']);
		assert.equal(r.code, 1, `${how}: ${r.err}`); assert.match(r.err, /must never be published/); assert.ok(!onRemote(bare, 'refs/heads/onpart'), how);
	}
});
test('barred history: tags of tags, every ref at once, and a history with merges crossing', () => {
	const { d, bare } = withOldHistory();
	// two old lines that merged into each other both ways (a criss-cross), barred at one of the two tips
	g(d, ['checkout', '-q', '-b', 'x1', 'refs/kept/old-trunk']); commit(d, 'x1.txt', '1\n', 'x one');
	g(d, ['checkout', '-q', '-b', 'x2', 'refs/kept/old-trunk']); commit(d, 'x2.txt', '2\n', 'x two');
	g(d, ['checkout', '-q', '-b', 'm1', 'x1']); assert.equal(g(d, ['merge', '-q', '-m', 'one takes two', 'x2']).code, 0);
	g(d, ['checkout', '-q', '-b', 'm2', 'x2']); assert.equal(g(d, ['merge', '-q', '-m', 'two takes one', 'x1']).code, 0);
	g(d, ['update-ref', 'refs/kept/old-trunk', 'm1']);
	g(d, ['checkout', '-q', '-b', 'onm2', 'm2']); commit(d, 'z.txt', 'z\n', 'clean');
	assert.equal(g(d, ['push', '-q', 'pub', 'onm2']).code, 1); assert.ok(!onRemote(bare, 'refs/heads/onm2'));
	// a tag of a tag of it
	g(d, ['tag', '-a', '-m', 'inner', 't1', 'onm2']); g(d, ['tag', '-a', '-m', 'outer', 't2', 't1']);
	assert.equal(g(d, ['push', '-q', 'pub', 't2']).code, 1); assert.ok(!onRemote(bare, 'refs/tags/t2'));
	// everything at once: refused as a whole, the clean trunk included
	g(d, ['checkout', '-q', 'trunk']); commit(d, 'c.txt', 'c\n', 'clean on the trunk');
	const all = g(d, ['push', '-q', '--all', 'pub']); assert.equal(all.code, 1); assert.match(all.err, /refs\/heads\/onm2: shares commits/);
	assert.equal(g(bare, ['rev-parse', 'refs/heads/trunk']).out.trim(), g(d, ['rev-parse', 'trunk~1']).out.trim(), 'nothing of that push arrived');
	assert.equal(g(d, ['push', '-q', 'pub', 'trunk']).code, 0);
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

test('the check on a push of the trunk: run when the repo has one, its failure stops the push, and a repo without scripts/check.sh has nothing to run', () => {
	const { d } = repo(); const head = g(d, ['rev-parse', 'HEAD']).out.trim();
	const line = `refs/heads/master ${head} refs/heads/master ${'0'.repeat(40)}\n`;
	// no scripts/check.sh: the hooks are shared with a repo that has none
	const none = hook(d, 'pub', '.', line); assert.equal(none.code, 0, none.err); assert.match(none.err, /no scripts\/check\.sh in this repo; nothing to run for refs\/heads\/master/);
	assert.equal(hook(d, 'pub', '.', line.replace(/master/g, 'main')).code, 0, 'the same for a trunk called main');
	// the commit being pushed has a check and the tree here does not (the file deleted, another branch checked out): not let through
	fs.mkdirSync(path.join(d, 'scripts')); fs.writeFileSync(path.join(d, 'scripts/check.sh'), '#!/bin/sh\nexit 0\n'); fs.chmodSync(path.join(d, 'scripts/check.sh'), 0o755);
	g(d, ['add', '-A']); g(d, ['commit', '-qm', 'a check']); const withCheck = g(d, ['rev-parse', 'HEAD']).out.trim(); fs.rmSync(path.join(d, 'scripts'), { recursive: true });
	const gone = hook(d, 'pub', '.', `refs/heads/master ${withCheck} refs/heads/master ${'0'.repeat(40)}\n`); assert.equal(gone.code, 1, gone.err); assert.match(gone.err, /scripts\/check\.sh failed/);
	// one that fails, then one that passes
	fs.mkdirSync(path.join(d, 'scripts')); const c = path.join(d, 'scripts/check.sh');
	fs.writeFileSync(c, '#!/bin/sh\necho "check ran" >&2\nexit 1\n'); fs.chmodSync(c, 0o755);
	const bad = hook(d, 'pub', '.', line); assert.equal(bad.code, 1); assert.match(bad.err, /check ran/); assert.match(bad.err, /scripts\/check\.sh failed/);
	fs.writeFileSync(c, '#!/bin/sh\necho "check ran" >&2\nexit 0\n');
	const ok = hook(d, 'pub', '.', line); assert.equal(ok.code, 0, ok.err); assert.match(ok.err, /check ran/);
	// another branch is not the trunk: nothing runs
	fs.writeFileSync(c, '#!/bin/sh\nexit 1\n');
	assert.equal(hook(d, 'pub', '.', `refs/heads/topic ${head} refs/heads/topic ${'0'.repeat(40)}\n`).code, 0);
});
