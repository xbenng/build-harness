// node test/e2e-group-more.mjs [<base> <instance dir>]
// One Show more / Show less for every sidebar group (js/group-more.js; Ben, 2026-12-18: "Make it so I can view more or less in a pinned
// section or project. Try to unify the behavior of the sections with projects."), end to end on a THROWAWAY instance (started here when
// no base is given). Twelve pinned chats, a pinned project with twelve chats and a section with twelve, on desktop and phone: each group
// shows 8 and "Show 4 more"; that shows all 12 and only "Show less"; that goes back to 8. The count is kept across a reload (per
// device, localStorage groupShow). The open chat is never hidden by the limit: opening the 12th pinned chat shows the Pinned chats down
// to it, and a chat pinned from its menu past the limit still shows. Desktop: a project's and a section's own number before Show more
// (header menu "Chats shown: N": 3, 5, All, back to 8), Show less back to it, kept across a reload. The three footers are the same element (div.grpmore).
// Then, on the same instance with the groups cleared (merged here 2026-12-19 from e2e-pin-fold.mjs): the Pinned fold (Ben, 2026-12-17:
// "make pinned section collapsible"): the Pinned header folds the pinned chats by click, kept across a reload (localStorage pinFold); shut it
// shows the count and the unread/waiting count; ← on a pinned chat shuts it and focuses the header, → on the header opens it; ⌃↓/⌃↑ step
// over the hidden pinned chats; a chat dragged onto the shut header is pinned.
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-group-more.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(100); } }

try {
	const dir = (n) => { const d = `${D}/${n}`; mkdirSync(d, { recursive: true }); return d; };
	const A = dir('gm-pins'), B = dir('gm-proj'), C = dir('gm-sect');
	const mk = async (cwd) => (await req('POST', '/api/sessions', { cwd, account: 'personal' })).j.status.id;
	const P = [], Q = [], R = [];
	for (let i = 0; i < 12; i++) { P.push(await mk(A)); Q.push(await mk(B)); R.push(await mk(C)); }
	for (const id of P) await req('PATCH', `/api/sessions/${id}`, { pinned: true });
	await req('PUT', '/api/pins', { ids: P }); // a known pinned order: P[0] first, P[11] last
	await req('PUT', '/api/prefs', { pinnedProjects: ['gm-proj'], tab: 't' });
	const X = (await req('POST', '/api/sections', { name: 'Lots' })).j.section.id;
	for (const id of R) await req('PATCH', `/api/sessions/${id}`, { section: X });
	const G = [
		{ name: 'Pinned', rows: '#sessions .srow-wrap.pin:not(.sectrun)', foot: '#sessions .grpmore.pinmore' },
		{ name: 'the project', rows: '#sessions .srow-wrap.projrun[data-project="gm-proj"]', foot: '#sessions .grpmore.projmore[data-project="gm-proj"]:not(.sectmore)' },
		{ name: 'the section', rows: `#sessions .srow-wrap.sectrun[data-section="${X}"]`, foot: `#sessions .grpmore.sectmore[data-section="${X}"]` },
	];
	const browser = await launch();
	for (const vp of [{ width: 1300, height: 900, tag: 'desktop', phone: false }, { width: 390, height: 844, tag: 'phone', phone: true }]) {
		const T = vp.tag;
		const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(vp.phone ? { isMobile: true, hasTouch: true } : {}) });
		const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); if (!sessionStorage.getItem('gminit')) { sessionStorage.setItem('gminit', '1'); localStorage.removeItem('groupShow'); } } catch {} });
		await page.goto(base + '/'); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600);
		const drawer = async () => { if (vp.phone && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await sleep(500); } };
		await drawer();
		const state = (g) => page.evaluate(({ rows, foot }) => { const f = document.querySelector(foot); return { n: document.querySelectorAll(`${rows}:not(.fold-leaving)`).length, more: f?.querySelector('.gm-more')?.textContent || null, less: f?.querySelector('.gm-less')?.textContent || null }; }, g);
		const press = async (g, cls) => { await page.evaluate(({ foot, cls }) => document.querySelector(`${foot} .${cls}`).click(), { foot: g.foot, cls }); await sleep(450); };
		for (const g of G) {
			let s = await state(g);
			check(`${T}: ${g.name} shows 8 and "Show 4 more", no Show less`, s.n === 8 && s.more === 'Show 4 more' && s.less === null, JSON.stringify(s));
			await press(g, 'gm-more'); s = await until(async () => { const v = await state(g); return v.n === 12 ? v : null; }) || await state(g);
			check(`${T}: ${g.name}: Show more shows all 12, then only "Show less"`, s.n === 12 && s.more === null && s.less === 'Show less', JSON.stringify(s));
		}
		await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600); await drawer();
		for (const g of G) { const s = await state(g); check(`${T}: ${g.name} still shows 12 after a reload (per device)`, s.n === 12 && s.less === 'Show less', JSON.stringify(s)); }
		for (const g of G) {
			await press(g, 'gm-less'); const s = await until(async () => { const v = await state(g); return v.n === 8 ? v : null; }) || await state(g);
			check(`${T}: ${g.name}: Show less goes back to 8 with Show more`, s.n === 8 && s.more === 'Show 4 more' && s.less === null, JSON.stringify(s));
		}
		// the collapse button at each group's foot (Ben, 2026-12-22): an icon beside Show more; it shuts the group like its header
		const folds = await page.evaluate((fs) => fs.map((f) => { const b = document.querySelector(`${f} .gm-fold`); return b && { svg: Boolean(b.querySelector('svg')), label: b.getAttribute('aria-label'), next: b.nextElementSibling?.classList.contains('gm-more') }; }), G.map((g) => g.foot));
		check(`${T}: every group's foot has the collapse icon right before Show more`, folds.every((f) => f?.svg && f.next && /^Collapse /.test(f.label)), JSON.stringify(folds));
		await page.locator(G[1].foot).scrollIntoViewIfNeeded().catch(() => {}); await sleep(200);
		{ const bx = await page.locator(G[1].foot).boundingBox().catch(() => null); if (bx) await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/group-more-${T}-foot.png`, clip: { x: 0, y: Math.max(0, bx.y - 150), width: Math.min(vp.width, 420), height: 220 } }).catch(() => {}); }
		for (const [g, head] of [[G[1], '.projhead[data-project="gm-proj"]'], [G[2], `.secthead[data-section="${X}"]`], [G[0], '.pinhead']]) {
			await page.evaluate((f) => document.querySelector(`${f} .gm-fold`).click(), g.foot); await sleep(500);
			const st = await page.evaluate((hd) => document.querySelector(hd)?.getAttribute('aria-expanded'), head), n = (await state(g)).n, foc = await page.evaluate((hd) => document.activeElement === document.querySelector(hd), head);
			check(`${T}: ${g.name}: the collapse button shuts it and puts the focus on its header`, st === 'false' && n === 0 && foc, JSON.stringify({ st, n, foc }));
			await page.evaluate((hd) => document.querySelector(hd).click(), head); await sleep(500);
			const n2 = (await state(g)).n; check(`${T}: ${g.name}: its header opens it again (8)`, n2 === 8, String(n2));
		}
		const same = await page.evaluate((fs) => fs.map((f) => { const e = document.querySelector(f); return e && `${e.tagName}.${[...e.classList].filter((c) => c === 'grpmore').join('')}|${e.querySelector('.gm-more')?.className}`; }), G.map((g) => g.foot));
		check(`${T}: the three footers are one kind of element`, same.every((x) => x && x === same[0]), JSON.stringify(same));
		// the open chat past the limit: the Pinned chats show down to it
		await page.goto(base + `/#/s/${P[11]}`); await sleep(1200); await drawer();
		const s = await state(G[0]);
		const cur = await page.evaluate((id) => Boolean(document.querySelector(`#sessions .srow-wrap.pin[data-id="${id}"]`)), P[11]);
		check(`${T}: opening the 12th pinned chat shows the Pinned chats down to it`, cur && s.n === 12, JSON.stringify({ ...s, cur }));
		if (!vp.phone) { // a chat pinned from its menu goes last, past the limit: it still shows (the Pinned count grows to it)
			await page.goto(base + '/'); await sleep(900);
			await page.evaluate(() => { localStorage.removeItem('groupShow'); }); await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600);
			const before = await state(G[0]), qid = await page.evaluate(() => document.querySelector('#sessions .srow-wrap.projrun[data-project="gm-proj"]')?.dataset.id);
			await page.click(`#sessions .srow[data-id="${qid}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc');
			await page.click('#sheet .optc:has(b:text-is("Pin"))');
			const shownNew = await until(() => page.evaluate((id) => Boolean(document.querySelector(`#sessions .srow-wrap.pin[data-id="${id}"]`)), qid), 5000);
			const after = await state(G[0]);
			check(`${T}: pinning a 13th chat from its menu shows it under Pinned, not behind Show more`, before.n === 8 && shownNew && after.n === 13 && after.less === 'Show less', JSON.stringify({ before, after, shownNew }));
			await req('PATCH', `/api/sessions/${qid}`, { pinned: false });
		}
		if (!vp.phone) { // each group's own number before Show more (2026-12-18: "Each pinned project should be able to adjust how many of its chats are shown")
			await page.goto(base + '/'); await page.evaluate(() => localStorage.removeItem('groupShow')); await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(700); // the 13th-pin check above left Pinned shown further
			const choose = async (head, label, n) => { await page.click(head, { button: 'right' }); await page.waitForSelector('#sheet .optc'); const item = await page.evaluate(() => [...document.querySelectorAll('#sheet .optc b')].map((b) => b.textContent).find((t) => /^Chats shown: /.test(t)) || null); if (!item) return null; await page.click(`#sheet .optc:has(b:text-is("${item}"))`); await page.waitForSelector(`#sheet .optc:has(b:text-is("${n}"))`); const now = await page.evaluate(() => [...document.querySelectorAll('#sheet .optc')].find((o) => o.querySelector('.od')?.textContent === 'Now')?.querySelector('b')?.textContent); await page.click(`#sheet .optc:has(b:text-is("${n}"))`); await sleep(500); return { item, now }; };
			let r = await choose('.projhead[data-project="gm-proj"]', 'project', '3 chats'), s = await state(G[1]);
			check(`${T}: the project's menu has "Chats shown: 8" (8 marked Now); picking 3 shows 3 and "Show 5 more"`, r?.item === 'Chats shown: 8' && r?.now === '8 chats' && s.n === 3 && s.more === 'Show 5 more' && s.less === null, JSON.stringify({ r, s }));
			s = await state(G[0]); check(`${T}: the other groups keep 8`, s.n === 8, JSON.stringify(s));
			await press(G[1], 'gm-more'); s = await until(async () => { const v = await state(G[1]); return v.n === 8 ? v : null; }) || await state(G[1]);
			check(`${T}: its Show more adds 5 (3 -> 8), with "Show 4 more" and Show less`, s.n === 8 && s.more === 'Show 4 more' && s.less === 'Show less', JSON.stringify(s));
			await press(G[1], 'gm-more'); s = await until(async () => { const v = await state(G[1]); return v.n === 12 ? v : null; }) || await state(G[1]);
			check(`${T}: again: all 12, then only Show less`, s.n === 12 && s.more === null && s.less === 'Show less', JSON.stringify(s));
			await press(G[1], 'gm-less'); s = await until(async () => { const v = await state(G[1]); return v.n === 3 ? v : null; }) || await state(G[1]);
			check(`${T}: Show less goes back to its own 3`, s.n === 3 && s.more === 'Show 5 more', JSON.stringify(s));
			r = await choose(`.secthead[data-section="${X}"]`, 'section', '5 chats'); s = await state(G[2]);
			check(`${T}: a section has the same item; 5 shows 5`, r?.item === 'Chats shown: 8' && s.n === 5 && s.more === 'Show 5 more', JSON.stringify({ r, s }));
			await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(700);
			const kept = [await state(G[1]), await state(G[2])];
			check(`${T}: both numbers are kept across a reload (per device)`, kept[0].n === 3 && kept[1].n === 5, JSON.stringify(kept));
			r = await choose('.projhead[data-project="gm-proj"]', 'project', 'All chats'); s = await state(G[1]);
			check(`${T}: "All" shows every chat and no footer; the menu said "Chats shown: 3"`, r?.item === 'Chats shown: 3' && s.n === 12 && s.more === null && s.less === null, JSON.stringify({ r, s }));
			r = await choose('.projhead[data-project="gm-proj"]', 'project', '8 chats'); s = await state(G[1]);
			check(`${T}: back to 8 (the default): "Chats shown: all" before, 8 and Show more after`, r?.item === 'Chats shown: all' && r?.now === 'All chats' && s.n === 8 && s.more === 'Show 4 more', JSON.stringify({ r, s }));
			await page.evaluate(() => localStorage.removeItem('groupMax'));
		}
		check(`${T}: no page errors`, !errs.length, errs.join(' | '));
		await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/group-more-${T}.png` }).catch(() => {});
		await ctx.close();
	}

	const LOTS = X;
	{
	// ---- the Pinned fold (e2e-pin-fold.mjs until 2026-12-19): same instance, fresh desktop context, after the group fixtures are cleared ----
	const api = async (method, path, body) => { const r = await req(method, path, body); if (r.status >= 400) throw new Error(`${method} ${path}: ${r.status}`); return r.j; };
	const list = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions;
	const pinned = async () => (await list()).filter((s) => s.pinned).map((s) => s.id);
	const ok = (c, m) => check(m, Boolean(c));
	// the group fixtures above are not this part's: no section, no pinned project, nothing pinned (only the two chats it pins itself)
	await req('PUT', '/api/prefs', { pinnedProjects: [], tab: 't' }); await req('DELETE', `/api/sections/${LOTS}`);
	for (const id of (await list()).filter((x) => x.pinned).map((x) => x.id)) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await ctx.addInitScript(() => localStorage.setItem('prefetch', '0'));
	const page = await ctx.newPage(), pfErrs = []; page.on('pageerror', (e) => pfErrs.push(e.message));
	let unread = null; // mark one pinned chat unread in the list the page gets
	await page.route(/\/api\/sessions(\?|$)/, async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(), d = await res.json(); for (const s of d.sessions || []) if (s.id === unread) { s.unread = true; s.state = 'idle'; } r.fulfill({ response: res, json: d }); });
	await page.goto(base + '/#/'); await page.waitForSelector('#sessions .srow'); await sleep(800);
	const drawn = await page.evaluate(() => [...document.querySelectorAll('#sessions > .srow-wrap:not(.pin)')].map((w) => w.dataset.id));
	const [A, B] = drawn; let X;
	for (const id of [A, B]) { await api('PATCH', `/api/sessions/${id}`, { pinned: true }); await sleep(20); }
	unread = B;
	const SEC = (await api('POST', '/api/sections', { name: 'Pin fold test' })).section.id; // a section below Pinned must still be drawn, open or shut
	await page.reload(); await page.waitForSelector('.pinhead'); await sleep(800);
	X = await page.evaluate(() => document.querySelector('#sessions > .srow-wrap:not(.pin)')?.dataset.id); // the top unpinned row now (live chats move)
	const pinRows = () => page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin:not(.fold-leaving)')].map((w) => w.dataset.id));
	const head = () => page.evaluate(() => { const b = document.querySelector('.pinhead'); return b && { open: b.getAttribute('aria-expanded'), n: b.querySelector('.sc-n').hidden ? '' : b.querySelector('.sc-n').textContent, attn: b.querySelector('.stn.attn').hidden ? '' : b.querySelector('.stn.attn b').textContent, label: b.getAttribute('aria-label') }; });
	ok((await pinRows()).join() === [A, B].join(), 'open: the pinned chats are drawn');
	let hd = await head();
	ok(hd?.open === 'true' && hd.n === '', `open: header expanded, no count (${JSON.stringify(hd)})`);
	ok(hd.attn === '1', 'the unread pinned chat is counted on the header');
	const secDrawn = () => page.evaluate((id) => Boolean(document.querySelector(`.secthead[data-section="${id}"]`)), SEC);
	ok(await secDrawn(), 'open: the section below Pinned is drawn');

	// click: shut
	await page.click('.pinhead'); await sleep(700);
	ok((await pinRows()).length === 0, 'click: the pinned chats fold away');
	hd = await head();
	ok(hd.open === 'false' && hd.n === '2' && hd.attn === '1', `shut: count 2 and 1 unread on the header (${JSON.stringify(hd)})`);
	ok(/Pinned, 2 chats, 1 unread or waiting/.test(hd.label), 'shut: the header says so to a screen reader');
	ok(await secDrawn(), 'shut: the section below Pinned is still drawn');
	ok(await page.evaluate(() => localStorage.getItem('pinFold')) === 'shut', 'kept in localStorage');
	ok(await page.evaluate((id) => !document.querySelector(`#sessions .srow[data-id="${id}"]`), X) === false, 'the other chats stay');
	// reload: still shut
	await page.reload(); await page.waitForSelector('.pinhead'); await sleep(800);
	ok((await head()).open === 'false' && (await pinRows()).length === 0, 'reload: still shut');
	// → on the focused header opens it
	await page.focus('.pinhead'); await page.keyboard.press('ArrowRight'); await sleep(700);
	ok((await head()).open === 'true' && (await pinRows()).length === 2, '→ on the header opens it');
	// ← on a pinned chat shuts it and focuses the header
	await page.focus(`.srow[data-id="${B}"]`); await page.keyboard.press('ArrowLeft'); await sleep(700);
	ok((await head()).open === 'false' && (await pinRows()).length === 0, '← on a pinned chat shuts Pinned');
	ok(await page.evaluate(() => document.activeElement?.classList.contains('pinhead')), '...and the focus is on the header');
	// ↓ from the header goes to the next stop, ← on the header keeps it shut
	await page.keyboard.press('ArrowLeft'); await sleep(300);
	ok((await head()).open === 'false', '← on the shut header keeps it shut');
	await page.keyboard.press('ArrowDown');
	ok(await page.evaluate(() => Boolean(document.activeElement?.closest('.srow, .secthead'))), '↓ from the header: the next stop (the section header or a chat)');
	// ⌃↓ / ⌃↑ from the open chat when it is a pinned one the shut fold hides: the first chat drawn / the search box; ⌃↓ from a drawn chat still steps
	{
		await page.evaluate((id) => { location.hash = '#/s/' + id; }, A); await sleep(900);
		ok((await head()).open === 'false' && await page.evaluate(() => document.querySelector('.pinhead').classList.contains('current')), 'shut, a pinned chat open: the header carries its mark');
		await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowDown'); await sleep(900);
		const first = await page.evaluate(() => document.querySelector('#sessions .srow:not(.fold-leaving *)')?.dataset.id);
		ok(await page.evaluate(() => location.hash) === '#/s/' + first, '⌃↓ from the hidden pinned chat: the first chat drawn');
		await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowUp'); await sleep(500);
		ok(await page.evaluate(() => document.activeElement?.id) === 'sq', '⌃↑ from the top chat drawn: the search box (unchanged)');
		const second = await page.evaluate(() => document.querySelectorAll('#sessions .srow:not(.fold-leaving *)')[1]?.dataset.id);
		await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowDown'); await sleep(900);
		ok(await page.evaluate(() => location.hash) === '#/s/' + second, '⌃↓ from a drawn chat: the next one');
		await page.evaluate((id) => { location.hash = '#/s/' + id; }, A); await sleep(900);
		await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowUp'); await sleep(500);
		ok(await page.evaluate(() => document.activeElement?.id) === 'sq' && await page.evaluate(() => location.hash) === '#/s/' + A, '⌃↑ from the hidden pinned chat: the search box, the chat stays');
		await page.evaluate(() => { location.hash = '#/'; }); await sleep(600);
	}
	// a chat dragged up onto the shut header is pinned
	{
		await page.evaluate(() => { for (let el = document.getElementById('sessions'); el; el = el.parentElement) el.scrollTop = 0; }); await sleep(300);
		const r = await page.evaluate((id) => { const q = document.querySelector(`.srow[data-id="${id}"]`).getBoundingClientRect(), t = document.querySelector('.pinhead').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, ty: t.top + t.height / 2 }; }, X);
		await page.mouse.move(r.x, r.y); await page.mouse.down();
		for (let i = 1; i <= 15; i++) { await page.mouse.move(r.x, r.y + (r.ty - r.y) * i / 15); await sleep(20); }
		const zone = await page.evaluate(() => document.querySelector('.pinhead-wrap').classList.contains('dropzone'));
		await page.mouse.up(); await sleep(900);
		ok(zone, 'dragging a chat over the shut header lights it as the drop zone');
		ok((await pinned()).includes(X), 'dropped on the shut header: the chat is pinned');
		ok((await head()).n === '3', 'shut header now counts 3');
	}
	// click again: open
	await page.click('.pinhead'); await sleep(700);
	ok((await pinRows()).length === 3 && (await head()).open === 'true', 'click on the shut header opens it');
	// no pinned chats: the plain label, no fold header
	for (const id of [A, B, X]) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
	await page.reload(); await sleep(1200);
	ok(await page.evaluate(() => !document.querySelector('.pinhead')), 'no pinned chats: no Pinned header');
	await api('DELETE', `/api/sections/${SEC}`);
	check('pin fold: no page errors', !pfErrs.length, pfErrs.join(' | '));
	await ctx.close(); }
	await browser.close();
} catch (e) { failed++; console.log('FAIL threw', e.stack || e.message); }
finally { if (own) try { execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' }); } catch {} }
console.log(failed ? `${failed} failed` : 'all ok'); process.exitCode = failed ? 1 : 0;
