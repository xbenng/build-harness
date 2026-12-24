// Public view links (lib/share.mjs): the token store, what a viewer is sent, and the public listener's refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Shares, publicEvent, shareHandler, TOKEN } from '../lib/share.mjs';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'share-test-'));
const ID = '11111111-2222-3333-4444-555555555555';

test('off by default; tokens are 128-bit hex; a token opens only while the switch is on', () => {
	const d = tmp(), file = path.join(d, 'share.json');
	const s = new Shares({ file });
	assert.equal(s.enabled, false);
	const l = s.share(ID);
	assert.match(l.token, TOKEN);
	assert.equal(s.session(l.token), null, 'switch off: nothing opens');
	s.setEnabled(true);
	assert.equal(s.session(l.token), ID);
	assert.equal(s.session('0'.repeat(32)), null);
	assert.equal(s.session('../etc'), null);
	assert.equal(s.share(ID).token, l.token, 'sharing again keeps the link');
	assert.equal((statSync(file).mode & 0o777), 0o600);
	// survives a restart
	const s2 = new Shares({ file });
	assert.equal(s2.enabled, true); assert.equal(s2.session(l.token), ID);
});

test('a new link kills the old one; stop sharing kills it for good', () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') }); s.setEnabled(true);
	const a = s.share(ID), b = s.share(ID, { fresh: true });
	assert.notEqual(a.token, b.token);
	assert.equal(s.session(a.token), null); assert.equal(s.session(b.token), ID);
	assert.equal(s.unshare(ID), true);
	assert.equal(s.session(b.token), null);
	assert.equal(s.share(ID).token === b.token, false, 'sharing again gives a new token');
});

test('a broken or hand-edited file reads as off', () => {
	const d = tmp(), file = path.join(d, 'share.json');
	writeFileSync(file, '{"enabled":"yes","links":{"x":{"token":"short"}}}');
	const s = new Shares({ file });
	assert.equal(s.enabled, false); assert.equal(s.links.size, 0);
	writeFileSync(file, 'not json'); assert.equal(new Shares({ file }).enabled, false);
});

test('events: only what the page draws; uploads and file paths left out', () => {
	assert.equal(publicEvent({ t: 'status', status: { cwd: '/home/user' } }), null);
	assert.equal(publicEvent({ t: 'init', commands: [] }), null);
	assert.equal(publicEvent({ t: 'delta', text: 'x' }), null);
	const u = publicEvent({ t: 'user', seq: 3, text: 'hi', images: ['/cache/abc.png', '/uploads/x/y.png', 'https://evil/x.png'], files: [{ name: 'a.pdf', url: '/uploads/s/a.pdf', pages: 2 }] });
	assert.deepEqual(u.images, ['/cache/abc.png']);
	assert.deepEqual(u.files, [{ name: 'a.pdf' }]);
	const a = publicEvent({ t: 'assistant', seq: 4, uuid: 'u', blocks: [{ type: 'text', text: 'yo' }, { type: 'thinking', text: 'hm' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] });
	assert.equal(a.blocks.length, 3); assert.deepEqual(a.blocks[2].input, { command: 'ls' }); assert.equal(a.uuid, undefined); // not a uuid: left out
	// a real transcript uuid goes along (the page's deep links, public/share/share.js), nothing else that looks like one
	const U = '0b9c2f5e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
	assert.equal(publicEvent({ t: 'assistant', seq: 5, uuid: U, blocks: [] }).uuid, U); assert.equal(publicEvent({ t: 'user', seq: 6, uuid: U, text: 'x' }).uuid, U);
	assert.equal(publicEvent({ t: 'user', seq: 7, uuid: U + '"><b>', text: 'x' }).uuid, undefined);
	const r = publicEvent({ t: 'tool_result', id: 't1', text: 'x'.repeat(30_000) });
	assert.ok(r.text.length < 21_000 && /more characters/.test(r.text));
});

/* ----- the listener, against a stand-in chat ----- */
async function serve(shares, { peer = true } = {}) {
	const d = tmp(); mkdirSync(path.join(d, 'cache')); writeFileSync(path.join(d, 'cache', 'abc.png'), 'PNG'); writeFileSync(path.join(d, 'cache', 'other.png'), 'PNG2');
	writeFileSync(path.join(d, 'index.html'), '<!doctype html><title>Shared chat</title>'); writeFileSync(path.join(d, 'share.js'), '1');
	const events = [{ t: 'user', seq: 1, text: 'hello', images: ['/cache/abc.png'] }, { t: 'status', seq: 2, status: {} }, { t: 'assistant', seq: 3, blocks: [{ type: 'text', text: 'hi' }] }];
	const view = { id: ID, epoch: 'e1', seq: 3, floor: 0, events, partial: null, status: () => ({ title: 'T', state: 'idle', cwd: '/secret' }) };
	const chat = { dataDir: d, view: async (id) => (id === ID ? view : null) };
	const F = { 'index.html': path.join(d, 'index.html'), 'share.js': path.join(d, 'share.js') }, files = (n) => (Object.hasOwn(F, n) ? F[n] : null);
	const srv = http.createServer(shareHandler({ shares, chat, trusted: (req) => (peer ? req.headers['x-test-ip'] || 'local' : null), files, historyCut: () => 0 }));
	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	const base = `http://127.0.0.1:${srv.address().port}`;
	return { base, view, close: () => srv.close() };
}

test('listener: 404 for everything until shared AND switched on; then page, data, its own pictures only', async () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') });
	const t = s.share(ID).token;
	const S = await serve(s);
	try {
		assert.equal((await fetch(`${S.base}/s/${t}`)).status, 404, 'switch off');
		assert.equal((await fetch(`${S.base}/s/${t}/data`)).status, 404);
		s.setEnabled(true);
		const page = await fetch(`${S.base}/s/${t}`);
		assert.equal(page.status, 200);
		const csp = page.headers.get('content-security-policy');
		assert.match(csp, /^sandbox allow-scripts/); assert.doesNotMatch(csp, /allow-same-origin/); assert.match(csp, /frame-ancestors 'none'/);
		assert.match(csp, /script-src http:\/\/127\.0\.0\.1:\d+\/s\/_\/;/, 'scripts only from /s/_/'); assert.doesNotMatch(csp, /'self'/);
		assert.equal(page.headers.get('access-control-allow-origin'), '*');
		assert.match(page.headers.get('x-robots-tag'), /noindex/);
		const data = await (await fetch(`${S.base}/s/${t}/data`)).json();
		assert.equal(data.title, 'T'); assert.equal(data.epoch, 'e1'); assert.equal(data.reset, true);
		assert.deepEqual(data.events.map((e) => e.t), ['user', 'assistant'], 'status events are not sent');
		assert.equal(JSON.stringify(data).includes('/secret'), false, 'no cwd');
		const more = await (await fetch(`${S.base}/s/${t}/data?epoch=e1&after=3`)).json();
		assert.equal(more.reset, false); assert.equal(more.events.length, 0);
		assert.equal((await fetch(`${S.base}/s/${t}/cache/abc.png`)).status, 200);
		assert.equal((await fetch(`${S.base}/s/${t}/cache/other.png`)).status, 404, 'a cached picture the chat does not show');
		assert.equal((await fetch(`${S.base}/s/_/share.js`)).status, 200);
		for (const n of ['__proto__', 'constructor', 'toString']) assert.equal((await fetch(`${S.base}/s/_/${n}`)).status, 404, n);
		assert.equal((await fetch(`${S.base}/s/_/server.mjs`)).status, 404);
		for (const bad of [`/s/${t}/..%2f..%2fapi`, '/api/sessions', '/', `/s/${t}/cache/..%2fx.png`, `/s/${t.toUpperCase()}`, `/s/${t}/events`])
			assert.equal((await fetch(S.base + bad)).status, 404, bad);
		assert.equal((await fetch(`${S.base}/s/${t}/data`, { method: 'POST' })).status, 405);
		s.unshare(ID);
		assert.equal((await fetch(`${S.base}/s/${t}/data`)).status, 404, 'stopped sharing');
	} finally { S.close(); }
});

test('listener: the page carries the chat title in title, og:title and twitter:title (escaped), nothing else', async () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') }); s.setEnabled(true);
	const t = s.share(ID).token;
	const S = await serve(s);
	try {
		S.view.status = () => ({ title: 'A <b>"x"</b> & y', state: 'idle', cwd: '/secret' });
		const html = await (await fetch(`${S.base}/s/${t}`, { headers: { host: 'artifacts.example.test' } })).text();
		const e = 'A &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; y';
		assert.ok(html.includes(`<title>${e}</title>`)); assert.ok(html.includes(`<meta property="og:title" content="${e}">`)); assert.ok(html.includes(`<meta name="twitter:title" content="${e}">`));
		assert.equal(html.includes('Shared chat'), false); assert.equal(html.includes('/secret'), false);
	} finally { S.close(); }
});

test('listener: refuses callers that are not the Pi or this box; rate-limits token guessing', async () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') }); s.setEnabled(true);
	const A = await serve(s, { peer: false });
	try { assert.equal((await fetch(`${A.base}/s/_/share.js`)).status, 403); } finally { A.close(); }
	const B = await serve(s);
	try {
		let last = 0;
		for (let i = 0; i < 40; i++) last = (await fetch(`${B.base}/s/${i.toString(16).padStart(32, '0')}`)).status;
		assert.equal(last, 429);
	} finally { B.close(); }
});

test('listener: one address over its limit cannot use up everyone else\'s', async () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') }); s.setEnabled(true);
	const S = await serve(s);
	try {
		const A = { headers: { 'x-test-ip': '203.0.113.1' } };
		let last = 0;
		for (let i = 0; i < 1700; i += 50) last = (await Promise.all(Array.from({ length: 50 }, () => fetch(`${S.base}/s/_/share.js`, A).then((r) => r.status)))).pop();
		assert.equal(last, 429, 'the hammering address is refused');
		assert.equal((await fetch(`${S.base}/s/_/share.js`, { headers: { 'x-test-ip': '198.51.100.7' } })).status, 200, 'another address still gets in');
	} finally { S.close(); }
});

/* ----- suggestions ----- */
import { Suggestions, SUGGEST_MAX, PENDING_MAX } from '../lib/share.mjs';
test('suggestions: add, list pending, settle once, states only for ids it holds', () => {
	const g = new Suggestions({ file: path.join(tmp(), 'suggestions.json') });
	const a = g.add(ID, { name: '  Alex  \n B ', text: '  hi there \r\n' });
	assert.match(a.id, TOKEN); assert.equal(a.name, 'Alex B'); assert.equal(a.text, 'hi there'); assert.equal(a.state, 'pending');
	assert.throws(() => g.add(ID, { text: '   ' }), /Write something/);
	assert.throws(() => g.add(ID, { text: 'x'.repeat(SUGGEST_MAX + 1) }), /under/);
	assert.deepEqual(g.pending(ID).map((x) => x.id), [a.id]);
	g.settle(ID, a.id, 'sent', 'edited');
	assert.throws(() => g.settle(ID, a.id, 'dismissed'), /already/);
	assert.equal(g.pending(ID).length, 0);
	assert.deepEqual(g.states(ID, [a.id, 'f'.repeat(32), 'nothex']), { [a.id]: 'sent', ['f'.repeat(32)]: 'gone' });
	for (const bad of ['hi\u200bthere', 'a\u202edcba', 'x\u{E0041}\u{E0042}', 'bell\u0007', 'b\ufeffom']) assert.throws(() => g.add(ID, { text: bad }), /hidden/, JSON.stringify(bad));
	assert.throws(() => g.add(ID, { name: 'B\u200ben', text: 'ok' }), /hidden/);
	for (const bad of ['a\u{E0101}\u{E0102}b', 'x \ufe01', 'hangul\u3164filler', 'a\u{2764}\ufe0f\ufe0f']) assert.throws(() => g.add(ID, { text: bad }), /hidden/, JSON.stringify(bad));
	assert.equal(g.add(ID, { text: 'love \u{2764}\ufe0f and \u{1F44D}\u{1F3FD}' }).state, 'pending', 'an emoji with its one variation selector or skin tone is fine');
	const sx = g.add(ID, { text: 'mid-send' }); g.claim(ID, sx.id); g.add(ID, { text: 'saves meanwhile' });
	assert.equal(new Suggestions({ file: g.file }).get(ID, sx.id).state, 'pending', 'a claim is never written to disk as sending');
	g.release(ID, sx.id);
	assert.equal(g.add(ID, { text: 'family \u{1F468}\u200d\u{1F469}\tok\nline' }).state, 'pending', 'ZWJ emoji, tab and newline are fine');
	const c = g.add(ID, { text: 'claim me' });
	g.claim(ID, c.id); assert.throws(() => g.claim(ID, c.id), /being sent/); assert.throws(() => g.settle(ID, c.id, 'dismissed'), /already/);
	g.release(ID, c.id); g.claim(ID, c.id); g.settle(ID, c.id, 'sent', 'claim me');
	for (const x of g.pending(ID)) g.settle(ID, x.id, 'dismissed');
	const again = new Suggestions({ file: g.file });
	assert.equal(again.get(ID, a.id).sentText, 'edited');
	for (let i = 0; i < PENDING_MAX; i++) g.add(ID, { text: 'n' + i });
	assert.throws(() => g.add(ID, { text: 'one more' }), /waiting already/);
});

test('listener: suggestions only when the link allows them; per-address limit; states come back on the data poll', async () => {
	const s = new Shares({ file: path.join(tmp(), 'share.json') }); s.setEnabled(true);
	const t = s.share(ID).token;
	const g = new Suggestions({ file: path.join(tmp(), 'suggestions.json') });
	const got = [];
	const d = tmp(); writeFileSync(path.join(d, 'index.html'), 'x');
	const view = { id: ID, epoch: 'e1', seq: 0, floor: 0, events: [], partial: null, status: () => ({ title: 'T', state: 'idle' }) };
	const srv = http.createServer(shareHandler({ shares: s, chat: { dataDir: d, view: async () => view }, trusted: (req) => req.headers['x-test-ip'] || 'local', files: () => null, historyCut: () => 0, suggestions: g, onSuggest: (id, x) => got.push([id, x.text]) }));
	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	const base = `http://127.0.0.1:${srv.address().port}/s/${t}`;
	const post = (body, ip = '203.0.113.9') => fetch(`${base}/suggest`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-test-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) });
	try {
		assert.equal((await post({ text: 'hi' })).status, 404, 'off by default');
		assert.equal((await (await fetch(`${base}/data`)).json()).suggest, false);
		s.setSuggest(ID, true);
		assert.equal((await (await fetch(`${base}/data`)).json()).suggest, true);
		const r = await post({ name: 'A', text: 'hello' }); assert.equal(r.status, 200);
		const { id } = await r.json(); assert.match(id, TOKEN);
		assert.deepEqual(got, [[ID, 'hello']]);
		assert.equal((await post('not json')).status, 400);
		assert.equal((await post({ text: '' })).status, 400);
		assert.equal((await post('x'.repeat(20_000))).status, 413);
		assert.equal((await fetch(`${base}/suggest`, { method: 'PUT', body: '{}' })).status, 405);
		assert.equal((await fetch(`${base}/data`, { method: 'POST', body: '{}' })).status, 405, 'only /suggest takes a POST');
		// parallel posts from one address: still six in ten minutes in all
		const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => post({ text: 'burst ' + i }, '192.0.2.77').then((x) => x.status)));
		assert.equal(burst.filter((x) => x === 200).length, 6, `burst: ${burst}`);
		for (let i = 0; i < 3; i++) await post({ text: 'more ' + i });
		assert.equal((await post({ text: 'too many' })).status, 429, 'six a 10 minutes per address');
		assert.equal((await post({ text: 'other address' }, '198.51.100.1')).status, 200);
		const data = await (await fetch(`${base}/data?mine=${id},${'0'.repeat(32)}`)).json();
		assert.deepEqual(data.mine, { [id]: 'pending', ['0'.repeat(32)]: 'gone' });
		g.settle(ID, id, 'dismissed');
		assert.deepEqual((await (await fetch(`${base}/data?mine=${id}`)).json()).mine, { [id]: 'dismissed' });
		s.unshare(ID);
		assert.equal((await post({ text: 'gone' }, '198.51.100.2')).status, 404, 'no link, no suggestions');
	} finally { srv.close(); }
});

test('the viewer\'s copy of build\'s transcript code is still the same as app.js', () => {
	const share = readFileSync(path.join(import.meta.dirname, '../public/share/share.js'), 'utf8');
	// app.js and the page's ES modules (public/js/*.js): the copied block may come from either
	const pub = path.join(import.meta.dirname, '../public'), srcs = ['app.js', ...readdirSync(path.join(pub, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
	const app = new Set(srcs.flatMap((f) => readFileSync(path.join(pub, f), 'utf8').split('\n')));
	const block = share.split('/* ===== copied verbatim from app.js')[1].split('/* ===== end of copied code')[0].split('\n').slice(1);
	const drift = block.filter((l) => l.trim() && !app.has(l));
	assert.deepEqual(drift, [], 'lines changed in app.js or js/*.js: copy the block again (see the markers in public/share/share.js)');
});
test('suggestions: runs of blank or whitespace-only lines collapse to one blank line', () => {
	const g = new Suggestions({ file: path.join(tmp(), 'suggestions.json') });
	const t = (s) => g.add(ID, { text: s }).text;
	assert.equal(t('a\n' + '\n'.repeat(40) + 'b'), 'a\n\nb');
	assert.equal(t('a\n \n\t\n　\n \n⠀\n⠀ \nb'), 'a\n\nb');
	assert.equal(t('a\n\nb\nc'), 'a\n\nb\nc');
	for (const x of g.pending(ID)) g.settle(ID, x.id, 'dismissed');
});
