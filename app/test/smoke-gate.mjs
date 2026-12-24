// The smoke gate (2026-12-22, design audit TEST-1 / CI-7, private issue #42): the ship lane refuses a change whose scope (test/scope.mjs) needs
// smoke checks unless a passing run of those checks is on record for the tree being shipped. The lane never runs Playwright itself.
//
// How a pass is recorded and checked:
//   1. test/smoke-run.mjs, when every check it ran passed, calls recordPass(): the tree it ran on (the working tree's content, committed or
//      not, written as a git tree object) and the names it ran go to <the worktree's git dir>/smoke-pass/<tree>.json and smoke-pass.json.
//   2. deploy/ship.sh (queue step) runs `node app/test/smoke-gate.mjs stamp-and-check --base master`: a record that covers the change becomes a
//      machine-made trailer on HEAD (git commit --amend, the tree unchanged):  Smoke: <tree> pass <names> | pass all
//   3. The lane runs `node app/test/smoke-gate.mjs check --base master` again after its rebase, on the trailers in base..HEAD.
// A trailer (or record) counts when its names cover what scope.mjs asks for now, and its tree differs from HEAD's tree only in files this change
// does not touch, or touches with no smoke check behind them (docs, unit tests): master's new commits (a rebase) may change other files without a
// fresh run; a page or mapped server file both sides changed, or one edited after the run, needs a fresh run. Escape hatch: deploy/ship.sh --no-smoke "reason" (logged in DATA/ship/no-smoke.log, named in the wake-up).
//
// CLI (exit 0 = may ship, 1 = refused with the message on stderr, 2 = usage or git error):
//   node app/test/smoke-gate.mjs check [--repo DIR] [--base master] [--lane]
//   node app/test/smoke-gate.mjs stamp-and-check [--repo DIR] [--base master]
//   node app/test/smoke-gate.mjs need [--repo DIR] [--base master]      prints the checks the change needs ("none", "all" or names)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync, rmSync, mkdtempSync, existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scopeOf } from './scope.mjs';
import { CHECK_NAMES } from './smoke-run.mjs';

const TRAILER = /^Smoke: ([0-9a-f]{40,64}) pass (.+)$/;
const git = (cwd, args, env) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env ? { ...process.env, ...env } : process.env }).trim();
const lines = (s) => s.split('\n').filter(Boolean);

/** the tree object of the working tree as it is (tracked edits and untracked, not ignored, files), written without touching the real index */
export function worktreeTree(cwd) {
	const top = git(cwd, ['rev-parse', '--show-toplevel']);
	const tmp = mkdtempSync(path.join(os.tmpdir(), 'smoke-gate-')), idx = path.join(tmp, 'index');
	try {
		const real = git(top, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
		if (existsSync(real)) copyFileSync(real, idx); // its stat data spares re-reading every unchanged file
		const env = { GIT_INDEX_FILE: idx };
		if (!existsSync(real)) git(top, ['read-tree', 'HEAD'], env);
		git(top, ['add', '-A', '--', '.'], env);
		return git(top, ['write-tree'], env);
	} finally { rmSync(tmp, { recursive: true, force: true }); }
}

const passDir = (cwd) => path.join(git(cwd, ['rev-parse', '--absolute-git-dir']), 'smoke-pass');
// The newest records once more in ONE file with a known name, beside the folder. The repo is on the NAS, and a folder listed right after it is
// made (the pruning below) and then written within the same clock tick keeps its cached EMPTY listing for minutes: a real pass was "not on
// record" (2026-12-22 and 23: imports #87 and #133 refused). A file opened by its path is always read fresh, so the gate reads this one too.
const passIndex = (d) => `${d}.json`, INDEX_MAX = 40;
const readIndex = (d) => { try { const a = JSON.parse(readFileSync(passIndex(d), 'utf8')); return Array.isArray(a) ? a.filter((r) => r?.tree && (r.names === 'all' || Array.isArray(r.names))) : []; } catch { return []; } };

/** a passing run: names is 'all' or the list of checks that ran (and passed) */
export function recordPass(cwd, tree, names) {
	const d = passDir(cwd); mkdirSync(d, { recursive: true });
	const old = Date.now() - 14 * 864e5; // records of trees two weeks old are of no use to a ship: drop them
	for (const n of readdirSync(d)) try { if (statSync(path.join(d, n)).mtimeMs < old) rmSync(path.join(d, n), { force: true }); } catch {}
	const rec = { tree, names, at: new Date().toISOString() };
	writeFileSync(path.join(d, `${tree}.json`), JSON.stringify(rec) + '\n');
	writeFileSync(passIndex(d), JSON.stringify([rec, ...readIndex(d).filter((r) => r.tree !== tree && !(Date.parse(r.at) < old))].slice(0, INDEX_MAX)) + '\n');
	return trailerLine(tree, names);
}
export const trailerLine = (tree, names) => `Smoke: ${tree} pass ${names === 'all' ? 'all' : names.length ? [...names].sort().join(' ') : 'none'}`;
const parseNames = (s) => (s.trim() === 'all' ? 'all' : s.trim() === 'none' ? [] : s.trim().split(/\s+/));

function records(cwd) {
	const d = passDir(cwd); let out = [];
	try { out = readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => { try { return JSON.parse(readFileSync(path.join(d, n), 'utf8')); } catch { return null; } }).filter(Boolean); } catch {}
	const seen = new Set(out.map((r) => `${r.tree} ${r.at}`));
	out.push(...readIndex(d).filter((r) => !seen.has(`${r.tree} ${r.at}`)));
	return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function trailers(cwd, base) {
	const out = [];
	for (const l of git(cwd, ['log', '--format=%B', `${base}..HEAD`]).split('\n')) { const m = TRAILER.exec(l.trim()); if (m) out.push({ tree: m[1], names: parseNames(m[2]) }); }
	return out;
}

/** what the change needs: { files, need: 'all' | [...] } (files: committed since the merge-base with base) */
export function needOf(cwd, base) {
	const mb = git(cwd, ['merge-base', 'HEAD', base]);
	const files = lines(git(cwd, ['diff', '--no-renames', '--name-only', mb, 'HEAD']));
	return { files, need: scopeOf(files, CHECK_NAMES).smoke };
}

const covers = (names, need) => names === 'all' || (need !== 'all' && need.every((n) => names.includes(n)));
/** the files a pass on `tree` did not see as HEAD has them; null when that tree is not in the repo */
function drift(cwd, tree) {
	try { git(cwd, ['cat-file', '-e', `${tree}^{tree}`]); } catch { return null; }
	return lines(git(cwd, ['diff', '--no-renames', '--name-only', tree, 'HEAD^{tree}']));
}

/** { ok, need, files, by?: {tree, names}, stale?: [{tree, overlap}], message? } */
export function judge(cwd, base, { useRecords = false } = {}) {
	const { files, need } = needOf(cwd, base);
	if (need !== 'all' && !need.length) return { ok: true, need, files };
	// only the change's files that some smoke check covers: a docs or unit-test edit after the run needs no fresh run
	const mine = new Set(files.filter((f) => { const n = scopeOf([f], CHECK_NAMES).smoke; return n === 'all' || n.length > 0; })), stale = [];
	const cands = [...trailers(cwd, base).map((t) => ({ ...t, from: 'trailer' })), ...(useRecords ? records(cwd).map((r) => ({ ...r, from: 'record' })) : [])];
	for (const c of cands) {
		if (!covers(c.names, need)) { stale.push({ tree: c.tree, from: c.from, short: true }); continue; }
		const d = drift(cwd, c.tree); if (d === null) continue;
		const overlap = d.filter((f) => mine.has(f));
		if (!overlap.length) return { ok: true, need, files, by: c };
		stale.push({ tree: c.tree, from: c.from, overlap });
	}
	return { ok: false, need, files, stale };
}

/** the refusal, written for an agent: exactly what to run */
export function refusal(r, { wt, lane = false, rebased = '' } = {}) {
	const app = path.join(wt, 'app'), need = r.need === 'all' ? 'the full list' : r.need.join(' ');
	const o = r.stale.find((s) => s.overlap?.length);
	const why = o ? (lane ? `master's new commits touch the same files as this change (${o.overlap.slice(0, 5).join(', ')}), so the smoke run on tree ${o.tree.slice(0, 9)} no longer stands for it`
		: `the smoke run on tree ${o.tree.slice(0, 9)} did not see these files as they are now: ${o.overlap.slice(0, 5).join(', ')}`)
		: r.stale.some((s) => s.short) ? 'the Smoke: trailer on record ran fewer checks than scope.mjs now names'
		: 'no passing smoke run is on record for these files as committed (a pass is for the exact tree it ran on: a page file edited after the run needs a fresh run)';
	// what to run comes first: the lane cuts a long wake-up note at the end
	return `this change needs smoke checks before it merges. Run:  cd ${app} && npm run smoke -- --changed   then deploy/ship.sh again (it stamps the Smoke: trailer).` +
		`${lane && rebased ? ` Your branch is rebased onto master (now ${rebased.slice(0, 9)}).` : ''}` +
		` Why: ${why}. Checks (test/scope.mjs): ${need}. Playwright missing in this worktree: set PLAYWRIGHT_DIR to a checkout's node_modules that has it.` +
		` Only if a check cannot run here: deploy/ship.sh --no-smoke "why" (logged and named in the wake-up).`;
}

/** stamp HEAD with the trailer of a record that covers it (amend, same tree); returns the judge result */
export function stampAndCheck(cwd, base) {
	const r = judge(cwd, base, { useRecords: true });
	if (r.ok && r.by?.from === 'record') {
		const line = trailerLine(r.by.tree, r.by.names);
		git(cwd, ['commit', '--amend', '--no-edit', '--no-verify', '--allow-empty', '--trailer', line], { GIT_EDITOR: 'true' });
		r.stamped = line;
	}
	return r;
}

if ((() => { try { return realpathSync(process.argv[1]) === import.meta.filename; } catch { return false; } })()) {
	const a = process.argv.slice(2), cmd = a[0], opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
	const repo = path.resolve(opt('--repo', '.')), base = opt('--base', 'master'), lane = a.includes('--lane');
	try {
		const wt = git(repo, ['rev-parse', '--show-toplevel']);
		if (cmd === 'need') { const { need } = needOf(wt, base); console.log(need === 'all' ? 'all' : need.length ? need.join(' ') : 'none'); }
		else if (cmd === 'check' || cmd === 'stamp-and-check') {
			const r = cmd === 'check' ? judge(wt, base) : stampAndCheck(wt, base);
			if (r.ok) { if (r.stamped) console.log(`smoke gate: stamped HEAD with "${r.stamped.slice(0, 120)}"`); else if (r.by) console.log(`smoke gate: passed (Smoke: ${r.by.tree.slice(0, 9)})`); }
			else { console.error(`smoke gate: ${refusal(r, { wt, lane, rebased: lane ? git(wt, ['rev-parse', 'HEAD']) : '' })}`); process.exitCode = 1; }
		} else { console.error('usage: smoke-gate.mjs check|stamp-and-check|need [--repo DIR] [--base master] [--lane]'); process.exitCode = 2; }
	} catch (e) { console.error(`smoke gate: ${String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ')}`); process.exitCode = 2; }
}
