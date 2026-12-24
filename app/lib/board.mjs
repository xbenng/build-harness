// Task board (Ben, 2026-11-16/17): quick thoughts in, a dispatcher sorts them, cards follow the chats that do the work.
// Prototype and wording: workspace/pages/build-task-board. One card per TASK, not per chat.
//
//   inbox   a thought on its way, never parked: being sorted, counting down to its automatic start (BOARD_AUTO_MS), or waiting for a free chat slot (starts the moment one frees); or a digest item
//   doing   dispatched: a chat is working on it
//   need    blocked on Ben: its chat is asking him something (a thought of his never stops here before it has a chat, except when
//           its start failed or he held it back himself)
//   review  a dispatched card whose chat's last line did not close it (Not merged, Not done, Merged in a ship project, or no status line)
//   done    an answered question, a reviewed task, or a thought he said "Not now" to
//
// The dispatcher is one small model call per thought (BOARD_MODEL, default haiku; BOARD_TRIAGE=rules uses keyword rules,
// for tests and as the fallback when the call fails: a failed call starts the thought by the rules, it never parks it).
// EVERY quick thought of his starts a conversation (Ben, 2026-11-17: "make sure all quick thoughts result in a conversation being started.
// The dispatcher should be a thin layer that checks whether a thought is relevant enough to tack onto an existing session, and sorts it
// appropriately. Starting a conversation on Home does not need permission"). The dispatcher only decides WHERE: an open chat whose own work
// the thought clearly continues (relevance "high", re-checked by reuseBlock()), else a new chat in the most likely project (or Home).
// What used to hold a thought in Needs you before any chat existed is now said to the chat instead (guardNote()): risky words (RISKY,
// on his own words) = do the safe parts, ask him with a question card before the risky step; unclear = ask him its one question first;
// a project with `auto: false` (never Home) = look and plan, ask before changing anything. Its question card moves the card to Needs you.
// No types (2026-11-19, Ben: "drop the types"): the dispatcher no longer labels a thought question / task / risky / unclear or code / other
// work. Every chat gets one note (dispatchNote()) and works out what it is; the card moves by its last status line (closes()). The
// dispatcher reads the 25 most recent chats with their summaries (warmSums()) and may hand a thought to one on the same topic.
// It starts after AUTO_MS (a short cancel window; 0 = at once), only waiting for a free slot when the limit on chats working at once is
// reached. Digest items (`source` other than "thought") wait in the Inbox until he taps "Make it a task".
import { chatLink } from './applink.mjs';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { runnerSpawner } from './runner.mjs'; // host mode: claude on the host (undefined otherwise)
import { randomUUID } from 'node:crypto';
import { ProjectsFile } from './projects-file.mjs';
import { PUBLIC_ORIGIN, USER_NAME } from './config.mjs';
import { accountHint, USER_S, cap } from './site.mjs';
import fs from 'node:fs/promises';
import { mkdirSync, readFileSync, statSync } from 'node:fs'; import { loadState } from './store.mjs'; // loadState: board.json is never saved over when it cannot be read
import path from 'node:path'; import { cardAnswer } from './concierge.mjs'; import { TITLE_RULES } from './autoname.mjs'; import { shortOf, shortFromText } from './shorttitle.mjs';
import { projectFor, folderName } from './default-folder.mjs';
import { searchFor, mergeFound, guessPrior, handOff } from './board-route.mjs'; import { machineCatalog, machinesLine, askedMachine, pickedMachine, settleMachine, checkOnMachine } from './board-machines.mjs'; // the router's search stage (Ben, 2026-12-11)
import { ACCOUNTS, DEFAULT_ACCOUNT, accountEnv, maxWorking } from './chat.mjs';

// AUTO_MS: cancel window before an auto dispatch. 0 (the default since Ben, 2026-11-16: "no wait time") starts it at once.
const MAX_ASKS = 2; // an old card he answered this many times: its chat is not told to ask him again
const AUTO_MS = Math.max(0, Number(process.env.BOARD_AUTO_MS ?? 0) || 0), MAX_CARDS = 400, INGEST_MS = 30_000;
// Deliberately narrow (Ben's first real thought, "move the model selector in line with the text box", was held for the word "text";
// 2026-11-17 "loosen the needs me rules"): phrases, not bare words, that nearly always mean destroying data outside git, spending money,
// reaching another person or shipping. Code work inside a project (delete a file, send a toast, the email parser, purge the cache) is on a
// branch and starts by itself. Since 2026-11-19 only his words count (no model label), for questions too. `deploy` only holds outside a `ship` project (riskyWord()).
export const RISKY = new RegExp([
	String.raw`rm -rf`, String.raw`force[- ]push(es|ed|ing)?`, String.raw`git push`, String.raw`push(es|ed|ing)? (it |this |that |them |the \w+ )?to (origin|github|gitlab|the remote|remote|prod(uction)?)`,
	String.raw`(delete|erase|wipe|drop|destroy|purge|nuke)\s+(all\s+|the\s+|my\s+|his\s+|every\s+|old\s+|of\s+|production\s+|prod\s+|live\s+)*([\w-]+\s+){0,2}(data|database|db|tables?|backups?|accounts?|repos?|repositor(y|ies)|emails?|e-mails?|inbox|messages?|photos?|users?|snapshots?|volumes?|disks?|vms?|containers?|buckets?|everything)`,
	String.raw`factory reset`, String.raw`format (the |my )?(disk|drive|nas)`,
	String.raw`buy`, String.raw`sell`, String.raw`purchase`, String.raw`pay (for|the|my|him|her|them|off|\$)`, String.raw`(transfer|wire|send) (the |some )?(money|funds|\$)`, String.raw`(place|submit) (an? |the )?(order|trade)`,
	String.raw`tweet`, String.raw`publish`, String.raw`post (it |this |that )?(on|to) (twitter|x|slack|linkedin|reddit|facebook|instagram|discord|hn|hacker news)`,
	String.raw`(send|e-?mail|text|message|dm|reply to|write to|call) (him|her|them|my \w+|everyone|the team|the client|the customer|[\w.+-]+@[\w.-]+)`,
	String.raw`send (an? |the |that |this |my )?(e-?mail|message|text|dm|reply|invoice|letter|newsletter)`,
	String.raw`send .{0,40}\bto (him|her|them|my \w+|everyone|the team|the client|[\w.+-]+@[\w.-]+)`,
	String.raw`deploy(s|ed|ing)?`,
].map((x) => `\\b(${x})\\b`).join('|'), 'i');
const DEPLOY = /^deploy/i;
// "email Sean", "text Mum", "and then ping Alex": a capitalised name right after the verb, where a clause starts (case matters here)
const PERSON = /(?:^|[.,;:!?]\s*|\b(?:and|then|please|pls|also)\s+)((?:[Ee]-?mail|[Tt]ext|[Mm]essage|DM|[Dd]m|[Pp]ing|[Cc]all|[Ww]rite to|[Rr]eply to) [A-Z][a-z]+)\b/;
// the phrase in his words that holds a thought for his OK, or null. `ship`: the project may deploy by itself, so "deploy" does not hold.
export function riskyWord(text, { ship = false } = {}) {
	const re = new RegExp(RISKY.source, 'gi');
	for (const m of String(text || '').matchAll(re)) { if (ship && DEPLOY.test(m[0])) continue; return m[0]; }
	return PERSON.exec(String(text || ''))?.[1] || null;
}
/* How a card ends (2026-11-19, Ben: "drop the types"): every chat gets the same note (dispatchNote()) and ends its final message
   with one status line, and the board moves the card by that line alone: "Answered: …", "Done: …", "Merged: …" (outside a `ship`
   project) and "Merged and deployed: …" go to Done; anything else, or no status line, goes to Review. */
export const ANSWERED = /^[\W_]*answered\b[\s*_]*:/i;
export const MERGED = /^[\W_]*merged\b[\s*_]*:/i;
// a `ship` project's card only closes when the line also says it is live: "Merged and deployed: …"
export const SHIPPED = /^[\W_]*merged and deployed\b[\s*_]*:/i;
export const DONE = /^[\W_]*done\b[\s*_]*:/i;
// c.kind "question" and c.work: cards dispatched before the types were dropped finish under the rule they were started with
export function closes(c, line) {
	line = line || '';
	if (c.kind === 'question') return true;
	if (c.work === 'other') return DONE.test(line);
	if (c.work === 'code') return (c.ship ? SHIPPED : MERGED).test(line);
	return ANSWERED.test(line) || DONE.test(line) || SHIPPED.test(line) || (!c.ship && MERGED.test(line));
}
/* What a Review card waits for (architecture review, 2026-11-25), set by the task's kind when it enters Review. An "Answered:" to a
   follow-up never closes it.
   'done'   = a non-code task: a later "Done:" closes it. An old card typed `work: 'other'`, a "Not done: …" line, or a chat whose folder
              is not in a git repository (`c.repo === false`, found at dispatch: code work there is impossible, so its ending is Done:).
   'merged' = code work: "Merged:" or "Merged and deployed:". An old card typed `work: 'code'`, a line that talks about merging
              ("Not merged: …", "Merged, not deployed: …", "Merged: …" in a ship project), or no status line in a git repository.
   'any'    = not known (no status line, repository not known): any closer but Answered, as closes() would. */
const NOT_DONE = /^[\W_]*not done\b/i, ABOUT_MERGE = /^[\W_]*(not merged|merged)\b/i;
export function reviewNeeds(c, line) {
	line = line || '';
	if (c?.work === 'other') return 'done';
	if (c?.work === 'code') return 'merged';
	if (NOT_DONE.test(line)) return 'done';
	if (ABOUT_MERGE.test(line)) return 'merged';
	return c?.repo === false ? 'done' : c?.repo === true ? 'merged' : 'any';
}
export function closesReview(c, line) {
	line = line || '';
	if (c.reviewNeeds === 'done') return DONE.test(line);
	if (c.reviewNeeds === 'merged') return MERGED.test(line) || SHIPPED.test(line);
	return closes(c, line) && !ANSWERED.test(line); // 'any', or a card from before reviewNeeds was stored
}
// is this folder inside a git checkout (a .git folder, or a worktree's .git file, in it or a parent)? null = the disk did not answer in
// time (the workspace is on a NAS: a stalled mount must not hold a dispatch)
export async function inRepo(dir, ms = 1500) {
	if (!dir) return null;
	const walk = (async () => {
		for (let d = path.resolve(dir), k = 0; k < 64; k++) {
			try { await fs.access(path.join(d, '.git')); return true; } catch {}
			const up = path.dirname(d); if (up === d) return false; d = up;
		}
		return false;
	})();
	let t; const late = new Promise((r) => { t = setTimeout(() => r(null), ms); t.unref?.(); });
	try { return await Promise.race([walk, late]); } finally { clearTimeout(t); }
}
/* Ask and wait (Ben, 2026-11-18: "if a chat has open questions, or Ben's input would help, it should ask him directly and wait.
   Don't assume he isn't monitoring the chat"; "dispatch should almost always open a chat, but that chat should be able to block").
   Every dispatch note says this instead of the old "he is not watching; state your assumption and get on with it". Trimmed 2026-12-10 (Ben: "trim the dispatch one"): card mechanics are in the Phone note. */
export const ASK_WAIT = `${cap(USER_NAME)} may well be following this chat: when something is unclear or their input would change the result, ask with a question card instead of guessing, and do that part only after they answer. Start on what is clear meanwhile.`;
// the board sends the push when a card finishes (held and combined, see notify()); a chat that also ran `notify` doubled it
const NO_NOTIFY = ` Do not run \`notify\` or notify ${USER_NAME} any other way: the board tells them when you finish.`;
// pushes wait this long so a chat he has open, a card that moves on, or several cards at once make one push or none (Ben, 2026-11-17: "so noisy")
const PUSH_HOLD = Number(process.env.BOARD_PUSH_HOLD_MS) || 30000;
const ASKS = /\?\s*$|^(what|how|why|where|who|when|which|is|are|was|were|does|did|do|can you (find|tell|check)|could you (find|tell|check))\b/i;
export const SHIP_MAX = 3000;
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
/* Model and effort for a dispatched chat (2026-11-18, task board: "the concierge and dispatch should be able to select the model").
   null = the profile's "Model for new chats" (chat.modelFor) / Claude Code's own effort, as before. A choice is a value of the
   picker's rows (chat.models: opus, sonnet, haiku, fable, claude-opus-4-8…). His own words ("use haiku", "on opus at high effort",
   modelWords()) win over the dispatcher's guess; a model the concierge or a POST passes explicitly wins over both (pickFor()). */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Only a direct order in its own trailing clause counts ("…, use opus", "…. Run it on sonnet at high effort", "…, high effort"):
// thoughts here are often ABOUT models ("make the dispatcher use haiku instead of sonnet", "a low effort fix"), and those are left to the dispatcher.
const MW = String.raw`(opus|sonnet|haiku|fable)`, EW = String.raw`(low|medium|high|max(?:imum)?|extra[- ]high|x-?high)\s+effort`;
const TAIL_MODEL = new RegExp(String.raw`(?:^|[,;.!?(]\s*)(?:and\s+|please\s+)?(?:use|using|run (?:it |this )?on|on)\s+(?:the\s+)?${MW}(?:\s+model)?(?:\s*(?:,|at|with|and)?\s*${EW})?(?:\s+please)?[\s.!)]*$`, 'i');
const TAIL_EFFORT = new RegExp(String.raw`(?:^|[,;.!?(]\s*)(?:and\s+|please\s+)?(?:at\s+|with\s+|use\s+)?${EW}(?:\s+please)?[\s.!)]*$`, 'i');
const normEffort = (e) => { e = e ? e.toLowerCase().replace(/^maximum$/, 'max').replace(/^(extra[- ]high|x-?high)$/, 'xhigh') : null; return EFFORTS.includes(e) ? e : null; };
export function modelWords(text) {
	const s = String(text || '').trim(), m = TAIL_MODEL.exec(s), e = m ? null : TAIL_EFFORT.exec(s);
	return { model: m ? m[1].toLowerCase() : null, effort: normEffort(m ? m[2] : e?.[1]) };
}
// a model value the picker knows (case-insensitive), or null; 'default' / '' = null
export function pickModel(v, rows = []) {
	const s = String(v ?? '').trim().toLowerCase(); if (!s || s === 'default' || s === 'null') return null;
	const hit = rows.find((r) => String(r.value).toLowerCase() === s && r.value !== 'default');
	if (hit) return hit.value;
	return rows.length ? null : /^(opus|sonnet|haiku|fable)$/.test(s) ? s : null; // no list yet (first boot): the four aliases only
}
// an effort level that model has (Haiku 4.5 has none), or null
export function pickEffort(v, model, rows = []) {
	const s = String(v ?? '').trim().toLowerCase(); if (!EFFORTS.includes(s)) return null;
	const r = model && rows.find((x) => x.value === model);
	if (r && (r.noEffort || (Array.isArray(r.efforts) ? !r.efforts.includes(s) : true))) return null;
	return s;
}
// the chat's final reply in full (the board's push takes its gist); null when the chat is not in memory
function finalReply(v) {
	const ev = v?.events || [];
	for (let i = ev.length - 1; i >= 0 && i > ev.length - 80; i--) {
		const e = ev[i];
		if (e.t === 'assistant' && !e.parent) { const b = [...(e.blocks || [])].reverse().find((x) => x.type === 'text' && x.text?.trim()); if (b) return b.text; }
		if (e.t === 'user') return null;
	}
	return null;
}
const STATUS_LINE = /^[\W_]*((merged and deployed|merged, not deployed|merged|not merged)\b[\s*_]*[:,]|(done|not done|answered)\b[\s*_]*:)/i;
// plain lines of a markdown reply: no code, tables, rules or markup; the status line is returned apart
export function replyLines(text) {
	const out = []; let status = null, fence = false;
	for (let l of String(text || '').split('\n')) {
		if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
		if (fence || /^\s*\|/.test(l) || /^\s*([-*_=]\s*){3,}$/.test(l)) continue;
		l = l.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '').trim();
		if (!l) continue;
		// only a status line that ENDS the reply counts (closes() reads the last line too); an earlier one is ordinary text
		if (STATUS_LINE.test(l)) { if (status) out.push(status); status = l; continue; }
		if (status) { out.push(status); status = null; }
		out.push(l);
	}
	return { lines: out, status };
}
// "Summary", "What changed:" and the like say nothing on a lock screen
const FILLER = /^(summary|what changed|changes|done|result|tests?|testing|what i tested)\W*$/i;
export function pushText(c, reply) {
	const project = c.proposal?.projectName || (c.project ? path.basename(c.project) : 'Home'), task = clip(c.title || 'task', 70);
	const { lines, status: st0 } = replyLines(reply), gist = lines.filter((l) => !FILLER.test(l));
	// a card started before the types were dropped (c.work set): only the status line its kind of work was asked for counts, as
	// closes() does, so the push never says "Done" for a code card that went to Review. Since then any status line counts.
	const status = st0 && c.work && c.kind !== 'question' && (c.work === 'other') !== /^[\W_]*(not )?done\b/i.test(st0) ? null : st0;
	// the outcome is a word or the reason, never branch names or commit hashes (Ben, 2026-11-17: "fix a, b merged x y: not helpful")
	const reason = (st) => clip(String(st).replace(/^[\W_]*[^:]*:\s*/, ''), 140);
	let kind, outcome;
	if (c.kind === 'question' || ANSWERED.test(status || '')) { kind = 'answer'; outcome = 'Answered'; }
	else if (SHIPPED.test(status || '')) { kind = 'live'; outcome = 'Live now'; }
	else if (MERGED.test(status || '') && c.ship) { kind = 'review'; outcome = 'Merged, not live'; } // a ship card closes only when live
	else if (MERGED.test(status || '')) { kind = 'merged'; outcome = 'Merged'; }
	else if (status && /^[\W_]*merged, not deployed/i.test(status)) { kind = 'review'; outcome = 'Merged, not live: ' + reason(status); }
	else if (DONE.test(status || '')) { kind = 'done'; outcome = 'Done'; }
	else if (status && /^[\W_]*not done\b/i.test(status)) { kind = 'notdone'; outcome = 'Not done: ' + reason(status); }
	else if (status) { kind = 'failed'; outcome = 'Not merged: ' + reason(status); }
	else { kind = 'review'; outcome = 'Ready for review'; }
	// an answer gets more room: it IS the content; a task's gist is what it did
	// a one-line answer may be all in its status line
	const lines2 = gist.length || kind !== 'answer' || !status ? gist : [reason(status)];
	let said = ''; for (const l of lines2) { if (said.length > (kind === 'answer' ? 260 : 180)) break; said += (said ? ' ' : '') + l; }
	const body = [outcome, clip(said, kind === 'answer' ? 320 : 220)].filter(Boolean).join('\n');
	// one line for a combined push: what it did (its first sentence), or why it stopped
	const first = (/^(.{24,}?[.!?])(\s|$)/.exec(said) || [null, said])[1];
	// no emoji (Ben, 2026-11-17): the outcome is said in words, then what it did
	const line = `${task} (${project}): ${clip(kind === 'failed' || kind === 'notdone' || /^Merged, not/.test(outcome) || !first ? outcome : `${outcome}. ${first}`, 150)}`;
	return { kind, project, task, outcome, line, title: `${project}: ${task}`, body };
}

/* The one note every dispatched chat gets (2026-11-19, Ben: "drop the types"). The dispatcher no longer labels a thought question,
   task, risky or unclear, or code or other work: the chat works out which it is and ends with the matching status line (closes()).
   proj: the catalog row of where it runs ({merge, ship}); ok: he tapped Go ahead on a card held for a risky phrase of his, which
   approves what the thought itself explicitly asks for. */
export function dispatchNote(proj = {}, { ok = false } = {}) {
	const ship = proj?.ship, steps = typeof ship === 'string' && ship ? ` Project steps: ${ship}` : '';
	const code = ship
		? `test your work properly. Once the tests pass, ${USER_NAME} has approved that you merge it into the main branch and deploy it yourself, without waiting for their review; if the tests fail or you could not test it, do not merge or deploy: stop and say why. Last line: "Merged and deployed: <branch> into <main branch>, live <commit>", "Merged, not deployed: <reason>" or "Not merged: <reason>".${steps}`
		: proj?.merge === false
			? `do not merge: stop when the work is ready for their review. Last line: "Not merged: ready for review" or "Not merged: <reason>".`
			: 'when its tests or checks pass, merge your branch into the repository\'s main branch yourself (main or master, locally), then remove your worktree. Leave it unmerged if the checkout holding the main branch has uncommitted changes, if there are conflicts you cannot resolve with confidence, or if the checks fail. Never rewrite history, never force anything. Last line: "Merged: <branch> into <main branch>" or "Not merged: <reason>".';
	const out = `${ship ? 'Apart from deploying tested work as above, do' : 'Do'} not push, deploy, send, post, publish, buy, book, pay for or delete anything outside this machine${ok ? ` beyond what the thought itself explicitly asks for, which they have approved` : `; if the thought asks for that, prepare it and ask them with a question card before that step`}.`;
	return `(From ${USER_S} task board. Work in this folder only. Work out what they are asking for:
- A question: answer it directly and briefly without changing any files or settings. Last line: "Answered: <the answer in one line>".
- A change to code in a git repository: work on a new branch or worktree, never on the checked-out branch; ${code}
- Anything else (research, writing, planning, organising, admin): put the result in a file in this folder (or in your reply when it is short) and give its full path (absolute or ~/) in your final message, above the status line. If this folder is a git repository, never leave files in its checked-out branch: commit them on a branch or worktree of their own. Ask them with a question card before deleting, moving or overwriting any of their own files. Last line: "Done: <one line on what you did or produced>" or "Not done: <reason>".
${out} ${ASK_WAIT}${NO_NOTIFY} End with a short summary of what you did; the very last line of your final message must be one of the status lines above, as plain text: the board moves the card by that line.)`;
}
/* Tacking a thought onto an open chat (Ben, 2026-11-17: "a thin layer that checks whether a thought is relevant enough to tack onto an
   existing session"; 2026-11-19: "dispatch should take a good look at each of the recent chats using the summary tools, up to past 25",
   and the bar loosened from "a plain follow-up" to "the same topic"). candidates(): the CAND_MAIN most recent chats of the main list,
   whatever started them (terminal, Remote Control, build), plus main-list chats the board started or finished in the last day. Per
   chat the dispatcher sees its state, how long ago it last spoke, its whole-chat summary (kept warm in the background, warmSums()),
   its last reply line, the board task behind it, and canTake (only chats build started can be given a thought). They help it place
   a thought in the right project; it names a chat only on that chat's topic with relevance "high", and reuseBlock() then refuses the
   pick when the chat is in another project or account, busy (working, asking, messages queued, background tasks: two cards would
   follow one chat and take each other's result), started outside build, archived, or in voice/meeting mode; the card says why.
   A chat HE picks on the card (action "target") is never second-guessed. */
const CAND_MAIN = 25, CAND_BOARD = 6, CAND_DAY = 86400_000;
// summaries: re-checked every SUM_MS; a chat is summarised once it has been quiet SUM_QUIET; at most SUM_CHARS of each reach the dispatcher
const SUM_MS = Number(process.env.BOARD_SUM_MS) || 60_000, SUM_QUIET = 45_000, SUM_CHARS = 1000;
// cost bounds (review 2026-11-19): a chat build does not run (terminal, Remote Control, `claude -p` jobs: build cannot tell it is mid-turn)
// is summarised again at most every SUM_GAP; a failed one is tried again after SUM_RETRY; at most SUM_DAY summaries a day in all
const SUM_GAP = 15 * 60_000, SUM_RETRY = 10 * 60_000, SUM_DAY = Number(process.env.BOARD_SUM_DAY) || 300;
export function ago(ms) { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; }
const inside = (a, b) => { a = path.resolve(a || '/'); b = path.resolve(b || '/'); return a === b || a.startsWith(b + '/'); };
// r: the chat {cwd, account, state, queued, bg, starting, origin, concierge, convo, meeting, archived}; want: {cwd, account, home}.
// null = fine to reuse, else the reason it is not. Only chats build started (origin "build"): a terminal, Remote Control or --bg chat may be
// in use outside build right now. Not conversation-mode or meeting chats (the brief would be spoken or wrapped in a transcript).
export function reuseBlock(r, want) {
	if (!r) return 'that chat is not there any more';
	if (r.concierge) return 'it is the concierge';
	if (r.origin !== 'build') return 'it was not started in build';
	if (r.archived) return 'it is archived';
	if (r.convo || r.meeting) return 'it is in conversation or meeting mode';
	if (r.account && want.account && r.account !== want.account) return `it is on the ${r.account} account`; if ((r.machine || 'local') !== (want.machine || 'local')) return r.machineName ? `it runs on ${r.machineName}` : 'it runs on another machine';
	const home = want.home && path.resolve(want.home);
	// Home is his whole home folder: only a chat in exactly Home counts as Home; elsewhere a worktree or subfolder of the project counts
	const same = home && (path.resolve(r.cwd || '/') === home || path.resolve(want.cwd || '/') === home) ? path.resolve(r.cwd || '/') === path.resolve(want.cwd || '/') : inside(r.cwd, want.cwd);
	if (!same) return `it is in ${path.basename(r.cwd || '') || 'another folder'}`;
	if (r.state === 'running' || r.state === 'requires_action' || r.queued || r.bg || r.starting) return 'it is busy with other work';
	return null;
}
/* What the chat is told on top of the usual note, for what used to stop a thought before it had a chat (see the top of the file).
   g: {held: the risky phrase, question: the dispatcher's question for an unclear thought, askFirst: the project name of an auto:false
   project}. Home is never askFirst. Empty when nothing applies. */
export function guardNote(g = {}) {
	const out = [];
	if (g.question) out.push(`The board could not tell exactly what they want. Before doing anything, ask them with a question card (add any other questions you have to the same card): ${g.question} Then wait for their answer; until they answer, do nothing that changes anything.`);
	if (g.held) out.push(`Their thought says "${g.held}", which may destroy data, spend money, reach another person, or publish or ship something. Do the safe parts (reading, drafting, preparing), then before that step ask them with a question card exactly what you are about to do, and do it only if they say yes (their yes there is their approval for that step, whatever the note below says).`);
	if (g.askFirst) out.push(`Tasks in ${g.askFirst} need their OK before anything changes: look into it and work out a plan, then ask them with a question card before making any change.`);
	return out.length ? `(${out.join(' ')})` : '';
}
// what a chat he sent the card to is told on top of the usual note: carry on with what it already has, do not fork a second branch
const FOLLOW_UP = `(From ${USER_S} task board, sent to this chat because it is on the same topic as the work earlier in it. Where the note below says to work on a new branch: if this continues or corrects the change you made earlier and that branch or worktree is still there and not merged, carry on in it; if it is a separate change, or the earlier branch was merged or removed, start a fresh branch from the current main branch.)`;
// keyword rules: the fallback when the dispatcher's call fails, and for tests. Only WHERE: a named project (or Home); a scrap of
// two words or fewer that names nothing gets a question for its chat to ask first.
export function triageRules(text, { projects }) {
	const l = text.toLowerCase();
	const says = (w) => { w = String(w).toLowerCase().replace(/[-_]/g, ' ').trim(); return w.length > 2 && new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(l.replace(/[-_]/g, ' ')); };
	const named = projects.filter((p) => p.name !== 'Home' && p.name !== 'Scratch');
	// the folder's own name (or its first word) first, then an alias from the projects file; a longer path wins a tie (the subfolder, not its parent)
	const proj = [...named].sort((a, b) => b.path.length - a.path.length).find((p) => says(p.name.split('/').pop()) || says(p.name.split('/').pop().split(/[-_]/)[0]) || (p.aliases || []).some(says)) || null;
	const base = { title: clip(text, 80), short: shortFromText(text), account: proj?.account || DEFAULT_ACCOUNT, project: proj?.path || null, projectMachine: proj?.machine || null, machine: proj ? proj.machine || 'local' : null, target: 'new', brief: text, question: null };
	if (!proj && !ASKS.test(text.trim()) && text.trim().split(/\s+/).length < 3) return { ...base, reason: 'Too little to go on: its chat asks you first.', question: 'Which project is this for, and what exactly should happen?' };
	return { ...base, reason: proj ? `It names ${proj.name}: a new chat there.` : 'No project named: a new chat in your home folder.' };
}

const SYS = `You route one quick thought that ${USER_NAME} typed or said into their task board. Every thought becomes a conversation with Claude, which works out for itself whether it is a question, code work or anything else: you only decide WHERE it goes and how it is labelled. Reply with ONE JSON object and nothing else.

You are shown their projects and their most recent chats, newest first, whatever started them. Each chat has its title, project, account, state, when it was last active, a summary of the whole conversation (when there is one yet), its last reply line and, for board chats, the board task behind it. Read them: they tell you what they have been working on, so a thought about something a recent chat has been doing belongs in that chat's project and account.

Fields:
- "title": a short card title, at most 8 words, no trailing period.\n- "short": a second, much shorter title for the chat in a sidebar row: ${TITLE_RULES}.
- "account": the chosen project's "account", unless they named another.
- "machine": only when Machines are listed: the computer it runs on. The chosen project's "machine" (none = "this computer"); with no project, the machine named in the thought, else the machine of the recent chats on the same topic, else null (their default machine for that account).
- "project": the "path" of the best matching project from the list, or null for their home folder (the usual place for work that belongs to no project). Match on the folder name, its "about" line, its "aliases" (other names they use for it) and the recent chats; prefer a subfolder entry over its parent when both fit.
- "target": "new", "concierge" (only when "Concierge available" is yes: the thought is not work for a chat but something to answer in conversation, such as a question about how other chats or work are going, a quick fact needing no files or tools, or something to remember, "remember that …"), or the "id" of ONE listed chat with "canTake": true when the thought is on THAT chat's topic, judged from its summary: more on the same subject or piece of work, a follow-up, correction or next step, or a question about what it did or found. Use "new" when the thought is a separate piece of work that would stand on its own (even in the same project or on a nearby subject), when nothing in it ties it to that chat's topic (a bare "fix", "do it", "check this"), and for any chat in another project or account, or one that is "working" or "waiting for ${USER_NAME}". Never assume something failed or is unfinished unless its summary or last reply says so. "Search guess" is the search's own best on-topic chat for this thought (chats marked "foundBySearch" were found by that search, older ones too; one with no summary yet shows "matched", the passage the search matched, so judge it by that): when it is a "continue" and that chat's summary shows the thought is on its topic, choose it, unless the thought is separate work; when it is "new", it says which chat was ruled out and why.
- "relevance": only with a chat "target": "high" if you are sure the thought is on that chat's topic, else "low" (a low one gets a new chat).
- "brief": the message to send to the chat that will do it: their thought restated completely and precisely, in their words where possible, adding nothing they did not ask for.
- "reason": one short sentence for ${USER_NAME} on why it goes there.
- "question": null, or, only when it is unclear what they want built, produced or done at all (the result they want is missing, or could be quite different things), one short question (two at most) for the chat to ask them before it starts. Details the chat can ask about as it goes are not a reason.
- "model": the "value" of one listed model (or a full model id they name), or "default" (their own choice per account), for the chat that does it. If they say which model should DO this work ("use haiku for this", "have opus do it", "sonnet is fine", the fastest / the most capable one), use that. Otherwise size it to the work, so dispatches do not all run on one model. Decide in this order, first match wins: 1) "default" for big or delicate work: a new feature, a rewrite, changes across several files, design, hard debugging, deep research, or anything where a mistake is costly; 2) "sonnet" for any other change to code or files in a project (even a one-line fix), writing, light research or admin; 3) "haiku" for a quick question, a lookup, a status check, a reminder or note: anything answered in a few lines with nothing to change. Pick only from the listed values; when unsure between two sizes, take the larger. A thought ABOUT models (changing which model some code or feature uses, a bug with one model, the model picker) names no choice: ignore the model names in it and size it like any other code change.
- "effort": one of low, medium, high, xhigh, max, or "default". If they say how hard the chat should think ("at high effort", "think hard" = high, "think really hard" / "ultrathink" = max), use that. Otherwise size it to the work, like the model, so dispatches do not all run at one effort: "low" for a quick question, lookup, status check, reminder or note; "medium" for ordinary work (a small contained change, a one-place fix, writing, light research or admin); "high" for big or delicate work (a new feature, a rewrite, changes across several files, design, deep research); "xhigh" only for the hardest: subtle debugging, tricky concurrency or security, a problem other attempts have failed at. "a low effort fix" describes the task's size (so it is small work), not an order.

Every thought starts a chat right away, and that chat asks them and waits whenever it needs to, so you never hold anything back. Pick the most likely project (or null for their home folder). Never invent requirements.`;

export class Board {
	constructor({ chat, dataDir, projects, root, onChange, origin, defaults = null, finder = null, toConcierge = null }) {
		this.root = root || null; this.defaults = defaults; this.finder = finder; this.toConcierge = toConcierge; /* lib/board-route.mjs: the Quick thought search (makeFind) and the "concierge" outcome; none = recent chats only, no hand-off */ this.projectsFile = new ProjectsFile(process.env.PROJECTS_FILE || path.join(dataDir, 'projects.json')); // lib/projects-file.mjs owns it; defaults: lib/default-folder.mjs
		this.chat = chat; this.file = path.join(dataDir, 'board.json'); this.dir = path.join(dataDir, 'dispatch'); this.projects = projects;
		this.onChange = onChange || (() => {}); this.origin = origin || PUBLIC_ORIGIN;
		this.data = null; this.writing = Promise.resolve(); this.timers = new Map(); this.sorting = new Map(); this.answering = new Set(); this.dispatching = new Set(); this.syncTimer = null;
		this.pushes = []; this.pushTimer = null; this.send = () => {}; /* server.mjs points this at the notification router; a bare Board (tests, board-ship's fake "a"/"b" cards) pushes nothing */
		this.drop = process.env.BOARD_DROP || path.join(dataDir, 'board-inbox');
		this.sumFile = path.join(this.dir, 'summaries.json'); this.sums = null; this.warming = false;
		mkdirSync(this.dir, { recursive: true }); mkdirSync(this.drop, { recursive: true });
	}
	async load() {
		if (this.data) return this.data;
		const r = await loadState(this.file, () => ({})); this.data = r.data; this.readOnly = !r.writable; // unreadable: left as it is, nothing saved over it this run (lib/store.mjs)
		this.data.cards ||= []; delete this.data.mode; // Ask / Auto is gone (2026-11-17): always Auto
		// a restart: nothing is counting down any more (sync() starts such a card again); a card that was mid-sort stays "sorting"
		// and resume() sorts it again by itself
		for (const c of this.data.cards) { if (c.autoAt && c.col === 'inbox') c.waiting = true; delete c.autoAt; } // a countdown a restart cut off waits for sync(), which starts it again
		this.migrate();
		return this.data;
	}
	/* At every load. An old "note" card moves to Needs you with a question (any answer sorts it again, "Remove the card" drops it). A sorted
	   thought of his still in the Inbox and not waiting (an old tap-to-start card, or a restart cut its start short) waits again, and
	   sync() starts it: every thought gets a conversation (Ben, 2026-11-17). */
	migrate() {
		let n = 0;
		for (const c of this.data.cards) {
			if (c.col !== 'inbox') continue;
			if (c.state === 'note' || c.kind === 'note') {
				Object.assign(c, { col: 'need', state: 'proposed', kind: undefined, note: null, waiting: false, ask: { type: 'text', q: 'This was kept as a note. Should anything be done about it? Say what (and in which project), or remove the card.' } }); n++;
			} else if (c.state === 'proposed' && !c.waiting && c.proposal && c.source === 'thought') {
				Object.assign(c, { waiting: true }); n++; // every thought starts (2026-11-17): a restart mid-start, or an old tap-to-start card, waits for sync() to start it
			}
		}
		if (n) { console.log(`[board] ${n} card(s) re-armed to start, or old notes moved to Needs you`); this.save(); }
	}
	// start sorting a card (once): a new thought, a retry, and a card a restart caught mid-sort
	startSort(c) {
		if (this.sorting.has(c.id)) return this.sorting.get(c.id);
		const mine = c.source === 'thought' || c.confirmed;
		const p = this.sort(c).catch((e) => { if (!mine) throw e; console.error('[board] sort failed, sorting by the rules:', e.message); return this.sort(c, { rules: true }); }).catch((e) => { console.error('[board] sort failed:', e.message); this.touch(c, c.source === 'thought' || c.confirmed ? { col: 'need', state: 'proposed', waiting: false, ask: { type: 'ok', q: 'It could not be sorted. Sort it again?', opts: ['Go ahead', 'Not now'] }, note: null, ...(c.proposal ? {} : { proposal: null }) } : { state: 'failed', note: 'Could not be sorted. Dispatch it by hand or try again.' }); }).finally(() => this.sorting.delete(c.id));
		this.sorting.set(c.id, p); return p;
	}
	// After a restart (Ben, 2026-11-17): a dispatched chat that was cut off mid-turn is asked to carry on, and a message that was
	// parked for a slot (which a restart turns into a held, unsent chip) is sent. Without this a restart jams the Doing column.
	async resume() {
		await this.load();
		for (const c of this.data.cards) {
			if (!['doing', 'review'].includes(c.col) || !c.session) continue;
			try {
				const v = await this.chat.view(c.session); if (v.live?.working || v.starting) continue;
				const held = v.queued.filter((q) => q.reason === 'held');
				if (held.length) { if (c.col === 'doing') for (const q of held) this.chat.unqueue(v, q.id, true); continue; } // a Review chat is his to drive: his unsent words wait for him
				if (v.queued.length) continue;
				const meta = this.chat.store.session(c.session) || {};
				// cut off before its first answer, or (Ben, 2026-11-17: "make sure nobody else got stuck") in a later turn: the card had
				// already gone to Review, then a follow-up turn was killed by a restart. The transcript tail says which (cutOff()).
				const first = (meta.lastResultAt || 0) <= (c.dispatchedAt || 0);
				if (c.col === 'doing' ? first || this.chat.cutOff?.(c.session) : this.chat.cutOff?.(c.session)) await this.chat.message(v, { text: '(build restarted while you were working on this. Carry on from where you left off; check what is already done first.)', src: 'restart' });
			} catch (e) { console.error('[board] resume', c.id, e.message); }
		}
		// a thought a restart caught mid-sort is sorted again by itself, and a waiting one is started by sync() (nothing lingers in the Inbox)
		for (const c of this.data.cards) if (c.col === 'inbox' && c.state === 'sorting' && (c.source === 'thought' || c.confirmed)) this.startSort(c);
		this.sync();
	}
	save() {
		const D = this.data; if (D.cards.length > MAX_CARDS) { const old = D.cards.filter((c) => c.col === 'done').sort((a, b) => a.updated - b.updated).slice(0, D.cards.length - MAX_CARDS); D.cards = D.cards.filter((c) => !old.includes(c)); }
		if (!this.readOnly) this.writing = this.writing.then(async () => { const tmp = this.file + '.tmp'; await fs.writeFile(tmp, JSON.stringify(D), { mode: 0o600 }); await fs.rename(tmp, this.file); }).catch((e) => console.error('[board] write failed:', e.message));
		this.onChange();
	}
	async view() { const D = await this.load(); return { accounts: ACCOUNTS.map((a) => a.name), cards: D.cards.map((c) => this.out(c)), now: Date.now() }; }
	out(c) { const v = c.session ? this.chat.views.get(c.session) : null; const st = v?.status(); return { ...c, chat: c.session ? { state: st?.state || 'asleep', title: st?.title || null, activity: st?.tasks?.[0]?.description || null, progress: st?.progress?.[0] || null, wakes: this.wakesOf(c.session) } : null }; }
	// the chat's waiting wake hooks (lib/wakes.mjs): how many, and the first one's label, so a Doing card can say what it waits for
	wakesOf(id) { try { const w = this.chat.wakes?.forChat?.(id) || []; return w.length ? { n: w.length, label: w[0].label } : null; } catch { return null; } }
	card(id) { const c = this.data.cards.find((x) => x.id === id); if (!c) throw Object.assign(new Error('no such card'), { status: 404 }); return c; }
	touch(c, patch) { Object.assign(c, patch, { updated: Date.now() }); this.save(); return c; }

	/* ----- in ----- */
	// source: "thought" (his own, may auto-start) or anything else, e.g. "digest" (never starts by itself)
	// Digest items may also carry `title`, `link` (http(s) only: the email, thread or page it came from) and `key`, a stable id
	// for the thing itself (a mail thread id): a key the board has ever seen is skipped, so a sweep that runs again, or picks up a
	// card he already removed, adds nothing ({skipped: true}).
	async add({ text, source = 'thought', account, context, from, title, link, key, model, effort, machine }) {
		await this.load();
		text = String(text || '').trim().slice(0, 4000); if (!text) throw Object.assign(new Error('nothing to add'), { status: 400 });
		source = String(source).slice(0, 20);
		key = source !== 'thought' && key ? String(key).slice(0, 200) : null;
		const seen = (this.data.seenKeys ||= []);
		if (key && seen.includes(key)) return { skipped: true, key };
		const c = { id: randomUUID().slice(0, 8), text, title: clip(source !== 'thought' && title ? title : text, 80), col: 'inbox', state: 'sorting', source, account: ACCOUNTS.some((a) => a.name === account) ? account : null, acctSet: ACCOUNTS.some((a) => a.name === account), context: context ? clip(context, 400) : null, from: from ? clip(from, 80) : null, created: Date.now(), updated: Date.now() };
		if (source !== 'thought' && /^https?:\/\/\S+$/.test(String(link || '')) && String(link).length <= 1000) c.link = String(link);
		// an explicit model / effort (the concierge's dispatch, or a POST): pinned like an account he chose; "default" pins no pick
		const isDef = (x) => /^default$/i.test(String(x).trim()), given = (x) => x !== undefined && x !== null && x !== '';
		if (given(model)) { const m = pickModel(model, this.modelRows()); if (!m && !isDef(model)) throw Object.assign(new Error(`unknown model "${clip(model, 40)}" (one of: ${this.modelRows().map((r) => r.value).filter((x) => x !== 'default').join(', ') || 'opus, sonnet, haiku, fable'})`), { status: 400 }); Object.assign(c, { model: m, modelSet: true }); }
		if (given(effort)) { const e = isDef(effort) ? null : pickEffort(effort, c.model, this.modelRows()); if (!e && !isDef(effort)) { const r = c.model && this.modelRows().find((x) => x.value === c.model), lv = r ? (r.noEffort ? [] : r.efforts || []) : EFFORTS; throw Object.assign(new Error(lv.length ? `effort "${clip(effort, 20)}" is not one of ${lv.join(', ')}${r ? ' (for ' + c.model + ')' : ''}` : `${c.model} has no effort levels`), { status: 400 }); } Object.assign(c, { effort: e, effortSet: true }); }
		Object.assign(c, askedMachine(this.chat, machine)); if (key) { c.key = key; seen.push(key); if (seen.length > 3000) seen.splice(0, seen.length - 3000); }
		this.data.cards.unshift(c);
		// a digest item is not sorted or started: it waits, with its context, until he makes it a task
		if (c.source !== 'thought') { c.state = 'digest'; this.save(); return this.out(c); }
		this.save();
		this.startSort(c);
		return this.out(c);
	}
	/* The concierge's door (POST /api/board/dispatch on the control socket): one thought through exactly the same triage and
	   safety rules as a thought typed on the board, waited on until it has been sorted and, when the rules allow, started.
	   `hint` is an account name (pins the account) or anything else (a project or chat name, added to the thought as a hint).
	   Returns where it went: started (chat id, title, project, new or existing), or why it did not (needs_ok: risky, needs_answer:
	   unclear, waiting: no free slot, failed). */
	async submit({ text, hint, account, model, effort, machine, from = 'concierge' }) {
		await this.load();
		if (account && !ACCOUNTS.some((a) => a.name === account)) throw Object.assign(new Error(`unknown account "${clip(String(account), 30)}" (one of: ${ACCOUNTS.map((a) => a.name).join(', ')})`), { status: 400 }); const acct = account || (ACCOUNTS.some((a) => a.name === hint) ? hint : null); // send's own account (2026-12-11), else a hint that names one
		const body = String(text || '').trim();
		if (!body) throw Object.assign(new Error('nothing to dispatch'), { status: 400 });
		const full = hint && !ACCOUNTS.some((a) => a.name === hint) ? `${body}\n(Hint from the concierge: ${clip(String(hint), 80)})` : body;
		const c0 = await this.add({ text: full, account: acct, from, model, effort, machine });
		const c = this.data.cards.find((x) => x.id === c0.id);
		await this.sorting.get(c.id);
		if (this.dispatching.has(c.id)) await new Promise((r) => { const t = setInterval(() => { if (!this.dispatching.has(c.id)) { clearInterval(t); r(); } }, 100); });
		return this.result(c);
	}
	result(c) {
		const p = c.proposal || {}, out = this.out(c), base = { card: c.id, title: c.title, project: p.projectName || null, account: c.account || null, model: c.newChat === false ? null : p.model || null, effort: c.newChat === false ? null : p.effort || null, where: p.where || null };
		// started: the chat the work went to, by itself (Ben, 2026-11-29: the dispatch call in the transcript links to the chat it
		// started): its id, its own title (a chat it was handed to keeps its title; `title` above is the card's) and a web link
		// (`url` may be the iPhone app's buildapp:// link, which a Mac cannot open). The page draws a link from it (transcript.js chatPill).
		if (c.session && c.col === 'doing') return { ...base, outcome: 'started', chat: c.session, newChat: c.newChat !== false, url: chatLink(this.origin, c.session), started: { id: c.session, title: this.chat.store?.session?.(c.session)?.title || c.title || null, link: `${this.origin}/#/s/${c.session}` } };
		if (c.state === 'failed') return { ...base, outcome: 'failed', note: c.note }; if (c.state === 'concierge') return { ...base, outcome: 'concierge', chat: c.conciergeChat || null, note: c.result || 'Handed to the Concierge.' };
		if (c.ask?.type === 'ok') return { ...base, outcome: 'needs_ok', note: `${c.ask.q} Ask ${USER_NAME}, then they can tap Go ahead on the board card ${c.id} (the concierge cannot approve it).` };
		if (c.ask?.type === 'text') return { ...base, outcome: 'needs_answer', question: c.ask.q };
		return { ...base, outcome: 'waiting', note: c.note || 'Waiting for a free chat slot; it starts by itself.' };
	}
	/* What happened to the cards the concierge dispatched since `since` (ms epoch), for recent_updates and the mid-conversation note. */
	updates(since = 0, { from = 'concierge' } = {}) {
		const out = [];
		for (const c of this.data?.cards || []) {
			if (c.from !== from || !(c.updated > since)) continue;
			const st = c.session ? this.chat.views.get(c.session)?.status() : null;
			const state = c.col === 'need' ? (c.ask?.type === 'chat' ? `waiting for ${USER_S} answer` : `needs ${USER_NAME}`) : { doing: 'working', review: 'finished, waiting for review', done: 'done', inbox: 'not started' }[c.col] || c.col;
			out.push({ card: c.id, title: c.title, project: c.proposal?.projectName || null, chat: c.session || null, state, chatState: st?.state || null, finished: c.finishedAt || null, result: c.result || null, ...cardAnswer(c, this.chat), ask: c.ask?.q || null, updated: c.updated });
		}
		return out.sort((a, b) => b.updated - a.updated);
	}
	/* What a "project" is to the dispatcher (Ben, 2026-11-17: "let's make a small projects file"): the picker's folders (Home, each
	   workspace folder, Scratch) plus the facts in DATA_DIR/projects.json (PROJECTS_FILE; sample: app/projects.sample.json), re-read
	   when the file changes: `about`, `aliases`, `account`, `auto` (false = a task there waits for his tap), `ship` (true, or the project's own steps as a string: a dispatched task
	   there merges and deploys once it has tested its work, instead of stopping for review; Ben, 2026-11-17, for build-harness), `hide`, and extra entries
	   keyed by a relative path for subfolders (clients/acme). No file, or a folder it does not list: name only, the
	   account guessed from the path, auto allowed. */
	// a subfolder named in the projects file: the NAS stat is remembered for 30 s (it used to run on every catalog() call)
	isDir(p) {
		const c = (this.dirs ||= new Map()).get(p), now = Date.now();
		if (c && now - c.at < 30_000) return c.ok;
		let ok = false; try { ok = statSync(p).isDirectory(); } catch { ok = c ? c.ok : false; }
		this.dirs.set(p, { ok, at: now }); return ok;
	}
	// a project's own ship steps, clipped at SHIP_MAX (was 600, which cut build-harness's 631-character steps); a longer text is warned about once, not clipped silently
	shipText(name, text) {
		const t = String(text).replace(/\s+/g, ' ').trim(), key = name + ':' + t.length;
		if (t.length > SHIP_MAX && !(this.shipWarned ||= new Set()).has(key)) { this.shipWarned.add(key); console.error(`[board] ship steps of project ${name} are ${t.length} characters; only the first ${SHIP_MAX} are used`); }
		return clip(t, SHIP_MAX);
	}
	catalog() {
		const info = this.projectsFile.info(), has = (a) => ACCOUNTS.some((x) => x.name === a);
		const row = (name, p) => { const i = info[name] || {}; return { name, path: p, about: i.about || '', aliases: Array.isArray(i.aliases) ? i.aliases.map(String).slice(0, 12) : [], account: has(i.account) ? i.account : accountHint(p, has) || DEFAULT_ACCOUNT, auto: i.auto !== false, merge: i.merge !== false, ship: typeof i.ship === 'string' ? this.shipText(name, i.ship) : i.ship === true, hide: i.hide === true }; };
		const out = this.projects().map((p) => row(p.name, p.path));
		if (this.root) for (const key of Object.keys(info)) { if (!key.includes('/') || key.includes('..') || key.startsWith('/')) continue; const p = path.join(this.root, key); if (this.isDir(p)) out.push(row(key, p)); }
		return [...out, ...machineCatalog(this.chat, DEFAULT_ACCOUNT)].filter((p) => !p.hide);
	}
	async candidates(found = null) {
		const live = (r) => { const m = this.chat.store.session(r.id) || {}; return { ...r, board: m.board || null, archived: Boolean(m.archived) }; };
		let all = [];
		// any recent chat helps place a thought (what he has been working on); only build's own can be given one (canTake, reuseBlock())
		try { all = (await this.chat.list({ limit: 200 })).map(live).filter((r) => !r.concierge).sort((x, y) => y.last - x.last); } catch {}
		const main = all.slice(0, CAND_MAIN), have = new Set(main.map((r) => r.id));
		const recent = new Set((this.data?.cards || []).filter((c) => c.session && !have.has(c.session) && Math.max(c.finishedAt || 0, c.dispatchedAt || 0, c.updated || 0) > Date.now() - CAND_DAY).map((c) => c.session));
		return mergeFound([...main, ...all.filter((r) => recent.has(r.id) && r.origin === 'build').slice(0, CAND_BOARD)], found, live); // + the search's on-topic chats, older ones too (lib/board-route.mjs)
	}
	// the dispatcher's view of a candidate: what it is doing, when it last spoke, what it is about (its summary), its last line, the board task behind it
	candOut(r) {
		const card = r.board ? this.data?.cards.find((c) => c.id === r.board) : (this.data?.cards || []).find((c) => c.session === r.id);
		const s = this.loadSums()[r.id], state = r.state === 'running' || r.queued ? 'working' : r.state === 'requires_action' || r.asks ? `waiting for ${USER_NAME}` : 'idle';
		const canTake = r.origin === 'build' && !r.convo && !r.meeting && !r.archived && !r.concierge;
		return { id: r.id, title: clip(r.title, 60), project: r.project || 'Home', ...(r.machineName ? { machine: r.machineName } : {}), account: r.account, state, canTake,
			lastActive: ago(Date.now() - (r.last || 0)), ...(s?.text ? { summary: s.last >= r.last ? s.text : `${s.text}\n(written before its latest messages)` } : {}), ...(r.preview ? { lastReply: clip(r.preview, 160) } : {}),
			...(card ? { boardTask: clip(card.title, 60), boardState: card.col } : {}), ...(r.archived ? { archived: true } : {}), ...(r.found ? { foundBySearch: true, ...(r.matched && !s?.text ? { matched: r.matched } : {}) } : {}) }; // matched: the search's snippet, for an older chat with no summary yet
	}
	/* ----- summaries of the recent chats, kept warm for the dispatcher (2026-11-19, Ben chose "keep warm": a thought never waits for one) -----
	   Every SUM_MS the CAND_MAIN most recent chats are looked at; one with messages newer than its summary that is not mid-turn and has
	   been quiet SUM_QUIET is summarised again with chat.summarize() (get_chat_summary's Haiku call, at most two at once build-wide),
	   one chat at a time. Kept in DATA_DIR/dispatch/summaries.json, so a restart (every deploy) does not summarise them all again, and
	   fed to chat.lastSummary, so list_chats shows them too. A chat whose summary failed is not tried again until it moves.
	   Off with BOARD_SUMMARIES=0. */
	loadSums() {
		if (this.sums) return this.sums;
		try { this.sums = JSON.parse(readFileSync(this.sumFile, 'utf8')) || {}; } catch { this.sums = {}; } // state-ok: a cache of chat summaries
		const m = this.chat.lastSummary instanceof Map ? this.chat.lastSummary : (this.chat.lastSummary = new Map());
		for (const [id, s] of Object.entries(this.sums)) if (s?.text && !m.has(id)) m.set(id, { text: s.text, upTo: s.upTo });
		return this.sums;
	}
	async warmSums() {
		if (this.warming || typeof this.chat.summarize !== 'function') return 0;
		this.warming = true; let n = 0, dirty = false;
		try {
			const sums = this.loadSums();
			const rows = (await this.chat.list({ limit: 200 })).filter((r) => !r.concierge).sort((x, y) => y.last - x.last).slice(0, CAND_MAIN);
			for (const r of rows) {
				const s = sums[r.id], now = Date.now();
				if (s && (s.tried ?? s.last) >= r.last && !(s.error && now - (s.at || 0) > SUM_RETRY && !/nothing in this chat/i.test(s.error))) continue; // nothing new since (a failure: try again later)
				if (s && r.origin !== 'build' && now - (s.at || 0) < SUM_GAP) continue;
				if (r.state === 'running' || r.queued || Date.now() - (r.last || 0) < SUM_QUIET) continue; // mid-turn: next round
				if (this.chat.mayRun && !this.chat.mayRun(r.cwd)) continue; // a test instance never reads his real chats
				// the day's cap counts real calls only (review: counting skipped chats used it up with nothing made); in memory, so per process
				const day = new Date().toDateString(); if (this.sumDay?.d !== day) this.sumDay = { d: day, n: 0 }; if (this.sumDay.n >= SUM_DAY) break;
				this.sumDay.n++;
				try {
					const out = await this.chat.summarize({ id: r.id, cwd: r.cwd, account: r.account, status: () => ({ title: r.title }) });
					sums[r.id] = { text: String(out?.summary || '').slice(0, SUM_CHARS), upTo: out?.upTo || null, last: r.last, tried: r.last, at: Date.now() }; n++;
					if (sums[r.id].text) this.chat.lastSummary?.set?.(r.id, { text: sums[r.id].text, upTo: sums[r.id].upTo });
				} catch (e) { sums[r.id] = { ...(s || {}), tried: r.last, at: Date.now(), error: clip(e.message, 160) }; } // the old text keeps its own `last`, so it reads as out of date
				dirty = true;
			}
			// chats that left the window a week ago are forgotten
			const keep = new Set(rows.map((r) => r.id));
			for (const id of Object.keys(sums)) if (!keep.has(id) && Date.now() - (sums[id]?.at || 0) > 7 * CAND_DAY) { delete sums[id]; dirty = true; }
			if (dirty) { const tmp = this.sumFile + '.tmp'; await fs.writeFile(tmp, JSON.stringify(sums), { mode: 0o600 }); await fs.rename(tmp, this.sumFile); }
		} catch (e) { console.error('[board] summaries', e.message); }
		finally { this.warming = false; }
		return n;
	}
	watchSums() {
		if (process.env.BOARD_SUMMARIES === '0') return;
		const run = () => this.warmSums().then((n) => { if (n) console.log(`[board] summarised ${n} recent chat(s) for the dispatcher`); });
		setTimeout(run, 20_000).unref(); setInterval(run, SUM_MS).unref();
	}
	async triage(text, hint, asked = [], cands = [], { rules = false, guess = null, concierge = false } = {}) {
		const cat = this.catalog(), projects = cat.filter((p) => !p.offline).map(({ name, path: p, about, aliases, account, machineName }) => ({ name, path: p, ...(machineName ? { machine: machineName } : {}), ...(about ? { about } : {}), ...(aliases.length ? { aliases } : {}), account }));
		const fill = (o) => { const pr = cat.find((p) => p.path === o.project && (p.machine || null) === (o.projectMachine || null)) || cat.find((p) => p.path === o.project) || cat.find((p) => p.name === 'Home' && !p.machine); return { ...o, projectName: o.project ? pr?.name || path.basename(o.project) : 'Home', auto: pr ? pr.auto : true, ship: Boolean(pr?.ship) }; };
		if (rules || process.env.BOARD_TRIAGE === 'rules') return fill({ ...triageRules(text, { projects: cat }), by: 'rules' });
		const chats = cands.map((r) => this.candOut(r));
		const prompt = `Accounts: ${ACCOUNTS.map((a) => a.name).join(', ')} (default ${DEFAULT_ACCOUNT}).\nModels: ${JSON.stringify(this.modelRows().filter((r) => r.value !== 'default' && !r.local && !/^claude-/.test(r.value)).map((r) => ({ value: r.value, name: r.name, about: r.description })))}\n${machinesLine(this.chat)}Projects: ${JSON.stringify(projects)}\nRecent chats: ${JSON.stringify(chats)}\nSearch guess: ${JSON.stringify(guessPrior(guess))}\nConcierge available: ${concierge ? 'yes' : 'no'}\n${hint ? `They already said this belongs to the "${hint}" account.\n` : ''}${asked.length ? `You already asked them about this thought, and they answered (their answers are also appended to the thought in brackets). Do not ask the same thing again; ${asked.length >= MAX_ASKS ? 'do not ask any more questions ("question": null): decide with what you have.' : 'ask again only if something different is still missing.'}\n${asked.map((x) => `- Asked: ${JSON.stringify(x.q)} They answered: ${JSON.stringify(x.a)}`).join('\n')}\n` : ''}\nThe thought:\n"""\n${text}\n"""`;
		try {
			const q = query({ prompt, options: { cwd: this.dir, env: accountEnv(DEFAULT_ACCOUNT), model: process.env.BOARD_MODEL || 'haiku', allowedTools: [], maxTurns: 1, persistSession: false, settingSources: [], systemPrompt: SYS, permissionMode: 'default', mcpServers: {}, strictMcpConfig: true, spawnClaudeCodeProcess: runnerSpawner() } }); // no MCP (MCP review, 2026-11-28)
			let said = '';
			const run = (async () => { for await (const m of q) if (m.type === 'result') said = m.result || ''; })();
			await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 45_000))]).finally(() => { try { q.close?.(); } catch {} });
			const j = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)); const { proj, pm } = pickedMachine(this.chat, j, projects, cat);
			const out = { title: clip(j.title || text, 80), short: shortOf(j.short, j.title || text), account: proj?.account || (ACCOUNTS.some((a) => a.name === j.account) ? j.account : DEFAULT_ACCOUNT), project: proj?.path || null, projectMachine: proj ? (pm === 'local' ? null : pm) : null, machine: pm,
				target: concierge && j.target === 'concierge' ? 'concierge' : j.relevance === 'high' && chats.some((s) => s.id === j.target && s.canTake) ? j.target : 'new', brief: String(j.brief || text).slice(0, 6000), reason: clip(j.reason || '', 200), question: j.question && j.question !== 'null' ? clip(j.question, 300) : null, by: 'model' };
			const rows = this.modelRows().filter((r) => !r.local); out.model = pickModel(j.model, rows); out.effort = pickEffort(j.effort, out.model, rows); // no local rows: those are Ben's pick in the picker only (2026-12-05)
			return fill(out);
		} catch (e) { console.error('[board] dispatcher call failed, using rules:', e.message); return fill({ ...triageRules(text, { projects: cat }), by: 'rules' }); }
	}
	async sort(c, { rules = false } = {}) {
		// only an account HE chose (sent with the thought, or picked on the card) is pinned; the dispatcher's own earlier guess is not,
		// or an answer like "(work)" could never move a card off the default account (2026-11-17: the laser-welder card looped six times)
		const asked = Array.isArray(c.asked) ? c.asked : [];
		const ruled = rules || process.env.BOARD_TRIAGE === 'rules', found = ruled ? null : await searchFor(this.finder, c.text, c.acctSet ? c.account : null), cands = ruled ? [] : await this.candidates(found).catch(() => []);
		const p = await this.triage(c.text, c.acctSet ? c.account : null, asked, cands, { rules, guess: found?.guess || null, concierge: Boolean(this.toConcierge) && !c.from && c.source === 'thought' });
		if (!this.data.cards.includes(c)) return; if (p.target === 'concierge') return handOff(this, c, p); // a question for the Concierge, not work for a chat (only his own thoughts: never a chat's send or the Concierge's own)
		if (c.acctSet && c.account) p.account = c.account; await settleMachine(this.chat, c, p); // and which computer it runs on (lib/board-machines.mjs)
		const base = p.project || (this.defaults ? (await this.defaults.resolve(p.account)).cwd : this.home()); if (!p.project) p.projectName = folderName(base, this.catalog(), this.home()); // no project: the profile's default folder, checked (Home without one or when gone)
		this.pickFor(c, p);
		// nothing holds it before it has a chat: what would have held it goes to the chat as a guard (guardNote()), which asks him there
		p.g = {}; p.reason0 = p.reason; // what the dispatcher itself said, before his words were checked
		if (p.question) { if (asked.length < MAX_ASKS) p.g.question = p.question; p.reason = p.reason || 'Not fully clear: its chat asks you first.'; }
		this.guard(c, p);
		// a model or effort chosen for this card explicitly (the concierge, a POST) can only be honoured by a new chat
		if (p.target && p.target !== 'new' && p.asked) { p.reason = `${p.reason ? p.reason + ' ' : ''}A new chat, so it runs on the model asked for.`.trim(); p.target = 'new'; }
		if (p.target && p.target !== 'new') {
			const r = cands.find((x) => x.id === p.target), why = this.mayNot(r) || reuseBlock(r, { cwd: base, account: p.account, home: this.home(), machine: p.machine });
			if (why) { p.reason = `${p.reason ? p.reason + ' ' : ''}Not in the chat "${clip(r?.title || 'that chat', 40)}": ${why}.`.trim(); p.target = 'new'; }
			else p.targetTitle = r.title;
		}
		p.where = this.where(p);
		Object.assign(c, { title: p.title, account: p.account, project: p.project, kind: undefined, work: undefined, proposal: p, state: 'proposed', note: null, ask: null });
		if (c.col === 'need') c.col = 'inbox'; // an old card answered or retried from Needs you
		// build itself runs MAX_WORKING chats at once (every chat, not only the board's): starting more only parks them in Doing, unsent (Ben, 2026-11-17: "why do things seem jammed up?")
		if (this.full()) return this.touch(c, { note: this.waitNote(), waiting: true });
		return this.arm(c); // the dispatch promise when it starts at once, so submit() can wait for where it went
	}
	// the model and effort the chat will run on: an explicit pick on the card (concierge, POST) > his own words > the dispatcher's guess
	modelRows() { return Array.isArray(this.chat.models) ? this.chat.models : []; }
	pickFor(c, p) {
		const rows = this.modelRows(), w = modelWords(c.text);
		p.model = c.modelSet ? c.model || null : pickModel(w.model, rows) || p.model || null;
		const runs = p.model || this.chat.modelFor?.(p.account) || process.env.DEFAULT_MODEL || null; // no pick: what it really runs on
		p.effort = c.effortSet ? pickEffort(c.effort, runs, rows) : pickEffort(w.effort, runs, rows) || pickEffort(p.effort, runs, rows);
		// asked for explicitly or in his own words: only a new chat can honour it (an open chat keeps its own model)
		p.asked = Boolean(((c.modelSet || w.model) && p.model) || ((c.effortSet || w.effort) && p.effort));
	}
	modelName(m) { return m ? this.modelRows().find((r) => r.value === m)?.name || m : null; }
	// p.guard for where it is going now: risky words are his own; auto:false is the place's, never Home
	guard(c, p) {
		// no types (2026-11-19): his risky words hold the risky step whatever the thought is, questions included
		const g = p.g ||= {};
		const held = riskyWord(c.text, { ship: p.ship });
		g.held = held || null; delete g.modelRisky;
		if (g.held) p.reason = `It says "${held}": its chat asks you before that step.`; else if (/^It says "/.test(p.reason || '')) p.reason = p.reason0 || '';
		g.askFirst = p.auto === false && p.project && p.projectName !== 'Home' ? p.projectName : null;
		p.guard = guardNote(g) || null;
	}

	arm(c) {
		// the same checks the timer path makes: still on the board, still in the Inbox, not started by hand meanwhile, still in Auto
		if (!AUTO_MS) { if (!(this.data.cards.includes(c) && c.col === 'inbox' && c.state === 'proposed') || this.dispatching.has(c.id)) return; this.touch(c, { waiting: false, note: null }); if (this.full()) return this.touch(c, { waiting: true, note: this.waitNote() }); return this.dispatch(c).catch((e) => this.startFailed(c, e)); }
		this.touch(c, { autoAt: Date.now() + AUTO_MS, waiting: false, note: null }); clearTimeout(this.timers.get(c.id)); this.timers.set(c.id, setTimeout(() => { this.timers.delete(c.id); if (!(c.autoAt && this.data.cards.includes(c) && c.col === 'inbox')) return; if (this.full()) return this.touch(c, { autoAt: null, waiting: true, note: this.waitNote() }); this.dispatch(c).catch((e) => this.startFailed(c, e)); }, AUTO_MS)); }
	// a start that threw (chat could not be created...): never left in the Inbox: Needs you, Go ahead / Not now (Go ahead tries again)
	startFailed(c, e) { console.error('[board] start failed:', e.message); if (this.data.cards.includes(c) && c.col === 'inbox') this.touch(c, { col: 'need', autoAt: null, waiting: false, note: null, ask: { type: 'ok', q: `It could not be started (${clip(e.message, 120)}). Try again?`, opts: ['Go ahead', 'Not now'] } }); }
	// what reuseBlock() needs to know about a loaded chat, right now
	facts(v) {
		const m = this.chat.store.session(v.id) || {}, l = v.live;
		return { cwd: v.cwd, account: v.account, state: l ? l.state() : 'asleep', queued: v.queued?.length || 0, starting: Boolean(v.starting), bg: l ? (l.bgTasks?.length || 0) + [...(l.tasks?.values?.() || [])].filter((x) => x.background).length : 0,
			origin: m.origin || 'terminal', archived: Boolean(m.archived), concierge: Boolean(m.concierge), convo: Boolean(m.convo), meeting: Boolean(m.meeting), machine: v.machine || 'local' };
	}
	// a test instance may only run inside its scratch folder: it must never wake one of his real chats
	mayNot(r) { return r && this.chat.mayRun && !this.chat.mayRun(r.cwd) ? 'this instance may not run there' : null; }
	home() { return this.projects().find((x) => x.name === 'Home')?.path; }
	base(account) { return this.defaults?.peek(account) || this.home(); } // no project: the profile's default folder (Home without one or when gone); no wait (card text), dispatchNow() resolves
	where(p) { const mdl = [this.modelName(p.model), p.effort ? `${p.effort} effort` : null].filter(Boolean).join(', '); return p.target && p.target !== 'new' ? `Open chat "${clip(p.targetTitle || 'that chat', 40)}" · queued as its next message${mdl ? ' (keeps its own model)' : ''}` : `New chat in ${p.projectName || (p.project ? path.basename(p.project) : folderName(this.base(p.account), this.catalog(), this.home()))}${p.machineName ? ` on ${p.machineName}` : ''} · ${p.account}${mdl ? ' · ' + mdl : ''}`; }
	waitNote() { return (this.chat.restartBlocks ?? this.chat.restartHeld)?.call(this.chat) ? 'Waiting: build restarts for an update once the running work finishes. It starts by itself after that.' : `Waiting for a free slot: ${this.chat.working()} chats are working and build is set to run ${maxWorking()} at once (App Settings). It starts by itself when one finishes.`; }
	full() { return this.chat.working() + this.dispatching.size >= maxWorking() || Boolean((this.chat.restartBlocks ?? this.chat.restartHeld)?.call(this.chat)); } // a deploy waiting to restart counts as full: a new chat would only sit parked // one limit for everything: App Settings, "Chats working at once"
	// a card whose thought holds a risky phrase of his (or an old card the model called risky): a Go ahead on it approves that step
	risky(c) { return Boolean(c.proposal?.g?.held) || c.kind === 'risky'; }
	running() { return this.data.cards.filter((c) => c.col === 'doing' && c.session && this.chat.views.get(c.session)?.live?.working).length; }

	/* ----- out ----- */
	// one start per card: a tap on Dispatch and the auto start (or two taps) can overlap while the first chat's process starts
	async dispatch(c, opts = {}) {
		if (this.dispatching.has(c.id)) throw Object.assign(new Error('already starting'), { status: 409 });
		this.dispatching.add(c.id);
		try { return await this.dispatchNow(c, opts); } finally { this.dispatching.delete(c.id); }
	}
	async dispatchNow(c, { ok = false } = {}) {
		const p = c.proposal; if (!p) throw Object.assign(new Error('not sorted yet'), { status: 409 });
		clearTimeout(this.timers.get(c.id)); this.timers.delete(c.id);
		const home = this.projects().find((x) => x.name === 'Home')?.path;
		const base = p.project || (this.defaults ? (await this.defaults.resolve(p.account)).cwd : home); // no project: the profile's default folder
		const proj = p.project ? this.catalog().find((x) => x.path === p.project) : projectFor(base, this.catalog());
		// one note for every chat (dispatchNote()): it works out for itself whether it is a question, code work or anything else
		const rules = dispatchNote(proj, { ok });
		// what would have held it before (risky words, unclear, auto:false) goes to the chat; a Go ahead he tapped approves the risky step
		// (old proposals have no p.g and no guard). ok drops only the risky part: an unclear question or an auto:false note stays.
		const gn = p.g ? guardNote({ ...p.g, ...(ok ? { held: null } : {}) }) : p.guard || '', guard = gn ? gn + '\n\n' : '';
		let v, created = false;
		// an open chat: his own pick is never second-guessed; the dispatcher's is checked again now (it may have got busy since)
		if (p.target && p.target !== 'new') {
			v = await this.chat.view(p.target).catch(() => null);
			const why = p.pickedBy === 'ben' ? (v ? null : 'that chat is not there any more') : this.mayNot(v) || reuseBlock(v && this.facts(v), { cwd: base, account: p.account, home, machine: p.machine });
			if (why) { v = null; p.reason = `${p.reason ? p.reason + ' ' : ''}Started a new chat instead of "${clip(p.targetTitle || 'that chat', 40)}": ${why}.`.trim(); p.target = 'new'; p.where = this.where(p); }
		}
		if (v) await this.chat.message(v, { text: `${p.brief}\n\n${guard}${FOLLOW_UP}\n\n${rules}`, when: 'after' });
		else {
			let cwd = base;
			const remote = p.machine && p.machine !== 'local'; if (!remote && this.chat.mayRun && !this.chat.mayRun(cwd)) cwd = this.projects().find((x) => x.name === 'Scratch')?.path || cwd; // a test instance may only run inside its scratch folder
			if (remote) await checkOnMachine(this.chat, p, cwd); v = await this.chat.create({ cwd, account: p.account, ...(remote ? { machine: p.machine } : {}) }); created = true;
			if (!p.project) { p.projectName = folderName(cwd, this.catalog(), home); p.where = this.where(p); }
			this.chat.store.upsertSession(v.id, { title: shortOf(p.short, c.title), titleByUser: true, titleAuto: true, board: c.id, ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) });
			await this.chat.message(v, { text: `${p.brief}\n\n${guard}${rules}` });
		}
		const out = this.touch(c, { col: 'doing', state: 'dispatched', kind: undefined, work: undefined, ship: Boolean(proj?.ship), newChat: created, session: v.id, dispatchedAt: Date.now(), autoAt: null, ask: null, note: null, waiting: false, repo: undefined });
		// what a later Review waits for (reviewNeeds()): "Done:" outside a git repository. Looked up beside the dispatch, not before it
		// (the card is in Doing at once; the answer is in long before the turn ends; null = the disk did not answer, the card says nothing)
		const sess = v.id; inRepo(v.cwd || p.project || home).then((repo) => { if (repo != null && c.session === sess && c.repo === undefined) { c.repo = repo; this.save(); } }, () => {});
		return out;
	}
	// cards follow their chats: called (debounced) whenever any session's status changes
	syncSoon() { if (!this.data || this.syncTimer) return; this.syncTimer = setTimeout(() => { this.syncTimer = null; this.sync(); }, 400); }
	sync() {
		let changed = false;
		for (const c of this.data.cards) {
			if (c.archiveWhenRead) { delete c.archiveWhenRead; changed = true; } // left by the removed auto-archive: such a chat simply stays
			if (!c.session || !['doing', 'need', 'review'].includes(c.col) || (c.col === 'need' && c.ask?.type !== 'chat')) continue;
			const v = this.chat.views.get(c.session), meta = this.chat.store.session(c.session) || {};
			const state = v?.live ? v.live.state() : 'asleep', queued = v?.queued?.length || 0;
			// a chat that ended its turn but left a background command or agent running is not finished: it is told when the job ends
			// … or is waiting for another chat's background reply (send with reply: true, in the background), which starts its next turn
			const bg = (v?.live?.tasks ? [...v.live.tasks.values()].some((x) => x.background) : false) || Boolean(this.chat.awaitingReply?.(c.session));
			// a Review card stays in Review while he works in its chat; it moves on only when a later turn ends saying it merged
			// only a chat the board started for this task: in one of his own chats a later "Merged:" may be about other work
			// … nor by a later card's turn while a newer card handed this same chat (same-topic reuse) is not Done: that card follows it now
			if (c.col === 'review') { if (this.data.cards.some((x) => x !== c && x.session === c.session && (x.dispatchedAt || 0) > (c.finishedAt || 0))) continue; if ((c.newChat !== false || meta.board || c.tracked) && (meta.lastResultAt || 0) > (c.finishedAt || 0) && state !== 'running' && state !== 'requires_action' && !queued && !bg && closesReview(c, meta.preview)) { Object.assign(c, { col: 'done', result: clip(meta.preview || '', 600), finishedAt: Date.now(), updated: Date.now() }); changed = true; this.notify(c, meta); } continue; }
			if (state === 'requires_action') { if (c.col !== 'need') { Object.assign(c, { col: 'need', ask: { type: 'chat', q: 'Its chat is asking you something.' }, updated: Date.now() }); changed = true; this.onUpdate?.(c, 'asking'); } continue; }
			if (state === 'running' || queued || bg) { if (c.col !== 'doing') { Object.assign(c, { col: 'doing', ask: null, updated: Date.now() }); changed = true; } continue; }
			// a question card that does not hold the chat (lib/chat.mjs openAsk): its turn ended, but the work waits for his answer
			// … unless the turn already ended with its closing line and every open card was posted before it (architecture review, 2026-11-25): then the work is finished and the card only shows that a question is still open
			const nAsks = this.chat.openAsks?.(c.session) || 0;
			let stale = false;
			if (nAsks) {
				const open = Object.values(meta.asks || {}).filter((a) => a?.state === 'open');
				stale = c.kind !== 'question' && open.length === nAsks && (meta.lastResultAt || 0) > (c.dispatchedAt || 0) && closes(c, meta.preview) && open.every((a) => (a.at || 0) < (meta.lastResultAt || 0));
			}
			if (nAsks && !stale) { if (c.col !== 'need') { Object.assign(c, { col: 'need', ask: { type: 'chat', q: 'Its chat is asking you something.' }, updated: Date.now() }); changed = true; this.onUpdate?.(c, 'asking'); this.notifyAsk(c, meta); } continue; }
			// a chat that set a wake hook (lib/wakes.mjs: after a deploy restart, a unit ending, a time) and ended its turn is still at work:
			// the card stays in Doing, and nothing is pushed as ready for review. It replaces only the final "turn ended" decision below: an open
			// question card above still moves the card to Needs you (with its push). A waiting hook is not "working" for the limit, busy() or canSleep().
			if ((this.chat.wakes?.count?.(c.session) || 0) > 0) { if (c.col !== 'doing') { Object.assign(c, { col: 'doing', ask: null, updated: Date.now() }); changed = true; } continue; }
			if ((meta.lastResultAt || 0) > (c.dispatchedAt || 0)) {
				const result = clip(meta.preview || '', 600), closed = closes(c, meta.preview);
				Object.assign(c, { col: closed ? 'done' : 'review', ask: null, result, finishedAt: Date.now(), updated: Date.now(), reviewNeeds: closed ? undefined : reviewNeeds(c, meta.preview), openQuestion: stale || undefined }); changed = true;
				// an answered question's chat is never archived by the board (Ben, 2026-11-17): only he archives a chat
				this.notify(c, meta); this.onUpdate?.(c, 'finished');
			}
		}
		// a slot opened: the oldest waiting thought gets its cancel window
		if (!this.full()) { const w = [...this.data.cards].reverse().find((c) => c.waiting && c.col === 'inbox' && c.state === 'proposed'); if (w) { this.arm(w); changed = false; } }
		if (changed) this.save();
	}
	// A card's push is held PUSH_HOLD, then dropped if he has read the chat meanwhile (an open page marks it seen) or the card
	// moved on (its chat started again; whatever moves it next pushes if it needs to). A newer push for the same card replaces
	// the held one. Whatever is left goes out as ONE push: the card itself, or "N board cards" opening the board.
	// What the push says (Ben, 2026-11-17: "notifications are so nondescript"): the title names the project and the task, the
	// first body line the outcome, then the gist of the chat's final reply (its opening lines, without the status line), and the
	// outcome is said in words (no emoji or tags, Ben 2026-11-17), so a glance tells answered / live / merged / for review / not merged apart.
	notify(c, meta = {}) {
		if (process.env.BOARD_NOTIFY === '0') return;
		const v = this.chat.views.get(c.session), m = pushText(c, finalReply(v) || meta.preview || '');
		this.pushes = this.pushes.filter((p) => p.card !== c.id);
		this.pushes.push({ ...m, card: c.id, session: c.session, col: c.col, at: Date.now() });
		if (!this.pushTimer) { this.pushTimer = setTimeout(() => this.flushPushes(), PUSH_HOLD); this.pushTimer.unref?.(); }
	}
	// a dispatched chat that stops on a question card: one held push, "Needs you: <first question>" (architecture review, 2026-11-25)
	notifyAsk(c, meta = {}) {
		if (process.env.BOARD_NOTIFY === '0') return;
		const open = Object.values(meta.asks || {}).filter((a) => a?.state === 'open').sort((x, y) => (y.at || 0) - (x.at || 0))[0];
		const q0 = open?.questions?.[0], q = clip(String(q0?.question || q0?.header || '').replace(/\s+/g, ' ').trim(), 200);
		const project = c.proposal?.projectName || (c.project ? path.basename(c.project) : 'Home'), task = clip(c.title || 'task', 70);
		const body = `Needs you${q ? ': ' + q : ''}`;
		this.pushes = this.pushes.filter((p) => p.card !== c.id);
		this.pushes.push({ kind: 'asking', project, task, outcome: 'Needs you', line: `${task} (${project}): ${clip(body, 150)}`, title: `${project}: ${task}`, body, card: c.id, session: c.session, col: c.col, at: Date.now(), askAt: open?.at || Date.now() });
		if (!this.pushTimer) { this.pushTimer = setTimeout(() => this.flushPushes(), PUSH_HOLD); this.pushTimer.unref?.(); }
	}
	flushPushes() {
		clearTimeout(this.pushTimer); this.pushTimer = null;
		const due = this.pushes.splice(0).filter((p) => {
			const meta = this.chat.store.session(p.session) || {}, c = this.data?.cards.find((x) => x.id === p.card);
			if (c && c.col !== p.col) return false;
			if (p.kind === 'asking') return !((meta.seenAt || 0) >= (p.askAt || p.at)); // he has opened the chat since the question was posted
			return !(meta.lastResultAt && (meta.seenAt || 0) >= meta.lastResultAt); // he has read it since it finished
		});
		if (!due.length) return 0;
		if (due.length === 1) { const p = due[0]; this.send(['-t', p.title, '--click', chatLink(this.origin, p.session), p.body.slice(0, 600)]); return 1; }
		const body = due.map((p) => p.line).join('\n').slice(0, 1500);
		const n = (re) => due.filter((p) => re.test(p.kind)).length, parts = [[n(/^(live|merged)$/), 'merged'], [n(/^review$/), 'for review'], [n(/^failed$/), 'not merged'], [n(/^done$/), 'done'], [n(/^notdone$/), 'not done'], [n(/^answer$/), 'answered'], [n(/^asking$/), 'needing you']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
		this.send(['-t', `Board: ${parts.join(', ')}`, '--click', `${this.origin}/#/board`, body]);
		return due.length;
	}

	/* ----- his taps ----- */
	async act(id, action, b = {}) {
		await this.load(); const c = this.card(id);
		if (action === 'dispatch') return this.out(await this.dispatch(c, { ok: this.risky(c) && Boolean(b.ok) }));
		if (action === 'cancel') { // cancelled in its window: it moves to Needs you, so it is never parked anywhere else
				clearTimeout(this.timers.get(c.id)); this.timers.delete(c.id);
				return this.out(this.touch(c, { col: 'need', autoAt: null, waiting: false, note: null, ask: { type: 'ok', q: 'You held this back. Start it after all?', opts: ['Go ahead', 'Not now'] } }));
			}
		if (action === 'answer') {
			if (c.col !== 'need' || !c.ask) throw Object.assign(new Error('nothing to answer'), { status: 409 });
			// the card keeps what he answered (`answered`), so wherever it goes next it shows that the answer arrived
			const said = { q: c.ask.q, text: '', at: Date.now() };
			// a second tap while "Go ahead" is still starting its chat would start a second one
			if (this.answering.has(c.id)) throw Object.assign(new Error('already answered: starting it now'), { status: 409 });
			if (c.ask.type === 'ok' && b.answer === 'Go ahead' && !c.proposal) { said.text = 'Go ahead'; this.touch(c, { state: 'sorting', col: 'inbox', ask: null, note: null, answered: said }); this.startSort(c); return this.out(c); } // it never got sorted: sort it again
			if (c.ask.type === 'ok' && b.answer === 'Go ahead') { this.answering.add(c.id); try { said.text = 'Go ahead'; return this.out(this.touch(await this.dispatch(c, { ok: this.risky(c) && (c.ask.approve === true || /Start it anyway\?$/.test(c.ask.q || '')) }), { answered: said })); } finally { this.answering.delete(c.id); } }
			if (c.ask.type === 'ok') { said.text = 'Not now'; return this.out(this.touch(c, { col: 'done', state: 'dismissed', ask: null, answered: said, note: null, result: 'Not now: nothing was started.', finishedAt: Date.now() })); }
			if (c.ask.type === 'text') { const more = String(b.answer || '').trim().slice(0, 2000); if (!more) throw Object.assign(new Error('say a little more'), { status: 400 }); said.text = more; this.touch(c, { text: `${c.text}\n(${more})`, asked: [...(Array.isArray(c.asked) ? c.asked : []), { q: c.ask.q, a: more }].slice(-6), col: 'inbox', state: 'sorting', ask: null, proposal: null, answered: said }); this.startSort(c); return this.out(c); }
			throw Object.assign(new Error('answer that one in its chat'), { status: 409 });
		}
		if (action === 'retry') { this.touch(c, { state: 'sorting', note: null, proposal: null, col: 'inbox', ask: null, answered: null }); this.startSort(c); return this.out(c); }
		if (action === 'task') { // turn a digest item into a thought of his own: sorted and started like one he typed, optionally with his own instruction
			// a digest item takes what it came with (who it is from, the gist, the link) into the brief, so the chat can find it
			if (c.state === 'digest') c.text = [c.title !== clip(c.text, 80) ? c.title : null, c.text, c.from ? `From: ${c.from}` : null, c.context ? `Context: ${c.context}` : null, c.link ? `Link: ${c.link}` : null].filter(Boolean).join('\n');
			const text = String(b.text || '').trim().slice(0, 2000); if (text) c.text = `${c.text}\n(${text})`;
			this.touch(c, { state: 'sorting', note: null, proposal: null, answered: null, confirmed: true }); this.startSort(c); return this.out(c);
		}
		if (action === 'done') return this.out(this.touch(c, { col: 'done', ask: null, autoAt: null }));
		if (action === 'reopen') { if (!c.session) { this.touch(c, { state: 'sorting', note: null, proposal: null, col: 'inbox', ask: null, answered: null, result: null }); this.startSort(c); return this.out(c); } return this.out(this.touch(c, { col: 'review', answered: null, finishedAt: Date.now() })); } // only a turn after this can close it again
		if (action === 'account') { if (!ACCOUNTS.some((a) => a.name === b.account)) throw Object.assign(new Error('unknown account'), { status: 400 }); if (c.proposal) c.proposal.account = b.account; return this.out(this.touch(c, { account: b.account, acctSet: true })); }
		if (action === 'target') { // he picks where it goes: "new", or one of his chats (never second-guessed)
			const started = () => !['inbox', 'need'].includes(c.col) || !c.proposal || c.session || this.dispatching.has(c.id) || this.answering.has(c.id);
			if (started()) throw Object.assign(new Error('already started'), { status: 409 });
			// load the chat first (a cold one reads its whole transcript), then check again and change the proposal with no await between
			const v = b.target === 'new' ? null : typeof b.target === 'string' && /^[0-9a-f-]{36}$/.test(b.target) ? await this.chat.view(b.target).catch(() => null) : null;
			if (b.target !== 'new' && !v) throw Object.assign(new Error('no such chat'), { status: 404 });
			if (started()) throw Object.assign(new Error('already started'), { status: 409 });
			const p = c.proposal;
			if (b.target === 'new') { Object.assign(p, { target: 'new', targetTitle: null, pickedBy: 'ben' }); if (p.home0) Object.assign(p, p.home0); delete p.home0; }
			else {
				const proj = this.catalog().filter((x) => x.name !== 'Home' && inside(v.cwd, x.path)).sort((a, b2) => b2.path.length - a.path.length)[0];
				p.home0 ||= { project: p.project, projectName: p.projectName, account: p.account, ship: p.ship, auto: p.auto };
				Object.assign(p, { target: v.id, targetTitle: v.status().title || 'that chat', pickedBy: 'ben', account: v.account, project: proj?.path || (path.resolve(v.cwd) === path.resolve(this.home() || '') ? null : v.cwd), projectName: proj?.name || (path.resolve(v.cwd) === path.resolve(this.home() || '') ? 'Home' : path.basename(v.cwd)), ship: Boolean(proj?.ship), auto: proj ? proj.auto : true });
			}
			p.where = this.where(p);
			this.guard(c, p); // the new place may need a different guard (auto:false); it still starts by itself
			return this.out(this.touch(c, { account: p.account, project: p.project }));
		}
		if (action === 'drop') { clearTimeout(this.timers.get(c.id)); this.timers.delete(c.id); this.data.cards = this.data.cards.filter((x) => x !== c); this.save(); return { ok: true }; }
		throw Object.assign(new Error('no such action'), { status: 404 });
	}
	/* Drop folder (Ben, 2026-11-17: "scrape emails and populate the inbox"): DATA_DIR/board-inbox/*.json, each `{items: [...]}`, an
	   array, or one item, every item shaped like POST /api/board's body (text, source, from, context, account, title, link, key).
	   A sweep running on this box cannot reach the API (it listens on the LAN address and only believes the Pi and loopback, and
	   the passkey lock may be on), and must not write board.json under a running server, so it drops a file here instead. Read at
	   boot and every INGEST_MS; a file is removed once read (an unreadable one is renamed *.bad); `*.tmp` is left alone, so a writer
	   writes x.json.tmp and renames it. */
	async ingest() {
		let names = []; try { names = (await fs.readdir(this.drop)).filter((n) => n.endsWith('.json')).sort(); } catch { return 0; }
		if (!names.length) return 0;
		await this.load(); let added = 0;
		for (const n of names) {
			const f = path.join(this.drop, n); let items;
			try { const j = JSON.parse(await fs.readFile(f, 'utf8')); items = Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : [j]; } // state-ok: a drop file: a bad one is moved aside as .bad
			catch (e) { console.error('[board] drop file unreadable:', n, e.message); await fs.rename(f, f + '.bad').catch(() => {}); continue; }
			for (const it of items.slice(0, 200)) {
				if (!it || typeof it !== 'object') continue;
				if (it.done !== undefined) { if (this.closeBy(it.done, it.note)) added++; continue; }
				try { const r = await this.add({ ...it, source: typeof it.source === 'string' && it.source !== 'thought' ? it.source : 'digest' }); if (!r.skipped) added++; }
				catch (e) { console.error('[board] drop item refused:', n, e.message); }
			}
			await fs.unlink(f).catch(() => {});
		}
		if (added) console.log(`[board] ${added} digest item(s) from the drop folder`);
		return added;
	}
	/* `{done: "<session or card id>", note}` in the drop folder (Ben, 2026-11-17: "mark as done when merged"): a chat that merged and
	   deployed its own work (projects file `ship`) moves its card to Done itself; the chat's session id is the name of its
	   $BUILD_PROGRESS file. Only cards that are not Done yet; sync() never moves a Done card back. */
	closeBy(id, note) {
		id = String(id || ''); if (!/^[0-9a-f-]{6,36}$/i.test(id)) return 0;
		const cs = this.data.cards.filter((c) => c.col !== 'done' && (c.session === id || c.id === id));
		for (const c of cs) { clearTimeout(this.timers.get(c.id)); this.timers.delete(c.id); this.touch(c, { col: 'done', ask: null, autoAt: null, waiting: false, finishedAt: Date.now(), ...(note ? { result: clip(note, 600) } : {}) }); }
		if (cs.length) console.log(`[board] ${cs.length} card(s) marked done from the drop folder`);
		return cs.length;
	}
	watchDrop() { const run = () => this.ingest().catch((e) => console.error('[board] ingest', e.message)); run(); setInterval(run, INGEST_MS).unref(); }
}
