// The Meetings page (#/meetings; js/meetings.js, js/meeting-view.js), the project page's Meetings section (js/memory.js) and the meeting
// panel's Transcript | Minutes tabs (meeting/tabs.js), end to end on a THROWAWAY instance this script starts itself (never the live
// service): list, folder filter, search, open, tabs, Rename, Move + Undo, select + Move several, Write minutes (503 path), the project
// page section, keyboard, phone layout, and the panel's Minutes tab drawing a synthetic `minutes` event (never raw HTML).
//   node app/test/e2e-meetings-ui.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';

const OUT = process.argv[2] || '/tmp/e2e-meetings-ui';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-mtgtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'quartz-engine');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(P, { recursive: true }); await fs.mkdir(W, { recursive: true });
const memDir = path.join(P, 'projects', enc(PROJ), 'memory');
await fs.mkdir(memDir, { recursive: true });
await fs.writeFile(path.join(memDir, 'MEMORY.md'), '- [One](one.md) — first\n');
await fs.writeFile(path.join(memDir, 'one.md'), '---\nname: one\ndescription: first note\nmetadata:\n  type: feedback\n---\n\nBody.\n');
await fs.writeFile(path.join(P, 'projects', enc(PROJ), 'a.jsonl'), '{}\n');

// a fake meeting-svc for the speaker-editing section: the upload body is JSON {who, text} and `who` picks the fingerprint (A or B)
const FP = { A: [1, 0, 0, 0], B: [0, 1, 0, 0] };
const fake = http.createServer(async (req, res) => {
	let b = ''; for await (const c of req) b += c;
	res.setHeader('content-type', 'application/json');
	if (req.url.startsWith('/utt')) { const { who, text } = JSON.parse(b); return res.end(JSON.stringify({ text, emb: FP[who].map((x, i) => x + 0.01 * i), dur: 4, ms: 1 })); }
	if (req.url === '/cluster') return res.end(JSON.stringify({ labels: JSON.parse(b).embs.map((e) => (e[0] > e[1] ? 0 : 1)) }));
	res.writeHead(404); res.end('{}');
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'MEETING_GAP_MS=5000', `MEETING_SVC=http://127.0.0.1:${fake.address().port}`, 'MEETING_MINUTES=0', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const errs = [];
const browser = await launch();
const hhmm = (at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
try {
	// ---- plant: one chat in the quartz-engine folder, three meetings (gaps over 5 s), minutes for the first
	const { j: { id } } = await api('POST', '/api/sessions', { cwd: PROJ });
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const now = Date.now(), line = (who, text, at) => api('POST', `/api/meeting/${id}/line`, { who, text, at });
	const t1 = now - 240_000, t2 = now - 160_000, t3 = now - 80_000;
	await line('Ana', 'We should order the hydraulic pumps this week', t1); await line('Ben', 'Agreed, I will send the quote', t1 + 1000);
	await line('Ana', 'Budget review for the quarter', t2); await line('Ben', 'Numbers look fine', t2 + 1000);
	await line('Ana', 'Kickoff for the new site', t3); await line('Ben', 'Welcome everyone', t3 + 1000);
	// a shared-screen screenshot in the newest meeting (the panel's POST .../shot; a real small JPEG)
	const jpg = spawnSync('magick', ['-size', '320x180', 'gradient:#224466-#88ccff', 'jpg:-'], { encoding: 'buffer' }).stdout;
	const shotRes = await fetch(`${BASE}/api/meeting/${id}/shot?label=${encodeURIComponent('Screen 1')}&at=${t3 + 1500}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: jpg });
	const shotLine = (await shotRes.json()).line;
	check('planted a screenshot line', shotRes.status === 200 && /^\d+-[a-z0-9]+\.jpg$/.test(shotLine?.img || ''), JSON.stringify(shotLine));
	const list = await waitFor(async () => { const r = await api('GET', '/api/meetings?limit=10'); return r.j.meetings?.length === 3 && r.j.meetings.every((m) => m.to - m.from >= 2) ? r.j.meetings : null; }, { timeout: 15000 });
	check('planted three meetings', Boolean(list), JSON.stringify((await api('GET', '/api/meetings?limit=10')).j.meetings?.map((m) => [m.title, m.lines, m.from, m.to])));
	if (!list) throw new Error('no meetings');
	const [c, b, a] = list; // newest first: kickoff, budget, pumps
	await api('POST', `/api/meetings/${a.mid}`, { title: 'Pump order' });
	await api('POST', `/api/meetings/${b.mid}`, { title: 'Budget review', project: 'ops' });
	await api('POST', `/api/meetings/${c.mid}`, { title: 'Site kickoff', project: 'unfiled' });
	await sleep(1800); // renders settle
	const A = (await api('GET', `/api/meetings/${a.mid}`)).j;
	const md = `# Pump order\n\n## Summary\nOrder the pumps. [${hhmm(t1)}]\n\n## Action items\n- [ ] Ben sends the quote [${hhmm(t1 + 1000)}]\n- [x] Ana checks stock\n\n<script>window.__pwn=1</script> <img src=x onerror="window.__pwn=2"> [bad](javascript:alert(1))\n`;
	await fs.writeFile(path.join(A.paths.folder, '.minutes.src.md'), md);
	await fs.writeFile(path.join(A.paths.folder, 'minutes.md'), '<!-- generated -->\n' + md);
	const after = await api('POST', `/api/meetings/${a.mid}`, { title: 'Pump order' }); // a no-op rename: nothing; just proves the record survives
	void after;

	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { permissions: ['clipboard-read', 'clipboard-write'], ...(kind === 'desktop' ? {} : {}) })).newPage();
		page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
		const K = (s) => `${kind}: ${s}`;
		await page.goto(BASE + '/#/meetings'); await page.waitForSelector('.mtg-row', { timeout: 15000 });
		const rows = page.locator('#mt-body .mtg-row');
		check(K('list shows three rows, newest first'), (await rows.count()) === 3 && /Site kickoff/.test(await rows.nth(0).textContent()) && /Pump order/.test(await rows.nth(2).textContent()), await rows.allTextContents().then((x) => x.join(' | ')));
		check(K('chat pane hidden, sidebar entry lit'), await page.locator('#chat').isHidden() && (await page.locator('#open-mtg.on').count()) === 1);
		const pump = rows.filter({ hasText: 'Pump order' });
		const t = await pump.textContent();
		check(K('row: project tag, speakers, open actions'), /quartz-engine/.test(t) && /2 speakers/.test(t) && /1 open action/.test(t), t);
		check(K('project tag is tinted'), (await pump.locator('.mtg-proj').getAttribute('style') || '').includes('--fc'));
		await page.screenshot({ path: `${OUT}/${kind}-list.png` });

		// folder filter
		await page.click('#mt-proj'); await page.waitForSelector('#mt-chips .chip-f');
		check(K('drop-down lists the projects with counts'), /ops 1/.test(await page.locator('#mt-chips').textContent()) && /unfiled 1/.test(await page.locator('#mt-chips').textContent()));
		await page.locator('#mt-chips .chip-f', { hasText: 'ops' }).click();
		await waitFor(async () => (await rows.count()) === 1);
		check(K('filter: only ops'), (await rows.count()) === 1 && /Budget review/.test(await rows.first().textContent()) && /#\/meetings\?project=ops/.test(page.url()));
		check(K('button carries the folder name'), (await page.locator('#mt-proj .projname').textContent()) === 'ops');
		await page.click('#mt-proj'); await page.locator('#mt-chips .chip-f', { hasText: 'All' }).click();
		await waitFor(async () => (await rows.count()) === 3);

		// search (server q; transcript text)
		await page.fill('#mt-q', 'hydraulic'); await waitFor(async () => (await rows.count()) === 1);
		check(K('search finds by transcript text'), (await rows.count()) === 1 && /Pump order/.test(await rows.first().textContent()));
		await page.fill('#mt-q', 'zzzzqq'); await waitFor(async () => (await page.locator('#mt-body .bd-empty').count()) === 1);
		check(K('search: no match message'), /Nothing found/.test(await page.locator('#mt-body .bd-empty').textContent()));
		// a failed search shows the error, never the old list under the new words
		await page.route('**/api/meetings?*q=failq*', (r) => r.abort());
		await page.fill('#mt-q', 'failq'); await waitFor(async () => /Cannot reach/.test(await page.locator('#mt-body').textContent()));
		check(K('failed search: error shown, old list gone'), (await rows.count()) === 0 && /Cannot reach the server/.test(await page.locator('#mt-body .bd-empty').textContent()), await page.locator('#mt-body').textContent());
		await page.unroute('**/api/meetings?*q=failq*');
		await page.fill('#mt-q', ''); await waitFor(async () => (await rows.count()) === 3);

		// open
		await rows.filter({ hasText: 'Pump order' }).click(); await page.waitForSelector('.mtg-head');
		check(K('open: header, route'), /Pump order/.test(await page.locator('.mtg-h2').textContent()) && /#\/meetings\/[0-9a-f]{8}$/.test(page.url()) && (await page.locator('.mtg-head .bd-btn').allTextContents()).join().includes('Open chat'));
		await page.waitForSelector('.mmin h2');
		check(K('minutes rendered; no raw HTML, no script, no javascript: link'), (await page.locator('.mmin h2').count()) >= 2 && (await page.locator('.mmin script, .mmin img').count()) === 0 && (await page.evaluate(() => window.__pwn)) === undefined && (await page.locator('.mmin a[href^="javascript"]').count()) === 0);
		check(K('checkboxes are read-only'), (await page.locator('.mmin input[type=checkbox]:not([disabled])').count()) === 0 && (await page.locator('.mmin input[type=checkbox]').count()) === 2);
		check(K('hint: corrections in the chat'), /Corrections: ask in the chat/.test(await page.locator('.mmin-hint').textContent()));
		await page.screenshot({ path: `${OUT}/${kind}-minutes.png` });
		// a [hh:mm] jumps to its line in the Transcript tab
		await page.locator('.mmin .mt').first().click();
		check(K('time link switches to the transcript and flashes that line'), (await page.locator('.mtg-pane[data-pane=transcript]').isVisible()) && (await page.locator('.mtg-tr .ln.flash').count()) === 1);
		check(K('transcript lines: names and text'), /Ana/.test(await page.locator('.mtg-tr').textContent()) && /hydraulic pumps/.test(await page.locator('.mtg-tr').textContent()));
		await page.screenshot({ path: `${OUT}/${kind}-transcript.png` });
		// copy
		await page.locator('.mtg-tabs .bd-btn', { hasText: 'Copy' }).click();
		const clip = await waitFor(async () => { const v = await page.evaluate(() => navigator.clipboard.readText()).catch(() => ''); return /Pump order/.test(v) ? v : false; }, { timeout: 4000 });
		check(K('Copy puts the whole transcript on the clipboard'), Boolean(clip) && /Ben: Agreed, I will send the quote/.test(clip), String(clip).slice(0, 80));
		// open file -> the viewer
		await page.locator('.mtg-tabs .bd-btn', { hasText: 'Open file' }).click();
		const viewer = await waitFor(async () => (await page.locator('#viewer:not([hidden])').count()) > 0 || /view\?p=/.test(page.url()), { timeout: 5000 });
		check(K('Open file asks the viewer for transcript.md'), Boolean(viewer));
		await page.keyboard.press('Escape'); // closes the viewer (an overlay above the page)
		await page.goto(BASE + '/#/meetings/' + a.mid); await page.waitForSelector('.mtg-head');

		// rename
		await page.locator('.mtg-head .bd-btn', { hasText: 'Rename' }).click();
		await page.locator('#sheet input').fill('Pump order v2'); await page.keyboard.press('Enter');
		await waitFor(async () => /v2/.test(await page.locator('.mtg-h2').textContent()));
		check(K('rename'), /Pump order v2/.test(await page.locator('.mtg-h2').textContent()) && (await api('GET', `/api/meetings/${a.mid}`)).j.title === 'Pump order v2');
		await api('POST', `/api/meetings/${a.mid}`, { title: 'Pump order' });

		// move + undo (new name)
		await page.locator('.mtg-head .bd-btn', { hasText: 'Move' }).click();
		await page.waitForSelector('#sheet .optc');
		await page.locator('#sheet input').fill('field-ops'); await page.keyboard.press('Enter');
		await waitFor(async () => (await api('GET', `/api/meetings/${a.mid}`)).j.project === 'field-ops');
		await waitFor(async () => /field-ops/.test(await page.locator('.mtg-meta').textContent()));
		check(K('move to a new name'), (await api('GET', `/api/meetings/${a.mid}`)).j.project === 'field-ops' && /field-ops/.test(await page.locator('.mtg-meta').textContent()));
		check(K('nothing created in the workspace'), !(await fs.stat(path.join(WS, 'field-ops')).catch(() => null)));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => (await api('GET', `/api/meetings/${a.mid}`)).j.project === 'quartz-engine');
		check(K('Undo moves it back'), (await api('GET', `/api/meetings/${a.mid}`)).j.project === 'quartz-engine');

		// write minutes on one with none (503 path)
		await page.goto(BASE + '/#/meetings/' + b.mid); await page.waitForSelector('.mtg-head');
		check(K('no minutes: empty text and Write minutes'), /No minutes yet/.test(await page.locator('.mmin-empty').textContent()) && await page.locator('.mtg-pane[data-pane=minutes] .bd-btn', { hasText: 'Write minutes' }).isVisible());
		await page.locator('.mtg-pane[data-pane=minutes] .bd-btn', { hasText: 'Write minutes' }).click();
		await waitFor(async () => /not available|Could not/.test(await page.locator('.mtg-msg').textContent()));
		check(K('Write minutes: the 503 shows a calm message'), /not available on this server yet/.test(await page.locator('.mtg-msg').textContent()), await page.locator('.mtg-msg').textContent());

		// back, select mode, move two
		await page.keyboard.press('Escape'); await page.waitForSelector('.mtg-list');
		check(K('Esc goes back to the list'), /#\/meetings$/.test(page.url()));
		await page.click('#mt-select');
		await rows.nth(0).click(); await rows.nth(1).click();
		check(K('select mode: two ticked, Move shows'), (await page.locator('.mtg-row.sel').count()) === 2 && /Move 2/.test(await page.locator('#mt-move').textContent()));
		await page.click('#mt-move'); await page.waitForSelector('#sheet .optc');
		await page.locator('#sheet input').fill('batch'); await page.keyboard.press('Enter');
		await waitFor(async () => (await api('GET', '/api/meetings?project=batch')).j.meetings.length === 2);
		check(K('moved two at once'), (await api('GET', '/api/meetings?project=batch')).j.meetings.length === 2);
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => (await api('GET', '/api/meetings?project=batch')).j.meetings.length === 0);
		check(K('Undo restores both'), (await api('GET', '/api/meetings?project=batch')).j.meetings.length === 0);

		// a move where one meeting fails: the toast counts, the failed one stays ticked, Undo puts the rest back
		await page.waitForSelector('.mtg-list'); await sleep(300);
		let failed1 = false;
		await page.route(/\/api\/meetings\/[0-9a-f]{8}$/, (r) => { if (r.request().method() === 'POST' && !failed1) { failed1 = true; return r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"stubbed failure"}' }); } return r.continue(); });
		if (!(await page.locator('#mt-select.on').count())) await page.click('#mt-select');
		await rows.nth(0).click(); await rows.nth(1).click();
		await page.click('#mt-move'); await page.waitForSelector('#sheet .optc');
		await page.locator('#sheet input').fill('batch2'); await page.keyboard.press('Enter');
		await page.locator('#toast', { hasText: /failed/ }).waitFor({ timeout: 8000 });
		check(K('partial move: "Moved 1 of 2; 1 failed", the failed one stays ticked'), /Moved 1 of 2; 1 failed/.test(await page.locator('#toast').textContent()) && (await page.locator('.mtg-row.sel').count()) === 1, await page.locator('#toast').textContent());
		await page.unroute(/\/api\/meetings\/[0-9a-f]{8}$/);
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => (await api('GET', '/api/meetings?project=batch2')).j.meetings.length === 0);
		check(K('Undo of the partial move'), (await api('GET', '/api/meetings?project=batch2')).j.meetings.length === 0);
		await page.click('#mt-select'); // leave select mode

		// row menu
		await page.waitForSelector('.mtg-list'); await sleep(300);
		await rows.first().click({ button: 'right' });
		await page.waitForSelector('#sheet .optc');
		check(K('row menu: Open, Rename, Move, Open chat, New chat'), (await page.locator('#sheet .optc b').allTextContents()).join() === 'Open,Rename,Move,Open chat,New chat');
		await page.keyboard.press('Escape');

		// the spelling glossary sheet (Ben, 2026-12-01): a project is selected -> Glossary button; edit, save, reload shows it
		await page.goto(BASE + '/#/meetings?project=ops'); await page.waitForSelector('.mtg-row');
		check(K('Glossary button only with a project selected'), await page.locator('#mt-gloss').isVisible());
		await page.click('#mt-gloss'); await page.waitForSelector('#gl-text');
		check(K('glossary sheet: empty file, read-only lists'), (await page.inputValue('#gl-text')) === '' && (await page.locator('#gl-auto').count()) === 1 && (await page.locator('#gl-people').count()) === 1);
		await sleep(500); if (kind === 'desktop') await page.screenshot({ path: `${OUT}/desktop-glossary.png` });
		await page.fill('#gl-text', '## Terms\nAcme — customer\nQX-7731\n');
		await page.click('#gl-save');
		check(K('saved: a toast says so'), await waitFor(async () => /Glossary saved/.test(await page.locator('#toast').textContent()), { timeout: 5000 }));
		check(K('saved: the API has it'), (await api('GET', '/api/meetings/glossary/ops')).j.text?.includes('QX-7731'));
		await page.goto(BASE + '/#/meetings'); await page.reload(); await page.waitForSelector('.mtg-row');
		await page.goto(BASE + '/#/meetings?project=ops'); await page.waitForSelector('#mt-gloss:not([hidden])'); await page.click('#mt-gloss'); await page.waitForSelector('#gl-text');
		check(K('reload: the sheet shows what was saved'), (await page.inputValue('#gl-text')).includes('Acme — customer'));
		// a stale Save: the file changed under the open sheet -> the typed text stays, the fresh file is shown, Overwrite anyway saves
		await page.fill('#gl-text', 'Typed by hand\n');
		await api('PUT', '/api/meetings/glossary/ops', { text: 'Changed elsewhere\n' });
		await page.click('#gl-save'); await page.waitForSelector('#gl-conflict:not([hidden]) #gl-fresh');
		check(K('stale save: typed text kept, fresh file shown'), (await page.inputValue('#gl-text')) === 'Typed by hand\n' && (await page.inputValue('#gl-fresh')).includes('Changed elsewhere'));
		await page.click('#gl-over');
		check(K('Overwrite anyway saves the typed text'), await waitFor(async () => (await api('GET', '/api/meetings/glossary/ops')).j.text === 'Typed by hand\n', { timeout: 5000 }));
		await page.goto(BASE + '/#/meetings?project=ops'); await page.waitForSelector('#mt-gloss:not([hidden])'); await page.click('#mt-gloss'); await page.waitForSelector('#gl-text');
		await page.fill('#gl-text', 'Doomed edit\n'); await api('PUT', '/api/meetings/glossary/ops', { text: 'Other\n' }); await page.click('#gl-save'); await page.waitForSelector('#gl-reload');
		await page.click('#gl-reload'); await page.waitForFunction(() => document.querySelector('#gl-text')?.value === 'Other\n');
		check(K('Reload and lose my edits shows the file as it is'), true);
		await page.keyboard.press('Escape');
		await page.goto(BASE + '/#/meetings'); await page.waitForSelector('.mtg-row');
		check(K('no Glossary button on All meetings'), await page.locator('#mt-gloss').isHidden());
		await api('PUT', '/api/meetings/glossary/ops', { text: '' });

		// keyboard: arrows and Enter
		await page.goto(BASE + '/#/meetings'); await page.waitForSelector('.mtg-row'); await page.fill('#mt-q', ''); await page.focus('#mt-q');
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
		check(K('↓ from the search box walks the rows'), await page.evaluate(() => document.activeElement?.classList.contains('mtg-row') && [...document.querySelectorAll('.mtg-row')].indexOf(document.activeElement) === 1));
		await page.keyboard.press('Enter'); await page.waitForSelector('.mtg-head');
		check(K('Enter opens the meeting'), /#\/meetings\/[0-9a-f]{8}$/.test(page.url()));
		await page.close();
	}

	// ---- the project page: Meetings section after its chats (desktop)
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`project page: ${e.message}`));
		await page.goto(BASE + '/#/projects'); await page.waitForSelector('.mm-card');
		await page.locator('.mm-card', { hasText: 'quartz-engine' }).click();
		await page.waitForSelector('.mtg-block .mtg-row', { timeout: 10000 });
		const n = await page.locator('.mtg-block .mtg-row').count();
		check('project page: a Meetings section with the project\'s meetings', n === 1 && /Meetings · 1/.test(await page.locator('.mtg-block .bd-sep').textContent()), String(n));
		check('project page: the section comes after the chats', await page.evaluate(() => { const c = [...document.querySelectorAll('#mm-body h3')].map((x) => x.textContent); return c.findIndex((x) => /^Chats/.test(x)) < c.findIndex((x) => /^Meetings/.test(x)); }));
		await page.screenshot({ path: `${OUT}/desktop-project.png` });
		await page.locator('.mtg-block .mtg-row').first().click();
		await page.waitForSelector('.mtg-head');
		check('project page: a row opens the meeting', /#\/meetings\/[0-9a-f]{8}$/.test(page.url()));
		check('nothing created in the project folder', (await fs.readdir(PROJ)).length === 0, (await fs.readdir(PROJ)).join());
		await page.close();
	}

	// ---- the panel's Minutes tab (inside the chat page)
	{
		const page = await (await ctx(browser, 'desktop', { permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
		page.on('pageerror', (e) => errs.push(`panel: ${e.message}`));
		await page.goto(`${BASE}/#/s/${id}`); await page.waitForSelector('#meeting iframe', { timeout: 15000 });
		const fr = await waitFor(() => page.frames().find((f) => f.url().includes('/meeting/')), { timeout: 10000 });
		await fr.waitForSelector('#mtabs:not([hidden])', { timeout: 15000 });
		check('panel: Transcript | Minutes tab bar once a meeting exists', (await fr.locator('#mtabs .mtab').allTextContents()).join() === 'Transcript,Minutes');
		const mid = (await api('GET', `/api/meetings?session=${id}&limit=1`)).j.meetings[0].mid;
		await fr.locator('#mt-min').click();
		check('panel: no minutes yet', /No minutes yet/.test(await fr.locator('#minutes').textContent()));
		const md2 = `# Live minutes\n\n- Decided: buy pumps [${hhmm(t3)}]\n\n<img src=x onerror="window.__pwn=3"> <script>window.__pwn=4</script>\n`;
		await fr.evaluate(([mid, md, at]) => window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'minutes', mid, md, v: 1, at, busy: false } })), [mid, md2, Date.now() - 40_000]);
		await fr.waitForSelector('#minutes h1');
		check('panel: minutes rendered, no raw HTML', (await fr.locator('#minutes h1').textContent()) === 'Live minutes' && (await fr.locator('#minutes img, #minutes script').count()) === 0 && (await fr.evaluate(() => window.__pwn)) === undefined);
		check('panel: "updated 40 s ago" line', /Updated 4\d s ago|Updated 3\d s ago/.test(await fr.locator('.mmin-st').textContent()), await fr.locator('.mmin-st').textContent());
		check('panel: read-only hint', /Corrections: ask in the chat/.test(await fr.locator('#minutes .mmin-hint').textContent()));
		await fr.evaluate(([mid]) => window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'minutes', mid, md: '# Live minutes', v: 2, at: Date.now(), busy: true } })), [mid]);
		check('panel: "Updating…" while busy', /Updating/.test(await fr.locator('.mmin-st').textContent()));
		await fr.evaluate(([mid, md, at]) => window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'minutes', mid, md, v: 3, at, busy: false } })), [mid, md2, Date.now()]);
		await fr.waitForSelector('#minutes .mt');
		await page.screenshot({ path: `${OUT}/desktop-panel-minutes.png` });
		await fr.locator('#minutes .mt').click();
		check('panel: a time link jumps to the Transcript tab', (await fr.locator('#mt-tr').getAttribute('aria-selected')) === 'true' && await fr.locator('#log').isVisible());
		await fr.locator('#mt-copy').click();
		const clip = await waitFor(async () => { const v = await page.evaluate(() => navigator.clipboard.readText()).catch(() => ''); return /Kickoff for the new site|Site kickoff/.test(v) ? v : false; }, { timeout: 4000 });
		check('panel: Copy takes the whole transcript from the API', Boolean(clip) && /Welcome everyone/.test(clip), String(clip).slice(0, 60));
		await fr.locator('#mt-file').click();
		check('panel: Open file opens the chat page\'s viewer', Boolean(await waitFor(async () => (await page.locator('#viewer:not([hidden])').count()) > 0 || /view\?p=/.test(page.url()), { timeout: 5000 })));
		await page.keyboard.press('Escape'); // closes the viewer
		await fr.locator('#mt-min').click();
		await fr.evaluate(() => window.dispatchEvent(new CustomEvent('meeting-event', { detail: { t: 'meeting', mid: 'deadbeef', title: 'Next', project: 'x', paths: { transcript: '/x/transcript.md', minutes: '/x/minutes.md' }, live: true } })));
		check('panel: a new meeting starts on the Transcript tab', (await fr.locator('#mt-tr').getAttribute('aria-selected')) === 'true');
		await page.close();
	}
	// ---- the chat's files pane: a Meetings section (Ben, 2026-12-01), and App Settings' "Meeting minutes model"
	const other = (await api('POST', '/api/sessions', { cwd: PROJ })).j.id; // a chat with no meetings
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind)).newPage();
		page.on('pageerror', (e) => errs.push(`${kind} pane: ${e.message}`));
		const K = (s) => `${kind}: ${s}`;
		const openPane = async () => { await page.waitForFunction(() => document.querySelector('#files')); await sleep(600); if (await page.locator('#files').isVisible()) await page.click('#files'); else await page.keyboard.press('Control+e'); await page.waitForSelector('#viewer:not([hidden]) .vfiles .ffwrap', { timeout: 10000 }); }; // a phone header has no folder button
		await page.goto(BASE + `/#/s/${other}`);
		await openPane(); await sleep(700);
		check(K('files pane: no Meetings section in a chat without meetings'), (await page.locator('.vfiles .fsec[data-sec="meetings"]').count()) === 0);
		await page.goto(BASE + `/#/s/${id}`); await sleep(1000);
		if (!(await page.locator('#viewer:not([hidden]) .vfiles').count())) await openPane(); // a wide screen's pane follows the chat switch
		await page.waitForSelector('.vfiles .fsec[data-sec="meetings"]', { timeout: 8000 }).catch(() => {});
		const sec = page.locator('.vfiles .fsec[data-sec="meetings"]'), mrows = sec.locator('.fmeet');
		check(K('files pane: Meetings section lists this chat\'s three meetings, newest first'), (await mrows.count()) === 3 && /Site kickoff/.test(await mrows.nth(0).textContent()) && /Pump order/.test(await mrows.nth(2).textContent()), await mrows.allTextContents().then((x) => x.join(' | ')));
		check(K('files pane: the row says 1 open action'), /1 open action/.test(await mrows.nth(2).textContent()));
		const order = await page.evaluate(() => [...document.querySelectorAll('.vfiles .fsec[data-sec]')].map((e) => e.dataset.sec));
		check(K('files pane: Meetings sits before "In this chat"'), order.indexOf('meetings') >= 0 && order.indexOf('meetings') < order.indexOf('files'), order.join(','));
		await page.screenshot({ path: `${OUT}/${kind}-files-meetings.png` });
		await page.locator('.vfiles .ffilter').fill('budget');
		check(K('files pane: the filter narrows the meetings'), (await mrows.evaluateAll((els) => els.filter((e) => !e.hidden).length)) === 1);
		await page.locator('.vfiles .ffilter').fill('');
		await page.locator('.vfiles .ffilter').press('ArrowDown');
		check(K('files pane: ArrowDown from the filter lands on the first meeting row'), await page.evaluate(() => document.activeElement?.classList.contains('fmeet')));
		await page.keyboard.press('Enter');
		await waitFor(async () => /#\/meetings\/[0-9a-f]+/.test(page.url()));
		check(K('files pane: Enter opens the Meetings page view of that meeting'), /#\/meetings\/[0-9a-f]+/.test(page.url()) && (await page.locator('#mt-body, .mtg-detail').count()) > 0, page.url());
		if (kind === 'phone') check(K('files pane: closed on a phone after the tap'), (await page.locator('.vfiles').count()) === 0 || !(await page.locator('.vfiles').isVisible()));
		await page.goto(BASE + `/#/s/${id}`); await sleep(500); if (!(await page.locator('#viewer:not([hidden]) .vfiles').count())) await openPane(); await page.waitForSelector('.vfiles .fmeet'); await page.locator('.vfiles .fmeet', { hasText: 'Pump order' }).click();
		await waitFor(async () => page.url().endsWith('#/meetings/' + a.mid) && /Pump order/.test(await page.locator('#mt-body').textContent()));
		check(K('files pane: tapping a row lands on #/meetings/<mid>'), page.url().endsWith('#/meetings/' + a.mid) && /Pump order/.test(await page.locator('#mt-body').textContent()), page.url());
		// screenshots: the newest meeting has one; its Transcript tab shows a lazy thumbnail that loads through the authenticated route
		await page.goto(BASE + `/#/meetings/${c.mid}`); await page.waitForSelector('#mt-body .mtg-head', { timeout: 10000 });
		await page.locator('.mtab[data-tab=transcript]').click();
		check(K('shots: header says Screenshots · 1'), /Screenshots · 1/.test(await page.locator('.mtg-meta').textContent()), await page.locator('.mtg-meta').textContent());
		const thumb = page.locator('.mtg-tr .mtg-shot img');
		check(K('shots: one lazy thumbnail in the transcript'), (await thumb.count()) === 1 && (await thumb.getAttribute('loading')) === 'lazy');
		const loaded = await waitFor(async () => thumb.evaluate((i) => i.complete && i.naturalWidth > 0), { timeout: 8000 });
		check(K('shots: the thumbnail loaded'), Boolean(loaded));
		const src = await thumb.getAttribute('src'), pic = await fetch(BASE + src);
		check(K('shots: served as image/jpeg, 200'), pic.status === 200 && pic.headers.get('content-type') === 'image/jpeg' && (await pic.arrayBuffer()).byteLength === jpg.length, `${pic.status} ${pic.headers.get('content-type')}`);
		await page.screenshot({ path: `${OUT}/${kind}-transcript-shot.png` });
		await thumb.click();
		const opened = await waitFor(async () => (await page.locator('#viewer:not([hidden])').count()) > 0, { timeout: 5000 });
		check(K('shots: a tap opens it in the viewer'), Boolean(opened));
		// the setting
		if (kind === 'desktop') {
			if (!(await page.locator('#open-settings').isVisible())) await page.click('#menu');
			await page.click('#open-settings'); await page.waitForSelector('#app-settings'); await openAllSettings(page);
			const grp = page.locator('#app-settings [aria-label="Meeting minutes model"]');
			check('settings: Meeting minutes model defaults to Sonnet', (await grp.locator('.optc.on').getAttribute('data-value')) === 'sonnet' && (await grp.locator('.optc').count()) === 3);
			await grp.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/desktop-minutes-setting.png` });
			await grp.locator('.optc[data-value="haiku"]').click();
			const saved = await waitFor(async () => (await api('GET', '/api/prefs')).j.minutesModel === 'haiku', { timeout: 5000 });
			check('settings: picking Haiku saves the pref', Boolean(saved));
			await waitFor(async () => (await page.locator('#app-settings [aria-label="Meeting minutes model"] .optc.on').getAttribute('data-value')) === 'haiku').catch(() => {});
			check('settings: the pick shows after the sheet repaints', (await page.locator('#app-settings [aria-label="Meeting minutes model"] .optc.on').getAttribute('data-value')) === 'haiku');
			const bad = await api('PUT', '/api/prefs', { minutesModel: 'gpt-4' });
			check('prefs: an unknown model is refused', bad.status === 400 && (await api('GET', '/api/prefs')).j.minutesModel === 'haiku');
			await api('PUT', '/api/prefs', { minutesModel: 'sonnet' });
		}
		await page.close();
	}
	// the meeting folder holds the shot (a hard link), the transcript links it, and the route refuses anything else
	const C = (await api('GET', `/api/meetings/${c.mid}`)).j;
	const inFolder = path.join(C.paths.folder, 'shots', shotLine.img), orig = path.join(vars.D, 'data', 'meetings', `${id}.shots`, shotLine.img);
	const st1 = await fs.stat(inFolder).catch(() => null), st0 = await fs.stat(orig).catch(() => null);
	check('shots: in the meeting folder as a hard link of the original', Boolean(st1 && st0) && st1.ino === st0.ino && st0.nlink === 2, JSON.stringify([st1?.ino, st0?.ino, st0?.nlink]));
	check('shots: transcript.md has the relative picture link', (await fs.readFile(C.paths.transcript, 'utf8')).includes(`![Screen 1 `) && (await fs.readFile(C.paths.transcript, 'utf8')).includes(`](shots/${shotLine.img})`));
	const bad = await Promise.all(['..%2Fmeeting.json', 'meeting.json', '1-zzzz.jpg', `${shotLine.img}%00`].map((f) => fetch(`${BASE}/api/meetings/${c.mid}/shots/${f}`).then((r) => r.status)));
	check('shots: other names are 404', bad.every((x) => x === 404), bad.join(','));
	check('shots: another meeting cannot read it', (await fetch(`${BASE}/api/meetings/${a.mid}/shots/${shotLine.img}`)).status === 404);
	// ---- editing speakers after the meeting (Ben, 2026-12-01): an ended meeting with two voices (fake meeting-svc)
	const sp = (await api('POST', '/api/sessions', { cwd: PROJ })).j.id;
	await api('PATCH', `/api/sessions/${sp}`, { meeting: true });
	const t0 = Date.now() - 30_000, words = ['We start with the budget', 'I agree on the budget', 'Then the hiring plan', 'Hiring needs two people', 'Let us ship in March', 'March is too early', 'Fine, then April', 'April it is'];
	for (const [i, w] of words.entries()) {
		const body = JSON.stringify({ who: i % 2 ? 'B' : 'A', text: w }).padEnd(300, ' ');
		const r = await fetch(`${BASE}/api/meeting/${sp}/audio?src=mic&at=${t0 + i * 1000}`, { method: 'POST', body });
		if (!r.ok) throw new Error(`audio ${r.status}`);
	}
	await api('PATCH', `/api/sessions/${sp}`, { meeting: false }); // ended: the live endpoints are gone, the page still edits
	const sm = await waitFor(async () => (await api('GET', `/api/meetings?session=${sp}`)).j.meetings?.find((m) => m.lines === 8), { timeout: 15000 });
	check('speakers: planted an ended meeting with 8 voiced lines', Boolean(sm));
	const trFile = async () => fs.readFile((await api('GET', `/api/meetings/${sm.mid}`)).j.paths.transcript, 'utf8');
	for (const kind of ['desktop', 'phone']) {
		const K = (s) => `${kind} speakers: ${s}`;
		const page = await (await ctx(browser, kind)).newPage();
		page.on('pageerror', (e) => errs.push(`${kind} speakers: ${e.message}`));
		await page.goto(BASE + `/#/meetings/${sm.mid}`); await page.waitForSelector('.spk-chip', { timeout: 15000 });
		const chips = () => page.locator('.spk-chip').allTextContents().then((x) => x.map((s) => s.replace(/\s+/g, ' ').trim()));
		const rows = page.locator('.mtg-tr .ln');
		await page.locator('[data-tab="transcript"]').click();
		check(K('header lists both speakers with their line counts'), (await chips()).join('|') === 'Speaker 1 4|Speaker 2 4', (await chips()).join('|'));
		// rename through the label sheet
		await rows.nth(0).locator('b').click(); await page.waitForSelector('.spk-sheet input');
		await sleep(500); await page.screenshot({ path: `${OUT}/${kind}-speaker-sheet.png` });
		await page.fill('.spk-sheet input', 'Ana'); await page.keyboard.press('Enter');
		await waitFor(async () => /Ana/.test(await rows.nth(0).textContent()));
		check(K('rename: every line of that speaker says Ana'), (await rows.evaluateAll((e) => e.map((x) => x.querySelector('b').textContent))).join() === 'Ana,Speaker 2,Ana,Speaker 2,Ana,Speaker 2,Ana,Speaker 2');
		check(K('rename: transcript.md follows'), /\] Ana: We start with the budget/.test(await trFile()));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => /Speaker 1/.test(await rows.nth(0).textContent()));
		check(K('undo: back to Speaker 1, file too'), /\] Speaker 1: We start/.test(await waitFor(async () => { const f = await trFile(); return /Speaker 1: We start/.test(f) && f; }, { timeout: 5000 }) || ''));
		// merge asks first
		await page.locator('.spk-chip', { hasText: 'Speaker 2' }).click(); await page.waitForSelector('.spk-sheet input');
		await page.fill('.spk-sheet input', 'speaker 1');
		const warn = await page.locator('.spk-note.warn').textContent();
		check(K('merge: the sheet says what it does'), /merges Speaker 2 into Speaker 1/.test(warn) && /Merge/.test(await page.locator('.spk-sheet .btn').textContent()), warn);
		await page.screenshot({ path: `${OUT}/${kind}-speaker-merge.png` });
		await page.keyboard.press('Enter');
		await waitFor(async () => (await chips()).length === 1);
		check(K('merge: one speaker with 8 lines'), (await chips()).join('|') === 'Speaker 1 8', (await chips()).join('|'));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => (await chips()).length === 2);
		check(K('undo of the merge splits them again'), (await chips()).join('|') === 'Speaker 1 4|Speaker 2 4');
		// reassign one line (the ⋯ button), to Speaker 1, then to a new name
		await rows.nth(1).locator('.spk-more').click(); await page.waitForSelector('#sheet .optlist');
		await sleep(500); await page.screenshot({ path: `${OUT}/${kind}-line-sheet.png` });
		await page.locator('#sheet .optlist [role=option]', { hasText: 'Speaker 1' }).first().click();
		await waitFor(async () => /Speaker 1/.test(await rows.nth(1).textContent()));
		check(K('line: moved to Speaker 1 (5 and 3 lines)'), (await chips()).join('|') === 'Speaker 1 5|Speaker 2 3', (await chips()).join('|'));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => /Speaker 2/.test(await rows.nth(1).textContent()));
		check(K('line: undo puts it back'), (await chips()).join('|') === 'Speaker 1 4|Speaker 2 4');
		await rows.nth(1).locator('.spk-more').click(); await page.waitForSelector('#sheet .optlist');
		await page.locator('#sheet .kfilter').fill('Cy'); await page.keyboard.press('Enter');
		await waitFor(async () => /Cy/.test(await rows.nth(1).textContent()));
		check(K('line: a new name makes a one-line speaker'), (await chips()).join('|') === 'Speaker 1 4|Speaker 2 3|Cy 1', (await chips()).join('|'));
		check(K('line: transcript.md says Cy'), /\] Cy: I agree/.test(await waitFor(async () => { const f = await trFile(); return /Cy: I agree/.test(f) && f; }, { timeout: 5000 }) || ''));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(async () => (await chips()).length === 2);
		// bad input
		const bad = await api('POST', `/api/meetings/${sm.mid}/speakers`, { action: 'rename', spk: 1, name: 'x'.repeat(50) });
		check(K('api: a 50-character name is a 400'), bad.status === 400, JSON.stringify(bad));
		check(K('api: a line outside the meeting is a 404'), (await api('POST', `/api/meetings/${sm.mid}/speakers`, { action: 'line', n: 999, spk: 1 })).status === 404);
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close(); fake.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { encoding: 'utf8' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
