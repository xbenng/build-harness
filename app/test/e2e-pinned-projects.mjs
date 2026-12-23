// Pinned projects as collapsible groups in the sidebar (Ben, 2026-12-02): pin from the row menu, ⌃⇧P, the folder chip's menu and the
// header's own menu / hover buttons; the group's chats leave Recent, a pinned chat stays in Pinned only, shut/open per device
// (localStorage projFold), the open chat under a shut header, counts, the flat list while searching / filtering, unpin, Move up/down,
// the shared pref syncing to a second page through the feed, the pref's validation. Desktop and phone.
// node app/test/e2e-pinned-projects.mjs <throwaway base> <its scratch dir>
// Writes short transcripts in <scratch>/pp-alpha, pp-beta, pp-gamma (cleanup.mjs removes them).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? path.join(process.env.PLAYWRIGHT_DIR, 'playwright') : 'playwright');
const [BASE, SCR] = process.argv.slice(2);
if (!BASE || !SCR) throw new Error('usage: e2e-pinned-projects.mjs <base> <scratch dir>');
const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell');
let bad = 0; const check = (name, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + more}`); if (!ok) bad++; };

const root = fs.realpathSync(SCR);
const write = (project, word, k) => {
	const cwd = path.join(root, project); fs.mkdirSync(cwd, { recursive: true });
	const dir = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
	const id = randomUUID(); let parent = null, t = Date.now() - 60_000 * (k + 1); const lines = [];
	const add = (type, message, extra = {}) => { const uuid = randomUUID(); lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', type, message, uuid, timestamp: new Date(t += 1000).toISOString(), ...extra })); parent = uuid; };
	add('user', { role: 'user', content: [{ type: 'text', text: `ppx ${word}` }] }, { origin: { kind: 'human' } });
	add('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: `ok ${word}` }] });
	fs.writeFileSync(path.join(dir, id + '.jsonl'), lines.join('\n') + '\n');
	return id;
};
const [A1, A2, A3] = ['a1', 'a2', 'a3'].map((w, k) => write('pp-alpha', w, k));
const [B1, B2] = ['b1', 'b2'].map((w, k) => write('pp-beta', w, 10 + k));
const G = Array.from({ length: 10 }, (_, k) => write('pp-gamma', 'g' + k, 20 + k));
const api = async (method, p, body, raw = false) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (raw) return r; if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
await new Promise((r) => setTimeout(r, 4500)); // the server's list cache
await api('PATCH', `/api/sessions/${A1}`, { pinned: true });
const rows = (await api('GET', '/api/sessions?scope=main&limit=400')).sessions;
const nameOf = (id) => rows.find((s) => s.id === id)?.project;
check('the fixture chats carry their folder as the project', nameOf(A2) === 'pp-alpha' && nameOf(B1) === 'pp-beta' && nameOf(G[0]) === 'pp-gamma', [nameOf(A2), nameOf(B1)].join());

// the pref: validation and persistence
check('pinnedProjects starts unset', !(await api('GET', '/api/prefs')).pinnedProjects?.length);
for (const bad_ of ['x', [''], [1], Array.from({ length: 51 }, (_, i) => 'p' + i), ['y'.repeat(201)]]) check(`PUT ${JSON.stringify(bad_).slice(0, 30)} is refused`, (await api('PUT', '/api/prefs', { pinnedProjects: bad_, tab: 't' }, true)).status === 400);
check('a list is saved, deduped, in order', JSON.stringify((await api('PUT', '/api/prefs', { pinnedProjects: ['pp-beta', 'pp-beta', 'pp-alpha'], tab: 't' })) && (await api('GET', '/api/prefs')).pinnedProjects) === '["pp-beta","pp-alpha"]');
await api('PUT', '/api/prefs', { pinnedProjects: [], tab: 't' });

const b = await chromium.launch({ executablePath: exe });
const errs = [];
const drawer = async (p, phone) => { if (phone && !(await p.evaluate(() => document.querySelector('.drawer-open')))) { await p.click('#menu', { timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); } };
for (const [name, vp, phone] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
	await api('PUT', '/api/prefs', { pinnedProjects: [], tab: 'test' });
	const ctx = await b.newContext({ viewport: vp, isMobile: phone, hasTouch: phone });
	const p = await ctx.newPage();
	p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
	await p.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); if (!sessionStorage.getItem('ppinit')) { sessionStorage.setItem('ppinit', '1'); localStorage.removeItem('projFold'); localStorage.removeItem('pinnedProjects'); } } catch {} });
	await p.goto(BASE + '/'); await p.waitForSelector('.srow', { timeout: 20000 }); await p.waitForTimeout(600);
	await drawer(p, phone);
	const drawn = () => p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	const heads = () => p.evaluate(() => [...document.querySelectorAll('#sessions .projhead')].map((r) => r.dataset.project));
	const asRun = (id) => p.evaluate((i) => Boolean(document.querySelector(`.srow-wrap.projrun[data-id="${i}"]`)), id);
	const alphaN = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions.filter((s) => s.project === 'pp-alpha').length, betaN = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions.filter((s) => s.project === 'pp-beta').length;
	const nAlpha = await alphaN(), nBeta = await betaN();
	const pref = async () => (await api('GET', '/api/prefs')).pinnedProjects || [];
	const menu = async (sel) => { // the row/header/chip menu: right-click on desktop, press and hold on the phone
		if (!phone) { await p.click(sel, { button: 'right' }); }
		else {
			const cdp = await p.context().newCDPSession(p); await p.locator(sel).first().scrollIntoViewIfNeeded();
			const bb = await p.locator(sel).first().boundingBox(), r = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [r] }); await p.waitForTimeout(650);
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		}
		await p.waitForTimeout(400);
	};
	const pick = async (text) => { await p.locator('#sheet:not([hidden]) .optc', { hasText: text }).first().click({ timeout: 3000 }); await p.waitForTimeout(900); };
	const pickable = async (text) => (await p.locator('#sheet:not([hidden]) .optc', { hasText: text }).count()) >= 1;
	const closeMenu = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(300); };
	check(`${name}: no groups before anything is pinned`, !(await heads()).length);

	// pin from a chat row's menu
	await menu(`#sessions .srow[data-id="${A2}"]`);
	check(`${name}: the row menu offers "Pin project pp-alpha"`, await pickable('Pin project pp-alpha'));
	await pick('Pin project pp-alpha');
	check(`${name}: it saved the shared pref`, (await pref()).join() === 'pp-alpha', (await pref()).join());
	check(`${name}: a toast says so`, /Pinned project pp-alpha/.test(await p.evaluate(() => document.body.innerText)));
	let ids = await drawn();
	check(`${name}: one header, its chats under it (A2, A3), newest first`, (await heads()).join() === 'pp-alpha' && await asRun(A2) && await asRun(A3) && ids.indexOf(A2) < ids.indexOf(A3), JSON.stringify([await heads(), await asRun(A2)]));
	check(`${name}: the pinned chat A1 stays in Pinned only (not in the group, once)`, !(await asRun(A1)) && ids.filter((i) => i === A1).length === 1);
	const order = await p.evaluate(() => [...document.querySelector('#sessions').children].filter((c) => !c.classList.contains('grpmore')).map((c) => c.classList.contains('slabel') ? 'L:' + c.textContent.trim() : c.classList.contains('pinhead-wrap') ? 'L:Pinned' : c.classList.contains('projhead-wrap') ? 'H' : c.dataset.id || c.className)); // the Pinned fold header (12-17) counts as its label; group footers (js/group-more.js) are left out
	const iPinned = order.indexOf('L:Pinned'), iH = order.indexOf('H'), iRecent = order.findIndex((x) => /^L:Recent/.test(x));
	check(`${name}: Pinned label, A1, header, A2, A3, then Recent; no label of its own`, iPinned === 0 && order[1] === A1 && iH === 2 && order.indexOf(A2) > 2 && order.indexOf(A3) > 2 && iRecent > order.indexOf(A3) && order.filter((x) => x.startsWith('L:')).length === 2, JSON.stringify(order.slice(0, 8)));
	const recentIds = ids.slice(ids.indexOf(A3) + 1);
	check(`${name}: the group's chats are not in Recent; other projects' are`, !recentIds.includes(A2) && !recentIds.includes(A3) && recentIds.includes(B1));
	const hh = await p.evaluate(() => document.querySelector('.projhead').getBoundingClientRect().height);
	check(`${name}: the header is a compact label: 28 px with a mouse, 34 px for a finger (2026-12-08, header A)`, phone ? hh >= 33.5 && hh <= 40 : hh >= 27.5 && hh <= 34, String(hh));
	check(`${name}: no sideways overflow in the sidebar`, await p.evaluate(() => { const s = document.getElementById('sessions'); return s.scrollWidth <= s.clientWidth + 1; }));
	check(`${name}: header carries no counts when nothing is waiting or working`, await p.evaluate(() => [...document.querySelectorAll('.projhead .stn')].every((e) => e.hidden)));
	check(`${name}: header shows the newest time`, /\d+[smhd]|now/.test(await p.textContent('.projhead .when')), await p.textContent('.projhead .when'));

	// shut and open, per device
	await p.click('.projhead'); await p.waitForTimeout(500);
	check(`${name}: tapping the header shuts it: no group rows`, !(await asRun(A2)) && !(await asRun(A3)) && (await p.getAttribute('.projhead', 'aria-expanded')) === 'false');
	check(`${name}: the shut state is in localStorage`, (await p.evaluate(() => JSON.parse(localStorage.getItem('projFold') || '{}')))['pp-alpha'] === false);
	check(`${name}: shut, the chats stay out of Recent`, !(await drawn()).includes(A3));
	await p.reload(); await p.waitForSelector('.srow'); await p.waitForTimeout(800); await drawer(p, phone);
	check(`${name}: shut survives a reload`, (await heads()).length === 1 && (await p.getAttribute('.projhead', 'aria-expanded')) === 'false' && !(await drawn()).includes(A3));
	// the open chat shows under a shut header
	await p.goto(BASE + `/#/s/${A2}`); await p.waitForTimeout(1500); await drawer(p, phone);
	check(`${name}: the open chat of a shut group shows under its header`, await asRun(A2) && !(await asRun(A3)));
	await p.waitForTimeout(400); // the header's background transition
	check(`${name}: the header of the open chat's folder is selected (.current, aria-current), like a chat row`, (await p.$$eval('.projhead.current', (e) => e.map((x) => x.dataset.project + x.getAttribute('aria-current')))).join() === 'pp-alphatrue');
	check(`${name}: the selected header differs from an unselected one`, await p.$eval('.projhead.current', (e) => { const a = getComputedStyle(e), b = getComputedStyle(e.parentElement); const on = [a.color, a.backgroundColor, a.borderLeftColor, getComputedStyle(e, '::before').content].join(); e.classList.remove('current'); const off = [getComputedStyle(e).color, getComputedStyle(e).backgroundColor, getComputedStyle(e).borderLeftColor, getComputedStyle(e, '::before').content].join(); return on !== off; }));
	await p.goto(BASE + '/#/'); await p.waitForTimeout(800); await drawer(p, phone);
	// keyboard on the header
	await p.focus('.projhead'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400);
	check(`${name}: → on the header opens it, focus stays`, (await p.getAttribute('.projhead', 'aria-expanded')) === 'true' && await p.evaluate(() => document.activeElement?.classList.contains('projhead')) && await asRun(A3));
	await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400);
	check(`${name}: → on the open header folds it (Ben, 2026-12-11)`, (await p.getAttribute('.projhead', 'aria-expanded')) === 'false');
	await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400);
	await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(400);
	check(`${name}: ← shuts it`, (await p.getAttribute('.projhead', 'aria-expanded')) === 'false');
	await p.keyboard.press('Enter'); await p.waitForTimeout(400);
	check(`${name}: Enter toggles it open again`, (await p.getAttribute('.projhead', 'aria-expanded')) === 'true' && await asRun(A3));
	await p.keyboard.press('ArrowDown');
	check(`${name}: ↓ walks on into the group's first chat`, await p.evaluate(() => document.activeElement === document.querySelector('.projhead-wrap + .srow-wrap .srow')));
	await p.focus('.projhead'); await p.keyboard.press('ArrowUp');
	check(`${name}: ↑ from a header goes to the chat above it (the pinned one)`, await p.evaluate((id) => document.activeElement?.dataset.id === id, A1));

	// flat list while searching, with the status chip, or with one folder chosen
	await p.fill('#sq', 'ppx'); await p.waitForTimeout(1800);
	check(`${name}: searching draws no groups`, !(await heads()).length && (await drawn()).includes(A3));
	await p.fill('#sq', ''); await p.waitForTimeout(800);
	check(`${name}: clearing the search brings them back`, (await heads()).length === 1);
	await p.click('.stchip'); await p.waitForTimeout(500);
	check(`${name}: the status chip on draws no groups`, !(await heads()).length);
	await p.click('.stchip'); await p.waitForTimeout(500);
	await p.click('#projbtn'); await p.waitForTimeout(300);
	await p.click('#chips .pchip:text-is("pp-beta")'); await p.waitForTimeout(600);
	ids = await drawn();
	check(`${name}: one folder chosen draws the flat list of it`, !(await heads()).length && ids.includes(B1) && !ids.includes(A3), String(ids.length));
	await p.click('#projbtn'); await p.waitForTimeout(300);
	await p.click('#chips .chip-f:text-is("All")'); await p.waitForTimeout(600);
	check(`${name}: All brings the group back`, (await heads()).length === 1);

	// the folder chip's menu pins
	await p.click('#projbtn'); await p.waitForTimeout(300);
	await menu('#chips .pchip:text-is("pp-beta")');
	check(`${name}: a chip's menu offers Pin project`, await pickable('Pin project'));
	await pick('Pin project');
	check(`${name}: it pinned pp-beta at the bottom`, (await pref()).join() === 'pp-alpha,pp-beta' && (await heads()).join() === 'pp-alpha,pp-beta', (await pref()).join());
	check(`${name}: a plain tap on a chip still picks the filter`, await (async () => { await p.click('#projbtn').catch(() => {}); await p.waitForTimeout(300); if (!(await p.$('#chips:not([hidden])'))) await p.click('#projbtn'); await p.waitForTimeout(300); await p.click('#chips .pchip:text-is("pp-beta")'); await p.waitForTimeout(500); const flat = !(await heads()).length; await p.click('#projbtn'); await p.waitForTimeout(300); await p.click('#chips .chip-f:text-is("All")'); await p.waitForTimeout(500); return flat; })());
	await p.waitForTimeout(300);

	// the header's menu: Move up / Move down
	await menu('.projhead[data-project="pp-beta"]');
	check(`${name}: the header menu has Unpin, Move up, Show only, New chat here (not Move down on the last)`, await pickable('Unpin project') && await pickable('Move up') && await pickable('Show only this project') && await pickable('New chat here') && !(await pickable('Move down')));
	await pick('Move up');
	check(`${name}: Move up reorders the groups and the pref`, (await heads()).join() === 'pp-beta,pp-alpha' && (await pref()).join() === 'pp-beta,pp-alpha', (await heads()).join());
	await menu('.projhead[data-project="pp-beta"]');
	await pick('Move down');
	check(`${name}: Move down puts it back`, (await heads()).join() === 'pp-alpha,pp-beta');
	await menu('.projhead[data-project="pp-alpha"]'); await pick('Show only this project');
	check(`${name}: Show only this project picks the folder filter`, !(await heads()).length && !(await drawn()).includes(B1));
	await p.evaluate(() => {}); await p.click('#projbtn'); await p.waitForTimeout(300); await p.click('#chips .chip-f:text-is("All")'); await p.waitForTimeout(500);
	await menu('.projhead[data-project="pp-alpha"]'); await pick('New chat here'); await p.waitForTimeout(1500);
	check(`${name}: New chat here starts a chat in that folder`, /#\/s\//.test(p.url()) && (await alphaN()) === nAlpha + 1);
	await p.goto(BASE + '/#/'); await p.waitForTimeout(800); await drawer(p, phone);

	// a second page follows the shared pref through the feed
	const p2 = await ctx.newPage(); p2.on('pageerror', (e) => errs.push(`${name} p2: ${e.message}`));
	await p2.goto(BASE + '/'); await p2.waitForSelector('.srow'); await p2.waitForTimeout(800);
	if (phone) { await p2.click('#menu').catch(() => {}); await p2.waitForTimeout(500); }
	check(`${name}: a second page shows the same groups`, (await p2.evaluate(() => [...document.querySelectorAll('.projhead')].map((e) => e.dataset.project))).join() === 'pp-alpha,pp-beta');
	await menu('.projhead[data-project="pp-beta"]'); await pick('Unpin project');
	check(`${name}: unpinning: the chats slide back into Recent (not group rows)`, (await heads()).join() === 'pp-alpha' && !(await asRun(B1)) && (await drawn()).includes(B1) && (await pref()).join() === 'pp-alpha');
	check(`${name}: a toast offers Undo for the unpin`, /Unpinned project pp-beta/.test(await p.evaluate(() => document.body.innerText)));
	await p2.waitForTimeout(1500);
	check(`${name}: the second page dropped the group through the feed`, (await p2.evaluate(() => [...document.querySelectorAll('.projhead')].map((e) => e.dataset.project))).join() === 'pp-alpha');
	await p.click('#toast .toast-act, #toast button', { timeout: 2000 }).catch(() => {}); await p.waitForTimeout(1000);
	check(`${name}: Undo pinned it back`, (await pref()).join() === 'pp-alpha,pp-beta', (await pref()).join());
	await p2.close();

	// ⌃⇧P: the open chat's project (desktop keyboard)
	if (!phone) {
		await p.goto(BASE + `/#/s/${B1}`); await p.waitForTimeout(1500);
		await p.keyboard.press('Control+Shift+P'); await p.waitForTimeout(900);
		check('desktop: ⌃⇧P unpins the open chat\'s project', (await pref()).join() === 'pp-alpha', (await pref()).join());
		await p.keyboard.press('Control+Shift+P'); await p.waitForTimeout(900);
		check('desktop: ⌃⇧P again pins it (bottom)', (await pref()).join() === 'pp-alpha,pp-beta');
		await p.goto(BASE + '/#/'); await p.waitForTimeout(800);
		// hover buttons on the header
		await p.hover('.projhead[data-project="pp-beta"]');
		check('desktop: hovering a header shows ＋ and unpin', await p.isVisible('.projhead-wrap[data-project="pp-beta"] .pg-new') && await p.isVisible('.projhead-wrap[data-project="pp-beta"] .pg-unpin'));
		await p.click('.projhead-wrap[data-project="pp-beta"] .pg-unpin'); await p.waitForTimeout(900);
		check('desktop: the hover unpin button unpins', (await pref()).join() === 'pp-alpha');
		await api('PUT', '/api/prefs', { pinnedProjects: ['pp-alpha', 'pp-beta'], tab: 'x' }); await p.waitForTimeout(1500);
		await p.hover('.projhead[data-project="pp-beta"]'); await p.click('.projhead-wrap[data-project="pp-beta"] .pg-new'); await p.waitForTimeout(1500);
		check('desktop: the hover ＋ starts a chat in the project', /#\/s\//.test(p.url()) && (await betaN()) === nBeta + 1);
		await p.goto(BASE + '/#/'); await p.waitForTimeout(800);
	}
	// counts: a header counts its chats that need him / are working, like the status chip
	// (the fixture chats are idle: a zero count is not drawn, shown above)
	// show more: eight, then the rest by tap
	await api('PUT', '/api/prefs', { pinnedProjects: ['pp-gamma'], tab: 'x' }); await p.waitForTimeout(1500);
	check(`${name}: a group of ten shows eight and "Show 2 more"`, (await p.evaluate(() => document.querySelectorAll('.srow-wrap.projrun').length)) === 8 && /^Show 2 more$/.test(await p.textContent('.projmore .gm-more').catch(() => ''))); // 5 a press since 2026-12-22 (js/group-more.js)
	check(`${name}: newest first (the youngest fixture chat on top)`, (await drawn()).indexOf(G[0]) < (await drawn()).indexOf(G[7]));
	await p.click('.projmore .gm-more'); await p.waitForTimeout(500);
	check(`${name}: tapping Show more draws the rest (the footer keeps its collapse button)`, (await p.evaluate(() => document.querySelectorAll('.srow-wrap.projrun').length)) === 10 && !(await p.$('.projmore .gm-more')) && Boolean(await p.$('.projmore .gm-fold')));
	// the keyboard's list order: S.visible follows the drawn order (⌥↓ walks it)
	const walk = await p.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id));
	check(`${name}: the group's rows are drawn after the pinned chat and before Recent`, walk.indexOf(A1) < walk.indexOf(G[0]) && walk.indexOf(G[9]) < walk.indexOf(A2) || walk.indexOf(G[9]) < walk.indexOf(B1));
	if (phone) {
		check('phone: no overflow at 320 px', await (async () => { await p.setViewportSize({ width: 320, height: 700 }); await p.waitForTimeout(500); return p.evaluate(() => { const s = document.getElementById('sessions'); return s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; }); })());
	}
	await api('PUT', '/api/prefs', { pinnedProjects: [], tab: 'x' });
	await ctx.close();
}
check('no page errors', !errs.length, errs.join(' | '));
await b.close();
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exitCode = bad ? 1 : 0;
