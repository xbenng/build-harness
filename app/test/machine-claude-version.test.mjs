// Claude Code's version on a paired machine (issue #42): the agent asks its claude and runs `claude update` (agent/claude-update.mjs);
// the server compares with the claude this build's SDK bundles (lib/claude-version.mjs machineVerdict), keeps the answer 10 minutes,
// and an older agent is "unknown", not an error. node --test test/machine-claude-version.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { machineVerdict, sdkClaudeVersion } from '../lib/claude-version.mjs';
import { RemoteMachine } from '../lib/remote-machine.mjs';
import { claudeUpdate } from '../../agent/claude-update.mjs';

test('verdict: older says so with the fix, same and newer say nothing, no answer is unknown', () => {
	const o = machineVerdict({ have: '2.1.300', expect: '2.1.353', label: 'Lab PC' });
	assert.equal(o.state, 'older'); assert.match(o.text, /Lab PC runs Claude Code 2\.1\.300, older than the 2\.1\.353/);
	assert.equal(machineVerdict({ have: '2.1.353', expect: '2.1.353', label: 'x' }).state, 'same');
	assert.equal(machineVerdict({ have: '2.2.0', expect: '2.1.353', label: 'x' }).text, null);
	assert.equal(machineVerdict({ have: null, expect: '2.1.353', label: 'x' }).state, 'unknown');
});

test('server: asked once per 10 minutes, fresh after an update; an older agent is unknown', async () => {
	const { claude: expect } = await sdkClaudeVersion();
	let have = '0.0.1', asked = 0, old = false;
	const me = { label: 'Lab PC', claudeV: null, call: async (method) => {
		if (old) throw Object.assign(new Error('no such method'), { code: 'ENOMETHOD' });
		if (method === 'claude.version') { asked++; return { path: '/x/claude', version: have }; }
		if (method === 'claude.update') { have = expect || '9.9.9'; return { ok: true, code: 0, out: 'updated' }; }
	} };
	me.claudeVersion = RemoteMachine.prototype.claudeVersion; me.updateClaude = RemoteMachine.prototype.updateClaude;
	const v = await me.claudeVersion();
	assert.equal(v.have, '0.0.1'); if (expect) assert.equal(v.state, 'older');
	await me.claudeVersion(); assert.equal(asked, 1, 'cached');
	const u = await me.updateClaude(); assert.equal(u.ok, true); assert.equal(u.claude.have, have); assert.equal(asked, 2, 'asked again after the update');
	old = true; me.claudeV = null; const o = await me.claudeVersion(); assert.equal(o.oldAgent, true); assert.equal(o.state, 'unknown');
	await assert.rejects(me.updateClaude(), (e) => e.status === 409 && /older build agent/.test(e.message));
});

test('agent: --version read off the line, update runs `claude update` once at a time and says the new version', { skip: process.platform === 'win32' }, async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cc-')), bin = path.join(dir, 'claude'), state = path.join(dir, 'v');
	await fsp.writeFile(state, '2.1.300');
	await fsp.writeFile(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "$(cat ${state}) (Claude Code)"; exit 0; fi\nif [ "$1" = "update" ]; then sleep 0.2; echo 2.1.353 > ${state}; echo "Updated"; exit 0; fi\nexit 2\n`, { mode: 0o755 });
	const cu = claudeUpdate(Promise.resolve(bin));
	assert.deepEqual(await cu.version(), { path: bin, version: '2.1.300' });
	const [a, b] = await Promise.all([cu.update(), cu.update()]);
	assert.equal(a, b, 'one update at a time'); assert.equal(a.ok, true); assert.equal(a.version, '2.1.353'); assert.match(a.out, /Updated/);
	assert.deepEqual(await claudeUpdate(Promise.resolve(null)).version(), { path: null, version: null });
	await fsp.rm(dir, { recursive: true, force: true });
});

test('agent: installed by Homebrew, the brew upgrade that `claude update` names is run with the brew beside it (issue #91)', { skip: process.platform === 'win32' }, async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cc-')), bin = path.join(dir, 'claude'), state = path.join(dir, 'v'), log = path.join(dir, 'brew.log');
	await fsp.writeFile(state, '2.1.352');
	await fsp.writeFile(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "$(cat ${state}) (Claude Code)"; exit 0; fi\nif [ "$1" = "update" ]; then printf 'Claude is managed by Homebrew.\\nTo update, run:\\n  brew upgrade claude-code@latest\\n'; exit 0; fi\nexit 2\n`, { mode: 0o755 });
	const cu = claudeUpdate(Promise.resolve(bin));
	if (!(await fsp.access('/opt/homebrew/bin/brew').then(() => true, () => false)) && !(await fsp.access('/usr/local/bin/brew').then(() => true, () => false)) && !(await fsp.access('/home/linuxbrew/.linuxbrew/bin/brew').then(() => true, () => false))) {
		const n = await cu.update(); assert.equal(n.ok, false); assert.match(n.out, /brew was not found to run brew upgrade claude-code@latest/);
	}
	await fsp.writeFile(path.join(dir, 'brew'), `#!/bin/sh\necho "$* PATH=$PATH" >> ${log}\necho 2.1.355 > ${state}\necho "Upgrading claude-code@latest"\n`, { mode: 0o755 });
	const u = await cu.update();
	assert.equal(u.ok, true); assert.equal(u.version, '2.1.355'); assert.match(u.out, /^brew upgrade claude-code@latest\nUpgrading/);
	const l = await fsp.readFile(log, 'utf8'); assert.match(l, /^upgrade claude-code@latest PATH=/); assert.ok(l.includes(`PATH=${dir}:`), 'its own folder first on PATH');
	await fsp.rm(dir, { recursive: true, force: true });
});
