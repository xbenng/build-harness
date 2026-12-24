#!/usr/bin/env node
// Push guard: what goes to a public remote is public at once and cannot be withdrawn, so the commits of a push are read first.
// Called by .githooks/pre-push with git's own arguments (remote name, remote URL) and its stdin (one line per ref being pushed).
// For every commit the remote does not have yet it reads the commit message, the committer (and the author when it is the same
// person), every path the commit adds or changes (renamed and binary files too) and every added line of text; for a pushed tag also
// its name, tagger and message; and the name of every branch or tag pushed. One match with the private list refuses the push.
//
// The list is yours and is not kept in a public repo. First one found:
//   words   $BUILD_PRIVATE_WORDS_FILE, `git config build.privateWordsFile`, <repo>/scripts/private-words.txt   (one regular expression)
//   names   $BUILD_PRIVATE_NAMES_FILE, `git config build.privateNamesFile`                                    (one name a line, # comments)
// No list: nothing to guard, the push goes on, unless `git config build.pushGuard required` says this repo must have one (then a
// missing list refuses the push). A list named by the variable or the setting that cannot be read refuses the push.
// Which remotes: every one that is not a folder on this machine, except those whose URL matches `git config build.pushGuardExempt`
// (a regular expression: your private remotes). `git push . HEAD:x` or a push to a bare repo in a folder is not a publication.
// Anything else is taken as one, an ssh alias (`gh:owner/repo`) and a remote helper (`ext::...`) included.
// History that must never be published: `git config --add build.pushGuardNever <ref or commit>` (as many as needed). A push is refused
// when it would give the remote a commit it lacks that is part of that history, whatever the commit says: a branch cut from a private
// trunk, say, after the repo's trunk moved to a public history. Checked by ancestry, with or without a list; a name that is no commit
// here refuses the push (a deleted ref must not switch the check off).
// BUILD_PUSH_GUARD_ALL=1 reads those too (tests). `git push --no-verify` skips every pre-push check: say so to the owner when you use it.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ZERO = /^0+$/;
const MAX_SHOWN = 30;
// exit codes: 0 = go on, 3 = refused (it said why). Anything else, node's own 1 for a file that does not load included, means the guard
// did not run, and .githooks/pre-push decides (a push that stays on this machine or goes to an exempt remote is not held up).
const REFUSED = 3;

// History is read as it is stored, which is what a push sends: replace refs (`git replace`, a graft made with it) and an old-style
// grafts file change what git shows, not what leaves, so a commit made to look like a root would hide the history behind it.
const ASIS = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' };
const git = (args, opts = {}) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, env: ASIS, ...opts });
const out = (args) => { const r = git(args); return r.status === 0 ? r.stdout.trim() : ''; };

// a remote on this machine: file://, a path written as one (., /x, ./x, ../x, ~/x) or a folder that exists. Everything else is a
// publication: scheme://, user@host:path, an ssh alias (gh:owner/repo), a remote helper (ext::...).
export function isLocalUrl(url, exists = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }) {
	if (!url) return true;   // git always passes one; nothing named means nothing leaves
	if (/^file:\/\//i.test(url)) return true;
	if (url.includes('::') || /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return false;
	if (url === '.' || url === '..' || /^(\/|\.\/|\.\.\/|~\/)/.test(url)) return true;
	return exists(url);
}
export function isGuarded(url, { exempt = '', all = false } = {}) {
	if (exempt) { let re; try { re = new RegExp(exempt); } catch { re = null; } if (re && re.test(url || '')) return false; }
	return all || !isLocalUrl(url);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the words file is one regular expression (as scripts/private-words.txt always was); the names file is plain names, matched as whole words
export function buildMatcher({ words = '', names = '' } = {}) {
	const parts = [];
	const w = words.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
	if (w.length) parts.push(w.map((l) => `(?:${l})`).join('|'));
	const n = names.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
	if (n.length) parts.push(`(?<![A-Za-z0-9_])(?:${n.map(escapeRe).join('|')})(?![A-Za-z0-9_])`);
	return parts.length ? new RegExp(parts.join('|')) : null;
}

// The commits are read from one `git log -p`. Each field sits on a line that starts with a marker made for this run (random, so a
// commit message or a file line cannot contain it and pass for a field): M+'C sha', 'AN', 'AE', 'CN', 'CE', 'M' (message follows), 'E'.
export const format = (M) => `${M}C %H%n${M}AN %an%n${M}AE %ae%n${M}CN %cn%n${M}CE %ce%n${M}M%n%B%n${M}E`;
// -> { hits: [{ sha, where, text, word }], binary }
export function scanLog(text, re, M) {
	const hits = []; let c = null, inMsg = false, inHunk = false, file = '', line = 0, binary = 0;
	const hit = (where, s) => { s = s.replace(/\r$/, ''); const m = re.exec(s); if (m) hits.push({ sha: c ? c.sha : '', where, text: s.trim().slice(0, 140), word: m[0] }); };
	const ident = () => {
		hit('committer', `${c.cn} <${c.ce}>`);
		// an author with another name and another address is someone else: theirs to publish. Same name or same address: read it.
		if (c.ae === c.ce || c.an === c.cn) hit('author', `${c.an} <${c.ae}>`);
	};
	for (const l of text.split('\n')) {
		if (l.startsWith(M)) {
			const rest = l.slice(M.length), sp = rest.indexOf(' '), tag = sp < 0 ? rest : rest.slice(0, sp), val = sp < 0 ? '' : rest.slice(sp + 1);
			if (tag === 'C') { c = { sha: val, an: '', ae: '', cn: '', ce: '' }; inMsg = false; inHunk = false; file = ''; }
			else if (!c) continue;
			else if (tag === 'AN') c.an = val; else if (tag === 'AE') c.ae = val; else if (tag === 'CN') c.cn = val; else if (tag === 'CE') c.ce = val;
			else if (tag === 'M') { ident(); inMsg = true; }
			else if (tag === 'E') inMsg = false;
			continue;
		}
		if (!c) continue;
		if (inMsg) { if (l) hit('message', l); continue; }
		// a patch: file headers run from `diff --git` to the first `@@`; inside a hunk every line starts with +, -, a space or a backslash,
		// so a line that starts with `diff --git ` there is the next file, and a line that starts with + is content whatever follows the +
		if (l.startsWith('diff --git ')) { inHunk = false; file = ''; continue; }
		if (!inHunk) {
			if (l.startsWith('+++ ')) file = l.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, '');
			else if (l.startsWith('Binary files ')) binary++;
			else if (l.startsWith('@@')) { inHunk = true; const m = /\+(\d+)/.exec(l); line = m ? Number(m[1]) : 0; }
			continue;
		}
		if (l.startsWith('@@')) { const m = /\+(\d+)/.exec(l); line = m ? Number(m[1]) : 0; continue; }
		if (l.startsWith('+')) { hit(`${file}:${line}`, l.slice(1)); line++; }
	}
	return { hits, binary };
}
// `git log -z --name-only --format=<M>%H` output -> hits on the paths each commit adds or changes (the caller leaves deletions out)
export function scanPaths(text, re, M) {
	const hits = []; let sha = '', first = false;
	for (let tok of text.split('\0')) {
		if (first) { tok = tok.replace(/^\n/, ''); first = false; }
		if (tok.startsWith(M)) { sha = tok.slice(M.length).trim(); first = true; continue; }
		if (!tok || !sha) continue;
		const m = re.exec(tok); if (m) hits.push({ sha, where: 'path', text: tok.slice(0, 140), word: m[0] });
	}
	return hits;
}

function readList(envName, confName, fallback) {
	const named = process.env[envName] || out(['config', '--get', confName]);
	if (named) {
		const p = named.replace(/^~(?=\/)/, process.env.HOME || '~');
		try { return { text: fs.readFileSync(p, 'utf8'), file: p }; } catch { return { error: `the private list ${p} (${process.env[envName] ? envName : `git config ${confName}`}) cannot be read` }; }
	}
	if (fallback) { try { return { text: fs.readFileSync(fallback, 'utf8'), file: fallback }; } catch { /* none */ } }
	return { text: '' };
}

// the commits of this push the remote does not have: everything reachable from the pushed commit, minus what the remote is known to hold
function newCommits(remote, url, lsha, rsha) {
	const not = [];
	const have = (sha) => git(['cat-file', '-e', `${sha}^{commit}`]).status === 0;
	if (rsha && !ZERO.test(rsha) && have(rsha)) not.push(rsha);
	if (out(['config', '--get', `remote.${remote}.url`])) {
		for (const s of out(['for-each-ref', '--format=%(objectname)', `refs/remotes/${remote}/`]).split('\n')) if (s) not.push(s);
	} else {   // pushed by URL: ask the remote what it holds (no remote-tracking refs to go by)
		const r = git(['ls-remote', '--heads', url], { timeout: 20000 });
		if (r.status === 0) for (const l of r.stdout.split('\n')) { const s = l.split('\t')[0]; if (s && have(s)) not.push(s); }
	}
	const r = git(['rev-list', lsha, '--not', ...new Set(not)]);
	return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

export function run({ remote, url, stdin }) {
	const say = (s) => process.stderr.write(`push-guard: ${s}\n`);
	if (!isGuarded(url, { exempt: out(['config', '--get', 'build.pushGuardExempt']), all: process.env.BUILD_PUSH_GUARD_ALL === '1' })) return 0;
	const unread = `nothing is pushed to ${url} unread.`;
	const top = out(['rev-parse', '--show-toplevel']);
	const words = readList('BUILD_PRIVATE_WORDS_FILE', 'build.privateWordsFile', top ? path.join(top, 'scripts/private-words.txt') : '');
	const names = readList('BUILD_PRIVATE_NAMES_FILE', 'build.privateNamesFile', '');
	for (const l of [words, names]) if (l.error) { say(`${l.error}; ${unread}`); return REFUSED; }
	let re; try { re = buildMatcher({ words: words.text, names: names.text }); } catch (e) { say(`the private list is not a valid expression (${e.message}); ${unread}`); return REFUSED; }
	// history that must never be published (see the top): each name resolved now, so a name that is gone refuses the push
	const never = [];
	for (const name of out(['config', '--get-all', 'build.pushGuardNever']).split('\n').map((x) => x.trim()).filter(Boolean)) {
		const sha = out(['rev-parse', '-q', '--verify', `${name}^{commit}`]);
		if (!sha) { say(`git config build.pushGuardNever names ${name}, which is no commit in this repo, so the history it stood for cannot be told apart; ${unread} Put the ref back (it must point at the tip of that history); only when that history is truly gone from this repo: git config --unset-all build.pushGuardNever.`); return REFUSED; }
		never.push({ name, sha });
	}
	if (!re) {
		if (out(['config', '--get', 'build.pushGuard']) === 'required') { say(`this repo must have a private list (git config build.pushGuard required) and none is found: set git config build.privateWordsFile; ${unread}`); return REFUSED; }
		if (!never.length) return 0;
	}
	const shas = new Set(), hits = [], barred = [];
	for (const l of stdin.split('\n')) {
		const [, lsha, rref = '', rsha] = l.trim().split(/\s+/);
		if (!lsha || ZERO.test(lsha)) continue;   // a delete publishes nothing
		const m = re && re.exec(rref); if (m) hits.push({ sha: lsha, where: 'the name pushed', text: rref, word: m[0] });
		// an annotated tag is an object of its own: its name, tagger and message are published with it
		for (let o = lsha, i = 0; re && i < 8 && out(['cat-file', '-t', o]) === 'tag'; i++) {
			const r = git(['cat-file', 'tag', o]); if (r.status !== 0) { say(`could not read the tag ${o.slice(0, 9)}; ${unread}`); return REFUSED; }
			for (const tl of r.stdout.split('\n')) { if (/^(object|type) /.test(tl)) continue; const tm = re.exec(tl.replace(/\r$/, '')); if (tm) hits.push({ sha: o, where: 'tag', text: tl.trim().slice(0, 140), word: tm[0] }); }
			o = (/^object ([0-9a-f]+)$/m.exec(r.stdout) || [])[1] || '';
		}
		const list = newCommits(remote, url, lsha, rsha);
		if (!list) { say(`could not list the commits of this push (${lsha.slice(0, 9)}); ${unread}`); return REFUSED; }
		for (const s of list) shas.add(s);
		// A commit both this push and a barred history reach, that the remote lacks, is that history leaving. Every such commit is an
		// ancestor of one of the two tips' merge bases, and a base the remote holds brings all its ancestors with it: so the bases are enough.
		if (never.length && list.length) {
			const fresh = new Set(list);
			for (const nv of never) {
				const mb = git(['merge-base', '--all', lsha, nv.sha]);   // exit 1 and nothing printed: no history in common
				if (mb.status !== 0 && mb.status !== 1) { say(`could not compare ${lsha.slice(0, 9)} with ${nv.name} (${(mb.stderr || '').trim().split('\n')[0]}); ${unread}`); return REFUSED; }
				const base = mb.stdout.split('\n').filter(Boolean).find((b) => fresh.has(b));
				if (base) barred.push({ ref: rref, tip: lsha, name: nv.name, base });
			}
		}
	}
	if (barred.length) {
		say(`NOT pushed to ${url}: this push carries history that must never be published (git config build.pushGuardNever). This remote is public: what is pushed cannot be withdrawn.`);
		for (const b of barred.slice(0, MAX_SHOWN)) process.stderr.write(`  ${b.ref || b.tip.slice(0, 9)}: shares commits with ${b.name} that ${url} does not have (${b.base.slice(0, 9)} and what is before it)\n`);
		say('a branch cut from that history cannot be pushed here as it is: make the change again on a branch cut from the public trunk (its commits picked over one by one, or carried as a patch).');
		return REFUSED;
	}
	if (shas.size && re) {
		const M = `\x01${crypto.randomBytes(16).toString('hex')}`, input = [...shas].join('\n') + '\n';
		const common = ['-c', 'core.quotepath=false', 'log', '--no-walk=unsorted', '--stdin', '--no-color', '--no-ext-diff', '--no-textconv'];
		// a merge is read against its first parent: what the side branch brought is in that branch's own commits, which are in the list too
		const r = git([...common, '-p', '-U0', '--diff-merges=first-parent', `--format=${format(M)}`], { input });
		// paths apart from the patch: a rename with no change and a binary file have no +++ line. A rename is read as its new path; a deletion adds nothing.
		const p = git([...common, '-z', '--name-only', '--no-renames', '--diff-filter=d', '--diff-merges=first-parent', `--format=${M}%H`], { input });
		for (const x of [r, p]) if (x.status !== 0) { say(`could not read the commits of this push (${x.error ? x.error.message : (x.stderr || '').trim().split('\n')[0]}); ${unread} A very large push: push it in smaller pieces.`); return REFUSED; }
		hits.push(...scanLog(r.stdout, re, M).hits, ...scanPaths(p.stdout, re, M));
	}
	if (!hits.length) return 0;
	say(`NOT pushed to ${url}: ${hits.length} private value(s) in ${new Set(hits.map((h) => h.sha)).size} object(s) of this push (${shas.size} commit(s) read). This remote is public: what is pushed cannot be withdrawn.`);
	for (const h of hits.slice(0, MAX_SHOWN)) process.stderr.write(`  ${h.sha.slice(0, 9)} ${h.where}: "${h.word}" in ${h.text}\n`);
	if (hits.length > MAX_SHOWN) process.stderr.write(`  ... and ${hits.length - MAX_SHOWN} more\n`);
	say('reword the message (git commit --amend, git rebase -i) or change the lines, then push again. A value that was committed and later removed is still in the earlier commit: squash it away.');
	return REFUSED;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [remote = '', url = ''] = process.argv.slice(2);
	let stdin = ''; try { stdin = fs.readFileSync(0, 'utf8'); } catch { /* no refs */ }
	let code = 2; try { code = run({ remote, url, stdin }); } catch (e) { process.stderr.write(`push-guard: ${e && e.stack || e}\n`); code = 2; }   // 2 = the guard itself failed (pre-push decides)
	process.exitCode = code;
}
