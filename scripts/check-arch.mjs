#!/usr/bin/env node
// Architecture ratchets (dependency-free, about 0.3 s). Run by scripts/check.sh after the page-module link check.
// Why: the 2026-11-25 architecture review (docs/research/2026-11-25-architecture-review.md) and the 2026-11-28 benchmark
// (docs/features/architecture-principles.md) bought speed that sprawl takes back. Agents follow what is enforced.
//   1 sync     synchronous calls (readFileSync, execSync, gzipSync, ...) per file in server.mjs, lib/**, routes/**  ratchet
//   2 env      process.env reads per file in the same files except lib/config.mjs                      ratchet
//   3 size     line count: public/app.js, server.mjs, lib/chat.mjs, and any lib/routes/public/js file over 600  ratchet
//   4 exit     raw process.exit in test scripts (test/**) that are not *.test.mjs, and not test/lib/end.mjs  ratchet
//   5 preload  every module app.js imports statically has a modulepreload line in public/index.html, and every preload names a file  absolute
//   7 style    page JS (app/public/**/*.js, not concepts/ or vendor/) sets no fixed look inline: a style: '…' / cssText = '…' string with
//              nothing computed in it is a class instead (utilities in public/tokens.css; design guide, audit #19). A line may say
//              `style-ok: why` for a deliberate one (a value cleared again at run time)                                   absolute
//   8 state    server code (server.mjs, lib/**, routes/**) parses no file it read in the same expression (JSON.parse(… readFile …)):
//              a state file goes through loadState()/loadStateSync() in lib/store.mjs, which sets a bad one aside and never saves over
//              one it could not read (public issue #117). A line may say `state-ok: why` (a cache, a record read and never rewritten from
//              what was read, another program's file). A read and a parse on different lines is not seen: reviewers   absolute
// (Rule 6, page modules do nothing at load, is scripts/check-loadtime.mjs: it evaluates them.)
// Ratchet = a count may stay or fall, never rise. For sync, env and exit a fall must be recorded (a count below its baseline fails:
// run --update, so the slack cannot be refilled later; these change rarely). A file that got shorter only gets a note: sizes move with
// every edit, and failing on that would make each edit of a big file a baseline edit and a rebase conflict (Ben asked what the guards
// cost the iteration cycle, 2026-11-30). A file missing from scripts/arch-baseline.json is allowed 0 (size: 600).
// Known gaps, left to reviewers (performance lens): helpers that wrap sync IO (loadStateSync, writeJsonAtomic in lib/store.mjs), aliases
// built another way than the forms listed in SYNC_ALIASES/ENV/EXIT, and sync calls on the NAS.
// Files come from `git ls-files` (tracked or staged) inside a git checkout, else from the folders: git add a new file to have it checked.
// Usage: node scripts/check-arch.mjs [--root DIR] [--baseline FILE] [--update [--rise "reason"]]
//   --update rewrites the baseline from the tree and prints every entry it changes. A rise is refused unless --rise "reason" is
//   given; the reason is stored in the baseline's "rises" list. Reviewers read the baseline diff.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const root = path.resolve(opt('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const baselineFile = path.resolve(opt('--baseline') || path.join(root, 'scripts', 'arch-baseline.json'));
const UPDATE = args.includes('--update');
const SIZE_LIMIT = 600;
const NAMED_BIG = ['app/public/app.js', 'app/server.mjs', 'app/lib/chat.mjs'];

// ---------- helpers ----------
import { spawnSync } from 'node:child_process';
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const lineCount = (s) => (s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0));
const walk = (d) => { const out = []; let ents = []; try { ents = fs.readdirSync(path.join(root, d), { withFileTypes: true }); } catch { return out; }
	for (const e of ents) { if (e.name === 'node_modules' || e.name === '.git') continue; const r = `${d}/${e.name}`; if (e.isDirectory()) out.push(...walk(r)); else out.push(r); } return out; };
let allFiles;   // repo-relative paths: tracked or staged files inside a git checkout, else every file under app/
{
	const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
	const ls = top.status === 0 && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(root) ? spawnSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--', 'app'], { encoding: 'utf8', maxBuffer: 64 << 20 }) : null;
	allFiles = ls && ls.status === 0 ? ls.stdout.split('\0').filter((f) => f && fs.existsSync(path.join(root, f))) : walk('app');
}
const under = (prefix, test = () => true) => allFiles.filter((f) => f.startsWith(prefix) && test(f)).sort();
const isJs = (f) => /\.(mjs|js)$/.test(f) && !/(^|\/)node_modules\//.test(f);

// Mask comments, string contents, template text and regex literals with spaces (newlines and length kept, so offsets and lines
// still match the source). Code inside ${...} of a template stays code.
export function strip(src) {
	const n = src.length, out = new Array(n);
	const tpl = [];            // brace depth markers of open ${ in templates
	let depth = 0, i = 0, prev = '';   // prev: last significant code char (for regex vs divide)
	let prevWord = '';
	const keep = (k) => { out[k] = src[k]; };
	const mask = (k) => { out[k] = src[k] === '\n' ? '\n' : ' '; };
	const readTemplate = () => {   // i is just after ` or after the } closing a ${ ; returns when at ${ or closing `
		while (i < n) {
			const c = src[i];
			if (c === '\\') { mask(i); i++; if (i < n) { mask(i); i++; } continue; }
			if (c === '`') { keep(i); i++; prev = '`'; return; }
			if (c === '$' && src[i + 1] === '{') { keep(i); keep(i + 1); i += 2; tpl.push(depth); depth++; prev = '{'; return; }
			mask(i); i++;
		}
	};
	const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await']);
	while (i < n) {
		const c = src[i], d = src[i + 1];
		if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { mask(i); i++; } continue; }
		if (c === '/' && d === '*') { while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { mask(i); i++; } if (i < n) { mask(i); mask(i + 1); i += 2; } continue; }
		if (c === '"' || c === "'") {
			keep(i); i++;
			while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { mask(i); i++; } if (i < n) { mask(i); i++; } }
			if (i < n && src[i] === c) { keep(i); i++; }
			prev = c; prevWord = ''; continue;
		}
		if (c === '`') { keep(i); i++; readTemplate(); prevWord = ''; continue; }
		if (c === '/') {
			const regexOk = prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || (/[A-Za-z_$]/.test(prev) && REGEX_AFTER_WORD.has(prevWord));
			if (regexOk) {
				keep(i); i++; let cls = false;
				while (i < n && src[i] !== '\n') {
					const e = src[i];
					if (e === '\\') { mask(i); i++; if (i < n) { mask(i); i++; } continue; }
					if (e === '[') cls = true; else if (e === ']') cls = false;
					else if (e === '/' && !cls) break;
					mask(i); i++;
				}
				if (i < n && src[i] === '/') { keep(i); i++; }
				prev = '/'; prevWord = ''; continue;
			}
		}
		if (c === '{') depth++;
		else if (c === '}') {
			depth--;
			if (tpl.length && tpl[tpl.length - 1] === depth) { tpl.pop(); keep(i); i++; readTemplate(); continue; }
		}
		keep(i);
		if (!/\s/.test(c)) {
			prev = c;
			if (/[\w$]/.test(c)) { prevWord = /[\w$]/.test(src[i - 1] || '') ? prevWord + c : c; } else prevWord = '';
		}
		i++;
	}
	return out.join('');
}

// ---------- gather ----------
const serverFiles = [...(allFiles.includes('app/server.mjs') ? ['app/server.mjs'] : []), ...under('app/lib/', isJs), ...under('app/routes/', isJs)];
const jsMods = under('app/public/js/', (f) => f.endsWith('.js') && f.split('/').length === 4);
const testScripts = under('app/test/', (f) => isJs(f) && !f.endsWith('.test.mjs') && f !== 'app/test/lib/end.mjs');

const strippedCache = new Map();
const code = (f) => { if (!strippedCache.has(f)) strippedCache.set(f, strip(read(f))); return strippedCache.get(f); };
const count = (f, re) => (code(f).match(re) || []).length;
const countRaw = (f, re) => (read(f).match(re) || []).length;

// the plain form, plus the aliases: import { readFileSync as rf }, { readFileSync: rf } = fs, m['readFileSync'], m.readFileSync.call
const SYNC = /(?<![\w$])[A-Za-z_$][\w$]*Sync\s*\(/g, SYNC_ALIASES = [/\b[A-Za-z_$][\w$]*Sync\s+as\s+[A-Za-z_$]/g, /\b[A-Za-z_$][\w$]*Sync\s*:\s*[A-Za-z_$]/g, /\.\s*[A-Za-z_$][\w$]*Sync\s*\.\s*(?:call|apply|bind)\b/g];
const SYNC_RAW = /\[\s*['"][A-Za-z_$][\w$]*Sync['"]\s*\]/g;
const ENV = [/\bprocess\s*(?:\?\.|\.)\s*env\b/g, /\{[^}]*\benv\b[^}]*\}\s*=\s*process\b/g], ENV_RAW = /^\s*import\s*\{[^}]*\benv\b[^}]*\}\s*from\s*['"](?:node:)?process['"]/gm;
const EXIT = [/\bprocess\s*(?:\?\.|\.)\s*exit\b/g, /\{[^}]*\bexit\b[^}]*\}\s*=\s*process\b/g], EXIT_RAW = [/\bprocess\s*\[\s*['"]exit['"]\s*\]/g, /^\s*import\s*\{[^}]*\bexit\b[^}]*\}\s*from\s*['"](?:node:)?process['"]/gm];

const measured = { sync: {}, env: {}, size: {}, exit: {} }, linesOf = {};
for (const f of serverFiles) {
	const s = count(f, SYNC) + SYNC_ALIASES.reduce((a, re) => a + count(f, re), 0) + countRaw(f, SYNC_RAW); if (s) measured.sync[f] = s;
	if (f !== 'app/lib/config.mjs') { const e = ENV.reduce((a, re) => a + count(f, re), 0) + countRaw(f, ENV_RAW); if (e) measured.env[f] = e; }
}
const sizeCandidates = new Set([...NAMED_BIG, ...serverFiles.filter((f) => f.startsWith('app/lib/') || f.startsWith('app/routes/')), ...jsMods]);
for (const f of sizeCandidates) {
	if (!fs.existsSync(path.join(root, f))) continue;
	const src = read(f), l = lineCount(src); linesOf[f] = l;
	if (NAMED_BIG.includes(f) || l > SIZE_LIMIT) measured.size[f] = l;
}
for (const f of testScripts) { const x = EXIT.reduce((a, re) => a + count(f, re), 0) + EXIT_RAW.reduce((a, re) => a + countRaw(f, re), 0); if (x) measured.exit[f] = x; }

const EMPTY = () => ({ sync: {}, env: {}, size: {}, exit: {}, allow: [] });
let baseline = EMPTY(), baselineBad = false;
if (fs.existsSync(baselineFile)) { try { baseline = { ...EMPTY(), ...JSON.parse(fs.readFileSync(baselineFile, 'utf8')) }; } catch (e) { baselineBad = true; console.error(`check-arch: cannot read ${baselineFile}: ${e.message}`); process.exitCode = 1; } }

const RULES = {
	sync: { what: 'synchronous calls (fs, child_process, zlib, crypto)', fix: 'use the async version (fs.promises, execFile, the async zlib call): sync IO blocks the event loop; it is acceptable only at startup or shutdown, say so in the commit message and run --update --rise "reason"', limit: () => 0 },
	env: { what: 'process.env reads', fix: 'read the setting through lib/config.mjs instead', limit: () => 0 },
	size: { what: 'lines', fix: `put new code in a module (lib/, routes/, public/js/) instead of growing this file; files over ${SIZE_LIMIT} lines may not grow`, limit: (f) => (NAMED_BIG.includes(f) ? 0 : SIZE_LIMIT) },
	exit: { what: 'raw process.exit uses', fix: 'use end(code) from test/lib/end.mjs (or summary() from test/lib/browser.mjs); process.exit can deadlock on Node 26', limit: () => 0 },
};
// every entry whose measured value differs from the baseline: { rule, file, from, to }
function changes() {
	const out = [];
	for (const k of Object.keys(RULES)) {
		const base = baseline[k] || {};
		for (const f of new Set([...Object.keys(measured[k]), ...Object.keys(base)])) {
			const to = measured[k][f] || 0, from = f in base ? base[f] : RULES[k].limit(f);
			if (to !== from) out.push({ rule: k, file: f, from, to, inBase: f in base, lines: linesOf[f] });
		}
	}
	return out;
}

if (UPDATE) writeBaseline(); else compare();
function writeBaseline() {
	if (baselineBad) { console.error('check-arch: not writing over a baseline that cannot be read: fix or delete it first'); return; }
	const ch = changes(), rises = ch.filter((c) => c.to > c.from), falls = ch.filter((c) => c.to < c.from || (c.to === c.from && !c.inBase));
	for (const c of ch) console.log(`check-arch: ${c.to > c.from ? 'RISE ' : 'lower'} ${c.rule} ${c.file}: ${c.from} -> ${c.to}`);
	const reason = opt('--rise');
	if (rises.length && !reason) { console.error(`check-arch: ${rises.length} rise(s) above: a baseline may only fall. Fix the code, or record a deliberate rise with --update --rise "why" (the reason is stored in the baseline). Nothing written.`); process.exitCode = 1; return; }
	const sorted = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v).sort(([a], [b]) => (a < b ? -1 : 1)));
	const next = { ...baseline, _about: 'Ratchet baseline for scripts/check-arch.mjs: counts may stay or fall, never rise; a fall in sync, env or exit must be recorded (a shorter file only gets a note). Lower it with node scripts/check-arch.mjs --update; a deliberate rise needs --rise "reason" (kept in "rises"). "allow" is read by scripts/check-loadtime.mjs.',
		sync: sorted(measured.sync), env: sorted(measured.env), size: sorted(measured.size), exit: sorted(measured.exit), allow: baseline.allow || [] };
	if (rises.length) next.rises = [...(baseline.rises || []), ...rises.map((c) => ({ rule: c.rule, file: c.file, from: c.from, to: c.to, reason }))];
	fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
	fs.writeFileSync(baselineFile, JSON.stringify(next, null, '\t') + '\n');
	console.log(`check-arch: baseline written to ${path.relative(root, baselineFile)} (${rises.length} rise(s), ${falls.length} fall(s))`);
}

function compare() {
	const problems = [], shorter = [];
	for (const c of changes()) {
		const R = RULES[c.rule];
		if (c.to > c.from) problems.push(`rule ${c.rule}: ${c.file} has ${c.to} ${R.what}, baseline allows ${c.from}: ${R.fix}`);
		else if (c.inBase && c.rule === 'size') shorter.push(`${c.file} ${c.from} -> ${c.lines ?? c.to}`);
		else if (c.inBase) problems.push(`rule ${c.rule}: ${c.file} is down to ${c.to} ${R.what}, below its baseline ${c.from}: run node scripts/check-arch.mjs --update and commit scripts/arch-baseline.json in this commit, so the slack cannot be refilled`);
	}

	// rule 5: modulepreload. The modules app.js imports statically (transitively) need a line; every line must name a file.
	const idx = path.join(root, 'app/public/index.html');
	if (jsMods.length) {
		const html = (fs.existsSync(idx) ? fs.readFileSync(idx, 'utf8') : '').replace(/<!--[\s\S]*?-->/g, '');
		const linked = new Set([...html.matchAll(/<link\b[^>]*\brel=["']modulepreload["'][^>]*>/g)].map((m) => (m[0].match(/\bhref=["']([^"']+)["']/) || [])[1]));
		const imports = (f) => [...read(f).matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] || m[2]);
		const need = new Set();
		if (allFiles.includes('app/public/app.js')) {
			const todo = ['app/public/app.js'];
			while (todo.length) { const f = todo.pop(); for (const sp of imports(f)) { const m = /^(?:\/js\/|\.\/js\/|\.\/|\.\.\/)?([\w.-]+\.js)$/.exec(sp); if (!m) continue; const g = `app/public/js/${m[1]}`; if (jsMods.includes(g) && !need.has(g)) { need.add(g); todo.push(g); } } }
		} else for (const f of jsMods) need.add(f);
		for (const f of need) {
			const href = '/js/' + path.basename(f);
			if (!linked.has(href)) problems.push(`rule preload: ${f} has no <link rel="modulepreload" href="${href}"> in app/public/index.html: add the line (a missing one costs a round trip at page load)`);
		}
		for (const href of linked) if (href && href.startsWith('/js/') && !jsMods.includes('app/public' + href)) problems.push(`rule preload: index.html preloads ${href}, which is not a file in app/public/js: remove the line (every page load wastes a 404 on it)`);
	}

	// rule 7: no fixed inline looks in page JS (a value computed at run time, a template with ${}, or 'prop:' + value, is fine)
	const STATIC_STYLE = [/\bstyle\s*:\s*(['"])[^'"\n]*\1(?!\s*\+)/g, /\bstyle\s*:\s*`[^`$]*`/g, /\.cssText\s*=\s*(['"])[^'"\n]*\1(?!\s*\+)/g, /\.cssText\s*=\s*`[^`$]*`/g, /setAttribute\(\s*(['"])style\1\s*,\s*(['"])[^'"\n]*\2\s*\)/g, /\bstyle=\\?"[^"$\\]*\\?"/g];
	for (const f of under('app/public/', (g) => g.endsWith('.js') && !/\/(concepts|vendor)\//.test(g))) {
		read(f).split('\n').forEach((line, i) => {
			if (/^\s*(\/\/|\*|\/\*)/.test(line) || /style-ok:/.test(line)) return;
			for (const re of STATIC_STYLE) for (const m of line.matchAll(re)) problems.push(`rule style: ${f}:${i + 1} sets a fixed look inline (${m[0].slice(0, 60)}): use a class (utilities such as mt-2, gap-2, ai-c in app/public/tokens.css, or a component rule), or add \`style-ok: why\` on the line if it must stay`);
		});
	}

	// rule 8: state files through the loader (lib/store.mjs), or a `state-ok: why` on the line
	const PARSE_READ = /JSON\.parse\([^;]*?\breadFile(?:Sync)?\s*\(/;
	for (const f of serverFiles) {
		if (f === 'app/lib/store.mjs') continue;
		read(f).split('\n').forEach((line, i) => {
			if (/^\s*(\/\/|\*|\/\*)/.test(line) || /state-ok:/.test(line) || !PARSE_READ.test(line)) return;
			problems.push(`rule state: ${f}:${i + 1} parses a file it reads in place: a state file goes through loadState() / loadStateSync() in lib/store.mjs (a bad one is set aside, one it cannot read is never saved over); anything else says \`state-ok: why\` on the line (a cache, a record never rewritten from what was read, another program's file)`);
		});
	}

	for (const p of problems) console.error('check-arch: ' + p);
	if (shorter.length) console.log(`check-arch: note: shorter than their baseline (fine; node scripts/check-arch.mjs --update tightens it): ${shorter.join('; ')}`);
	if (problems.length) { console.error(`check-arch: ${problems.length} violation(s)`); process.exitCode = 1; }
	else if (!baselineBad) console.log('check-arch: ok');
}
