// Merged 2026-12-19 with e2e-popout-place.mjs (same module, one instance, one soffice setup): runPop is the pop-out half (Ben, 2026-12-09,
// task board: "Pop out file view should keep scroll pos"; the handoff in file-places.js): a file popped out of the viewer with the header's
// New tab button (a real click) opens where it was: Markdown, Markdown in Source, code, a file opened at a line, PDF, Word, a picture
// zoomed and panned or at fit; the button opens a popup window (popup=yes, Ben 2026-12-15), ⌘-click too; the handoff is taken once. Needs
// soffice and magick. Each half has its own context, and its own fixture names.
// node test/e2e-file-places.mjs: each file keeps its place in the viewer (Ben, 2026-12-06, task board: "files should retain their
// scroll place through open/close or switching files"; public/js/file-places.js). Starts a THROWAWAY instance of this checkout's server
// (test/instance.sh) on a scratch folder and opens files in the main page's viewer (a [data-fp] button, as a reply's file link does),
// on desktop and phone: Markdown closed and opened again; a code file and a Markdown file switched back and forth; a link in the
// viewer and Back; Rendered and Source each keep their own place; a PDF zoomed in keeps its zoom, page and place through a close;
// a reload keeps them; a file changed on disk with text added above comes back at the same text, one rewritten opens at the top
// (its record dropped), a PDF that lost the page opens at the top; a file opened at a line opens there; the store keeps at most 200.
// Needs soffice for the PDFs (the maintainer's server has it).
import { writeFileSync, readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'places-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

const sec = (i) => `## Section ${i}\n\n` + Array.from({ length: 5 }, (_, j) => `Para ${i}.${j} lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.`).join('\n\n');
const mdDoc = (pre = '') => `# Doc\n\n${pre}` + Array.from({ length: 30 }, (_, i) => sec(i + 1)).join('\n\n') + '\n';
const code = Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`).join('\n') + '\n';
writeFileSync(path.join(F, 'long.txt'), Array.from({ length: 500 }, (_, i) => `Line ${i + 1} of the long text document, page filler.`).join('\n'));
writeFileSync(path.join(F, 'short.txt'), 'One page only.\n');
const conv = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'pdf', '--outdir', F, path.join(F, 'long.txt'), path.join(F, 'short.txt')], { encoding: 'utf8', timeout: 120_000 });
const havePdf = conv.status === 0;

// pop-out fixtures (pop- prefixed, so they cannot collide with the places fixtures; long.txt/long.pdf are the same file for both parts)
const popSec = (i) => `## Section ${i}\n\n` + Array.from({ length: 5 }, (_, j) => `Para ${i}.${j} lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.`).join('\n\n');
writeFileSync(path.join(F, 'pop-doc.md'), '# Doc\n\n' + Array.from({ length: 30 }, (_, i) => popSec(i + 1)).join('\n\n') + '\n');
writeFileSync(path.join(F, 'pop-code.js'), Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`).join('\n') + '\n');
const conv2 = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'docx', '--outdir', F, path.join(F, 'long.txt')], { encoding: 'utf8', timeout: 120_000 });
const pic = spawnSync('magick', ['-size', '1600x1200', 'plasma:fractal', '-seed', '3', path.join(F, 'pic.png')], { encoding: 'utf8', timeout: 60_000 });

const browser = await launch();
const errors = [];

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#app', { timeout: 10000 }); await sleep(500);
	// open a file as a reply's link does (a [data-fp] anywhere on the page); close with the header's ✕
	const open = async (f, sel) => {
		await page.evaluate((f) => { const b = document.createElement('button'); b.dataset.fp = f; b.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; document.body.append(b); b.click(); b.remove(); }, f);
		await page.waitForSelector(sel, { timeout: 10000 }); await sleep(500);
	};
	const close = async () => { await page.evaluate(() => document.querySelector('#viewer .vclose').click()); await sleep(200); };
	const body = '#viewer .view-body';
	// Ben moves the preview himself (a wheel first, as a real scroll has), then it is at y
	const scrollTo = (y, sel = body) => page.evaluate(([y, sel]) => { const b = document.querySelector(sel); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); b.scrollTop = y; }, [y, sel]);
	const atTop = () => page.evaluate(() => {
		const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top;
		const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.getBoundingClientRect().bottom > t + 1);
		return { top: Math.round(b.scrollTop), text: el?.textContent.trim().slice(0, 24), off: el ? Math.round(el.getBoundingClientRect().top - t) : null };
	});
	const lineAt = () => page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), p = b.querySelector('pre.vsrc'), lh = parseFloat(getComputedStyle(p).lineHeight), y = b.getBoundingClientRect().top - p.getBoundingClientRect().top; const i = Math.floor(y / lh); return { text: p.textContent.split('\n')[i], off: Math.round(i * lh - y), top: Math.round(b.scrollTop) }; });
	const same = (a, b) => a.text && a.text === b.text && Math.abs(a.off - b.off) <= 3;
	const places = () => page.evaluate(() => JSON.parse(localStorage.getItem('file-places') || '{}'));

	const MD = path.join(F, `doc-${label}.md`), JS = path.join(F, `code-${label}.js`);
	writeFileSync(JS, code);
	writeFileSync(MD, mdDoc().replace('## Section 20\n', `## Section 20\n\nSee [the code](code-${label}.js).\n`));

	// ---- Markdown: close and open again ----
	await open(MD, '#viewer .vmd');
	await scrollTo(2500); await sleep(200);
	let before = await atTop(), after;
	await close(); await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: Markdown closed and opened again: the same paragraph at the same height`, same(before, after) && after.top > 2000, JSON.stringify([before, after]));
	// closed again at once (the place just put back, Ben has not moved): still the same next time
	await close(); await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: Markdown closed again without scrolling: the place stays`, same(before, after), JSON.stringify([before, after]));

	// ---- switching files back and forth ----
	await open(JS, '#viewer pre.vsrc');
	check(`${label}: a file never opened starts at the top`, (await lineAt()).top === 0, JSON.stringify(await lineAt()));
	await scrollTo(3000); await sleep(200);
	const line0 = await lineAt();
	await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: switched to the Markdown file: its place is back`, same(before, after), JSON.stringify([before, after]));
	await scrollTo(4000); await sleep(200); before = await atTop();
	await open(JS, '#viewer pre.vsrc'); let l = await lineAt();
	check(`${label}: switched back to the code file: the same line at the same height`, l.text === line0.text && Math.abs(l.off - line0.off) <= 3, JSON.stringify([line0, l]));
	await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: and back to the Markdown file: the place it was left at`, same(before, after), JSON.stringify([before, after]));

	// ---- a link in the viewer, then Back ----
	await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), a = [...b.querySelectorAll('.vmd a')].find((x) => /the code/.test(x.textContent)); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); b.scrollTop += a.getBoundingClientRect().top - b.getBoundingClientRect().top - 100; });
	await sleep(200); before = await atTop();
	await page.evaluate(() => [...document.querySelectorAll('#viewer .vmd a')].find((x) => /the code/.test(x.textContent)).click());
	await page.waitForSelector('#viewer pre.vsrc', { timeout: 8000 }); await sleep(400);
	l = await lineAt();
	check(`${label}: a link in the viewer opens the code file at its own place`, l.text === line0.text, JSON.stringify([line0, l]));
	await page.evaluate(() => document.querySelector('#viewer .vback').click());
	await page.waitForSelector('#viewer .vmd', { timeout: 8000 }); await sleep(400); after = await atTop();
	check(`${label}: Back: the Markdown file at the place the link was followed from`, same(before, after), JSON.stringify([before, after]));

	// ---- Rendered and Source keep their own places ----
	const rendered = before;
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer pre.vsrc'); await sleep(300);
	await scrollTo(1200); await sleep(200); const src0 = await lineAt();
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer .vmd'); await sleep(400); after = await atTop();
	check(`${label}: Source, then Rendered again: the rendered place is back`, same(rendered, after), JSON.stringify([rendered, after]));
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer pre.vsrc'); await sleep(300); l = await lineAt();
	check(`${label}: and Source again: the source place is back`, l.text === src0.text && Math.abs(l.off - src0.off) <= 3, JSON.stringify([src0, l]));
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer .vmd'); await sleep(300);

	// ---- a reload keeps the places ----
	await close();
	await page.reload(); await page.waitForSelector('#app'); await sleep(600);
	await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: after a reload: the Markdown place is back`, same(rendered, after), JSON.stringify([rendered, after]));

	// ---- opened at a line: the line wins ----
	await open(JS + ':300', '#viewer .vhl'); l = await lineAt();
	check(`${label}: opened at line 300: shown there, not at the kept place (line 150)`, /line 2[5-9]\d/.test(l.text), JSON.stringify(l));

	// ---- changed on disk while closed ----
	await open(MD, '#viewer .vmd'); await sleep(100); await close();
	writeFileSync(MD, mdDoc('A paragraph added above while it was closed.\n\nAnd another one, a little longer, so the text moves down.\n\n').replace('## Section 20\n', `## Section 20\n\nSee [the code](code-${label}.js).\n`));
	await open(MD, '#viewer .vmd'); after = await atTop();
	check(`${label}: changed with text added above: the same paragraph at the same height`, same(rendered, after) && after.top > rendered.top, JSON.stringify([rendered, after]));
	await close();
	writeFileSync(MD, '# Rewritten\n\n' + Array.from({ length: 200 }, (_, i) => `New text ${i}, nothing like before.`).join('\n\n') + '\n');
	await open(MD, '#viewer .vmd'); after = await atTop();
	const rec = (await places())[MD];
	check(`${label}: rewritten so the place is gone: opens at the top and the record is dropped`, after.top === 0 && !rec, JSON.stringify([after, rec]));

	// ---- a PDF: zoom, page and place through a close ----
	if (!havePdf) check(`${label}: PDF (soffice could not make one: ${conv.stderr?.slice(0, 80)})`, false);
	else {
		const PDF = path.join(F, `long-${label}.pdf`); copyFileSync(path.join(F, 'long.pdf'), PDF);
		const ready = () => waitFor(() => page.evaluate(() => document.querySelector('#viewer .zdocwrap')?._state?.().fitW > 0), { timeout: 10000 });
		const place = () => page.evaluate(() => { const p = document.querySelector('#viewer .zdocwrap')._place(); return { s: Math.round(p.s * 100), page: p.page, f: Math.round(p.f * 100) }; });
		await open(PDF, '#viewer .zdoc .zpg'); await ready();
		await page.evaluate(() => { const b = document.querySelector('#viewer .zdoc'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); document.querySelector('#viewer .zdocwrap')._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		await page.evaluate(() => { const box = document.querySelector('#viewer .zdoc'), im = box.querySelectorAll('.zpg')[2]; box.scrollTop += im.getBoundingClientRect().top - box.getBoundingClientRect().top + im.offsetHeight * 0.4; });
		await sleep(300);
		before = await place();
		await close(); await open(PDF, '#viewer .zdoc .zpg'); await ready(); await sleep(600); after = await place();
		check(`${label}: PDF closed and opened again: the same zoom, page and place in the page`, before.s === 150 && before.page === 2 && after.s === before.s && after.page === before.page && Math.abs(after.f - before.f) <= 2, JSON.stringify([before, after]));
		await open(JS, '#viewer pre.vsrc'); await open(PDF, '#viewer .zdoc .zpg'); await ready(); await sleep(600); after = await place();
		check(`${label}: PDF switched away and back: the same zoom, page and place`, after.s === before.s && after.page === before.page && Math.abs(after.f - before.f) <= 2, JSON.stringify([before, after]));
		await close();
		copyFileSync(path.join(F, 'short.pdf'), PDF);
		await open(PDF, '#viewer .zdoc .zpg'); await ready(); await sleep(500); after = await place();
		check(`${label}: PDF replaced by one with fewer pages: opens at the top, record dropped`, after.page === 0 && after.f <= 1 && !(await places())[PDF], JSON.stringify(after));
		await close();
	}

	// ---- the store's cap ----
	await page.evaluate(() => { const m = {}; for (let i = 0; i < 260; i++) m['/old/' + i] = { sig: '1:1', pl: { top: 10, frac: 0.1 }, at: 1000 + i }; localStorage.setItem('file-places', JSON.stringify(m)); });
	await open(JS, '#viewer pre.vsrc'); await scrollTo(800); await sleep(100); await close();
	const m = await places();
	check(`${label}: the store keeps the newest 200`, Object.keys(m).length === 200 && m[JS] && !m['/old/0'] && m['/old/259'], String(Object.keys(m).length));
	await page.close();
}

async function runPop(label, viewport, extra = {}) {
	const c = await browser.newContext({ viewport, ...extra });
	await c.addInitScript(() => { const o = window.open; window.__opens = []; window.open = function (u, n, f) { window.__opens.push({ u: String(u), f: String(f || '') }); return o.apply(this, arguments); }; }); // what the pop-out button asks for
	c.on('page', (p) => p.on('pageerror', (e) => errors.push(`${label} (new tab): ${e.message}`)));
	const page = await c.newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#app', { timeout: 10000 }); await sleep(500);
	const cp = (f) => { const to = path.join(F, `${label}-${f}`); copyFileSync(path.join(F, f), to); return to; };
	const open = async (f, sel) => {
		await page.evaluate((f) => { const b = document.createElement('button'); b.dataset.fp = f; b.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; document.body.append(b); b.click(); b.remove(); }, f);
		await page.waitForSelector(sel, { timeout: 15000 }); await sleep(500);
	};
	const body = '#viewer .view-body';
	const scrollTo = (y) => page.evaluate((y) => { const b = document.querySelector('#viewer .view-body'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); b.scrollTop = y; }, y);
	// the header's New tab button, clicked for real; the tab it opens
	const popOut = async (sel, modifiers) => {
		const n0 = await page.evaluate(() => window.__opens.length);
		const [tab] = await Promise.all([c.waitForEvent('page', { timeout: 10000 }), page.locator('#viewer .vtab').click(modifiers ? { modifiers } : {})]);
		await sleep(300); const n1 = await page.evaluate(() => window.__opens.length);
		check(`${label}: one window per ${modifiers ? '⌘-' : ''}click on the pop-out button`, n1 - n0 === 1, String(n1 - n0));
		await tab.waitForSelector(sel, { timeout: 15000 }); await sleep(900);
		return tab;
	};
	const atTop = (p) => p.evaluate(() => {
		const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top;
		const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.getBoundingClientRect().bottom > t + 1);
		return { top: Math.round(b.scrollTop), w: b.clientWidth, text: el?.textContent.trim().slice(0, 24), off: el ? Math.round(el.getBoundingClientRect().top - t) : null };
	});
	// the offset of the block that was at the top before (a popup of another width wraps the text differently, so the block may be
	// shorter: the same top, not the same block covering the edge)
	const offOf = (p, text) => p.evaluate((text) => { const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top; const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.textContent.trim().startsWith(text)); return { top: Math.round(b.scrollTop), w: b.clientWidth, text, off: el ? Math.round(el.getBoundingClientRect().top - t) : null }; }, text);
	const lineAt = (p) => p.evaluate(() => { const b = document.querySelector('#viewer .view-body'), pre = b.querySelector('pre.vsrc'), lh = parseFloat(getComputedStyle(pre).lineHeight), y = b.getBoundingClientRect().top - pre.getBoundingClientRect().top; const i = Math.floor(y / lh); return { text: pre.textContent.split('\n')[i], off: Math.round(i * lh - y), top: Math.round(b.scrollTop) }; });
	const visible = () => page.evaluate(() => document.visibilityState);

	// ---- Markdown ----
	const MD = cp('pop-doc.md');
	await open(MD, '#viewer .vmd'); await scrollTo(2600); await sleep(250);
	const before = await atTop(page);
	let tab = await popOut('#viewer .vmd'), after = await offOf(tab, before.text);
	const opened = await page.evaluate(() => window.__opens.at(-1));
	check(`${label}: the pop-out button opens a tabless popup window (as ⌘-click), the file's view`, /popup=yes/.test(opened?.f || '') && /^\/#\/view\?p=/.test(opened?.u || ''), JSON.stringify(opened));
	check(`${label}: Markdown popped out: the same paragraph at the top of the new tab`, before.text && after.off != null && Math.abs(after.off - before.off) <= 4 && after.top > 1000, JSON.stringify([before, after, await visible()]));
	await tab.close();
	// a second pop-out without moving: the same place again (the file's own record), not the top
	tab = await popOut('#viewer .vmd'); after = await offOf(tab, before.text);
	check(`${label}: popped out again without scrolling: the same place`, after.off != null && Math.abs(after.off - before.off) <= 4, JSON.stringify([before, after]));
	await tab.close();

	// ---- Markdown in Source: the new tab opens in Source at the same line ----
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer pre.vsrc'); await sleep(300);
	await scrollTo(1500); await sleep(250);
	const s0 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); const s1 = await lineAt(tab);
	check(`${label}: Markdown in Source popped out: Source, the same line`, s0.text && s1.text === s0.text && Math.abs(s1.off - s0.off) <= 3, JSON.stringify([s0, s1]));
	await tab.close();
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer .vmd'); await sleep(300);

	// ---- ⌘-click on the button: the same popup window, once ----
	if (label === 'desktop') { const t2 = await popOut('#viewer .vmd', ['Meta']); const o2 = await page.evaluate(() => window.__opens.at(-1)); check(`${label}: ⌘-click on the pop-out button: a popup window too`, /popup=yes/.test(o2?.f || ''), JSON.stringify(o2)); await t2.close(); }

	// ---- code: the same line ----
	const JS = cp('pop-code.js');
	await open(JS, '#viewer pre.vsrc'); await scrollTo(3000); await sleep(250);
	const l0 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); let l1 = await lineAt(tab);
	check(`${label}: code popped out: the same line at the same height`, l0.text && l1.text === l0.text && Math.abs(l1.off - l0.off) <= 3, JSON.stringify([l0, l1]));
	await tab.close();

	// ---- opened at a line: the place it was moved to wins, the line stays marked ----
	await open(JS + ':40', '#viewer .vhl'); await scrollTo(5000); await sleep(250);
	const l2 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); l1 = await lineAt(tab);
	const hl = await tab.locator('#viewer .vhl').count();
	check(`${label}: opened at line 40, moved, popped out: the moved-to line, line 40 still marked`, l1.text === l2.text && hl > 0, JSON.stringify([l2, l1, hl]));
	await tab.close();

	// ---- PDF and Word: zoom, page, place in the page ----
	const pages = async (f, what) => {
		const ready = (p) => waitFor(() => p.evaluate(() => document.querySelector('#viewer .zdocwrap')?._state?.().fitW > 0), { timeout: 20000 });
		const place = (p) => p.evaluate(() => { const q = document.querySelector('#viewer .zdocwrap')._place(); return { s: Math.round(q.s * 100), page: q.page, f: Math.round(q.f * 100) }; });
		await open(f, '#viewer .zdoc .zpg'); await ready(page);
		await page.evaluate(() => { const b = document.querySelector('#viewer .zdoc'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); document.querySelector('#viewer .zdocwrap')._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		await page.evaluate(() => { const box = document.querySelector('#viewer .zdoc'), im = box.querySelectorAll('.zpg')[2]; box.scrollTop += im.getBoundingClientRect().top - box.getBoundingClientRect().top + im.offsetHeight * 0.4; });
		await sleep(300);
		const b = await place(page);
		const t = await popOut('#viewer .zdoc .zpg'); await ready(t); await sleep(800);
		const a = await place(t);
		check(`${label}: ${what} popped out: the same zoom, page and place in the page`, b.s === 150 && b.page === 2 && a.s === b.s && a.page === b.page && Math.abs(a.f - b.f) <= 3, JSON.stringify([b, a]));
		await t.close();
	};
	if (conv.status === 0) await pages(cp('long.pdf'), 'PDF'); else check(`${label}: PDF (soffice failed)`, false, conv.stderr?.slice(0, 80));
	if (conv2.status === 0) await pages(cp('long.docx'), 'Word file'); else check(`${label}: Word (soffice failed)`, false, conv2.stderr?.slice(0, 80));

	// ---- a picture zoomed and panned ----
	if (pic.status !== 0) check(`${label}: picture (magick failed)`, false, pic.stderr?.slice(0, 80));
	else {
		const PNG = cp('pic.png');
		await open(PNG, '#viewer .zpic.ready');
		await page.evaluate(() => { const z = document.querySelector('#viewer .zpic'); z._key({ key: '+', preventDefault() {} }); z._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		await page.evaluate(() => { const z = document.querySelector('#viewer .zpic'); z.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 80, bubbles: true, cancelable: true })); });
		await sleep(300);
		const centre = (p) => p.evaluate(() => { const st = document.querySelector('#viewer .zpic')._state(); return { s: +st.s.toFixed(2), u: +((st.bw / 2 - st.tx) / (st.iw * st.s)).toFixed(3), v: +((st.bh / 2 - st.ty) / (st.ih * st.s)).toFixed(3) }; });
		const b = await centre(page);
		tab = await popOut('#viewer .zpic.ready'); await sleep(300);
		const a = await centre(tab);
		check(`${label}: picture popped out: the same zoom from fit and the same point in the middle`, b.s > 2 && a.s === b.s && Math.abs(a.u - b.u) < 0.02 && Math.abs(a.v - b.v) < 0.02 && (b.u !== 0.5 || b.v !== 0.5), JSON.stringify([b, a]));
		await tab.close();
		// at fit: nothing handed over, the new tab shows it fitted
		await page.evaluate(() => document.querySelector('#viewer .zpic .zfit').click()); await sleep(300);
		tab = await popOut('#viewer .zpic.ready'); await sleep(300);
		const z = await tab.evaluate(() => document.querySelector('#viewer .zpic')._state().s);
		check(`${label}: picture at fit popped out: fitted`, Math.abs(z - 1) < 0.01, String(z));
		await tab.close();
	}

	// ---- the handoff is taken once ----
	const left = await page.evaluate(() => localStorage.getItem('file-handoff'));
	check(`${label}: no handoff left behind once taken`, left == null, String(left).slice(0, 120));
	await c.close();
}

try {
	const PHONE = { deviceScaleFactor: 2, isMobile: true, hasTouch: true };
	await run('desktop', { width: 1280, height: 800 });
	await runPop('desktop', { width: 1280, height: 800 });
	await run('phone', { width: 390, height: 844 }, PHONE);
	await runPop('phone', { width: 390, height: 844 }, PHONE);
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
