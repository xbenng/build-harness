// Store and the state-file helpers: a failed write never throws out of the timer, and a bad file is set aside, not a boot crash.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, statSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Store, loadStateSync, writeJsonAtomic } from '../lib/store.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'store-test-'));
test.after(() => { try { chmodSync(path.join(dir, 'ro'), 0o700); } catch {} rmSync(dir, { recursive: true, force: true }); });

test('loadStateSync: missing gives the fallback, a bad file is set aside', () => {
	assert.deepEqual(loadStateSync(path.join(dir, 'none.json'), { a: 1 }).data, { a: 1 });
	const f = path.join(dir, 'bad.json'); writeFileSync(f, '{"x": ');
	assert.deepEqual(loadStateSync(f, {}).data, {});
	const kept = readdirSync(dir).filter((n) => n.startsWith('bad.json.corrupt-'));
	assert.equal(kept.length, 1); assert.equal(readFileSync(path.join(dir, kept[0]), 'utf8'), '{"x": ');
	assert.deepEqual(loadStateSync(f, { z: 1 }).data, { z: 1 }); // moved away, so now simply missing
});

test('writeJsonAtomic: mode, and no tmp file left behind on failure', () => {
	const f = path.join(dir, 'w.json'); writeJsonAtomic(f, { a: 1 }, 0o600);
	assert.equal(statSync(f).mode & 0o777, 0o600); assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { a: 1 });
	assert.throws(() => writeJsonAtomic(path.join(dir, 'nodir', 'x.json'), {}));
});

test('Store.flush: an unwritable directory is logged and retried, never thrown', async (t) => {
	if (process.getuid?.() === 0) return t.skip('root can write anywhere');
	const ro = path.join(dir, 'ro'); mkdirSync(ro);
	const s = new Store(path.join(ro, 'state.json'));
	s.upsertSession('s1', { title: 'x' }); s.flush(); // writes fine
	chmodSync(ro, 0o500);
	assert.equal(s.flush(), false); // does not throw
	assert.equal(s.failed, true);
	assert.deepEqual(readdirSync(ro).filter((n) => n.endsWith('.tmp')), []);
	chmodSync(ro, 0o700);
	assert.equal(s.flush(), true); assert.equal(s.failed, false);
	clearTimeout(s.timer);
	assert.equal(JSON.parse(readFileSync(path.join(ro, 'state.json'), 'utf8')).sessions.s1.title, 'x');
});

test('Store: a corrupt file at boot starts empty and keeps the old one aside', () => {
	const f = path.join(dir, 'boot.json'); writeFileSync(f, 'garbage');
	const s = new Store(f); assert.deepEqual(s.data.sessions, {});
	assert.equal(readdirSync(dir).filter((n) => n.startsWith('boot.json.corrupt-')).length, 1);
});
