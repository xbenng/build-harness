// /rename with no name (Ben, 2026-11-18, task board: "renames a chat using Haiku with a short summary of the whole chat"):
// the whole transcript is boiled down to his messages and Claude's replies (no tool calls, results, thinking or reminders),
// fitted into a budget so the start, the middle and the end all count, and one small model call (RENAME_MODEL, default haiku,
// no tools, persistSession false so it leaves no transcript of its own) answers a short title that sums the chat up.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, cap } from './site.mjs'; import { qtBody } from '../public/js/injected.js';
import { runnerSpawner } from './runner.mjs'; // host mode: claude on the host (undefined otherwise)
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const LINE_MAX = 1_500_000; // a longer line is a pasted picture or a tool result: its base64 is cut out before parsing
const LINE_HUGE = 64 << 20; // past this a line is not read at all
const SKIP_USER = /^\s*<(command|local-command|system-reminder|task-notification|local-command-stdout)/;
const BUDGET = 24_000;      // characters of conversation given to the model
const MIN_EACH = 160;       // below this a message says nothing; past it the middle is sampled instead

// who said what in one transcript line, or null
export function turnOf(line) {
	if (line.length > LINE_HUGE || !line.includes('"message"')) return null;
	// a message with a big pasted picture still has his words: drop the picture's data, keep the rest
	if (line.length > LINE_MAX) line = line.replace(/"data":"[A-Za-z0-9+/=]{1000,}"/g, '"data":""');
	if (line.length > LINE_MAX) return null;
	let m; try { m = JSON.parse(line); } catch { return null; }
	if (m.isSidechain || m.isMeta || m.isCompactSummary) return null;
	const c = m.message?.content, out = [];
	if (m.type === 'user') {
		if (typeof c === 'string') { if (!SKIP_USER.test(c)) out.push(qtBody(c)); }
		else if (Array.isArray(c)) for (const b of c) if (b.type === 'text' && b.text && !SKIP_USER.test(b.text)) out.push(qtBody(b.text)); // a Quick thought: his words, not its wrapper
	} else if (m.type === 'assistant' && Array.isArray(c)) { for (const b of c) if (b.type === 'text' && b.text) out.push(b.text); }
	else return null;
	// pasted attachments' lines and the system reminders build appends are not what the chat is about
	const text = out.join('\n').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/^Attached file: .*$/gm, '').replace(/\s+\n/g, '\n').trim();
	return text ? { who: m.type === 'user' ? cap(USER_NAME) : 'Claude', text } : null;
}

export async function readTurns(file) {
	const turns = [];
	const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
	for await (const line of rl) { const t = turnOf(line); if (t) turns.push(t); }
	return turns;
}

const clipMid = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.ceil(n * 0.7))} … ${s.slice(-Math.floor(n * 0.3))}`);

// the conversation as one text within `budget` characters: every message clipped to an equal share; when even MIN_EACH a
// message does not fit, the first `head` and last `tail` are kept and the rest sampled evenly, with a note of how many were left out
export function digest(turns, budget = BUDGET, { head: nHead = 6, tail: nTail = 12 } = {}) {
	if (!turns.length) return '';
	let list = turns.map((t, i) => ({ ...t, i }));
	const room = (n) => Math.floor(budget / n) - 12;
	if (room(list.length) < MIN_EACH) {
		const ends = nHead + nTail, keep = Math.max(ends, Math.floor(budget / (MIN_EACH + 45))); // 45: the name, the gap and a "left out" note
		const head = list.slice(0, nHead), tail = list.slice(-nTail), mid = list.slice(nHead, -nTail), want = Math.max(0, keep - ends), picked = [];
		for (let k = 0; k < want && mid.length; k++) picked.push(mid[Math.floor((k + 0.5) * mid.length / want)]);
		list = [...head, ...[...new Set(picked)], ...tail];
	}
	const gaps = list.filter((t, k) => k && t.i > list[k - 1].i + 1).length + (list[0].i > 0 ? 1 : 0);
	const each = Math.max(MIN_EACH, Math.floor((budget - gaps * 32) / list.length) - 12);
	// a message shorter than its share leaves the rest to longer ones
	let spare = 0; for (const t of list) spare += Math.max(0, each - t.text.length);
	const long = list.filter((t) => t.text.length > each).length || 1, cap = each + Math.floor(spare / long);
	const out = []; let last = -1;
	for (const t of list) {
		if (t.i > last + 1) out.push(`[… ${t.i - last - 1} messages left out …]`);
		out.push(`${t.who}: ${clipMid(t.text.replace(/\n{3,}/g, '\n\n'), cap)}`); last = t.i;
	}
	return out.join('\n\n');
}

export const TITLE_SOFT = 24, TITLE_MAX = 32; // the sidebar row fits about 24 characters (Ben, 2026-12-04, "shorten names")
// the title cut at a word boundary to at most `max` characters (one long word is cut where it stands)
export function cutTitle(t, max = TITLE_MAX) {
	t = String(t || '').replace(/\s+/g, ' ').trim();
	if (t.length <= max) return t;
	const w = t.slice(0, max + 1).replace(/\s+\S*$/, '');
	const cut = (w && w.length <= max ? w : t.slice(0, max)).replace(/[\s,;:\-–—(]+$/, '');
	return cut.replace(/(?:[\s,]+(?:and|or|nor|but|for|of|to|in|on|at|by|with|the|a|an|from|into|onto|over|as|via|vs|per|&|\+))+$/i, '') || cut; // not "Northwind proposal update and"
}
// the title rules shared by the chat namer and the board's dispatcher ("short" field). Ben, 2026-12-08: titles name the topic or goal
// of the whole chat, never its latest step or status, and never "Topic: detail" (no colon, no dash as a separator).
export const TITLE_RULES = `a plain short noun phrase naming the topic or goal, at most ${TITLE_SOFT} characters (a hard ceiling of ${TITLE_MAX}); the distinctive thing first; NO colon, no "Topic: detail" or "Topic - detail" pattern, no dash of any kind used as a separator; no lead-in verb such as "Investigate", "Add", "Check if", "Find ways to" or "Fix"; no status or outcome words (done, shipped, stopped, fixed, waiting on, blocked, none found, results or counts); Title Case (capitalize every word except short joining words such as a, an, the, and, or, for, of, to, in, on, with, at, by, from, unless first or last; keep the exact case of names and acronyms such as iOS, HA, CSB, 400V); no quotes, no trailing full stop, no emoji; do NOT repeat the chat's folder or project name (the sidebar shows it in a chip next to the title). Examples: "Ingest data from bkxln8018 into the workspace" -> "bkxln8018 Data Ingest"; "Check if build is frozen on the MacBook" -> "Build Frozen on the Mac?"; "Investigate /rename no-argument auto-rename" -> "/rename Auto-Name"; "Add independent Haiku analysis to approval cards" -> "Haiku Check on Approval Cards"`;
const SYS = `You name chat conversations between ${USER_NAME} and Claude (an AI assistant that does coding and other work for them) for a list of chats in a sidebar.
You are given how the chat started (${cap(USER_NAME)}'s first message) and a sample of the whole conversation from start to end, condensed.
Write ONE short title that names the high-level topic or goal of the chat as a whole: what ${USER_NAME} wanted done or wanted to know. It must still fit when the chat is opened again weeks later.
- Do NOT describe the latest step, the current status or the outcome: never "Doing X, waiting on Y", "X done", "X stopped", "X: none found", "No trades today", "11 events" and the like.
- High level, but specific: keep the distinctive names that tell this chat apart from others (platform, device, product, app, company, person, part or model numbers, places: iOS, Mac, Northwind, Home Assistant, CSB, AirPods). Drop generic filler words before you drop a distinctive name.
- The last messages are usually a status report: they are not the topic. A follow-up, a fix or a side question within the same goal does not change the topic. Only if the chat moved on for good to a different goal, name that goal.
Rules: ${TITLE_RULES}; no "Chat about" / "Discussion of" lead-ins and no "chat" / "conversation" at the end.
Bad -> good: "Zesta chews research stopped" -> "Zesta Chews Research"; "Meeting brief: none found" -> "Meeting Brief Prep"; "Tailwind order shipped, UPS" -> "Tailwind Order Tracking"; "Robinhood: no trades today" -> "Daily Robinhood Trades"; "Today's calendar: 11 events" -> "Today's Calendar"; "Desktop header: remove Shell" -> "Shell Button on Desktop Header"; "Northwind: optioned system?" -> "Northwind Optioned System"; "Widgets: iOS mockup and build" -> "iOS Widgets" (not "Widget Workshop": iOS is what sets it apart).
Answer with the title only, on one line.`;

// the model's answer as a title (cut to TITLE_MAX at a word boundary, no second model call), or null
export function cleanTitle(said) {
	let t = String(said || '').split('\n').map((s) => s.trim()).find(Boolean) || '';
	t = t.replace(/^(?:\*\*)?(?:(?:chat|conversation|suggested)\s+)?(?:title|name)\s*:\s*/i, '').replace(/^\*+|\*+$/g, '').replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '').replace(/[.。]+$/, '').trim();
	t = noSeparators(t);
	t = cutTitle(titleCase(t));
	return t || null;
}
// Title Case (Ben, 2026-12-08: "make sure that the titles capitalize as a title"): every word capitalized except short joining words
// (not first or last); a word that already has a capital, a digit or a symbol at its start is left exactly as it is (iOS, HA, 400V,
// bkxln8018, /rename, Wi-Fi), so only plain lower-case words change. Hyphenated parts each follow the same rule.
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'nor', 'but', 'for', 'of', 'to', 'in', 'on', 'at', 'by', 'from', 'with', 'into', 'onto', 'over', 'as', 'via', 'vs', 'per', '&', '+']);
export function titleCase(t) {
	const words = String(t || '').split(' ');
	const one = (w, edge) => (SMALL.has(w) && !edge ? w : w[0].toUpperCase() + w.slice(1));
	return words.map((w, i) => {
		const edge = i === 0 || i === words.length - 1;
		// opening bracket or quote, a word of lower-case letters (any script; ' and ’ inside; hyphenated parts), closing punctuation
		const m = /^([("'“‘]*)(\p{Ll}[\p{Ll}'’-]*?)([?!.,;:)"'”’]*)$/u.exec(w);
		if (!m) return w; // a name, acronym, number, path or anything else: as written
		return m[1] + m[2].split('-').map((p, k) => (p ? one(p, edge && k === 0) : p)).join('-') + m[3];
	}).join(' ');
}

// "Topic: detail", "Topic - detail" and "Topic — detail" made one phrase (the prompt forbids them; this catches a slip). A colon in a
// time or a URL (no space after it) and a hyphen inside a word stay.
const SEP = /\s*:\s+|\s+[-–—]+\s+|\s*[–—]\s*/g;
export const hasSeparator = (t) => /:\s|\s[-–—]+\s|[–—]|:$|^\s*-|\s-$/.test(String(t || ''));
export function noSeparators(t) {
	return String(t || '').replace(SEP, ' ').replace(/^[\s\-–—]+|[\s:\-–—]+$/g, '').replace(/\s{2,}/g, ' ').trim();
}

export async function askModel(prompt, { env, cwd, model, system = SYS, what = 'Naming', timeoutMs = 60_000 }) {
	const q = query({ prompt, options: { cwd, env, model, tools: [], allowedTools: [], maxTurns: 1, persistSession: false, settingSources: [], systemPrompt: system, permissionMode: 'default', mcpServers: {}, strictMcpConfig: true, spawnClaudeCodeProcess: runnerSpawner() } }); // no MCP: without strictMcpConfig every naming/summary call started every claude.ai connector (MCP review, 2026-11-28)
	let said = '';
	const run = (async () => { for await (const m of q) if (m.type === 'result') { if (m.subtype !== 'success' || m.is_error) throw Object.assign(new Error(`${what} failed: ${String((m.is_error && m.result) || m.errors?.join('; ') || m.subtype).slice(0, 200)}`), { status: 502 }); said = m.result || ''; } })();
	try { await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`${what} timed out.`), { status: 504 })), timeoutMs).unref())]); }
	finally { try { q.close?.(); } catch {} }
	return said;
}

// what a board note or guard adds after the thought (lib/board.mjs dispatchNote/guardNote/FOLLOW_UP): not what the chat is about
const BOARD_TAIL = /\n\s*\((?:From \S+ task board|The board could not tell|Their thought says|Tasks in .{1,80}? need their OK)[\s\S]*$/;
export const withoutBoardNote = (text) => String(text || '').replace(BOARD_TAIL, '').trim();
const FIRST_MAX = 2500; // characters of the first message shown on its own
const KEEP = 'KEEP';

// A title for the transcript at `file`; throws when there is nothing to name or the model gave nothing usable.
// The model sees the first message on its own, then the rest sampled from start to end (fewer of the last messages than a summary
// gets: those are mostly a status report). keep: true is the topic check of a chat already named (lib/shorttitle.mjs): the model
// answers KEEP unless the topic really changed, and then this returns null (as it does for the same title again).
export async function nameChat(file, { env, cwd, current, project, keep = false, model = process.env.RENAME_MODEL || 'haiku', ask = askModel } = {}) {
	const me = cap(USER_NAME);
	const turns = (await readTurns(file)).map((t) => (t.who === me ? { ...t, text: withoutBoardNote(t.text) } : t)).filter((t) => t.text);
	const at = turns.findIndex((t) => t.who === me);
	if (at < 0) throw Object.assign(new Error('There is nothing in this chat to name it by yet.'), { status: 409 });
	const first = turns[at], rest = turns.filter((t, i) => i !== at);
	const broken = keep && current && hasSeparator(current);
	const ask1 = keep && current && !broken
		? `Its current title: ${current}\nKeep that title unless the chat is now mostly about a different goal than the one the title names. A new step, a status change, a follow-up, a fix, a side question, or a better or shorter wording of the same topic is NOT a reason to change it. If the current title still names the chat's main topic, answer exactly the one word ${KEEP} and nothing else.\nOnly if the goal really changed, answer the new title alone (keeping the distinctive names).`
		: `${current ? `Its current title (a first guess; replace it if it names a step, a status or an outcome, or breaks the rules): ${current}\n` : ''}The title:`;
	const prompt = `${project ? `The chat's folder (shown in a chip beside the title, so do not repeat it in the title): ${project}\n` : ''}How the chat started (${me}'s first message):\n"""\n${clipMid(first.text.replace(/\n{3,}/g, '\n\n'), FIRST_MAX)}\n"""\n\n${rest.length ? `The whole conversation (${turns.length} messages, condensed, first message left out):\n"""\n${digest(rest, BUDGET - FIRST_MAX, { head: 4, tail: 6 })}\n"""\n\n` : ''}${ask1}`;
	const said = await ask(prompt, { env, cwd, model });
	const line = String(said || '').trim().split('\n')[0] || '';
	// the topic check keeps the title on KEEP (also "KEEP - ..." or a KEEP inside a sentence) and on an answer too long to be a title
	// (the model explaining itself instead: "The topic is still the work mailbox ...")
	if (keep && (new RegExp(`\\b${KEEP}\\b`).test(line) || /^\W*keep(?:\W*$|\s*[:–—]|\s+-)/i.test(line) || line.replace(/[*"'`]/g, '').length > TITLE_MAX + 8)) return null;
	const title = cleanTitle(said);
	if (!title) throw Object.assign(new Error('The model did not suggest a name.'), { status: 502 });
	if (keep && current && title.toLowerCase() === String(current).trim().toLowerCase()) return null;
	return title;
}

// get_chat_summary (buildctl, Ben, 2026-11-18, task board: "add a get chat summary tool"): the same condensed transcript,
// a bigger budget, and the small model writes a short summary instead of a title. Read-only: nothing is renamed or sent.
const SUM_BUDGET = 60_000;
const SUM_SYS = `You summarize chat conversations between ${USER_NAME} and Claude (an AI assistant that does coding and other work for them) for another assistant that needs to know what a chat is about without reading it.
You are given the whole conversation, condensed (tool calls and their output are left out, long messages are clipped, and on long chats some middle messages are left out).
Write a compact summary in plain text or simple markdown bullets:
- what ${USER_NAME} asked for, and how that changed over the conversation;
- what was done or decided (files, branches, outcomes that matter), and what was found;
- where it stands now: finished, in progress, blocked, or waiting on ${USER_NAME} (and on what), and any open question or next step.
Be concrete and factual, name projects, files and things by name, and do not invent anything that is not in the conversation. No preamble such as "This conversation"; start with the substance. At most about 250 words unless asked for more.`;

// a summary of the transcript at `file`: { summary, messages, model }; throws when there is nothing to sum up
export async function summarizeChat(file, { env, cwd, title, focus, model = process.env.SUMMARY_MODEL || process.env.RENAME_MODEL || 'haiku', ask = askModel } = {}) {
	const turns = await readTurns(file);
	if (!turns.length) throw Object.assign(new Error('There is nothing in this chat to summarize yet.'), { status: 409 });
	const f = String(focus || '').trim().slice(0, 500);
	const prompt = `${title ? `The chat's title: ${title}\n` : ''}The conversation (${turns.length} messages):\n"""\n${digest(turns, SUM_BUDGET)}\n"""\n\n${f ? `Focus the summary on this: ${f}\n\n` : ''}The summary:`;
	const summary = String(await ask(prompt, { env, cwd, model, system: SUM_SYS, what: 'Summarizing', timeoutMs: 120_000 }) || '').replace(/^\s*(?:#+\s*)?(?:\*\*)?summary(?:\*\*)?(?:\s*:\s*(?:\*\*)?|\s*\n)\s*/i, '').trim();
	if (!summary) throw Object.assign(new Error('The model gave no summary.'), { status: 502 });
	return { summary, messages: turns.length, model };
}
