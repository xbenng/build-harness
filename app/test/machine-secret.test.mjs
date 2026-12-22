// Secret forms for a chat on a paired machine (issue #40, "Write it on that machine"): the card is posted and saved through the
// server as for a local chat, but the path is judged and the file written on the machine (agent/secret.mjs over
// lib/secret-file.mjs). The machine is stood in by calling the agent's code in-process with its own home folder, so a ~ path
// shows whose home it was. node --test test/machine-secret.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
const { requestSecret } = await import('../lib/secrets.mjs');
const AK = await import('../lib/asks.mjs');
const { secretOps } = await import('../../agent/secret.mjs');

async function world({ old = false } = {}) {
	const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'sec-machine-')));
	const home = path.join(dir, 'machine-home'), work = path.join(home, 'projects', 'app');
	await fsp.mkdir(work, { recursive: true }); await fsp.mkdir(path.join(home, '.ssh'));
	const ops = secretOps({ env: {}, home, dataDir: path.join(home, '.build-agent') });
	const st = { calls: [], offline: false };
	const rm = { label: 'Lab PC', call: async (method, p) => {
		st.calls.push(method);
		if (st.offline) throw Object.assign(new Error('Lab PC is offline'), { code: 'EOFFLINE' });
		if (old) throw Object.assign(new Error('no such method'), { code: 'ENOMETHOD' });
		return structuredClone(await ops[method.replace('secret.', '')](structuredClone(p)));
	} };
	const forms = {}, told = [];
	const mgr = { dataDir: path.join(dir, 'data'), secretWaits: new Map(), store: { data: { sessions: {} }, upsertSession: (id, o) => { if (o.secrets) Object.assign(forms, o.secrets); } },
		openSecrets: () => Object.values(forms).filter((f) => f.state === 'open').length, openSecret: (v, id, meta) => { forms[id] = { ...meta, state: 'open', at: Date.now() }; },
		secretsOf: () => forms, machineOf: (v) => (v?.machine === 'local' ? null : rm), tellClaude: async (v, t) => { told.push(t); }, pingFeed() {} };
	mgr.secretFileSet = () => AK.secretFileSet(mgr); mgr.markSecretFile = (p, m) => AK.markSecretFile(mgr, p, m);
	mgr.secretRealpath = (abs) => AK.secretRealpath(mgr, abs); mgr.isSecretFile = (...a) => AK.isSecretFile(mgr, ...a);
	const v = { id: 'sessM', cwd: work, machine: 'lab-pc-1a2b3c', emit() {}, pushStatus() {} };
	const live = { view: v, mgr, secretCalls: new Map() };
	let n = 0;
	const ask = (args) => requestSecret(live, args, { _meta: { 'claudecode/toolUseId': `toolu_${++n}` } }).then((r) => ({ ...r, id: `toolu_${n}`, text: r.content[0].text }));
	return { dir, home, work, st, forms, told, mgr, v, live, ask, done: () => fsp.rm(dir, { recursive: true, force: true }) };
}

test('a machine chat’s form is judged and written on the machine, 0600, and Claude is told where', async () => {
	const w = await world();
	const r = await w.ask({ label: 'API key', path: '~/.config/svc/key' });
	assert.equal(r.isError, undefined, r.text);
	const want = path.join(w.home, '.config', 'svc', 'key');
	assert.match(r.text, new RegExp(want.replace(/[/.]/g, (c) => '\\' + c)), 'the path is the machine’s home, not this server’s');
	assert.equal(w.forms[r.id].machine, 'lab-pc-1a2b3c');
	assert.deepEqual(w.st.calls, ['secret.check']);
	const saved = await AK.saveSecret(w.mgr, w.v, r.id, '  sk-123  \n');
	assert.equal(saved.path, want);
	assert.equal(await fsp.readFile(want, 'utf8'), 'sk-123');
	assert.equal((await fsp.stat(want)).mode & 0o777, 0o600);
	assert.ok(w.st.calls.includes('secret.write'));
	assert.match(w.told[0], /saved the secret/); assert.doesNotMatch(w.told[0], /sk-123/);
	// relative to the chat's folder on the machine; an existing file needs replace
	const r2 = await w.ask({ label: 'again', path: '~/.config/svc/key' });
	assert.equal(r2.isError, true); assert.match(r2.text, /already exists/);
	await w.done();
});

test('the machine’s own rules refuse: keys folder, home itself, vault names and RAM-only forms', async () => {
	const w = await world();
	assert.match((await w.ask({ label: 'k', path: '~/.ssh/id_x' })).text, /No form was posted: .*\.ssh/);
	assert.match((await w.ask({ label: 'k', path: '~/token' })).text, /straight in the home folder/);
	assert.match((await w.ask({ label: 'k', path: '/etc/x/token' })).text, /outside the folders/);
	assert.match((await w.ask({ label: 'k', name: 'svc-key' })).text, /runs on Lab PC.*vault is not reachable/);
	assert.match((await w.ask({ label: 'k', path: 'x/k', ephemeral: true })).text, /RAM-only forms are not available\. Drop ephemeral/);
	assert.match((await w.ask({ label: 'Card number', path: 'x/card' })).text, /payment card.*ephemeral: false/);
	assert.equal(Object.keys(w.forms).length, 0, 'no card was posted');
	await w.done();
});

test('Read is refused on the machine’s secret files, by its own paths; another computer’s same path is not', async () => {
	const w = await world();
	const r = await w.ask({ label: 'token', path: 'cfg/token' });
	await AK.saveSecret(w.mgr, w.v, r.id, 'tok');
	const file = path.join(w.work, 'cfg', 'token');
	assert.equal(await w.mgr.isSecretFile(file, w.work, w.v), true, 'its absolute path');
	assert.equal(await w.mgr.isSecretFile('cfg/token', w.work, w.v), true, 'relative: resolved on the machine (secret.real)');
	assert.equal(await w.mgr.isSecretFile('~/projects/app/cfg/token', '/', w.v), true, '~ is the machine’s home');
	assert.equal(await w.mgr.isSecretFile('cfg/other', w.work, w.v), false);
	assert.equal(await w.mgr.isSecretFile(file, w.work, { machine: 'other-pc-999999' }), false, 'another machine');
	assert.equal(await w.mgr.isSecretFile(file, w.work, { machine: 'local' }), false, 'this server');
	w.st.offline = true;
	assert.equal(await w.mgr.isSecretFile('elsewhere/token', w.work, w.v), true, 'offline: a file named like one is refused');
	assert.equal(await w.mgr.isSecretFile('elsewhere/readme', w.work, w.v), false);
	// the list survives a restart (rebuilt from the forms, keyed by machine)
	w.mgr.store.data.sessions = { sessM: { secrets: w.forms } }; w.mgr.store.data.secretFiles = []; w.mgr.secretFiles = null;
	assert.ok(w.mgr.secretFileSet().has(`m:lab-pc-1a2b3c:${file}`));
	await w.done();
});

test('several fields: written on the machine; a target that changed meanwhile stops the save before anything is written', async () => {
	const w = await world();
	const r = await w.ask({ label: 'login', fields: [{ label: 'User', path: 'c/user' }, { label: 'Pass', path: 'c/pass' }] });
	assert.equal(r.isError, undefined, r.text);
	await fsp.mkdir(path.join(w.work, 'c'), { recursive: true });
	await assert.rejects(AK.saveSecret(w.mgr, w.v, r.id, ['u', 'p\0']), /Pass/);
	const ok = await AK.saveSecret(w.mgr, w.v, r.id, ['u', 'p']);
	assert.equal(ok.fields.length, 2);
	assert.equal(await fsp.readFile(path.join(w.work, 'c', 'pass'), 'utf8'), 'p');
	const r2 = await w.ask({ label: 'two', fields: [{ label: 'A', path: 'd/a' }, { label: 'B', path: 'd/b' }] });
	await fsp.mkdir(path.join(w.work, 'd', 'b'), { recursive: true }); // B's target became a folder after the form was posted
	await assert.rejects(AK.saveSecret(w.mgr, w.v, r2.id, ['a', 'b']), /B:/);
	await assert.rejects(fsp.access(path.join(w.work, 'd', 'a')), 'nothing was written');
	await w.done();
});

test('a chat that moved computers, and an older agent, are refused with a reason', async () => {
	const w = await world();
	const r = await w.ask({ label: 'k', path: 'x/k' });
	await assert.rejects(AK.saveSecret(w.mgr, { ...w.v, machine: 'local' }, r.id, 'v'), /moved to another computer/);
	await w.done();
	const o = await world({ old: true });
	assert.match((await o.ask({ label: 'k', path: 'x/k' })).text, /older build agent without secret forms/);
	await o.done();
});
