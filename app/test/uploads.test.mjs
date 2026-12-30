// Big attachments (issue #169): a file streamed to POST /api/sessions/:id/uploads lands in the chat's uploads folder without being
// held in memory, a body over the cap or one that breaks off leaves nothing behind, /messages may name only a file of the chat's own
// folder, a paired machine gets a stored file a piece at a time read from disk, and file() streams a big file instead of reading it whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { promises as fsp } from 'node:fs';
import { streamUpload, saveFile } from '../lib/uploads.mjs';
import { safeName } from '../lib/chat.mjs';
import { RemoteMachine, PIECE } from '../lib/remote-machine.mjs';
import { file } from '../lib/http.mjs';

const SID = '11111111-2222-4333-8444-555555555555';
const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), 'uploads-test-'));
// a request-like stream: chunks, then optionally an error (the client went away)
const req = (chunks, { len, broken = false } = {}) => {
	const r = Readable.from((async function* () { for (const c of chunks) yield c; if (broken) throw new Error('aborted'); })());
	r.headers = len === undefined ? {} : { 'content-length': String(len) };
	return r;
};
const left = async (dataDir) => {
	const all = [];
	for (const d of ['.incoming', SID]) all.push(...(await fsp.readdir(path.join(dataDir, 'uploads', d)).catch(() => [])).map((f) => `${d}/${f}`));
	return all;
};

test('an upload is streamed into the chat folder and /messages can name it', async () => {
	const dataDir = await tmp();
	try {
		const big = Buffer.alloc(3 << 20, 7);
		const r = await streamUpload(req([big.subarray(0, 1 << 20), big.subarray(1 << 20)], { len: big.length }), { dataDir, sessionId: SID, name: 'clip one.mov', mediaType: 'video/quicktime', max: 4 << 20, safeName });
		assert.match(r.upload, /^[a-z0-9]+-\d+-clip-one\.mov$/);
		assert.deepEqual({ ...r, upload: undefined }, { upload: undefined, name: 'clip one.mov', mediaType: 'video/quicktime', size: big.length, url: `/uploads/${SID}/${r.upload}` });
		assert.ok((await fsp.readFile(path.join(dataDir, 'uploads', SID, r.upload))).equals(big));
		assert.deepEqual(await fsp.readdir(path.join(dataDir, 'uploads', '.incoming')), [], 'no temporary file left');
		const s = await saveFile(dataDir, SID, { name: 'clip one.mov', mediaType: 'video/quicktime', upload: r.upload }, 0, safeName);
		assert.equal(s.path, path.join(dataDir, 'uploads', SID, r.upload)); assert.equal(s.size, big.length); assert.equal(s.pages, null); assert.equal(s.url, r.url);
	} finally { await fsp.rm(dataDir, { recursive: true, force: true }); }
});

test('over the cap, by its length or by what arrives, and a broken-off upload leave nothing', async () => {
	const dataDir = await tmp();
	try {
		const o = { dataDir, sessionId: SID, name: 'a.bin', mediaType: '', max: 1000, safeName };
		await assert.rejects(streamUpload(req([Buffer.alloc(10)], { len: 5000 }), o), (e) => e.status === 413 && /a\.bin is over/.test(e.message));
		await assert.rejects(streamUpload(req([Buffer.alloc(600), Buffer.alloc(600)]), o), (e) => e.status === 413);
		await assert.rejects(streamUpload(req([Buffer.alloc(100)], { broken: true }), o), (e) => e.status === 400);
		await assert.rejects(streamUpload(req([Buffer.alloc(100)], { len: 900 }), o), (e) => e.status === 400 && /broke off/.test(e.message));
		await assert.rejects(streamUpload(req([Buffer.from('not a pdf')]), { ...o, name: 'x.pdf', mediaType: 'application/pdf' }), (e) => e.status === 415);
		assert.deepEqual(await left(dataDir), []);
	} finally { await fsp.rm(dataDir, { recursive: true, force: true }); }
});

test('a PDF is known by its first bytes; /messages names only a stored file of this chat', async () => {
	const dataDir = await tmp();
	try {
		const r = await streamUpload(req([Buffer.from('%PD'), Buffer.from('F-1.4 rest')]), { dataDir, sessionId: SID, name: 'paper', mediaType: '', max: 1 << 20, safeName });
		assert.match(r.upload, /-paper\.pdf$/); assert.equal(r.mediaType, 'application/pdf');
		const other = '99999999-2222-4333-8444-555555555555';
		await fsp.mkdir(path.join(dataDir, 'uploads', other), { recursive: true }); await fsp.writeFile(path.join(dataDir, 'uploads', other, 'abc-1-secret.txt'), 'x');
		for (const upload of ['../' + other + '/abc-1-secret.txt', '..', '.incoming', 'abc-1-../x', 5])
			await assert.rejects(saveFile(dataDir, SID, { name: 'n', mediaType: 'text/plain', upload }, 0, safeName), (e) => e.status === 400, String(upload));
		await assert.rejects(saveFile(dataDir, SID, { name: 'n', mediaType: 'text/plain', upload: 'abc-1-secret.txt' }, 0, safeName), (e) => e.status === 404);
		// the base64 form still works, and keeps its 20 MB cap
		const s = await saveFile(dataDir, SID, { name: 'n.txt', mediaType: 'text/plain', data: Buffer.from('hi').toString('base64') }, 2, safeName);
		assert.equal(await fsp.readFile(s.path, 'utf8'), 'hi');
		await assert.rejects(saveFile(dataDir, SID, { name: 'n.txt', mediaType: 'text/plain', data: Buffer.alloc((20 << 20) + 1).toString('base64') }, 3, safeName), (e) => e.status === 413);
	} finally { await fsp.rm(dataDir, { recursive: true, force: true }); }
});

test('a paired machine gets a stored file in pieces read from disk, never the whole file at once', async () => {
	const dataDir = await tmp();
	try {
		const abs = path.join(dataDir, 'big.bin'), size = PIECE * 2 + 123, data = Buffer.alloc(size);
		for (let i = 0; i < size; i += 4096) data[i] = (i / 4096) & 0xff;
		await fsp.writeFile(abs, data);
		const m = new RemoteMachine({ id: 'm1', machines: { online: new Set(['m1']), get: () => ({ name: 'Laptop' }) }, cacheRoot: dataDir, inAccount: (a, fn) => fn() });
		const got = [];
		m.call = async (method, args) => { got.push({ method, at: args.at, last: args.last, n: Buffer.from(args.data || '', 'base64').length, data: args.data }); return { path: '/remote/big.bin', ok: true }; };
		const placed = await m.place(SID, { name: 'big.bin', path: abs, url: '/uploads/x' });
		assert.equal(placed.path, '/remote/big.bin');
		assert.deepEqual(got.map((g) => [g.method, g.at, g.last, g.n]), [['upload.part', 0, false, PIECE], ['upload.part', PIECE, false, PIECE], ['upload.part', 2 * PIECE, true, 123]]);
		assert.ok(Buffer.concat(got.map((g) => Buffer.from(g.data, 'base64'))).equals(data));
		got.length = 0; await fsp.writeFile(abs, 'small');
		await m.place(SID, { name: 'small.txt', path: abs }); assert.deepEqual(got.map((g) => [g.method, g.n]), [['upload.put', 5]]);
	} finally { await fsp.rm(dataDir, { recursive: true, force: true }); }
});

test('file() streams a big file (an upload) with its length, and answers HEAD without a body', async () => {
	const dataDir = await tmp();
	const abs = path.join(dataDir, 'big.json'), data = Buffer.alloc((16 << 20) + 5, 0x61);
	await fsp.writeFile(abs, data);
	const srv = http.createServer((q, s) => file(s, abs).catch(() => { s.statusCode = 500; s.end(); }));
	await new Promise((r) => srv.listen(0, '127.0.0.1', r));
	try {
		const get = (method) => new Promise((resolve, reject) => {
			http.request({ host: '127.0.0.1', port: srv.address().port, method, headers: { 'accept-encoding': 'br, gzip' } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ res, body: Buffer.concat(c) })); }).on('error', reject).end();
		});
		const g = await get('GET');
		assert.equal(g.res.statusCode, 200); assert.equal(g.res.headers['content-encoding'], undefined, 'not compressed in memory');
		assert.equal(Number(g.res.headers['content-length']), data.length); assert.ok(g.body.equals(data));
		const hd = await get('HEAD'); assert.equal(hd.body.length, 0); assert.equal(Number(hd.res.headers['content-length']), data.length);
	} finally { srv.close(); await fsp.rm(dataDir, { recursive: true, force: true }); }
});
