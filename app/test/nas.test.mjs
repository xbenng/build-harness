import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { probe, nasStat, nasAccess, nasRealpath, probeStats, DirCache, MAX_PROBES } from '../lib/nas.mjs';

test('nasStat / nasAccess / nasRealpath answer from the real disk', async () => {
	const d = mkdtempSync(path.join(tmpdir(), 'nas-'));
	assert.equal((await nasStat(d)).ok, true);
	assert.equal((await nasAccess(d)).ok, true);
	assert.equal((await nasRealpath(d)).ok, true);
	const gone = await nasAccess(path.join(d, 'nope'));
	assert.equal(gone.ok, false); assert.equal(gone.err.code, 'ENOENT');
	rmSync(d, { recursive: true });
});

test('a hung call times out, is shared per key, and the cap refuses extra probes', async () => {
	let calls = 0, release; const hang = new Promise((r) => { release = r; });
	const fn = () => { calls++; return hang; };
	const [a, b] = await Promise.all([probe('k1', fn, 30), probe('k1', fn, 30)]);
	assert.equal(a.timedOut, true); assert.equal(b.timedOut, true); assert.equal(calls, 1); // one outstanding call per key
	assert.equal(probeStats().active, 1); // still pinned
	probe('k2', fn, 30).catch(() => {}); // second slot (the last one general callers may use; one is reserved for secret checks)
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(probeStats().active, MAX_PROBES - 1);
	const over = await probe('k3', fn, 30);
	assert.equal(over.busy, true); assert.equal(calls, MAX_PROBES - 1);
	release(); await new Promise((r) => setTimeout(r, 20));
	assert.equal(probeStats().active, 0);
});

test('DirCache: unknown shows, then follows the disk, and a timeout keeps the last answer', async () => {
	const d = mkdtempSync(path.join(tmpdir(), 'nas-'));
	let mode = 'real';
	const c = new DirCache({ ttlMs: 10, timeoutMs: 20, check: (p, o) => (mode === 'real' ? nasAccess(p, o) : Promise.resolve({ ok: false, timedOut: true })) });
	assert.equal(c.has(d), true); // unknown: shown
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(c.has(path.join(d, 'x')), true);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(c.has(path.join(d, 'x')), false); // learned: gone
	mode = 'stall';
	await new Promise((r) => setTimeout(r, 30));
	c.has(d); await new Promise((r) => setTimeout(r, 30));
	assert.equal(c.has(d), true);
	assert.equal(c.has(path.join(d, 'x')), false); // last answer kept through a stall
	rmSync(d, { recursive: true });
});

import { findNasRoots, onNas, setNasRoots } from '../lib/nas.mjs';
import { symlinkSync, mkdirSync } from 'node:fs';

test('onNas: /mnt paths and a home symlink into /mnt count as NAS', () => {
	const home = mkdtempSync(path.join(tmpdir(), 'nas-home-'));
	symlinkSync('/mnt/data/projects', path.join(home, 'workspace'));
	symlinkSync('/etc', path.join(home, 'etc-link'));
	mkdirSync(path.join(home, 'plain'));
	const roots = findNasRoots(home, '/mnt/data/projects');
	assert.ok(roots.includes(path.join(home, 'workspace')));
	assert.ok(!roots.includes(path.join(home, 'etc-link')));
	assert.ok(!roots.includes(path.join(home, 'plain')));
	setNasRoots(roots);
	assert.equal(onNas(path.join(home, 'workspace', 'a', 'b.txt')), true);
	assert.equal(onNas(path.join(home, 'workspace')), true);
	assert.equal(onNas(path.join(home, 'workspacex', 'a')), false);
	assert.equal(onNas(path.join(home, 'plain', 'a')), false);
	assert.equal(onNas('/mnt/x/y'), true);
	assert.equal(onNas('/tmp/x'), false);
	setNasRoots(findNasRoots());
	rmSync(home, { recursive: true });
});

test('cap: general probes leave the reserved slot; secret checks queue FIFO and get a freed slot at once', async () => {
	const rel = []; const hang = () => new Promise((r) => rel.push(r));
	for (let i = 0; i < MAX_PROBES - 1; i++) probe('g' + i, hang, 10).catch(() => {});
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(probeStats().active, MAX_PROBES - 1);
	assert.equal((await probe('gx', hang, 10)).busy, true); // general refused: slot reserved
	const order = [];
	const s0 = probe('s0', hang, 1000, { secret: true, waitMs: 400 }).then((r) => order.push('s0'));
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(probeStats().active, MAX_PROBES);
	const t0 = Date.now(); let got1, got2;
	const s1 = probe('s1', async () => { got1 = Date.now() - t0; order.push('s1'); }, 1000, { secret: true, waitMs: 400 });
	const s2 = probe('s2', async () => { got2 = Date.now() - t0; order.push('s2'); }, 1000, { secret: true, waitMs: 400 });
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(probeStats().waiting, 2);
	assert.ok(probeStats().active <= MAX_PROBES);
	rel[rel.length - 1](); // free the secret's slot
	await Promise.all([s0, s1, s2]);
	assert.ok(got1 < 100 && got2 < 100, `handoff fast (${got1}, ${got2})`);
	assert.deepEqual(order.filter((x) => x !== 's0'), ['s1', 's2']);
	// wait cap: a secret check gives up as busy after waitMs
	for (const r of rel) r();
	await new Promise((r) => setTimeout(r, 10));
	for (let i = 0; i < MAX_PROBES; i++) probe('h' + i, hang, 10, { secret: true }).catch(() => {});
	await new Promise((r) => setTimeout(r, 5));
	const t1 = Date.now(), w = await probe('late', hang, 1000, { secret: true, waitMs: 60 });
	assert.equal(w.busy, true); assert.ok(Date.now() - t1 >= 55 && Date.now() - t1 < 300);
});
