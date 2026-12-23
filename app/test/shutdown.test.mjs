// lib/shutdown.mjs: the stop waits for background writers (capped), a crash records working chats synchronously, guard() logs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { guard, drainWriters, crashRecord, crashStop, CRASH_FILE } from '../lib/shutdown.mjs';

test('guard logs a throw and a rejection, never throws', async () => {
	const logs = [];
	const log = (...a) => logs.push(a.join(' '));
	assert.equal(guard('t', () => { throw new Error('boom'); }, log)(), undefined);
	assert.equal(guard('t', (x) => x * 2, log)(21), 42);
	await guard('t', async () => { throw new Error('later'); }, log)().catch(() => {});
	await new Promise((r) => setImmediate(r));
	assert.ok(logs.some((l) => l.includes('[t]') && l.includes('boom')));
	assert.ok(logs.some((l) => l.includes('later')));
});

test('drainWriters waits for every writer, and names the late ones at the cap', async () => {
	const logs = [], log = (m) => logs.push(m);
	let done = 0;
	const slow = (ms) => () => new Promise((r) => setTimeout(() => { done++; r(); }, ms));
	assert.deepEqual(await drainWriters([['a', slow(5)], ['b', slow(10)], ['c', () => undefined]], { capMs: 1000, log }), []);
	assert.equal(done, 2);
	const t0 = Date.now();
	const late = await drainWriters([['quick', slow(1)], ['stuck', () => new Promise(() => {})], ['throws', () => { throw new Error('x'); }], ['rejects', () => Promise.reject(new Error('y'))]], { capMs: 60, log });
	assert.deepEqual(late, ['stuck']);
	assert.ok(Date.now() - t0 < 1000);
	assert.ok(logs.some((m) => m.includes('throws: x')) && logs.some((m) => m.includes('rejects: y')) && logs.some((m) => m.includes('stuck')));
});

function fakes({ createThrows = false } = {}) {
	const created = [];
	const views = new Map([
		['aaaaaaaa-1', { id: 'aaaaaaaa-1', live: { working: true, lastActivity: 2 }, queued: [], status: () => ({ title: 'Working one' }) }],
		['bbbbbbbb-2', { id: 'bbbbbbbb-2', live: { working: false, pending: new Map() }, queued: [] }],
		['cccccccc-3', { id: 'cccccccc-3', live: { working: true, lastActivity: 1 }, queued: [] }],
	]);
	let flushed = 0;
	const chat = { views, store: { session: () => null, flush: () => { flushed++; } } };
	const wakes = {
		waiting: (id) => (id === 'cccccccc-3' ? [{ when: { after_restart: true } }] : []), // already hooked: not twice
		create: (id, input, opts) => { if (createThrows) throw new Error('full'); created.push({ id, input, opts }); return Promise.resolve({ id: 'w1' }); },
	};
	return { chat, wakes, created, flushed: () => flushed };
}

test('crashRecord gives working chats an after-restart wake, writes the record, flushes the store', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'shutdown-test-'));
	try {
		const f = fakes(), logs = [];
		const rec = crashRecord({ err: new Error('bad timer'), origin: 'uncaughtException', chat: f.chat, wakes: f.wakes, dataDir: dir, log: (...a) => logs.push(a.join(' ')) });
		assert.deepEqual(f.created.map((c) => c.id), ['aaaaaaaa-1']);
		assert.equal(f.created[0].input.after_restart, true);
		assert.match(f.created[0].input.message, /stopped on an error/);
		assert.equal(f.created[0].opts.by, 'restart');
		assert.equal(f.flushed(), 1);
		const disk = JSON.parse(readFileSync(path.join(dir, CRASH_FILE), 'utf8'));
		assert.equal(disk.chats[0].title, 'Working one');
		assert.match(disk.error, /bad timer/);
		assert.equal(rec.origin, 'uncaughtException');
		assert.ok(logs.some((l) => l.includes('bad timer')));
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('crashRecord never throws: a failing create, an unwritable folder', () => {
	const f = fakes({ createThrows: true });
	const rec = crashRecord({ err: 'x', chat: f.chat, wakes: f.wakes, dataDir: '/nonexistent/dir', log: () => {} });
	assert.equal(rec.chats.length, 0);
	assert.equal(rec.failed[0].id, 'aaaaaaaa-1');
	assert.equal(f.flushed(), 1);
});

test('crashStop exits 1 once; a second error while it runs exits at once', () => {
	const f = fakes(), codes = [];
	const dir = mkdtempSync(path.join(tmpdir(), 'shutdown-test-'));
	try {
		const h = crashStop({ chat: f.chat, wakes: f.wakes, dataDir: dir, log: () => {} }, (c) => codes.push(c));
		h(new Error('one'), 'uncaughtException');
		h(new Error('two'), 'uncaughtException');
		assert.deepEqual(codes, [1, 1]);
		assert.equal(f.created.length, 1);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
