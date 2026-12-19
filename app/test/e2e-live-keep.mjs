// Merged 2026-12-19 with e2e-live-calm.mjs (same redraw code, one instance, one soffice run; each part has its own page, so the
// change observers do not stack). Part 2 (runCalm), Ben 2026-12-04: "can we make the refresh flicker less", then "it should at least not jump
// around. maybe a nice animation or shine" (calmSwap in viewer-split.js): a live redraw does not flash and shows what changed: unchanged
// picture/table are the same elements, only the changed paragraph/list item/source lines shine (.vchg/.vchgl), a rewrite fades in
// (.vfresh), the "Updated" mark floats, fades, and out of view is a button that scrolls to the change; a quote holding a heading is
// never kept; a PDF page is never put in without a picture.
// node test/e2e-live-keep.mjs: a live redraw of the viewer keeps Ben's place (2026-12-04, task board: "when refreshing document view
// on change, should attempt to keep scroll place in document"; keepPlace in public/js/viewer-split.js). Starts a THROWAWAY instance of
// this checkout's server (test/instance.sh) on a scratch folder, opens the viewer tab (#/view?p=) on files there, scrolls, changes the
// file on disk the way an agent would, and checks what is in view after the redraw, on desktop and phone:
// Markdown: an edit below (no move), text added above (the same paragraph at the same height), the paragraph at the top edge rewritten
// (the next one holds its height), a picture added above that takes its size late, the end staying the end when lines are appended,
// zoomed to 125% with the outline on;
// the source view with lines added above; a folder with files added above; a PDF zoomed in keeps its zoom, page and place.
// Also ← and → page down and up (Ben, 2026-12-04, pageKeys in viewer-split.js): in Markdown, and in a PDF at fit width (zoomed in, they pan).
// Needs soffice (makes the PDF, with a profile of its own so another LibreOffice running does not stop it; the maintainer's server has it).
import { writeFileSync, readFileSync, mkdtempSync, rmSync, utimesSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'keep-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

// fixtures
const sec = (i) => `## Section ${i}\n\n` + Array.from({ length: 5 }, (_, j) => `Para ${i}.${j} lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.`).join('\n\n') + (i % 4 === 0 ? `\n\n| a | b |\n|---|---|\n| ${i} | x |\n\n\`\`\`js\nconst x${i} = ${i};\n\`\`\`` : '');
const mdDoc = (pre = '') => `# Doc\n\n${pre}` + Array.from({ length: 30 }, (_, i) => sec(i + 1)).join('\n\n') + '\n';
const code = (pre = 0) => Array.from({ length: pre }, (_, i) => `// added ${i}`).concat(Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`)).join('\n') + '\n';
function png(w, hgt) { // a plain grey picture, no library
	const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let x = 0xffffffff; for (const v of b) x = t[(x ^ v) & 0xff] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
	const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hgt, 4); ihdr[8] = 8; ihdr[9] = 0;
	const raw = Buffer.alloc((w + 1) * hgt, 0x99); for (let y = 0; y < hgt; y++) raw[y * (w + 1)] = 0;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync(path.join(F, 'pic.png'), png(300, 900));
writeFileSync(path.join(F, 'long.txt'), Array.from({ length: 500 }, (_, i) => `Line ${i + 1} of the long text document, page filler.`).join('\n'));
const conv = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'pdf', '--outdir', F, path.join(F, 'long.txt')], { encoding: 'utf8', timeout: 90_000 });
const havePdf = conv.status === 0;


// calm fixtures (calm- prefixed so they cannot collide with the keep fixtures)
copyFileSync(path.join(import.meta.dirname, '..', 'public', 'icon-192.png'), path.join(F, 'calm-pic.png'));
const para = (i, extra = '') => `Paragraph ${i}${extra} with enough words in it to wrap across the width of the text column at least once on a phone, and more.`;
const calmDoc = (o = {}) => [`# Plan`, `![the picture](calm-pic.png)`, `> ## A note\n>\n> inside a quote`, para(1), `| a | b |\n|---|---|\n| 1 | 2 |`, para(2, o.p2 || ''), `- item one\n- item two${o.li || ''}\n- item three`,
	...Array.from({ length: 40 }, (_, i) => `## Part ${i}\n\n${para(10 + i, i === 35 ? o.far || '' : '')}`)].join('\n\n') + '\n';

const browser = await launch();
const errors = [];
const touch = (f) => { const t = new Date(Date.now() + 2000); utimesSync(f, t, t); };

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	const updates = () => page.evaluate(() => window.__upd || 0);
	const watchUpdates = () => page.evaluate(() => { window.__upd = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('vlive') && !n.classList.contains('vgone')) window.__upd++; }).observe(document.querySelector('#viewer .view-head') || document.body, { childList: true, subtree: true }); });
	const redrawn = async (n) => { const ok = await waitFor(async () => (await updates()) >= n, { timeout: 8000 }); await sleep(250); return ok; };
	const open = async (f, sel) => { await page.goto(`${BASE}/#/view?p=${encodeURIComponent(f)}`); await page.waitForSelector(sel, { timeout: 10000 }); await sleep(400); await watchUpdates(); };
	// the first text block whose bottom is below the body's top edge, and how far below the edge its top is
	const atTop = () => page.evaluate(() => {
		const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top;
		const el = [...b.querySelectorAll('.vmd p, .vmd h2, .vrow')].find((e) => e.getBoundingClientRect().bottom > t + 1);
		return { top: Math.round(b.scrollTop), text: el?.textContent.trim().slice(0, 24), off: el ? Math.round(el.getBoundingClientRect().top - t) : null, gap: Math.round(b.scrollHeight - b.clientHeight - b.scrollTop) };
	});
	const scrollTo = (y) => page.evaluate((y) => { document.querySelector('#viewer .view-body').scrollTop = y; }, y);
	const same = (a, b) => a.text === b.text && Math.abs(a.off - b.off) <= 2;
	let n = 0;

	// ---- Markdown ----
	const MD = path.join(F, `doc-${label}.md`);
	writeFileSync(MD, mdDoc());
	await open(MD, '#viewer .vmd');
	const arrow = async (key, sel = '#viewer .view-body') => { const t0 = await page.evaluate((s) => document.querySelector(s).scrollTop, sel); await page.keyboard.press(key); await sleep(700); const h = await page.evaluate((s) => document.querySelector(s).clientHeight, sel); return { moved: Math.round(await page.evaluate((s) => document.querySelector(s).scrollTop, sel) - t0), h }; };
	await page.evaluate(() => document.querySelector('#viewer .view-body').focus());
	let r1 = await arrow('ArrowRight'), r2 = await arrow('ArrowLeft');
	check(`${label}: Markdown, → pages down and ← pages up`, Math.abs(r1.moved - r1.h * 0.875) < 4 && Math.abs(r2.moved + r1.moved) < 4, JSON.stringify([r1, r2]));
	await scrollTo(3000); await sleep(200);
	let before = await atTop(), after;
	writeFileSync(MD, mdDoc().replace('Para 25.2 lorem', 'Para 25.2 CHANGED lorem'));
	await redrawn(++n); after = await atTop();
	check(`${label}: Markdown, an edit further down leaves the view where it was`, same(before, after) && after.top === before.top, JSON.stringify([before, after]));
	before = after;
	writeFileSync(MD, mdDoc('Inserted above, a line long enough to wrap on a phone screen at least once or twice.\n\n'.repeat(12)).replace('Para 25.2 lorem', 'Para 25.2 CHANGED lorem'));
	await redrawn(++n); after = await atTop();
	check(`${label}: Markdown, text added above: the same paragraph at the same height`, same(before, after) && after.top > before.top + 200, JSON.stringify([before, after]));
	// the paragraph at the top edge is the one rewritten: the next one down keeps its height
	const next = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top; const ps = [...b.querySelectorAll('.vmd p, .vmd h2')]; const i = ps.findIndex((e) => e.getBoundingClientRect().bottom > t + 1); return { first: ps[i].textContent.trim(), text: ps[i + 1].textContent.trim().slice(0, 24), off: Math.round(ps[i + 1].getBoundingClientRect().top - t) }; });
	writeFileSync(MD, readFileSync(MD, 'utf8').replace(next.first, next.first.replace('lorem ipsum', 'REWRITTEN with more words in it')));
	await redrawn(++n);
	after = await page.evaluate((txt) => { const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top; const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.textContent.trim().startsWith(txt)); return el && { text: txt, off: Math.round(el.getBoundingClientRect().top - t) }; }, next.text);
	check(`${label}: Markdown, the paragraph at the top rewritten: the next one keeps its height`, after && Math.abs(after.off - next.off) <= 2, JSON.stringify([next.off, after]));
	// a picture added above takes its size only once it has loaded
	before = await atTop();
	writeFileSync(MD, readFileSync(MD, 'utf8').replace('## Section 2\n', '![a tall picture](pic.png)\n\n## Section 2\n'));
	await redrawn(++n); await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#viewer .vmd img')].every((i) => i.complete && i.naturalHeight)), { timeout: 5000 }); await sleep(300);
	after = await atTop();
	check(`${label}: Markdown, a picture added above that loads late: the same paragraph at the same height`, same(before, after) && after.top > before.top + 100, JSON.stringify([before, after]));
	// at the end: lines appended keep the end in view
	await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'); b.scrollTop = b.scrollHeight; }); await sleep(200);
	writeFileSync(MD, readFileSync(MD, 'utf8') + '\n\nAppended one.\n\nAppended two.\n\nAppended three, the newest line of the log.\n');
	await redrawn(++n); after = await atTop();
	const last = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), r = b.getBoundingClientRect(), p = [...b.querySelectorAll('.vmd p')].at(-1).getBoundingClientRect(); return p.bottom <= r.bottom + 1 && p.top >= r.top; });
	check(`${label}: Markdown, at the end with lines appended: still at the end, the new line in view`, after.gap <= 2 && last, JSON.stringify(after));

	// zoomed to 125% and with the outline beside the text (or above it on a phone): text added above still keeps the place
	await page.evaluate(() => { const el = document.querySelector('#viewer .vmd'); for (let i = 0; i < 5; i++) el._step(1); el._outline?.(true); });
	await sleep(400); await scrollTo(4000); await sleep(200);
	const zoomed = await page.evaluate(() => { const el = document.querySelector('#viewer .vmd'); return { s: el._size(), outlined: el.classList.contains('outlined') }; });
	before = await atTop();
	writeFileSync(MD, readFileSync(MD, 'utf8').replace('## Section 2\n', 'Another paragraph added above, while zoomed.\n\nAnd one more.\n\n## Section 2\n'));
	await redrawn(++n); after = await atTop();
	check(`${label}: Markdown zoomed ${Math.round(zoomed.s * 100)}%${zoomed.outlined ? ' with the outline' : ''}, text added above: the same paragraph at the same height`, zoomed.s > 1.2 && same(before, after) && after.top > before.top, JSON.stringify([zoomed, before, after]));
	await page.evaluate(() => { const el = document.querySelector('#viewer .vmd'); el._step(0); el._outline?.(false); }); // back to 100% (stored per file)

	// ---- the source view ----
	const JS = path.join(F, `code-${label}.js`);
	writeFileSync(JS, code());
	await open(JS, '#viewer pre.vsrc'); n = 0;
	await scrollTo(2000); await sleep(200);
	const lineAt = () => page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), p = b.querySelector('pre.vsrc'), lh = parseFloat(getComputedStyle(p).lineHeight), y = b.getBoundingClientRect().top - p.getBoundingClientRect().top; const i = Math.floor(y / lh); return { text: p.textContent.split('\n')[i], off: Math.round(i * lh - y), top: Math.round(b.scrollTop) }; });
	before = await lineAt();
	writeFileSync(JS, code(25));
	await redrawn(++n); after = await lineAt();
	check(`${label}: source view, lines added above: the same line at the same height`, after.text === before.text && Math.abs(after.off - before.off) <= 2 && after.top > before.top, JSON.stringify([before, after]));

	// ---- a folder ----
	const DIR = path.join(F, `dir-${label}`); spawnSync('mkdir', ['-p', DIR]);
	for (let i = 100; i < 260; i++) writeFileSync(path.join(DIR, `m${i}.txt`), 'x');
	await open(DIR, '#viewer .vrow'); n = 0;
	await scrollTo(1500); await sleep(200);
	before = await atTop();
	for (let i = 0; i < 20; i++) writeFileSync(path.join(DIR, `a${i}.txt`), 'x');
	touch(DIR);
	await redrawn(++n); after = await atTop();
	check(`${label}: folder, files added above: the same row at the same height`, same(before, after) && after.top > before.top, JSON.stringify([before, after]));

	// ---- a PDF, zoomed in ----
	if (!havePdf) check(`${label}: PDF (soffice could not make one: ${conv.stderr?.slice(0, 80)})`, false);
	else {
		const PDF = path.join(F, `long-${label}.pdf`); copyFileSync(path.join(F, 'long.pdf'), PDF);
		await open(PDF, '#viewer .zdoc .zpg'); n = 0;
		await waitFor(() => page.evaluate(() => document.querySelector('#viewer .zdocwrap')._state().fitW > 0), { timeout: 8000 });
		await page.evaluate(() => document.querySelector('#viewer .zdoc').focus());
		r1 = await arrow('ArrowRight', '#viewer .zdoc');
		check(`${label}: PDF at fit width, → pages down`, Math.abs(r1.moved - r1.h * 0.875) < 4, JSON.stringify(r1));
		await page.evaluate(() => { document.querySelector('#viewer .zdoc').scrollTop = 0; });
		await page.evaluate(() => { const w = document.querySelector('#viewer .zdocwrap'); w._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		const left0 = await page.evaluate(() => document.querySelector('#viewer .zdoc').scrollLeft);
		r1 = await arrow('ArrowRight', '#viewer .zdoc');
		const left1 = await page.evaluate(() => document.querySelector('#viewer .zdoc').scrollLeft);
		check(`${label}: PDF zoomed in, → pans sideways instead of paging`, Math.abs(r1.moved) < 4 && left1 > left0, JSON.stringify({ r1, left0, left1 }));
		await sleep(400);
		await page.evaluate(() => { const box = document.querySelector('#viewer .zdoc'), im = box.querySelectorAll('.zpg')[2]; box.scrollTop += im.getBoundingClientRect().top - box.getBoundingClientRect().top + im.offsetHeight * 0.4; });
		await sleep(300);
		const place = () => page.evaluate(() => { const w = document.querySelector('#viewer .zdocwrap'), p = w._place(), st = w._state(); return { s: Math.round(p.s * 100), page: p.page, f: Math.round(p.f * 100), top: Math.round(st.top) }; });
		before = await place();
		touch(PDF);
		await redrawn(++n); after = await place();
		check(`${label}: PDF, a changed file keeps its zoom, page and place in the page`, before.s === 150 && after.s === before.s && after.page === before.page && Math.abs(after.f - before.f) <= 1 && before.page === 2, JSON.stringify([before, after]));
	}
	await page.close();
}

async function runCalm(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	const open = async (f, sel) => { await page.goto(`${BASE}/#/view?p=${encodeURIComponent(f)}`); await page.waitForSelector(sel, { timeout: 10000 }); await sleep(500); await page.evaluate(() => { window.__upd = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('vfloat')) window.__upd++; }).observe(document.querySelector('#viewer'), { childList: true, subtree: true }); }); };
	let n = 0;
	const redrawn = async () => { n++; const ok = await waitFor(() => page.evaluate((k) => window.__upd >= k, n), { timeout: 8000 }); await sleep(150); return ok; };

	// ---- Markdown ----
	const MD = path.join(F, `calmplan-${label}.md`); writeFileSync(MD, calmDoc());
	await open(MD, '#viewer .vmd img'); n = 0;
	await waitFor(() => page.evaluate(() => document.querySelector('#viewer .vmd img').complete));
	await page.evaluate(() => { window.__img = document.querySelector('#viewer .vmd img'); window.__tbl = document.querySelector('#viewer .vmd .tblbox'); window.__bq = document.querySelector('#viewer .vmd blockquote'); window.__raw = [...document.querySelectorAll('#viewer .view-head a.vbtn')].map((a) => Math.round(a.getBoundingClientRect().left)).join(','); });
	writeFileSync(MD, calmDoc({ p2: ' (edited)' }));
	check(`${label}: Markdown, an edit is redrawn`, await redrawn());
	let st = await page.evaluate(() => ({
		img: document.querySelector('#viewer .vmd img') === window.__img, tbl: document.querySelector('#viewer .vmd .tblbox') === window.__tbl,
		chg: [...document.querySelectorAll('#viewer .vchg')].map((e) => e.textContent.slice(0, 30)),
		raw: [...document.querySelectorAll('#viewer .view-head a.vbtn')].map((a) => Math.round(a.getBoundingClientRect().left)).join(','), was: window.__raw,
		pill: document.querySelector('#viewer > .vfloat')?.textContent, inHead: Boolean(document.querySelector('#viewer .view-head .vlive:not(.vgone)')),
	}));
	check(`${label}: Markdown, the picture and the table that did not change are the same elements (nothing loads again)`, st.img && st.tbl, JSON.stringify(st));
	check(`${label}: Markdown, only the changed paragraph shines`, st.chg.length === 1 && st.chg[0].includes('Paragraph 2 (edited)'), JSON.stringify(st.chg));
	check(`${label}: the "Updated" mark floats under the header and the header's buttons do not move`, /^Updated \d+ · \d\d:\d\d$/.test(st.pill) && !st.inHead && st.raw === st.was, JSON.stringify(st));
	check(`${label}: a block holding a heading is the new one (the outline holds its heading)`, await page.evaluate(() => document.querySelector('#viewer .vmd blockquote') !== window.__bq && document.querySelector('#viewer .vmd blockquote h2').isConnected));
	check(`${label}: the shine and the "Updated" mark are gone after they fade`, await waitFor(() => page.evaluate(() => !document.querySelector('#viewer .vchg') && !document.querySelector('#viewer > .vfloat')), { timeout: 10000 }));
	writeFileSync(MD, calmDoc({ p2: ' (edited)', li: ' (changed)' }));
	await redrawn();
	st = await page.evaluate(() => [...document.querySelectorAll('#viewer .vchg')].map((e) => e.tagName + ':' + e.textContent.slice(0, 30)));
	check(`${label}: Markdown, in a list only the changed item shines`, st.length === 1 && st[0] === 'LI:item two (changed)', JSON.stringify(st));
	// a change out of view: the mark is a button that goes to it
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 0; }); await sleep(200);
	writeFileSync(MD, calmDoc({ p2: ' (edited)', li: ' (changed)', far: ' (far below)' }));
	await redrawn();
	const pill = await page.evaluate(() => { const p = document.querySelector('#viewer > .vfloat'); return { tag: p?.tagName, text: p?.textContent }; });
	check(`${label}: a change out of view: the mark is a button "Updated ↓"`, pill.tag === 'BUTTON' && /^Updated \d+ · \d\d:\d\d ↓$/.test(pill.text), JSON.stringify(pill));
	await page.click('#viewer > .vfloat');
	const seenNow = () => page.evaluate(() => { const b = document.querySelector('#viewer .view-body').getBoundingClientRect(), e = [...document.querySelectorAll('#viewer .vmd p')].find((p) => p.textContent.includes('far below')), r = e.getBoundingClientRect(); return { seen: r.top >= b.top && r.bottom <= b.bottom, shine: e.classList.contains('vchg') }; });
	await waitFor(async () => { const x = await seenNow(); return x.seen && x.shine; }, { timeout: 5000 });
	st = await seenNow();
	check(`${label}: …which scrolls the change into view and shines it again`, st.seen && st.shine, JSON.stringify(st));
	// a rewrite: the whole text fades in, no shine on every block
	writeFileSync(MD, calmDoc().replace(/Paragraph/g, 'Section').replace(/Part/g, 'Chapter'));
	await redrawn();
	st = await page.evaluate(() => ({ fresh: Boolean(document.querySelector('#viewer .vmd.vfresh')), chg: document.querySelectorAll('#viewer .vchg').length }));
	check(`${label}: Markdown rewritten: the whole text fades in softly instead of shining every block`, st.fresh && st.chg === 0, JSON.stringify(st));

	// ---- the source view ----
	const JS = path.join(F, `calmcode-${label}.js`);
	const code = (k) => Array.from({ length: 200 }, (_, i) => (i === 40 && k ? `const changed = ${k};` : `const v${i} = ${i};`)).join('\n') + '\n';
	writeFileSync(JS, code(0)); await open(JS, '#viewer pre.vsrc'); n = 0;
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 600; }); await sleep(200);
	writeFileSync(JS, code(1)); await redrawn();
	st = await page.evaluate(() => { const b = document.querySelector('#viewer .vchgl'), p = document.querySelector('#viewer pre.vsrc'); if (!b) return null; const lh = parseFloat(getComputedStyle(p).lineHeight); return { line: Math.round((b.getBoundingClientRect().top - p.getBoundingClientRect().top) / lh), lines: Math.round(b.getBoundingClientRect().height / lh) }; });
	check(`${label}: source view, a band over the changed line`, st && st.line === 40 && st.lines === 1, JSON.stringify(st));

	// ---- a PDF ----
	if (!havePdf) check(`${label}: PDF (soffice could not make one)`, false, conv.stderr?.slice(0, 120));
	else {
		const PDF = path.join(F, `calmlong-${label}.pdf`); copyFileSync(path.join(F, 'long.pdf'), PDF);
		await open(PDF, '#viewer .zdoc .zpg'); n = 0;
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#viewer .zpg')].slice(0, 2).every((i) => i.complete && i.naturalWidth)), { timeout: 8000 });
		await page.evaluate(() => { window.__blank = 0; new MutationObserver((ms) => { for (const m of ms) for (const nd of m.addedNodes) for (const im of nd.querySelectorAll?.('.zpg') || []) if (!im.getAttribute('src') && im === im.closest('.zcol')?.querySelector('.zpg')) window.__blank++; }).observe(document.querySelector('#viewer .view-body'), { childList: true, subtree: true }); });
		const oldV = await page.evaluate(() => /[?&]v=(\d+)/.exec(document.querySelector('#viewer .zpg').currentSrc)?.[1]);
		const t = new Date(Date.now() + 3000); utimesSync(PDF, t, t);
		await redrawn();
		const fresh = await waitFor(() => page.evaluate((v) => { const im = document.querySelector('#viewer .zpg'); return im.complete && im.naturalWidth > 0 && !im.currentSrc.includes('&v=' + v + '&'); }, oldV), { timeout: 8000 });
		st = await page.evaluate(() => ({ blank: window.__blank, src: document.querySelector('#viewer .zpg').currentSrc.replace(/^.*\?/, '') }));
		check(`${label}: PDF, the first page is never put in without a picture, and the new one takes its place`, st.blank === 0 && fresh, JSON.stringify(st));
	}
	await page.close();
}

try {
	const PHONE = { deviceScaleFactor: 2, isMobile: true, hasTouch: true };
	await run('desktop', { width: 1280, height: 800 });
	await runCalm('desktop', { width: 1280, height: 800 });
	await run('phone', { width: 390, height: 844 }, PHONE);
	await runCalm('phone', { width: 390, height: 844 }, PHONE);
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
