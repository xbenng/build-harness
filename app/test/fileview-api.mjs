// node test/fileview-api.mjs <instance dir> [base] — /api/file against a THROWAWAY instance (see CLAUDE.md "Testing";
// NOTE (2026-11-16): the deny list is off unless the instance runs with FILE_HIDE=1; the "hidden" checks below need that.
// the instance needs PROJECTS_DIR=<a folder holding this checkout> (the same value in this script's own environment) and
// SCRATCH_DIR=<instance dir>/scratch). Never point this at the live one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SCRATCH = path.join(path.resolve(process.argv[2] || ''), 'scratch'); const BASE = process.argv[3] || 'http://127.0.0.1:3995';
const ROOT = process.env.PROJECTS_DIR && fs.existsSync(process.env.PROJECTS_DIR) ? fs.realpathSync(process.env.PROJECTS_DIR) : ''; // the folder the instance was started with as PROJECTS_DIR
if (!process.argv[2] || !SCRATCH.startsWith('/tmp/') || !ROOT) { console.error('usage: PROJECTS_DIR=<the instance\'s PROJECTS_DIR, a folder holding this checkout> node test/fileview-api.mjs <instance dir under /tmp> [base]'); process.exit(2); }
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // this checkout, under the workspace
const HOME = os.homedir();
let failed = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const get = async (p, extra = {}, init) => { const u = new URL('/api/file', BASE); u.searchParams.set('path', p); for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v); const r = await fetch(u, init); const type = r.headers.get('content-type') || ''; const body = /json/.test(type) ? await r.json() : await r.text(); return { status: r.status, headers: r.headers, body }; };

const link = (name, target) => { const f = path.join(SCRATCH, name); try { fs.unlinkSync(f); } catch {} fs.symlinkSync(target, f); return f; };
link('repo', REPO); link('pw', '/etc/passwd'); link('root-alias', ROOT);
fs.mkdirSync(path.join(REPO, 'tmp-fv-test'), { recursive: true });
const T = path.join(REPO, 'tmp-fv-test');
fs.writeFileSync(path.join(T, 'page.html'), '<script>alert(1)</script><h1>hi</h1>');
fs.writeFileSync(path.join(T, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
fs.writeFileSync(path.join(T, '.env'), 'SECRET=1\n');
fs.writeFileSync(path.join(T, 'api_token.txt'), 'x\n');
fs.writeFileSync(path.join(T, 'bin.dat'), Buffer.from([1, 2, 0, 3, 4]));
fs.writeFileSync(path.join(T, 'big.txt'), 'x'.repeat((2 << 20) + 10));
fs.writeFileSync(path.join(T, 'note.md'), '# Title\n\nline 3\nline 4\n');
fs.writeFileSync(path.join(T, 'ten.bin'), Buffer.from('0123456789'));
fs.writeFileSync(path.join(T, 'a b.pdf'), '%PDF-1.4\n');
for (const f of ['doc.docx', 'deck.pptx', 'sheet.xlsx']) fs.copyFileSync(path.join(REPO, 'app/test/fixtures/office', f), path.join(T, f)); // office previews (lib/office.mjs)

try {
	const sid = (await (await fetch(BASE + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: SCRATCH }) })).json()).id;
	let r;
	r = await get(`${T}/note.md`);
	check('markdown file: text, kind, no line', r.status === 200 && r.body.kind === 'markdown' && r.body.text.startsWith('# Title') && r.body.line === 0 && r.body.realpath.startsWith(ROOT), JSON.stringify({ ...r.body, text: undefined }));
	r = await get(`${SCRATCH}/root-alias/${path.relative(ROOT, T)}/note.md:3-4`);
	check('a symlink path to the projects folder, :3-4 sets line/end', r.status === 200 && r.body.line === 3 && r.body.end === 4 && r.body.path.startsWith(`${SCRATCH}/root-alias/`), JSON.stringify({ ...r.body, text: undefined }));
	r = await get(`${T}/note.md#L2`);
	check('#L2 sets line', r.status === 200 && r.body.line === 2);
	r = await get('~/.claude/CLAUDE.md');
	check('~ expands to home', r.status === 200 && r.body.path === `${HOME}/.claude/CLAUDE.md`, String(r.status));
	r = await get('repo/tmp-fv-test/note.md:4', { session: sid });
	check('relative path resolved against the session folder', r.status === 200 && r.body.line === 4 && r.body.name === 'note.md', JSON.stringify({ ...r.body, text: undefined }));
	r = await get('repo/tmp-fv-test/note.md');
	check('relative path with no session is refused', r.status === 400, String(r.status));
	r = await get(path.join(REPO, 'app/lib'));
	check('directory lists, dirs first', r.status === 200 && r.body.kind === 'dir' && r.body.entries.some((e) => e.name === 'files.mjs') && r.body.entries.findIndex((e) => !e.dir) >= (r.body.entries.filter((e) => e.dir).length));
	r = await get(T);
	const names = r.body.entries?.map((e) => e.name) || [];
	check('listing hides .env and *token* files, shows the rest', r.status === 200 && !names.includes('.env') && !names.includes('api_token.txt') && names.includes('note.md'), names.join(','));
	r = await get(REPO);
	check('dot entries are shown in a listing (.git)', r.body.entries?.some((e) => e.name === '.git' || e.name === 'app'), '');
	for (const [name, p, extra] of [['~/.ssh/known_hosts', '~/.ssh/known_hosts'], ['~/.ssh (absent file)', '~/.ssh/nothing-here'], ['.env', `${T}/.env`], ['*token* file', `${T}/api_token.txt`], ['/etc/passwd', '/etc/passwd'], ['.. out of a root', `${SCRATCH}/root-alias/../../../../../etc/passwd`], ['.. via session', 'repo/../../../../../../../../etc/passwd', { session: sid }], ['symlink into /etc', 'pw', { session: sid }], ['live state dir', '~/.local/state/build/auth.json'], ['credentials', '~/.claude/.credentials.json'], ['work credentials', '~/.claude-work/.credentials.json'], ['an app token', '~/.config/some-app/token'], ['/var/tmp (/tmp is allowed since 2026-11-18)', '/var/tmp/x.md']]) {
		r = await get(p, extra || {});
		check(`403: ${name}`, r.status === 403, String(r.status));
	}
	r = await get(`${T}/missing.md`);
	check('missing file is 404', r.status === 404, String(r.status));
	r = await get(`${T}/big.txt`);
	check('over 2 MB: tooBig, no text', r.status === 200 && r.body.tooBig === true && r.body.text === undefined);
	r = await get(`${T}/bin.dat`);
	check('NUL bytes: binary, no text', r.status === 200 && r.body.kind === 'binary' && r.body.text === undefined);
	r = await get(`${T}/a b.pdf`);
	check('pdf: kind pdf', r.status === 200 && r.body.kind === 'pdf');
	r = await get(`${T}/page.html`, { raw: '1' });
	check('raw .html is text/plain with the sandbox CSP and nosniff', r.status === 200 && /^text\/plain/.test(r.headers.get('content-type')) && /^sandbox;/.test(r.headers.get('content-security-policy')) && r.headers.get('x-content-type-options') === 'nosniff' && /^inline; filename\*=UTF-8''page\.html$/.test(r.headers.get('content-disposition')), `${r.headers.get('content-type')} | ${r.headers.get('content-security-policy')}`);
	r = await get(`${T}/pic.svg`, { raw: '1' });
	check('raw .svg is image/svg+xml with the sandbox CSP', r.status === 200 && r.headers.get('content-type') === 'image/svg+xml' && /sandbox/.test(r.headers.get('content-security-policy')));
	r = await get(`${T}/a b.pdf`, { raw: '1' });
	check('raw pdf: application/pdf, inline, framable (no X-Frame-Options)', r.status === 200 && r.headers.get('content-type') === 'application/pdf' && !r.headers.get('x-frame-options') && /inline; filename\*=UTF-8''a%20b\.pdf/.test(r.headers.get('content-disposition')) && !/frame-ancestors 'none'/.test(r.headers.get('content-security-policy')));
	r = await get(`${T}/bin.dat`, { raw: '1' });
	check('raw unknown type: octet-stream attachment', r.headers.get('content-type') === 'application/octet-stream' && /^attachment/.test(r.headers.get('content-disposition')));
	r = await get(`${T}/.env`, { raw: '1' });
	check('403 also for raw .env', r.status === 403);
	r = await get(`${T}/ten.bin`, { raw: '1' }, { headers: { range: 'bytes=2-4' } });
	check('Range: 206 with the right bytes', r.status === 206 && r.body === '234' && r.headers.get('content-range') === 'bytes 2-4/10', `${r.status} ${r.headers.get('content-range')}`);
	r = await get(`${T}/ten.bin`, { raw: '1' }, { headers: { range: 'bytes=-3' } });
	check('Range: suffix', r.status === 206 && r.body === '789');
	r = await get(`${T}/ten.bin`, { raw: '1' }, { headers: { range: 'bytes=50-' } });
	check('Range: past the end is 416', r.status === 416);
	// office previews (Ben, 2026-12-02): needs soffice + bwrap on the box
	r = await get(`${T}/doc.docx`);
	check('docx: kind office, as pdf, 2 pages', r.status === 200 && r.body.kind === 'office' && r.body.as === 'pdf' && r.body.pages === 2, JSON.stringify(r.body));
	r = await get(`${T}/deck.pptx`);
	check('pptx: kind office, as pdf, 3 slides', r.status === 200 && r.body.kind === 'office' && r.body.as === 'pdf' && r.body.pages === 3, JSON.stringify(r.body));
	r = await fetch(new URL(`/api/file?path=${encodeURIComponent(`${T}/deck.pptx`)}&page=2&w=800`, BASE));
	check('pptx page 2 is a PNG', r.status === 200 && r.headers.get('content-type') === 'image/png' && (await r.arrayBuffer()).byteLength > 1000, String(r.status));
	r = await get(`${T}/deck.pptx`, { page: '9' });
	check('pptx page past the end is 404', r.status === 404, String(r.status));
	r = await get(`${T}/sheet.xlsx`);
	check('xlsx: kind office, as html', r.status === 200 && r.body.kind === 'office' && r.body.as === 'html', JSON.stringify(r.body));
	r = await get(`${T}/sheet.xlsx`, { render: '1' });
	check('xlsx render: html tables, no script, sandboxed with no scripts', r.status === 200 && /^text\/html/.test(r.headers.get('content-type')) && /Numbers/.test(r.body) && !/<script/i.test(r.body) && /^sandbox allow-popups/.test(r.headers.get('content-security-policy')) && !/allow-scripts|allow-same-origin/.test(r.headers.get('content-security-policy')) && r.headers.get('x-content-type-options') === 'nosniff', r.headers.get('content-security-policy'));
	const gz = await fetch(new URL(`/api/file?path=${encodeURIComponent(`${T}/sheet.xlsx`)}&render=1`, BASE), { headers: { 'accept-encoding': 'gzip' } });
	check('xlsx render is sent gzipped when asked', gz.status === 200 && gz.headers.get('content-encoding') === 'gzip' && /Numbers/.test(await gz.text()));
	r = await get(`${T}/doc.docx`, { render: '1' });
	check('render=1 on a docx is refused', r.status === 400, String(r.status));
	r = await get(`${T}/doc.docx`, { raw: '1' });
	check('raw docx: the file itself, as an attachment', r.status === 200 && r.headers.get('content-type') === 'application/octet-stream' && /^attachment/.test(r.headers.get('content-disposition')));
	fs.writeFileSync(path.join(T, 'huge.pptx'), Buffer.alloc((40 << 20) + 1));
	r = await get(`${T}/huge.pptx`);
	check('over 40 MB: an error in the answer, no conversion', r.status === 200 && r.body.kind === 'office' && /too big/.test(r.body.error || ''), JSON.stringify(r.body));
	r = await fetch(new URL('/api/file?path=' + encodeURIComponent(`${T}/note.md`), BASE), { headers: { origin: 'https://evil.example' } });
	check('a cross-site Origin is refused', r.status === 403);
} finally {
	fs.rmSync(T, { recursive: true, force: true });
}
console.log(failed ? `${failed} of ${n} FAILED` : `all ${n} ok`);
process.exit(failed ? 1 : 0);
