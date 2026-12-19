// The Windows app's push stream (lib/appstream.mjs, lib/push.mjs env 'stream', GET /api/push/stream), over a real HTTP server on a free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Push } from '../lib/push.mjs';
import { AppStream } from '../lib/appstream.mjs';
import { pushRoutes } from '../routes/push.mjs';
import { Routes } from '../lib/http.mjs';

const TOK = 'A'.repeat(20) + 'b_-' + '9'.repeat(12); // 35 chars
const TOK2 = 'B'.repeat(40);
const mk = (o = {}) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appstream-'));
	const push = new Push({ file: path.join(dir, 'push.json'), subject: 'mailto:x@example.com', send: async () => {}, stream: new AppStream(o), ...o.push });
	return { dir, push, done: () => { push.stream.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); } };
};
const notifier = { settings: {}, pagesNow: () => [], log: [], explicit: async () => ({}) };

async function serve(push) {
	const routes = new Routes(pushRoutes({ push, notifier }));
	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url, 'http://x'), seg = url.pathname.split('/').filter(Boolean);
		const hit = routes.find(req.method, seg);
		try { await routes.run(hit, { req, res, who: {}, url, p: url.pathname, M: req.method, seg }); } catch (e) { if (!res.headersSent) { res.writeHead(e.status || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); } }
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	return { server, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
// open the stream; events(n) resolves with the next n parsed events
function open(base, token) {
	return new Promise((resolve, reject) => {
		const req = http.get(`${base}/api/push/stream`, { headers: { 'x-build-stream': token } }, (res) => {
			const ev = []; let buf = '', waiter = null, ended = false;
			const check = () => { if (waiter && (ev.length >= waiter.n || ended)) { const w = waiter; waiter = null; w.res(ev.splice(0, w.n)); } };
			res.setEncoding('utf8');
			res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const m = /^event: (.+)\ndata: (.+)$/m.exec(blk); if (m) ev.push({ event: m[1], data: JSON.parse(m[2]) }); } check(); });
			res.on('close', () => { ended = true; check(); });
			resolve({ status: res.statusCode, headers: res.headers, events: (n) => new Promise((r2) => { waiter = { n, res: r2 }; check(); }), ended: () => new Promise((r2) => (ended ? r2() : res.on('close', r2))), close: () => req.destroy() });
		});
		req.on('error', reject);
	});
}
const get = (base, p, headers = {}) => new Promise((resolve, reject) => http.get(base + p, { headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject));

test('registration: env stream needs a 32-64 char base64url token; install/replaces keep one entry per install', () => {
	const t = mk();
	try {
		for (const bad of ['', 'short', 'x'.repeat(65), 'a'.repeat(40) + '!', null]) assert.throws(() => t.push.subscribeApp(bad, 'stream', 'Windows app'), (e) => e.status === 400);
		t.push.subscribeApp(TOK, 'stream', 'Windows app', { install: 'pc-1' });
		assert.equal(t.push.data.apps[0].token, TOK, 'case kept');
		const replaced = t.push.subscribeApp(TOK2, 'stream', 'Windows app', { install: 'pc-1' });
		assert.equal(replaced, 1); assert.deepEqual(t.push.data.apps.map((a) => a.token), [TOK2]);
		t.push.subscribeApp(TOK, 'stream', 'Windows app', { replaces: TOK2 });
		assert.deepEqual(t.push.data.apps.map((a) => a.token), [TOK]);
	} finally { t.done(); }
});

test('send is ok only while the stream is open; not connected is not gone and keeps the entry', async () => {
	const t = mk(), s = await serve(t.push);
	try {
		t.push.subscribeApp(TOK, 'stream', 'Windows app');
		const r = await t.push.send({ title: 'T', body: 'B', url: '/#/s/1' }, { detail: true });
		assert.equal(r.sent, 0); assert.equal(r.results[0].ok, false); assert.equal(r.results[0].reason, 'not connected'); assert.notEqual(r.results[0].removed, true);
		assert.equal(t.push.data.apps.length, 1, 'never dropped as dead');
		assert.equal(await t.push.sendBackground({ widget: { rows: [] } }), 0);
		const c = await open(s.base, TOK);
		assert.equal(c.status, 200); assert.equal(c.headers['content-type'], 'text/event-stream'); assert.equal(c.headers['cache-control'], 'no-store'); assert.equal(c.headers['x-accel-buffering'], 'no');
		const [hello] = await c.events(1); assert.deepEqual(hello, { event: 'hello', data: { ok: true } });
		const ok = await t.push.send({ title: 'Build', body: 'Done', url: '/#/s/abc', tag: 'chat-abc', badge: 3, rich: { sid: 'abc', kind: 'done', chat: 'c', project: 'p', text: 'full' } }, { detail: true });
		assert.equal(ok.sent, 1);
		const [n] = await c.events(1);
		assert.equal(n.event, 'notify');
		assert.equal(n.data.title, 'Build'); assert.equal(n.data.body, 'Done'); assert.equal(n.data.url, '/#/s/abc'); assert.equal(n.data.tag, 'chat-abc'); assert.equal(n.data.kind, 'done'); assert.equal(n.data.badge, 3);
		const snap = { v: 1, at: 1, rows: [{ id: 'a', title: 'x', project: 'p', state: 'idle', preview: 'hi' }], pinned: {}, shown: {} };
		assert.equal(await t.push.sendBackground({ widget: snap }), 1);
		const [w] = await c.events(1); assert.equal(w.event, 'widget'); assert.equal(w.data.rows[0].id, 'a');
		c.close();
	} finally { s.close(); t.done(); }
});

test('a second stream for one token replaces the first; an unknown token is 404; the cap is 503', async () => {
	const t = mk({ max: 1 }), s = await serve(t.push);
	try {
		assert.equal((await get(s.base, '/api/push/stream', { 'x-build-stream': TOK })).status, 404);
		assert.equal((await get(s.base, '/api/push/stream')).body, JSON.stringify({ error: 'not registered' }));
		t.push.subscribeApp(TOK, 'stream', 'Windows app'); t.push.subscribeApp(TOK2, 'stream', 'Windows app 2');
		const a = await open(s.base, TOK); await a.events(1);
		const b = await open(s.base, TOK); await b.events(1);
		await a.ended(); // the old one was closed by the newer connection
		assert.equal(t.push.stream.open.size, 1);
		assert.equal((await t.push.send({ title: 'x', body: 'y', url: '/' }, { detail: true })).sent, 1);
		assert.equal((await b.events(1))[0].event, 'notify');
		assert.equal((await get(s.base, '/api/push/stream', { 'x-build-stream': TOK2 })).status, 503, 'over the cap');
		b.close();
	} finally { s.close(); t.done(); }
});

test('closing the connection frees the slot; removing the entry closes its stream; state says stream: true', async () => {
	const t = mk(), s = await serve(t.push);
	try {
		t.push.subscribeApp(TOK, 'stream', 'Windows app');
		const a = await open(s.base, TOK); await a.events(1);
		a.close();
		for (let i = 0; i < 200 && t.push.stream.has(TOK); i++) await new Promise((r) => setImmediate(r));
		assert.equal(t.push.stream.has(TOK), false);
		const b = await open(s.base, TOK); await b.events(1);
		const id = t.push.list()[0].id; t.push.removeId(id);
		await b.ended(); assert.equal(t.push.stream.has(TOK), false);
		assert.equal(JSON.parse((await get(s.base, '/api/push/state')).body).stream, true);
	} finally { s.close(); t.done(); }
});

test('the ping comment: sent on the timer', async () => {
	const t = mk({ pingMs: 20 }), s = await serve(t.push);
	try {
		t.push.subscribeApp(TOK, 'stream', 'Windows app');
		await new Promise((resolve, reject) => { http.get(`${s.base}/api/push/stream`, { headers: { 'x-build-stream': TOK } }, (res) => { res.setEncoding('utf8'); let b = ''; res.on('data', (c) => { b += c; if (b.includes(': ping')) { res.destroy(); resolve(); } }); }).on('error', (e) => (e.code === 'ECONNRESET' ? resolve() : reject(e))); });
	} finally { s.close(); t.done(); }
});

test('a reader that stops reading: past the backlog a send is not delivered; past the drop size the stream is closed', () => {
	const s = new AppStream({ pingMs: 60_000 });
	const ev = () => ({ on() {} });
	const res = { writableLength: 0, destroyed: false, writableEnded: false, socket: null, written: [], ended: false, killed: false,
		writeHead() {}, on() {}, write(x) { this.written.push(x); }, end() { this.ended = true; }, destroy() { this.killed = true; this.destroyed = true; } };
	const token = 'b'.repeat(40);
	assert.equal(s.attach(token, ev(), res), true);
	assert.equal(s.write(token, 'notify', { a: 1 }).ok, true);
	res.writableLength = 70 * 1024;
	const r = s.write(token, 'notify', { a: 2 });
	assert.deepEqual([r.ok, r.reason, r.gone], [false, 'backlogged', false]);
	assert.equal(s.has(token), true, 'a backlog alone keeps the stream');
	res.writableLength = 5 * 1024 * 1024;
	assert.equal(s.write(token, 'notify', { a: 3 }).reason, 'not connected');
	assert.equal(s.has(token), false, 'past the drop size it is closed');
	assert.equal(res.killed, true, 'destroyed, not ended (ending would queue more)');
	s.closeAll();
});

test('the token travels only in the X-Build-Stream header (a query string lands in access logs), and the route is never the control socket\'s', async () => {
	const src = fs.readFileSync(new URL('../routes/push.mjs', import.meta.url), 'utf8');
	assert.doesNotMatch(src, /searchParams\.get\('token'\)/);
	assert.match(src, /'\/api\/push\/stream'[\s\S]*?\{ ctl: 'never' \}\]/);
});

test('a reader still backlogged at three pings in a row is closed (pings alone never reach the drop size)', async () => {
	const s = new AppStream({ pingMs: 5 });
	const res = { writableLength: 70 * 1024, destroyed: false, writableEnded: false, socket: null, killed: false,
		writeHead() {}, on() {}, write() {}, end() {}, destroy() { this.killed = true; this.destroyed = true; } };
	const token = 'c'.repeat(40);
	s.attach(token, { on() {} }, res);
	for (let i = 0; i < 100 && s.has(token); i++) await new Promise((r) => setTimeout(r, 5));
	assert.equal(s.has(token), false);
	assert.equal(res.killed, true);
	s.closeAll();
});
