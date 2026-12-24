// Merged 2026-12-19 with e2e-file-spaces.mjs (same planted-chat boot: one instance, two planted chats in the same project, one page each):
// File paths with spaces in replies (Ben, task board 2026-12-09: links to files with spaces in their paths):
// a path in code, a Markdown link with raw spaces, %20 and <…>, a picture with raw spaces load and preview, the viewer opens the real file,
// a command line in code and a path in prose stay text.
// Bare and relative file names after a folder line (Ben, task board 2026-12-15: file names in backticks, bare or
// relative, were not clickable after a 'Files are in <dir>' line).
// On a THROWAWAY instance this script starts itself, with a planted chat (folder = the project) whose reply says "Files are in `<other dir>`"
// and then names files there bare or relative, plus names that exist nowhere, a bare name that exists in the chat's folder, and code that
// is not a file. Checks which become links and to what, that the relative picture previews, and that the viewer opens the bare .md.
//   node app/test/e2e-file-guess.mjs        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const HERE = import.meta.dirname;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-fgtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'quartz-engine'), OUT = path.join(WS, 'acme-work', 'out'), DOCS = path.join(PROJ, 'Phase 1 Docs');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(path.join(OUT, 'preview'), { recursive: true }); await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');
const AUDIT = path.join(OUT, '2026-12-15-notes-audit.md'), SLIDE = path.join(OUT, 'preview', 'slide6-overview.png'), LOCAL = path.join(PROJ, 'README.md');
await fs.writeFile(AUDIT, '# Notes audit\n'); await fs.writeFile(SLIDE, PNG_BYTES); await fs.writeFile(LOCAL, '# Quartz Engine\n');
const ID = randomUUID(), ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const said = [
	'Before any folder: `README.md` (in the chat folder) and `ghost-early.md` (nowhere).', '',
	`Files are in \`${OUT}\``, '',
	'- `2026-12-15-notes-audit.md`: note-by-note audit',
	'- `preview/slide6-overview.png`: fixed slide',
	'- `missing-thing.md`: does not exist',
	'- `opts.live` and `chat.view` are code, not files',
].join('\n');
const L = (o) => JSON.stringify({ sessionId: ID, cwd: PROJ, uuid: randomUUID(), ...o });
await fs.writeFile(path.join(tdir, ID + '.jsonl'), [
	L({ type: 'user', timestamp: ts(3), message: { role: 'user', content: 'where are the files?' } }),
	L({ type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'text', text: said }] } }),
	JSON.stringify({ type: 'custom-title', customTitle: 'Folder line', sessionId: ID }),
].join('\n') + '\n');

await fs.mkdir(DOCS, { recursive: true });
const SHOT = path.join(DOCS, 'Sample Cell Report - Rev A0.png'), PIC = path.join(DOCS, 'second shot (1).png');
const NOTES = path.join(DOCS, 'meeting notes.md'), ENC = path.join(DOCS, 'encoded name.txt'), ANG = path.join(DOCS, 'angle name.txt');
await fs.writeFile(SHOT, PNG_BYTES); await fs.writeFile(PIC, PNG_BYTES);
await fs.writeFile(NOTES, '# Meeting notes\n'); await fs.writeFile(ENC, 'encoded\n'); await fs.writeFile(ANG, 'angle\n');
const ID2 = randomUUID();
const said2 = [
	`The report: \`${SHOT}\``, '',
	`Notes: [meeting notes](${NOTES}), [encoded](${encodeURI(ENC)}), [angle](<${ANG}>).`, '',
	`![second](${PIC})`, '',
	`Not files: \`${DOCS}/run.sh --flag out.txt\` and ${DOCS}/prose name.txt in prose.`,
].join('\n');
const L2 = (o) => JSON.stringify({ sessionId: ID2, cwd: PROJ, uuid: randomUUID(), ...o });
await fs.writeFile(path.join(tdir, ID2 + '.jsonl'), [
	L2({ type: 'user', timestamp: ts(3), message: { role: 'user', content: 'where are the files?' } }),
	L2({ type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'text', text: said2 }] } }),
	JSON.stringify({ type: 'custom-title', customTitle: 'Spaced files', sessionId: ID2 }),
].join('\n') + '\n');

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const errs = [];
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		{ // part 1: bare and relative names after a folder line
			const page = await (await ctx(browser, kind)).newPage();
			page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
			const checks = []; page.on('request', (r) => { if (r.url().includes('/api/files/check')) checks.push(r.postDataJSON()); });
			await page.goto(BASE + `/#/s/${ID}`); await page.waitForSelector('#log .prose code', { timeout: 15000 });
			const fpOf = (txt) => page.$$eval('#log .prose code', (cs, t) => cs.find((c) => c.textContent === t)?.dataset.fp || null, txt);
			const settled = await waitFor(async () => ((await fpOf('README.md')) && !(await fpOf('missing-thing.md')) ? true : null), { timeout: 8000 }).catch(() => false);
			check(`${kind}: the check answered`, settled);
			check(`${kind}: the bare .md after the folder line links into that folder`, (await fpOf('2026-12-15-notes-audit.md')) === AUDIT, await fpOf('2026-12-15-notes-audit.md'));
			check(`${kind}: the relative picture after the folder line links into that folder`, (await fpOf('preview/slide6-overview.png')) === SLIDE, await fpOf('preview/slide6-overview.png'));
			check(`${kind}: a bare name found in the chat's folder links (relative, the server resolves it)`, (await fpOf('README.md')) === 'README.md');
			check(`${kind}: names that exist nowhere are not links`, !(await fpOf('ghost-early.md')) && !(await fpOf('missing-thing.md')));
			check(`${kind}: code that is not a file is not a link and is not asked about`, !(await fpOf('opts.live')) && !checks.some((b) => b.paths.some((p) => /opts\.live|chat\.view/.test(p))), JSON.stringify(checks));
			check(`${kind}: one check request for the reply`, checks.length === 1, String(checks.length));
			await page.$eval('#log .prose', (e) => e.scrollIntoView());
			await waitFor(() => page.$$eval('#log img', (is) => (is.some((i) => i.complete && i.naturalWidth === 8) ? true : null)), { timeout: 8000 }).catch(() => null);
			const pics = await page.$$eval('#log img', (is) => is.filter((i) => i.complete && i.naturalWidth === 8).map((i) => new URL(i.src, location.href).searchParams.get('path')));
			check(`${kind}: the relative picture previews from the right folder`, pics.includes(SLIDE), JSON.stringify(pics));
			await page.click('#log code.fileref:text-is("2026-12-15-notes-audit.md")');
			const opened = await waitFor(() => page.evaluate(() => { const v = document.getElementById('viewer'); return v && !v.hidden && /Notes audit/.test(v.textContent) ? true : null; }), { timeout: 8000 }).catch(() => null);
			check(`${kind}: tapping the bare .md opens it in the viewer`, Boolean(opened));
			await page.screenshot({ path: `/tmp/file-guess-${kind}.png` });
			await page.close();
		}
		{ // part 2: paths with spaces (merged from e2e-file-spaces.mjs, 2026-12-19)
			const page = await (await ctx(browser, kind)).newPage();
			page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
			await page.goto(BASE + `/#/s/${ID2}`); await page.waitForSelector('#log .prose code', { timeout: 15000 }); await sleep(500);
			const fps = await page.$$eval('#log .prose [data-fp]', (els) => els.map((e) => [e.tagName, e.dataset.fp]));
			check(`${kind}: the path in code links to the real file`, fps.some(([t, p]) => t === 'CODE' && p === SHOT), JSON.stringify(fps));
			for (const [what, p] of [['raw spaces', NOTES], ['%20', ENC], ['<…>', ANG]]) check(`${kind}: a Markdown link with ${what} links to the file`, fps.some(([t, fp]) => t === 'A' && fp === p));
			check(`${kind}: the command line in code and the prose path are not links`, !fps.some(([, p]) => /run\.sh|prose name/.test(p)) && !(await page.$$eval('#log .prose a', (as) => as.some((a) => a.textContent.includes('prose name')))));
			check(`${kind}: no raw "[meeting notes](" text left`, !(await page.$eval('#log .prose', (e) => e.textContent.includes('](')))) ;
			// pictures: the Markdown one draws through /api/file, the one in code gets an inline preview; both load
			await page.$eval('#log .prose', (e) => e.scrollIntoView());
			const loaded = await waitFor(() => page.$$eval('#log img', (is) => { const ok = is.filter((i) => /\/api\/file\?/.test(i.src) && i.complete && i.naturalWidth === 8).map((i) => new URL(i.src).searchParams.get('path')); return ok.length >= 2 ? ok : null; }), { timeout: 8000 }).catch(() => null);
			check(`${kind}: both pictures load (Markdown picture and the preview of the path in code)`, loaded && loaded.includes(SHOT) && loaded.includes(PIC), JSON.stringify(loaded));
			// the viewer opens the real file
			await page.click(`#log a[data-fp="${NOTES}"]`);
			const opened = await waitFor(() => page.evaluate(() => { const v = document.getElementById('viewer'); return v && !v.hidden && /Meeting notes/.test(v.textContent) ? v.textContent.slice(0, 200) : null; }), { timeout: 8000 }).catch(() => null);
			check(`${kind}: clicking the link opens the file in the viewer`, Boolean(opened));
			await page.screenshot({ path: `/tmp/file-spaces-${kind}.png` });
			await page.keyboard.press('Escape'); await sleep(300);
			await page.click(`#log code.fileref[data-fp="${SHOT}"]`);
			const pic = await waitFor(() => page.evaluate(() => { const v = document.getElementById('viewer'); return v && !v.hidden && v.querySelector('img') ? v.textContent.slice(0, 200) : null; }), { timeout: 8000 }).catch(() => null);
			check(`${kind}: clicking the path in code opens the picture in the viewer`, pic && pic.includes('Sample Cell Report - Rev A0.png'), pic);
			await page.close();
		}
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} catch (e) { check('ran without throwing', false, e.stack || e.message); }
finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
