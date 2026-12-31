// Wall power from Home Assistant (lib/wallpower.mjs): a fake HA on a free port, a token file, and the snapshot /api/host sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWallPower, wattsOf, meanWatts, powerRatePut } from '../lib/wallpower.mjs';
import { wallPowerConfig } from '../lib/config.mjs';

async function fakeHA() {
	const H = { token: 'tok-1', status: 200, state: { entity_id: 'sensor.plug_power', state: '169.7', attributes: { unit_of_measurement: 'W', friendly_name: 'Plug' }, last_updated: '2026-12-10T21:30:15Z', last_reported: '2026-12-10T21:30:15Z' }, hits: [], hang: false, extra: {} }; // extra: more entities by id (the host sub-meter)
	const srv = http.createServer((req, res) => {
		H.hits.push({ url: req.url, auth: req.headers.authorization });
		if (H.hang) return; // never answers
		if (req.headers.authorization !== `Bearer ${H.token}`) { res.writeHead(401); return res.end('401: Unauthorized'); }
		const id = req.url.replace('/api/states/', ''), st = id === 'sensor.plug_power' ? H.state : H.extra[id];
		if (!st) { res.writeHead(404); return res.end('{"message":"Entity not found."}'); }
		res.writeHead(id === 'sensor.plug_power' ? H.status : 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(st));
	});
	await new Promise((r) => srv.listen(0, '127.0.0.1', r));
	return { H, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
async function setup(t, over = {}) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wallpower-'));
	const ha = await fakeHA();
	// one hook, the server first: a history save still writing its .tmp can fail the rm (ENOTEMPTY), and a failed hook skips the ones after it, which left the server open and the file never exiting (issue #179)
	t.after(async () => { await ha.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
	const tokenFile = path.join(dir, 'ha-token'); await fs.writeFile(tokenFile, ha.H.token + '\n', { mode: 0o600 });
	let clock = Date.parse('2026-12-10T21:30:30Z');
	const logs = [];
	const wp = createWallPower({ cfg: { url: ha.url, entity: 'sensor.plug_power', tokenFile, pollMs: 60_000, staleMs: 300_000, ...over }, dataDir: dir, now: () => clock, log: (m) => logs.push(m) });
	return { wp, ha, dir, tokenFile, logs, tick: (ms) => { clock += ms; }, now: () => clock };
}

test('config: off unless URL, sensor and token file are all set; a bad entity id is refused', () => {
	assert.equal(wallPowerConfig({}).url, '');
	const c = wallPowerConfig({ WALL_POWER_URL: 'https://ha.example/', WALL_POWER_ENTITY: 'sensor.x_power', WALL_POWER_TOKEN_FILE: '/t', WALL_POWER_POLL_S: '1' });
	assert.deepEqual([c.url, c.entity, c.tokenFile, c.pollMs, c.staleMs], ['https://ha.example', 'sensor.x_power', '/t', 2000, 300_000]);
	assert.equal(wallPowerConfig({ WALL_POWER_ENTITY: 'sensor.x/../../api/config' }).entity, '');
	const off = createWallPower({ cfg: wallPowerConfig({}) });
	assert.equal(off.on, false); assert.equal(off.snapshot(), undefined);
	off.start(); off.stop(); // nothing to poll
});

test('wattsOf: W, kW, unavailable and non-power units', () => {
	assert.equal(wattsOf({ state: '170.5', attributes: { unit_of_measurement: 'W' } }), 170.5);
	assert.equal(wattsOf({ state: '0.2', attributes: { unit_of_measurement: 'kW' } }), 200);
	assert.equal(wattsOf({ state: 'unavailable', attributes: { unit_of_measurement: 'W' } }), null);
	assert.equal(wattsOf({ state: '125', attributes: { unit_of_measurement: 'V' } }), null);
	assert.equal(wattsOf(null), null);
});

test('meanWatts weights each value by how long it held', () => {
	assert.equal(meanWatts([[0, 100], [1000, 200]], 0, 2000), 150);
	assert.equal(meanWatts([[0, 100], [3000, 200]], 0, 4000), 125);
	assert.equal(meanWatts([], 0, 10), null);
	assert.equal(meanWatts([[0, 100], [10_000, 300]], 0, 11_000, 1000), 200, 'a gap longer than maxHold counts as unknown, not as 100 W');
});

test('reads the sensor with the token, never exposes it, and keeps one point per report', async (t) => {
	const { wp, ha, tick } = await setup(t);
	assert.equal(wp.snapshot(), null); // configured, not read yet: the page draws nothing
	await wp.poll();
	assert.equal(ha.H.hits[0].auth, 'Bearer tok-1');
	let s = wp.snapshot();
	assert.equal(s.w, 169.7); assert.equal(s.name, 'Plug'); assert.equal(s.entity, 'sensor.plug_power');
	assert.equal(s.age, 15); assert.equal(s.stale, false); assert.equal(s.error, null);
	assert.deepEqual(s.spark, [[Date.parse('2026-12-10T21:30:15Z'), 169.7]]);
	assert.ok(!JSON.stringify(s).includes('tok-1'), 'no token in the snapshot');
	await wp.poll(); assert.equal(wp.snapshot().spark.length, 1, 'the same report read twice is one point');
	ha.H.state = { ...ha.H.state, state: '210', last_reported: '2026-12-10T21:31:15Z' }; tick(60_000);
	await wp.poll(); s = wp.snapshot();
	assert.equal(s.w, 210); assert.equal(s.spark.length, 2);
	assert.equal(s.avg24, 177.8, '169.7 W held 60 s, then 210 W for 15 s'); // (169.7*60 + 210*15) / 75
});

test('stale when the plug stops reporting or HA stops answering; the last value is kept', async (t) => {
	const { wp, ha, tick } = await setup(t, { staleMs: 120_000 });
	await wp.poll();
	tick(200_000); await wp.poll(); // HA answers, but with the same old report
	let s = wp.snapshot(); assert.equal(s.stale, true); assert.equal(s.w, 169.7);
	ha.H.status = 500; await wp.poll(); s = wp.snapshot();
	assert.equal(s.error, 'HA answered 500'); assert.equal(s.w, 169.7);
	ha.H.status = 200; ha.H.state = { ...ha.H.state, last_reported: new Date(Date.parse('2026-12-10T21:30:30Z') + 200_000).toISOString() };
	await wp.poll(); s = wp.snapshot(); assert.equal(s.stale, false); assert.equal(s.error, null);
});

test('an unavailable sensor shows no watts but keeps its state word', async (t) => {
	const { wp, ha } = await setup(t);
	ha.H.state = { ...ha.H.state, state: 'unavailable' };
	await wp.poll(); const s = wp.snapshot();
	assert.equal(s.w, null); assert.equal(s.state, 'unavailable'); assert.deepEqual(s.spark, []);
});

test('a replaced token is picked up after a 401 without a restart', async (t) => {
	const { wp, ha, tokenFile } = await setup(t);
	await wp.poll();
	ha.H.token = 'tok-2'; await fs.writeFile(tokenFile, 'tok-2');
	ha.H.state = { ...ha.H.state, last_reported: '2026-12-10T21:30:25Z' };
	await wp.poll();
	assert.deepEqual(ha.H.hits.slice(-2).map((x) => x.auth), ['Bearer tok-1', 'Bearer tok-2']);
	assert.equal(wp.snapshot().error, null);
});

test('missing token file, unknown entity and an unreachable HA never throw', async (t) => {
	const a = await setup(t, { tokenFile: '/nonexistent/ha-token' });
	await a.wp.poll(); assert.equal(a.wp.snapshot(), null); assert.equal(a.wp.state.error, 'no token');
	const b = await setup(t, { entity: 'sensor.nope' });
	await b.wp.poll(); assert.equal(b.wp.state.error, 'entity not found');
	const c = await setup(t, { url: 'http://127.0.0.1:1' });
	await c.wp.poll(); assert.equal(c.wp.state.error, 'HA unreachable');
});

test('a hung HA times out and one read runs at a time', async (t) => {
	const { wp, ha } = await setup(t, { timeoutMs: 200 });
	ha.H.hang = true;
	const t0 = Date.now(); await Promise.all([wp.poll(), wp.poll()]);
	assert.ok(Date.now() - t0 < 2000);
	assert.equal(ha.H.hits.length, 1); assert.equal(wp.state.error, 'HA did not answer');
});

test('history is saved to the state folder and read back for the same sensor only', async (t) => {
	const { wp, dir, tick, ha, now } = await setup(t);
	await wp.poll();
	await new Promise((r) => setImmediate(r)); for (let i = 0; i < 50; i++) { try { await fs.access(path.join(dir, 'wall-power.json')); break; } catch { await new Promise((r) => setTimeout(r, 10)); } }
	const saved = JSON.parse(await fs.readFile(path.join(dir, 'wall-power.json'), 'utf8'));
	assert.equal(saved.entity, 'sensor.plug_power'); assert.equal(saved.points.length, 1);
	assert.equal((await fs.stat(path.join(dir, 'wall-power.json'))).mode & 0o777, 0o600);
	const again = createWallPower({ cfg: { url: ha.url, entity: 'sensor.plug_power', tokenFile: path.join(dir, 'ha-token'), pollMs: 60_000, staleMs: 300_000 }, dataDir: dir, now });
	ha.H.state = { ...ha.H.state, last_reported: '2026-12-10T21:31:15Z' }; tick(60_000);
	await again.poll(); assert.equal(again.snapshot().spark.length, 2);
	const other = createWallPower({ cfg: { url: ha.url, entity: 'sensor.other_power', tokenFile: path.join(dir, 'ha-token'), pollMs: 60_000, staleMs: 300_000 }, dataDir: dir, now });
	await other.poll(); assert.equal(other.state.points.length, 0);
});

test('powerRatePut: a price from 0 to 10 per kWh', () => {
	const P = {}, ev = {};
	powerRatePut(P, { powerRate: 0.4 }, ev); assert.equal(P.powerRate, 0.4); assert.equal(ev.powerRate, 0.4);
	powerRatePut(P, {}, ev); assert.equal(P.powerRate, 0.4);
	for (const bad of [-1, 11, '0.4', NaN]) assert.throws(() => powerRatePut(P, { powerRate: bad }, {}), /powerRate/);
});

test('sparkline keeps the point before its window; age never goes negative', async (t) => {
	const { wp, ha, tick } = await setup(t);
	await wp.poll(); // 21:30:15
	tick(40 * 60_000); ha.H.state = { ...ha.H.state, state: '200', last_reported: new Date(Date.parse('2026-12-10T21:30:30Z') + 40 * 60_000).toISOString() };
	await wp.poll();
	assert.deepEqual(wp.snapshot().spark.map((p) => p[1]), [169.7, 200], 'the 40-minute-old point is the value the window starts with');
	ha.H.state = { ...ha.H.state, last_reported: new Date(Date.parse('2026-12-10T21:30:30Z') + 40 * 60_000 + 5000).toISOString() }; // HA 5 s ahead of us
	await wp.poll(); assert.equal(wp.snapshot().age, 0);
});

test('config: host sub-meter and covers label; the host sensor cannot be the main one', () => {
	const base = { WALL_POWER_URL: 'https://ha.example', WALL_POWER_ENTITY: 'sensor.river_ac_output_power', WALL_POWER_TOKEN_FILE: '/t' };
	const c = wallPowerConfig({ ...base, WALL_POWER_HOST_ENTITY: 'sensor.host_power', WALL_POWER_COVERS: 'rack and network' });
	assert.equal(c.hostEntity, 'sensor.host_power'); assert.equal(c.covers, 'rack and network');
	assert.equal(wallPowerConfig({ ...base, WALL_POWER_HOST_ENTITY: 'sensor.river_ac_output_power' }).hostEntity, '', 'the same sensor twice would read as a split');
	assert.equal(wallPowerConfig({ ...base, WALL_POWER_HOST_ENTITY: 'switch.x' }).hostEntity, '');
	assert.equal(wallPowerConfig(base).hostEntity, ''); assert.equal(wallPowerConfig(base).covers, '');
});

test('host sub-meter: read beside the main sensor, never added to it, and its failure leaves the main reading alone', async (t) => {
	const { wp, ha } = await setup(t, { hostEntity: 'sensor.host_power', covers: 'rack and network' });
	ha.H.extra['sensor.host_power'] = { entity_id: 'sensor.host_power', state: '120.5', attributes: { unit_of_measurement: 'W', friendly_name: 'Host plug' }, last_reported: '2026-12-10T21:30:20Z' };
	await wp.poll(); let s = wp.snapshot();
	assert.equal(s.w, 169.7, 'the main reading is the main sensor alone'); assert.equal(s.covers, 'rack and network');
	assert.deepEqual({ ...s.host }, { w: 120.5, state: null, name: 'Host plug', entity: 'sensor.host_power', age: 10, stale: false, error: null });
	assert.equal(s.spark.length, 1, 'only the main sensor is recorded');
	delete ha.H.extra['sensor.host_power']; await wp.poll(); s = wp.snapshot();
	assert.equal(s.error, null); assert.equal(s.w, 169.7);
	assert.equal(s.host.w, 120.5, 'the last host value is kept'); assert.equal(s.host.error, 'entity not found');
	ha.H.extra['sensor.host_power'] = { entity_id: 'sensor.host_power', state: 'unavailable', attributes: { unit_of_measurement: 'W' }, last_reported: '2026-12-10T21:30:25Z' };
	await wp.poll(); s = wp.snapshot(); assert.equal(s.host.w, null); assert.equal(s.host.state, 'unavailable');
});

test('host sub-meter not configured: no host in the snapshot, one request per poll', async (t) => {
	const { wp, ha } = await setup(t);
	await wp.poll();
	assert.strictEqual(wp.snapshot().host, null); assert.equal(ha.H.hits.length, 1);
});

test('host sub-meter that never answers (mistyped entity) still shows, with its error', async (t) => {
	const { wp } = await setup(t, { hostEntity: 'sensor.typo_power' });
	await wp.poll(); const h = wp.snapshot().host;
	assert.equal(h.w, null); assert.equal(h.error, 'entity not found'); assert.equal(h.entity, 'sensor.typo_power');
	assert.equal(wp.snapshot().error, null, 'the main reading is untouched');
});
