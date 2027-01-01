// Readers and small helpers for Claude Code transcripts (<config>/projects/<slug>/<id>.jsonl): names, previews, last message time,
// where a transcript lives. Moved out of chat.mjs 2026-11-26 (architecture roadmap, stage 7); the code is unchanged except that the
// account's config dir comes from setAccountDir() instead of chat.mjs's table.
import { existsSync, readFileSync, writeFileSync, readdirSync, renameSync, copyFileSync, unlinkSync, cpSync, rmSync, statSync, openSync, readSync, closeSync, appendFileSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stripReminders } from './reminders.mjs';
import { injected, previewLine, qtBody } from '../public/js/injected.js';
import { LINK, TAG } from '../public/js/inline-md.js';

const HOME = os.homedir();
let acctDir = () => null; // account name -> its config dir (null = the default ~/.claude), set by chat.mjs
export function setAccountDir(fn) { acctDir = fn; }

// A background session (claude --bg) also carries its name as `agent-name` lines in the transcript and as `name` in
// <config>/jobs/<short id>/state.json, which the agents view and /rename use. Rename both so build and Claude Code agree.
// the last name given with a rename (a custom-title line, from build or Claude Code's /rename), not the auto title
const userTitles = new Map(); // file -> { size, mtime, title }
const TITLE_MARK = Buffer.from('"type":"custom-title"'), AGENT_MARK = Buffer.from('"type":"agent-name"');
// Positions of `mark` in [from, to) of an open file, last first, read backwards in `chunk`-byte pieces (a transcript can be hundreds of MB).
function* marksBackward(fd, mark, from, to, chunk) {
	const ov = mark.length - 1;
	for (let hi = to; hi > from; hi = Math.max(from, hi - chunk)) {
		const lo = Math.max(from, hi - chunk), end = Math.min(to, hi + ov);
		const buf = Buffer.alloc(end - lo); const n = readSync(fd, buf, 0, buf.length, lo);
		for (let i = buf.lastIndexOf(mark); i >= 0; i = i > 0 ? buf.lastIndexOf(mark, i - 1) : -1) if (lo + i < hi) yield lo + i; // a hit starting at/after hi belongs to the previous piece
		if (n < 0) return;
	}
}
const tailOf = (fd, end) => { const n = Math.min(64, end), b = Buffer.alloc(n); readSync(fd, b, 0, n, end - n); return b; };
// the whole line holding byte `pos`
function lineAt(fd, pos, size) {
	let a = pos, b = pos; const step = 64 * 1024;
	for (; a > 0;) { const lo = Math.max(0, a - step), buf = Buffer.alloc(a - lo); readSync(fd, buf, 0, buf.length, lo); const k = buf.lastIndexOf(10); if (k >= 0) { a = lo + k + 1; break; } a = lo; }
	for (; b < size;) { const buf = Buffer.alloc(Math.min(step, size - b)); const n = readSync(fd, buf, 0, buf.length, b); const k = buf.indexOf(10, 0); if (k >= 0 && k < n) { b += k; break; } b += n; if (!n) break; }
	const out = Buffer.alloc(b - a); readSync(fd, out, 0, out.length, a); return out.toString('utf8');
}
// The last name given with a rename (a custom-title line). Scans from the end and stops at the first one, remembers the size it
// has seen so a grown file only scans what was appended (architecture review, 2026-11-25: it used to read the whole transcript,
// up to 400 MB, after every turn).
export function userTitle(file, chunk = 1 << 20) {
	if (!file) return null;
	let fd;
	try {
		const st = statSync(file), hit = userTitles.get(file);
		if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.title;
		fd = openSync(file, 'r');
		// grown only if the bytes before the old end are the ones seen then (a rewritten transcript can also come out longer)
		const grown = hit && st.size > hit.size && tailOf(fd, hit.size).equals(hit.tail); let title = grown ? hit.title : null;
		for (const pos of marksBackward(fd, TITLE_MARK, grown ? hit.size : 0, st.size, chunk)) {
			let t = null; try { t = JSON.parse(lineAt(fd, pos, st.size)).customTitle || null; } catch {}
			if (t !== null) { title = t; break; }
		}
		userTitles.set(file, { size: st.size, mtime: st.mtimeMs, title, tail: tailOf(fd, st.size) }); return title;
	} catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
function fileHas(file, mark, chunk = 1 << 20) {
	let fd; try { fd = openSync(file, 'r'); for (const _ of marksBackward(fd, mark, 0, statSync(file).size, chunk)) return true; return false; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}

export function mirrorAgentName(id, cwd, account, title) {
	try {
		const file = transcriptPath(id, cwd, account);
		if (file && fileHas(file, AGENT_MARK)) appendFileSync(file, JSON.stringify({ type: 'agent-name', agentName: title, sessionId: id }) + '\n');
	} catch (e) { console.error('agent-name', id.slice(0, 8), e.message); }
	try {
		const state = path.join(acctDir(account) || path.join(HOME, '.claude'), 'jobs', id.slice(0, 8), 'state.json');
		if (!existsSync(state)) return;
		const d = JSON.parse(readFileSync(state, 'utf8')); // state-ok: Claude Code's file, changed in place inside one try: a bad one is never written
		if (d.sessionId !== id && d.resumeSessionId !== id) return;
		Object.assign(d, { name: title, nameSource: 'user' });
		writeFileSync(state + '.build-tmp', JSON.stringify(d, null, 2)); renameSync(state + '.build-tmp', state);
	} catch (e) { console.error('job name', id.slice(0, 8), e.message); }
}

// ~/.claude/projects/<cwd with every non-alphanumeric as "-">/<id>.jsonl is how Claude Code files a
// transcript (test/cleanup.mjs relies on the same rule); a search stands in should that ever change.
export function transcriptPath(id, cwd, account) {
	const projects = path.join(acctDir(account) || path.join(HOME, '.claude'), 'projects');
	const guess = path.join(projects, String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
	if (existsSync(guess)) return guess;
	let dirs = []; try { dirs = readdirSync(projects); } catch { return null; }
	for (const d of dirs) { const p = path.join(projects, d, `${id}.jsonl`); if (existsSync(p)) return p; }
	return null;
}

// the same lookup without blocking the event loop (request paths)
export async function transcriptPathAsync(id, cwd, account, { unreadable = null } = {}) { // unreadable: what to answer when the projects folder cannot be listed (a prune must not read that as "gone")
	const projects = path.join(acctDir(account) || path.join(HOME, '.claude'), 'projects'), has = (p) => fsp.access(p).then(() => true, () => false);
	const guess = path.join(projects, String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
	if (await has(guess)) return guess;
	let dirs = []; try { dirs = await fsp.readdir(projects); } catch { return unreadable; }
	for (const d of dirs) { const p = path.join(projects, d, `${id}.jsonl`); if (await has(p)) return p; }
	return null;
}

// rename, or copy and delete when the two sides are on different filesystems (a test's /tmp data dir; EXDEV)
export function moveSync(src, dest) {
	try { renameSync(src, dest); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
	if (statSync(src).isDirectory()) { cpSync(src, dest, { recursive: true }); rmSync(src, { recursive: true, force: true }); }
	else { copyFileSync(src, dest); unlinkSync(src); }
}

let scratchDir = null;
export function setScratch(dir) { scratchDir = path.resolve(dir); }
// Sessions started from the Claude app (iPhone, claude.ai) through Remote Control get a version-5 UUID derived from the
// claude.ai session id; terminal sessions, `claude -p` jobs and build's own sessions get random version-4 ones (checked
// over every transcript of 2026-10-23..11-06: 26 v5, all app-started; 553 sdk-cli v4, all jobs).
export function isAppSession(id) { return String(id)[14] === '5'; }

export function projectName(cwd) {
	if (!cwd) return '';
	if (cwd === HOME) return 'Home';
	if (scratchDir && path.resolve(cwd) === scratchDir) return 'Scratch'; // same name the project picker uses
	const rel = path.relative(path.join(HOME, 'projects'), cwd);
	if (rel && !rel.startsWith('..')) return rel.split(path.sep)[0];
	const d = path.relative(path.join(HOME, 'docker'), cwd);
	if (d && !d.startsWith('..')) return d.split(path.sep)[0];
	return /^[A-Za-z]:[\\/]|\\/.test(cwd) ? cwd.split(/[\\/]+/).filter(Boolean).pop() || cwd : path.basename(cwd); // a Windows machine's folder (remote machines) on a POSIX server
}

// the job a scheduled or headless run belongs to (Ben, 2026-11-29: job runs in their own sidebar section), or null for a chat. A run
// opts in by name with `claude -p -n "job:<name>"`; otherwise it is marked by its transcript (SessionIndex's `auto`) and named by its
// folder (~/.local/state/memory-dream -> memory-dream). Build's own chats (meta.origin) never are, and neither is a run he has
// written to in build (meta.lastUserAt): it became a conversation.
export function jobOf(info, meta, cwd, storeHasChats = true) {
	if (meta?.origin || meta?.lastUserAt || !info) return null;
	const named = /^job:\s*(\S.{0,60})$/.exec(info.customTitle || '');
	if (named) return named[1].trim();
	// a `claude -p` run; or an Agent SDK session build has no record of (build's own chats always have one: 344 of 344 on 11-29;
	// the 8 without were memory-dream test runs, permission tests and demos driven by scripts)
	if (!(info.auto === 'cli' || info.auto === true || (info.auto === 'sdk' && !meta && storeHasChats))) return null; // no records at all (a lost or fresh meta.json): an SDK session is not guessed to be a job
	const p = projectName(cwd);
	return !p || p === 'Home' ? 'claude -p' : p;
}
// A job run's row title (Ben 2026-12-02 design review, P1-3): the job's own name when the run was named `job:<name>`, else the
// first prompt/summary without its markdown ("# Memory dream: nightly ..." -> "Memory dream: nightly ..."), whitespace collapsed.
export function jobTitle(job, info, fallback) {
	if (!job) return fallback;
	const named = /^job:\s*(\S.{0,60})$/.exec(info?.customTitle || '');
	if (named) return named[1].trim();
	const t = String(fallback || '').replace(/```[a-z]*/gi, ' ').replace(/^[\s#>*`_\-]+/gm, ' ').replace(/[`*]+/g, '').replace(/\s+/g, ' ').trim();
	return t || fallback || '';
}
// when the last user or assistant message in a transcript was written (ms), from its tail; null when none is found.
// Cached by mtime: bookkeeping lines change the mtime but not the answer, and the next read finds the same message.
const msgTimes = new Map(); // file -> { mtime, at }
export function lastMessageAt(file) {
	if (!file) return null;
	let fd;
	try {
		const st = statSync(file), hit = msgTimes.get(file); if (hit && hit.mtime === st.mtimeMs) return hit.at;
		fd = openSync(file, 'r'); let at = null;
		for (const want of [64 << 10, 1 << 20]) {
			const len = Math.min(st.size, want), buf = Buffer.alloc(len); readSync(fd, buf, 0, len, st.size - len);
			const lines = buf.toString('utf8').split('\n'); if (len < st.size) lines.shift();
			for (let i = lines.length - 1; i >= 0 && at === null; i--) {
				const l = lines[i]; if (!l.includes('"timestamp"') || !/"type":"(user|assistant)"/.test(l)) continue;
				try { const m = JSON.parse(l); if ((m.type === 'user' || m.type === 'assistant') && !m.isSidechain && m.timestamp) at = Date.parse(m.timestamp) || null; } catch {}
			}
			if (at !== null || len === st.size) break;
		}
		msgTimes.set(file, { mtime: st.mtimeMs, at }); return at;
	} catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

/* the first n characters of a line, as the reader counts them: a link is kept whole and only its label counts, so a long target
   neither takes the room of the words after it nor is cut in half. A target over 1000 characters is dropped to its label. */
export function cutLine(line, n) {
	if (line.length <= n) return line;
	let out = '', room = n, at = 0;
	for (const m of line.slice(0, n + 4000).matchAll(LINK)) {
		const before = line.slice(at, m.index);
		if (before.length >= room) break;
		out += before; room -= before.length; at = m.index + m[0].length;
		if (m[1].length > room) return out + m[1].slice(0, room);
		if (!m[0].endsWith(')')) return out + m[1]; // no end in sight: never part of a target
		out += m[0].length > 1000 ? m[1] : m[0]; room -= m[1].length;
	}
	return out + line.slice(at, at + room);
}

// a preview is the START of a message's LAST line (Ben, 2026-11-16: "the beginning of the last statement/newline"):
// the closing paragraph, list item or result line, without its markdown lead-in; fences, rules and lines of nothing but HTML tags
// don't count as lines, and a <details> fold that closes the message is skipped whole (its sources or notes are what the reader
// has to open), unless the message is only that
const NO_LINE = /^(`{3,}.*|~{3,}.*|-{3,}|\*{3,}|_{3,}|\|[\s:|-]+\|?)$/;
export const hasWords = (line) => Boolean(line) && !NO_LINE.test(line) && (line[0] !== '<' || line.replace(TAG, '').trim() !== '');
const LEAD = /^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/;
function foldStart(lines, i) { // the line of the <details> that the </details> ending line i closes; -1: none
	for (let depth = 0; i >= 0; i--) {
		if (lines[i].includes('details')) for (const m of lines[i].replace(/`[^`]*`/g, '').matchAll(/<(\/?)details\b/gi)) depth += m[1] ? 1 : -1;
		if (depth <= 0) return i;
	}
	return -1;
}
function lastLine(lines, folds) {
	for (let i = lines.length - 1; i >= 0; i--) {
		let line = lines[i];
		if (folds && /<\/details\s*>$/i.test(line)) {
			const at = foldStart(lines, i);
			if (at < 0) folds = false; else { i = at; line = lines[i].slice(0, Math.max(0, lines[i].search(/<details\b/i))).trim(); } // words before the fold on its own line
		}
		if (hasWords(line) && hasWords(line = line.replace(LEAD, ''))) return line;
	}
	return '';
}
export function tailText(t, n = 220) {
	const lines = String(t || '').split('\n').map((l) => l.trim());
	return cutLine((lastLine(lines, true) || lastLine(lines, false)).replace(/\s+/g, ' '), n);
}

// the last thing said in a transcript file: Claude's last words, or the user's last message if theirs came after. A message build
// put there itself (a status update, a wake-up: public/js/injected.js) reads as what it is, never "You: …"; `inj` is the session's
// record of those by uuid (lib/chat.mjs injRemember), the text's lead otherwise
export function tailPreview(file, inj = null) {
	let fd; try { fd = openSync(file, 'r'); } catch { return ''; }
	try {
		const size = statSync(file).size;
		for (const want of [96 << 10, 1 << 20]) {
			const len = Math.min(size, want), buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len);
			const lines = buf.toString('utf8').split('\n'); if (len < size) lines.shift(); // the first is cut
			for (let i = lines.length - 1; i >= 0; i--) {
				if (!lines[i].includes('"message"')) continue;
				let m; try { m = JSON.parse(lines[i]); } catch { continue; }
				if (m.isSidechain || m.isMeta || m.isCompactSummary) continue;
				const c = m.message?.content;
				if (m.type === 'assistant' && Array.isArray(c)) { const t = [...c].reverse().find((b) => b.type === 'text' && b.text?.trim()); if (t) return tailText(t.text); }
				if (m.type === 'user') {
					const t = typeof c === 'string' ? stripReminders(c) : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.map((b) => (b.type === 'text' ? stripReminders(b.text) : '')).find(Boolean) : null;
					if (t && !/^<(command|local-command|system-reminder|task-notification)/.test(t.trim())) { const r = inj?.[m.uuid], b = injected(t, Array.isArray(r) ? r[0] : null, Array.isArray(r) ? r[1] : null); return b ? tailText(previewLine(b)) : 'You: ' + tailText(qtBody(t)); } // a Quick thought: his words, not its wrapper (public/js/injected.js)
				}
			}
			if (len === size) break;
		}
		return '';
	} finally { closeSync(fd); }
}

