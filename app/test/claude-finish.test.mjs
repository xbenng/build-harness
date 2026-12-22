// A machine's claude process when build restarts (issue #35, agent/claude-proc.mjs keep()): an idle one is stopped as before; one in the
// middle of a turn finishes it (a permission or other control request, also one already waiting, is answered no, since nobody is there),
// then ends; a new process for the same session stops one still finishing first, so two never write one transcript.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeProcs, frame, parseFrame, sessionOf } from '../../agent/claude-proc.mjs';

const WIN = process.platform === 'win32';
// a stream-json claude: a user message asks for a tool (a control request), and the turn ends with a result once it is answered;
// "slow" waits 300 ms before asking. Everything it is sent is written to LOG.
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), LOG = process.env.FAKE_LOG; let buf = '', n = 0;
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.on('SIGTERM', () => { fs.appendFileSync(LOG, 'TERM\\n'); process.exit(143); });
say({ type: 'system', ready: true });
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); fs.appendFileSync(LOG, l + '\\n');
	const m = JSON.parse(l);
	if (m.type === 'user') setTimeout(() => say({ type: 'control_request', request_id: 'r' + (++n), request: { subtype: 'can_use_tool', tool_name: 'Bash' } }), /slow/.test(m.message.content) ? 300 : 0);
	else if (m.type === 'control_response') say({ type: 'result', subtype: 'success', result: 'done' }); } });
process.stdin.on('end', () => { fs.appendFileSync(LOG, 'EOF\\n'); process.exit(0); });
`;
const user = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
async function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-')), bin = path.join(root, 'claude'), log = path.join(root, 'log');
	fs.writeFileSync(bin, FAKE, { mode: 0o755 }); fs.writeFileSync(log, '');
	const until = async (f, what, ms = 5000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
	const lines = [], procs = new ClaudeProcs({ bin: Promise.resolve(bin), killGraceMs: 300, log: (l) => lines.push(l) });
	const open = async (key, args = []) => {
		const s = new EventEmitter(), got = []; let seq = 0;
		Object.assign(s, { closed: false, write: (f) => { const x = parseFrame(f); got.push({ letter: x.letter, body: x.body.toString() }); }, end() {}, reset() {} });
		await procs.start(s, { key: key.repeat(32), args, cwd: root, env: { FAKE_LOG: log } });
		await until(() => got.some((g) => g.letter === 'O' && g.body.includes('"ready":true')), 'the fake claude is up'); // its SIGTERM handler is set
		return { got, send: (text) => s.emit('data', frame('I', ++seq, text)), drop: () => { s.closed = true; s.emit('close'); } };
	};
	const seen = () => fs.readFileSync(log, 'utf8');
	const done = async () => { const left = [...procs.byKey.values()].map((p) => p.closed).filter(Boolean); procs.stopAll(); await Promise.race([Promise.all(left), new Promise((r) => setTimeout(r, 3000))]); fs.rmSync(root, { recursive: true, force: true }); };
	return { root, procs, open, seen, lines, until, done };
}

test('sessionOf: the session a command line is for', () => {
	assert.equal(sessionOf(['-p', '--resume', 'abc', '--model', 'x']), 'abc'); assert.equal(sessionOf(['--session-id', 'def']), 'def'); assert.equal(sessionOf(['-p']), null);
});

test('after a restart: an idle process is stopped, as before', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const t = await setup();
	try {
		const a = await t.open('a'); a.drop();
		assert.deepEqual(t.procs.keep([]), { stopped: 1, finishing: 0 });
		await t.until(() => t.seen().includes('TERM'), 'stopped');
	} finally { await t.done(); }
});

test('after a restart mid-turn: the turn finishes, its permission request is answered no, then claude ends', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const t = await setup();
	try {
		const a = await t.open('a'); a.send(user('slow: run the tests')); a.drop();
		assert.deepEqual(t.procs.keep([]), { stopped: 0, finishing: 1 });
		await t.until(() => t.seen().includes('EOF'), 'claude ends after its result');
		const sent = t.seen().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
		assert.equal(sent[1].type, 'control_response'); assert.equal(sent[1].response.request_id, 'r1'); assert.equal(sent[1].response.response.behavior, 'deny');
		assert.match(sent[1].response.response.message, /build restarted/);
		assert.ok(!t.seen().includes('TERM')); assert.ok(t.lines.some((l) => /finished its turn/.test(l)));
		await t.until(() => !t.procs.byKey.size, 'forgotten');
	} finally { await t.done(); }
});

test('a request already waiting when build went away is answered too', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const t = await setup();
	try {
		const a = await t.open('a'); a.send(user('run it')); await t.until(() => a.got.some((g) => g.letter === 'O' && /control_request/.test(g.body)), 'the request'); a.drop();
		t.procs.keep([]);
		await t.until(() => t.seen().includes('EOF'), 'claude ends');
		assert.match(t.seen(), /"behavior":"deny"/);
	} finally { await t.done(); }
});

test('a new turn for the same chat stops the one still finishing first', { skip: WIN && 'the fake claude is a #! script' }, async () => {
	const t = await setup();
	try {
		const a = await t.open('a', ['--resume', 'S1']); a.send(user('slow: long job')); a.drop();
		t.procs.keep([]);
		await t.open('b', ['--resume', 'S1']);
		assert.match(t.seen(), /TERM/, 'the old one was stopped before the new one started');
		assert.deepEqual([...t.procs.byKey.keys()], ['b'.repeat(32)]);
		assert.ok(t.lines.some((l) => /a new turn for its chat/.test(l)));
	} finally { await t.done(); }
});
