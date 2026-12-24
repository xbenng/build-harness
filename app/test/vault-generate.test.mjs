// vault_generate / vault_report and the website check of vault_type (lib/vaulttools.mjs, lib/desktop-url.mjs) against the fake vault
// (test/lib/fake-vault.mjs "generate" / "report"). Design: docs/research/2026-12-10-vault-generate-passwords.md. No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeVault } from './lib/fake-vault.mjs';
import { setVaultSocket } from '../lib/vault.mjs';
import { vaultTools, vaultHook, siteOf, slugOf, VAULT_TOOLS } from '../lib/vaulttools.mjs';

const ID = 'aaaaaaaa-1111-4222-8333-444444444444';
const NAME = 'sites/example.com/ben-example.com';
const out = (r) => r.content.map((c) => c.text).join('\n');
const hookIn = (name, input, id = 'toolu_1', extra = {}) => ({ hook_event_name: 'PreToolUse', tool_name: `mcp__build__${name}`, tool_use_id: id, tool_input: input, ...extra });
const meta = (id) => ({ _meta: { 'claudecode/toolUseId': id } });
const decision = (h) => h?.hookSpecificOutput?.permissionDecision ?? null;

async function setup({ origin = 'build' } = {}) {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vgen-')));
	const sock = path.join(root, 'v.sock');
	const vault = await startFakeVault(sock);
	setVaultSocket(sock);
	const sessions = { [ID]: { title: 'Reset example.com', origin } };
	const mgr = { store: { session: (id) => sessions[id] }, desktops: { forChat: () => [{ id: '201' }], get: (id) => ({ id }), env: (id) => ({ DISPLAY: `:${id}`, XAUTHORITY: `/run/user/1000/build-desktops/${id}.xauth` }) } };
	const live = { view: { id: ID, cwd: root, status: () => ({ title: 'Reset example.com' }) }, mgr, env: {}, dangerReasons: new Map() };
	const tools = Object.fromEntries(vaultTools(live).map((t) => [t.name, t]));
	return { vault, live, tools, done: async () => { setVaultSocket(null); await vault.close(); rmSync(root, { recursive: true, force: true }); } };
}
// the hook asks, Ben approves (the SDK then runs the tool): what one approved call does
async function approvedCall(t, name, input, id) {
	const h = await vaultHook(t.live, hookIn(name, input, id));
	assert.equal(decision(h), 'ask', JSON.stringify(h));
	return { h, r: await t.tools[name].handler(input, meta(id)) };
}

test('site and slug', () => {
	assert.equal(siteOf('https://www.Example.com:8443/reset?x'), 'example.com');
	assert.equal(siteOf('login.example.co.uk'), 'login.example.co.uk');
	for (const bad of ['', '10.50.0.1', 'exa mple.com', 'https://', 'x'.repeat(400)]) assert.throws(() => siteOf(bad), bad);
	assert.equal(slugOf('Ben@Example.com'), 'ben-example.com');
	assert.equal(slugOf(''), 'account');
	assert.ok(VAULT_TOOLS.includes('mcp__build__vault_generate') && VAULT_TOOLS.includes('mcp__build__vault_report'));
});

test('generate: card every time, approved only after the ask, value never shown, type pending on the right site only, report', async () => {
	const t = await setup();
	const input = { site: 'https://example.com/signup', username: 'ben@example.com', policy: { length: 20, symbols: '!#' }, reason: 'create the account Ben asked for' };
	// without the hook's ask the vault refuses
	assert.match(out(await t.tools.vault_generate.handler(input, meta('t0'))), /has not approved/);
	const { h, r } = await approvedCall(t, 'vault_generate', input, 't1');
	const card = h.hookSpecificOutput.permissionDecisionReason;
	for (const want of ['make a new password', 'Site: example.com', 'Account: ben@example.com', NAME, 'length 20', 'symbols !#', 'create the account Ben asked for', 'only while Firefox shows example.com or one of its subdomains']) assert.ok(card.includes(want), want);
	assert.equal(t.live.dangerReasons.get('t1').vault, true);
	const sent = t.vault.seen.find((q) => q.op === 'generate' && q.approved);
	assert.deepEqual([sent.name, sent.site, sent.username, sent.policy.length], [NAME, 'example.com', 'ben@example.com', 20]);
	const pending = t.vault.secrets.get(NAME).pendingValue;
	assert.match(out(r), /PENDING/); assert.ok(!out(r).includes(pending));
	// a second generate (another policy) asks again: never covered by a grant
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_generate', input, 't2'))), 'ask');
	// type the pending one: allowed (the generate's window), only while the page is the site
	assert.equal(await vaultHook(t.live, hookIn('vault_type', { name: NAME, which: 'pending', click: [220, 370] }, 't3')), null);
	assert.match(out(await t.tools.vault_type.handler({ name: NAME, which: 'pending', click: [220, 370] }, meta('t3'))), /new \(pending\) password/);
	assert.deepEqual(t.vault.typed, [pending]);
	// the vault checks the page (vault-exec): a refusal comes back as "did not type", with a way forward
	t.vault.pageHost = 'example.com.evil.net';
	assert.match(out(await t.tools.vault_type.handler({ name: NAME, which: 'pending', click: [220, 370] }, meta('t4'))), /did not type it: the page in front is example\.com\.evil\.net, not example\.com/);
	delete t.vault.pageHost;
	await t.tools.vault_type.handler({ name: NAME, which: 'pending', click: [220, 440] }, meta('t5'));
	assert.equal(t.vault.typed.length, 2, 'the refused call typed nothing');
	assert.deepEqual(t.vault.clicks, [[220, 370], [220, 440]], 'build passes the field position to the vault');
	// no position: refused before the vault is asked (hook and tool)
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_type', { name: NAME, which: 'pending' }, 't6'))), 'deny');
	assert.match(out(await t.tools.vault_type.handler({ name: NAME, which: 'pending' }, meta('t6'))), /needs click/);
	// a subagent may not type the pending one or report
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_type', { name: NAME, which: 'pending', click: [1, 2] }, 't6b', { agent_id: 'sub' }))), 'deny');
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_report', { name: NAME, outcome: 'accepted' }, 't6c', { agent_id: 'sub' }))), 'deny');
	assert.equal(await vaultHook(t.live, hookIn('vault_report', { name: NAME, outcome: 'accepted' }, 't6d')), null);
	// never run or file
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_run', { name: NAME, command: 'echo $P', inject: { how: 'env', var: 'P' } }, 't7'))), 'deny');
	// report accepted: the new one is current and types as the current password
	assert.match(out(await t.tools.vault_report.handler({ name: NAME, outcome: 'accepted' })), /current.*Log out and back in/);
	await t.tools.vault_type.handler({ name: NAME, click: [220, 300] }, meta('t9'));
	assert.equal(t.vault.typed.at(-1), pending);
	assert.match(out(await t.tools.vault_report.handler({ name: NAME, outcome: 'login_ok' })), /verified: ok/);
	// nothing build saw carries the value
	for (const q of t.vault.seen) assert.ok(!JSON.stringify(q).includes(pending));
	assert.ok(!JSON.stringify([...t.live.dangerReasons.values()]).includes(pending));
	await t.done();
});

test('generate: refusals (subagent, scheduled run, existing password without replace, bad site)', async () => {
	const t = await setup();
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_generate', { site: 'example.com', username: 'ben' }, 'a1', { agent_id: 'sub-1' }))), 'deny');
	assert.equal(decision(await vaultHook(t.live, hookIn('vault_generate', { site: '10.50.0.1' }, 'a2'))), 'deny');
	t.vault.put('sites/example.com/ben', 'old-password-1', { kind: 'password', source: 'bitwarden', item: 'i1' });
	const h = await vaultHook(t.live, hookIn('vault_generate', { site: 'example.com', username: 'ben' }, 'a3'));
	assert.equal(decision(h), 'deny'); assert.match(h.hookSpecificOutput.permissionDecisionReason, /replace/);
	const r = await vaultHook(t.live, hookIn('vault_generate', { site: 'example.com', username: 'ben', replace: true }, 'a4'));
	assert.equal(decision(r), 'ask'); assert.match(r.hookSpecificOutput.permissionDecisionReason, /REPLACES the current password/);
	await t.done();
	const j = await setup({ origin: 'job' });
	assert.equal(decision(await vaultHook(j.live, hookIn('vault_generate', { site: 'example.com' }, 'b1'))), 'deny');
	await j.done();
});

test('generate: stage 2 marks the card and remembers the request for approve-options', async () => {
	const t = await setup();
	t.vault.stage2.use = true;
	await vaultHook(t.live, hookIn('vault_generate', { site: 'example.com', username: 'ben' }, 's1'));
	assert.equal(t.live.dangerReasons.get('s1').stage2, true);
	assert.deepEqual(t.live.vaultReqs.get('s1'), { name: 'sites/example.com/ben', mode: 'generate', req: { site: 'example.com', username: 'ben' } });
	await t.done();
});
