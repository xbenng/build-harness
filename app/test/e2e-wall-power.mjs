// node test/e2e-wall-power.mjs: the wall-power meter end to end (lib/wallpower.mjs, js/wallpower.js). Self-contained: it starts a fake
// Home Assistant on a free port and a throwaway instance pointed at it (test/instance.sh), then checks
// - /api/host carries `power` from the fake sensor, never the token;
// - desktop and phone: a fourth "Wall" cell with a sparkline, the bar no taller than without it, the panel opening on a click / tap
//   (not hostmon), closing on Esc, a click outside or a second tap; stale and unavailable readings; no `power` = three cells as before.
// Ends with instance.sh stop. Screenshots go to $SHOTS when set (for the commit / Ben), else nowhere.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';

const run = promisify(execFile), HERE = import.meta.dirname, SHOTS = process.env.SHOTS || '';
const TOKEN = 'e2e-token-' + Math.random().toString(36).slice(2);
const now = Date.now();
let reading = { state: '172.4', at: now - 20_000 };
const ha = http.createServer((req, res) => {
	if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); return res.end(); }
	if (req.url !== '/api/states/sensor.rack_power') { res.writeHead(404); return res.end('{}'); }
	res.writeHead(200, { 'content-type': 'application/json' });
	res.end(JSON.stringify({ entity_id: 'sensor.rack_power', state: reading.state, attributes: { unit_of_measurement: 'W', friendly_name: 'Rack plug' }, last_updated: new Date(reading.at).toISOString(), last_reported: new Date(reading.at).toISOString() }));
});
await new Promise((r) => ha.listen(0, '127.0.0.1', r));
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'e2e-wallpower-'));
const tokenFile = path.join(tmp, 'ha-token'); await fs.writeFile(tokenFile, TOKEN, { mode: 0o600 });
// half an hour of points for the canned payloads below
const seed = Array.from({ length: 30 }, (_, i) => [now - (30 - i) * 60_000, 150 + (i % 7) * 12]);
const { stdout } = await run(path.join(HERE, 'instance.sh'), ['start', `WALL_POWER_URL=http://127.0.0.1:${ha.address().port}`, 'WALL_POWER_ENTITY=sensor.rack_power', `WALL_POWER_TOKEN_FILE=${tokenFile}`, 'WALL_POWER_POLL_S=2']);
const env = Object.fromEntries([...stdout.matchAll(/(?:export )?(BASE|D|PORT)=['"]?([^'"\s;]+)/g)].map((m) => [m[1], m[2]]));
const BASE = env.BASE, D = env.D;
let browser;
try {
	const api = async () => (await fetch(BASE + '/api/host')).json();
	let host = await waitFor(async () => { const j = await api(); return j.power ? j : null; }, { timeout: 8000, every: 200 });
	check('server: /api/host carries the sensor', host?.power?.w === 172.4 && host.power.entity === 'sensor.rack_power' && host.power.name === 'Rack plug', JSON.stringify(host?.power));
	check('server: the token never reaches the page', !JSON.stringify(host).includes(TOKEN));
	reading = { state: '238.0', at: Date.now() - 1000 };
	host = await waitFor(async () => { const j = await api(); return j.power?.w === 238 ? j : null; }, { timeout: 8000, every: 200 });
	check('server: a new report is a second sparkline point', host?.power?.spark?.length === 2, JSON.stringify(host?.power?.spark));
	check('server: the history file is written in the state folder, mode 600', ((await fs.stat(path.join(D, 'data', 'wall-power.json')).catch(() => null))?.mode & 0o777) === 0o600);

	browser = await launch();
	// a canned power payload, so the page checks do not depend on timing (stale, unavailable, none)
	const canned = (over = {}) => ({ w: 172.4, state: null, at: Date.now() - 40_000, age: 40, stale: false, error: null, entity: 'sensor.rack_power', name: 'Rack plug', spark: seed, avg24: 181.3, span: 30, cpuW: 69, gpuW: 41, rate: null, ...over });
	async function open(kind, power) {
		const c = await ctx(browser, kind), page = await c.newPage(), errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		let p = power;
		await page.route('**/api/host', async (route) => { const res = await route.fetch(); const j = await res.json(); if (p === undefined) delete j.power; else j.power = typeof p === 'function' ? p() : p; await route.fulfill({ response: res, json: j }); });
		await page.goto(BASE + '/#/');
		await page.waitForSelector('#hostbar:not([hidden])', { timeout: 10_000 });
		return { c, page, errors, set: (v) => { p = v; } };
	}
	const cells = (page) => page.evaluate(() => [...document.querySelectorAll('#hostbar > .hm')].map((n) => n.querySelector('.utext').textContent));
	const barH = (page) => page.evaluate(() => document.getElementById('hostbar').getBoundingClientRect().height);
	const isOpen = (page) => page.evaluate(() => document.getElementById('hostbar').classList.contains('pwopen') && getComputedStyle(document.querySelector('#hostbar .pwdetail')).display === 'block');

	for (const kind of ['desktop', 'phone']) {
		// without power: exactly the old three-cell bar
		const a = await open(kind, undefined);
		await a.page.waitForTimeout(300);
		const plain = await cells(a.page), plainH = await barH(a.page), plainCols = await a.page.evaluate(() => getComputedStyle(document.getElementById('hostbar')).gridTemplateColumns.split(' ').length);
		check(`${kind}: no power = no Wall cell, no fourth column`, !plain.some((t) => t.startsWith('Wall')) && plainCols === plain.length && !(await a.page.$('#hostbar .pwdetail')), `${plain} cols ${plainCols}`);
		await a.c.close();

		const b = await open(kind, canned());
		await b.page.waitForSelector('#hostbar .pw');
		const withPw = await cells(b.page), h2 = await barH(b.page);
		check(`${kind}: a Wall cell after the meters`, withPw[withPw.length - 1].replace(/\s/g, '') === 'Wall172W' && withPw.length === plain.length + 1, withPw.join(' | '));
		check(`${kind}: four columns`, await b.page.evaluate(() => getComputedStyle(document.getElementById('hostbar')).gridTemplateColumns.split(' ').length) === withPw.length);
		check(`${kind}: the bar is no taller with the Wall cell`, Math.abs(h2 - plainH) < 0.5, `${plainH} -> ${h2}`);
		check(`${kind}: sparkline drawn`, await b.page.evaluate(() => (document.querySelector('#hostbar .pw .pwspark path')?.getAttribute('d') || '').length > 20));
		const fits = await b.page.evaluate(() => { const c = document.querySelector('#hostbar .pw .utext'); return c.scrollWidth <= c.clientWidth + 1; });
		check(`${kind}: label and value fit their column`, fits);
		const title = await b.page.getAttribute('#hostbar .pw', 'title');
		check(`${kind}: hover title has wall, CPU, GPU and source`, /Wall 172\u202fW/.test(title) && /CPU package ≈ 69/.test(title) && /GPU card ≈ 41/.test(title) && /Rack plug/.test(title), title);
		// open: a click (desktop) or a tap (phone), never a hostmon tab
		let popups = 0; b.c.on('page', () => popups++);
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.click('#hostbar .pw');
		check(`${kind}: tap/click opens the panel`, await waitFor(() => isOpen(b.page), { timeout: 2000 }));
		check(`${kind}: and does not open hostmon`, popups === 0 && new URL(b.page.url()).origin === BASE);
		const txt = await b.page.textContent('#hostbar .pwdetail');
		check(`${kind}: panel lists wall, CPU, GPU, the rest, the average and the source`, ['Wall', 'CPU package', 'GPU card', 'Everything else', 'Average (30 min)', 'sensor.rack_power', 'reported 40 s ago', 'Set electricity price'].every((s) => txt.includes(s)), txt);
		check(`${kind}: the bar still has the same height with the panel open`, Math.abs((await barH(b.page)) - plainH) < 0.5);
		if (SHOTS) await b.page.screenshot({ path: path.join(SHOTS, `wall-power-${kind}-open.png`), clip: await b.page.evaluate(() => { const r = document.getElementById('hostbar').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 230), width: Math.min(innerWidth, r.right + 10), height: r.height + 240 }; }) });
		// repaints every 3 s keep it open
		await b.page.waitForTimeout(3300);
		check(`${kind}: stays open across a repaint`, await isOpen(b.page));
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.keyboard.press('Escape');
		check(`${kind}: ${kind === 'phone' ? 'a second tap' : 'Esc'} closes it`, await waitFor(async () => !(await isOpen(b.page)), { timeout: 2000 }));
		if (kind === 'desktop') {
			await b.page.focus('#hostbar .pw'); await b.page.waitForTimeout(3300);
			check('desktop: keyboard focus survives a repaint', await b.page.evaluate(() => document.activeElement?.classList.contains('pw')));
			await b.page.keyboard.press('Enter');
			check('desktop: Enter on the focused cell opens it', await waitFor(() => isOpen(b.page), { timeout: 2000 }));
			await b.page.mouse.click(700, 300);
			check('desktop: a click outside closes it', await waitFor(async () => !(await isOpen(b.page)), { timeout: 2000 }));
		}
		// a price: cost per day in the panel
		b.set(canned({ rate: 0.4 })); await b.page.waitForTimeout(3300);
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.click('#hostbar .pw');
		await waitFor(() => isOpen(b.page), { timeout: 2000 });
		const cost = await b.page.textContent('#hostbar .pwdetail');
		check(`${kind}: with a price the panel shows the cost per day`, cost.includes('Cost≈ $1.74/day'), cost);
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.keyboard.press('Escape'); // Esc on a phone also closes the drawer
		// a host sub-meter inside the main one (UPS output + the host's own plug): the panel splits, never sums
		b.set(canned({ w: 300, covers: 'rack and network', host: { w: 215, state: null, name: 'Host plug', entity: 'sensor.host_power', age: 20, stale: false, error: null } })); await b.page.waitForTimeout(3300);
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.click('#hostbar .pw');
		await waitFor(() => isOpen(b.page), { timeout: 2000 });
		const split = (await b.page.textContent('#hostbar .pwdetail')).replace(/\u202f/g, ' ');
		check(`${kind}: with a host sub-meter the panel splits wall into host and everything else`, ['Wall power · rack and network', 'Wall300 W', 'This host215 W', 'Rest of the host≈ 105 W', 'Everything else≈ 85 W', 'sensor.host_power'].every((x) => split.includes(x)), split);
		check(`${kind}: the cell still shows the main reading`, (await cells(b.page)).at(-1).replace(/\s/g, '') === 'Wall300W');
		if (SHOTS) await b.page.screenshot({ path: path.join(SHOTS, `wall-power-${kind}-split.png`), clip: await b.page.evaluate(() => { const r = document.getElementById('hostbar').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 300), width: Math.min(innerWidth, r.right + 10), height: r.height + 310 }; }) });
		if (kind === 'phone') await b.page.tap('#hostbar .pw'); else await b.page.keyboard.press('Escape');
		// stale and unavailable
		b.set(canned({ stale: true, age: 900 })); await b.page.waitForTimeout(3300);
		check(`${kind}: stale reading is dimmed`, await b.page.evaluate(() => document.querySelector('#hostbar .pw').classList.contains('stale')));
		b.set(canned({ w: null, state: 'unavailable', spark: [] })); await b.page.waitForTimeout(3300);
		check(`${kind}: unavailable sensor shows a dash`, (await cells(b.page)).at(-1).replace(/\s/g, '') === 'Wall–');
		if (SHOTS) await b.page.screenshot({ path: path.join(SHOTS, `wall-power-${kind}-bar.png`) });
		// power going away (HA config removed) takes the column back out
		b.set(undefined); await b.page.waitForTimeout(3300);
		check(`${kind}: no power again = three cells again`, (await cells(b.page)).length === plain.length && !(await b.page.$('#hostbar .pwdetail')));
		check(`${kind}: no page errors`, b.errors.length === 0, b.errors.join(' | '));
		await b.c.close();
	}
	// the price is a shared pref
	const put = await fetch(BASE + '/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ powerRate: 0.31 }) });
	check('prefs: powerRate saves', put.ok && (await api()).power?.rate === 0.31);
	const bad = await fetch(BASE + '/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ powerRate: 99 }) });
	check('prefs: an out-of-range price is refused', bad.status === 400);
} finally {
	await browser?.close();
	await new Promise((r) => { ha.closeAllConnections(); ha.close(r); });
	if (D) await run(path.join(HERE, 'instance.sh'), ['stop', D]).catch((e) => console.log('instance stop:', e.message));
	await fs.rm(tmp, { recursive: true, force: true });
}
summary();
