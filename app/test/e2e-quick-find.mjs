// The Quick thought box as a search box (js/quick-find.js, routes/search.mjs /api/find, lib/find.mjs, routes/outbox.mjs), end to end on a
// THROWAWAY instance this script starts itself (never the live service): planted chats (one with a secret in its text, one archived),
// then the API, then desktop (⌃K/⌘K opens it, results, the mode line, ↓ Tab Esc Enter, ⌃Enter sends with Undo, Enter on the top row is
// still the quick thought) and phone (the row's send button, a drag right). Sends are held 60 s here, so no chat ever starts.
//   node app/test/e2e-quick-find.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-quick-find';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-qftest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'aviary');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const KEY = 'ghp_' + 'Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0FeDcBa98';
async function plant(title, lines, ago = 30) {
	const id = randomUUID(), L = (o) => JSON.stringify({ sessionId: id, cwd: PROJ, uuid: randomUUID(), ...o });
	await fs.writeFile(path.join(tdir, id + '.jsonl'), [...lines.map(([who, text], i) => L({ type: who === 'u' ? 'user' : 'assistant', timestamp: ts(ago - i), message: { role: who === 'u' ? 'user' : 'assistant', content: who === 'u' ? text : [{ type: 'text', text }] } })), JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id })].join('\n') + '\n');
	return id;
}
const OUTLINE = await plant('Doc outline pane width', [['u', 'make the outline panel resizable with a grip'], ['a', 'Done: the outline pane has a width grip; the iPhone release of a drag is unchecked.']]);
const POWER = await plant('Wall power meter', [['u', 'show the wall watts in the host bar'], ['a', `The HA token is ${KEY} and it reads the plug every minute.`]], 50);
const GUEST = await plant('Guest visit plan', [['u', 'plan the guest visit: airport pickup and groceries'], ['a', 'Pickup at 6, groceries on Friday.']], 400);

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'OUTBOX_HOLD_MS=60000', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const errs = [];
const browser = await launch();
try {
	// ---- API
	await api('PATCH', `/api/sessions/${GUEST}`, { archived: true });
	const f1 = await waitFor(async () => { const r = await api('GET', '/api/find?q=outline'); return r.j.chats?.length && !r.j.pending ? r.j : null; }, { timeout: 20000 });
	check('api: a title match comes first and says why', f1?.chats?.[0]?.id === OUTLINE && f1.chats[0].why.includes('title'), JSON.stringify(f1?.chats?.[0]));
	const f2 = (await api('GET', '/api/find?q=' + encodeURIComponent('token reads'))).j;
	const pw = f2.chats?.find((c) => c.id === POWER);
	check('api: a text match carries a snippet', Boolean(pw?.snip?.text), JSON.stringify(pw?.snip));
	check('api: the snippet never shows the secret', pw && !JSON.stringify(f2).includes(KEY) && !JSON.stringify(f2).includes(KEY.slice(4, 14)) && /\[redacted\]/.test(pw.snip.text), pw?.snip?.text);
	const f3 = (await api('GET', '/api/find?q=guest')).j;
	check('api: archived chats are searched, tagged archived', f3.chats?.[0]?.id === GUEST && f3.chats[0].archived === true, JSON.stringify(f3.chats?.[0]));
	const f4 = (await api('GET', '/api/find?q=' + encodeURIComponent('make the outline pane wider on iPhone'))).j;
	check('api: a sentence finds the chat with most of its words', f4.chats?.[0]?.id === OUTLINE, JSON.stringify(f4.chats?.map((c) => c.title)));
	check('api: a sentence gets a guess, and a chat not started in build is ruled out with the reason', f4.guess?.kind === 'new' && f4.guess.blocked?.id === OUTLINE && /not started in build/.test(f4.guess.blocked.why) && f4.guess.project === 'aviary', JSON.stringify(f4.guess));
	check('api: projects match by name', (await api('GET', '/api/find?q=avia')).j.projects?.[0]?.name === 'aviary');
	check('api: outbox refuses a bad target and an empty text', (await api('POST', '/api/outbox', { to: 'nope', text: 'x' })).status === 400 && (await api('POST', '/api/outbox', { to: OUTLINE, text: '  ' })).status === 400 && (await api('POST', '/api/outbox', { to: randomUUID(), text: 'x' })).status === 404);
	const ob = await api('POST', '/api/outbox', { to: OUTLINE, text: 'held one' });
	check('api: outbox holds a send and says when it goes', ob.status === 202 && ob.j.id && ob.j.due > Date.now() + 50_000, JSON.stringify(ob));
	check('api: it is waiting', (await api('GET', `/api/outbox/${ob.j.id}`)).j.state === 'waiting');
	const un = await api('DELETE', `/api/outbox/${ob.j.id}`);
	check('api: Undo gives the text back; a second Undo is too late', un.j.text === 'held one' && (await api('DELETE', `/api/outbox/${ob.j.id}`)).status === 410);

	// ---- desktop
	const mode = () => document.querySelector('.qf-mode .qf-what')?.textContent || '';
	const rows = () => [...document.querySelectorAll('.qf-row .qf-name')].map((x) => x.textContent);
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`desktop: ${e.message}`));
		const posts = []; page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/(outbox|concierge\/thought)/.test(r.url())) posts.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() || ''}`); });
		await page.route('**/api/concierge/thought', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ to: 'concierge', session: null, queued: false }) }));
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(400);
		check('desktop: the search module is not loaded at boot', !(await page.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/js/quick-find.js')))));
		await page.keyboard.press('Control+k');
		check('desktop: ⌃K opens the Quick thought box, focused', Boolean(await waitFor(() => page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') || null), { timeout: 3000 })));
		// nothing typed (Ben, 2026-12-14): the starter set fills the space: recent chats (newest first, no archived one, no concierge), no send buttons, no mode line
		const st0 = await waitFor(() => page.evaluate(() => { const k = [...document.querySelectorAll('.qf-row[data-key^="p:"], .qf-row[data-key^="s:"]')]; return k.length ? { verse: [...document.querySelectorAll('.qf-verse > div')].map((x) => x.textContent), heads: [...document.querySelectorAll('.qf-head')].map((x) => x.firstChild.textContent), names: k.map((x) => x.querySelector('.qf-name').textContent), send: Boolean(document.querySelector('.qf-row .qf-send')), list: getComputedStyle(document.querySelector('.qf-list')).visibility, mode: getComputedStyle(document.querySelector('.qf-mode')).visibility, top: document.querySelector('.qf-row.qf-top')?.classList.contains('blank') } : null; }), { timeout: 4000 });
		check('desktop: nothing typed: the newest chat is Suggested (nothing needs him), the next under Recent, never the archived one', st0?.heads.join('|') === 'Suggested|Recent' && st0.names.join('|') === 'Doc outline pane width|Wall power meter', JSON.stringify(st0));
		check('desktop: nothing typed: a haiku of three lines above the suggestion (the local one: the muse is off on a test instance)', st0?.verse.length === 3 && st0.verse[0] === 'All the chats are still', JSON.stringify(st0?.verse));
		check('desktop: nothing typed: no send buttons, no mode line, the top row dimmed', st0 && !st0.send && st0.list === 'visible' && st0.mode === 'hidden' && st0.top, JSON.stringify(st0));
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="s:"] .qf-snip')].some((x) => x.textContent.trim()) || null), { timeout: 5000 }); // the last words come after the rows (POST /api/previews)
		const snips = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.qf-row[data-key^="p:"], .qf-row[data-key^="s:"]')].map((x) => [x.querySelector('.qf-name').textContent, x.querySelector('.qf-snip')?.textContent || ''])));
		check('desktop: nothing typed: a chat shows its last words, a secret in them masked; the suggestion says why', /HA token is •••• hidden/.test(snips['Wall power meter'] || '') && !JSON.stringify(snips).includes(KEY.slice(4, 14)) && snips['Doc outline pane width'] === 'Where you left off', JSON.stringify(snips));
		await page.screenshot({ path: path.join(OUT, 'desktop-starter.png') });
		await page.keyboard.press('ArrowDown');
		check('desktop: nothing typed: ↓ picks the first chat, Enter would open it, its actions are Open|Pin|Preview', /open “Doc outline pane width”/.test(await page.evaluate(mode)) && await page.evaluate(() => [...document.querySelectorAll('.qf-mode .qf-act')].map((b) => b.textContent).join('|') === 'Open|Pin|Preview'), await page.evaluate(mode));
		await page.keyboard.press('Escape');
		await page.keyboard.type('outline');
		const searched = (name) => page.evaluate((n) => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === n) || null, name); // a search's row, not the starter's
		await waitFor(() => searched('Doc outline pane width'), { timeout: 8000 });
		const r1 = await page.evaluate(rows);
		check('desktop: the top row is the quick thought, then the chat', r1[0] === 'Send as a quick thought' && r1.includes('Doc outline pane width'), JSON.stringify(r1));
		check('desktop: the mode line says Enter sends to the concierge', /Enter: send to the concierge/.test(await page.evaluate(mode)));
		await page.keyboard.press('ArrowDown');
		check('desktop: ↓ moves to the chat: Enter now opens it', /open “Doc outline pane width”/.test(await page.evaluate(mode)), await page.evaluate(mode));
		await page.keyboard.press('Tab');
		check('desktop: Tab: send here, 5 s to undo', /send to “Doc outline pane width” \(5 s to undo\)/.test(await page.evaluate(mode)), await page.evaluate(mode));
		check('desktop: the highlighted row\'s actions show in the mode line, the row does not grow', await page.evaluate(() => [...document.querySelectorAll('.qf-mode .qf-act')].map((b) => b.textContent).join('|') === 'Open|Send here|Continue here|Pin|Preview' && !document.querySelector('.qf-row .qf-act')), await page.evaluate(() => [...document.querySelectorAll('.qf-mode .qf-act')].map((b) => b.textContent).join('|')));
		await page.keyboard.press('Escape');
		check('desktop: Esc goes back to the top row and keeps the sheet', /send to the concierge/.test(await page.evaluate(mode)) && await page.evaluate(() => !document.getElementById('sheet').hidden));
		await page.screenshot({ path: path.join(OUT, 'desktop-results.png') });
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(400);
		check('desktop: Enter on the chat opens it', (await page.evaluate(() => location.hash)) === `#/s/${OUTLINE}`, await page.evaluate(() => location.hash));
		check('desktop: the toast offers the thought back', await page.evaluate(() => /Back to the thought/.test(document.getElementById('toast').textContent)));
		// Continue here (Ben, 2026-12-14): the chat opens with the typed text in its message box, after the draft it had; nothing is sent
		// from ANOTHER chat (the usual case: the chat is opened and loads its draft), and the server copy must get the result
		await page.focus('#input'); await page.keyboard.type('earlier draft'); await sleep(1600); // pushed to the server copy (1.2 s)
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, POWER); await waitFor(() => page.evaluate((id) => (window.location.hash === `#/s/${id}` && !document.getElementById('input').disabled) || null, POWER), { timeout: 5000 });
		const prefPuts = []; const onPut = (r) => { if (r.method() === 'PUT' && r.url().includes('/api/prefs')) prefPuts.push(r.postData() || ''); }; page.on('request', onPut);
		await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') || null), { timeout: 3000 });
		await page.keyboard.type('also the grip colour');
		await waitFor(() => page.evaluate(() => document.querySelector('.qf-row[data-key^="c:"], .qf-row[data-key^="g:"]') || null), { timeout: 8000 });
		const sentBefore = posts.length;
		const pickRow = async (title) => { for (let i = 0; i < 8; i++) { await page.keyboard.press('ArrowDown'); if (await page.evaluate((t) => document.querySelector('.qf-row.on .qf-name')?.textContent === t, title)) return true; } return false; };
		check('desktop: Continue here: the chat row can be highlighted', await pickRow('Doc outline pane width'));
		for (let i = 0; i < 6 && !/continue in/.test(await page.evaluate(mode)); i++) await page.keyboard.press('Tab');
		check('desktop: Tab reaches Continue here, the mode line says what it does', /continue in “Doc outline pane width” \(what you typed goes in its box\)/.test(await page.evaluate(mode)), await page.evaluate(mode));
		await page.keyboard.press('Enter');
		const cont = await waitFor(() => page.evaluate((id) => location.hash === `#/s/${id}` && document.getElementById('sheet').hidden && document.getElementById('input').value.includes('grip colour') ? document.getElementById('input').value : null, OUTLINE), { timeout: 5000 });
		check('desktop: Continue here opens the chat with the text after its draft, focused', cont === 'earlier draft\n\nalso the grip colour' && await page.evaluate(() => document.activeElement?.id === 'input'), JSON.stringify(cont));
		check('desktop: Continue here sends nothing', posts.length === sentBefore, JSON.stringify(posts.slice(sentBefore)));
		check('desktop: Continue here saves the draft to the server copy too', Boolean(await waitFor(() => prefPuts.some((b) => b.includes('also the grip colour') && b.includes('earlier draft')) || null, { timeout: 4000 })), JSON.stringify(prefPuts));
		page.off('request', onPut);
		await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); await sleep(300); // leave the chat's box empty for what follows
		// ⌃Enter sends the text to the highlighted chat, held, with Undo that brings the text back
		await page.keyboard.press('Control+k'); await page.keyboard.type('outline');
		await waitFor(() => searched('Doc outline pane width'), { timeout: 8000 });
		const before = posts.filter((p) => p.startsWith('POST /api/outbox')).length;
		// ⌃Enter does the highlighted row's action AND opens the chat in its own popup (Ben, 2026-12-16): on Open (the default) only the window
		const pops = []; page.on('popup', (p) => pops.push(p));
		const popUrl = async (n) => { const p = await waitFor(() => pops[n] || null, { timeout: 4000 }); if (!p) return null; await waitFor(() => (/#\/s\//.test(p.url()) ? true : null), { timeout: 4000 }); return p.url(); };
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Control+Enter');
		const u0 = await popUrl(0);
		check('desktop: ⌃Enter on a highlighted chat (Open) opens it in a popup window, nothing sent', /\?pop=1#\/s\//.test(u0 || '') && u0.endsWith(OUTLINE) && posts.filter((p) => p.startsWith('POST /api/outbox')).length === before, u0);
		check('desktop: …the sheet closed', await page.evaluate(() => document.getElementById('sheet').hidden));
		await pops[0]?.close();
		await page.keyboard.press('Control+k'); await page.keyboard.type('outline'); await waitFor(() => searched('Doc outline pane width'), { timeout: 8000 });
		// on Send here (Tab): the send, with Undo, plus the window
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab'); await page.keyboard.press('Control+Enter'); await page.keyboard.press('Control+Enter');
		const u1 = await popUrl(1);
		check('desktop: ⌃Enter on Send here also opens the chat in a popup', /\?pop=1#\/s\//.test(u1 || '') && u1.endsWith(OUTLINE), u1);
		const tw = await waitFor(() => page.evaluate(() => { const t = document.getElementById('toast'); return !t.hidden && document.getElementById('sheet').hidden && /Sending to “Doc outline pane width”/.test(t.textContent) ? t.textContent : null; }), { timeout: 4000 });
		check('desktop: ⌃Enter sends at once: the sheet closes, the toast names the chat with Undo', Boolean(tw) && /Undo/.test(tw), tw);
		check('desktop: the toast links to the chat it sends to', await page.evaluate((id) => document.querySelector('#toast a.tlink')?.getAttribute('href') === `#/s/${id}` && /Doc outline pane width/.test(document.querySelector('#toast a.tlink').textContent), OUTLINE));
		await page.screenshot({ path: path.join(OUT, 'desktop-toast.png'), clip: await page.evaluate(() => { const r = document.getElementById('toast').getBoundingClientRect(); return { x: r.x - 20, y: r.y - 20, width: r.width + 40, height: r.height + 40 }; }) });
		check('desktop: the link shows the chat\'s identicon, 18 px', await page.evaluate(() => { const i = document.querySelector('#toast a.tlink .ident'); const r = i?.getBoundingClientRect(); return Boolean(i && /url\(/.test(getComputedStyle(i).backgroundImage) && Math.round(r.width) === 18 && Math.round(r.height) === 18); }));
		check('desktop: a double ⌃Enter sends once', posts.filter((p) => p.startsWith('POST /api/outbox')).length === before + 1, JSON.stringify(posts));
		check('desktop: it went to the outbox as typed', posts.some((p) => p.startsWith('POST /api/outbox') && p.includes(OUTLINE) && p.includes('"text":"outline"')), JSON.stringify(posts));
		await page.click('#toast button');
		check('desktop: Undo cancels it and reopens the box with the text', Boolean(await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden && document.querySelector('.thoughtsheet textarea')?.value === 'outline' || null), { timeout: 4000 })) && posts.some((p) => p.startsWith('DELETE /api/outbox/')));
		// the secret is masked on the page too
		const focusAfterUndo = await page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') ? 'box' : document.activeElement?.id || document.activeElement?.tagName);
		check('desktop: after Undo the box has the focus', focusAfterUndo === 'box', focusAfterUndo);
		await pops[1]?.close();
		// Continue here (Tab ×2): the text goes into the chat's draft and the popup opens with it in its box; nothing is sent
		{
			await page.keyboard.press('Control+a'); await page.keyboard.type('outline grip'); await waitFor(() => page.evaluate(() => document.querySelector('.thoughtsheet textarea')?.value === 'outline grip' && [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Doc outline pane width') || null), { timeout: 8000 }); await sleep(600);
			const sent0 = posts.length, puts = []; const onPut = (r) => { if (r.method() === 'PUT' && r.url().includes('/api/prefs')) puts.push(r.postData() || ''); }; page.on('request', onPut);
			let on = false; for (let i = 0; i < 8 && !on; i++) { await page.keyboard.press('ArrowDown'); on = await page.evaluate(() => document.querySelector('.qf-row.on .qf-name')?.textContent === 'Doc outline pane width'); }
			for (let i = 0; i < 6 && on && !/continue in/.test(await page.evaluate(mode)); i++) await page.keyboard.press('Tab');
			check('desktop: Continue here is highlighted for ⌃Enter', on && /continue in “Doc outline pane width”/.test(await page.evaluate(mode)), await page.evaluate(mode));
			if (on) await page.keyboard.press('Control+Enter');
			const u2 = await popUrl(2), pw = pops[2];
			const box = pw ? await waitFor(() => pw.evaluate(() => (document.getElementById('input')?.value || '').includes('outline grip') ? document.getElementById('input').value : null).catch(() => null), { timeout: 6000 }) : null;
			check('desktop: ⌃Enter on Continue here opens the chat in a popup with the text in its box', /\?pop=1#\/s\//.test(u2 || '') && u2.endsWith(OUTLINE) && /outline grip$/.test(box || ''), JSON.stringify([u2, box]));
			check('desktop: …the draft went to the server copy and nothing was sent', puts.some((b) => b.includes('outline grip')) && posts.length === sent0, JSON.stringify([puts, posts.slice(sent0)]));
			page.off('request', onPut);
			// again while that window is still open: it is reused, and its box takes the new draft (storage event)
			await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') || null), { timeout: 3000 });
			await page.keyboard.type('outline resizable'); await waitFor(() => page.evaluate(() => document.querySelector('.thoughtsheet textarea')?.value === 'outline resizable' && [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Doc outline pane width') || null), { timeout: 8000 }); await sleep(600);
			let on2 = false; for (let i = 0; i < 8 && !on2; i++) { await page.keyboard.press('ArrowDown'); on2 = await page.evaluate(() => document.querySelector('.qf-row.on .qf-name')?.textContent === 'Doc outline pane width'); }
			for (let i = 0; i < 6 && on2 && !/continue in/.test(await page.evaluate(mode)); i++) await page.keyboard.press('Tab');
			if (on2) await page.keyboard.press('Control+Enter');
			const box2 = pw ? await waitFor(() => pw.evaluate(() => /outline resizable$/.test(document.getElementById('input')?.value || '') ? document.getElementById('input').value : null).catch(() => null), { timeout: 6000 }) : null;
			check('desktop: Continue here into a window already open on that chat: the same window, its box gets the text', on2 && pops.length === 3 && box2 === 'outline grip\n\noutline resizable', JSON.stringify([on2, pops.length, box2]));
			if (pw) { await pw.evaluate(() => { const i = document.getElementById('input'); i.value = ''; i.dispatchEvent(new Event('input')); }).catch(() => {}); await sleep(1500); await pw.close(); }
			// an archived chat opens in a window too
			await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') || null), { timeout: 3000 });
			await page.keyboard.type('guest'); await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Guest visit plan') || null), { timeout: 8000 }); await sleep(500);
			let on3 = false; for (let i = 0; i < 8 && !on3; i++) { await page.keyboard.press('ArrowDown'); on3 = await page.evaluate(() => document.querySelector('.qf-row.on .qf-name')?.textContent === 'Guest visit plan'); }
			if (on3) await page.keyboard.press('Control+Enter');
			const pg = on3 ? await waitFor(() => pops[3] || null, { timeout: 4000 }) : null;
			const gt = pg ? await waitFor(() => pg.evaluate(() => /Guest visit plan/.test(document.getElementById('title')?.textContent || '') && /Pickup at 6/.test(document.getElementById('log')?.textContent || '') ? true : null).catch(() => null), { timeout: 8000 }) : null;
			check('desktop: ⌃Enter on an archived chat opens it in a window, showing its transcript', on3 && (pg?.url() || '').endsWith(GUEST) && gt === true, JSON.stringify([on3, pg?.url(), gt]));
			await pg?.close();
			await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') || null), { timeout: 3000 });
		}
		await page.focus('.thoughtsheet textarea'); await page.keyboard.press('Control+a'); await page.keyboard.type('token reads');
		await waitFor(() => page.evaluate(() => document.querySelector('.qf-secret') || null), { timeout: 8000 });
		check('desktop: a secret in a snippet shows as hidden, never its value', await page.evaluate((k) => !document.querySelector('.qf-list').textContent.includes(k.slice(4, 14)) && /•••• hidden/.test(document.querySelector('.qf-list').textContent), KEY));
		// archived chats show, tagged
		await page.keyboard.press('Control+a'); await page.keyboard.type('guest');
		check('desktop: an archived chat shows, tagged archived', Boolean(await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row')].some((r) => r.textContent.includes('Guest visit plan') && r.querySelector('.qf-tag.arch')) || null), { timeout: 8000 })));
		// a sentence: "Where it could go"
		await page.keyboard.press('Control+a'); await page.keyboard.type('make the outline pane wider on iPhone');
		const wh = await waitFor(() => page.evaluate(() => { const h = [...document.querySelectorAll('.qf-head')].find((x) => /Where it could go/.test(x.textContent)); return h ? document.querySelector('.qf-list').textContent : null; }), { timeout: 8000 });
		check('desktop: a task shows where it could go, with the reason a chat was ruled out', /New chat in aviary/.test(wh || '') && /not started in build/.test(wh || ''), wh?.slice(0, 300));
		await page.screenshot({ path: path.join(OUT, 'desktop-guess.png') });
		// typing again puts the highlight back on the top row
		await page.keyboard.press('ArrowDown'); await page.keyboard.type(' ');
		check('desktop: typing again puts the highlight back on the top row', /send to the concierge/.test(await page.evaluate(mode)), await page.evaluate(mode));
		// Enter on the top row is still the quick thought (⌘/Ctrl+Enter too, as before)
		await page.keyboard.press('Control+Enter');
		check('desktop: ⌃Enter on the top row sends the quick thought, as before', Boolean(await waitFor(() => posts.some((p) => p.startsWith('POST /api/concierge/thought') && p.includes('make the outline pane wider')) || null, { timeout: 4000 })), JSON.stringify(posts));
		await page.close();
	}


	// ---- nothing typed (Ben, 2026-12-14): chats that need him first, then the working ones, then Recent; a held list answer marks them
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`starter: ${e.message}`));
		await page.route(/\/api\/sessions\?/, async (r) => { const res = await r.fetch(); const j = await res.json(); for (const s of j.sessions || []) { if (s.id === POWER) { s.state = 'idle'; s.asks = 1; } if (s.id === OUTLINE) s.state = 'running'; } await r.fulfill({ response: res, json: j }); });
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(300);
		await page.keyboard.press('Control+k');
		const g = await waitFor(() => page.evaluate(() => { const heads = [...document.querySelectorAll('.qf-head')].map((x) => x.firstChild.textContent); if (!heads.includes('Working')) return null; const rs = '.qf-row[data-key^="p:"], .qf-row[data-key^="s:"]'; const row = (t) => [...document.querySelectorAll(rs)].find((x) => x.querySelector('.qf-name').textContent === t); const tags = (t) => [...(row(t)?.querySelectorAll('.qf-tag') || [])].map((x) => x.textContent); return { heads, verse: [...document.querySelectorAll('.qf-verse > div')].map((x) => x.textContent), why: row('Wall power meter')?.querySelector('.qf-snip')?.textContent, power: tags('Wall power meter'), outline: tags('Doc outline pane width'), order: [...document.querySelectorAll(rs)].map((x) => x.querySelector('.qf-name').textContent) }; }), { timeout: 5000 });
		check('starter: the chat with an open card is Suggested (so not again under Needs you), the running one under Working', g && g.heads.join('|') === 'Suggested|Working' && g.order.join('|') === 'Wall power meter|Doc outline pane width' && g.why === 'It is waiting on you', JSON.stringify(g));
		check('starter: their rows say so; the local haiku is about the question', g?.power.includes('waiting on you') && g?.outline.includes('working now') && g?.verse[0] === 'A question waits here', JSON.stringify(g));
		await sleep(300); await page.screenshot({ path: path.join(OUT, 'desktop-starter-needs.png') });
		// Haiku's answer (lib/muse.mjs, stubbed: no model call in a test) replaces the haiku and the pick in place
		await page.keyboard.press('Escape'); await waitFor(() => page.evaluate(() => document.getElementById('sheet').hidden || null), { timeout: 3000 });
		await page.route(/\/api\/find\/muse/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ account: 'personal', haiku: ['Watts hum in the wall', 'an outline waits for its grip', 'which first? the grip, friend'], pick: OUTLINE, why: 'Its grip still needs a phone check', stale: false }) }));
		await page.keyboard.press('Control+k');
		const m = await waitFor(() => page.evaluate(() => { const v = [...document.querySelectorAll('.qf-verse > div')].map((x) => x.textContent); const p = document.querySelector('.qf-row[data-key^="p:"]'); return v[0] === 'Watts hum in the wall' ? { v, pick: p?.querySelector('.qf-name').textContent, why: p?.querySelector('.qf-snip').textContent, heads: [...document.querySelectorAll('.qf-head')].map((x) => x.firstChild.textContent) } : null; }), { timeout: 5000 });
		check('starter: Haiku\'s haiku and pick replace the local ones; the open-card chat goes back under Needs you', m?.pick === 'Doc outline pane width' && m.why === 'Its grip still needs a phone check' && m.heads.join('|') === 'Suggested|Needs you', JSON.stringify(m));
		await sleep(300); await page.screenshot({ path: path.join(OUT, 'desktop-starter-muse.png') });
		await page.keyboard.press('Escape'); await waitFor(() => page.evaluate(() => document.getElementById('sheet').hidden || null), { timeout: 3000 });
		await page.unroute(/\/api\/find\/muse/); await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.querySelector('.qf-row[data-key^="p:"]') || null), { timeout: 4000 });
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
		check('starter: ↓ Enter opens the chat that needs him', Boolean(await waitFor(() => page.evaluate((id) => (location.hash === `#/s/${id}` && document.getElementById('sheet').hidden) || null, POWER), { timeout: 4000 })), await page.evaluate(() => location.hash));
		await page.close();
	}

	// ---- calm: results never blink, nothing moves, a late answer for an older query never lands, previews (Ben, 2026-12-13)
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		await page.route(/\/api\/find\/peek\/[0-9a-f-]+\/summary$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: 'A stubbed summary of the chat.' }) })); // no model call in a test
		page.on('pageerror', (e) => errs.push(`calm: ${e.message}`));
		const outbox = []; page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/outbox')) outbox.push(r.postData()); });
		// the first query "zz" answers late (1.5 s) with a fake chat: it must never reach the screen once a newer query is typed
		await page.route(/\/api\/find\?q=zz(&|$)/, async (r) => { await sleep(1500); await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chats: [{ id: '00000000-0000-4000-8000-000000000000', title: 'STALE ANSWER', project: 'x', account: 'personal', state: 'idle', why: ['title'], snip: null, last: 1 }], projects: [], guess: null }) }); });
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(300);
		await page.keyboard.press('Control+k'); await waitFor(() => page.evaluate(() => document.querySelector('.thoughtsheet .qf-wrap') || null), { timeout: 4000 }); await sleep(300);
		const geo = () => page.evaluate(() => { const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return [Math.round(b.top * 2) / 2, Math.round(b.height * 2) / 2]; }; return { sheet: r('#sheet'), box: r('.thoughtsheet .tbox'), wrap: r('.qf-wrap'), mode: r('.qf-mode') }; });
		const g0 = await geo();
		check('calm: before typing: the starter set, no mode line, and the result area keeps its full height', await page.evaluate(() => getComputedStyle(document.querySelector('.qf-list')).visibility === 'visible' && Boolean(document.querySelector('.qf-row[data-key^="s:"]')) && getComputedStyle(document.querySelector('.qf-mode')).visibility === 'hidden') && g0.wrap[1] > 200, JSON.stringify(g0));
		// sample every frame: geometry, which rows are on screen, layout shifts (all of them, typing or not)
		await page.evaluate(() => {
			window.__s = { geo: new Set(), sets: [], shift: 0, stale: false, bar: false, run: true };
			new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__s.shift += e.value; }).observe({ type: 'layout-shift' });
			const tick = () => { const s = window.__s; if (!s.run) return; const r = (sel) => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? `${Math.round(b.top)}/${Math.round(b.height)}` : '-'; };
				s.geo.add([r('#sheet'), r('.thoughtsheet .tbox'), r('.qf-wrap')].join(' '));
				const keys = [...document.querySelectorAll('.qf-list .qf-row')].map((x) => x.dataset.key).join(',') + '|' + (document.querySelector('.qf-empty')?.textContent.slice(0, 12) || '');
				if (s.sets.at(-1) !== keys) s.sets.push(keys);
				if (document.querySelector('.qf-list').textContent.includes('STALE ANSWER')) s.stale = true;
				if (document.querySelector('.qf-bar.on')) s.bar = true;
				requestAnimationFrame(tick); };
			requestAnimationFrame(tick);
		});
		await page.keyboard.type('outline', { delay: 70 });
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Doc outline pane width') || null), { timeout: 8000 });
		const afterFirst = (await page.evaluate(() => window.__s.sets.length));
		check('calm: typing a word swaps the list once: no title-only flash, no empty frame in between', afterFirst <= 2, JSON.stringify(await page.evaluate(() => window.__s.sets)));
		await page.evaluate(() => { window.__s.mark = window.__s.sets.length; window.__s.lost = false; const o = new MutationObserver(() => { if (![...document.querySelectorAll('.qf-row .qf-name')].some((x) => x.textContent === 'Doc outline pane width')) window.__s.lost = true; }); o.observe(document.querySelector('.qf-list'), { childList: true, subtree: true }); window.__s.obs = o; });
		await page.keyboard.type(' grip', { delay: 70 }); await sleep(900);
		check('calm: typing on keeps the rows on screen until the new set is ready', !(await page.evaluate(() => window.__s.lost)) && (await page.evaluate(() => window.__s.sets.length - window.__s.mark)) <= 1, JSON.stringify(await page.evaluate(() => window.__s.sets.slice(window.__s.mark))));
		// a late answer for an older query: "zz" is asked, then "guest" is typed before it answers
		await page.keyboard.press('Control+a'); await page.keyboard.type('zz'); await sleep(420);
		check('calm: a hairline says it is updating while an answer is out', await page.evaluate(() => Boolean(document.querySelector('.qf-bar.on'))));
		await page.keyboard.press('Control+a'); await page.keyboard.type('guest');
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Guest visit plan') || null), { timeout: 8000 });
		await sleep(1800); // the "zz" answer arrives now
		check('calm: a late answer for an older query never replaces newer results', !(await page.evaluate(() => window.__s.stale)) && await page.evaluate(() => [...document.querySelectorAll('.qf-row .qf-name')].some((x) => x.textContent === 'Guest visit plan')) && !(await page.evaluate(() => document.querySelector('.qf-bar.on'))));
		// a slow answer (a cold meaning model): the old set stays, no "nothing found" in between, then the new set lands
		await page.route(/\/api\/find\?q=power(&|$)/, async (r) => { await sleep(2200); await r.continue(); });
		await page.keyboard.press('Control+a'); await page.keyboard.type('power');
		await sleep(1600);
		check('calm: a slow answer: the old rows stay, nothing says "nothing found" meanwhile', await page.evaluate(() => [...document.querySelectorAll('.qf-row .qf-name')].some((x) => x.textContent === 'Guest visit plan') && !/Nothing found/.test(document.querySelector('.qf-list').textContent) && Boolean(document.querySelector('.qf-bar.on'))));
		check('calm: …then it lands', Boolean(await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Wall power meter') || null), { timeout: 5000 })));
		// a failing search says so; never "nothing found", never the old chats under the new text
		await page.route(/\/api\/find\?q=broken(&|$)/, (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'the search index is still reading' }) }));
		await page.keyboard.press('Control+a'); await page.keyboard.type('broken');
		check('calm: a failing search says it is not ready', Boolean(await waitFor(() => page.evaluate(() => /Search is not ready/.test(document.querySelector('.qf-list').textContent) && !document.querySelector('.qf-row.qf-chatrow') || null), { timeout: 6000 })));
		await page.keyboard.press('Control+a'); await page.keyboard.type('qqzzxxnothing'); await waitFor(() => page.evaluate(() => /Nothing found/.test(document.querySelector('.qf-list').textContent) || null), { timeout: 6000 });
		check('calm: "nothing found" has the same height as results', (await geo()).wrap[1] === g0.wrap[1]);
		await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); await sleep(300);
		check('calm: emptied, the starter set is back (same space)', Boolean(await waitFor(() => page.evaluate(() => (document.querySelector('.qf-row[data-key^="s:"]') && !document.querySelector('.qf-row[data-key^="c:"]') && getComputedStyle(document.querySelector('.qf-mode')).visibility === 'hidden') || null), { timeout: 2000 })));
		const s1 = await page.evaluate(() => { window.__s.run = false; window.__s.obs?.disconnect(); return { geo: [...window.__s.geo], shift: window.__s.shift }; });
		check('calm: the sheet, the box and the result area never moved or resized', s1.geo.length === 1, JSON.stringify(s1.geo));
		check('calm: no layout shift at all while typing', s1.shift < 0.001, String(s1.shift));
		await page.screenshot({ path: path.join(OUT, 'calm-empty.png') });
		// preview: Space on the highlighted row, right-click, Esc; the box keeps its text
		await page.keyboard.type('outline'); await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.qf-row[data-key^="c:"] .qf-name')].some((x) => x.textContent === 'Doc outline pane width') || null), { timeout: 8000 });
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab'); // on Send here the mode line's dot stays a dot (it once took the ↑ button's .send class: a 36 px gradient square that shoved the text)
		const dot = await page.evaluate(() => { const d = document.querySelector('.qf-mode .qf-dot'), b = d?.getBoundingClientRect(); return { w: b?.width, h: b?.height, on: document.querySelector('.qf-act.on')?.textContent }; });
		check('mode line: the dot before "Enter: send to…" is an 8 px dot, not a button square', dot.on === 'Send here' && dot.w === 8 && dot.h === 8, JSON.stringify(dot));
		await page.keyboard.press('Shift+Tab'); await page.keyboard.press(' ');
		const pk = await waitFor(() => page.evaluate(() => { const p = document.querySelector('.qf-peek:not([hidden])'); return p && /width grip/.test(p.textContent) ? p.textContent : null; }), { timeout: 5000 });
		check('peek: Space on the highlighted chat previews it: title, its last message and Claude\'s reply', Boolean(pk) && /Doc outline pane width/.test(pk) && /make the outline panel resizable/.test(pk) && /Open/.test(pk) && /Send here/.test(pk), pk?.slice(0, 200));
		check('peek: the box keeps its text and the focus', await page.evaluate(() => document.querySelector('.thoughtsheet textarea').value === 'outline' && document.activeElement?.matches('.thoughtsheet textarea')));
		await sleep(300); await page.screenshot({ path: path.join(OUT, 'peek-desktop.png') });
		// Tab / Shift+Tab walk the card's actions (Ben, 2026-12-14); Enter presses the one it is on, none: Open; the Haiku summary fills in (stubbed: no model call in a test)
		const kf = () => page.evaluate(() => [...document.querySelectorAll('.qp-acts .btn')].map((b) => b.classList.contains('kf') ? b.textContent : null).filter(Boolean).join());
		check('peek: the Haiku summary shows in the card', Boolean(await waitFor(() => page.evaluate(() => /A stubbed summary/.test(document.querySelector('.qp-sum')?.textContent || '') || null), { timeout: 4000 })));
		await page.keyboard.press('Tab'); const t1 = await kf(); await page.keyboard.press('Tab'); const t2 = await kf(); await page.keyboard.press('Shift+Tab'); const t3 = await kf();
		check('peek: Tab walks the actions, Shift+Tab goes back', t1 === 'Open' && t2 === 'Send here' && t3 === 'Open', [t1, t2, t3].join(' | '));
		check('peek: Tab keeps the focus in the box and the card open', await page.evaluate(() => !document.querySelector('.qf-peek').hidden && document.activeElement?.matches('.thoughtsheet textarea')));
		await page.keyboard.press('Shift+Tab'); // wraps to Close
		check('peek: Enter presses the action Tab is on (Close)', (await kf()) === 'Close' && (await (async () => { await page.keyboard.press('Enter'); return page.evaluate(() => document.querySelector('.qf-peek').hidden && !document.getElementById('sheet').hidden && !/^#\/s\//.test(location.hash)); })()));
		await page.keyboard.press('ArrowDown'); await page.keyboard.press(' ');
		await waitFor(() => page.evaluate(() => !document.querySelector('.qf-peek').hidden || null), { timeout: 3000 });
		await page.keyboard.press(' ');
		check('peek: Space again closes it, no space typed', await page.evaluate(() => document.querySelector('.qf-peek').hidden && document.querySelector('.thoughtsheet textarea').value === 'outline'));
		await page.click('.qf-row[data-key="c:' + OUTLINE + '"]', { button: 'right' });
		check('peek: right-click previews too', Boolean(await waitFor(() => page.evaluate(() => !document.querySelector('.qf-peek').hidden || null), { timeout: 3000 })));
		await page.keyboard.press('Escape');
		check('peek: Esc closes the preview, not the sheet', await page.evaluate(() => document.querySelector('.qf-peek').hidden && !document.getElementById('sheet').hidden));
		await page.keyboard.press('Control+a'); await page.keyboard.type('token reads');
		await waitFor(() => page.evaluate((id) => document.querySelector(`.qf-row[data-key="c:${id}"]`) || null, POWER), { timeout: 8000 });
		await page.click(`.qf-row[data-key="c:${POWER}"]`, { button: 'right' });
		const pp = await waitFor(() => page.evaluate(() => { const p = document.querySelector('.qf-peek:not([hidden])'); return p && /Claude/.test(p.textContent) ? p.textContent : null; }), { timeout: 5000 });
		check('peek: a secret in the preview is masked', Boolean(pp) && !pp.includes(KEY.slice(4, 14)) && /•••• hidden/.test(pp), pp?.slice(0, 200));
		await page.click('.qp-acts .btn.go');
		check('peek: Send here sends what was typed (with Undo)', Boolean(await waitFor(() => outbox.length === 1 || null, { timeout: 4000 })) && outbox[0].includes(POWER) && Boolean(await waitFor(() => page.evaluate(() => /Sending to/.test(document.getElementById('toast').textContent) || null), { timeout: 4000 })));
		await page.click('#toast button'); // Undo
		// ⌃Enter in the card (Ben, 2026-12-16): nothing picked with Tab + text typed = Send here, and the chat opens in its own window
		{
			const pops = []; page.on('popup', (p) => pops.push(p));
			await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden && document.querySelector('.thoughtsheet textarea')?.value === 'token reads' || null), { timeout: 4000 });
			await waitFor(() => page.evaluate((id) => document.querySelector(`.qf-row[data-key="c:${id}"]`) || null, POWER), { timeout: 8000 });
			await page.click(`.qf-row[data-key="c:${POWER}"]`, { button: 'right' }); await waitFor(() => page.evaluate(() => !document.querySelector('.qf-peek').hidden || null), { timeout: 3000 });
			await page.focus('.thoughtsheet textarea'); await page.keyboard.press('Control+Enter');
			const pw = await waitFor(() => pops[0] || null, { timeout: 4000 });
			await waitFor(() => /\?pop=1#\/s\//.test(pw?.url() || '') || null, { timeout: 4000 }); // it opens empty first and gets its address a moment later (js/shell.js popOut)
			check('peek: ⌃Enter sends (Send here) and opens the chat in a popup', Boolean(await waitFor(() => outbox.length === 2 || null, { timeout: 4000 })) && outbox[1].includes(POWER) && /\?pop=1#\/s\//.test(pw?.url() || '') && (pw?.url() || '').endsWith(POWER), JSON.stringify([outbox, pw?.url()]));
			await waitFor(() => page.evaluate(() => (!document.getElementById('toast').hidden && document.querySelector('#toast button')) || null), { timeout: 4000 }); await page.click('#toast button'); // Undo
			await pw?.close();
		}
		await page.close();
	}
	// ---- phone: the row's own send button, and a drag right (the swipe, with a mouse)
	{
		const page = await (await ctx(browser, 'phone')).newPage();
		page.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
		const posts = []; page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/outbox')) posts.push(r.postData()); });
		await page.goto(BASE + '/#/quick-thought');
		await waitFor(() => page.evaluate(() => document.querySelector('.thoughtsheet textarea') || null), { timeout: 15000 });
		await page.fill('.thoughtsheet textarea', 'outline'); await page.dispatchEvent('.thoughtsheet textarea', 'input');
		await waitFor(() => page.evaluate(() => document.querySelector('.qf-row[data-key^="c:"] .qf-send') || null), { timeout: 8000 });
		await page.screenshot({ path: path.join(OUT, 'phone-results.png') });
		const box = await page.evaluate(() => { const r = document.querySelector('.qf-list').getBoundingClientRect(), s = document.getElementById('sheet').getBoundingClientRect(), t = document.querySelector('.thoughtsheet .tbox').getBoundingClientRect(); return { list: r.top, box: t.bottom, sheet: s.top }; });
		check('phone: the box is on top, results under it', box.list >= box.box - 1, JSON.stringify(box));
		await page.click('.qf-row[data-key^="c:"] .qf-send');
		check('phone: the row\'s send button sends what was typed', Boolean(await waitFor(() => posts.length === 1 || null, { timeout: 4000 })) && posts[0].includes(OUTLINE));
		await waitFor(() => page.evaluate(() => (!document.getElementById('toast').hidden && document.querySelector('#toast a.tlink')) || null), { timeout: 4000 });
		await page.screenshot({ path: path.join(OUT, 'phone-toast.png') });
		await page.click('#toast a.tlink');
		check('phone: tapping the chat in the toast opens it, Undo still there', (await waitFor(() => page.evaluate(() => location.hash), { timeout: 3000 })) && (await page.evaluate(() => location.hash)) === `#/s/${OUTLINE}` && await page.evaluate(() => !document.getElementById('toast').hidden && /Undo/.test(document.getElementById('toast').textContent)), await page.evaluate(() => location.hash));
		await page.click('#toast button'); // Undo: the box comes back with the text
		await waitFor(() => page.evaluate(() => { const r = document.querySelector('#sheet:not([hidden]) .qf-row[data-key^="c:"] .qf-send')?.closest('.qf-row')?.getBoundingClientRect(); if (!r) return null; const at = document.elementFromPoint(r.left + 30, r.top + r.height / 2); return at?.closest('.qf-row') ? true : null; }), { timeout: 8000 });
		const rb = await page.evaluate(() => { const r = [...document.querySelectorAll('#sheet .qf-row[data-key^="c:"]')].find((x) => x.textContent.includes('Doc outline pane width')).getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2, w: r.width }; });
		const hashBefore = await page.evaluate(() => location.hash);
		await page.mouse.move(rb.x, rb.y); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(rb.x + (rb.w * 0.6 * i) / 10, rb.y + 1); await page.mouse.up();
		check('phone: a drag right on the row sends it too', Boolean(await waitFor(() => posts.length === 2 || null, { timeout: 4000 })), JSON.stringify(posts));
		check('phone: …and does not also open the chat (the page stays where it was)', (await page.evaluate(() => location.hash)) === hashBefore && await page.evaluate(() => document.getElementById('sheet').hidden), await page.evaluate(() => location.hash));
		await page.close();
	}

	// ---- phone: a long press previews (and stays open when the finger lifts); moving cancels it; the keyboard opening moves nothing
	{
		const page = await (await ctx(browser, 'phone')).newPage();
		page.on('pageerror', (e) => errs.push(`phone2: ${e.message}`));
		await page.goto(BASE + '/#/quick-thought');
		await waitFor(() => page.evaluate(() => document.querySelector('.thoughtsheet textarea') || null), { timeout: 15000 });
		await page.fill('.thoughtsheet textarea', 'outline'); await page.dispatchEvent('.thoughtsheet textarea', 'input');
		await waitFor(() => page.evaluate(() => document.querySelector('.qf-row.qf-chatrow[data-key^="c:"]') || null), { timeout: 8000 }); await sleep(300);
		const at = await page.evaluate((id) => { const r = document.querySelector(`.qf-row[data-key="c:${id}"]`).getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; }, OUTLINE);
		// a press that moves (a scroll or a swipe) is never a hold
		await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x, at.y + 30, { steps: 4 }); await sleep(700); await page.mouse.up();
		check('phone: a press that moves does not preview, and is not a tap either', await page.evaluate(() => document.querySelector('.qf-peek').hidden && !document.getElementById('sheet').hidden && !/^#\/s\//.test(location.hash)));
		await page.mouse.move(at.x, at.y); await page.mouse.down(); await sleep(650);
		check('phone: holding a chat row previews it', await page.evaluate(() => !document.querySelector('.qf-peek').hidden));
		await page.mouse.up(); await sleep(250);
		check('phone: the preview stays open when the finger lifts, the chat did not open', await page.evaluate(() => !document.querySelector('.qf-peek').hidden && !/^#\/s\//.test(location.hash)));
		await sleep(300); await page.screenshot({ path: path.join(OUT, 'peek-phone.png') });
		await page.click('.qp-acts .qp-close');
		check('phone: Close closes it; the text stays', await page.evaluate(() => document.querySelector('.qf-peek').hidden && document.querySelector('.thoughtsheet textarea').value === 'outline'));
		// the keyboard opening: the visible height drops; the box must not move
		const before = await page.evaluate(() => [document.querySelector('.thoughtsheet .tbox').getBoundingClientRect().top, document.getElementById('sheet').getBoundingClientRect().top]);
		const vs = page.viewportSize(); await page.setViewportSize({ width: vs.width, height: Math.round(vs.height * 0.58) }); await sleep(400);
		const after = await page.evaluate(() => [document.querySelector('.thoughtsheet .tbox').getBoundingClientRect().top, document.getElementById('sheet').getBoundingClientRect().top, document.getElementById('sheet').getBoundingClientRect().bottom, innerHeight]);
		check('phone: with less height (the keyboard) the box and the sheet\'s top stay put, its bottom follows', after[0] === before[0] && after[1] === before[1] && after[2] <= after[3] + 1, JSON.stringify({ before, after }));
		await page.screenshot({ path: path.join(OUT, 'phone-short.png') });
		await page.evaluate((id) => document.querySelector(`.qf-row[data-key="c:${id}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), OUTLINE);
		await waitFor(() => page.evaluate(() => /width grip/.test(document.querySelector('.qf-peek').textContent) || null), { timeout: 5000 });
		check('phone: with the keyboard up the preview\'s buttons stay on screen', await page.evaluate(() => { const b = document.querySelector('.qp-acts').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0 && b.height > 0; }));
		await page.screenshot({ path: path.join(OUT, 'peek-phone-short.png') });
		await page.click('.qp-acts .qp-close');
		check('phone: chat rows show their identicon', await page.evaluate(() => { const i = document.querySelector('.qf-row.qf-chatrow .ident')?.getBoundingClientRect(); return Boolean(i && i.width >= 28 && i.height >= 28); }));
		await page.setViewportSize(vs);
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
