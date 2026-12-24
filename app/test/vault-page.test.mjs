// The Vault page's routes (routes/vault-page.mjs) against the fake vault daemon: every route, the refusals (control socket, a request
// made on this machine, bad input, the secrets that open Bitwarden), that a value is never in a response, an error, the vault's audit
// or anything printed, and that put hands the value to the vault in exactly one request. No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeVault } from './lib/fake-vault.mjs';
import { setVaultSocket } from '../lib/vault.mjs';
import { Routes } from '../lib/http.mjs';
import { vaultPageRoutes } from '../routes/vault-page.mjs';

const VALUE = 'sk-page-Qx7VALUEmustnotleak'; // secret-scan:fake
const CHAT = 'aaaaaaaa-1111-4222-8333-444444444444';
async function setup() {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vault-page-')));
	const sock = path.join(root, 'v.sock');
	const vault = await startFakeVault(sock);
	setVaultSocket(sock);
	const store = { data: { sessions: { [CHAT]: { title: 'Deploy chat' } } }, session: (id) => ({ [CHAT]: { title: 'Deploy chat' } })[id] };
	const table = new Routes(vaultPageRoutes({ chat: { views: new Map() }, store }));
	const logs = [];
	const orig = [console.log, console.warn, console.error];
	for (const k of ['log', 'warn', 'error']) console[k] = (...a) => logs.push(a.join(' '));
	const call = async (method, p, b, { who = {}, peer = '10.50.1.1' } = {}) => {
		const url = new URL(p, 'http://x'), seg = url.pathname.split('/').filter(Boolean);
		const req = Object.assign(Readable.from(b === undefined ? [] : [Buffer.from(JSON.stringify(b))]), { headers: { 'content-type': 'application/json' }, socket: { remoteAddress: peer }, method });
		let status = 0, text = '';
		const res = { req, writeHead: (s) => { status = s; }, end: (t) => { text = String(t); } };
		const hit = table.find(method, seg);
		if (!hit) return { status: 404, data: {}, text: '' };
		try { await table.run(hit, { req, res, who, url, p: url.pathname, M: method, seg }); } catch (e) { status = e.status || 500; text = JSON.stringify({ error: e.message }); }
		return { status, data: text ? JSON.parse(text) : {}, text };
	};
	return { vault, call, logs, done: async () => { for (const [i, k] of ['log', 'warn', 'error'].entries()) console[k] = orig[i]; setVaultSocket(null); await vault.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('GET /api/vault: status, secrets, grants with chat titles, audit filters, unavailable vault', async () => {
	const u = await setup();
	u.vault.put('openai/api_key', VALUE, { label: 'OpenAI', kind: 'api-key' });
	u.vault.put('gh/token', 'x', { label: 'GH', kind: 'token', source: 'bitwarden', item: 'item-1', field: 'totp' });
	u.vault.grants.push({ chat: 'aaaaaaaa', title: 'Deploy chat', name: 'openai/api_key', until: Date.now() + 36e5, by: 'approval', at: Date.now() });
	u.vault.audit.unshift({ at: Date.now(), op: 'use', name: 'gh/token', chat: 'bbbbbbbb', identity: 'chat:bbbbbbbb' }, { at: Date.now() - 5, op: 'use', name: 'openai/api_key', chat: 'aaaaaaaa', identity: 'chat:aaaaaaaa' });
	let r = await u.call('GET', '/api/vault');
	assert.equal(r.status, 200); assert.equal(r.data.available, true);
	assert.equal(r.data.bw.status, 'unlocked'); assert.equal(r.data.bw.ready, true);
	assert.deepEqual(r.data.secrets.map((s) => s.name).sort(), ['gh/token', 'openai/api_key']);
	assert.equal(r.data.secrets.find((s) => s.name === 'gh/token').source, 'bitwarden');
	assert.equal(r.data.grants.length, 1);
	assert.deepEqual(r.data.chats.aaaaaaaa, { id: CHAT, title: 'Deploy chat' });
	assert.ok(!r.text.includes(VALUE)); assert.ok(!r.data.secrets.some((s) => 'value' in s));
	assert.equal(r.data.audit.length, 2);
	const a = u.vault.seen.find((x) => x.op === 'audit'); assert.equal(a.limit, 300);
	r = await u.call('GET', '/api/vault?name=gh/token');
	assert.deepEqual(r.data.audit.map((x) => x.name), ['gh/token']);
	r = await u.call('GET', `/api/vault?chat=${CHAT}`);
	assert.deepEqual(r.data.audit.map((x) => x.chat), ['aaaaaaaa']);
	assert.equal((await u.call('GET', '/api/vault?name=Bad%20Name')).status, 400);
	assert.equal((await u.call('GET', '/api/vault?chat=zz')).status, 400);
	// an older daemon without the Bitwarden ops: the page still loads, with a status line
	await u.vault.close();
	r = await u.call('GET', '/api/vault');
	assert.equal(r.status, 200); assert.equal(r.data.available, false); assert.match(r.data.error, /not running on this machine/); assert.deepEqual(r.data.secrets, []);
	assert.equal((await u.call('POST', '/api/vault/revoke', { chat: CHAT })).status, 503);
	await u.done();
});

test('meta, delete, revoke, bw-search, link, migrate', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { label: 'OpenAI', kind: 'api-key' });
	t.vault.put('bitwarden/master-password', 'mp', { label: 'Bitwarden master', kind: 'password' });
	t.vault.grants.push({ chat: 'aaaaaaaa', title: 'Deploy chat', name: 'openai/api_key', until: Date.now() + 36e5, by: 'x', at: Date.now() }, { chat: 'aaaaaaaa', title: '', name: 'gh/token', until: Date.now() + 36e5, by: 'x', at: Date.now() });
	let r = await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', policy: 'deny-agents', sensitivity: 'high', file_ok: true, grant_hours: 4, label: 'OpenAI key', kind: 'token' });
	assert.equal(r.status, 200); assert.equal(r.data.secret.policy, 'deny-agents'); assert.equal(r.data.secret.grant_hours, 4); assert.equal(r.data.secret.label, 'OpenAI key'); assert.equal(r.data.secret.file_ok, true);
	const m = t.vault.seen.findLast((x) => x.op === 'meta'); assert.deepEqual(Object.keys(m).sort(), ['file_ok', 'grant_hours', 'kind', 'label', 'name', 'op', 'policy', 'sensitivity']);
	for (const bad of [{ policy: 'sure' }, { sensitivity: 'x' }, { file_ok: 'yes' }, { grant_hours: 0 }, { grant_hours: 169 }, { grant_hours: 1.5 }, { kind: 'nope' }, { label: 'a\nb' }, {}]) assert.equal((await t.call('POST', '/api/vault/meta', { name: 'openai/api_key', ...bad })).status, 400, JSON.stringify(bad));
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'Bad Name', policy: 'allow' })).status, 400);
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'nope/x', policy: 'allow' })).status, 404);
	// the secrets that open Bitwarden: only the label
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'bitwarden/master-password', policy: 'allow' })).status, 409);
	assert.equal((await t.call('POST', '/api/vault/meta', { name: 'bitwarden/master-password', label: 'Master' })).status, 200);
	assert.equal((await t.call('POST', '/api/vault/delete', { name: 'bitwarden/master-password' })).status, 409);
	assert.equal((await t.call('POST', '/api/vault/migrate', { name: 'bitwarden/master-password' })).status, 409);
	assert.equal((await t.call('POST', '/api/vault/link', { name: 'bitwarden/x', item: 'item-1' })).status, 409);
	// revoke by full or short chat id, one secret or all
	r = await t.call('POST', '/api/vault/revoke', { chat: CHAT, name: 'openai/api_key' });
	assert.deepEqual(r.data, { ok: true, revoked: 1 }); assert.equal(t.vault.seen.findLast((x) => x.op === 'revoke').chat, 'aaaaaaaa');
	assert.equal((await t.call('POST', '/api/vault/revoke', { chat: 'aaaaaaaa' })).data.revoked, 1);
	assert.equal((await t.call('POST', '/api/vault/revoke', { chat: 'nope!' })).status, 400);
	assert.equal((await t.call('POST', '/api/vault/revoke', {})).status, 400);
	// search
	r = await t.call('GET', '/api/vault/bw-search?q=git');
	assert.equal(r.status, 200); assert.equal(r.data.items.length, 1); assert.deepEqual(r.data.items[0].has, ['password', 'totp', 'field:deploy key']); assert.equal(r.data.items[0].username, 'ben');
	assert.equal((await t.call('GET', '/api/vault/bw-search?q=')).status, 400);
	assert.equal((await t.call('GET', `/api/vault/bw-search?q=${'x'.repeat(101)}`)).status, 400);
	// link
	r = await t.call('POST', '/api/vault/link', { name: 'github/token', item: 'item-1', field: 'totp', label: 'GitHub', kind: 'token', policy: 'ask-each-use' });
	assert.equal(r.status, 200);
	const l = t.vault.seen.findLast((x) => x.op === 'link'); assert.deepEqual({ ...l }, { op: 'link', name: 'github/token', item: 'item-1', field: 'totp', label: 'GitHub', kind: 'token', policy: 'ask-each-use' });
	for (const bad of [{ item: 'a b' }, { item: 'item-1', field: 'bogus' }, { item: 'item-1', policy: 'x' }, { item: 'item-1', kind: 'x' }, {}]) assert.equal((await t.call('POST', '/api/vault/link', { name: 'a/b', ...bad })).status, 400, JSON.stringify(bad));
	assert.equal((await t.call('POST', '/api/vault/link', { name: 'a/b', item: 'item-9' })).status, 404);
	assert.equal((await t.call('POST', '/api/vault/link', { name: 'github/token', item: 'item-2' })).status, 409);
	// migrate
	assert.equal((await t.call('POST', '/api/vault/migrate', { name: 'openai/api_key' })).status, 200);
	assert.equal((await t.call('POST', '/api/vault/migrate', { name: 'openai/api_key' })).status, 400);
	// delete: a local secret is removed; a linked one is only unlinked, and the answer says so
	t.vault.put('local/x', 'v', {});
	assert.deepEqual((await t.call('POST', '/api/vault/delete', { name: 'local/x' })).data, { ok: true, unlinked: false });
	assert.deepEqual((await t.call('POST', '/api/vault/delete', { name: 'github/token' })).data, { ok: true, unlinked: true });
	assert.equal((await t.call('POST', '/api/vault/delete', { name: 'github/token' })).status, 404);
	await t.done();
});

test('generated website passwords: settle a pending one (report) and roll back, only for sites/ names; signed once stage 2 admin is on', async () => {
	const t = await setup();
	t.vault.put('sites/example.com/ben', 'old-pass-123456', { kind: 'password', source: 'bitwarden', item: 'i1' });
	const s = t.vault.secrets.get('sites/example.com/ben'); Object.assign(s, { site: 'example.com', pending: { chat: 'aaaaaaaa', attempt: 1 }, pendingValue: 'new-pass-abcdef' });
	for (const bad of [{ name: 'openai/api_key', outcome: 'accepted' }, { name: 'sites/example.com/ben', outcome: 'login_ok' }, { name: 'sites/example.com/ben' }]) assert.equal((await t.call('POST', '/api/vault/report', bad)).status, 400, JSON.stringify(bad));
	let r = await t.call('POST', '/api/vault/report', { name: 'sites/example.com/ben', outcome: 'accepted' });
	assert.equal(r.status, 200, r.text); assert.equal(r.data.state, 'current');
	const sent = t.vault.seen.findLast((x) => x.op === 'report'); assert.equal(sent.for, undefined, 'as build itself (Ben), not for a chat'); assert.match(sent.reason, /Vault page/);
	assert.equal((await t.call('POST', '/api/vault/rollback', { name: 'openai/api_key' })).status, 400);
	r = await t.call('POST', '/api/vault/rollback', { name: 'sites/example.com/ben' });
	assert.equal(r.status, 200, r.text); assert.equal(s.value, 'old-pass-123456');
	assert.ok(!r.text.includes('old-pass') && !r.text.includes('new-pass'));
	// stage 2 admin on: both need Face ID; the options route offers a challenge for them
	t.vault.stage2.admin = true;
	assert.equal((await t.call('POST', '/api/vault/rollback', { name: 'sites/example.com/ben' })).status, 401);
	assert.equal((await t.call('POST', '/api/vault/options', { action: 'rollback', name: 'sites/example.com/ben' })).data.stage2, true);
	assert.equal((await t.call('POST', '/api/vault/options', { action: 'report', name: 'sites/example.com/ben', outcome: 'rejected' })).data.stage2, true);
	// refused from this machine like every other vault route
	assert.equal((await t.call('POST', '/api/vault/report', { name: 'sites/example.com/ben', outcome: 'rejected' }, { peer: '127.0.0.1' })).status, 403);
	await t.done();
});

test('put: the value goes to the vault once and is nowhere else; refusals', async () => {
	const t = await setup();
	let r = await t.call('POST', '/api/vault/put', { name: 'stripe/key', value: `  ${VALUE}\n`, label: 'Stripe key', kind: 'api-key' });
	assert.equal(r.status, 200); assert.deepEqual(r.data, { ok: true, name: 'stripe/key', replaced: false });
	const p = t.vault.seen.filter((x) => x.op === 'put'); assert.equal(p.length, 1); assert.equal(p[0].value, VALUE); assert.equal(p[0].label, 'Stripe key'); assert.equal(p[0].kind, 'api-key'); assert.equal(p[0].store, undefined);
	assert.equal(t.vault.secrets.get('stripe/key').source, 'bitwarden'); // the vault's default
	// exists without replace: 409, with replace: ok
	r = await t.call('POST', '/api/vault/put', { name: 'stripe/key', value: VALUE });
	assert.equal(r.status, 409);
	r = await t.call('POST', '/api/vault/put', { name: 'stripe/key', value: VALUE, replace: true });
	assert.deepEqual(r.data, { ok: true, name: 'stripe/key', replaced: true });
	// a bootstrap name is forced local
	await t.call('POST', '/api/vault/put', { name: 'bitwarden/api-client-id', value: VALUE, kind: 'token' });
	assert.equal(t.vault.seen.findLast((x) => x.op === 'put').store, 'local');
	// bad input never echoes the value
	for (const b of [{ name: 'Bad', value: VALUE }, { name: 'a/b', value: 5 }, { name: 'a/b' }, { name: 'a/b', value: '   ' }, { name: 'a/b', value: `${VALUE}\nsecond line` }, { name: 'a/b', value: VALUE, kind: 'nope' }, { name: 'a/b', value: VALUE + '\0' }, { name: 'a/b', value: VALUE, label: 'x\ny' }]) {
		const x = await t.call('POST', '/api/vault/put', b);
		assert.equal(x.status, 400, JSON.stringify(b).replace(VALUE, '[v]')); assert.ok(!x.text.includes(VALUE));
	}
	assert.equal((await t.call('POST', '/api/vault/put', { name: 'a/b', value: 'x'.repeat(70_000) })).status, 413);
	// multi-line is for private keys only
	assert.equal((await t.call('POST', '/api/vault/put', { name: 'k/pem', value: '-----BEGIN-----\nabc\n-----END-----\n', kind: 'private-key' })).status, 200);
	// the value is in no audit row, no response seen so far, no log line, and the vault's list never has it
	assert.ok(!JSON.stringify(t.vault.audit).includes(VALUE));
	assert.ok(!(await t.call('GET', '/api/vault')).text.includes(VALUE));
	assert.ok(!t.logs.join('\n').includes(VALUE));
	await t.done();
});

test('refused on the control socket and for any request made on this machine, every route', async () => {
	const t = await setup();
	t.vault.put('openai/api_key', VALUE, { kind: 'api-key' });
	const all = [['GET', '/api/vault'], ['POST', '/api/vault/meta', { name: 'openai/api_key', policy: 'allow' }], ['POST', '/api/vault/delete', { name: 'openai/api_key' }], ['POST', '/api/vault/revoke', { chat: CHAT }],
		['GET', '/api/vault/bw-search?q=git'], ['POST', '/api/vault/link', { name: 'a/b', item: 'item-1' }], ['POST', '/api/vault/migrate', { name: 'openai/api_key' }], ['POST', '/api/vault/put', { name: 'a/b', value: VALUE }]];
	const before = t.vault.seen.length;
	for (const [M, p, b] of all) {
		assert.equal((await t.call(M, p, b, { who: { ctl: true } })).status, 403, `${M} ${p} ctl`);
		assert.equal((await t.call(M, p, b, { who: { local: true } })).status, 403, `${M} ${p} local`);
		for (const peer of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) assert.equal((await t.call(M, p, b, { who: { local: false }, peer })).status, 403, `${M} ${p} ${peer}`); // judged on the socket peer, whatever X-Forwarded-For said
	}
	assert.equal(t.vault.seen.length, before, 'a refused request never reached the vault');
	assert.ok(t.vault.secrets.get('openai/api_key').policy !== 'allow');
	assert.equal(t.vault.secrets.has('a/b'), false);
	// the table itself also refuses the control socket before a handler runs
	for (const [M, p] of all) { const hit = new Routes(vaultPageRoutes({})).find(M, p.split('?')[0].split('/').filter(Boolean)); assert.equal(hit.row.flags.ctl, 'never', `${M} ${p}`); }
	await t.done();
});
