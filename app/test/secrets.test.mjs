// Secret forms (lib/secrets.mjs + ChatManager.openSecret/saveSecret/cancelSecret): where a secret may go, how it is written,
// and that the value never lands anywhere but the file: not in meta (the store file), events, the tool result or what Claude
// is told. A stand-in view and process; no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, statSync, symlinkSync, readdirSync, realpathSync, utimesSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkTarget, secretBody, writeSecret, requestSecret, secretSite, SECRET_NOTE, SECRET_POSTED, looksLikeCard, isCardNumber, sweepRam, shredDir, setRamRoot } from '../lib/secrets.mjs';
import { ChatManager, secretHook } from '../lib/chat.mjs';
import { Store } from '../lib/store.mjs';

const VALUE = 'sk-test-Zq81xVALUEnot4chat'; // secret-scan:fake
const mode = (p) => statSync(p).mode & 0o777;

function box() {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'secrets-')));
	const home = path.join(root, 'home'), proj = path.join(root, 'work'), data = path.join(home, '.local', 'state', 'build');
	for (const d of [home, proj, data, path.join(home, '.ssh'), path.join(home, '.config')]) mkdirSync(d, { recursive: true });
	return { root, home, proj, data, roots: [home, proj], done: () => rmSync(root, { recursive: true, force: true }) };
}

test('checkTarget: allowed places, ~ and relative paths', async () => {
	const b = box();
	const o = { cwd: b.proj, dataDir: b.data, roots: b.roots, home: b.home };
	assert.deepEqual(await checkTarget('~/.config/openai/api_key', o), { path: path.join(b.home, '.config/openai/api_key'), exists: false, size: 0 });
	assert.equal((await checkTarget('keys/token', o)).path, path.join(b.proj, 'keys/token'));
	writeFileSync(path.join(b.proj, 'old'), 'x');
	assert.deepEqual(await checkTarget(path.join(b.proj, 'old'), o), { path: path.join(b.proj, 'old'), exists: true, size: 1 });
	b.done();
});

test('checkTarget: refused places', async () => {
	const b = box();
	const o = { cwd: b.proj, dataDir: b.data, roots: b.roots, home: b.home };
	const no = async (p, re) => assert.rejects(checkTarget(p, o), re, p);
	await no('', /required/);
	await no('~/', /file name/);
	await no('~/token', /straight in the home folder/);
	await no('~/.bashrc', /straight in the home folder/);
	await no('~/.ssh/authorized_keys', /may not write/);
	await no(path.join(b.data, 'auth.json'), /may not write/);
	await no('~/.claude/.credentials.json', /may not write/);
	await no(path.join(b.proj, 'x/.credentials.json'), /login file/);
	await no('/etc/token', /outside/);
	await no('~/.claude/settings.json', /may not write/);
	mkdirSync(path.join(b.home, '.claude-work'));
	await no('~/.claude-work/x/token', /may not write/);
	await no('~/.local/bin/tool', /may not write/);
	await no('~/.config/systemd/user/x.service', /may not write/);
	const was = process.env.PROJECTS_DIR; process.env.PROJECTS_DIR = b.proj;
	try { await no('pages/site/key', /may not write/); await no(path.join(b.proj, 'artifacts/key'), /may not write/); } finally { if (was === undefined) delete process.env.PROJECTS_DIR; else process.env.PROJECTS_DIR = was; }
	await no(path.join(b.root, 'elsewhere/token'), /outside/);
	await no('a\nb', /line breaks/);
	// a symlinked folder that leads out of the allowed places is judged where it leads
	symlinkSync(path.join(b.root), path.join(b.proj, 'out'));
	await no('out/token', /outside/);
	// a symlink as the file itself is never followed or replaced
	writeFileSync(path.join(b.proj, 'real'), 'x');
	symlinkSync(path.join(b.proj, 'real'), path.join(b.proj, 'link'));
	await no('link', /symbolic link/);
	mkdirSync(path.join(b.proj, 'adir'));
	await no('adir', /folder/);
	b.done();
});

test('secretBody: one line trimmed, several lines LF + one newline, errors never quote the value', () => {
	assert.equal(secretBody(`  ${VALUE}\n`), VALUE);
	assert.equal(secretBody('-----BEGIN-----\r\nabc\r\n-----END-----\r\n\r\n', { multiline: true }), '-----BEGIN-----\nabc\n-----END-----\n');
	for (const [v, o] of [[`${VALUE}\n${VALUE}`, {}], ['   ', {}], ['', { multiline: true }], [`${VALUE}\0`, {}], [VALUE.repeat(4000), {}]]) {
		let err; try { secretBody(v, o); } catch (e) { err = e; }
		assert.ok(err, 'refused'); assert.ok(!err.message.includes(VALUE.slice(0, 10)), 'message does not quote it');
	}
	assert.throws(() => secretBody(42), /text/);
});

test('writeSecret: mode 600, folders 700, no temp files left, no clobber unless replace', async () => {
	const b = box();
	const f = path.join(b.home, '.config/svc/deep/key');
	assert.deepEqual(await writeSecret(f, VALUE), { path: f, replaced: false });
	assert.equal(readFileSync(f, 'utf8'), VALUE);
	assert.equal(mode(f), 0o600);
	assert.equal(mode(path.dirname(f)), 0o700);
	assert.equal(mode(path.join(b.home, '.config/svc')), 0o700);
	await assert.rejects(writeSecret(f, 'other'), (e) => e.status === 409);
	assert.equal(readFileSync(f, 'utf8'), VALUE);
	// a temp file a killed write left behind for this name is swept on the next write; others are left alone
	const g = path.join(b.proj, 'tok');
	const old = new Date(Date.now() - 120_000);
	for (const n of ['.tok.0123456789ab.secret-tmp', '.other.0123456789ab.secret-tmp']) { writeFileSync(path.join(b.proj, n), 'half-written'); utimesSync(path.join(b.proj, n), old, old); }
	writeFileSync(path.join(b.proj, '.tok.ba9876543210.secret-tmp'), 'another save, right now');
	await writeSecret(g, 'v');
	assert.deepEqual(readdirSync(b.proj).filter((n) => n.endsWith('.secret-tmp')).sort(), ['.other.0123456789ab.secret-tmp', '.tok.ba9876543210.secret-tmp']);
	b.done();
});

test('writeSecret: replace swaps the file in and keeps mode 600; a symlink target is never written through', async () => {
	const b = box();
	const old = path.join(b.proj, 'old');
	writeFileSync(old, 'old', { mode: 0o644 });
	assert.deepEqual(await writeSecret(old, 'new', { replace: true }), { path: old, replaced: true });
	assert.equal(readFileSync(old, 'utf8'), 'new'); assert.equal(mode(old), 0o600);
	writeFileSync(path.join(b.proj, 'victim'), 'keep');
	symlinkSync(path.join(b.proj, 'victim'), path.join(b.proj, 'ln'));
	await assert.rejects(writeSecret(path.join(b.proj, 'ln'), 'x', { replace: true }), (e) => e.status === 409);
	assert.equal(readFileSync(path.join(b.proj, 'victim'), 'utf8'), 'keep');
	assert.deepEqual(readdirSync(b.proj).filter((n) => n.includes('secret-tmp')), []);
	b.done();
});

// the whole path through ChatManager: the tool posts a card, Ben saves, Claude is told where (never what)
function setup() {
	const b = box();
	process.env.SECRET_ROOTS = b.roots.join(':');
	setRamRoot(path.join(b.root, 'ram')); // a form that looks like a card is RAM-only: keep it out of the real $XDG_RUNTIME_DIR/build-secrets
	const store = new Store(path.join(b.data, 'sessions.json'));
	const mgr = new ChatManager({ store, dataDir: b.data });
	const events = [], told = [];
	const v = { id: 'aaaaaaaa-1111-4222-8333-444444444444', cwd: b.proj, queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit(e) { events.push(e); } };
	mgr.views.set(v.id, v);
	mgr.tellClaude = async (_v, text) => { told.push(text); };
	const live = { view: v, mgr, secretCalls: new Map() };
	return { b, store, mgr, v, live, events, told, done: () => { delete process.env.SECRET_ROOTS; setRamRoot(null); clearTimeout(store.timer); store.timer = null; b.done(); } };
}
const out = (r) => r.content.map((c) => c.text).join('\n');

test('request → card → save: the file has the value; meta, store file, events, tool result and the note do not', async () => {
	const t = setup();
	const r = await requestSecret(t.live, { path: path.join(t.b.home, '.config/../.config/openai/api_key'), label: 'OpenAI API key', note: 'platform.openai.com → API keys' }, { _meta: { 'claudecode/toolUseId': 'toolu_01' } });
	assert.ok(!r.isError, out(r)); assert.ok(out(r).startsWith(SECRET_POSTED));
	const target = path.join(t.b.home, '.config/openai/api_key');
	const card = t.events.find((e) => e.t === 'secret');
	assert.deepEqual(card, { t: 'secret', reqId: 'toolu_01', label: 'OpenAI API key', note: 'platform.openai.com → API keys', path: target, multiline: false, replace: false, state: 'open' });
	assert.equal(t.mgr.openSecrets(t.v.id), 1); assert.equal(t.mgr.openAsks(t.v.id), 1);
	const res = await t.mgr.saveSecret(t.v, 'toolu_01', `${VALUE}\n`);
	assert.deepEqual(res, { path: target, replaced: false });
	assert.equal(readFileSync(target, 'utf8'), VALUE); assert.equal(mode(target), 0o600);
	assert.equal(t.mgr.openSecrets(t.v.id), 0); assert.equal(t.mgr.openAsks(t.v.id), 0);
	assert.equal(t.told.length, 1); assert.match(t.told[0], SECRET_NOTE); assert.ok(t.told[0].includes(target));
	t.store.flush();
	const everything = JSON.stringify([t.events, t.told, out(r), t.store.data]) + readFileSync(path.join(t.b.data, 'sessions.json'), 'utf8');
	assert.ok(!everything.includes(VALUE.slice(0, 12)), 'the value is nowhere but the file');
	// saved once: a second save is refused, and Read of the file is refused by the hook's check
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_01', 'again'), (e) => e.status === 410);
	assert.equal(await t.mgr.isSecretFile(target, '/'), true);
	assert.equal(await t.mgr.isSecretFile('../home/.config/openai/api_key', t.b.proj), true); // relative, judged from the chat's folder
	assert.equal(await t.mgr.isSecretFile(path.join(t.b.proj, 'other'), '/'), false);
	// the hook (Live.dangerHook): Read of it is denied in any form of the path; other files and other tools pass
	const live = { secretCalls: new Map(), mgr: t.mgr, view: t.v };
	const deny = await secretHook(live, { tool_name: 'Read', tool_input: { file_path: '../home/.config/openai/api_key' } });
	assert.equal(deny?.hookSpecificOutput?.permissionDecision, 'deny');
	assert.equal(await secretHook(live, { tool_name: 'Read', tool_input: { file_path: path.join(t.b.proj, 'notes.md') } }), null);
	assert.equal(await secretHook(live, { tool_name: 'Bash', tool_input: { command: `wc -c ${target}` } }), null);
	assert.equal(await secretHook(live, { tool_name: 'mcp__build__request_secret', tool_use_id: 'toolu_x', agent_id: 'a1', tool_input: {} }), null);
	assert.deepEqual(live.secretCalls.get('toolu_x'), { agent: 'a1' });
	assert.equal((await secretHook(live, { tool_name: 'Grep', tool_input: { pattern: 'sk', path: target } }))?.hookSpecificOutput?.permissionDecision, 'deny');
	assert.equal(await secretHook(live, { tool_name: 'Grep', tool_input: { pattern: 'sk', path: t.b.proj } }), null);
	// the list of saved files outlives the form (trimmed from meta, chat deleted) and a restart
	t.store.flush();
	const again = new ChatManager({ store: new Store(path.join(t.b.data, 'sessions.json')), dataDir: t.b.data });
	delete again.store.data.sessions[t.v.id];
	assert.equal(await again.isSecretFile(target, '/'), true);
	t.done();
});

test('an existing file needs replace: true; a cancelled form tells Claude nothing was saved', async () => {
	const t = setup();
	writeFileSync(path.join(t.b.proj, 'tok'), 'old');
	const r = await requestSecret(t.live, { path: 'tok', label: 'Token' }, { _meta: { 'claudecode/toolUseId': 'toolu_02' } });
	assert.equal(r.isError, true); assert.match(out(r), /replace: true/); assert.equal(t.events.length, 0);
	const r2 = await requestSecret(t.live, { path: 'tok', label: 'Token', replace: true }, { _meta: { 'claudecode/toolUseId': 'toolu_03' } });
	assert.ok(!r2.isError); assert.equal(t.events.at(-1).replace, true);
	assert.equal(await t.mgr.cancelSecret(t.v, 'toolu_03'), true);
	assert.equal(await t.mgr.cancelSecret(t.v, 'toolu_03'), false);
	assert.equal(readFileSync(path.join(t.b.proj, 'tok'), 'utf8'), 'old');
	assert.match(t.told.at(-1), /^Ben cancelled the secret form \[toolu_03\]/);
	assert.equal(t.events.at(-1).secret, 'cancelled');
	t.done();
});

test('a subagent\'s call waits for Ben, and then the tool result says it, not a message', async () => {
	const t = setup();
	t.live.secretCalls.set('toolu_04', { agent: 'agent-1' });
	const p = requestSecret(t.live, { path: 'k/pem', label: 'Deploy key', multiline: true }, { _meta: { 'claudecode/toolUseId': 'toolu_04' } });
	for (let i = 0; i < 200 && !t.events.length; i++) await new Promise((r) => setTimeout(r, 5)); // the card is up once the path is checked
	assert.equal(t.events.at(-1).multiline, true);
	await t.mgr.saveSecret(t.v, 'toolu_04', '-----BEGIN-----\r\nx\r\n-----END-----');
	const r = await p;
	assert.match(out(r), /^Ben saved the secret \[toolu_04\]/);
	assert.equal(t.told.length, 0, 'no second message');
	assert.equal(readFileSync(path.join(t.b.proj, 'k/pem'), 'utf8'), '-----BEGIN-----\nx\n-----END-----\n');
	// a wait that runs out leaves the form open and says so
	const r2 = await requestSecret(t.live, { path: 'k/other', label: 'Other', wait_s: 0.05 }, { _meta: { 'claudecode/toolUseId': 'toolu_05' } });
	assert.match(out(r2), /still waiting/); assert.equal(t.mgr.openSecrets(t.v.id), 1);
	t.done();
});

test('passwords: the card says Apple Passwords and the site; one line only; saved like any form', async () => {
	const t = setup();
	assert.equal(secretSite('https://user@github.com/login?x=1'), 'github.com');
	assert.equal(secretSite('  Example.org  '), 'Example.org');
	const bad = await requestSecret(t.live, { path: 'pw0', label: 'GitHub password', passwords: true, multiline: true }, { _meta: { 'claudecode/toolUseId': 'toolu_p0' } });
	assert.equal(bad.isError, true); assert.match(out(bad), /one line/); assert.equal(t.events.length, 0);
	const r = await requestSecret(t.live, { path: 'pw', label: 'GitHub password', passwords: true, site: 'https://github.com/login' }, { _meta: { 'claudecode/toolUseId': 'toolu_p1' } });
	assert.ok(!r.isError, out(r)); assert.match(out(r), /Apple Passwords \(github\.com\)/);
	assert.deepEqual(t.events.at(-1), { t: 'secret', reqId: 'toolu_p1', label: 'GitHub password', note: '', path: path.join(t.b.proj, 'pw'), multiline: false, replace: false, passwords: true, site: 'github.com', state: 'open' });
	// site without passwords is ignored; a plain form's event is unchanged (no passwords/site keys)
	await requestSecret(t.live, { path: 'pw2', label: 'Token', site: 'x.com' }, { _meta: { 'claudecode/toolUseId': 'toolu_p2' } });
	assert.equal('passwords' in t.events.at(-1), false); assert.equal('site' in t.events.at(-1), false);
	await t.mgr.saveSecret(t.v, 'toolu_p1', VALUE);
	assert.equal(readFileSync(path.join(t.b.proj, 'pw'), 'utf8'), VALUE);
	t.store.flush();
	assert.ok(!(JSON.stringify([t.events, t.told]) + readFileSync(path.join(t.b.data, 'sessions.json'), 'utf8')).includes(VALUE.slice(0, 12)));
	t.done();
});

test('at most 5 open forms a chat; a form being saved cannot be cancelled', async () => {
	const t = setup();
	for (let i = 0; i < 5; i++) assert.ok(!(await requestSecret(t.live, { path: `k${i}`, label: 'K' }, { _meta: { 'claudecode/toolUseId': `toolu_c${i}` } })).isError);
	const r = await requestSecret(t.live, { path: 'k5', label: 'K' }, { _meta: { 'claudecode/toolUseId': 'toolu_c5' } });
	assert.equal(r.isError, true); assert.match(out(r), /already wait/);
	t.mgr.secretBusy = new Set(['toolu_c0']);
	await assert.rejects(t.mgr.cancelSecret(t.v, 'toolu_c0'), (e) => e.status === 409);
	t.mgr.secretBusy.clear();
	assert.equal(await t.mgr.cancelSecret(t.v, 'toolu_c0'), true);
	t.done();
});

test('saved even when Claude cannot be told: the page hears it and the form stays saved', async () => {
	const t = setup();
	await requestSecret(t.live, { path: 'k', label: 'K' }, { _meta: { 'claudecode/toolUseId': 'toolu_t1' } });
	t.mgr.tellClaude = async () => { throw new Error('no process'); };
	const r = await t.mgr.saveSecret(t.v, 'toolu_t1', VALUE);
	assert.equal(r.path, path.join(t.b.proj, 'k'));
	assert.equal(t.mgr.secretsOf(t.v.id).toolu_t1.state, 'saved');
	assert.ok(t.events.some((e) => e.t === 'note' && /could not be told/.test(e.text) && !e.text.includes(VALUE)));
	t.done();
});

test('isSecretFile follows a symlink to a saved secret (async, timed realpath)', async () => {
	const b = box();
	const mgr = new ChatManager({ store: new Store(path.join(b.data, 'sessions.json')), dataDir: b.data });
	const target = path.join(b.home, '.config', 'k'); writeFileSync(target, 'x'); mgr.secretFileSet().add(target);
	symlinkSync(target, path.join(b.proj, 'link'));
	assert.equal(await mgr.isSecretFile('link', b.proj), true);
	assert.equal(await mgr.isSecretFile('nothing', b.proj), false);
	await new Promise((r) => setTimeout(r, 300)); // the store's debounced save
	b.done();
});

test('isSecretFile with the NAS probe budget full: an unrelated file is allowed, the secret\'s own name is denied', async () => {
	const b = box();
	const mgr = new ChatManager({ store: new Store(path.join(b.data, 'sessions.json')), dataDir: b.data });
	mgr.secretFileSet().add('/srv-test-none/keys/api_key');
	mgr.secretProbe = { active: 99 }; // every slot taken by stalled calls
	assert.equal(await mgr.isSecretFile('/srv-test-none/src/main.mjs', '/'), false, 'ordinary Read is not refused');
	assert.equal(await mgr.isSecretFile('/srv-test-none/keys/api_key', '/'), true, 'the recorded path itself');
	assert.equal(await mgr.isSecretFile('/srv-test-none/elsewhere/api_key', '/'), true, 'could be a link to it: same name');
	await new Promise((r) => setTimeout(r, 300));
	b.done();
});

// one form, several fields (Ben, 2026-12-03: "one form can hold n inputs", e.g. a card's number, expiry and CVC)
const CARD = ['4111111111119876', '12/29', '987'];
test('fields: one card, one save, each value to its own mode-600 file; Claude learns only the paths', async () => {
	const t = setup();
	const fields = [{ label: 'Card number', path: 'card/number' }, { label: 'Expiry', path: 'card/expiry', note: 'MM/YY', placeholder: 'MM/YY' }, { label: 'CVC', path: 'card/cvc', note: 'the 3 digits on the back' }];
	const r = await requestSecret(t.live, { label: 'Card for the checkout', note: 'Visa', fields, ephemeral: false }, { _meta: { 'claudecode/toolUseId': 'toolu_f1' } }); // on disk on purpose: the RAM-only tests are below
	assert.ok(!r.isError, out(r)); assert.ok(out(r).startsWith(SECRET_POSTED)); assert.match(out(r), /3 fields/); assert.ok(out(r).includes(path.join(t.b.proj, 'card/cvc')));
	const cards = t.events.filter((e) => e.t === 'secret');
	assert.equal(cards.length, 1, 'one card');
	assert.deepEqual(cards[0], { t: 'secret', reqId: 'toolu_f1', label: 'Card for the checkout', note: 'Visa', state: 'open', fields: [
		{ label: 'Card number', note: '', placeholder: '', path: path.join(t.b.proj, 'card/number'), multiline: false, replace: false },
		{ label: 'Expiry', note: 'MM/YY', placeholder: 'MM/YY', path: path.join(t.b.proj, 'card/expiry'), multiline: false, replace: false },
		{ label: 'CVC', note: 'the 3 digits on the back', placeholder: '', path: path.join(t.b.proj, 'card/cvc'), multiline: false, replace: false }] });
	assert.equal(t.mgr.openSecrets(t.v.id), 1, 'counts as one form');
	// a missing or empty value refuses the whole save, and writes nothing
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f1', CARD.slice(0, 2)), (e) => e.status === 400 && /one per field/.test(e.message));
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f1', [CARD[0], '  ', CARD[2]]), (e) => e.status === 400 && /^Expiry: Nothing/.test(e.message) && !e.message.includes(CARD[0]));
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f1', CARD[0]), (e) => e.status === 400);
	assert.equal(readdirSync(t.b.proj).includes('card'), false, 'nothing written');
	const res = await t.mgr.saveSecret(t.v, 'toolu_f1', CARD.map((x) => ` ${x}\n`));
	assert.deepEqual(res, { fields: ['number', 'expiry', 'cvc'].map((n) => ({ path: path.join(t.b.proj, 'card', n), replaced: false })) });
	for (const [i, n] of ['number', 'expiry', 'cvc'].entries()) { const p = path.join(t.b.proj, 'card', n); assert.equal(readFileSync(p, 'utf8'), CARD[i]); assert.equal(mode(p), 0o600); assert.equal(await t.mgr.isSecretFile(p, '/'), true); }
	assert.equal(t.mgr.openSecrets(t.v.id), 0);
	assert.equal(t.told.length, 1); assert.match(t.told[0], SECRET_NOTE); assert.match(t.told[0], /3 values/); assert.ok(t.told[0].includes(path.join(t.b.proj, 'card/expiry')));
	assert.deepEqual(t.events.at(-1), { t: 'resolved', reqId: 'toolu_f1', secret: 'saved', fields: res.fields });
	t.store.flush();
	const everything = (JSON.stringify([t.events, t.told, out(r), t.store.data]) + readFileSync(path.join(t.b.data, 'sessions.json'), 'utf8')).replace(/\b\d{13}\b/g, 'TIME'); // a time in ms can hold the three digits of the CVC (17987…: all of 2026-12-31)
	for (const x of CARD) assert.ok(!everything.includes(x), 'no value anywhere but its file');
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f1', CARD), (e) => e.status === 410);
	// the saved-file list rebuilt from meta (a restart) has every field's file
	const again = new ChatManager({ store: new Store(path.join(t.b.data, 'sessions.json')), dataDir: t.b.data });
	again.store.data.secretFiles = [];
	assert.equal(await again.isSecretFile(path.join(t.b.proj, 'card/cvc'), '/'), true);
	t.done();
});

test('fields: refused shapes post nothing; replace per field; cancel and withdraw as for one secret', async () => {
	const t = setup();
	const no = async (args, re) => { const r = await requestSecret(t.live, { label: 'X', ...args }, { _meta: { 'claudecode/toolUseId': `toolu_n${Math.random()}` } }); assert.equal(r.isError, true, out(r)); assert.match(out(r), re); };
	await no({ fields: [] }, /at least one/);
	await no({ fields: Array.from({ length: 11 }, (_, i) => ({ label: `F${i}`, path: `f${i}` })) }, /at most 10/);
	await no({ path: 'a', fields: [{ label: 'A', path: 'b' }] }, /not both/);
	await no({ passwords: true, fields: [{ label: 'A', path: 'b' }] }, /Passwords/);
	await no({ fields: [{ label: 'A', path: 'same' }, { label: 'B', path: './same' }] }, /another field's file/);
	await no({ fields: [{ label: 'A', path: 'ok' }, { label: 'B', path: '/etc/token' }] }, /field 2 \(B\): .*outside/);
	await no({}, /path: .*fields/);
	writeFileSync(path.join(t.b.proj, 'old'), 'old');
	await no({ fields: [{ label: 'A', path: 'old' }] }, /field 1 \(A\).*replace: true/);
	assert.equal(t.events.length, 0, 'no card for any of them');
	const r = await requestSecret(t.live, { label: 'Pair', fields: [{ label: 'Id', path: 'old', replace: true }, { label: 'Key', path: 'pem', multiline: true }] }, { _meta: { 'claudecode/toolUseId': 'toolu_f2' } });
	assert.ok(!r.isError, out(r)); assert.match(out(r), /replaced/);
	assert.deepEqual(t.events.at(-1).fields.map((x) => [x.replace, x.multiline]), [[true, false], [false, true]]);
	await t.mgr.saveSecret(t.v, 'toolu_f2', ['new-id', '-----BEGIN-----\r\nx\r\n-----END-----']);
	assert.equal(readFileSync(path.join(t.b.proj, 'old'), 'utf8'), 'new-id'); assert.equal(readFileSync(path.join(t.b.proj, 'pem'), 'utf8'), '-----BEGIN-----\nx\n-----END-----\n');
	assert.equal(t.events.at(-1).fields[0].replaced, true);
	assert.match(t.told.at(-1), /Id to .*old \(replacing the old file\)/);
	// cancel and withdraw work on a fields form like on any other
	await requestSecret(t.live, { label: 'C', fields: [{ label: 'A', path: 'c1' }, { label: 'B', path: 'c2' }] }, { _meta: { 'claudecode/toolUseId': 'toolu_f3' } });
	assert.equal(await t.mgr.cancelSecret(t.v, 'toolu_f3'), true); assert.match(t.told.at(-1), /^Ben cancelled the secret form \[toolu_f3\]/);
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f3', ['a', 'b']), (e) => e.status === 410);
	assert.deepEqual(readdirSync(t.b.proj).filter((n) => /^c\d$/.test(n)), []);
	t.done();
});

test('fields: a write failing half-way removes the files that save made, keeps the form open, and Claude hears nothing', async () => {
	const t = setup();
	await requestSecret(t.live, { label: 'Two', fields: [{ label: 'A', path: 'w/a' }, { label: 'B', path: 'w/b' }] }, { _meta: { 'claudecode/toolUseId': 'toolu_f4' } });
	mkdirSync(path.join(t.b.proj, 'w')); writeFileSync(path.join(t.b.proj, 'w/b'), 'appeared'); // B's file turns up after the form was posted
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f4', ['va', 'vb']), (e) => e.status === 409 && /^B: /.test(e.message));
	assert.equal(readdirSync(path.join(t.b.proj, 'w')).join(), 'b', 'A was not written (checked before any write)');
	assert.equal(readFileSync(path.join(t.b.proj, 'w/b'), 'utf8'), 'appeared');
	assert.equal(t.mgr.secretsOf(t.v.id).toolu_f4.state, 'open'); assert.equal(t.told.length, 0);
	// the check passes but B's write fails (a read-only folder): A, written first, is removed again
	await requestSecret(t.live, { label: 'Two', fields: [{ label: 'A', path: 'x/a' }, { label: 'B', path: 'ro/b' }] }, { _meta: { 'claudecode/toolUseId': 'toolu_f6' } });
	mkdirSync(path.join(t.b.proj, 'ro'), { mode: 0o500 });
	try {
		await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_f6', ['va', 'vb']), (e) => e.status === 500 && /^B: could not write .*Nothing was saved; the form is still open/.test(e.message) && !e.message.includes('va'));
		assert.deepEqual(readdirSync(path.join(t.b.proj, 'x')), [], 'A removed again, no temp file left');
		assert.equal(t.mgr.secretsOf(t.v.id).toolu_f6.state, 'open'); assert.equal(t.told.length, 0);
	} finally { await import('node:fs').then((m) => m.chmodSync(path.join(t.b.proj, 'ro'), 0o700)); }
	await t.mgr.saveSecret(t.v, 'toolu_f6', ['va', 'vb']); // fixed: the same form saves
	assert.equal(readFileSync(path.join(t.b.proj, 'ro/b'), 'utf8'), 'vb');
	// a subagent's call waiting on a fields form gets the outcome as its tool result
	const told = t.told.length;
	t.live.secretCalls.set('toolu_f5', { agent: 'agent-1' });
	const p = requestSecret(t.live, { label: 'Sub', fields: [{ label: 'A', path: 's/a' }, { label: 'B', path: 's/b' }] }, { _meta: { 'claudecode/toolUseId': 'toolu_f5' } });
	for (let i = 0; i < 200 && !t.events.some((e) => e.reqId === 'toolu_f5'); i++) await new Promise((r) => setTimeout(r, 5));
	await t.mgr.saveSecret(t.v, 'toolu_f5', ['1', '2']);
	assert.match(out(await p), /^Ben saved the secret \[toolu_f5\] \(Sub\): 2 values/); assert.equal(t.told.length, told, 'no second message');
	t.done();
});

// RAM-only forms (Ben, 2026-12-06: card numbers must not sit in files on disk; "RAM file, auto-expire")
const LUHN_CARD = '4242 4242 4242 4242';
test('looksLikeCard and isCardNumber', () => {
	assert.equal(looksLikeCard({ label: 'Card for the checkout' }), true);
	assert.equal(looksLikeCard({ label: 'x', fields: [{ label: 'Number', path: '~/.config/shop/card_cvc' }] }), true);
	assert.equal(looksLikeCard({ label: 'Expiry date' }), true);
	assert.equal(looksLikeCard({ label: 'OpenAI API key', path: '~/.config/openai/api_key' }), false);
	assert.equal(looksLikeCard({ label: 'Discord token', note: 'scorecards app' }), false, 'a word that only contains "card" is not one');
	assert.equal(looksLikeCard({ label: 'CardNumber' }), true); assert.equal(looksLikeCard({ label: 'x', path: 'shop/cc-num' }), true);
	assert.equal(looksLikeCard({ label: 'API token (expires 2027)' }), false); assert.equal(looksLikeCard({ label: 'Message routing key' }), false);
	assert.equal(looksLikeCard({ label: 'Store login', note: 'the card on file is Visa' }), false, 'notes are not looked at');
	assert.equal(looksLikeCard({ label: 'SD card password' }), false); assert.equal(looksLikeCard({ label: 'Trello card token' }), false);
	assert.equal(looksLikeCard({ label: 'Name on card' }), true); assert.equal(looksLikeCard({ label: 'Credit card' }), true);
	assert.equal(isCardNumber(LUHN_CARD), true); assert.equal(isCardNumber('378282246310005'), true); // Amex test number
	assert.equal(isCardNumber('4111111111119876'), false, 'fails Luhn'); assert.equal(isCardNumber('1234567890123452'), false, 'not a card prefix');
	assert.equal(isCardNumber('sk-4242424242424242'), false); assert.equal(isCardNumber(''), false);
	assert.equal(isCardNumber('4222222222222'), true, '13-digit Visa'); assert.equal(isCardNumber('30569309025904'), true, 'Diners 14');
	assert.equal(isCardNumber('5555.5555.5555.4444'), true); assert.equal(isCardNumber('7242424242424242'), false, 'no network starts 7');
});

// The RAM folder must really be in memory (lib/secrets.mjs checks): the temp folder is on some machines, on others (GitHub's runners) it is a disk
const inMemory = (d) => { try { return [0x01021994, 0x858458f6].includes(statfsSync(d).type); } catch { return false; } };
const MEM_DIR = [tmpdir(), '/dev/shm'].find(inMemory) || tmpdir();
function ramSetup() {
	const t = setup();
	const ramBox = realpathSync(mkdtempSync(path.join(MEM_DIR, 'secrets-mem-'))), ram = path.join(ramBox, 'build-secrets');
	setRamRoot(ram);
	const done = t.done;
	return { ...t, ram, done: () => { setRamRoot(null); rmSync(ramBox, { recursive: true, force: true }); done(); } };
}

test('a card form is RAM-only by itself: files in the RAM folder, the card says so, Claude hears where and until when', async () => {
	const t = ramSetup();
	const fields = [{ label: 'Card number', path: '.config-shop/card_number' }, { label: 'Expiry', path: 'card_exp' }, { label: 'CVC', path: 'card_cvc' }];
	const r = await requestSecret(t.live, { label: 'Card for the checkout', fields }, { _meta: { 'claudecode/toolUseId': 'toolu_r1' } });
	assert.ok(!r.isError, out(r)); assert.match(out(r), /RAM-only/); assert.match(out(r), /30 min/);
	const card = t.events.find((e) => e.t === 'secret');
	assert.match(card.note, /Kept in memory only/);
	const real = realpathSync(t.ram);
	for (const f of card.fields) assert.ok(f.path.startsWith(real + path.sep), `${f.path} is in the RAM folder`);
	assert.deepEqual(card.fields.map((f) => path.basename(f.path)), ['card_number', 'card_exp', 'card_cvc']);
	assert.equal(mode(path.dirname(card.fields[0].path)), 0o700); assert.equal(mode(t.ram), 0o700);
	assert.equal(existsSyncSafe(path.join(t.b.home, '.config/shop-checkout')), false, 'nothing under ~/.config');
	await t.mgr.saveSecret(t.v, 'toolu_r1', [LUHN_CARD, '12/29', '123']);
	assert.equal(readFileSync(card.fields[0].path, 'utf8'), LUHN_CARD); assert.equal(mode(card.fields[0].path), 0o600);
	assert.ok(!JSON.stringify(t.events).includes('ram'), 'the page is not sent the folder bookkeeping');
	// not yet due: the sweep leaves it; a desktop stop of another chat leaves it; this chat's stop (chatId) shreds it
	assert.equal(await sweepRam(), 0);
	assert.equal(await sweepRam({ chatId: 'bbbbbbbb-0000-4000-8000-000000000000' }), 0);
	assert.equal(await sweepRam({ chatId: t.v.id }), 1);
	assert.deepEqual(readdirSync(t.ram), []);
	t.done();
});

test('RAM-only: ephemeral on a plain secret, expiry by time, a save after the folder is gone is refused', async () => {
	const t = ramSetup();
	let r = await requestSecret(t.live, { label: 'One-time code', path: 'otp', ephemeral: true, ttl_min: 5 }, { _meta: { 'claudecode/toolUseId': 'toolu_r2' } });
	assert.ok(!r.isError, out(r)); assert.match(out(r), /5 min/);
	const p = t.events.find((e) => e.reqId === 'toolu_r2').path;
	assert.ok(p.startsWith(realpathSync(t.ram)));
	assert.equal(await sweepRam({ now: Date.now() + 6 * 60_000 }), 1, 'past its time: shredded');
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_r2', 'x'), (e) => e.status === 410);
	assert.equal(existsSyncSafe(p), false, 'nothing recreated');
	r = await requestSecret(t.live, { label: 'Code', path: 'x', ephemeral: true, passwords: true }, { _meta: { 'claudecode/toolUseId': 'toolu_r3' } });
	assert.ok(r.isError); assert.match(out(r), /cannot be RAM-only/);
	// shredDir overwrites before removing: the folder and its files are gone
	const d = path.join(t.ram, `${Date.now() + 60_000}-x-1`); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'f'), 'secret');
	await shredDir(d); assert.equal(existsSyncSafe(d), false);
	t.done();
});

test('an on-disk form refuses a card number (one secret and fields), even with ephemeral: false', async () => {
	const t = ramSetup();
	let r = await requestSecret(t.live, { label: 'Store login', path: 'login/pw' }, { _meta: { 'claudecode/toolUseId': 'toolu_d1' } });
	assert.ok(!r.isError, out(r)); assert.doesNotMatch(out(r), /RAM-only/);
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_d1', LUHN_CARD), (e) => e.status === 422 && /card number/.test(e.message) && !e.message.includes('4242'));
	assert.equal(existsSyncSafe(path.join(t.b.proj, 'login/pw')), false);
	await t.mgr.saveSecret(t.v, 'toolu_d1', 'hunter2-not-a-card');
	r = await requestSecret(t.live, { label: 'Card', ephemeral: false, fields: [{ label: 'Number', path: 'c/n' }, { label: 'CVC', path: 'c/v' }] }, { _meta: { 'claudecode/toolUseId': 'toolu_d2' } });
	assert.ok(!r.isError, out(r));
	await assert.rejects(t.mgr.saveSecret(t.v, 'toolu_d2', [LUHN_CARD, '123']), (e) => e.status === 422 && /^Number: /.test(e.message));
	assert.equal(existsSyncSafe(path.join(t.b.proj, 'c')), false);
	t.done();
});
function existsSyncSafe(p) { try { statSync(p); return true; } catch { return false; } }


test('RAM-only: an open form whose folder went is withdrawn with a reason (card folds, a waiting call returns); allow_card_number', async () => {
	const t = ramSetup();
	const { expireRamForms } = await import('../lib/asks.mjs');
	await requestSecret(t.live, { label: 'Card number', path: 'n' }, { _meta: { 'claudecode/toolUseId': 'toolu_e1' } });
	await requestSecret(t.live, { label: 'Card number', path: 'n', ttl_min: 60 }, { _meta: { 'claudecode/toolUseId': 'toolu_e2' } });
	await expireRamForms(t.mgr);
	assert.equal(t.mgr.openSecrets(t.v.id), 2, 'nothing due yet');
	await sweepRam({ now: Date.now() + 31 * 60_000 }); // the 30-min one goes; the 60-min one stays
	await expireRamForms(t.mgr);
	assert.equal(t.mgr.secretsOf(t.v.id).toolu_e1.state, 'withdrawn'); assert.match(t.mgr.secretsOf(t.v.id).toolu_e1.reason, /RAM-only form expired/);
	assert.equal(t.mgr.secretsOf(t.v.id).toolu_e2.state, 'open');
	assert.ok(t.told.some((x) => /RAM-only secret form \[toolu_e1\].*expired/.test(x)), 'the open chat hears it expired');
	assert.ok(t.events.some((e) => e.t === 'resolved' && e.reqId === 'toolu_e1' && e.withdrawn));
	await sweepRam({ chatId: t.v.id }); await expireRamForms(t.mgr); // a desktop stop shreds the rest; the next run folds it
	assert.equal(t.mgr.secretsOf(t.v.id).toolu_e2.state, 'withdrawn');
	// an on-disk form posted with allow_card_number saves a number that passes the card check
	const r = await requestSecret(t.live, { label: 'Account id', path: 'acct/id', allow_card_number: true }, { _meta: { 'claudecode/toolUseId': 'toolu_e3' } });
	assert.ok(!r.isError, out(r));
	await t.mgr.saveSecret(t.v, 'toolu_e3', LUHN_CARD);
	assert.equal(readFileSync(path.join(t.b.proj, 'acct/id'), 'utf8'), LUHN_CARD);
	t.done();
});
