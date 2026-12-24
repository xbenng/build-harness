// Stage 2 of the vault (PROTOCOL.md "Face ID signatures checked by the vault"; docs/features/vault.md): approvals are passkey assertions
// the VAULT verifies. Against test/lib/fake-vault.mjs (which verifies like vaultd: pinned key, ES256, origin, RP id, flags, counter,
// single-use challenge with purpose and binding) and test/lib/authenticator.mjs (a P-256 software passkey). Covers the hook passing the
// exact request fields to `check`, the vault-card flow (options with the vault's challenge -> assertion -> kept per tool_use_id -> sent as
// `assertion`; `approved: true` alone fails), sudo requests (poll -> card -> approve / deny / timeout), the Vault page's signed admin
// actions and the chat sheet's grant, the refusals for requests made on this machine, and that nothing approves without an assertion.
// No server, no Claude.
process.env.PERMISSION_ANALYSIS = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir, networkInterfaces } from 'node:os';
import path from 'node:path';
import { startFakeVault } from './lib/fake-vault.mjs';
import { makeAuthenticator } from './lib/authenticator.mjs';
import { setVaultSocket, vaultCall, ownAddress, madeOnThisMachine } from '../lib/vault.mjs';
import { vaultTools, vaultHook } from '../lib/vaulttools.mjs';
import { startSudoWatch } from '../lib/vaultsudo.mjs';
import { ChatManager, Live } from '../lib/chat.mjs';
import { Store } from '../lib/store.mjs';
import { vaultRoute, vaultApproval, vaultReplaceRefusal } from '../routes/vault.mjs';
import { vaultPageRoutes } from '../routes/vault-page.mjs';
import { HttpError, Routes } from '../lib/http.mjs';

const VALUE = 'sk-stage2-Zq81xVALUEnot4chat'; // secret-scan:fake
const ID = 'aaaaaaaa-1111-4222-8333-444444444444';
const out = (r) => r.content.map((c) => c.text).join('\n');
const hookIn = (name, input, id) => ({ hook_event_name: 'PreToolUse', tool_name: `mcp__build__${name}`, tool_use_id: id, tool_input: input });
const meta = (id) => ({ _meta: { 'claudecode/toolUseId': id } });
const decision = (h) => h?.hookSpecificOutput?.permissionDecision ?? null;
const PEER = '10.50.1.1'; // the Pi: a request from Ben's phone
// A chat that curls build's public name comes back through the Pi with one of this machine's own addresses as X-Forwarded-For (live:
// the LAN address, on ALLOW_IPS; private issue #41): `who.ip` is that address while the peer is the Pi. Loopback when the box has no other.
const OWN = Object.values(networkInterfaces()).flat().find((n) => n && !n.internal && n.family === 'IPv4')?.address || '127.0.0.1';
const VIA_PI = (ip) => ({ who: { ip, ok: true, local: false }, peer: PEER }); // what server.mjs caller() makes of a request through the Pi
const ELSEWHERE = '192.0.2.10'; // TEST-NET-1: Ben's phone, never one of this machine's addresses

async function setup({ stage2 = true } = {}) {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vault-s2-')));
	const sock = path.join(root, 'v.sock');
	const vault = await startFakeVault(sock);
	setVaultSocket(sock);
	const pk = vault.pin(makeAuthenticator());
	vault.stage2.use = vault.stage2.admin = stage2;
	const auth = { data: { passkeys: [pk.record()] } };
	const store = new Store(path.join(root, 'sessions.json'));
	const mgr = new ChatManager({ store, dataDir: root });
	const events = [], notices = [];
	const v = { id: ID, cwd: root, queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit(e) { events.push(e); }, status: () => ({ title: 'Deploy chat' }) };
	mgr.views.set(v.id, v);
	mgr.notice = (...a) => notices.push(a);
	store.upsertSession(ID, { title: 'Deploy chat' });
	mgr.desktops = { forChat: () => [{ id: '201' }], get: (id) => ({ id }), env: (id) => ({ DISPLAY: `:${id}`, XAUTHORITY: `/run/user/1000/build-desktops/${id}.xauth` }) };
	const live = { view: v, mgr, env: { PATH: '/usr/bin', HOME: '/home/x', LANG: 'C', XDG_RUNTIME_DIR: '/run/user/1000', USER: 'x' }, secretCalls: new Map(), dangerReasons: new Map(), pending: new Map(), canUseTool: Live.prototype.canUseTool, permAnalysis() {} };
	v.live = live;
	const tools = Object.fromEntries(vaultTools(live).map((t) => [t.name, t]));
	// the routes the way sessions.mjs wires them
	const sess = async (M, seg, b, { who = {}, peer = PEER } = {}) => {
		let status = 0, data;
		const json = (_r, s, d) => { status = s; data = d; };
		try { await vaultRoute({ req: { socket: { remoteAddress: peer } }, res: {}, seg: ['api', 'sessions', ID, 'vault', ...seg], M, who, v, body: async () => b, json, HttpError, auth }); } catch (e) { status = e.status; data = { error: e.message }; }
		return { status, data };
	};
	// /respond: the vault part, then the card's own answer (as routes/sessions.mjs does)
	const respond = async (b, { who = {}, peer = PEER } = {}) => {
		const pending = live.pending.get(String(b.reqId));
		try { if (pending?.vault) await vaultApproval({ req: { socket: { remoteAddress: peer } }, who, v, b, pending, HttpError }); } catch (e) { return { status: e.status, error: e.message }; }
		return { status: live.pending.has(b.reqId) ? (live.pending.get(b.reqId).answer(b.decision === 'allow' ? { decision: 'allow' } : { decision: 'deny' }), 200) : 410 };
	};
	return { root, vault, pk, auth, store, mgr, v, live, events, notices, tools, sess, respond, done: async () => { setVaultSocket(null); await vault.close(); clearTimeout(store.timer); store.timer = null; rmSync(root, { recursive: true, force: true }); } };
}
// the permission card a hook's `ask` becomes (Live.canUseTool, the real one) -> the reqId of the card
function card(t, toolName, input, toolUseId) {
	void t.live.canUseTool(toolName, input, { toolUseID: toolUseId, signal: new AbortController().signal });
	return t.events.filter((e) => e.t === 'permission').at(-1);
}

test('the hook sends `check` the same request fields `use` will send (run, type, file)', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key', file_ok: true });
	await vaultHook(t.live, hookIn('vault_run', { name: 'openai/api_key', argv: ['printenv', 'K'], inject: { how: 'env', var: 'K' }, cwd: '/tmp/x' }, 't1'));
	await vaultHook(t.live, hookIn('vault_type', { name: 'openai/api_key', desktop: '201' }, 't2'));
	await vaultHook(t.live, hookIn('vault_file', { name: 'openai/api_key', ttl_min: 30 }, 't3'));
	const checks = t.vault.seen.filter((x) => x.op === 'check');
	assert.equal(checks.length, 3);
	assert.deepEqual([checks[0].run.argv, checks[0].run.cwd, checks[0].run.inject], [['printenv', 'K'], '/tmp/x', { how: 'env', var: 'K' }]);
	assert.equal(checks[1].type.display, ':201'); assert.equal(checks[1].type.xauthority, '/run/user/1000/build-desktops/201.xauth');
	assert.equal(checks[2].file.ttl_min, 30);
	assert.deepEqual(checks[0].for, { chat: ID, title: 'Deploy chat' });
	await t.done();
});

test('stage 2 off: the card is the old one (no stage2 flag) and `approved: true` is what the use carries', async () => {
	const t = await setup({ stage2: false });
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', argv: ['true'], inject: { how: 'stdin' } };
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_run', args, 'a1'))), 'ask');
	assert.equal(t.live.dangerReasons.get('a1').stage2, undefined);
	const ev = card(t, 'mcp__build__vault_run', args, 'a1');
	assert.equal(ev.danger.stage2, undefined); assert.equal([...t.live.pending.values()][0].stage2, undefined);
	const r = await t.tools.vault_run.handler(args, meta('a1'));
	assert.ok(!r.isError, out(r));
	const use = t.vault.seen.filter((x) => x.op === 'use').at(-1);
	assert.equal(use.approved, true); assert.equal(use.assertion, undefined);
	await t.done();
});

test('stage 2 vault card: Face ID over the vault\'s challenge, the assertion is kept for the tool_use_id and sent as `assertion`', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', command: 'curl -s https://x/ -H "Authorization: Bearer $K"', inject: { how: 'env', var: 'K' }, reason: 'check the key' };
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_run', args, 'toolu_a'))), 'ask');
	const ev = card(t, 'mcp__build__vault_run', args, 'toolu_a');
	assert.equal(ev.danger.stage2, true); assert.equal(ev.danger.vault, true);
	assert.ok(!JSON.stringify(ev).includes('challenge'), 'the challenge is not in the event');
	const reqId = ev.reqId, pending = t.live.pending.get(reqId);
	assert.equal(pending.stage2, true); assert.equal(pending.toolUseId, 'toolu_a');
	// the page asks for options: the vault's challenge, its RP id, build's registered passkeys, user verification required
	const o = await t.sess('POST', ['approve-options'], { reqId });
	assert.equal(o.status, 200);
	assert.equal(o.data.rpId, 'build.example.com'); assert.equal(o.data.userVerification, 'required');
	assert.deepEqual(o.data.allowCredentials.map((c) => c.id), [t.pk.id]);
	assert.ok(t.vault.challenges.has(o.data.challenge), 'it is a challenge the vault issued, not one of build\'s own');
	// tapping Approve without a signature approves nothing
	let r = await t.respond({ reqId, decision: 'allow' });
	assert.equal(r.status, 401); assert.match(r.error, /Face ID/);
	assert.ok(t.live.pending.has(reqId), 'the card is still waiting');
	// a malformed one too
	assert.equal((await t.respond({ reqId, decision: 'allow', assertion: { id: 'x' } })).status, 401);
	assert.equal((await t.respond({ reqId, decision: 'allow', assertion: { id: t.pk.id, response: { clientDataJSON: '!', authenticatorData: 'a', signature: 'b' } } })).status, 401);
	// Face ID
	const assertion = t.pk.sign(o.data);
	r = await t.respond({ reqId, decision: 'allow', assertion });
	assert.equal(r.status, 200);
	assert.ok(!t.live.pending.has(reqId));
	assert.deepEqual(t.events.at(-1), { t: 'resolved', reqId, decision: 'allow' });
	assert.equal(t.live.vaultAssertions.get('toolu_a'), assertion);
	// the tool then runs: the vault gets the assertion, not approved:true, and accepts it
	const res = await t.tools.vault_run.handler(args, meta('toolu_a'));
	assert.ok(!res.isError, out(res));
	const use = t.vault.seen.filter((x) => x.op === 'use').at(-1);
	assert.deepEqual(use.assertion, assertion); assert.equal(use.approved, undefined);
	assert.deepEqual(t.vault.verified, [{ purpose: 'use', id: t.pk.id }]);
	assert.equal(t.vault.grants.length, 1, 'the approval made the grant');
	assert.equal(t.live.vaultAssertions.size, 0, 'used once');
	// the same assertion again does nothing: the challenge is single use
	t.vault.grants.length = 0;
	const again = await vaultCall({ op: 'use', name: 'openai/api_key', mode: 'run', for: { chat: ID, title: '' }, assertion, run: { argv: ['x'], cwd: t.root, inject: { how: 'stdin' } } }).catch((e) => e);
	assert.equal(again.code, 'needs_approval');
	await t.done();
});

test('stage 2: `approved: true` alone fails; a signature for another command, another secret or a stale/replayed challenge fails; a wrong origin or flags fail', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	t.vault.put('other/key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', argv: ['echo', 'hi'], inject: { how: 'stdin' } };
	// the hook asked and (as if) Ben approved with no assertion: the tool sends no approved at all, and even sending it fails at the vault
	await vaultHook(t.live, hookIn('vault_run', args, 'b1'));
	const r1 = await t.tools.vault_run.handler(args, meta('b1'));
	assert.ok(r1.isError); assert.match(out(r1), /has not approved/);
	assert.equal(t.vault.seen.filter((x) => x.op === 'use').at(-1).approved, undefined);
	await assert.rejects(vaultCall({ op: 'use', name: 'openai/api_key', mode: 'run', approved: true, for: { chat: ID, title: '' }, run: { argv: ['echo', 'hi'], cwd: t.root, inject: { how: 'stdin' } } }), (e) => e.code === 'needs_approval');
	assert.equal(t.vault.grants.length, 0); assert.equal(t.vault.secrets.get('openai/api_key').uses, 0);
	// a helper: ask for options for a card of `a`, sign it (with tweaks), send the signature with a tool call of `use`
	const attempt = async (id, a, sign = {}, use = a, signFor = null) => {
		await vaultHook(t.live, hookIn('vault_run', a, id));
		const ev = card(t, 'mcp__build__vault_run', a, id);
		const o = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
		const asr = t.pk.sign(signFor || o, sign);
		assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr })).status, 200); // build only forwards: it cannot tell
		return t.tools.vault_run.handler(use, meta(id));
	};
	const bad = async (id, ...rest) => { const r = await attempt(id, ...rest); assert.ok(r.isError, `${id}: ${out(r)}`); assert.match(out(r), /Face ID check failed|not approved/, id); };
	await bad('c1', args, {}, { ...args, argv: ['echo', 'something else'] }); // signed for echo hi, asked to run another command
	await bad('c2', args, {}, { ...args, name: 'other/key' });
	await bad('c3', args, { originOverride: 'https://evil.example' });
	await bad('c4', args, { flags: 0x01 }); // present but not verified
	await bad('c5', args, { rpIdOverride: 'evil.example' });
	await bad('c6', args, { type: 'webauthn.create' });
	{ // two minutes pass between the card's options and the tap
		await vaultHook(t.live, hookIn('vault_run', args, 'c7'));
		const e7 = card(t, 'mcp__build__vault_run', args, 'c7');
		const o7 = (await t.sess('POST', ['approve-options'], { reqId: e7.reqId })).data;
		for (const e of t.vault.challenges.values()) e.exp = Date.now() - 1;
		await t.respond({ reqId: e7.reqId, decision: 'allow', assertion: t.pk.sign(o7) });
		const rs = await t.tools.vault_run.handler(args, meta('c7')); assert.ok(rs.isError); assert.match(out(rs), /expired/);
	}
	assert.equal(t.vault.secrets.get('openai/api_key').uses, 0, 'none of those ran');
	assert.equal(t.vault.grants.length, 0);
	// a signature by a key that is not pinned
	const stranger = makeAuthenticator();
	await vaultHook(t.live, hookIn('vault_run', args, 'c8'));
	const ev = card(t, 'mcp__build__vault_run', args, 'c8');
	const o = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
	await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: stranger.sign(o) });
	const r8 = await t.tools.vault_run.handler(args, meta('c8'));
	assert.ok(r8.isError); assert.match(out(r8), /not pinned|Face ID/);
	// and the honest one still works after all that
	const ok = await attempt('c9', args);
	assert.ok(!ok.isError, out(ok));
	assert.equal(t.vault.secrets.get('openai/api_key').uses, 1);
	await t.done();
});

test('stage 2 vault card: a fresh challenge each time options are asked (a card can sit longer than two minutes); the policy changing under it; Deny needs nothing', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', argv: ['true'], inject: { how: 'stdin' } };
	await vaultHook(t.live, hookIn('vault_run', args, 'd1'));
	const ev = card(t, 'mcp__build__vault_run', args, 'd1');
	const o1 = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
	for (const e of t.vault.challenges.values()) e.exp = Date.now() - 1; // two minutes pass
	const o2 = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
	assert.notEqual(o1.challenge, o2.challenge);
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: t.pk.sign(o2) })).status, 200);
	assert.ok(!(await t.tools.vault_run.handler(args, meta('d1'))).isError);
	// the policy became "allow" while a card sat: no challenge any more, the page is told to deny and retry
	t.vault.secrets.get('openai/api_key').policy = 'ask-each-use';
	await vaultHook(t.live, hookIn('vault_run', args, 'd2'));
	const ev2 = card(t, 'mcp__build__vault_run', args, 'd2');
	t.vault.secrets.get('openai/api_key').policy = 'allow';
	assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev2.reqId })).status, 409);
	// Deny needs no signature and stores nothing
	assert.equal((await t.respond({ reqId: ev2.reqId, decision: 'deny' })).status, 200);
	assert.equal(t.live.vaultAssertions.has('d2'), false);
	// options for something that is not a stage 2 card
	assert.equal((await t.sess('POST', ['approve-options'], { reqId: 'nope' })).status, 404);
	await t.done();
});

test('stage 2: refused for a request made on this machine; the control socket; options for a vault that is down', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', argv: ['true'], inject: { how: 'stdin' } };
	await vaultHook(t.live, hookIn('vault_run', args, 'e1'));
	const ev = card(t, 'mcp__build__vault_run', args, 'e1');
	const o = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
	const asr = t.pk.sign(o);
	for (const peer of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
		assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, { peer })).status, 403, peer);
		assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, { peer })).status, 403, peer);
	}
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, { who: { local: true } })).status, 403);
	assert.equal(t.live.vaultAssertions?.size ?? 0, 0, 'nothing was kept');
	assert.ok(t.live.pending.has(ev.reqId));
	assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, { who: { ctl: true } })).status, 403);
	await t.vault.close();
	assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).status, 503);
	await t.done();
});

test('stage 2: a request through the Pi whose forwarded address is this machine\'s own (a chat curling build\'s public name) is refused like a local one (#41)', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const args = { name: 'openai/api_key', argv: ['true'], inject: { how: 'stdin' } };
	await vaultHook(t.live, hookIn('vault_run', args, 'p1'));
	const ev = card(t, 'mcp__build__vault_run', args, 'p1');
	const asr = t.pk.sign((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, VIA_PI(ELSEWHERE))).data);
	const grant = { name: 'openai/api_key', hours: 2 };
	for (const ip of [OWN, `::ffff:${OWN}`, '127.0.0.1', '::1']) {
		assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, VIA_PI(ip))).status, 403, ip);
		assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, VIA_PI(ip))).status, 403, ip);
		assert.equal((await t.sess('POST', ['grant-options'], grant, VIA_PI(ip))).status, 403, ip);
		assert.equal((await t.sess('POST', ['grant'], grant, VIA_PI(ip))).status, 403, ip);
	}
	assert.equal(t.live.vaultAssertions?.size ?? 0, 0, 'nothing was kept');
	assert.equal(t.vault.grants.length, 0, 'nothing was granted');
	assert.ok(t.live.pending.has(ev.reqId), 'the card is still waiting');
	// Ben's phone through the Pi (an address that is not this machine's) still approves with the same signature
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, VIA_PI(ELSEWHERE))).status, 200);
	assert.equal(t.live.pending.has(ev.reqId), false);
	await t.done();
});

test('madeOnThisMachine: who.local, a socket peer of this machine\'s, or a forwarded address of this machine\'s; anything else is not', () => {
	const req = (a) => ({ socket: { remoteAddress: a } });
	assert.equal(ownAddress(ELSEWHERE), false, 'the test address is not one of ours');
	assert.equal(ownAddress(OWN), true); assert.equal(ownAddress(`::ffff:${OWN}`), true); assert.equal(ownAddress('::1'), true); assert.equal(ownAddress('127.0.0.5'), true);
	assert.equal(ownAddress(''), false); assert.equal(ownAddress(undefined), false); assert.equal(ownAddress('local'), false); assert.equal(ownAddress('(no xff)'), false);
	assert.equal(madeOnThisMachine(req(PEER), { ip: ELSEWHERE }), false, "Ben's phone through the Pi");
	assert.equal(madeOnThisMachine(req(PEER), { ip: OWN }), true, 'a chat through the Pi');
	assert.equal(madeOnThisMachine(req(OWN), { ip: OWN, direct: true }), true, 'straight to the LAN address');
	assert.equal(madeOnThisMachine(req('127.0.0.1'), { ip: ELSEWHERE }), true, 'a forged X-Forwarded-For on loopback: judged on the peer');
	assert.equal(madeOnThisMachine(req(PEER), { local: true }), true);
	assert.equal(madeOnThisMachine(undefined, undefined), false);
});

/* ---------- sudo ---------- */
const view = (t, id = ID) => { t.mgr.views.set(id, t.v); return t.mgr.views; };
async function sudoSetup() {
	const t = await setup();
	const sw = startSudoWatch({ chat: t.mgr, ms: 3_600_000 }); // ticks by hand
	return Object.assign(t, { sw, done0: t.done, done: async () => { sw.stop(); await t.done0(); } });
}

test('sudo: a pending request becomes a card in the chat whose id starts with its 8 characters, with a push; Face ID approves exactly that command', async () => {
	const t = await sudoSetup();
	const r = t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'systemctl restart nginx', cwd: '/etc' });
	await t.sw.tick();
	const ev = t.events.find((e) => e.t === 'permission');
	assert.ok(ev, 'a card');
	assert.equal(ev.tool, 'Bash'); assert.equal(ev.input.command, 'systemctl restart nginx');
	assert.equal(ev.danger.sudo, true); assert.equal(ev.danger.stage2, true); assert.equal(ev.canAlways, false);
	assert.match(ev.danger.reason, /Run as root: systemctl restart nginx/); assert.match(ev.danger.reason, /In: \/etc/); assert.match(ev.danger.reason, /Expires in (\d+) s/);
	assert.equal(t.notices.length, 1); assert.equal(t.notices[0][1], 'ask'); assert.match(t.notices[0][2].text, /run as root: systemctl restart nginx/); assert.equal(t.notices[0][2].danger, true);
	await t.sw.tick(); assert.equal(t.events.filter((e) => e.t === 'permission').length, 1, 'one card per request');
	// options carry the REQUEST's challenge
	const o = await t.sess('POST', ['approve-options'], { reqId: ev.reqId });
	assert.equal(o.status, 200); assert.equal(o.data.challenge, r.entry.challenge); assert.equal(o.data.rpId, 'build.example.com');
	// no signature: nothing approves, the request is still waiting
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow' })).status, 401);
	assert.equal(r.entry.result, null);
	// a signature over some other challenge: the vault refuses, the gate is not told yes, the card says so
	const other = t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'rm -rf /', cwd: '/' });
	const wrong = await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: t.pk.sign({ challenge: other.entry.challenge, rpId: 'build.example.com' }) });
	assert.equal(wrong.status, 401); assert.match(wrong.error, /did not accept/); assert.match(wrong.error, /try Face ID again/);
	assert.equal(r.entry.result, null); assert.equal(other.entry.result, null);
	assert.ok(t.live.pending.has(ev.reqId), 'the card stays open');
	// the vault answered with a fresh challenge (this request's was used up): the next options carry it and the retry works
	const o3 = await t.sess('POST', ['approve-options'], { reqId: ev.reqId });
	assert.equal(o3.status, 200); assert.notEqual(o3.data.challenge, o.data.challenge); assert.equal(o3.data.challenge, r.entry.challenge);
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: t.pk.sign(o3.data) })).status, 200);
	assert.deepEqual(await r.done, { approved: true, reason: 'Face ID' });
	assert.deepEqual(t.events.at(-1), { t: 'resolved', reqId: ev.reqId, decision: 'allow' });
	assert.equal(t.live.pending.size, 0);
	assert.equal(other.entry.result, null, 'the other command was not approved');
	assert.ok(t.vault.verified.some((x) => x.purpose === 'sudo'));
	await t.done();
});

test('sudo: Deny answers the vault; a request that leaves sudo_pending (timeout) closes its card; nothing for a chat build does not know; a vault that is down is tolerated', async () => {
	const t = await sudoSetup();
	const r = t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'reboot', cwd: '/' });
	await t.sw.tick();
	const ev = t.events.find((e) => e.t === 'permission');
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'deny' })).status, 200);
	assert.deepEqual(await r.done, { approved: false, reason: 'Ben denied it' });
	assert.deepEqual(t.events.at(-1), { t: 'resolved', reqId: ev.reqId, decision: 'deny' });
	// timeout: the vault stops listing it
	const r2 = t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'shutdown now', cwd: '/' });
	await t.sw.tick();
	const ev2 = t.events.filter((e) => e.t === 'permission').at(-1);
	assert.equal(ev2.input.command, 'shutdown now'); assert.ok(t.live.pending.has(ev2.reqId));
	r2.entry.exp = Date.now() - 1;
	await t.sw.tick();
	assert.equal(t.live.pending.size, 0);
	assert.deepEqual(t.events.at(-1), { t: 'resolved', reqId: ev2.reqId, decision: 'deny', cancelled: true });
	// answering it now: the vault no longer has it waiting
	assert.equal(t.vault.sudo.get(r2.id).result, null);
	// a chat this build has no view for: no card (and it does not throw)
	const before = t.events.length;
	t.vault.sudoRequest({ chat: 'bbbbbbbb', command: 'ls', cwd: '/' });
	await t.sw.tick(); assert.equal(t.events.length, before);
	// a chat known but not running: retried until it runs
	t.v.live = null;
	t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'id', cwd: '/' });
	await t.sw.tick(); assert.equal(t.events.length, before);
	t.v.live = t.live; await t.sw.tick(); assert.equal(t.events.filter((e) => e.t === 'permission').at(-1).input.command, 'id');
	// the vault down, then back
	await t.vault.close();
	await t.sw.tick();
	assert.ok(t.live.pending.size >= 1, 'a hiccup does not close cards');
	await t.done();
});

test('sudo: refused for a request made on this machine; Approve with a deny-only path never approves', async () => {
	const t = await sudoSetup();
	const r = t.vault.sudoRequest({ chat: 'aaaaaaaa', command: 'id', cwd: '/' });
	await t.sw.tick();
	const ev = t.events.find((e) => e.t === 'permission');
	const o = (await t.sess('POST', ['approve-options'], { reqId: ev.reqId })).data;
	const asr = t.pk.sign(o);
	for (const peer of ['127.0.0.1', '::1']) { assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, { peer })).status, 403); assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, { peer })).status, 403); }
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, { who: { local: true } })).status, 403);
	assert.equal((await t.respond({ reqId: ev.reqId, decision: 'allow', assertion: asr }, VIA_PI(OWN))).status, 403, 'through the Pi from this machine (#41)');
	assert.equal((await t.sess('POST', ['approve-options'], { reqId: ev.reqId }, VIA_PI(OWN))).status, 403);
	assert.equal(r.entry.result, null, 'the vault was never answered');
	assert.ok(t.live.pending.has(ev.reqId));
	await t.done();
});

/* ---------- the Vault page and the chat sheet ---------- */
async function pageSetup(opts) {
	const t = await setup(opts);
	const table = new Routes(vaultPageRoutes({ chat: { views: new Map() }, store: { data: { sessions: {} }, session: () => null }, auth: t.auth }));
	const call = async (method, p, b, { who = {}, peer = PEER } = {}) => {
		const url = new URL(p, 'http://x'), seg = url.pathname.split('/').filter(Boolean);
		const req = Object.assign(Readable.from(b === undefined ? [] : [Buffer.from(JSON.stringify(b))]), { headers: { 'content-type': 'application/json' }, socket: { remoteAddress: peer }, method });
		let status = 0, text = '';
		const res = { req, writeHead: (s) => { status = s; }, end: (x) => { text = String(x); } };
		const hit = table.find(method, seg);
		try { await table.run(hit, { req, res, who, url, p: url.pathname, M: method, seg }); } catch (e) { status = e.status || 500; text = JSON.stringify({ error: e.message }); }
		return { status, data: text ? JSON.parse(text) : {}, text };
	};
	// the page's two steps: ask for options, sign, send the same body with the assertion
	const signedCall = async (path, body, { sign = {}, mutate = null } = {}) => {
		const o = await call('POST', '/api/vault/options', { action: path.split('/').pop(), ...body });
		if (!o.data.stage2) return { o, r: await call('POST', path, body) };
		const assertion = t.pk.sign(o.data.options, sign);
		return { o, r: await call('POST', path, { ...(mutate ? mutate(body) : body), assertion }) };
	};
	return Object.assign(t, { call, signedCall });
}

test('vault page, stage 2 admin on: meta / delete / link / migrate / put-replace / bw-search need a signature over the exact request; revoke and a plain put do not', async () => {
	const t = await pageSetup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key', label: 'OpenAI' });
	t.vault.put('local/one', VALUE, { kind: 'token' });
	// without an assertion the vault refuses and build says 401 (it did not decide: the vault did)
	let r = await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', policy: 'allow' });
	assert.equal(r.status, 401); assert.match(r.data.error, /Face ID check failed/);
	assert.equal(t.vault.secrets.get('openai/api_key').policy, 'ask-once-per-chat');
	// options -> sign -> send: the vault sees the very request the challenge was made for
	let s = await t.signedCall('/api/vault/meta', { name: 'openai/api_key', policy: 'allow' });
	assert.equal(s.o.data.stage2, true); assert.equal(s.o.data.options.rpId, 'build.example.com'); assert.deepEqual(s.o.data.options.allowCredentials.map((c) => c.id), [t.pk.id]);
	assert.equal(s.r.status, 200, s.r.text);
	assert.equal(t.vault.secrets.get('openai/api_key').policy, 'allow');
	const ch = t.vault.seen.filter((x) => x.op === 'challenge').at(-1).action, sent = t.vault.seen.filter((x) => x.op === 'meta').at(-1);
	const { assertion: _a, ...sentBare } = sent;
	assert.deepEqual(ch, sentBare, 'the action sent is the object the challenge was made for');
	assert.ok(sent.assertion);
	// a signature made for one change does not authorize another
	s = await t.signedCall('/api/vault/meta', { name: 'openai/api_key', policy: 'ask-each-use' }, { mutate: (b) => ({ ...b, policy: 'deny-agents' }) });
	assert.equal(s.r.status, 401); assert.equal(t.vault.secrets.get('openai/api_key').policy, 'allow');
	// …nor can it be used twice
	const o = await t.call('POST', '/api/vault/options', { action: 'meta', name: 'openai/api_key', label: 'New' });
	const asr = t.pk.sign(o.data.options);
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', label: 'New', assertion: asr })).status, 200);
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', label: 'New', assertion: asr })).status, 401);
	// a mangled assertion is refused by build's shape check before it goes anywhere
	const seen = t.vault.seen.length;
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', label: 'x', assertion: { id: 1 } })).status, 401);
	assert.equal(t.vault.seen.length, seen);
	// each of the others
	s = await t.signedCall('/api/vault/link', { name: 'gh/token', item: 'item-1', field: 'password' }); assert.equal(s.r.status, 200, s.r.text); assert.ok(t.vault.secrets.has('gh/token'));
	s = await t.signedCall('/api/vault/migrate', { name: 'local/one' }); assert.equal(s.r.status, 200, s.r.text); assert.equal(t.vault.secrets.get('local/one').source, 'bitwarden');
	s = await t.signedCall('/api/vault/put', { name: 'openai/api_key', value: 'sk-new-value-1', replace: true }); assert.equal(s.r.status, 200, s.r.text);
	assert.equal(t.vault.secrets.get('openai/api_key').value, 'sk-new-value-1');
	// Bitwarden status and search are never gated (vaultd cd36f9a): no Face ID, no challenge
	const nch = t.vault.seen.filter((x) => x.op === 'challenge').length;
	assert.equal((await t.call('POST', '/api/vault/bw-search', { q: 'git' })).data.items[0].name, 'GitHub');
	assert.equal((await t.call('GET', '/api/vault/bw-search?q=git')).status, 200);
	assert.deepEqual((await t.call('POST', '/api/vault/options', { action: 'bw-search', q: 'git' })).data, { stage2: false });
	assert.equal(t.vault.seen.filter((x) => x.op === 'challenge').length, nch);
	t.vault.secrets.get('openai/api_key').created -= 3_600_000; // an old secret: its delete is gated
	assert.equal((await t.call('POST', '/api/vault/delete', { name: 'openai/api_key' })).status, 401);
	s = await t.signedCall('/api/vault/delete', { name: 'openai/api_key' }); assert.equal(s.r.status, 200, s.r.text); assert.equal(t.vault.secrets.has('openai/api_key'), false);
	// not gated: a plain put of a new name; revoke
	s = await t.signedCall('/api/vault/put', { name: 'brand/new', value: 'sk-brand-new' });
	assert.equal(s.o.data.stage2, false); assert.equal(s.r.status, 200, s.r.text);
	assert.equal(t.vault.seen.filter((x) => x.op === 'challenge' && x.action.op === 'put' && !x.action.replace).length, 0, 'no challenge was made for the plain put');
	assert.equal((await t.call('POST', '/api/vault/revoke', { chat: ID })).status, 200);
	assert.equal((await t.call('POST', '/api/vault/options', { action: 'revoke', chat: ID })).status, 400);
	assert.equal((await t.call('POST', '/api/vault/options', { action: 'bogus' })).status, 400);
	// the page's GET shows the Bitwarden status without Face ID
	const g = await t.call('GET', '/api/vault');
	assert.equal(g.status, 200); assert.equal(g.data.bw.status, 'unlocked');
	// the page never sends `form` (only the secret form's own replace does): a body claiming it is ignored, so the replace still needs a signature
	t.vault.put('x/y', 'v', {});
	assert.equal((await t.call('POST', '/api/vault/put', { name: 'x/y', value: 'sk-other-value', replace: true, form: true })).status, 401);
	assert.equal(t.vault.seen.filter((x) => x.op === 'put').at(-1).form, undefined);
	assert.ok(!t.text?.includes?.(VALUE));
	await t.done();
});

test('vault page, stage 2 admin off: options say so and the old requests work unchanged (no assertion sent)', async () => {
	const t = await pageSetup({ stage2: false });
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const s = await t.signedCall('/api/vault/meta', { name: 'openai/api_key', policy: 'allow' });
	assert.deepEqual(s.o.data, { stage2: false }); assert.equal(s.r.status, 200);
	assert.equal(t.vault.seen.filter((x) => x.op === 'meta').at(-1).assertion, undefined);
	assert.equal((await t.call('GET', '/api/vault/bw-search?q=git')).status, 200);
	await t.done();
});

test('vault page, stage 2: options and actions are refused for the control socket and any request made on this machine, before the vault is asked', async () => {
	const t = await pageSetup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const before = t.vault.seen.length;
	for (const [M, p, b] of [['POST', '/api/vault/options', { action: 'meta', name: 'openai/api_key', policy: 'allow' }], ['POST', '/api/vault/meta', { name: 'openai/api_key', policy: 'allow', assertion: t.pk.sign({ challenge: 'x', rpId: 'build.example.com' }) }], ['POST', '/api/vault/bw-search', { q: 'git' }]]) {
		assert.equal((await t.call(M, p, b, { who: { ctl: true } })).status, 403);
		assert.equal((await t.call(M, p, b, { who: { local: true } })).status, 403);
		for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal((await t.call(M, p, b, { peer })).status, 403);
		assert.equal((await t.call(M, p, b, VIA_PI(OWN))).status, 403, 'through the Pi from this machine (#41)');
	}
	assert.equal(t.vault.seen.length, before);
	assert.equal(new Routes(vaultPageRoutes({})).find('POST', ['api', 'vault', 'options']).row.flags.ctl, 'never');
	await t.done();
});

test('chat sheet grant, stage 2 admin on: options for the grant, the assertion forwarded in the same request; without it the vault refuses', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const body = { name: 'openai/api_key', hours: 2 };
	assert.equal((await t.sess('POST', ['grant'], body)).status, 401);
	assert.equal(t.vault.grants.length, 0);
	const o = await t.sess('POST', ['grant-options'], body);
	assert.equal(o.data.stage2, true);
	assert.equal((await t.sess('POST', ['grant'], { ...body, assertion: t.pk.sign(o.data.options) })).status, 200);
	assert.equal(t.vault.grants.length, 1);
	const ch = t.vault.seen.filter((x) => x.op === 'challenge').at(-1).action, g = t.vault.seen.filter((x) => x.op === 'grant').at(-1);
	assert.deepEqual(ch, { op: 'grant', chat: 'aaaaaaaa', name: 'openai/api_key', hours: 2 });
	assert.deepEqual({ ...g, assertion: undefined, for: undefined, _from: undefined }, { ...ch, assertion: undefined, for: undefined, _from: undefined });
	// a different hours than was signed fails
	const o2 = await t.sess('POST', ['grant-options'], body);
	assert.equal((await t.sess('POST', ['grant'], { ...body, hours: 100, assertion: t.pk.sign(o2.data.options) })).status, 401);
	assert.equal((await t.sess('POST', ['grant'], { ...body, assertion: t.pk.sign(o2.data.options) }, { peer: '127.0.0.1' })).status, 403);
	// revoke is never gated
	assert.equal((await t.sess('POST', ['revoke'], { name: 'openai/api_key' })).data.revoked, 1);
	// off: options say so
	t.vault.stage2.admin = false;
	assert.deepEqual((await t.sess('POST', ['grant-options'], body)).data, { stage2: false });
	assert.equal((await t.sess('POST', ['grant'], body)).status, 200);
	await t.done();
});

test('vault exemptions (vaultd cd36f9a): a form replace and a fresh delete pass unsigned, an old delete or an unmarked replace does not', async () => {
	const t = await setup();
	t.vault.put('k/one', 'old', { kind: 'api-key' });
	await vaultCall({ op: 'put', name: 'k/one', value: 'new', replace: true, form: true });
	await assert.rejects(vaultCall({ op: 'put', name: 'k/one', value: 'new2', replace: true }), (e) => e.code === 'needs_approval');
	await assert.rejects(vaultCall({ op: 'delete', name: 'k/one' }), (e) => e.code === 'needs_approval'); // rotated by the replace above
	t.vault.put('k/two', 'v', {});
	await vaultCall({ op: 'delete', name: 'k/two' }); // made just now, never rotated: a failed save's rollback
	t.vault.put('k/three', 'v', {}); t.vault.secrets.get('k/three').created -= 3_600_000;
	await assert.rejects(vaultCall({ op: 'delete', name: 'k/three' }), (e) => e.code === 'needs_approval');
	await t.done();
});

test('a vault form that replaces a secret is never saved from a request made on this machine (stage 2 review)', () => {
	const form = { vault: 'x/y', replace: true }, peer = (a) => ({ socket: { remoteAddress: a } });
	assert.match(vaultReplaceRefusal(form, { value: 'v' }, { local: true }, peer('127.0.0.1')), /only from the build page/);
	assert.match(vaultReplaceRefusal(form, { value: 'v' }, { local: false }, peer('::ffff:127.0.0.1')), /only from the build page/, 'judged on the socket peer, whatever X-Forwarded-For says');
	assert.equal(vaultReplaceRefusal(form, { value: 'v' }, { local: false }, peer('10.50.1.1')), null, "Ben's page through the Pi");
	assert.equal(vaultReplaceRefusal(form, { value: 'v' }, { ip: ELSEWHERE, local: false }, peer(PEER)), null, "Ben's phone through the Pi");
	assert.match(vaultReplaceRefusal(form, { value: 'v' }, { ip: OWN, local: false }, peer(PEER)), /only from the build page/, 'a chat curling build\'s public name: the Pi forwards this machine\'s own address (#41)');
	assert.equal(vaultReplaceRefusal(form, { cancel: true }, { ip: OWN, local: false }, peer(PEER)), null, 'cancelling through the Pi is fine too');
	assert.equal(vaultReplaceRefusal(form, { cancel: true }, { local: true }, peer('127.0.0.1')), null, 'cancelling is always fine');
	assert.equal(vaultReplaceRefusal({ vault: 'x/y' }, { value: 'v' }, { local: true }, peer('127.0.0.1')), null, 'a new secret (no replace) is not this rule');
	assert.equal(vaultReplaceRefusal({ path: '/tmp/x', replace: true }, { value: 'v' }, { local: true }, peer('127.0.0.1')), null, 'file forms are not vault forms');
	const multi = { vault: true, fields: [{ label: 'A', vault: 'a/new' }, { label: 'B', vault: 'x/y', replace: true }] };
	assert.match(vaultReplaceRefusal(multi, { values: ['1', '2'] }, { local: true }, peer('127.0.0.1')), /only from the build page/, 'a multi-field form with one replacing field');
	assert.equal(vaultReplaceRefusal({ vault: true, fields: [{ label: 'A', vault: 'a/new' }] }, { values: ['1'] }, { local: true }, peer('127.0.0.1')), null, 'a multi-field form with only new names');
});

test('vault page: Face ID sudo is an optional switch (Ben 2026-12-07); the page shows it; turning it on needs a pinned passkey; signed once admin is on', async () => {
	const t = await pageSetup();
	let g = await t.call('GET', '/api/vault');
	assert.deepEqual(g.data.stage2, { use: true, admin: true, sudo: false, passkeys: true });
	// admin signing is on in pageSetup: unsigned is refused, signed goes through
	assert.equal((await t.call('POST', '/api/vault/sudo-protect', { on: true })).status, 401);
	let s = await t.signedCall('/api/vault/sudo-protect', { on: true });
	assert.equal(s.r.status, 200, s.r.text); assert.equal(s.r.data.sudo, true);
	assert.equal((await t.call('GET', '/api/vault')).data.stage2.sudo, true);
	s = await t.signedCall('/api/vault/sudo-protect', { on: false });
	assert.equal(s.r.data.sudo, false);
	assert.equal((await t.call('POST', '/api/vault/sudo-protect', { on: 'yes' })).status, 400);
	await t.done?.();
});
