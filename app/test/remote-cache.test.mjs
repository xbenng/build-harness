// lib/remote-cache.mjs: local copies of files on other machines for the previews that need one (office, PDF pages, pictures).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createRemoteCache } from '../lib/remote-cache.mjs';

const tmp = () => fsp.mkdtemp(path.join(os.tmpdir(), 'remote-cache-'));
const writer = (bytes) => { let n = 0; const fetch = async (ws) => { n++; ws.end(bytes); }; return { fetch, count: () => n }; };

test('a copy is fetched once per size and mtime, shared by asks at the same time, and a changed file is a new copy', async () => {
	const dir = await tmp();
	try {
		const c = createRemoteCache({ dir });
		const w = writer(Buffer.from('hello'));
		const [a, b] = await Promise.all([c.copy({ where: 'machine:m1:/x/a.pdf', size: 5, mtime: 1000, ext: 'pdf' }, w.fetch), c.copy({ where: 'machine:m1:/x/a.pdf', size: 5, mtime: 1000, ext: 'pdf' }, w.fetch)]);
		assert.equal(a, b); assert.equal(w.count(), 1, 'two asks at once fetch once');
		assert.ok(a.endsWith('.pdf'), 'the extension is kept for LibreOffice and the picture code');
		assert.equal(await fsp.readFile(a, 'utf8'), 'hello');
		assert.equal(await c.copy({ where: 'machine:m1:/x/a.pdf', size: 5, mtime: 1000, ext: 'pdf' }, w.fetch), a); assert.equal(w.count(), 1, 'a later ask reuses the copy');
		const w2 = writer(Buffer.from('hello!'));
		const d = await c.copy({ where: 'machine:m1:/x/a.pdf', size: 6, mtime: 2000, ext: 'pdf' }, w2.fetch);
		assert.notEqual(d, a); assert.equal(await fsp.readFile(d, 'utf8'), 'hello!');
		// a fresh cache over the same folder finds the copies made before (a restart)
		const c2 = createRemoteCache({ dir }); const w3 = writer(Buffer.from('nope!'));
		assert.equal(await c2.copy({ where: 'machine:m1:/x/a.pdf', size: 5, mtime: 1000, ext: 'pdf' }, w3.fetch), a); assert.equal(w3.count(), 0);
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('a copy cut short is an error and leaves nothing; a file over the limit is not copied; the folder is trimmed oldest first', async () => {
	const dir = await tmp();
	try {
		const c = createRemoteCache({ dir, maxFile: 10, maxBytes: 12, inUseMs: 0 });
		await assert.rejects(c.copy({ where: 'ssh:h:/a', size: 8, mtime: 1 }, async (ws) => { ws.end('abc'); }), /3 of 8 bytes/);
		await assert.rejects(c.copy({ where: 'ssh:h:/a', size: 8, mtime: 1 }, async () => { throw Object.assign(new Error('host unreachable'), { status: 502 }); }), /unreachable/);
		assert.deepEqual(await fsp.readdir(dir), [], 'no .part files and no copy left behind');
		assert.equal(await c.copy({ where: 'ssh:h:/big', size: 11, mtime: 1 }, writer(Buffer.alloc(11)).fetch), null);
		const one = await c.copy({ where: 'ssh:h:/1', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		await new Promise((r) => setTimeout(r, 5));
		const two = await c.copy({ where: 'ssh:h:/2', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		await new Promise((r) => setTimeout(r, 5));
		const three = await c.copy({ where: 'ssh:h:/3', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		const left = await fsp.readdir(dir);
		assert.ok(!left.includes(path.basename(one)), 'the oldest copy went'); assert.ok(left.includes(path.basename(two)) && left.includes(path.basename(three)));
		// a .part left by a restart is cleared when a new cache first copies
		await fsp.writeFile(path.join(dir, 'x.123.part'), 'half');
		await createRemoteCache({ dir }).copy({ where: 'ssh:h:/4', size: 1, mtime: 1 }, writer(Buffer.from('z')).fetch);
		assert.ok(!(await fsp.readdir(dir)).some((n) => n.endsWith('.part')));
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});

test('a copy in use is not trimmed; a write that fails mid-fetch is an error, not an unhandled rejection', async () => {
	const dir = await tmp();
	const unhandled = []; const on = (e) => unhandled.push(e); process.on('unhandledRejection', on);
	try {
		const c = createRemoteCache({ dir, maxFile: 10, maxBytes: 12, inUseMs: 60_000 });
		const one = await c.copy({ where: 'ssh:h:/1', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		const two = await c.copy({ where: 'ssh:h:/2', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		const three = await c.copy({ where: 'ssh:h:/3', size: 6, mtime: 1 }, writer(Buffer.alloc(6)).fetch);
		for (const f of [one, two, three]) await fsp.access(f); // all kept: each was handed out within the last minute
		await assert.rejects(c.copy({ where: 'ssh:h:/bad', size: 4, mtime: 1 }, async (ws) => { ws.destroy(new Error('no space left on device')); }), /no space|bytes/);
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(unhandled.length, 0, String(unhandled[0]));
		assert.ok(!(await fsp.readdir(dir)).some((n) => n.endsWith('.part')));
		assert.equal((await fsp.stat(dir)).mode & 0o777, 0o700, 'the folder is this user\'s only');
	} finally { process.off('unhandledRejection', on); await fsp.rm(dir, { recursive: true, force: true }); }
});
