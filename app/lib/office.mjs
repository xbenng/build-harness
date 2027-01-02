/* Office previews (Ben, 2026-12-02: "add microsoft word, excel, ppt preview"). LibreOffice converts the file once per version
   (path + size + mtime) into DATA/cache/office/: Word and PowerPoint (and .doc/.ppt/.odt/.odp) to a PDF, which routes/files.mjs
   then shows like any PDF (pdftoppm page pictures, so it zooms and works on iOS); spreadsheets (.xlsx/.xls/.ods) to one HTML page of
   tables, its chart pictures inlined as data: URLs, served in a sandbox with no script (FV.OFFICE_HTML_CSP).
   For the viewer's sheet view a spreadsheet is also converted to LibreOffice's flat XML (convert(…, 'fods'), gridXml below).
   A converter only ever reads a file Ben may already open in the viewer, but the file itself is untrusted, so soffice runs:
   - inside bwrap: no network, its own pid/ipc/uts namespaces, /usr read-only, the one input file bound read-only, an empty
     profile and an output folder as the only writable places, no capabilities, a clean environment;
   - under prlimit: no file over 256 MB (a bomb cannot fill DATA_DIR's disk), 4 GB of address space, 1024 open files;
   - in its own systemd scope (lib/scope.mjs) with MemoryMax and no swap, so a hostile or huge file cannot push build.service
     over its own memory cap, and RuntimeMaxSec as a second clock;
   - one at a time, in a process group of its own that is SIGKILLed after cfg.timeoutMs (soffice is a script that forks
     soffice.bin, so killing the one pid is not enough without bwrap's pid namespace); files over cfg.maxBytes are refused.
   What the sandbox leaves behind is read as untrusted too (review, 2026-12-02): the output must be a regular file with one link,
   opened with O_NOFOLLOW, and the server never writes through a name the converter could have made (a planted symlink
   input.html -> ~/.bashrc would otherwise have been overwritten with the sheet page).
   In Docker there is no bwrap: cfg.socket names the converter service (lib/office-worker.mjs), which does all of the above in a container of
   its own; the file goes to it and the finished one comes back (lib/office-remote.mjs), capped and checked here again.
   A failure is remembered for that version of the file for a while (10 min; 1 min for a timeout), so a broken file is not retried on
   every poll; a file that changed while it waited in line is not converted at all (the next poll asks for the new version). */
import { promises as fs, constants as FS } from 'node:fs';
import { spawn as spawnProc } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { scopeArgv } from './scope.mjs';
import { officeConfig } from './config.mjs';
import { OFFICE, extOf, inlineHtml } from './files.mjs';
import { convertRemote } from './office-remote.mjs';

const VERSION = 1; // bump to re-convert everything (a change to the output's shape)
const KEEP = 300, KEEP_BYTES = 1 << 30; // the cache folder keeps the most recently used files, at most this many and this many bytes
const HTML_MAX = 25 << 20; // a spreadsheet whose HTML is bigger is "too big to preview"
const GRID_RAW_MAX = 48 << 20, GRID_MAX = 24 << 20; // its flat XML as LibreOffice writes it, and after gridXml() (what the page parses): bigger = no sheet view (the page shows the HTML)
const PAGE_MAX = 64 << 20, PDF_MAX = 128 << 20; // from the converter service (held in memory): a spreadsheet's finished page with its pictures inlined, a PDF
const FILE_MAX = 256 << 20; // RLIMIT_FSIZE for the converter
const FAIL_MS = 10 * 60_000, FAIL_TIMEOUT_MS = 60_000; // how long a failure is remembered
const LIMITS = [`--fsize=${FILE_MAX}`, `--as=${4 * 1024 ** 3}`, '--nofile=1024'];

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

async function onPath(name, dirs) {
	if (name.includes('/')) return fs.access(name).then(() => true, () => false);
	for (const d of String(dirs).split(':')) if (d && (await fs.access(path.join(d, name)).then(() => true, () => false))) return true;
	return false;
}
// the converter's output: a regular file with one link, read without following a symlink; null when it is anything else
async function readOwn(file, max) {
	const st = await fs.lstat(file).catch(() => null);
	if (!st?.isFile() || st.nlink !== 1 || st.size > max) return null;
	// O_NONBLOCK: a FIFO swapped in after the lstat cannot hold a thread (fh.stat() below refuses it)
	const fh = await fs.open(file, FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK).catch(() => null);
	if (!fh) return null;
	try { const s = await fh.stat(); return s.isFile() && s.size <= max ? await fh.readFile() : null; } finally { await fh.close(); }
}

/* The page shown for a converted spreadsheet: LibreOffice's HTML with its pictures inlined (only regular files in the output
   folder), links to other places opening a new tab (the frame has no script and no top navigation), and a style that keeps the
   cells readable at phone width on a white page whatever the app's theme. */
export async function sheetPage(html, outDir) {
	const read = async (rel, left) => (rel.includes('/') || rel.startsWith('.') ? null : readOwn(path.join(outDir, rel), left));
	html = await inlineHtml(html, read);
	html = html.replace(/<a\b(?![^>]*\starget\s*=)([^>]*\shref\s*=(?!\s*["']?#)[^>]*)>/gi, '<a target="_blank" rel="noopener noreferrer"$1>');
	const style = '<meta name="viewport" content="width=device-width, initial-scale=1"><style>html{background:#fff;color:#000}body{margin:10px;-webkit-text-size-adjust:100%}'
		+ 'body,div,table,thead,tbody,tfoot,tr,th,td,p{font-family:system-ui,-apple-system,"Segoe UI",Carlito,Calibri,sans-serif;font-size:13px}'
		+ 'table{border-collapse:collapse;margin-bottom:24px}td,th{border:1px solid #e2e2e2;padding:2px 5px}h1{font-size:17px;margin:18px 0 8px}hr{border:0;border-top:1px solid #ddd}</style>';
	return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${style}</head>`) : style + html;
}

/* The sheet view's data (js/sheet-view.js, 2026-12-23): LibreOffice's flat XML spreadsheet (.fods) keeps what its HTML loses: every
   sheet with its hidden flag, each row's and column's real place (hidden rows and columns, a sheet whose cells start at C4), merged
   cells, widths, heights and cell styles. What the page never reads is cut out so a phone parses less: embedded chart documents
   (an empty <draw:object/> stays, so the page knows a sheet has a chart and takes its picture from the HTML), binary blobs (chart
   replacements are StarView metafiles no browser draws), page headers and footers, scripts. */
export function gridXml(xml) {
	return xml
		.replace(/<draw:object\b[^>]*?(?:\/>|>[\s\S]*?<\/draw:object>)/g, '<draw:object/>')
		.replace(/<office:binary-data>[\s\S]*?<\/office:binary-data>/g, '')
		.replace(/<office:(master-styles|scripts|settings)\b[^>]*?(?:\/>|>[\s\S]*?<\/office:\1>)/g, '')
		.replace(/ (?:calcext:value-type|office:(?:value|date-value|time-value|boolean-value|string-value|currency))="[^"]*"/g, '') // the shown text is in <text:p>; office:value-type stays (it aligns numbers)
		.replace(/>\n[ \t\n]*</g, '><') // LibreOffice's indentation (never inside a paragraph, where it writes no line breaks)
		.replace(ROW_RUN, foldRows);
}
/* Rows that are the same, next to each other, become one row with table:number-rows-repeated (LibreOffice does that for empty rows,
   but writes a row per row under a merged cell: F2:F100000 was 100,000 rows, 22 MB). Runs of a row seen 2+ times in a row only. */
const ROW_RUN = /(<table:table-row\b[^>]*>(?:(?!<table:table-row\b)[\s\S])*?<\/table:table-row>)\1+/g;
function foldRows(run, row) {
	const n0 = Number(/^<table:table-row\b[^>]*\stable:number-rows-repeated="(\d+)"/.exec(row)?.[1] || 1);
	const n = (run.length / row.length) * n0;
	const head = row.replace(/^(<table:table-row\b[^>]*?)\s+table:number-rows-repeated="\d+"/, '$1');
	return head.replace(/^<table:table-row\b/, `<table:table-row table:number-rows-repeated="${n}"`);
}

export function createOffice({ dataDir, cfg = officeConfig(), spawn = spawnProc } = {}) {
	const dir = path.join(dataDir, 'cache', 'office');
	const inflight = new Map(), failed = new Map(); // failed: key -> { err, until }
	let busy = false; const queue = [];
	// one at a time: a finished run hands the slot straight to the next in line (busy stays true), so no third caller slips in between
	const slot = async (fn) => {
		if (busy) await new Promise((r) => queue.push(r)); else busy = true;
		try { return await fn(); } finally { const next = queue.shift(); if (next) next(); else busy = false; }
	};
	let tools = null, toolsAt = 0; // '' when soffice (and bwrap) are there, else why not; a miss is looked for again after a minute
	const toolsMissing = async () => {
		if (tools === '' || (tools != null && Date.now() - toolsAt < 60_000)) return tools;
		toolsAt = Date.now();
		if (cfg.socket) return (tools = ''); // the service says so itself when it is not there (lib/office-remote.mjs)
		tools = !(await onPath(cfg.soffice, cfg.path)) ? 'LibreOffice is not installed on this machine' : cfg.sandbox && !(await onPath(cfg.bwrap, cfg.path)) ? 'bwrap (the sandbox) is not installed on this machine' : !(await onPath('prlimit', cfg.path)) ? 'prlimit (util-linux) is not installed on this machine' : '';
		return tools;
	};
	const keyOf = (real, st, as) => createHash('sha1').update(`${VERSION}\0${as}\0${real}\0${st.size}\0${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 24);

	// sandboxed: the real file is bound read-only at /tmp/in/input.<ext> (the name picks LibreOffice's import filter); unsandboxed: a symlink of that name
	function argv(work, real, inName, as) {
		const at = cfg.sandbox ? { prof: '/tmp/prof', out: '/tmp/out', in: '/tmp/in' } : { prof: `${work}/prof`, out: `${work}/out`, in: `${work}/in` };
		const soffice = [cfg.soffice, `-env:UserInstallation=${pathToFileURL(at.prof).href}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--convert-to', as, '--outdir', at.out, `${at.in}/${inName}`];
		if (!cfg.sandbox) return ['prlimit', [...LIMITS, '--', ...soffice]];
		return [cfg.bwrap, [
			'--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/bin', '/sbin',
			'--ro-bind-try', '/etc/fonts', '/etc/fonts', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--ro-bind-try', '/var/cache/fontconfig', '/var/cache/fontconfig',
			'--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
			'--ro-bind', real, `/tmp/in/${inName}`, '--bind', `${work}/out`, '/tmp/out', '--bind', `${work}/prof`, '/tmp/prof',
			'--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
			'--clearenv', '--setenv', 'HOME', '/tmp/prof', '--setenv', 'PATH', '/usr/bin', '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'TMPDIR', '/tmp',
			'prlimit', ...LIMITS, '--', ...soffice,
		]];
	}
	// spawned in a process group of its own (detached), so the timeout kills soffice.bin too, not only the script that started it
	const run = (cmd, args, env) => new Promise((resolve, reject) => {
		let err = '', timedOut = false, done = false;
		const p = spawn(cmd, args, { env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
		const killAll = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } };
		const timer = setTimeout(() => { timedOut = true; killAll(); }, cfg.timeoutMs);
		p.stderr?.on('data', (b) => { if (err.length < 8192) err += b; });
		const end = (e) => {
			if (done) return; done = true; clearTimeout(timer);
			if (timedOut) return reject(fail(504, `LibreOffice took longer than ${cfg.timeoutMs >= 1000 ? Math.round(cfg.timeoutMs / 1000) + ' s' : cfg.timeoutMs + ' ms'}`, { transient: true }));
			if (!e) return resolve();
			if (e.signal === 'SIGKILL') return reject(fail(500, 'LibreOffice was stopped (out of memory?)', { transient: true }));
			const last = String(err).trim().split('\n').pop()?.slice(0, 200);
			reject(fail(500, `LibreOffice could not convert it${last ? ': ' + last : ''}`, { transient: e.spawn }));
		};
		p.on('error', (e) => { killAll(); end({ spawn: true, message: e.message }); });
		p.on('close', (code, signal) => { killAll(); end(code === 0 ? null : { code, signal }); }); // and anything the run left in its group
	});

	async function convertNow(real, st0, as, out) {
		const st = await fs.stat(real).catch(() => null); // waited in line: a newer version may be wanted now
		if (!st || st.size !== st0.size || Math.floor(st.mtimeMs) !== Math.floor(st0.mtimeMs)) throw fail(409, 'the file changed; asking again shows the new version', { transient: true, quiet: true });
		await fs.mkdir(dir, { recursive: true });
		const work = await fs.mkdtemp(path.join(dir, '.work-'));
		try {
			if (cfg.socket) await keep(await convertRemote({ socket: cfg.socket, file: real, ext: extOf(real), as, timeoutMs: cfg.timeoutMs, max: as === 'html' ? PAGE_MAX : as === 'fods' ? GRID_MAX : PDF_MAX }), as, out, work);
			else await convertHere(real, as, out, work);
		} finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}); }
		prune().catch(() => {});
	}
	async function convertHere(real, as, out, work) {
		await Promise.all(['in', 'out', 'prof'].map((d) => fs.mkdir(path.join(work, d))));
		const inName = `input.${extOf(real)}`;
		if (!cfg.sandbox) await fs.symlink(real, path.join(work, 'in', inName));
		const [cmd, args] = argv(work, real, inName, as);
		const env = { PATH: cfg.path, LANG: 'C.UTF-8', HOME: path.join(work, 'prof') };
		const timeoutS = Math.ceil(cfg.timeoutMs / 1000) + 5;
		const sc = scopeArgv('convert', cmd, args, env, { prefix: 'build-office', props: [`MemoryMax=${cfg.memoryMax}`, 'MemorySwapMax=0', 'TasksMax=256', 'CPUQuota=200%', `RuntimeMaxSec=${timeoutS}`] });
		await (sc ? run(sc.command, sc.args, sc.env) : run(cmd, args, env));
		// never trust what the converter left: a regular file, read without following links, written anew under a name it never saw
		const made = path.join(work, 'out', `input.${as}`);
		const max = as === 'html' ? HTML_MAX : as === 'fods' ? GRID_RAW_MAX : FILE_MAX;
		const data = await readOwn(made, max);
		if (!data?.length) {
			const big = as !== 'pdf' && (await fs.lstat(made).catch(() => null))?.size > max;
			throw fail(big ? 413 : 500, big ? 'this spreadsheet is too big to preview' : 'LibreOffice made no usable output for this file');
		}
		const body = as === 'html' ? Buffer.from(await sheetPage(data.toString('utf8'), path.join(work, 'out'))) : as === 'fods' ? Buffer.from(gridXml(data.toString('utf8'))) : data;
		await keep(body, as, out, work);
	}
	// the finished file, checked and put in the cache under its own name
	async function keep(body, as, out, work) {
		if (!body.length) throw fail(500, 'LibreOffice made no usable output for this file');
		if (as === 'pdf' && body.subarray(0, 5).toString() !== '%PDF-') throw fail(500, 'LibreOffice made no usable output for this file');
		if (as === 'fods' && !/^\s*<\?xml[^>]*>\s*<office:document\b/.test(body.subarray(0, 4096).toString())) throw fail(500, 'LibreOffice made no usable output for this file');
		if (as === 'fods' && body.length > GRID_MAX) throw fail(413, 'this spreadsheet is too big for the sheet view');
		const part = path.join(dir, `.part-${path.basename(work)}-${path.basename(out)}`);
		await fs.writeFile(part, body, { flag: 'wx' });
		if (as !== 'pdf') { await fs.writeFile(part + '.gz', await promisify(gzip)(body, { level: 6 }), { flag: 'wx' }); await fs.rename(part + '.gz', out + '.gz'); } // compressed once here, off the event loop; the route sends it as is
		await fs.rename(part, out);
	}
	let pruning = false;
	// the most recently used KEEP files within KEEP_BYTES stay; work and part files older than a conversion can take are gone (a restart mid-run leaves them)
	async function prune() {
		if (pruning) return; pruning = true;
		try {
			const names = await fs.readdir(dir).catch(() => []);
			const stale = Date.now() - cfg.timeoutMs - 120_000;
			const files = [];
			for (const n of names) {
				const st = await fs.lstat(path.join(dir, n)).catch(() => null); if (!st) continue;
				if (/^\.(work|part)-/.test(n)) { if (st.mtimeMs < stale) await fs.rm(path.join(dir, n), { recursive: true, force: true }); continue; }
				if (/^[0-9a-f]{24}\.(pdf|html|fods)$/.test(n)) files.push({ n, at: st.mtimeMs, size: st.size });
			}
			files.sort((a, b) => b.at - a.at);
			let bytes = 0;
			for (const [i, f] of files.entries()) {
				bytes += f.size;
				if (i < KEEP && bytes <= KEEP_BYTES) continue;
				await fs.rm(path.join(dir, f.n), { force: true }); await fs.rm(path.join(dir, f.n + '.gz'), { force: true });
			}
		} finally { pruning = false; }
	}
	let pruned = false;

	/* real: a file the viewer's rules already allow; st: its stat; want 'fods': a spreadsheet's flat XML for the sheet view instead of
	   its HTML. -> { as: 'pdf'|'html'|'fods', file } (the converted file), or throws an Error with .status (409 changed while waiting,
	   413 too big, 415 not available, 500 failed, 504 timed out). Concurrent asks for one version share one run. */
	async function convert(real, st, want) {
		const base = OFFICE[extOf(real)], as = want === 'fods' && base === 'html' ? 'fods' : base;
		if (!as) throw fail(415, 'not an office file');
		if (cfg.off) throw fail(415, 'office previews are turned off');
		if (st.size > cfg.maxBytes) throw fail(413, `too big to preview (over ${Math.round(cfg.maxBytes / 1048576)} MB)`);
		if (!pruned) { pruned = true; prune().catch(() => {}); } // leftovers from a run a restart cut short
		const k = keyOf(real, st, as), out = path.join(dir, `${k}.${as}`);
		if (await fs.access(out).then(() => true, () => false)) { const now = new Date(); fs.utimes(out, now, now).catch(() => {}); return { as, file: out }; } // used: kept longer by prune
		const f = failed.get(k); if (f && f.until > Date.now()) throw f.err;
		const missing = await toolsMissing(); if (missing) throw fail(415, missing);
		if (!inflight.has(k)) {
			inflight.set(k, slot(() => convertNow(real, st, as, out))
				.catch((e) => {
					const err = e.status ? e : fail(500, `could not convert it: ${e.message}`);
					if (!err.quiet) { if (failed.size > 500) failed.clear(); failed.set(k, { err, until: Date.now() + (err.status === 504 || err.transient ? FAIL_TIMEOUT_MS : FAIL_MS) }); }
					throw err;
				})
				.finally(() => inflight.delete(k)));
		}
		await inflight.get(k);
		return { as, file: out };
	}
	return { convert, dir, prune };
}
