// The memory explorer page (#/projects; js/memory.js, lib/memory.mjs), end to end on a THROWAWAY instance it starts itself with two
// stand-in profiles (never ~/.claude): list (cards in a folder tree, No memory yet, Leftovers), a project (health fixes, notes by type), a note
// (edit + save, a stale edit refused, delete + Undo, move to the other profile), merging a leftover worktree, and Ask Claude (a new
// chat in the project with the draft in the box, not sent). Then the phone layout. Screenshots in OUT.
//   node app/test/e2e-memory.mjs [outdir]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-memory';
const HERE = import.meta.dirname, HOME = os.homedir();
await fs.mkdir(OUT, { recursive: true });
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const note = (name, desc, type, body = 'Body.\n') => `---\nname: ${name}\ndescription: ${desc}\nmetadata:\n  type: ${type}\n---\n\n${body}`;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-memtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'proj'), WT = path.join(PROJ, '.worktrees', 'x');
const mem = (acct, cwd) => path.join(acct, 'projects', enc(cwd), 'memory');
const put = async (dir, files) => { await fs.mkdir(dir, { recursive: true }); for (const [f, t] of Object.entries(files)) await fs.writeFile(path.join(dir, f), t); };
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(path.join(WS, 'other'), { recursive: true });
await put(mem(P, PROJ), { 'MEMORY.md': '- [One](one.md) — first\n- [Gone](gone.md) — missing file\n', 'one.md': note('one', 'first note', 'feedback', 'Remember **this**.\n'), 'two.md': note('two', 'second note', 'project'), 'three.md': note('three', 'third note', 'reference') });
await fs.writeFile(path.join(P, 'projects', enc(PROJ), 'a.jsonl'), '{}\n');
await put(mem(P, HOME), { 'MEMORY.md': '- [H](h.md) — home\n', 'h.md': note('h', 'home note', 'user') });
await put(mem(W, HOME), { 'MEMORY.md': '- [W](w.md) — work\n', 'w.md': note('w', 'work note', 'reference') });
// linked projects (issue #153): the same project in the work profile, linked to proj by hand on the phone (a reference note: a 'project' type tag would match the checks' hasText 'proj')
await fs.mkdir(path.join(WS, 'van'), { recursive: true });
await put(mem(W, path.join(WS, 'van')), { 'MEMORY.md': '- [Van](van.md) — elsewhere\n', 'van.md': note('van', 'a note kept in the other profile', 'reference') });
await put(mem(P, WT), { 'MEMORY.md': '- [Wt](wt.md) — wt\n', 'wt.md': note('wt', 'from a worktree', 'project') });
await put(path.join(P, 'projects', enc(path.join(WS, 'other'))), { 'b.jsonl': '{}\n' });
// the folder tree (Ben, 2026-12-16): grp has memory of its own and two projects inside; a chat in each names the subfolders
const GRP = path.join(WS, 'grp');
for (const [cwd, word] of [[GRP, 'grp'], [path.join(GRP, 'alpha'), 'alpha'], [path.join(GRP, 'beta'), 'beta']]) {
	await fs.mkdir(cwd, { recursive: true });
	await put(mem(P, cwd), { 'MEMORY.md': `- [${word}](${word}.md) — ${word}\n`, [`${word}.md`]: note(word, `${word} note`, 'reference') });
	const id = randomUUID(), u = randomUUID(), at = Date.now() - 60_000, line = (type, message, extra) => JSON.stringify({ isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.0', type, message, timestamp: new Date(at).toISOString(), ...extra });
	await fs.writeFile(path.join(P, 'projects', enc(cwd), `${id}.jsonl`), [line('user', { role: 'user', content: [{ type: 'text', text: `tree ${word}` }] }, { parentUuid: null, uuid: u, origin: { kind: 'human' } }),
		line('assistant', { role: 'assistant', model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'ok' }] }, { parentUuid: u, uuid: randomUUID() })].join('\n') + '\n');
}
await put(path.join(F, 'dream', 'runs', enc(PROJ)), { '2026-11-29_0410.md': '# Memory dream 2026-11-29\n- UPDATE one.md: tightened\n' });

const SHARED0 = '# Shared\n\n- a rule of mine\n\n<!-- memory-dream-unify:begin. nightly -->\n- unified fact\n<!-- memory-dream-unify:end -->\n';
await fs.writeFile(path.join(F, 'shared.md'), SHARED0);
await fs.writeFile(path.join(F, 'projects.json'), JSON.stringify({ _about: 'test', other: { about: 'untouched' } }, null, 2));
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `MEMORY_DREAM_DIR=${path.join(F, 'dream')}`, `RESTRICT_CWD=${F}`, `SHARED_PROMPT=${path.join(F, 'shared.md')}`, `PROJECTS_FILE=${path.join(F, 'projects.json')}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
if (!vars.BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); process.exitCode = 1; }
const BASE = vars.BASE;
const errs = [];
const browser = BASE ? await launch() : null;
try {
	if (BASE) {
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`desktop: ${e.message}`));
		await page.goto(BASE + '/#/projects'); await page.waitForSelector('.mm-card >> visible=true', { timeout: 15000 });
		const cards = await page.locator('.mm-card .jb-n').allTextContents();
		check('list: proj and both Homes', cards.includes('proj') && cards.filter((c) => c === 'Home').length === 2, cards.join(', '));
		check('chat pane hidden, tab lit', await page.locator('#chat').isHidden() && await page.locator('#open-mem.on').count() === 1);
		check('No memory yet lists "other"', (await page.locator('.mm-gap b').allTextContents()).includes('other'));
		check('Leftovers folded with the worktree', /Leftovers · 1/.test(await page.locator('.mm-lefts summary').textContent()) && !(await page.locator('.mm-lefts').getAttribute('open') != null));
		check('proj card shows its problems', await page.locator('.mm-card', { hasText: 'proj' }).locator('.jb-dot.failed').count() === 1);
		// the folder tree: grp is a fold, shut at first; open shows its own card then alpha and beta; the state survives a reload; a filter
		// opens a fold with a match without saving it
		const fold = page.locator('.mm-tree[data-key="grp"]');
		check('tree: grp is a shut fold saying 2 inside', await fold.count() === 1 && await fold.getAttribute('open') == null && /2 inside/.test(await fold.locator('> summary').textContent()) && !(await page.locator('.mm-card', { hasText: 'alpha' }).isVisible()));
		await fold.locator('> summary').click();
		const inGrp = await fold.locator('.mm-card .jb-n').allTextContents();
		check('tree: open shows grp, then alpha and beta by their own names', inGrp[0] === 'grp' && inGrp.includes('alpha') && inGrp.includes('beta') && inGrp.length === 3, inGrp.join(', '));
		check('tree: proj and Home stay top-level cards', await page.locator('.mm-treel > .jb-grid .mm-card', { hasText: 'proj' }).count() === 1 && await page.locator('.mm-treel > .jb-grid .mm-card .jb-n', { hasText: 'Home' }).count() === 2);
		await page.screenshot({ path: `${OUT}/desktop-list.png` });
		await page.reload(); await page.waitForSelector('.mm-tree');
		check('tree: the open fold survives a reload', await page.locator('.mm-tree[data-key="grp"]').getAttribute('open') != null);
		await page.locator('.mm-tree[data-key="grp"] > summary').click(); await page.waitForTimeout(100);
		await page.fill('#mm-filter', 'grp'); await page.waitForTimeout(100);
		check('tree: a filter opens the fold with a match', await page.locator('.mm-tree[data-key="grp"]').getAttribute('open') != null && await page.locator('.mm-tree .mm-card >> visible=true').count() === 3);
		await page.fill('#mm-filter', 'alpha'); await page.waitForTimeout(100);
		check('tree: one match in a folder shows as one card with its path', JSON.stringify(await page.locator('.mm-treel .mm-card .jb-n').allTextContents()) === '["grp/alpha"]');
		await page.fill('#mm-filter', ''); await page.waitForTimeout(100);
		check('tree: clearing it leaves the fold as it was (shut)', await page.locator('.mm-tree[data-key="grp"]').getAttribute('open') == null);
		await page.locator('.mm-tree[data-key="grp"] > summary').focus(); await page.keyboard.press('Enter');
		check('tree: Enter on the fold opens it', await page.locator('.mm-tree[data-key="grp"]').getAttribute('open') != null);
		await page.keyboard.press('ArrowRight');
		check('tree: an arrow key goes from the fold to its first card', await page.evaluate(() => document.activeElement?.querySelector('.jb-n')?.textContent) === 'grp');

		await page.locator('.mm-card', { hasText: 'proj' }).click(); await page.waitForSelector('.mm-nrow');
		check('project: title and notes by type', (await page.locator('#mm-title').textContent()) === 'proj' && await page.locator('.mm-nrow').count() === 3);
		check('project: three health rows (a dead line, two unindexed)', await page.locator('.mm-health').count() === 3);
		check('project: nightly tidy shown', /tightened/.test(await page.locator('.mm-dream').first().textContent()));
		await page.screenshot({ path: `${OUT}/desktop-project.png` });
		await page.locator('.mm-health', { hasText: 'two.md' }).getByRole('button', { name: 'Add it' }).click();
		await waitFor(async () => (await page.locator('.mm-health').count()) === 2);
		await page.locator('.mm-health', { hasText: 'gone.md' }).getByRole('button', { name: 'Remove the line' }).click();
		await waitFor(async () => (await page.locator('.mm-health').count()) === 1, { timeout: 4000 });
		const idx = await fs.readFile(path.join(mem(P, PROJ), 'MEMORY.md'), 'utf8');
		check('health fixes written to MEMORY.md', !idx.includes('gone.md') && /\(two\.md\)/.test(idx) && (await page.locator('.mm-health').count()) === 1, JSON.stringify(idx));

		// project settings: the projects file entry the dispatcher reads (Ben, 2026-12-01)
		await page.locator('.mm-set summary').click(); await page.waitForSelector('.mm-setb textarea');
		await page.locator('.mm-setb label', { hasText: 'About' }).locator('textarea').fill('The test project');
		await page.locator('.mm-setb label', { hasText: 'Aliases' }).locator('input').fill('tp, the test');
		await page.locator('.mm-chk', { hasText: 'Tasks start by themselves' }).locator('input').uncheck();
		await page.screenshot({ path: `${OUT}/desktop-settings.png` });
		await page.locator('.mm-setb').getByRole('button', { name: 'Save settings' }).click(); await page.waitForSelector('.mm-setb .jb-msg.good');
		const pf = JSON.parse(await fs.readFile(path.join(F, 'projects.json'), 'utf8'));
		check('settings saved to the projects file, others kept', JSON.stringify(pf.proj) === JSON.stringify({ about: 'The test project', aliases: ['tp', 'the test'], auto: false }) && pf.other.about === 'untouched' && pf._about === 'test', JSON.stringify(pf));

		// edit a note
		await page.locator('.mm-nrow', { hasText: 'one' }).click(); await page.waitForSelector('.mm-sheet h2');
		check('note sheet renders the body', (await page.locator('.mm-body-md strong').textContent()) === 'this');
		await page.screenshot({ path: `${OUT}/desktop-note.png` });
		await page.locator('#sheet').getByRole('button', { name: 'Edit', exact: true }).click();
		await page.getByLabel('Description').fill('first note, edited'); await page.getByLabel('Text').fill('\nEdited body.\n');
		await page.screenshot({ path: `${OUT}/desktop-edit.png` });
		await page.locator('#sheet').getByRole('button', { name: 'Save' }).click();
		await waitFor(async () => (await fs.readFile(path.join(mem(P, PROJ), 'one.md'), 'utf8')).includes('Edited body'));
		const one = await fs.readFile(path.join(mem(P, PROJ), 'one.md'), 'utf8');
		check('saved: description and body on disk', /description: first note, edited/.test(one) && /Edited body/.test(one) && /type: feedback/.test(one), JSON.stringify(one));
		// a stale edit: the file changes under the open editor
		await page.locator('#sheet').getByRole('button', { name: 'Edit', exact: true }).click();
		await new Promise((r) => setTimeout(r, 20)); await fs.writeFile(path.join(mem(P, PROJ), 'one.md'), one.replace('Edited body', 'Changed by a chat'));
		await page.getByLabel('Text').fill('\nMine.\n'); await page.locator('#sheet').getByRole('button', { name: 'Save' }).click();
		await page.waitForSelector('.jb-msg.bad');
		check('stale edit refused, file kept', /changed on disk/.test(await page.locator('.jb-msg.bad').textContent()) && (await fs.readFile(path.join(mem(P, PROJ), 'one.md'), 'utf8')).includes('Changed by a chat'));
		await page.keyboard.press('Escape');

		// delete + undo
		await page.locator('.mm-nrow', { hasText: 'two' }).click(); await page.waitForSelector('.mm-sheet h2');
		await page.locator('#sheet').getByRole('button', { name: 'Delete' }).click();
		await page.waitForSelector('#toast:not([hidden]) button');
		const gone = await fs.access(path.join(mem(P, PROJ), 'two.md')).then(() => false, () => true);
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(() => fs.access(path.join(mem(P, PROJ), 'two.md')).then(() => true, () => false));
		check('delete then Undo', gone && /\(two\.md\)/.test(await fs.readFile(path.join(mem(P, PROJ), 'MEMORY.md'), 'utf8')));
		await waitFor(async () => (await page.locator('.mm-nrow').count()) === 3);

		// promote to the shared notes, then Undo (Ben, 2026-12-01)
		await page.locator('.mm-nrow', { hasText: 'two' }).click(); await page.waitForSelector('.mm-sheet h2');
		await page.locator('#sheet').getByRole('button', { name: 'Promote to shared notes' }).click(); await page.waitForSelector('.mm-sheet h2:text("Promote to shared notes")');
		await page.screenshot({ path: `${OUT}/desktop-promote.png` });
		await page.locator('#sheet').getByRole('button', { name: 'Add to shared notes' }).click();
		await page.waitForSelector('#toast:not([hidden]) button, .mm-sheet .jb-msg.bad');
		if (await page.locator('.mm-sheet .jb-msg.bad').count()) check('promote answered', false, await page.locator('.mm-sheet .jb-msg.bad').textContent());
		const sh = await fs.readFile(path.join(F, 'shared.md'), 'utf8');
		const twoGone = await fs.access(path.join(mem(P, PROJ), 'two.md')).then(() => false, () => true);
		check('promoted: lines above the nightly section, note in the trash', /## From memory \(promoted in build\)\n### two\nBody\.\n\n<!-- memory-dream-unify:begin/.test(sh) && sh.startsWith('# Shared\n\n- a rule of mine\n') && twoGone, JSON.stringify(sh));
		await page.locator('#toast button', { hasText: 'Undo' }).click();
		await waitFor(() => fs.access(path.join(mem(P, PROJ), 'two.md')).then(() => true, () => false));
		check('promote Undo: shared notes as before, note back', (await fs.readFile(path.join(F, 'shared.md'), 'utf8')) === SHARED0);
		await waitFor(async () => (await page.locator('.mm-nrow').count()) === 3);

		// move to the work profile's Home
		await page.locator('.mm-nrow', { hasText: 'three' }).click(); await page.waitForSelector('.mm-sheet h2');
		await page.locator('#sheet').getByRole('button', { name: 'Move to…' }).click(); await page.waitForSelector('.mm-target');
		check('move picker warns on the other profile', await page.locator('.mm-target', { hasText: 'work' }).filter({ hasText: 'Home' }).locator('.mm-warn').count() === 1); // work also has van (the linked-projects fixture)
		await page.screenshot({ path: `${OUT}/desktop-move.png` });
		await page.locator('.mm-target', { hasText: 'work' }).filter({ hasText: 'Home' }).click();
		await waitFor(() => fs.access(path.join(mem(W, HOME), 'three.md')).then(() => true, () => false));
		check('moved into work Home with its index line', /\(three\.md\)/.test(await fs.readFile(path.join(mem(W, HOME), 'MEMORY.md'), 'utf8')) && await fs.access(path.join(mem(P, PROJ), 'three.md')).then(() => false, () => true));

		// leftovers: merge the worktree into proj (suggested first)
		await page.locator('#mm-back').click(); await page.waitForSelector('.mm-card >> visible=true');
		await page.locator('.mm-lefts summary').click();
		await page.locator('.mm-left').getByRole('button', { name: 'Merge into…' }).click(); await page.waitForSelector('.mm-target');
		check('merge suggests the worktree’s project first', /proj/.test(await page.locator('.mm-target').first().textContent()) && /suggested/.test(await page.locator('.mm-target').first().textContent()));
		await page.locator('.mm-target').first().click();
		await waitFor(() => fs.access(path.join(mem(P, PROJ), 'wt.md')).then(() => true, () => false));
		check('merged: note moved, leftover gone', await fs.access(mem(P, WT)).then(() => false, () => true));
		await waitFor(async () => (await page.locator('.mm-lefts').count()) === 0);

		// Ask Claude: a chat in proj with the draft in the box, not sent
		await page.locator('.mm-card', { hasText: 'proj' }).click(); await page.waitForSelector('.mm-nrow');
		await page.locator('#mm-ask').click();
		await page.waitForFunction(() => /^#\/s\/[0-9a-f-]{36}$/.test(location.hash), null, { timeout: 8000 });
		const draft = await waitFor(async () => { const v = await page.locator('#input').inputValue(); return v.includes('Review the memory notes') ? v : false; });
		check('Ask Claude: new chat with the draft, not sent', Boolean(draft) && draft.includes(mem(P, PROJ)) && await page.locator('.msg.user, .turn.user').count() === 0);
		const id = /#\/s\/([0-9a-f-]{36})/.exec(page.url())[1];
		const st = await (await fetch(`${BASE}/api/sessions/${id}`)).json();
		check('Ask Claude: the chat runs in the project folder', st.status?.cwd === PROJ, st.status?.cwd);
		// the project page lists its chats (Ben, 2026-11-30: "should also show project's chats"); a tap opens one
		await page.evaluate(() => { location.hash = '#/projects'; });
		check('back to the project it was on', await page.waitForFunction(() => document.getElementById('mm-title')?.textContent === 'proj' && !document.getElementById('memview').hidden, null, { timeout: 5000 }).then(() => true, () => false));
		await page.waitForSelector('.mm-chat', { timeout: 8000 }).catch(() => {});
		const chatRows = await page.locator('.mm-chat').count();
		check('project page lists its chats', chatRows === 1 && /Chats · 1/.test(await page.locator('h3.bd-sep', { hasText: 'Chats' }).textContent()), String(chatRows));
		await page.screenshot({ path: `${OUT}/desktop-chats.png` });
		await page.locator('.mm-chat').first().click();
		check('a chat row opens the chat', await page.waitForFunction((x) => location.hash === `#/s/${x}`, id, { timeout: 5000 }).then(() => true, () => false));
		await page.close();

		// phone
		const ph = await (await ctx(browser, 'phone')).newPage();
		ph.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
		await ph.goto(BASE + '/#/projects'); await ph.waitForSelector('.mm-card >> visible=true', { timeout: 15000 });
		const box = await ph.locator('#memview').boundingBox();
		check('phone: the view fills the width', box && box.width >= 380, JSON.stringify(box));
		// the sidebar's foot row: the Projects icon fits beside Jobs and never covers Terminal (review, 2026-11-30)
		const over = await ph.evaluate(() => {
			const r = ['new', 'open-board', 'open-jobs', 'open-mem', 'open-term', 'open-desk', 'open-viz', 'open-settings'].map((id) => document.getElementById(id)).filter((e) => e && !e.hidden && getComputedStyle(e).display !== 'none').map((e) => [e.id, e.getBoundingClientRect()]);
			const bad = []; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i][1], b = r[j][1]; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1) bad.push(`${r[i][0]}/${r[j][0]}`); }
			return { n: r.length, bad };
		});
		check('phone: foot icons do not overlap', over.n >= 6 && !over.bad.length, JSON.stringify(over));
		await ph.locator('.mm-tree[data-key="grp"] > summary').click();
		const pw = await ph.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: innerWidth, card: [...document.querySelectorAll('.mm-tree .mm-card')].map((c) => c.getBoundingClientRect().right) }));
		check('phone: the open fold fits the width', pw.card.length === 3 && pw.card.every((r) => r <= pw.win + 1) && pw.doc <= pw.win + 1, JSON.stringify(pw));
		await ph.screenshot({ path: `${OUT}/phone-list.png` });
		await ph.locator('.mm-card', { hasText: 'proj' }).click(); await ph.waitForSelector('.mm-nrow');
		await ph.screenshot({ path: `${OUT}/phone-project.png` });
		await ph.locator('.mm-nrow').first().click(); await ph.waitForSelector('.mm-sheet h2');
		await ph.waitForTimeout(300); await ph.screenshot({ path: `${OUT}/phone-note.png` });
		check('phone: note sheet opens', await ph.locator('#sheet').isVisible());
		await ph.close();

		// linked projects (issue #153), phone, dark: link proj with the work profile's van by hand; one card with both tags; one page with both
		// folders' notes, each labelled; Unlink takes it apart
		const dk = await (await ctx(browser, 'phone', { colorScheme: 'dark' })).newPage();
		dk.on('pageerror', (e) => errs.push(`dark: ${e.message}`));
		await dk.goto(BASE + '/#/projects'); await dk.waitForSelector('.mm-card >> visible=true', { timeout: 15000 });
		check('links: van is a card of its own at first', await dk.locator('.mm-card .jb-n', { hasText: 'van' }).count() === 1);
		await dk.locator('.mm-card', { hasText: 'proj' }).click(); await dk.waitForSelector('.mm-nrow');
		await dk.getByRole('button', { name: /Link…/ }).click(); await dk.waitForSelector('.mm-target');
		await dk.waitForTimeout(300); await dk.screenshot({ path: `${OUT}/phone-dark-link-sheet.png` });
		await dk.locator('.mm-target', { hasText: 'van' }).click();
		await dk.waitForFunction(() => document.querySelectorAll('.mm-head').length === 2, null, { timeout: 8000 }).catch(() => {});
		const lk = await (await fetch(`${BASE}/api/memory/links`)).json();
		check('links: saved as one link of two folders', lk.links.length === 1 && lk.links[0].members.length === 2, JSON.stringify(lk));
		check('links: the page shows both folders and the other profile’s note, labelled', await dk.locator('.mm-head').count() === 2 && await dk.locator('.mm-nrow', { hasText: 'van' }).locator('.acctag').count() === 1);
		await dk.waitForTimeout(300); await dk.screenshot({ path: `${OUT}/phone-dark-linked-project.png`, fullPage: true });
		await dk.locator('#mm-back').click(); await dk.waitForSelector('.mm-card >> visible=true');
		const pc = dk.locator('.mm-card', { hasText: 'proj' });
		check('links: one card with a tag per folder, van folded in', await pc.locator('.acctag').count() === 2 && await dk.locator('.mm-card .jb-n', { hasText: 'van' }).count() === 0);
		await pc.scrollIntoViewIfNeeded(); await dk.screenshot({ path: `${OUT}/phone-dark-linked-list.png` });
		await pc.click(); await dk.waitForSelector('.mm-head');
		await dk.locator('.mm-head', { hasText: 'van' }).getByRole('button', { name: 'Unlink' }).click();
		await waitFor(async () => (await (await fetch(`${BASE}/api/memory/links`)).json()).links.length === 0);
		await dk.waitForFunction(() => document.querySelectorAll('.mm-head').length === 1, null, { timeout: 8000 }).catch(() => {});
		check('links: Unlink leaves proj on its own', await dk.locator('.mm-head').count() === 1 && (await dk.locator('#mm-title').textContent()) === 'proj');
		await dk.close();
	}
} catch (e) { check('ran without throwing', false, e.stack); }
finally {
	check('no page errors', !errs.length, errs.join(' | '));
	await browser?.close();
	if (vars.D) spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D]);
	await fs.rm(F, { recursive: true, force: true });
}
summary();
