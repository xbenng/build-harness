// Keyboard shortcuts (Ben's task board, 2026-12-14; js/shortcuts.js, docs/features/keyboard-shortcuts.md), on a THROWAWAY instance:
// ⌃/ from the message box opens the shortcut list (grouped, with "Buttons on this screen"), typing filters it, Enter runs the entry
// (Scheduled jobs → #/jobs); ? opens it when not typing; the page keys ⌥⇧J / ⌥⇧E / ⌥⇧P go to the page and back; F2 and ⌃X ⌃X act on
// the FOCUSED row (rename sheet with its name; archived, then ⌥Z presses the toast's Undo); ⌥⇧L puts the focus in the transcript and Esc
// brings it back; ⌥⇧U opens the file picker; a sheet keeps Tab inside it. No claude turn runs (chats are made, never sent a message).
// Then, on the same instance with its own chats (merged here 2026-12-19 from e2e-row-menu-key.mjs; Ben's task board, 2026-12-11; js/row-menu-key.js):
// a sidebar row's menu from the keyboard: with a chat row focused (← from the message box, ↑↓), ⌥Enter opens the same menu as a right-click
// and does not open the chat; Esc closes it and the focus is back on the row; Shift+F10 and the menu key open it too, once; picking an item
// runs it (Rename); Enter and Space still open the chat; right-click still opens the menu; ⌥⇧Enter and ⌃⌥Enter do not; the browser's own
// menu does not open over ours (Firefox).
// Usage: node app/test/e2e-shortcuts.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-shortcuts.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-shortcuts.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
const req = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) })).json().catch(() => ({}));
let browser;
try {
	const A = `${D}/sc-alpha`; mkdirSync(A, { recursive: true });
	const ids = []; for (let i = 0; i < 3; i++) ids.push((await req('POST', '/api/sessions', { cwd: A, account: 'personal' })).status.id);
	browser = await launch();
	const page = await (await ctx(browser, 'desktop')).newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.goto(base + `/#/s/${ids[0]}`); await page.waitForSelector(`.srow[data-id="${ids[1]}"]`); await sleep(700);
	const st = () => page.evaluate(() => { const a = document.activeElement, sh = document.getElementById('sheet'); return { focus: a?.closest?.('.srow')?.dataset.id || a?.id || a?.tagName, open: !sh.hidden, text: sh.hidden ? '' : sh.innerText, hash: location.hash, inSheet: sh.contains(a) }; });
	const esc = async () => { await page.keyboard.press('Escape'); await sleep(250); };
	// found without knowing ? (issue #53): the sidebar's keyboard button and /shortcuts in the message box open the same sheet
	await page.click('#open-keys'); await sleep(300); let k = await st(); check('the sidebar keyboard button opens the shortcuts', k.open && k.text.includes('These shortcuts'), k.text.slice(0, 80)); await esc();
	await page.focus('#input'); await page.keyboard.type('/shortcuts'); await page.keyboard.press('Enter'); await sleep(300); k = await st();
	check('/shortcuts opens them too and empties the box', k.open && k.text.includes('These shortcuts') && !(await page.inputValue('#input')), k.text.slice(0, 80)); await esc();
	// ⌃/ from the message box
	await page.focus('#input'); await page.keyboard.press('Control+/'); await sleep(400);
	let s = await st();
	check('⌃/ from the message box opens the shortcut list', s.open && /Keyboard shortcuts/.test(s.text) && /Pages/i.test(s.text) && /Message box/i.test(s.text), s.text.slice(0, 80));
	check('it lists the buttons on this screen', /Buttons on this screen/i.test(s.text));
	check('its filter box has the focus', await page.evaluate(() => document.activeElement?.classList.contains('kfilter')));
	const rowsAll = await page.$$eval('#sheet .krow', (r) => r.length);
	await page.keyboard.type('scheduled jobs'); await sleep(200);
	const rowsF = await page.$$eval('#sheet .krow', (r) => r.length);
	check('typing filters the list', rowsF > 0 && rowsF < rowsAll, `${rowsAll} → ${rowsF}`);
	await page.keyboard.press('Enter'); await sleep(600);
	s = await st(); check('Enter runs the highlighted entry (Scheduled jobs)', !s.open && s.hash === '#/jobs', s.hash);
	await page.keyboard.press('Alt+Shift+KeyJ'); await sleep(500);
	check('⌥⇧J again: back to the chat', (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	for (const [k, h] of [['KeyE', '#/meetings'], ['KeyP', '#/projects']]) {
		await page.keyboard.press(`Alt+Shift+${k}`); await sleep(600); check(`⌥⇧${k.slice(3)} opens ${h}`, (await st()).hash.startsWith(h), (await st()).hash);
		await page.keyboard.press(`Alt+Shift+${k}`); await sleep(600); check(`⌥⇧${k.slice(3)} again goes back`, (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	}
	await page.focus('#sq'); await page.keyboard.press('Alt+Shift+KeyE'); await sleep(400);
	check('in another text box (the search box) a page key stands aside', (await st()).hash === `#/s/${ids[0]}`, (await st()).hash);
	await page.keyboard.press('Escape'); await sleep(150);
	// ? when not typing
	await page.locator(`.srow[data-id="${ids[0]}"]`).focus(); await sleep(100); await page.keyboard.press('Shift+Slash'); // a focused row: not typing (with nothing focused, the first key goes into the box) await sleep(400);
	check('? (not typing) opens the same list', /Keyboard shortcuts/.test((await st()).text));
	await esc(); if ((await st()).open) await esc();
	// F2 on a focused row: that row's rename
	await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
	await page.locator(`.srow[data-id="${ids[1]}"]`).focus(); await sleep(150); // one of this test's own chats (the instance also lists real ones: never act on those)
	const target = (await st()).focus;
	check('the list has a focused row that is not the open chat', target && target !== ids[0] && ids.includes(target), target);
	await page.keyboard.press('F2'); await sleep(400);
	s = await st(); const nm = await page.$eval('#sheet input[aria-label="Chat name"]', (i) => i.value).catch(() => null);
	const tTitle = await page.evaluate((id) => document.querySelector(`.srow[data-id="${id}"]`)?._s?.title ?? null, target);
	check('F2 on a focused row: the rename sheet for THAT chat', s.open && nm !== null && (tTitle === null || nm === tTitle), `${nm} / ${tTitle}`);
	await esc();
	// Tab stays inside a sheet
	await page.keyboard.press('Control+Comma'); await sleep(600);
	let inside = true; for (let i = 0; i < 4; i++) { await page.keyboard.press('Shift+Tab'); await sleep(40); if (!(await st()).inSheet) inside = false; }
	check('a sheet keeps ⇧Tab inside it', inside);
	await esc(); if ((await st()).open) await esc();
	// ⌃X ⌃X on a focused row archives it; ⌥Z presses Undo
	await page.locator(`.srow[data-id="${target}"]`).focus(); await sleep(100);
	await page.keyboard.press('Control+KeyX'); await sleep(150); await page.keyboard.press('Control+KeyX'); await sleep(900);
	s = await st();
	check('⌃X ⌃X on a focused row archives that row (not the open chat)', !(await page.$(`#sessions .srow[data-id="${target}"]:not(.archived)`)) && s.hash === `#/s/${ids[0]}`, s.hash);
	const undo = await page.$eval('#toast', (t) => t.querySelector('button')?.textContent || '').catch(() => '');
	check('the toast offers Undo', /undo/i.test(undo), undo);
	await page.keyboard.press('Alt+KeyZ'); await sleep(1000);
	check('⌥Z presses it: the chat is back', Boolean(await page.$(`#sessions .srow[data-id="${target}"]`)));
	// ⌥⇧L: into the transcript, Esc back
	await page.focus('#input'); await page.keyboard.press('Alt+Shift+KeyL'); await sleep(200);
	check('⌥⇧L: the transcript has the focus', (await st()).focus === 'log', (await st()).focus);
	// a pane reached by key flashes its ring once, then reads without one (Ben, 2026-12-14: "flash on arrival")
	const ring = () => page.evaluate(() => { const l = document.getElementById('log'), c = getComputedStyle(l); return { style: c.outlineStyle, color: c.outlineColor, focus: document.activeElement === l }; });
	const r0 = await ring(); check('⌥⇧L: the transcript flashes its focus ring', r0.style === 'solid' && !/rgba\(0, 0, 0, 0\)/.test(r0.color), JSON.stringify(r0));
	await sleep(1600); const r1 = await ring();
	check('…and after a moment it keeps the focus with no ring', r1.focus && (r1.style === 'none' || /rgba\(\d+, \d+, \d+, 0\)/.test(r1.color)), JSON.stringify(r1));
	await page.keyboard.press('ArrowDown'); await sleep(100); const r2 = await ring();
	check('…and a key pressed while reading does not bring it back', r2.focus && r2.style === 'none', JSON.stringify(r2));
	await esc(); check('Esc: back in the message box, the transcript no longer focusable', (await st()).focus === 'input' && !(await page.$('#log[tabindex]')), (await st()).focus);
	// ⌥⇧U: the file picker
	const fc = page.waitForEvent('filechooser', { timeout: 2000 }).then(() => true, () => false);
	await page.keyboard.press('Alt+Shift+KeyU'); check('⌥⇧U opens the file picker', await fc);
	// ⌃⇧1-9 (2026-12-16): chat N of the list as drawn; holding ⌃⇧ shows the numbers on the rows (opening a chat changes nothing in it)
	{ await page.keyboard.press('Escape'); await page.focus('#input'); await sleep(100);
		const order = await page.$$eval('#sessions .srow[data-id]:not(.fold-leaving *)', (r) => r.map((x) => x.dataset.id));
		await page.keyboard.press('Control+Shift+Digit2'); await sleep(600);
		check('⌃⇧2 opens the second chat of the list as drawn', (await st()).hash === `#/s/${order[1]}`, `${(await st()).hash} vs ${order[1]}`);
		await page.keyboard.press('Control+Shift+Digit1'); await sleep(600);
		check('⌃⇧1 the first', (await st()).hash === `#/s/${order[0]}`, (await st()).hash);
		await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await sleep(800);
		const hints = await page.$$eval('#sessions .srow .ident[data-key]', (a) => a.map((x) => [x.closest('.srow').dataset.id, x.dataset.key]));
		check('holding ⌃⇧ shows 1-9 on the first rows, in the same order', hints.length >= 2 && hints[0][0] === order[0] && hints[0][1] === '1' && hints[1][0] === order[1] && hints[1][1] === '2', JSON.stringify(hints.slice(0, 3)));
		await page.keyboard.press('Digit3'); await sleep(500);
		check('…⌃⇧3 while they show opens the third and keeps them', (await st()).hash === `#/s/${order[2]}` && Boolean(await page.$('#sessions.keyhints')), (await st()).hash);
		await page.keyboard.up('Shift'); await page.keyboard.up('Control'); await sleep(200);
		check('…letting go hides them', !(await page.$('#sessions .ident[data-key]')));
		await page.goto(base + `/#/s/${ids[0]}`); await page.waitForSelector(`.srow[data-id="${ids[1]}"]`); await sleep(700); }
	// ⌥⇧T: meeting mode (2026-12-16). The PATCH is answered here and the transcript frame is a blank page: no meeting service, no microphone
	{ const pat = []; await page.route('**/api/sessions/*', (r) => { const b = r.request().method() === 'PATCH' ? JSON.parse(r.request().postData() || '{}') : null; if (b && 'meeting' in b) { pat.push([r.request().url().split('/').pop(), b.meeting]); return r.fulfill({ json: {} }); } return r.continue(); });
		await page.route('**/meeting/?session=*', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>stub</title>' }));
		await page.keyboard.press('Escape'); await page.focus('#input'); await sleep(100);
		await page.keyboard.press('Alt+Shift+KeyT'); await sleep(700);
		check('⌥⇧T from the message box starts a meeting in the open chat', pat.length === 1 && pat[0][0] === ids[0] && pat[0][1] === true, JSON.stringify(pat));
		check('…its transcript panel appears, a toast says so, the focus stays in the box', Boolean(await page.$(`#meeting iframe[data-id="${ids[0]}"]`)) && /Meeting started/.test(await page.$eval('#toast', (t) => t.textContent).catch(() => '')) && (await st()).focus === 'input', (await st()).focus);
		await page.keyboard.press('Alt+Shift+KeyT'); await sleep(500);
		check('⌥⇧T again closes it', pat.length === 2 && pat[1][1] === false, JSON.stringify(pat));
		await page.locator(`.srow[data-id="${ids[2]}"]`).focus(); await sleep(100); await page.keyboard.press('Alt+Shift+KeyT'); await sleep(900);
		check('⌥⇧T on a focused row starts it in THAT chat and opens it', pat.length === 3 && pat[2][0] === ids[2] && pat[2][1] === true && (await st()).hash === `#/s/${ids[2]}`, JSON.stringify([pat, (await st()).hash]));
		await page.focus('#input'); await page.keyboard.press('Control+/'); await sleep(300); await page.keyboard.type('start a meeting'); await sleep(150);
		const first = await page.$eval('#sheet .krow.hl', (r) => r.textContent).catch(() => '');
		check('the shortcut list finds it ("start a meeting") with its key', /Start a meeting/.test(first) && /T/.test(first), first.slice(0, 80));
		await page.keyboard.press('Escape'); await sleep(200);
		await page.unroute('**/api/sessions/*'); }
	check('no page errors', !errors.length, errors.join(' | '));
	// ---- a sidebar row's menu from the keyboard (e2e-row-menu-key.mjs until 2026-12-19; Ben's task board 2026-12-11; js/row-menu-key.js): same instance, own chats and page ----
	{
		const RA = `${D}/rmk-alpha`; mkdirSync(RA, { recursive: true });
		const rids = []; for (let i = 0; i < 3; i++) rids.push((await req('POST', '/api/sessions', { cwd: RA, account: 'personal' })).status.id);
		const rctx = await ctx(browser, 'desktop'), page = await rctx.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
		await page.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
		await page.goto(base + `/#/s/${rids[0]}`); await page.waitForSelector(`.srow[data-id="${rids[1]}"]`); await sleep(600);
		const st = () => page.evaluate(() => { const a = document.activeElement, sh = document.getElementById('sheet'); return { focus: a?.closest?.('.srow')?.dataset.id || a?.id || a?.tagName, open: !sh.hidden, menu: Boolean(sh.querySelector('.rowmenu')) || sh.classList.contains('rowmenu') || Boolean(sh.closest('.rowmenu')), text: sh.hidden ? '' : sh.innerText, hash: location.hash }; });
		const opens = () => page.evaluate(() => window.__opens || 0);
		await page.evaluate(() => { const sh = document.getElementById('sheet'); new MutationObserver(() => { if (!sh.hidden && !sh.__was) window.__opens = (window.__opens || 0) + 1; sh.__was = !sh.hidden; }).observe(sh, { attributes: true, attributeFilter: ['hidden'] }); });
		await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
		let s = await st(); check('← from the message box: the open chat\'s row has focus', s.focus === rids[0], JSON.stringify(s.focus));
		// step to another chat's row, then ⌥Enter
		const rows = await page.$$eval('#sessions .srow', (r) => r.map((x) => x.dataset.id));
		const target = rows[rows.indexOf(rids[0]) + 1] || rows[rows.indexOf(rids[0]) - 1];
		await page.keyboard.press(rows.indexOf(rids[0]) + 1 < rows.length ? 'ArrowDown' : 'ArrowUp'); await sleep(150);
		check('↓ moves to the next row', (await st()).focus === target);
		const title = await page.$eval(`.srow[data-id="${target}"] .name`, (n) => n.textContent.trim()).catch(() => '');
		await page.keyboard.press('Alt+Enter'); await sleep(400);
		s = await st();
		check('⌥Enter: the row menu opens', s.open && /Pin|Unpin/.test(s.text) && /Rename/.test(s.text) && /Archive/.test(s.text), s.text.slice(0, 60).replace(/\s+/g, ' '));
		check('⌥Enter: the menu is that chat\'s (its title)', !title || s.text.includes(title.slice(0, 20)), title);
		check('⌥Enter: the chat did not open under it', s.hash === `#/s/${rids[0]}`, s.hash);
		await sleep(300); check('⌥Enter: still the same chat after the key is up', (await st()).hash === `#/s/${rids[0]}`);
		await page.keyboard.press('Escape'); await sleep(300);
		s = await st(); check('Esc closes it, focus back on the row', !s.open && s.focus === target, JSON.stringify({ open: s.open, focus: s.focus }));
		let n = await opens(); await page.keyboard.press('Shift+F10'); await sleep(500);
		s = await st(); check('Shift+F10 opens the menu, once', s.open && /Rename/.test(s.text) && (await opens()) === n + 1, String((await opens()) - n));
		check('the contextmenu that follows the key is cancelled where the focus went (no browser menu over ours; Firefox)', await page.evaluate(() => { const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(ev); return ev.defaultPrevented; }));
		await page.keyboard.press('Escape'); await sleep(300);
		n = await opens(); await page.keyboard.press('ContextMenu'); await sleep(500);
		s = await st(); check('the menu key opens it, once', s.open && /Rename/.test(s.text) && (await opens()) === n + 1, String((await opens()) - n));
		await page.keyboard.press('Escape'); await sleep(300);
		{ await page.keyboard.press('ArrowDown'); await sleep(150); const f = (await st()).focus; check('after it, ↓ goes on through the list', f && f !== target && f !== 'input', f);
			await page.keyboard.press('Escape'); await sleep(250); check('and Esc from the list is the message box again', (await st()).focus === 'input', (await st()).focus);
			await page.locator(`.srow[data-id="${target}"]`).focus(); await sleep(100); }
		for (const k of ['Alt+Shift+Enter', 'Control+Alt+Enter']) { await page.keyboard.press(k); await sleep(300); check(`${k} does not open the menu`, !(await st()).open); if ((await st()).open) { await page.keyboard.press('Escape'); await sleep(200); } }
		// pick an item by keyboard: Rename
		await page.locator(`.srow[data-id="${target}"]`).focus(); await page.keyboard.press('Alt+Enter'); await sleep(400);
		await page.locator('#sheet .optc').filter({ has: page.locator('b', { hasText: /^Rename$/ }) }).first().click(); await sleep(400);
		s = await st(); check('picking Rename in it opens the rename sheet', s.open && !/Archive/.test(s.text) && Boolean(await page.$('#sheet input')), s.text.slice(0, 60).replace(/\s+/g, ' '));
		await page.keyboard.press('Escape'); await sleep(300);
		{ const a = await st(); if (a.focus !== 'input') { await page.keyboard.press('Escape'); await sleep(250); }
			check('after a pick, nothing keeps the row mark once the focus is back in the message box', (await st()).focus === 'input' && !(await page.$('[data-keep-focus]')), (await st()).focus); }
		// right-click still opens it; Enter on a row still opens the chat
		await page.locator(`.srow[data-id="${target}"]`).click({ button: 'right' }); await sleep(400);
		check('right-click still opens the menu', (await st()).open && /Rename/.test((await st()).text));
		await page.keyboard.press('Escape'); await sleep(300);
		check('right-click, Esc: the message box as before (only a keyboard-opened menu keeps the row)', (await st()).focus === 'input', (await st()).focus);
		await page.locator(`.srow[data-id="${target}"]`).focus(); await page.keyboard.press('Enter'); await sleep(500);
		check('Enter on a focused row still opens the chat', (await st()).hash === `#/s/${target}`);
		// Space on a focused row still opens the chat, like Enter
		await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
		{ const other = (await st()).focus === rids[0] ? rids[0] : null; await page.keyboard.press('ArrowDown'); await sleep(150); const f = (await st()).focus;
			await page.keyboard.press('Space'); await sleep(500); check('Space on a focused row still opens the chat, no menu', (await st()).hash === `#/s/${f}` && !(await st()).open, `${f} ${(await st()).hash} ${other}`); }
		check('row menu: no page errors', !errors.length, errors.join(' | '));
		await rctx.close();
	}
} catch (e) { check('ran to the end', false, e.message); }
finally { await browser?.close().catch(() => {}); if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
summary();
