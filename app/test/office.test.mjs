// lib/office.mjs: Word/PowerPoint to PDF, spreadsheets to HTML through LibreOffice in bwrap (Ben, 2026-12-02). The real conversions
// run only where soffice and bwrap are installed (they are on the maintainer's server); the limits use a fake soffice and need neither.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createOffice, sheetPage, gridXml } from '../lib/office.mjs';
import { createOfficeWorker } from '../lib/office-worker.mjs';
import { officeConfig } from '../lib/config.mjs';

const FIX = path.join(import.meta.dirname, 'fixtures', 'office');
const has = (bin) => String(process.env.PATH || '').split(':').some((d) => d && existsSync(path.join(d, bin)));
const REAL = has('soffice') && has('bwrap');
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'office-test-'));
const cfg = (over = {}) => ({ ...officeConfig({ PATH: process.env.PATH }), ...over });
// a soffice that sleeps (or fails) instead of converting; unsandboxed, so no bwrap is needed. CHAT_SCOPE is not touched: the scope is fine either way.
async function fakeSoffice(dir, body) { const f = path.join(dir, 'fake-soffice'); await fs.writeFile(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; }

test('Word, PowerPoint and Excel convert in the sandbox, once per version of the file', { skip: !REAL && 'soffice or bwrap not installed' }, async () => {
	const d = await tmp();
	try {
		const runs = []; const counted = (cmd, args, opts) => { runs.push(cmd); return spawn(cmd, args, opts); };
		const o = createOffice({ dataDir: d, cfg: cfg(), spawn: counted });
		const one = async (name) => { const f = path.join(d, name); await fs.copyFile(path.join(FIX, name), f); return [f, await o.convert(f, await fs.stat(f))]; };
		const [[docF, doc], [, deck], [, sheet]] = await Promise.all([one('doc.docx'), one('deck.pptx'), one('sheet.xlsx')]); // asked at once: one runs at a time
		assert.equal(doc.as, 'pdf'); assert.equal(deck.as, 'pdf'); assert.equal(sheet.as, 'html');
		assert.match((await fs.readFile(doc.file)).subarray(0, 5).toString(), /^%PDF-/);
		assert.match((await fs.readFile(deck.file)).subarray(0, 5).toString(), /^%PDF-/);
		const html = await fs.readFile(sheet.file, 'utf8');
		assert.ok(!/<script/i.test(html), 'no script in the sheet page');
		assert.match(html, /Numbers/); assert.match(html, /Second/); // both sheets
		assert.match(html, /<img[^>]+src="data:image\/(png|gif|jpeg)/i, 'the chart picture is inlined');
		assert.ok(!/<img[^>]+src="(?!data:)/i.test(html), 'no picture left pointing at a file');
		assert.match(html, /<a target="_blank" rel="noopener noreferrer"\s+href="https:\/\/example\.com\/"/i, 'an outside link opens a new tab');
		assert.ok(existsSync(sheet.file + '.gz'), 'a gzipped copy for the route');
		assert.equal(runs.length, 3);
		// asked again: the cache, no run; a changed file: a new run
		assert.equal((await o.convert(docF, await fs.stat(docF))).file, doc.file); assert.equal(runs.length, 3);
		const later = new Date(Date.now() + 5000); await fs.utimes(docF, later, later);
		const again = await o.convert(docF, await fs.stat(docF));
		assert.notEqual(again.file, doc.file); assert.equal(runs.length, 4);
		assert.deepEqual((await fs.readdir(path.join(d, 'cache', 'office'))).filter((n) => n.startsWith('.work-')), [], 'work folders are removed');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test("a spreadsheet's flat XML for the sheet view: every sheet with its hidden flag, real places, trimmed, its own cache entry", { skip: !REAL && 'soffice or bwrap not installed' }, async () => {
	const d = await tmp();
	try {
		const o = createOffice({ dataDir: d, cfg: cfg() });
		const f = path.join(d, 'sheets.xlsx'); await fs.copyFile(path.join(FIX, 'sheets.xlsx'), f);
		const st = await fs.stat(f);
		const grid = await o.convert(f, st, 'fods'), html = await o.convert(f, st);
		assert.equal(grid.as, 'fods'); assert.equal(html.as, 'html'); assert.notEqual(grid.file, html.file);
		const x = await fs.readFile(grid.file, 'utf8');
		assert.match(x, /^<\?xml[^>]*><office:document\b/);
		assert.deepEqual([...x.matchAll(/<table:table table:name="([^"]*)"/g)].map((m) => m[1]), ['Summary', 'Hidden', 'Data', 'Secret', 'Offset', 'Last &amp; &lt;Quotes&gt;'], 'hidden sheets are in it, in order');
		assert.match(x, /table:display="false"/, 'with their hidden flag');
		assert.match(x, /table:visibility="collapse"/, 'hidden rows and columns are marked, not dropped');
		assert.match(x, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'cell text stays escaped');
		assert.ok(!/office:value="|calcext:value-type|>\n\s*</.test(x), 'values and indentation the page never reads are cut');
		assert.ok(existsSync(grid.file + '.gz'), 'a gzipped copy for the route');
		const page = await fs.readFile(html.file, 'utf8'); // the sheet view takes a sheet's pictures from its anchor here: table<N> counts hidden sheets
		assert.match(page, /<A NAME="table2"><h1>[^<]*<em>Data<\/em>/i); assert.match(page, /<A NAME="table4"><h1>[^<]*<em>Offset<\/em>/i); assert.ok(!/<em>Hidden<\/em>/.test(page));
		const x2 = await fs.readFile(path.join(d, 'cache', 'office', path.basename(grid.file)), 'utf8'); assert.equal(x2, x);
		const w = path.join(d, 'doc.docx'); await fs.copyFile(path.join(FIX, 'doc.docx'), w);
		assert.equal((await o.convert(w, await fs.stat(w), 'fods')).as, 'pdf', 'a Word file asked for a grid still gets its PDF');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('gridXml: chart documents and binary blobs go, the frame stays; values, indentation, page styles go; text stays', () => {
	const x = '<?xml version="1.0"?>\n<office:document>\n <office:master-styles><style:master-page/></office:master-styles>\n <office:body>\n  <table:table-cell office:value-type="float" office:value="3" calcext:value-type="float"><text:p>3 <text:span>a</text:span> b</text:p></table:table-cell>\n  <draw:frame><draw:object draw:x="1"><office:document><chart:chart/></office:document></draw:object><draw:image><office:binary-data>QUJD\nREVG</office:binary-data></draw:image></draw:frame>\n </office:body>\n</office:document>';
	const y = gridXml(x);
	assert.ok(!/master-page|chart:chart|QUJD|office:value=|calcext/.test(y), y);
	assert.match(y, /<draw:frame><draw:object\/><draw:image><\/draw:image><\/draw:frame>/);
	assert.match(y, /office:value-type="float"/);
	assert.match(y, /<text:p>3 <text:span>a<\/text:span> b<\/text:p>/, 'spaces inside a paragraph are kept');
	assert.ok(!/>\n/.test(y), 'no indentation left');
});

test('gridXml: the same row many times over (a tall merge) becomes one row with a repeat count; other rows stay', () => {
	const r = '<table:table-row table:style-name="ro1"><table:covered-table-cell/></table:table-row>', q = '<table:table-row table:style-name="ro2" table:number-rows-repeated="2"><table:table-cell><text:p>x</text:p></table:table-cell></table:table-row>';
	const y = gridXml(`<office:document><table:table>${r.repeat(5)}${q}${q}${r}<table:table-row table:style-name="ro1"><table:table-cell/></table:table-row></table:table></office:document>`);
	assert.equal(y, '<office:document><table:table><table:table-row table:number-rows-repeated="5" table:style-name="ro1"><table:covered-table-cell/></table:table-row><table:table-row table:number-rows-repeated="4" table:style-name="ro2"><table:table-cell><text:p>x</text:p></table:table-cell></table:table-row>' + r + '<table:table-row table:style-name="ro1"><table:table-cell/></table:table-row></table:table></office:document>');
});

test('limits: size cap, not an office file, turned off, missing LibreOffice', async () => {
	const d = await tmp();
	try {
		const f = path.join(d, 'a.docx'); await fs.writeFile(f, 'x'.repeat(2000));
		const st = await fs.stat(f);
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ maxBytes: 1000 }) }).convert(f, st), (e) => e.status === 413 && /too big/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg() }).convert(path.join(d, 'a.txt'), st), (e) => e.status === 415);
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ off: true }) }).convert(f, st), (e) => e.status === 415 && /off/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ soffice: 'no-such-soffice-here' }) }).convert(f, st), (e) => e.status === 415 && /not installed/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ bwrap: 'no-such-bwrap-here', soffice: await fakeSoffice(d, 'exit 0') }) }).convert(f, st), (e) => e.status === 415 && /bwrap/.test(e.message));
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('a conversion that runs too long is killed, and a failure is not retried for that version', async () => {
	const d = await tmp();
	try {
		const f = path.join(d, 'slow.pptx'); await fs.writeFile(f, 'x');
		const t0 = Date.now();
		const slow = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, timeoutMs: 1000, soffice: await fakeSoffice(d, 'sleep 30') }) });
		await assert.rejects(slow.convert(f, await fs.stat(f)), (e) => e.status === 504);
		assert.ok(Date.now() - t0 < 10_000, `killed in time (${Date.now() - t0} ms)`);
		let runs = 0; const counted = (cmd, args, opts) => { runs++; return spawn(cmd, args, opts); };
		const bad = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, 'echo broken file >&2; exit 3') }), spawn: counted });
		await assert.rejects(bad.convert(f, await fs.stat(f)), (e) => e.status === 500 && /broken file/.test(e.message));
		await assert.rejects(bad.convert(f, await fs.stat(f)), (e) => e.status === 500);
		assert.equal(runs, 1, 'the second ask got the remembered failure');
		const none = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, 'exit 0') }) }); // ran, made nothing
		await assert.rejects(none.convert(f, await fs.stat(f)), (e) => e.status === 500 && /no usable output/.test(e.message));
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('sheetPage: inlines only pictures in its own folder, links out open a new tab, anchors stay', async () => {
	const d = await tmp();
	try {
		await fs.writeFile(path.join(d, 'c.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const html = await sheetPage('<html><head><title></title></head><body><a href="#table1">Sheet 2</a> <a href="https://x.test/">out</a> <img src="c.png"> <img src="../etc/x.png"> <img src="/etc/y.png"></body></html>', d);
		assert.match(html, /<a href="#table1">/);
		assert.match(html, /<a target="_blank" rel="noopener noreferrer" href="https:\/\/x\.test\/">/);
		assert.match(html, /<img src="data:image\/png;base64,/);
		assert.match(html, /<img src="\.\.\/etc\/x\.png">/); assert.match(html, /<img src="\/etc\/y\.png">/); // left alone (and the CSP allows only data: pictures)
		assert.match(html, /<meta name="viewport"[^>]*><style>[^<]*<\/style><\/head>/);
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

// the fake converter's --outdir argument
const OUTDIR = 'while [ $# -gt 0 ]; do [ "$1" = --outdir ] && out=$2; shift; done';

test('what the converter leaves is untrusted: a planted symlink is neither read nor written through', async () => {
	const d = await tmp();
	try {
		const secret = path.join(d, 'secret.txt'); await fs.writeFile(secret, 'keep me\n');
		for (const [name, as] of [['s.xlsx', 'html'], ['s.docx', 'pdf']]) {
			const f = path.join(d, name); await fs.writeFile(f, 'x');
			const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, `${OUTDIR}\nln -s '${secret}' "$out/input.${as}"`) }) });
			await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 500 && /no usable output/.test(e.message), name);
		}
		assert.equal(await fs.readFile(secret, 'utf8'), 'keep me\n', 'the target was not written');
		// a hard link to a file outside, or a picture that is a symlink, is not taken either
		const f = path.join(d, 'h.xlsx'); await fs.writeFile(f, 'x');
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, `${OUTDIR}\nln '${secret}' "$out/input.html"`) }) });
		await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 500);
		const out = await tmp(); await fs.symlink(secret, path.join(out, 'pic.png'));
		assert.match(await sheetPage('<img src="pic.png">', out), /<img src="pic\.png">/, 'a symlinked picture is not inlined');
		await fs.rm(out, { recursive: true, force: true });
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('unsandboxed, the timeout kills the whole process group (soffice forks soffice.bin)', async () => {
	const d = await tmp();
	try {
		const pidFile = path.join(d, 'child.pid'), f = path.join(d, 'g.pptx'); await fs.writeFile(f, 'x');
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, timeoutMs: 800, soffice: await fakeSoffice(d, `sleep 30 & echo $! > '${pidFile}'; wait`) }) });
		await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 504);
		const pid = Number(await fs.readFile(pidFile, 'utf8'));
		let alive = true; for (let i = 0; i < 40 && alive; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; } }
		assert.equal(alive, false, 'the forked child is gone too');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('one conversion at a time, even with three waiting; a file that changed while waiting is skipped, not remembered', async () => {
	const d = await tmp();
	try {
		const log = path.join(d, 'log');
		const soffice = await fakeSoffice(d, `${OUTDIR}\necho start >> '${log}'; sleep 0.3; echo end >> '${log}'; printf '%%PDF-1.4 x' > "$out/input.pdf"`);
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice }) });
		const files = await Promise.all(['a', 'b', 'c', 'e'].map(async (n) => { const f = path.join(d, `${n}.docx`); await fs.writeFile(f, n); return f; }));
		const stats = await Promise.all(files.map((f) => fs.stat(f))); // all looked up first: asked in parallel, the last file could get in line first, and be done before it changes
		const asks = files.map((f, i) => o.convert(f, stats[i]).then(() => 'ok', (e) => e.status));
		await new Promise((r) => setTimeout(r, 100));
		await fs.writeFile(files[3], 'changed!'); // still in line when this lands
		const got = await Promise.all(asks);
		assert.deepEqual(got, ['ok', 'ok', 'ok', 409]);
		assert.equal((await fs.readFile(log, 'utf8')).trim(), 'start\nend\nstart\nend\nstart\nend', 'never two at once');
		assert.deepEqual(await o.convert(files[3], await fs.stat(files[3])).then((r) => r.as), 'pdf', 'the new version converts');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

// the converter as a service (Docker): lib/office-worker.mjs behind a unix socket, lib/office-remote.mjs on this side
async function service(d, soffice, over = {}) {
	const dir = path.join(d, 'worker'), socket = path.join(d, 'office.sock'), seen = { after: 0 }; await fs.mkdir(dir);
	const srv = createOfficeWorker({ dir, giveUpMs: 300, cfg: cfg({ soffice }), after: async () => { seen.after++; await seen.sweep?.(); }, idle: () => { seen.idle = true; } });
	await new Promise((r) => srv.listen(socket, r));
	return { socket, seen, dir, office: createOffice({ dataDir: d, cfg: cfg({ socket, ...over }) }), stop: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
const FAKE_ARGS = 'while [ "$1" != "--outdir" ]; do shift; done; out=$2; in=$3';

test('the converter service: the file goes over the socket and comes back converted, cached, with nothing left behind', async () => {
	const d = await tmp(); let s;
	try {
		s = await service(d, await fakeSoffice(d, `${FAKE_ARGS}; { printf '%%PDF-'; cat "$in"; } > "$out/input.pdf"`));
		const big = 'word '.repeat(200_000), f = path.join(d, 'a.docx'); await fs.writeFile(f, big);
		const r = await s.office.convert(f, await fs.stat(f));
		assert.equal(r.as, 'pdf'); assert.equal(await fs.readFile(r.file, 'utf8'), '%PDF-' + big);
		await s.office.convert(f, await fs.stat(f)); assert.equal(s.seen.after, 1, 'the second ask came from the cache'); assert.deepEqual(await fs.readdir(s.dir), []); assert.equal(s.seen.idle, true);
		assert.deepEqual((await fs.readdir(path.join(d, 'cache', 'office'))).filter((n) => n.startsWith('.')), []);
	} finally { await s?.stop(); await fs.rm(d, { recursive: true, force: true }); }
});

test('the converter service: its failures read as they do here, and one that is not there says how it is turned off', async () => {
	const d = await tmp(); let s;
	try {
		s = await service(d, await fakeSoffice(d, `${FAKE_ARGS}; case $(cat "$in") in slow) sleep 30;; bad) echo broken file >&2; exit 3;; *) echo nonsense > "$out/input.pdf";; esac`), { timeoutMs: 1000 });
		const one = async (name, text) => { const f = path.join(d, name); await fs.writeFile(f, text); return s.office.convert(f, await fs.stat(f)); };
		await assert.rejects(one('slow.docx', 'slow'), (e) => e.status === 504 && e.transient === true && /longer than/.test(e.message));
		await assert.rejects(one('bad.docx', 'bad'), (e) => e.status === 500 && /broken file/.test(e.message));
		await assert.rejects(one('odd.docx', 'odd'), (e) => e.status === 500 && /no usable output/.test(e.message));
		await s.stop();
		await assert.rejects(one('late.docx', 'late'), (e) => e.status === 415 && /OFFICE_ON=0/.test(e.message), 'a socket nobody answers on any more');
		const f = path.join(d, 'late.docx');
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ socket: path.join(d, 'none.sock') }) }).convert(f, await fs.stat(f)), (e) => e.status === 415 && /OFFICE_ON=0/.test(e.message));
	} finally { await s?.stop().catch(() => {}); await fs.rm(d, { recursive: true, force: true }); }
});

test('a converter service that was taken over is not believed: wrong kind, too much, cut short, odd status', async () => {
	const d = await tmp(), socket = path.join(d, 'x.sock'); let reply; const srv = http.createServer((req, res) => { req.resume(); reply(res); }); await new Promise((r) => srv.listen(socket, r));
	try {
		const office = createOffice({ dataDir: d, cfg: cfg({ socket }) }); let n = 0;
		const ask = async (ext, want, fn) => { reply = fn; const f = path.join(d, `f${n++}.${ext}`); await fs.writeFile(f, 'x'); return office.convert(f, await fs.stat(f), want); };
		await assert.rejects(ask('docx', undefined, (r) => r.end('<html>')), (e) => e.status === 500 && /no usable output/.test(e.message));
		await assert.rejects(ask('xlsx', 'fods', (r) => r.end('<html>')), (e) => e.status === 500);
		await assert.rejects(ask('xlsx', 'fods', (r) => { const b = Buffer.alloc(1 << 20, 32); let i = 0; const go = () => { while (i++ < 40) if (!r.write(b)) return r.once('drain', go); r.end(); }; r.on('error', () => {}); go(); }), (e) => e.status === 413);
		await assert.rejects(ask('docx', undefined, (r) => { r.writeHead(200, { 'content-length': 100 }); r.write('%PDF-'); setTimeout(() => r.destroy(), 20); }), (e) => e.status === 500 && e.transient);
		await assert.rejects(ask('docx', undefined, (r) => { r.writeHead(302); r.end('{"error":{"a":1},"status":200}'); }), (e) => e.status === 500 && typeof e.message === 'string' && /could not convert/.test(e.message));
		for (const end of [true, false]) { // an answer Node does not hand over as one: it must still settle, or no other file is ever converted
			srv.removeAllListeners('request'); srv.on('request', (req) => { req.socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n'); if (end) req.socket.end(); });
			await assert.rejects(ask('docx', undefined, null), (e) => e.status === 500 && e.transient);
		}
		assert.deepEqual((await fs.readdir(path.join(d, 'cache', 'office'))).filter((x) => !x.startsWith('.')), [], 'nothing of it reached the cache');
	} finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); await fs.rm(d, { recursive: true, force: true }); }
});

test('the converter service: a process that outlives its file is ended and does not hold up the next one', async () => {
	const d = await tmp(); let s;
	try {
		const pid = path.join(d, 'pid');
		s = await service(d, await fakeSoffice(d, `${FAKE_ARGS}; if [ "$(cat "$in")" = stay ]; then setsid sh -c 'echo $$ > "$0"; exec sleep 60' '${pid}' & sleep 0.2; exit 0; fi; printf '%%PDF-' > "$out/input.pdf"`), { timeoutMs: 1000 });
		s.seen.sweep = async () => { const n = Number(await fs.readFile(pid, 'utf8').catch(() => 0)); if (n > 1) { try { process.kill(n, 'SIGKILL'); } catch {} } };
		const a = path.join(d, 'a.docx'), b = path.join(d, 'b.docx'); await fs.writeFile(a, 'stay'); await fs.writeFile(b, 'fine');
		const first = s.office.convert(a, await fs.stat(a)), second = s.office.convert(b, await fs.stat(b));
		await assert.rejects(first, (e) => e.status === 504 && /longer than/.test(e.message));
		assert.equal((await second).as, 'pdf');
	} finally { await s?.seen.sweep?.(); await s?.stop(); await fs.rm(d, { recursive: true, force: true }); }
});

test('the converter service: its socket is not followed through a link, and one that is starting over is waited for', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
	const d = await tmp(), other = path.join(d, 'other.sock'), link = path.join(d, 'link.sock'); let got = 0, s;
	const srv = http.createServer((_q, r) => { got++; r.end('%PDF-'); }); await new Promise((r) => srv.listen(other, r));
	try {
		await fs.symlink(other, link);
		const f = path.join(d, 'a.docx'); await fs.writeFile(f, 'x');
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ socket: link }) }).convert(f, await fs.stat(f)), (e) => e.status === 415 && /not running/.test(e.message));
		assert.equal(got, 0, 'the file was not handed to what the link names');
		// a process that held the socket is killed (its socket stays behind, refusing), and the service comes up again on the same name
		const sock = path.join(d, 'office.sock'), was = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
		await new Promise((r) => was.stdout.once('data', r)); was.kill('SIGKILL'); await new Promise((r) => was.once('exit', r)); assert.ok(existsSync(sock));
		await fs.writeFile(f, 'x'.repeat(3 << 20));
		const late = createOffice({ dataDir: d, cfg: cfg({ socket: sock }) }).convert(f, await fs.stat(f));
		await new Promise((r) => setTimeout(r, 1300)); await fs.rm(sock); s = await service(d, await fakeSoffice(d, `${FAKE_ARGS}; { printf '%%PDF-'; cat "$in"; } > "$out/input.pdf"`));
		assert.equal((await fs.stat((await late).file)).size, 5 + (3 << 20));
	} finally { await s?.stop(); srv.closeAllConnections(); await new Promise((r) => srv.close(r)); await fs.rm(d, { recursive: true, force: true }); }
});

test('the office service in compose.yaml stays shut in: no network, no mounts but its socket, no settings', async () => {
	const y = await fs.readFile(path.join(import.meta.dirname, '../../compose.yaml'), 'utf8');
	const sv = /\n  office:\n([\s\S]*?)\n(?=\n|  \S)/.exec(y)[1];
	for (const want of ['init: false', 'network_mode: none', 'read_only: true', 'cap_drop: ["ALL"]', 'no-new-privileges:true']) assert.ok(sv.includes(want), want);
	assert.ok(!/env_file|environment|ports:|networks:|privileged|docker\.sock/.test(sv), sv);
	assert.deepEqual([.../\n    volumes:\n((?:      .*\n?)*)/.exec(sv)[1].matchAll(/- (\S+)/g)].map((m) => m[1]), ['office-socket:/run/office']);
});
