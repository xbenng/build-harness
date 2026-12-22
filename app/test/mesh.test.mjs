// Remote machines, milestone 1 (docs/dev/remote-machines.md): keys and certificates, the post-quantum channel, streams and calls,
// and the relay + pairing + presence + revocation end to end with a real build-relay, a Machines and an AgentLoop on loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import * as keys from '../lib/mesh/keys.mjs';
import { initiate, respond, linkPair } from '../lib/mesh/channel.mjs';
import { Mux } from '../lib/mesh/mux.mjs';
import { Machines, pairCommands } from '../lib/machines.mjs';
import { Relay } from '../../relay/build-relay.mjs';
import { pair, AgentLoop, readState } from '../../agent/agent.mjs';

const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), 'mesh-test-'));
const until = async (fn, ms = 10_000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); } };

async function pairOfIdentities() {
	const owner = await keys.newIdentity(), agent = await keys.newIdentity();
	const cert = keys.issueCert(owner, { machine: 'lab-pc-1a2b3c', name: 'lab pc', platform: 'linux-x64', key: agent.pub });
	return { owner, agent, cert };
}
async function handshake({ owner, agent, cert }, { tamper, pinned = owner.pub, accept } = {}) {
	const [s, a] = linkPair();
	if (tamper) { const send = s.send; s.send = (buf) => send(tamper(buf) ?? buf); }
	const acceptFn = accept || (async (c) => { const x = keys.checkCert(c, owner.pub); return { keyDer: x.keyDer, machine: x.machine }; });
	return Promise.allSettled([initiate(s, { identity: owner, accept: acceptFn }), respond(a, { identity: agent, cert, owner: pinned })]);
}

test('keys: a certificate verifies only with its owner key, and signatures are bound to their purpose', async () => {
	const { owner, agent, cert } = await pairOfIdentities();
	const c = keys.checkCert(cert, owner.pub);
	assert.equal(c.machine, 'lab-pc-1a2b3c'); assert.equal(c.keyId, agent.id);
	const other = await keys.newIdentity();
	assert.throws(() => keys.checkCert(cert, other.pub), /signature|owner/);
	const forged = { ...cert, body: Buffer.from(Buffer.from(cert.body, 'base64').toString().replace('lab pc', 'evil')).toString('base64') };
	assert.throws(() => keys.checkCert(forged, owner.pub), /signature/);
	const sig = keys.sign(owner, keys.DOMAINS.cert, 'x');
	assert.equal(keys.verify(owner.pub, keys.DOMAINS.cert, 'x', sig), true);
	assert.equal(keys.verify(owner.pub, keys.DOMAINS.relay, 'x', sig), false, 'a cert signature is not a relay login');
	assert.equal(owner.alg, 'ml-dsa-65');
	assert.match(owner.fingerprint, /^[0-9a-f]{4}( [0-9a-f]{4}){5}$/);
});

test('keys: identity files round-trip, are private, and are never silently replaced', async () => {
	const d = await tmp(); const f = path.join(d, 'k', 'identity.json');
	const a = await keys.ensureIdentity(f), b = await keys.ensureIdentity(f);
	assert.equal(a.id, b.id);
	if (process.platform !== 'win32') assert.equal((await fsp.stat(f)).mode & 0o777, 0o600);
	await fsp.writeFile(f, '{"v":1,"alg":"ed25519","key":"x"}');
	await assert.rejects(keys.ensureIdentity(f), /not a ml-dsa-65 identity/);
	await fsp.rm(d, { recursive: true });
});

test('keys: a pairing key carries the owner id and a token the relay never sees', async () => {
	const owner = await keys.newIdentity();
	const p = keys.newPairing(owner), q = keys.parsePairingKey(p.key);
	assert.equal(q.owner, owner.id); assert.equal(q.tag, p.tag); assert.ok(q.token.equals(p.token));
	const req = { key: 'k', name: 'n', platform: 'p' };
	assert.equal(keys.checkPairMac(p.token, { ...req, mac: keys.pairMac(p.token, req) }), true);
	assert.equal(keys.checkPairMac(p.token, { ...req, key: 'other', mac: keys.pairMac(p.token, req) }), false, 'the mac binds the key');
	assert.throws(() => keys.parsePairingKey('short'), /pairing key/);
});

test('channel: the hybrid handshake agrees, and records flow both ways', async () => {
	const ids = await pairOfIdentities();
	const [s, a] = await handshake(ids);
	assert.equal(s.status, 'fulfilled', s.reason?.message); assert.equal(a.status, 'fulfilled', a.reason?.message);
	const server = s.value, agent = a.value;
	assert.equal(server.peer.machine, 'lab-pc-1a2b3c'); assert.equal(server.id, agent.id);
	const got = once(agent, 'message'); server.send(Buffer.from('hello agent')); assert.equal(String((await got)[0]), 'hello agent');
	const back = once(server, 'message'); agent.send(Buffer.from('hello server')); assert.equal(String((await back)[0]), 'hello server');
	server.close();
});

test('channel: an agent refuses a server other than the one it pinned', async () => {
	const ids = await pairOfIdentities(); const stranger = await keys.newIdentity();
	const [, a] = await handshake(ids, { pinned: stranger.pub });
	assert.equal(a.status, 'rejected'); assert.match(a.reason.message, /not the build server this machine is paired with/);
});

test('channel: a server refuses an agent whose certificate it did not issue or no longer accepts', async () => {
	const ids = await pairOfIdentities();
	const [s] = await handshake(ids, { accept: async () => { throw new Error('this machine is not (or no longer) paired'); } });
	assert.equal(s.status, 'rejected'); assert.match(s.reason.message, /no longer\) paired/);
});

test('channel: a relay that swaps the key exchange (man in the middle) breaks the handshake', async () => {
	const ids = await pairOfIdentities(); const evil = await keys.keyPair('ml-kem-768');
	const swap = (buf) => {
		let m; try { m = JSON.parse(buf.toString()); } catch { return null; }
		if (m.t !== 'hs1') return null;
		m.k = evil.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
		return Buffer.from(JSON.stringify(m));
	};
	const [s, a] = await handshake(ids, { tamper: swap });
	assert.equal(s.status, 'rejected', 'the server must notice: the agent signed a different transcript');
	assert.ok(a.status === 'rejected' || a.value.closed, 'the agent never gets a usable channel');
});

for (const [name, attack] of [
	['flips a bit in a record', (buf, n) => (n === 2 ? Buffer.from(buf.map((b, i) => (i === 3 ? b ^ 1 : b))) : null)],
	['replays a record', (buf, n, send) => { if (n === 2) setImmediate(() => send(buf)); return null; }],
	['drops a record', (buf, n) => (n === 2 ? 'drop' : null)]
]) {
	test(`channel: a relay that ${name} ends the channel instead of delivering it`, async () => {
		const ids = await pairOfIdentities();
		const [sl, al] = linkPair();
		let n = 0; const send = sl.send;
		sl.send = (buf) => { n++; const t = n > 2 ? attack(buf, n - 2, send) : null; if (t === 'drop') return; send(t ?? buf); };
		const [server, agent] = await Promise.all([
			initiate(sl, { identity: ids.owner, accept: async (c) => ({ keyDer: keys.checkCert(c, ids.owner.pub).keyDer }) }),
			respond(al, { identity: ids.agent, cert: ids.cert, owner: ids.owner.pub })
		]);
		const got = [];
		agent.on('message', (m) => got.push(String(m)));
		const closed = once(agent, 'close');
		server.send(Buffer.from('one')); server.send(Buffer.from('two')); server.send(Buffer.from('three'));
		const [why] = await closed;
		assert.match(why, /failed authentication/);
		// whatever arrived is an in-order prefix with no repeats: the attacked record and anything after it never surface
		assert.deepEqual(got, ['one', 'two', 'three'].slice(0, got.length));
		if (name !== 'replays a record') assert.deepEqual(got, ['one']);
	});
}

async function muxPair() {
	const ids = await pairOfIdentities();
	const [s, a] = linkPair();
	const [cs, ca] = await Promise.all([initiate(s, { identity: ids.owner, accept: async (c) => ({ keyDer: keys.checkCert(c, ids.owner.pub).keyDer }) }), respond(a, { identity: ids.agent, cert: ids.cert, owner: ids.owner.pub })]);
	return [new Mux(cs, 'server'), new Mux(ca, 'agent')];
}

test('mux: calls return values and errors, and fail when the channel closes', async () => {
	const [srv, agt] = await muxPair();
	agt.handle('add', ({ a, b }) => a + b).handle('boom', () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); }).handle('slow', () => new Promise(() => {}));
	assert.equal(await srv.call('add', { a: 2, b: 3 }), 5);
	await assert.rejects(srv.call('boom'), (e) => e.code === 'ENOENT' && /no such file/.test(e.message));
	await assert.rejects(srv.call('nope'), (e) => e.code === 'ENOMETHOD');
	const pending = srv.call('slow', {}, { timeoutMs: 0 });
	srv.close('test over');
	await assert.rejects(pending, (e) => e.code === 'EMESHCLOSED');
});

test('mux: streams carry ordered data both ways and end cleanly', async () => {
	const [srv, agt] = await muxPair();
	agt.onStream('echo', (s, header) => { s.on('data', (d) => s.write(Buffer.concat([Buffer.from(header.prefix), d]))); s.on('end', () => s.end({ bye: true })); });
	const s = srv.open('echo', { prefix: '> ' });
	const got = [];
	s.on('data', (d) => got.push(String(d)));
	s.write('a'); s.write('b'); s.end();
	const [info] = await once(s, 'end');
	assert.deepEqual(got, ['> a', '> b']); assert.deepEqual(info, { bye: true });
	const r = srv.open('missing'); const [err] = await once(r, 'reset'); assert.match(err, /no stream kind/);
	srv.close();
});

/* ---------- end to end: relay, server, agent ---------- */
async function world() {
	const root = await tmp();
	const relay = await new Relay({ dataDir: path.join(root, 'relay') }).load();
	const srv = relay.server(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const url = `http://127.0.0.1:${srv.address().port}`;
	const machines = new Machines({ relay: url, dir: path.join(root, 'server'), minBackoffMs: 20, maxBackoffMs: 200 });
	machines.identity = await keys.ensureIdentity(path.join(root, 'server', 'identity.json'));
	relay.addOwner(machines.identity.pub);
	await machines.start();
	await until(() => machines.info().connected, 5000, 'control connection');
	const agentDir = path.join(root, 'agent');
	const done = async () => { machines.stop(); srv.closeAllConnections?.(); srv.close(); await fsp.rm(root, { recursive: true, force: true }); };
	return { root, relay, srv, url, machines, agentDir, done };
}

test('end to end: pair a machine, see it online, call it over the channel, then remove it', async () => {
	const w = await world();
	let loop;
	try {
		const p = await w.machines.startPairing();
		assert.match(p.command, /^build-agent pair --relay 'http:\/\/127\.0\.0\.1:\d+' --key '[A-Za-z0-9_-]{86}'$/);
		assert.deepEqual([p.commands.unix, p.commands.windows], ['', ''], 'no MESH_AGENT_URL: only the pair command');
		let waited = false;
		const st = await pair({ dir: w.agentDir, relay: w.url, pairingKey: p.key, name: 'Lab PC', platform: 'linux-x64', onWaiting: () => { waited = true; } });
		assert.ok(waited); assert.match(st.machine, /^lab-pc-[0-9a-f]{6}$/);
		assert.equal(st.ownerFingerprint, w.machines.identity.fingerprint);
		assert.deepEqual(w.machines.list().map((m) => [m.id, m.name, m.online]), [[st.machine, 'Lab PC', false]]);

		await assert.rejects(pair({ dir: path.join(w.root, 'agent2'), relay: w.url, pairingKey: p.key }), /unknown or expired/, 'a pairing key works once');

		loop = (await AgentLoop.open(w.agentDir, { serve: (mux) => mux.handle('ping', (x) => ({ pong: x.n })), minBackoffMs: 20, maxBackoffMs: 200 })).start();
		await until(() => w.machines.list()[0].online, 5000, 'presence');
		const mux = await w.machines.connect(st.machine);
		assert.deepEqual(await mux.call('ping', { n: 7 }), { pong: 7 });
		assert.equal(await w.machines.connect(st.machine), mux, 'one channel per machine, shared');

		// the relay drops the agent: it comes back by itself, and a new channel works
		w.relay.agents.get(`${w.machines.identity.id}:${st.machine}`).ws.close('test: network blip');
		await until(async () => { try { const m = await w.machines.connect(st.machine); return (await m.call('ping', { n: 8 })).pong === 8; } catch { return false; } }, 8000, 'reconnect');

		const revoked = once(loop, 'revoked');
		await w.machines.remove(st.machine);
		await revoked;
		assert.deepEqual(w.machines.list(), []);
		await assert.rejects(w.machines.connect(st.machine), /no such machine/);
		assert.ok(w.relay.revoked.get(w.machines.identity.id).has(st.machine), 'the relay refuses it from now on');
		const again = await AgentLoop.open(w.agentDir, { minBackoffMs: 20 });
		const r = once(again.start(), 'revoked'); await r; again.stop();
	} finally { loop?.stop(); await w.done(); }
});

test('pairing again as an existing machine (a reinstall, issue #38): same id and name, a new key; the old key is refused', async () => {
	const w = await world();
	let loop, loop2;
	try {
		const st = await pair({ dir: w.agentDir, relay: w.url, pairingKey: (await w.machines.startPairing({ name: 'Lab PC' })).key, name: 'Lab PC', platform: 'linux-x64' });
		const serve = (mux) => mux.handle('ping', (x) => ({ pong: x.n }));
		loop = (await AgentLoop.open(w.agentDir, { serve, minBackoffMs: 20, maxBackoffMs: 200 })).start();
		await until(() => w.machines.list()[0]?.online, 5000, 'presence');
		const before = w.machines.list()[0];
		await assert.rejects(w.machines.startPairing({ replace: 'nope-000000' }), /no such machine/);
		const p = await w.machines.startPairing({ replace: st.machine });
		assert.equal(p.replace, st.machine); assert.equal(p.name, 'Lab PC', 'its name, when none is given');
		// the reinstalled agent: a new folder, so a new key
		loop.stop();
		const dir2 = path.join(w.root, 'agent-reinstalled');
		const st2 = await pair({ dir: dir2, relay: w.url, pairingKey: p.key, name: 'whatever-host', platform: 'linux-arm64' });
		assert.equal(st2.machine, st.machine, 'the same id');
		const after = w.machines.list();
		assert.equal(after.length, 1); assert.equal(after[0].name, 'Lab PC'); assert.equal(after[0].platform, 'linux-arm64');
		assert.notEqual(after[0].fingerprint, before.fingerprint, 'a new key'); assert.notEqual(after[0].paired, before.paired);
		loop2 = (await AgentLoop.open(dir2, { serve, minBackoffMs: 20, maxBackoffMs: 200 })).start();
		await until(async () => { try { return (await (await w.machines.connect(st.machine)).call('ping', { n: 3 })).pong === 3; } catch { return false; } }, 8000, 'the new agent answers');
		loop2.stop(); await until(() => !w.machines.list()[0].online, 5000, 'offline');
		// the old install (old key, same id) is refused by this server
		let refused = null;
		const old = (await AgentLoop.open(w.agentDir, { serve, minBackoffMs: 20, maxBackoffMs: 200 })); old.on('error', (e) => { refused = e; });
		old.start(); await new Promise((r) => setTimeout(r, 1500));
		await assert.rejects(w.machines.connect(st.machine).then((m) => m.call('ping', { n: 1 }, { timeoutMs: 1500 })));
		old.stop();
	} finally { loop?.stop(); loop2?.stop(); await w.done(); }
});

test('pairing: the name chosen in build wins, goes into every command, and must be shell-safe', async () => {
	const w = await world();
	try {
		await assert.rejects(w.machines.startPairing({ name: "Bob's PC" }), /machine name/);
		await assert.rejects(w.machines.startPairing({ name: 'x; rm -rf ~' }), /machine name/);
		await assert.rejects(w.machines.startPairing({ name: 'a'.repeat(65) }), /machine name/);
		const { agentDownload } = await import('../lib/agent-update.mjs'); w.machines.download = () => agentDownload();
		const p = await w.machines.startPairing({ name: 'Lab PC (WSL)' }), dl = await agentDownload();
		// the download: from this server through the relay, only for a valid pairing key, byte for byte the checksum in the commands
		const got = await fetch(`${w.url}/v1/agent.tar.gz?t=${p.tag}`);
		assert.equal(got.status, 200); assert.ok(Buffer.from(await got.arrayBuffer()).equals(dl.gz));
		assert.equal((await fetch(`${w.url}/v1/agent.tar.gz?t=${'0'.repeat(32)}`)).status, 404);
		assert.equal(p.name, 'Lab PC (WSL)');
		for (const c of [p.commands.pair, p.commands.unix, p.commands.windows]) assert.ok(c.includes(`'${p.key}'`) && c.includes("'Lab PC (WSL)'") && c.includes(`'${w.url}'`), c);
		assert.ok(p.commands.unix.startsWith(`(cd "$(mktemp -d)" && curl -fsSL '${w.url}/v1/agent.tar.gz?t=${p.tag}' -o build-agent.tar.gz && `) && p.commands.unix.includes(`= '${dl.sha}' ]`) && /&& \.\/build-agent\/agent\/install\.sh --relay /.test(p.commands.unix), p.commands.unix);
		assert.ok(p.commands.windows.includes(`-ne '${dl.sha.toUpperCase()}'`), 'Windows checks it too');
		assert.match(p.commands.windows, /winget install --id OpenJS\.NodeJS\.LTS .*install\.ps1" -Relay '.*' -Key '.*' -Name 'Lab PC \(WSL\)'; Remove-Item/);
		const st = await pair({ dir: w.agentDir, relay: w.url, pairingKey: p.key, name: 'some-hostname', platform: 'linux-x64' });
		assert.equal(st.name, 'Lab PC (WSL)', 'the agent keeps the name build gave it');
		assert.deepEqual(w.machines.list().map((m) => m.name), ['Lab PC (WSL)']);
		// re-adding it: a refused key leaves the old pairing as it was; an accepted one replaces it
		await assert.rejects(pair({ dir: w.agentDir, relay: w.url, pairingKey: p.key }), /unknown or expired/);
		assert.equal((await readState(w.agentDir)).machine, st.machine);
		const p2 = await w.machines.startPairing({ name: 'Lab PC 2' });
		const st2 = await pair({ dir: w.agentDir, relay: w.url, pairingKey: p2.key, platform: 'linux-x64' });
		assert.notEqual(st2.machine, st.machine);
		assert.deepEqual([(await readState(w.agentDir)).machine, (await readState(w.agentDir)).name], [st2.machine, 'Lab PC 2']);
	} finally { await w.done(); }
});

test('pairCommands: refuses to quote a value with a quote or newline', () => {
	assert.throws(() => pairCommands({ relay: "https://x/'y", key: 'k' }), /cannot quote/);
	assert.throws(() => pairCommands({ relay: 'https://x', key: 'k\nb', tag: '0'.repeat(32), sha: '0'.repeat(64) }), /cannot quote/);
	assert.throws(() => pairCommands({ relay: 'https://x', key: 'k', tag: '0'.repeat(32), sha: 'not-a-sha' }), /checksum/);
	assert.equal(pairCommands({ relay: 'https://x', key: 'k' }).unix, '', 'no agent files here: only the pair command');
});

test('end to end: pairing refuses a changed key and a forged proof of the token', async () => {
	const w = await world();
	try {
		const p = await w.machines.startPairing();
		const wrong = keys.parsePairingKey(p.key); wrong.token[0] ^= 1;
		const bad = Buffer.concat([Buffer.from(wrong.owner, 'hex'), wrong.token]).toString('base64url');
		await assert.rejects(pair({ dir: w.agentDir, relay: w.url, pairingKey: bad }), /unknown or expired/, 'a changed token has another tag');
		// the right tag but a forged proof: the server rejects it
		const p2 = await w.machines.startPairing();
		const q = keys.parsePairingKey(p2.key);
		const evilToken = Buffer.alloc(16, 7);
		w.machines.pairings.set(keys.tokenTag(evilToken), { token: q.token, until: Date.now() + 60_000 });
		await w.machines._call({ t: 'expect', tag: keys.tokenTag(evilToken) });
		const forged = Buffer.concat([Buffer.from(q.owner, 'hex'), evilToken]).toString('base64url');
		await assert.rejects(pair({ dir: path.join(w.root, 'a3'), relay: w.url, pairingKey: forged }), /prove it holds the pairing key/);
		assert.equal(await readState(path.join(w.root, 'a3')), null);
		assert.deepEqual(w.machines.list(), []);
	} finally { await w.done(); }
});
