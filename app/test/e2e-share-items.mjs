// Public links to one reply or one file, end to end (lib/share-items.mjs, routes/share-items.mjs, js/share-sheet.js, public/share/*), on a
// THROWAWAY instance with a share listener:
//   X=$(mktemp -d /tmp/build-test-XXXX); eval "$(app/test/instance.sh start PROJECTS_DIR=$X RESTRICT_CWD=$X SHARE_PORT=<free port>)"
//   node app/test/e2e-share-items.mjs "$BASE" "http://127.0.0.1:<port>" "$X" "$D"
// The path rules over HTTP (traversal, a symlink out of the roots, the secret deny list, build's own state, another machine, a FIFO);
// a reply shared from its ⋯ menu (the secret warning, confirm, the link); files of each kind drawn on the public page (Markdown, code,
// CSV, picture, PDF pages, STL); revoke; the lists. Leaves the public-links switch OFF. Shots in /tmp/e2e-share-items.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { chromium } from './lib/browser.mjs';
const pw = { chromium }; // Playwright as lib/browser.mjs finds it (PLAYWRIGHT_DIR, else this checkout's node_modules)
const [BASE, SHARE, X, DD] = process.argv.slice(2);
const D = X && fs.realpathSync(X);
if (!BASE || !SHARE || !D || !D.startsWith('/tmp/') || !DD) { console.error('usage: node test/e2e-share-items.mjs <base> <share base> <scratch dir under /tmp> <instance dir>'); process.exitCode = 2; }
else {
const OUT = '/tmp/e2e-share-items'; fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { origin: BASE, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, ...(j || {}) }; };

// ---- a chat with one reply holding a secret, and files of every kind
const SID = randomUUID(), cwd = path.join(D, 'items-' + SID.slice(0, 8)); fs.mkdirSync(cwd, { recursive: true });
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); fs.mkdirSync(proj, { recursive: true });
const tfile = path.join(proj, SID + '.jsonl'); let parent = null, t = Date.now() - 600_000;
const line = (type, content) => { const uuid = randomUUID(); fs.appendFileSync(tfile, JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.0', type, message: type === 'user' ? { role: 'user', content } : { role: 'assistant', model: 'claude-haiku-4-5-20251001', id: 'msg_' + uuid.slice(0, 8), content }, uuid, timestamp: new Date(t += 1000).toISOString() }) + '\n'); parent = uuid; return uuid; };
line('user', [{ type: 'text', text: 'What is the deploy key?' }]);
const R1 = line('assistant', [{ type: 'text', text: 'Use **this** one: gh' + 'p_0123456789abcdefghijABCDEFGHIJ012345 and keep it quiet.' }]);
line('user', [{ type: 'text', text: 'And a summary?' }]);
const R2 = line('assistant', [{ type: 'text', text: '## Summary\n\nEverything is *fine*. Nothing secret in here.' }]);
const W = (n, c) => { const f = path.join(cwd, n); fs.writeFileSync(f, c); return f; };
W('notes.md', '# Release notes\n\n- one\n- two\n\n- [x] shipped\n- [ ] next\n\n```js\nconst x = 1;\n```\n');
W('app.py', 'def hello():\n    return "hi"\n');
W('data.csv', 'name,count,price\napple,3,1.25\npear,10,0.5\nfig,7,2.75\n');
W('pic.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
W('cube.stl', `solid cube\n${[[0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 0, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 1, 0, 0, 0, 1]].map((v) => `facet normal 0 0 1\nouter loop\n${[0, 3, 6].map((i) => `vertex ${v[i]} ${v[i + 1]} ${v[i + 2]}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid cube\n`);
{ // a one-page PDF
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	const s = 'BT /F1 18 Tf 40 100 Td (Shared PDF page) Tj ET'; objs[3] = `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
	let pdf = '%PDF-1.4\n'; const off = [];
	objs.forEach((o, i) => { off.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = pdf.length; pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
	W('doc.pdf', pdf);
}
W('.env', 'SECRET=1'); fs.mkdirSync(path.join(cwd, 'keys'), { recursive: true }); W('keys/server.pem', 'x');
fs.symlinkSync('/etc/passwd', path.join(cwd, 'passwd-link'));
fs.symlinkSync(path.join(cwd, '.env'), path.join(cwd, 'innocent.txt'));
execFileSync('mkfifo', [path.join(cwd, 'fifo.txt')]);
for (let i = 0; i < 40; i++) { const r = await fetch(`${BASE}/api/sessions/${SID}`, { headers: { origin: BASE } }); if (r.status === 200) break; await sleep(500); }

fs.writeFileSync(path.join(DD, 'data', 'probe.txt'), 'state');
try {
	// ---- the path rules (routes/share-items.mjs)
	const chk = (p) => call('POST', '/api/share-items/check', { session: SID, path: p });
	for (const [p, want, why] of [['/etc/passwd', 403, 'outside the roots'], ['../../../../etc/passwd', 403, 'traversal out of the chat folder'], ['passwd-link', 403, 'a symlink out of the roots'],
		['.env', 403, 'the deny list (always on for public links)'], ['innocent.txt', 403, 'a symlink to a denied file'], ['keys/server.pem', 403, 'a key file'],
		[path.join(DD, 'data', 'probe.txt'), 403, "build's own state"], ['win104:/etc/hosts', 400, 'another machine'], ['fifo.txt', 400, 'a FIFO'], ['nope.md', 404, 'missing'], ['', 400, 'empty']]) {
		const r = await chk(p); check(`refused: ${why} (${p || '""'})`, r.status === want, `${r.status} ${r.error || ''}`);
	}
	const okc = await chk('notes.md'); check('allowed: a Markdown file in the chat folder', okc.status === 200 && okc.view === 'markdown' && okc.checked && okc.findings.length === 0, JSON.stringify(okc).slice(0, 200));
	check('no link exists before create', (await call('GET', '/api/share-items')).links.length === 0);
	check('a reply that is not in the chat', (await call('POST', '/api/share-items/check', { session: SID, ref: `${randomUUID()}.0` })).status === 404);
	check('a reply needs its chat', (await call('POST', '/api/share-items/check', { ref: `${R1}.0` })).status === 400);

	// ---- make file links through the API (each kind), then look at them on the public page
	await call('PUT', '/api/share', { enabled: true });
	const links = {};
	for (const [n, confirm] of [['notes.md'], ['app.py'], ['data.csv'], ['pic.png', true], ['doc.pdf', true], ['cube.stl', true]]) { // a PDF needs the tick: only its page text can be checked
		const c = await chk(n); const l = await call('POST', '/api/share-items', { draft: c.draft, days: n === 'notes.md' ? 7 : 0, confirm: Boolean(confirm) });
		check(`link made: ${n} (${c.view})`, l.status === 200 && /\/s\/[0-9a-f]{32}$/.test(l.url || ''), `${l.status} ${l.error || ''}`); links[n] = l;
	}
	const unconf = await chk('pic.png'); check('a picture without confirm is refused (cannot be checked)', (await call('POST', '/api/share-items', { draft: unconf.draft })).status === 409);

	const b = await pw.chromium.launch({ executablePath: SHELL_EXE, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
	try {
		const v = await (await b.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
		const verrs = []; v.on('pageerror', (e) => verrs.push(e.message));
		const foreign = []; v.on('request', (r) => { if (!r.url().startsWith(SHARE) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) foreign.push(r.url()); });
		const open = async (n) => { await v.goto(SHARE + new URL(links[n].url).pathname); await v.waitForSelector('.sfile .sfbody > :not(.vmsg), .sfile .sfbody > .sf3d', { timeout: 15000 }).catch(() => {}); await sleep(600); };
		await open('notes.md');
		check('public: Markdown rendered (heading, list, task boxes, code)', await v.locator('.sfile h1', { hasText: 'Release notes' }).count() === 1 && await v.locator('.sfile li').count() === 4 && await v.locator('.sfile [data-task]').count() === 2 && await v.locator('.sfile [data-task="1"]').count() === 1 && await v.locator('.sfile input').count() === 0 && await v.locator('.sfile pre').count() >= 1);
		check('public: the page title is the item title', await v.title() === 'notes.md', await v.title());
		check('public: the header says Shared file and until when', /Shared file · until/.test(await v.locator('#sstate').innerText()));
		await v.screenshot({ path: `${OUT}/file-md.png` });
		await open('app.py'); check('public: code with colours', await v.locator('.sfile pre.hl').count() === 1 || await v.locator('.sfile pre').count() === 1);
		await open('data.csv');
		check('public: CSV as a table (header row, 3 rows, numbers right-aligned)', await v.locator('.sftable thead th', { hasText: 'price' }).count() === 1 && await v.locator('.sftable tbody tr').count() === 3 && await v.locator('.sftable td.num').count() >= 6);
		await v.fill('.sfq', 'pear'); await sleep(100); check('public: the CSV filter', await v.locator('.sftable tbody tr:not([hidden])').count() === 1);
		await v.screenshot({ path: `${OUT}/file-csv.png` });
		await open('pic.png'); check('public: a picture', await v.evaluate(() => document.querySelector('.sfimg img')?.complete && document.querySelector('.sfimg img').naturalWidth === 1));
		await open('doc.pdf');
		check('public: PDF as its page pictures', await v.waitForFunction(() => { const i = document.querySelector('.sfpage'); return i && i.complete && i.naturalWidth >= 1000; }, null, { timeout: 15000 }).then(() => true, () => false));
		await v.screenshot({ path: `${OUT}/file-pdf.png` });
		await open('cube.stl');
		check('public: an STL in the 3D viewer', await v.waitForSelector('.sf3d canvas', { timeout: 20000 }).then(() => true, () => false), await v.locator('.sf3d').innerText().catch(() => ''));
		await sleep(1200); await v.screenshot({ path: `${OUT}/file-stl.png` });
		check('public: a Download link (a new tab, attachment)', /\/raw\?dl=1$/.test(await v.locator('.sfdl').getAttribute('href') || ''));
		check('public: nothing loaded from anywhere but the share listener', foreign.length === 0, foreign.slice(0, 3).join(' '));
		check('public: no page errors', verrs.length === 0, verrs.join(' | '));

		// ---- a reply from its ⋯ menu, in build: the warning, confirm, the link, then the public page
		const app = await (await b.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
		const errs = []; app.on('pageerror', (e) => errs.push(e.message));
		await app.goto(`${BASE}/#/s/${SID}`);
		const rep = app.locator(`#log .prose[data-pin="${R1}:0"]`); await rep.waitFor({ timeout: 15000 }); await rep.hover(); await sleep(200);
		await rep.locator('.mmore').click(); await app.waitForSelector('#sheet .optc', { timeout: 5000 });
		await app.locator('#sheet .optc', { hasText: 'Share this reply publicly' }).click();
		await app.waitForSelector('#share-item-findings', { timeout: 10000 });
		check('build: the secret in the reply is listed, masked', /GitHub token/.test(await app.locator('#share-item-findings').innerText()) && !(await app.locator('#share-item-findings').innerText()).includes('0123456789abcdef'));
		check('build: Make public link is held until confirmed', await app.locator('#share-item-make').isDisabled());
		await sleep(500); await app.screenshot({ path: `${OUT}/reply-warning.png` });
		await app.click('#share-item-redact'); check('build: "Remove them" lets it through without the tick', !(await app.locator('#share-item-make').isDisabled()));
		await app.click('#sheet .segbtn[data-days="1"]');
		await app.fill('#share-item-title', 'Deploy note');
		await app.click('#share-item-make'); await app.waitForSelector('#share-item-url', { timeout: 10000 });
		const rurl = await app.inputValue('#share-item-url');
		check('build: the link is shown with Copy and Revoke', /\/s\/[0-9a-f]{32}$/.test(rurl) && await app.locator('#share-item-revoke').isVisible());
		await app.screenshot({ path: `${OUT}/reply-link.png` });
		await app.click('#share-item-copy'); await sleep(200); check('build: Copy copies it', await app.evaluate(() => navigator.clipboard.readText()).catch(() => '') === rurl);
		await v.goto(SHARE + new URL(rurl).pathname); await v.waitForSelector('#log .prose, #log .md, #log p', { timeout: 15000 }).catch(() => {}); await sleep(500);
		const body = await v.locator('#log').innerText();
		check('public: the reply alone, its secret redacted', /Use this one: \[redacted\] and keep it quiet/.test(body) && !/What is the deploy key|Summary/.test(body), body.slice(0, 200));
		check('public: titled as given; header says Shared reply', await v.title() === 'Deploy note' && /Shared reply · until/.test(await v.locator('#sstate').innerText()));
		await v.screenshot({ path: `${OUT}/reply-public.png` });
		// the chat sheet lists it; revoke from there
		await app.keyboard.press('Escape'); await sleep(200);
		await app.click('#titlebox'); await app.waitForSelector('#share-items-row', { timeout: 8000 });
		check('build: the chat sheet counts its shared replies and files', await app.waitForFunction(() => /^\d+ active$/.test(document.querySelector('#share-items-row .mstate')?.textContent || ''), null, { timeout: 8000 }).then(() => true, () => false), await app.locator('#share-items-row .mstate').innerText());
		await app.click('#share-items-row'); await app.waitForSelector('#share-items-chat .sirow', { timeout: 8000 });
		await app.screenshot({ path: `${OUT}/sheet-items.png` });
		await app.locator('#share-items-chat .sirow', { hasText: 'Deploy note' }).locator('.pill-btn', { hasText: 'Revoke' }).click(); await app.click('#confirm-ok'); await sleep(500);
		check('build: Revoke ends it at once', (await fetch(rurl.replace(/^https?:\/\/[^/]+/, SHARE) + '/data')).status === 404);
		check('build: no page errors', errs.length === 0, errs.join(' | '));
	} finally { await b.close(); }
	// ---- the audit has the links made, viewed and revoked
	const audit = fs.readFileSync(path.join(DD, 'data', 'share-audit.jsonl'), 'utf8');
	check('audit: made, viewed and revoked are logged; no content in it', /"ev":"create"/.test(audit) && /"ev":"view"/.test(audit) && /"ev":"revoked"/.test(audit) && !audit.includes('ghp_') && !audit.includes('Release notes'));
	// ---- the switch off closes every one
	await call('PUT', '/api/share', { enabled: false });
	check('switch off: every file link answers 404', (await Promise.all(Object.values(links).map((l) => fetch(l.url.replace(/^https?:\/\/[^/]+/, SHARE) + '/data').then((r) => r.status)))).every((s) => s === 404));
	for (const l of Object.values(links)) await call('DELETE', `/api/share-items/${l.token}`);
	check('revoked all: the list is empty', (await call('GET', '/api/share-items')).links.length === 0);
} finally { await call('PUT', '/api/share', { enabled: false }); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
}
