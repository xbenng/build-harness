// A test file that never ends is stopped and named (test/lib/file-limit.mjs), instead of holding the whole run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), LIMIT = path.join(HERE, 'lib/file-limit.mjs');

// node --test over these files with the limit loaded; an outer kill, so a limit that does not work fails this test rather than hanging it
async function runFiles(t, files, env = {}) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-limit-'));
	t.after(() => fs.rm(dir, { recursive: true, force: true }));
	for (const [name, body] of Object.entries(files)) await fs.writeFile(path.join(dir, name), body);
	const e = { ...process.env, END_FAILSAFE_MS: '500', ...env }; delete e.NODE_TEST_CONTEXT; // else node skips the files as a run inside a run
	const child = spawn(process.execPath, ['--import', LIMIT, '--test', '--test-reporter=spec', ...Object.keys(files)], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
	const killer = setTimeout(() => child.kill('SIGKILL'), 30_000);
	const [code, signal] = await new Promise((r) => child.on('close', (...a) => r(a))); clearTimeout(killer);
	return { code, signal, out };
}

test('files that stay open after their tests pass are stopped, and the output says which and what was open', async (t) => {
	const r = await runFiles(t, {
		'a-fine.test.mjs': "import test from 'node:test'; test('fine before', () => {});",
		'b-server.test.mjs': "import test from 'node:test'; import http from 'node:http'; test('leaves a server', () => new Promise((r) => http.createServer().listen(0, '127.0.0.1', r)));",
		'c-timer.test.mjs': "import test from 'node:test'; test('leaves a timer', () => { setInterval(() => {}, 1000); });",
		'd-fine.test.mjs': "import test from 'node:test'; test('fine after', () => {});",
	}, { TEST_FILE_LIMIT_MS: '3000' });
	assert.equal(r.signal, null, `the run ends by itself:\n${r.out}`); assert.equal(r.code, 1, r.out);
	assert.match(r.out, /file-limit: b-server\.test\.mjs was still running after 3 s, so it was stopped\. Still open: a server listening on 127\.0\.0\.1:\d+\n/);
	assert.match(r.out, /file-limit: c-timer\.test\.mjs was still running after 3 s, so it was stopped\. Still open: a timer\n/);
	assert.match(r.out, /✖ b-server\.test\.mjs/); assert.match(r.out, /✖ c-timer\.test\.mjs/);
	for (const name of ['fine before', 'leaves a server', 'leaves a timer', 'fine after']) assert.ok(r.out.includes(`✔ ${name}`), `${name} is reported:\n${r.out}`);
	assert.doesNotMatch(r.out, /file-limit: [ad]-/);
});

test('a child process that shares the output of a stopped file is ended too, so the run does not wait for it', async (t) => {
	// the child would live 40 s, past runFiles' 30 s kill: without the fix the run is killed from outside and this fails
	const r = await runFiles(t, { 'a.test.mjs': "import test from 'node:test'; import { spawn } from 'node:child_process'; test('leaves a child', () => { spawn(process.execPath, ['-e', 'setTimeout(() => {}, 40000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); });" }, { TEST_FILE_LIMIT_MS: '2000' });
	assert.equal(r.signal, null, `the run ends by itself:\n${r.out}`); assert.equal(r.code, 1, r.out);
	assert.match(r.out, /Still open: a child process \(\S+, pid \d+\)/);
});

test('a file that ends by itself is not kept waiting for the limit', async (t) => {
	const r = await runFiles(t, { 'a.test.mjs': "import test from 'node:test'; test('fine', () => {});" }, { TEST_FILE_LIMIT_MS: '60000' });
	assert.equal(r.signal, null); assert.equal(r.code, 0, r.out); assert.doesNotMatch(r.out, /file-limit/);
});

test('npm test and scripts/check.sh both run with the limit and a timeout per test', async () => {
	for (const f of ['../package.json', '../../scripts/check.sh']) assert.match(await fs.readFile(path.join(HERE, f), 'utf8'), /node --import \.\/test\/lib\/file-limit\.mjs --test --test-timeout=60000 test\/\*\.test\.mjs/, f);
});
