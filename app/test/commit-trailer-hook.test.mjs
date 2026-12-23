// .githooks/prepare-commit-msg: Build-Chat trailer (Gas Town Take 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.githooks/prepare-commit-msg');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|CLAUDE_CODE_|PUBLIC_ORIGIN$)/.test(k)));
function run(msg, env = {}, ...args) {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trailer-test-'));
	spawnSync('git', ['init', '-q', d], { env: clean });
	const f = path.join(d, 'MSG'); fs.writeFileSync(f, msg);
	const r = spawnSync('bash', [HOOK, f, ...args], { cwd: d, env: { ...clean, ...env } });
	const out = fs.readFileSync(f, 'utf8'); fs.rmSync(d, { recursive: true });
	return { code: r.status, out };
}
const E = { CLAUDE_CODE_SESSION_ID: 'abc-123', PUBLIC_ORIGIN: 'https://chat.example.test/' };
const T = 'Build-Chat: https://chat.example.test/#/s/abc-123';
test('adds the trailer after Co-Authored-By', () => {
	const r = run('Fix\n\nBody\n\nCo-Authored-By: X <x@y.z>\n', E, 'message');
	assert.equal(r.code, 0);
	assert.ok(r.out.trimEnd().endsWith(`Co-Authored-By: X <x@y.z>\n${T}`), r.out);
});
test('adds it to a bare subject', () => assert.ok(run('Fix\n', E).out.includes(T)));
test('build.chatTrailer short: the id without the site\'s address, and the release notes still read it', async () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trailer-test-'));
	const id = '0f8fad5b-d9cb-469f-a165-70867728950e', env = { ...clean, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', CLAUDE_CODE_SESSION_ID: id, PUBLIC_ORIGIN: 'https://chat.example.test/' };
	spawnSync('git', ['init', '-q', d], { env }); spawnSync('git', ['config', 'build.chatTrailer', 'short'], { cwd: d, env });
	const f = path.join(d, 'MSG'); fs.writeFileSync(f, 'Fix\n\nRelease-Note: none\n');
	assert.equal(spawnSync('bash', [HOOK, f, 'message'], { cwd: d, env }).status, 0);
	const out = fs.readFileSync(f, 'utf8');
	assert.ok(out.trimEnd().endsWith(`Build-Chat: /#/s/${id}`), out); assert.ok(!out.includes('example.test'), out);
	// a real commit with that message, read back the way the release notes read the log
	const { LOG_FORMAT, parseLog } = await import('../lib/release-notes-core.mjs');
	const me = { GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.test', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.test' };
	spawnSync('git', ['commit', '-q', '--allow-empty', '-F', f], { cwd: d, env: { ...env, ...me } });
	const log = spawnSync('git', ['log', `--format=${LOG_FORMAT}`], { cwd: d, env, encoding: 'utf8' }).stdout;
	fs.rmSync(d, { recursive: true });
	assert.equal(parseLog(log)[0].chat, id);
});
test('nothing outside build', () => {
	assert.equal(run('Fix\n', {}).out, 'Fix\n');
	assert.equal(run('Fix\n', { CLAUDE_CODE_SESSION_ID: 'a' }).out, 'Fix\n');
	assert.equal(run('Fix\n', { PUBLIC_ORIGIN: 'https://x' }).out, 'Fix\n');
});
test('no duplicate', () => {
	const m = `Fix\n\n${T}\n`;
	assert.equal(run(m, E).out, m);
});
test('merge, squash and amend are left alone', () => {
	for (const s of ['merge', 'squash', 'commit']) assert.equal(run('Fix\n', E, s).out, 'Fix\n', s);
});
test('comment-only or empty editor message gets no trailer', () => {
	assert.equal(run('\n# Please enter the commit message\n', E, 'template').out, '\n# Please enter the commit message\n');
	assert.equal(run('', E).out, '');
});
test('commit -v scissors message gets no trailer', () => {
	const m = 'Fix\n\n# ------------------------ >8 ------------------------\ndiff --git a b\n';
	assert.equal(run(m, E).out, m);
});
test('editor message keeps comments below the trailer', () => {
	const r = run('Fix\n\n# comment\n', E);
	assert.ok(r.out.includes(T) && r.out.includes('# comment'));
});
test('rebase in progress is left alone', () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trailer-test-'));
	spawnSync('git', ['init', '-q', d], { env: clean }); fs.mkdirSync(path.join(d, '.git/rebase-merge'));
	const f = path.join(d, 'MSG'); fs.writeFileSync(f, 'Fix\n');
	spawnSync('bash', [HOOK, f], { cwd: d, env: { ...clean, ...E } });
	const out = fs.readFileSync(f, 'utf8'); fs.rmSync(d, { recursive: true });
	assert.equal(out, 'Fix\n');
});
test('installer copies once and refuses to clobber a different hook', () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trailer-test-'));
	spawnSync('git', ['init', '-q', d], { env: clean });
	const inst = path.join(ROOT, 'scripts/install-commit-trailer.sh');
	assert.equal(spawnSync('bash', [inst, d], { env: clean }).status, 0);
	assert.equal(spawnSync('bash', [inst, d], { env: clean }).status, 0);
	fs.writeFileSync(path.join(d, '.git/hooks/prepare-commit-msg'), '#!/bin/sh\n');
	assert.equal(spawnSync('bash', [inst, d], { env: clean }).status, 1);
	fs.rmSync(d, { recursive: true });
});
