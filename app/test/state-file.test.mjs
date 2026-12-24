// State files that cannot be read are never replaced by an empty one (lib/store.mjs loadState / loadStateSync; public issue #117):
// a missing file gives the default, bad JSON or the wrong shape is set aside as .corrupt-<time> and told, any other read error means
// the owner saves nothing this run. Checked on the helper and on its first owners: meta.json (Store), the board, spare logins, voices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
process.env.ACCOUNTS ||= 'personal:'; process.env.BOARD_NOTIFY = '0';
const { loadState, loadStateSync, onStateNotice, Store } = await import('../lib/store.mjs');
const { Board } = await import('../lib/board.mjs');
const { Spares } = await import('../lib/spares.mjs');
const { Voices } = await import('../lib/voices.mjs');

const root = mkdtempSync(path.join(os.tmpdir(), 'state-file-test-'));
const locked = [];
test.after(() => { for (const f of locked) try { chmodSync(f, 0o600); } catch {} rmSync(root, { recursive: true, force: true }); });
const told = []; onStateNotice((n) => told.push(n));
let k = 0; const fresh = () => { const d = path.join(root, `d${++k}`); mkdirSync(d); return d; };
const corrupt = (d, name) => readdirSync(d).filter((n) => n.startsWith(`${name}.corrupt-`));
// a file this process cannot read (EACCES), which a temp-file-and-rename save could still replace
const unreadable = (f, text) => { writeFileSync(f, text); chmodSync(f, 0); locked.push(f); };
const asRoot = process.getuid?.() === 0;

for (const [name, load] of [['loadStateSync', (f, fb, o) => loadStateSync(f, fb, o)], ['loadState', (f, fb, o) => loadState(f, fb, o)]]) {
	test(`${name}: missing -> the default, writable, nothing told`, async () => {
		const d = fresh(), n = told.length;
		const r = await load(path.join(d, 'x.json'), () => ({ a: 1 }));
		assert.deepEqual(r, { data: { a: 1 }, writable: true }); assert.equal(told.length, n);
	});
	test(`${name}: a good file is read as it is`, async () => {
		const d = fresh(), f = path.join(d, 'x.json'); writeFileSync(f, '{"cards":[1]}');
		assert.deepEqual(await load(f, {}), { data: { cards: [1] }, writable: true });
	});
	test(`${name}: bad JSON is set aside and told, then the default`, async () => {
		const d = fresh(), f = path.join(d, 'x.json'); writeFileSync(f, '{"cards": [');
		const r = await load(f, () => ({}));
		assert.deepEqual(r, { data: {}, writable: true });
		const kept = corrupt(d, 'x.json'); assert.equal(kept.length, 1); assert.equal(readFileSync(path.join(d, kept[0]), 'utf8'), '{"cards": [');
		assert.match(told.at(-1).text, /x\.json was not valid .*kept as x\.json\.corrupt-\d+/); assert.equal(told.at(-1).file, f);
	});
	test(`${name}: the wrong shape (null, an array) is set aside too`, async () => {
		for (const text of ['null', '[1,2]', '"text"']) {
			const d = fresh(), f = path.join(d, 'x.json'); writeFileSync(f, text);
			assert.deepEqual(await load(f, () => ({})), { data: {}, writable: true }, text); assert.equal(corrupt(d, 'x.json').length, 1, text);
		}
		const d = fresh(), f = path.join(d, 'x.json'); writeFileSync(f, '[1]'); // a caller's own shape check
		assert.deepEqual(await load(f, [], { isOk: Array.isArray }), { data: [1], writable: true });
	});
	test(`${name}: any other read error -> the default, NOT writable, file left alone`, async () => {
		const d = fresh(), f = path.join(d, 'x.json'); mkdirSync(f); // EISDIR, as root too
		const r = await load(f, () => ({})); assert.deepEqual(r, { data: {}, writable: false });
		assert.match(told.at(-1).text, /x\.json could not be read \(EISDIR\).*nothing is saved to it until build restarts/);
		assert.deepEqual(readdirSync(d), ['x.json']);
	});
	test(`${name}: the default is a fresh object each time`, async () => {
		const d = fresh(), f = path.join(d, 'none.json'), a = (await load(f, () => ({}))).data, b = (await load(f, () => ({}))).data;
		assert.notEqual(a, b);
	});
}

test('notices raised before onStateNotice is set are handed over when it is', async () => {
	const mod = await import(`../lib/store.mjs?fresh=${Date.now()}`); // a fresh copy: no receiver yet
	const d = fresh(), f = path.join(d, 'p.json'); writeFileSync(f, 'nope');
	const quietErr = console.error; console.error = () => {};
	try { mod.loadStateSync(f, {}); } finally { console.error = quietErr; }
	const got = []; mod.onStateNotice((n) => got.push(n.name)); assert.deepEqual(got, ['p.json']);
});

test('Store: an unreadable meta.json is never saved over', async (t) => {
	if (asRoot) return t.skip('root reads anything');
	const d = fresh(), f = path.join(d, 'meta.json'); unreadable(f, '{"sessions":{"keep":{}}}');
	const s = new Store(f); assert.equal(s.readOnly, true);
	s.upsertSession('new', { title: 'x' }); clearTimeout(s.timer); s.timer = null;
	assert.equal(s.flush(), false); chmodSync(f, 0o600); assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { sessions: { keep: {} } });
});
test('Store: a wrong-shaped meta.json is set aside, not dropped', () => {
	const d = fresh(), f = path.join(d, 'meta.json'); writeFileSync(f, '[]');
	const s = new Store(f); assert.equal(s.readOnly, false); assert.deepEqual(s.data.sessions, {}); assert.equal(corrupt(d, 'meta.json').length, 1);
});

const chat = { list: async () => [], views: new Map(), working: () => 0, usage: async () => null, store: { session: () => null, upsertSession: () => {} } };
test('Board: an unreadable board.json is left as it is', async (t) => {
	if (asRoot) return t.skip('root reads anything');
	const d = fresh(), f = path.join(d, 'board.json'); unreadable(f, '{"cards":[{"id":"a"}]}');
	const b = new Board({ chat, dataDir: d, projects: () => [] }); await b.load();
	assert.equal(b.readOnly, true); assert.deepEqual(b.data.cards, []);
	b.data.cards.push({ id: 'b', col: 'done', updated: 1 }); b.save(); await b.writing;
	chmodSync(f, 0o600); assert.equal(readFileSync(f, 'utf8'), '{"cards":[{"id":"a"}]}');
	assert.deepEqual(readdirSync(d).filter((n) => n.startsWith('board.json')), ['board.json']);
});
test('Board: bad JSON is kept aside and the board starts empty and saves', async () => {
	const d = fresh(), f = path.join(d, 'board.json'); writeFileSync(f, '{"cards":[');
	const b = new Board({ chat, dataDir: d, projects: () => [] }); await b.load();
	assert.equal(b.readOnly, false); assert.equal(corrupt(d, 'board.json').length, 1);
	b.save(); await b.writing; assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).cards, []);
});

test('Spares: an unreadable spares.json (it holds tokens) is never saved over', async (t) => {
	if (asRoot) return t.skip('root reads anything');
	const d = fresh(), f = path.join(d, 'spares.json'); unreadable(f, '{"spares":[{"name":"s1"}]}');
	const s = new Spares({ dataDir: d }); assert.equal(s.readOnly, true); assert.deepEqual(s.d.spares, []);
	s.setOn(false); assert.equal(s.on, false); // works in memory
	chmodSync(f, 0o600); assert.equal(readFileSync(f, 'utf8'), '{"spares":[{"name":"s1"}]}');
});

test('Voices: an unreadable voices.json is never saved over; bad JSON is set aside', async (t) => {
	const d = fresh(), bad = path.join(d, 'bad.json'); writeFileSync(bad, '{"people":');
	const v1 = new Voices(bad); assert.equal(v1.readOnly, false); assert.equal(v1.size, 0); assert.equal(corrupt(d, 'bad.json').length, 1);
	v1.save(); assert.deepEqual(JSON.parse(readFileSync(bad, 'utf8')).people, {});
	if (asRoot) return t.skip('root reads anything');
	const f = path.join(d, 'voices.json'); unreadable(f, '{"people":{"ann":{}}}');
	const v = new Voices(f); assert.equal(v.readOnly, true); const ver = v.ver; v.save(); assert.equal(v.ver, ver + 1);
	chmodSync(f, 0o600); assert.equal(readFileSync(f, 'utf8'), '{"people":{"ann":{}}}');
});

// the rest of the owners (second part of the issue): each one, given a file it cannot read, starts empty, still works in memory, and
// leaves the file as it was; the file is listed for Settings (readOnlyStates)
test('every owner leaves an unreadable file as it was, and Settings lists it', async (t) => {
	if (asRoot) return t.skip('root reads anything');
	const { readOnlyStates } = await import('../lib/store.mjs');
	const { Outbox } = await import('../lib/outbox.mjs');
	const { Follows } = await import('../lib/follows.mjs');
	const { BgReplies } = await import('../lib/bgreply.mjs');
	const { Shares, Suggestions } = await import('../lib/share.mjs');
	const { Devices } = await import('../lib/devices.mjs');
	const { Auth } = await import('../lib/auth.mjs');
	const { CommandMemory } = await import('../lib/commands.mjs');
	const { Notifier } = await import('../lib/notify.mjs');
	const { ConciergeNotes } = await import('../lib/concierge-notes.mjs');
	const d = fresh(), keep = '{"kept":true}';
	const file = (n) => { const f = path.join(d, n); unreadable(f, keep); return f; };
	const cases = [
		['outbox.json', async (f) => { const o = new Outbox({ file: f, deliver: async () => {} }); await o.load(); assert.equal(o.readOnly, true); await o.save(); }],
		['follows.json', async (f) => { const o = new Follows({ file: f, state: () => null, card: () => null, deliver: () => {} }); assert.equal(o.readOnly, true); o.save(); await o.saving; }],
		['bg-replies.json', async (f) => { const o = new BgReplies({ file: f, state: () => null, deliver: () => {} }); assert.equal(o.readOnly, true); await o.save(); }],
		['share.json', async (f) => { const o = new Shares({ file: f }); assert.equal(o.readOnly, true); o.setEnabled(true); assert.equal(o.enabled, true); }],
		['suggestions.json', async (f) => { const o = new Suggestions({ file: f }); assert.equal(o.readOnly, true); o.save(); }],
		['devices.json', async (f) => { const o = new Devices({ file: f }); assert.equal(o.readOnly, true); await o.save(); }],
		['auth.json', async (f) => { const o = new Auth({ file: f }); assert.equal(o.readOnly, true); o.save(); }],
		['notify.json', async (f) => { const o = new Notifier({ file: f }); assert.equal(o.readOnly, true); o.setSettings({ level: 'all' }); }],
		['concierge-notes.json', async (f) => { const o = new ConciergeNotes({ file: f, concierge: () => null, view: () => null, send: () => {}, note: () => {} }); await o.load(); assert.equal(o.readOnly, true); o.save(); await o.saving; }],
	];
	for (const [n, run] of cases) await run(file(n));
	const cmd = path.join(d, 'cmd'); mkdirSync(cmd); unreadable(path.join(cmd, 'commands.json'), keep);
	const c = new CommandMemory(cmd, { saveMs: 1 }); assert.equal(c.readOnly, true); c.save(); await c.flush();
	for (const [n] of cases) { chmodSync(path.join(d, n), 0o600); assert.equal(readFileSync(path.join(d, n), 'utf8'), keep, n); }
	chmodSync(path.join(cmd, 'commands.json'), 0o600); assert.equal(readFileSync(path.join(cmd, 'commands.json'), 'utf8'), keep);
	assert.equal(readdirSync(d).filter((n) => n.includes('.tmp')).length, 0);
	for (const n of [...cases.map(([x]) => x), 'commands.json']) assert.ok(readOnlyStates().includes(n), n);
});
test('the outbox wants a list: an object is set aside', async () => {
	const { Outbox } = await import('../lib/outbox.mjs');
	const d = fresh(), f = path.join(d, 'outbox.json'); writeFileSync(f, '{"id":1}');
	const o = new Outbox({ file: f, deliver: async () => {} }); await o.load(); assert.equal(o.readOnly, false); assert.equal(corrupt(d, 'outbox.json').length, 1);
});
