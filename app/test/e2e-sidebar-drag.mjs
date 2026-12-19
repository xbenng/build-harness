// Drag to pin and move (Ben, 2026-12-02: "should be able to drag from projects filter bar to make a new section", "dragging a chat to a
// project section should move it respectively"; js/sidebar-drag.js): a folder chip dragged into the list pins that project as a group
// (an already pinned one moves its group), a group header drags to reorder, a chat row dragged onto a group moves the chat there (a shut
// group springs open when hovered), a chat dropped in the Pinned area is pinned there, Esc / letting go outside cancels, and the old
// gestures still work (tap opens, a click picks the chip, hold and release opens the menu, swipe right arms archive).
// Desktop with the mouse, phone with touch through CDP (press and hold, then move).
// node app/test/e2e-sidebar-drag.mjs <throwaway base> <its scratch dir>
// Writes short transcripts in <scratch>/dd?-alpha ... (cleanup.mjs removes them).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? path.join(process.env.PLAYWRIGHT_DIR, 'playwright') : 'playwright');
const [BASE, SCR] = process.argv.slice(2);
if (!BASE || !SCR) throw new Error('usage: e2e-sidebar-drag.mjs <base> <scratch dir>');
const exe = SHELL_EXE;
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const root = fs.realpathSync(SCR);
const write = (project, word, k) => {
	const cwd = path.join(root, project); fs.mkdirSync(cwd, { recursive: true });
	const dir = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
	const id = randomUUID(); let parent = null, t = Date.now() - 60_000 * (k + 1); const lines = [];
	const add = (type, message, extra = {}) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: `ddx ${word}` }] }, { origin: { kind: 'human' } });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `ok ${word}` }] });
	fs.writeFileSync(path.join(dir, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
};
const api = async (method, p, body, raw = false) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (raw) return r; if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
const list = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions;
const pref = async () => (await api('GET', '/api/prefs')).pinnedProjects || [];

const b = await chromium.launch({ executablePath: exe });
const errs = [];
for (const [name, vp, phone] of [['desktop', { width: 1280, height: 2600 }, false], ['phone', { width: 390, height: 2600 }, true]]) {
	const T = phone ? 'p' : 'd', P = (n) => `dd${T}-${n}`; // projects of this layout
	const al = ['a1', 'a2', 'a3'].map((w, k) => write(P('alpha'), w, k)), be = ['b1', 'b2'].map((w, k) => write(P('beta'), w, 10 + k)), ga = ['g1', 'g2'].map((w, k) => write(P('gamma'), w, 20 + k));
	const de = ['d1', 'd2', 'd3'].map((w, k) => write(P('delta'), w, 30 + k)), ep = ['e1', 'e2', 'e3'].map((w, k) => write(P('eps'), w, 40 + k));
	await wait(4500); // the server's list cache
	await api('PATCH', `/api/sessions/${de[0]}`, { pinned: true }); // P1: the pinned chat
	await api('PUT', '/api/prefs', { pinnedProjects: [P('alpha'), P('beta')], tab: 'test' });
	const ctx = await b.newContext({ viewport: vp, isMobile: phone, hasTouch: phone });
	const p = await ctx.newPage();
	p.on('pageerror', (e) => { errs.push(`${name}: ${e.message}`); console.log('PAGEERROR', e.stack); });
	await p.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); if (!sessionStorage.getItem('ddinit')) { sessionStorage.setItem('ddinit', '1'); localStorage.removeItem('projFold'); localStorage.removeItem('projOpen'); } } catch {} });
	await p.goto(BASE + '/'); await p.waitForSelector('.srow', { timeout: 20000 }); await p.waitForTimeout(800);
	if (phone) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
	const cdp = phone ? await ctx.newCDPSession(p) : null;
	const box = async (sel) => { const loc = p.locator(sel).first(); await loc.scrollIntoViewIfNeeded(); const bb = await loc.boundingBox(); return bb; };
	const mid = async (sel, fy = 0.5) => { const bb = await box(sel); return { x: bb.x + bb.width / 2, y: bb.y + bb.height * fy, bb }; };
	const heads = () => p.evaluate(() => [...document.querySelectorAll('#sessions .projhead')].map((r) => r.dataset.project));
	const inGroup = (id) => p.evaluate((i) => document.querySelector(`.srow-wrap[data-id="${i}"]`)?.dataset.project ?? null, id);
	const drawnIds = () => p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	const ghost = () => p.evaluate(() => Boolean(document.querySelector('.drag-ghost')));
	const slotOn = () => p.evaluate(() => { const s = document.querySelector('.drag-slot'); return Boolean(s) && getComputedStyle(s).opacity === '1'; });
	const chipsOpen = async () => { if (await p.evaluate(() => document.getElementById('chips').hidden)) { await p.click('#projbtn'); await p.waitForTimeout(400); } };
	const chip = (n) => `#chips .pchip:text-is("${n}")`;
	// one gesture: press at `from`, (phone: hold), move through `path` in small steps, run `during()`, then release (or Esc). Returns what during() returned
	const gesture = async (from, pts, { hold = true, during = null, end = 'up', settle = 260, escWait = 150 } = {}) => {
		let out;
		if (!phone) {
			await p.mouse.move(from.x, from.y); await p.mouse.down();
			let { x, y } = from;
			for (const t of pts) { const n = Math.max(2, Math.ceil(Math.hypot(t.x - x, t.y - y) / 14)); for (let i = 1; i <= n; i++) { await p.mouse.move(x + (t.x - x) * i / n, y + (t.y - y) * i / n); await p.waitForTimeout(8); } x = t.x; y = t.y; if (t.wait) await p.waitForTimeout(t.wait); }
			await p.waitForTimeout(settle); if (during) out = await during();
			if (end === 'esc') { await p.keyboard.press('Escape'); await p.waitForTimeout(escWait); }
			await p.mouse.up();
		} else {
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
			if (hold) await p.waitForTimeout(650);
			let { x, y } = from;
			for (const t of pts) { const n = Math.max(2, Math.ceil(Math.hypot(t.x - x, t.y - y) / 14)); for (let i = 1; i <= n; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (t.x - x) * i / n, y: y + (t.y - y) * i / n }] }); await p.waitForTimeout(8); } x = t.x; y = t.y; if (t.wait) await p.waitForTimeout(t.wait); }
			await p.waitForTimeout(settle); if (during) out = await during();
			if (end === 'esc') { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
			await cdp.send('Input.dispatchTouchEvent', { type: end === 'cancel' ? 'touchCancel' : 'touchEnd', touchPoints: [] });
		}
		await p.waitForTimeout(500);
		return out;
	};
	const tapAt = async (pt) => { if (!phone) await p.mouse.click(pt.x, pt.y); else await p.touchscreen.tap(pt.x, pt.y); await p.waitForTimeout(500); };
	const headPt = async (n, fy = 0.5) => mid(`.projhead-wrap[data-project="${P(n)}"]`, fy);
	const rowPt = (id, fy = 0.5) => mid(`.srow[data-id="${id}"]`, fy);
	const waitMoved = async (id, proj, ms = 6000) => { for (let t = 0; t < ms; t += 250) { if ((await list()).find((s) => s.id === id)?.project === proj) return true; await wait(250); } return false; };

	// ---- 1. a chip into the list
	await chipsOpen();
	check(`${name}: the folder row lists the folders`, (await p.locator('#chips .pchip').count()) >= 5);
	{ // All: not draggable
		const a = await mid('#chips .chip-f:text-is("All")'), tgt = await headPt('beta', 0.1);
		const g = await gesture({ x: a.x, y: a.y }, [{ x: tgt.x, y: tgt.y }], { during: ghost });
		check(`${name}: the "All" chip is not draggable (no ghost, nothing pinned)`, g === false && (await pref()).join() === [P('alpha'), P('beta')].join());
		await chipsOpen();
	}
	{ // gamma into the spot between alpha and beta
		const c = await mid(chip(P('gamma'))), hb = await headPt('beta', 0.02);
		const seen = await gesture({ x: c.x, y: c.y }, [{ x: hb.x, y: hb.y }], { during: async () => ({ ghost: await ghost(), slot: await slotOn(), moved: await p.evaluate((n) => document.querySelector(`.projhead-wrap[data-project="${n}"]`).style.transform, P('beta')) }) });
		check(`${name}: dragging a chip shows its ghost, the drop slot, and the groups below move apart`, seen.ghost && seen.slot && /translateY/.test(seen.moved), JSON.stringify(seen));
		await p.waitForTimeout(600);
		check(`${name}: dropped between the groups it pins at that index`, (await pref()).join() === [P('alpha'), P('gamma'), P('beta')].join(), (await pref()).join());
		check(`${name}: the new group is drawn, open, with its chats`, (await heads()).join() === [P('alpha'), P('gamma'), P('beta')].join() && (await inGroup(ga[0])) === P('gamma') && !(await p.$('.drag-ghost, .drag-slot')));
		check(`${name}: a toast says Pinned project with Undo`, /Pinned project/.test(await p.evaluate(() => document.body.innerText)));
		await p.waitForTimeout(500);
	}
	{ // Esc and letting go outside cancel
		await chipsOpen();
		const c = await mid(chip(P('delta'))), hb = await headPt('beta', 0.02);
		const seen = await gesture({ x: c.x, y: c.y }, [{ x: hb.x, y: hb.y }], { during: ghost, end: 'esc' });
		check(`${name}: Esc cancels a chip drag (ghost was up, nothing pinned)`, seen === true && !(await ghost()) && !(await pref()).includes(P('delta')));
		await chipsOpen();
		const c2 = await mid(chip(P('delta'))), sq = await mid('#sq');
		await gesture({ x: c2.x, y: c2.y }, [{ x: sq.x, y: sq.y }]);
		check(`${name}: letting go outside the list cancels`, !(await pref()).includes(P('delta')) && !(await ghost()));
	}
	{ // a plain click picks the folder; the chosen chip is not draggable
		await chipsOpen();
		await tapAt(await mid(chip(P('delta'))));
		check(`${name}: a plain click / tap on a chip still picks the folder (flat list, no groups)`, (await heads()).length === 0 && (await p.textContent('#projbtn')).includes(P('delta')));
		await chipsOpen();
		const c = await mid(chip(P('delta'))), tgt = await rowPt(de[1]);
		const g = await gesture({ x: c.x, y: c.y }, [{ x: tgt.x, y: tgt.y }], { during: ghost });
		check(`${name}: the chosen chip is not draggable`, g === false && !(await pref()).includes(P('delta')));
		await chipsOpen(); await p.click('#chips .chip-f:text-is("All")'); await p.waitForTimeout(500);
		check(`${name}: All shows the groups again`, (await heads()).length === 3);
	}
	{ // an already pinned chip: its group moves
		await chipsOpen();
		const c = await mid(chip(P('beta'))), ha = await headPt('alpha', 0.02);
		await gesture({ x: c.x, y: c.y }, [{ x: ha.x, y: ha.y }]);
		await p.waitForTimeout(600);
		check(`${name}: an already pinned project's chip moves its group`, (await pref()).join() === [P('beta'), P('alpha'), P('gamma')].join(), (await pref()).join());
	}
	// ---- 2. a header drags to reorder
	{
		const hh = await headPt('beta'), hg = await headPt('gamma', 0.95);
		const seen = await gesture({ x: hh.x, y: hh.y }, [{ x: hg.x, y: hg.y + 20 }], { during: async () => ({ ghost: await ghost(), dim: await p.evaluate(() => document.querySelectorAll('.dragsrc').length) }), end: 'esc' });
		check(`${name}: dragging a header shows its ghost and dims the group; Esc cancels`, seen.ghost && seen.dim >= 1 && (await pref()).join() === [P('beta'), P('alpha'), P('gamma')].join() && !(await p.$('.dragsrc')));
		const hh2 = await headPt('beta'), rl = await rowPt(ep[0], 0.1);
		await gesture({ x: hh2.x, y: hh2.y }, [{ x: rl.x, y: rl.y }]);
		await p.waitForTimeout(600);
		check(`${name}: a header dragged to the end reorders the groups`, (await pref()).join() === [P('alpha'), P('gamma'), P('beta')].join(), (await pref()).join());
		await tapAt(await headPt('beta')); check(`${name}: a plain click / tap on a header still folds it`, (await inGroup(be[0])) === null);
	}
	if (!phone) { // Esc ends the drag; letting go later, over the same header, must not fold it
		const ha = await headPt('alpha');
		await gesture({ x: ha.x, y: ha.y }, [{ x: ha.x + 2, y: ha.y + 16 }], { end: 'esc', escWait: 800 });
		check('desktop: Esc, then a late release over the header does not fold it', (await inGroup(al[0])) === P('alpha'));
	}
	// ---- 3. a chat onto a group
	{
		const d2 = await rowPt(de[1]), hg = await headPt('gamma');
		const seen = await gesture({ x: d2.x, y: d2.y }, [{ x: hg.x, y: hg.y }], { during: async () => ({ on: await p.evaluate((n) => Boolean(document.querySelector(`.projhead-wrap.dropon[data-project="${n}"]`)), P('gamma')), word: await p.evaluate((n) => getComputedStyle(document.querySelector(`.projhead-wrap[data-project="${n}"] .projhead`), '::after').content, P('gamma')) }) });
		check(`${name}: the group under the dragged chat lights up with "Move here"`, seen.on && /Move here/.test(seen.word), JSON.stringify(seen));
		check(`${name}: dropping a chat on a group moves it (server, row, group)`, (await waitMoved(de[1], P('gamma'))) && (await (async () => { await p.waitForTimeout(800); return (await inGroup(de[1])) === P('gamma'); })()));
		check(`${name}: the toast says Moved to with Undo`, /Moved to/.test(await p.evaluate(() => document.body.innerText)));
		check(`${name}: the chat kept its account`, (await list()).find((s) => s.id === de[1]).account === (await list()).find((s) => s.id === ga[0]).account);
	}
	{ // its own group does not light up; dropping there changes nothing
		const a1 = await rowPt(al[0]), ha = await headPt('alpha');
		const on = await gesture({ x: a1.x, y: a1.y }, [{ x: ha.x, y: ha.y + 4 }], { during: () => p.evaluate((n) => Boolean(document.querySelector(`.projhead-wrap.dropon[data-project="${n}"]`)), P('alpha')) });
		check(`${name}: the chat's own group does not light up, and nothing moved`, on === false && (await list()).find((s) => s.id === al[0]).project === P('alpha'));
	}
	{ // a shut group springs open after a hover; drop among its rows
		const hb = await headPt('beta');
		const e2 = await rowPt(ep[1]);
		const seen = await gesture({ x: e2.x, y: e2.y }, [{ x: hb.x, y: hb.y, wait: 1000 }], { settle: 300, during: async () => ({ n: await p.evaluate((n) => document.querySelectorAll(`.srow-wrap[data-project="${n}"]`).length, P('beta')), shut: await p.evaluate((n) => !document.querySelector(`.projhead[data-project="${n}"]`).classList.contains('open'), P('beta')) }) });
		check(`${name}: hovering a shut group's header opens it (its rows join the list)`, seen.n >= 2 && seen.shut === false, JSON.stringify(seen));
		check(`${name}: and the drop on it moves the chat there`, await waitMoved(ep[1], P('beta')));
		await p.waitForTimeout(800);
	}
	{ // a chat dropped in the Pinned area is pinned at that spot
		const e1 = await rowPt(ep[0]), p1 = await rowPt(de[0], 0.1);
		await gesture({ x: e1.x, y: e1.y }, [{ x: p1.x, y: p1.y }]);
		await p.waitForTimeout(900);
		const pins = (await list()).filter((s) => s.pinned).map((s) => s.id);
		check(`${name}: a chat dropped on the Pinned chats is pinned at that spot (above the pinned one)`, pins.includes(ep[0]) && pins.indexOf(ep[0]) < pins.indexOf(de[0]), pins.map((x) => x.slice(0, 4)).join());
		check(`${name}: a toast offers Undo for the pin`, /Pinned/.test(await p.evaluate(() => document.body.innerText)));
	}
	{ // a pinned chat onto a group: its folder changes, it stays pinned
		const p1 = await rowPt(de[0]), hg = await headPt('gamma');
		await gesture({ x: p1.x, y: p1.y }, [{ x: hg.x, y: hg.y }]);
		check(`${name}: a pinned chat dropped on a group moves folder and stays pinned`, (await waitMoved(de[0], P('gamma'))) && (await list()).find((s) => s.id === de[0]).pinned === true);
		await p.waitForTimeout(800);
		check(`${name}: and it is still drawn in Pinned (not in the group)`, await p.evaluate((i) => document.querySelector(`.srow-wrap[data-id="${i}"]`)?.classList.contains('pin'), de[0]));
	}
	{ // Esc cancels a chat drag
		const e3 = await rowPt(ep[2]), ha = await headPt('alpha');
		const lit = await gesture({ x: e3.x, y: e3.y }, [{ x: ha.x, y: ha.y }], { during: () => p.evaluate(() => Boolean(document.querySelector('.dropon'))), end: 'esc' });
		await p.waitForTimeout(500);
		check(`${name}: Esc cancels a chat drag (the group was lit; nothing moved; nothing stuck)`, lit === true && (await list()).find((s) => s.id === ep[2]).project === P('eps') && !(await p.$('.dropon, .lifted')));
	}
	{ // drop on nothing: cancel
		const e3 = await rowPt(ep[2]), up = await rowPt(ep[2], 0.5);
		await gesture({ x: e3.x, y: e3.y }, [{ x: e3.x + 3, y: e3.y + 40 }]);
		check(`${name}: a drop that is no target changes nothing`, (await list()).find((s) => s.id === ep[2]).project === P('eps'));
		if (phone) { await p.keyboard.press('Escape'); await p.waitForTimeout(400); } // a hold that goes nowhere opens the row menu on release
	}
	// ---- the old gestures
	{
		await p.waitForTimeout(500);
		const r = await rowPt(ep[2]);
		await tapAt(r); await p.waitForTimeout(500);
		check(`${name}: a plain tap / click on a row still opens the chat`, (await p.evaluate(() => location.hash)).includes(ep[2]));
		if (phone) { await p.goto(BASE + '/#/'); await p.waitForTimeout(600); await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
		else await p.goto(BASE + '/#/');
		await p.waitForTimeout(800);
	}
	{ // the row menu offers Move to <pinned project> (not its own)
		const s = (await list()).find((x) => x.id === ep[2]); void s;
		const r = await rowPt(ep[2]);
		if (!phone) await p.click(`.srow[data-id="${ep[2]}"]`, { button: 'right' });
		else { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] }); await p.waitForTimeout(650); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
		await p.waitForTimeout(500);
		const items = await p.locator('#sheet:not([hidden]) .optc').allTextContents();
		check(`${name}: ${phone ? 'press and hold then release (no move)' : 'right-click'} opens the row menu with "Move to <pinned project>"`, items.some((t) => t.includes('Move to ' + P('alpha'))) && items.some((t) => t.includes('Move to ' + P('gamma'))) && items.filter((t) => /^Move to /.test(t)).length <= 5, items.join(' | '));
		await p.locator('#sheet:not([hidden]) .optc', { hasText: 'Move to ' + P('alpha') }).first().click({ timeout: 3000 }); await p.waitForTimeout(600);
		check(`${name}: picking it moves the chat`, await waitMoved(ep[2], P('alpha')));
		await p.waitForTimeout(700);
	}
	if (phone) { // swipe right still arms archive
		const r = await rowPt(al[2]);
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x - 60, y: r.y }] });
		for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: r.x - 60 + i * 12, y: r.y }] }); await p.waitForTimeout(12); }
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(500);
		check('phone: a swipe right still arms the row for archive (and moves nothing)', await p.evaluate((i) => Boolean(document.querySelector(`.srow-wrap[data-id="${i}"].armed`)), al[2]) && (await list()).find((s) => s.id === al[2]).project === P('alpha'));
	}
	if (phone) { // a second finger while a chip is dragged ends that stroke (nothing stays locked or drawn)
		await chipsOpen();
		const c = await mid(chip(P('eps')));
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] }); await p.waitForTimeout(650);
		for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x, y: c.y + i * 14 }] }); await p.waitForTimeout(10); }
		const up = await ghost();
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y + 84 }, { x: c.x + 60, y: c.y + 84 }] }); await p.waitForTimeout(300);
		check('phone: a second finger ends a chip drag (ghost gone, nothing stays locked)', up === true && !(await ghost()) && await p.evaluate(() => !document.documentElement.classList.contains('rowdrag')));
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(300);
	}
	if (!phone) { // a long list scrolls itself when a drag waits near its bottom edge
		await p.setViewportSize({ width: 1280, height: 640 }); await p.waitForTimeout(500);
		await chipsOpen();
		const c = await mid(chip(P('eps'))), lr = await p.evaluate(() => { const r = document.getElementById('sessions').getBoundingClientRect(); return { x: r.left + r.width / 2, bottom: r.bottom }; });
		const sc = await gesture({ x: c.x, y: c.y }, [{ x: lr.x, y: lr.bottom - 20, wait: 900 }], { during: () => p.evaluate(() => document.getElementById('sessions').scrollTop), end: 'esc' });
		check('desktop: holding a drag near the list\'s bottom edge scrolls it', sc > 0, String(sc));
		check('desktop: Esc ended that drag cleanly', !(await ghost()) && await p.evaluate(() => !document.documentElement.classList.contains('rowdrag')) && !(await pref()).includes(P('eps')));
	}
	await ctx.close();
	await api('PUT', '/api/prefs', { pinnedProjects: [], tab: 'x' });
}
check('no page errors', !errs.length, errs.join(' | '));
await b.close();
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exitCode = bad ? 1 : 0;
