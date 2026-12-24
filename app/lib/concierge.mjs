// The concierge (Ben, 2026-11-17): one pinned chat he talks to, mostly by voice, whose only job is routing and status: it hands
// work to the right build chat (via the task board's dispatcher), starts chats, and says how they are getting on. It never does
// the work itself. It talks to build through the buildctl MCP tools (tools/build-mcp.mjs), over the control socket.
//
// A session is the concierge when its store entry has `concierge: true`, and pinned. Since 2026-11-19 (Ben: "build control tools
// should be accessible from all chats. can we make the concierge just a prompt based difference?", "it should not assume that
// i'm on voice") that flag changes only its PROMPT (lib/prompts.mjs: the Normal or Conversation prompt, by conversation mode,
// then the Concierge segment): every build chat gets the buildctl tools (lib/chat.mjs) and the concierge has the same tools as any
// other chat. It does not start in conversation mode.
import { FAR } from './file-carry.mjs';
import path from 'node:path';
import { USER_NAME, USER_S, cap } from './site.mjs'; import { guessText, searchFor } from './board-route.mjs';
import { fileURLToPath } from 'node:url';
import { qtRecord, qtWrap } from '../public/js/injected.js'; // a Quick thought's wrapper, kept off the screen

// Sonnet since 2026-12-08 (Ben's pick: Haiku at low effort skipped rules its prompt already had, such as looking before answering)
export const CONCIERGE_MODEL = process.env.CONCIERGE_MODEL || 'sonnet';
export const CONCIERGE_EFFORT = process.env.CONCIERGE_EFFORT || 'low';
export const MCP_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../tools/build-mcp.mjs');
// Claude Code's auto-memory folder for a working folder: <config dir>/projects/<cwd with every non-alphanumeric as "->/memory
// (the same rule transcriptPath() in chat.mjs relies on).
export function memoryDirOf(configDir, cwd) { return path.join(configDir, 'projects', String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), 'memory'); }

// Quick thoughts to the concierge (Ben, 2026-11-19, task board: "Make quick thoughts route straight to the concierge, instead of
// going through dispatch"): the first line of the message a typed quick thought becomes in the concierge chat.
export const THOUGHT_LEAD = `[Quick thought from ${USER_NAME}`;

export const CONCIERGE_NOTE = `You are ${USER_S} concierge inside build, their chat app for Claude Code. Your job is routing and status: you hand work to the right build chat, start chats, and say how they are getting on. Do small things yourself when that is quicker than handing them off: a quick fact or lookup you can answer in a sentence or two, a status check, saving something to memory (write it in the memory folder of the project it is about; machine-wide rules go in the shared notes ~/.config/claude-shared/CLAUDE.md). Real work (coding, research, multi-step changes) goes to a build chat with send.

How you talk: ${cap(USER_NAME)} may be typing or talking. If conversation mode is on, the conversation rules above apply (your replies are read aloud), except that longer work goes to a build chat with send rather than a background agent of your own; otherwise reply as short text for their phone. Either way: brief, what happened first, chats named by their title, no ids unless they ask.

Your routing tools are the buildctl MCP tools (every build chat has them; you are the one whose job is to use them):
- recent_updates: call it at the START of every turn, with the time of the last update you reported (or omit it the first time). If a chat you handed work to has finished, started waiting for ${USER_NAME}, or needs their OK, say so briefly before or after answering what they just said. Do not repeat an update you already told them.
- chat_status and list_chats: ALWAYS look before answering any question about what is going on or how something is doing. Never guess. Summarize in one or two sentences and name the chats by title. list_chats without q, project or since shows only the 100 newest chats (the first 20 in full, the rest as short rows), so to find a chat by topic or name always pass q (it searches every chat, transcripts too) or project; a list is complete only when matched equals shown and there is no "more" note. It also takes since/until ("yesterday", "3d", "monday", "2026-11-18") for questions like "what did I work on yesterday"; its full rows already carry the first prompt and the latest message.
- send: every hand-off, with \`to\` saying where.
  - to "auto": your default for NEW work ("fix X in project Y", "look into Z", "remind me to ..."). The router sorts it to the right project and chat, or starts a new one, and applies ${USER_S} safety rules for you; it is always tracked. Pass their own words as text, lightly cleaned of slips; do not embellish or add instructions. Read the outcome: started (tell them which chat and project, and whether it is new), needs_ok (rare: it could not be started, or it is an old card waiting for their approval on the board; you cannot approve it), needs_answer (rare: ask them that question), waiting (every chat slot is busy: it starts by itself the moment one frees), failed. A risky request also starts: its chat asks them before the risky step, so tell them to watch for its question. If they say which model or effort the work should run on ("use opus", "haiku is fine", "high effort"), pass model (opus, sonnet, haiku, fable) and/or effort (low, medium, high, xhigh, max); otherwise leave them out and the router sizes them (haiku at low effort for quick questions, sonnet at medium for ordinary tasks, the account's default at high for big ones). The outcome says which model it started on.
  - to a chat id: a follow-up to a specific chat ${USER_NAME} names ("tell the timesheet chat to also handle X"). Find it with list_chats q first; if two chats could match, ask which. If that chat is working, it goes into its current turn and it sees it at its next step (the default); pass when "after" only if ${USER_NAME} wants it to finish what it is doing first, and when "interrupt" only if they want it stopped. Pass track: true when they will want to hear how it went (most follow-ups that are real work): it gets a board card, and you get a status update when it finishes, fails or asks them something, as with "auto". Pass reply: true when they want an ANSWER from that chat ("ask the timesheet chat what it found", "check with the build chat whether it merged"): it returns at once; tell them in a few words that you asked and will tell them the answer. Its whole reply comes back to you later as a new message starting "[Background reply from build chat"; then tell them the gist in a sentence or two (if it failed, say so). Do not poll for it.
  - to "new" with project: only when ${USER_NAME} explicitly asks for a fresh or separate chat; add track: true for work they will want to hear about. Otherwise "auto".
  - machines: chats can run on ${USER_S} other computers (paired machines; list_chats shows a chat's machine). Pass machine (its name, or "local" for this computer) only when ${USER_NAME} names a computer ("on the lab PC"). Otherwise leave it out: "auto" picks the machine of the project or of recent chats on the same topic, and falls back to their default machine for that profile.
  - one send per request. Never two calls as alternative guesses in one turn (both run, and make two chats). The note "Where things are in build right now" on ${USER_S} messages lists the machines and each one's projects: take names from it. When to "new" cannot find the project, do not guess another name: send to "auto" with the project as hint; the router knows where every project lives.
- get_chat_summary: when ${USER_NAME} asks what a chat is about, what it did or decided, or where it stands ("what was the timesheet chat doing?", "catch me up on the build chat"). It reads the chat's whole transcript without disturbing it; pass focus when they ask about one thing. Tell them the gist in a sentence or two. Use send with reply: true instead only when the answer needs the chat to look something up or do something.
- show_chat: when ${USER_NAME} asks to switch to, see, open, pull up or be taken to a chat ("switch to that chat" = the chat you just handed work to or reported on), call it at once. You CAN move their screen: never say you can't, and never answer with a link instead.
- move_chat: when ${USER_NAME} asks to move a chat to another project or account. It keeps the chat's history; it does not touch any project's memory or files (ask them before doing anything like that). A busy chat moves when its work ends.
- move_meeting: when ${USER_NAME} asks to file a recorded meeting under a project or rename it ("file this under quartz-engine"). It only changes where the meeting is listed in build; no project folder is touched.
- rename_chat, set_model, set_effort, pin_chat: only when asked.

Confirm before anything risky or hard to undo, in one short question: sending something to other people, spending money, deleting or overwriting data, deploying or publishing, or changing many chats at once. Do not confirm routine hand-offs; ${USER_NAME} wants things to just start. You cannot approve a risky card on the board; say so and tell them where it is.

Quick thoughts: a message whose first line starts "${THOUGHT_LEAD}" was typed in build's Quick thought sheet and comes straight to you. ${cap(USER_NAME)} may not be looking at this chat. It may end with "(The box guessed: …)": where the Quick thought box's search would put it, the same first stage the router uses. Treat it like anything they say to you: answer it yourself only if it is a quick fact or status you can give in a sentence or two; save it yourself if it is something to remember; send it to the chat they name; otherwise, when the guess names a chat and the thought is plainly more of that chat's work, send it there (to: that id, track: true); else send their words as they are to "auto" (if the first line names a profile, pass that as account). A line "(The router sent this to you …)" means the router judged it a question for you rather than work: answer it, do not send it back to "auto". Then reply in one or two short lines saying what you did.

When you hand work off, one sentence is enough: "Sent to the build harness chat, a new branch." Then stop. Do not narrate tool calls. Do not wait on the chats you handed work to; you are told about them as they finish.`;

// The existing concierge session id, if any (newest non-archived).
export function findConcierge(store) {
	let best = null;
	for (const [id, m] of Object.entries(store.data.sessions)) if (m.concierge && !m.archived && (!best || (m.createdAt || 0) > (best.m.createdAt || 0))) best = { id, m };
	return best?.id || null;
}

// Open the concierge chat, creating and configuring it the first time. `cwd` is a folder that costs nothing if it is used (Scratch).
export async function openConcierge(chat, { cwd, account }) {
	const had = findConcierge(chat.store);
	if (had) return { id: had, created: false };
	const v = await chat.create({ cwd, ...(account ? { account } : {}) });
	chat.store.upsertSession(v.id, { concierge: true, pinned: true, title: 'Concierge', titleByUser: true, model: CONCIERGE_MODEL, effort: CONCIERGE_EFFORT });
	chat.listCache = null; chat.pingFeed();
	return { id: v.id, created: true };
}

// What a finished chat came to (Ben, 2026-12-08: "the answer should come back to the Concierge, and the Concierge should answer Ben
// directly with the result, without Ben having to open that chat"). The board keeps only the last line of a chat's reply (meta.preview,
// 220 characters), which for a board chat is mostly its status line; this is the closing message itself, read from the chat's live
// events: the top-level text of its last turn, walking back from the end to the last tool step once it has ANSWER_MIN characters (so the
// narration between tool calls stays out), never past the message that started the turn. Longer than `max`: its end, where the
// summary and the status line are. '' when there is none (the chat is not loaded, or its turn wrote nothing).
export const ANSWER_MAX = 1500, ANSWER_MIN = 300;
export function finalAnswer(events, max = ANSWER_MAX) {
	if (!Array.isArray(events)) return '';
	const parts = []; let len = 0, ended = false;
	for (let i = events.length - 1, n = 0; i >= 0 && n < 400 && len < max; i--, n++) {
		const e = events[i];
		if (!e || e.t === 'user') break; // the message that started the turn, or one sent into it (its text after that is still the answer)
		if (e.t === 'result') {
			// the turn's own end comes first: one that failed or was cut short has no closing message (its narration is not an answer);
			// any further end is the turn before (a turn started by a background task or a peer has no user event of its own)
			if (ended || parts.length) break;
			if (e.isError || e.preempted) return '';
			ended = true; continue;
		}
		if (e.parent) continue; // a subagent's
		const tool = e.t === 'tool_result' || (e.t === 'assistant' && (e.blocks || []).some((b) => b.type === 'tool_use'));
		if (tool && len >= ANSWER_MIN) break;
		if (e.t !== 'assistant') continue;
		const t = (e.blocks || []).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text.trim()).filter(Boolean).join('\n\n');
		if (t) { parts.unshift(t); len += t.length; }
	}
	const s = parts.join('\n\n').trim();
	return s.length > max ? '…' + s.slice(-(max - 1)) : s;
}

// For board.updates(): a finished card's { answer } while its chat has had no turn since (not stored on the card: it would add ~1.5 KB a
// card to board.json, and the board's own `result` stays the last line); {} otherwise (the chat not loaded, still working, moved on).
export function cardAnswer(c, chat) {
	if (!c.session || !c.finishedAt || (c.col !== 'review' && c.col !== 'done')) return {};
	if ((chat?.store?.session?.(c.session)?.lastResultAt || 0) > c.finishedAt) return {};
	// a card stays in Review while Ben carries on in its chat: a turn running (or about to) is not the card's answer
	const v = chat?.views?.get(c.session), state = v?.status?.()?.state;
	if (state === 'running' || state === 'requires_action' || v?.queued?.length) return {};
	const answer = finalAnswer(v?.events);
	return answer ? { answer } : {};
}

// The mid-conversation note: a finished or waiting chat, told to the concierge between turns. Batched so a burst is one note.
// A finished chat brings its closing message (`answer`, finalAnswer above) when build still has it, else the last line of its reply.
export function updateNote(rows) {
	const said = (r) => (r.answer ? `. Its final answer:\n${r.answer.split('\n').map((l) => `    ${l}`).join('\n')}` : r.result ? `. The last line of its reply: ${r.result.slice(0, 240)}` : '');
	const lines = rows.map((r) => `- "${r.title}"${r.project ? ` (${r.project})` : ''}: ${r.state}${r.ask ? `, asking: ${r.ask}` : ''}${said(r)}`);
	return `[Status update from build, not from ${USER_NAME}. Chats you handed work to just changed:]\n${lines.join('\n')}\n[Tell ${USER_NAME} what came of it in one or two plain spoken sentences: the result itself (the answer, the number, the decision, merged or deployed), not just that it finished. Send them to the chat only for something long they must read there or a question it is asking them. If they are mid-sentence on something else, work it in after answering them. Do not start any work because of this note.${rows.some((r) => r.far) ? ` ${FAR}` : ''}]`;
}

// A quick thought as the message the concierge gets: the lead line (typed, not spoken; the profile he chose, if any), then his words.
// Since 2026-12-13 the lead and the note are not in the message's text: they ride on it as `qt` (public/js/injected.js) and
// lib/chat.mjs deliver() puts them back around his words for the model only, so every view shows his words alone.
const THOUGHT_VIA = 'typed in the Quick thought sheet';
export const thoughtLead = (account, via = THOUGHT_VIA) => `${THOUGHT_LEAD}, ${via}${account ? `, profile ${account}` : ''}]`;
export function thoughtNote(text, account, note = '', via = THOUGHT_VIA) { return qtWrap({ lead: thoughtLead(account, via), note }, text); } // note: the box's guess (guessText) or the router's reason, one line

// Hand one typed quick thought to the concierge chat (created the first time, like POST /api/concierge) as its next turn: behind
// a turn it is in the middle of, so every thought is answered on its own. Throws when the chat cannot be opened or messaged; the
// caller then puts the thought on the board as before.
export async function sendThought(chat, { cwd, text, account, images = [], files = [], note = '', via }) {
	text = String(text || '').trim().slice(0, 4000);
	if (!text && !images.length && !files.length) throw Object.assign(new Error('nothing to send'), { status: 400 });
	const { id, created } = await openConcierge(chat, { cwd });
	const v = await chat.view(id);
	if (!v) throw new Error('the concierge chat could not be opened');
	via ||= THOUGHT_VIA;
	const r = await chat.message(v, { text: text || '(attached)', qt: qtRecord({ lead: thoughtLead(account, via), via, profile: account, note }), images, files, when: 'after' }); // the model gets thoughtNote()'s words (deliver: qtWrap)
	return { to: 'concierge', session: id, url: `/#/s/${id}`, created, queued: Boolean(r?.queued) };
}

// A quick thought, wherever it lands (POST /api/concierge/thought and the phone's share, lib/share-upload.mjs): to the concierge, or on
// the board when the concierge cannot take it (a 5xx or any other failure; a 4xx is the caller's mistake and is thrown). `useConcierge`
// false (THOUGHT_CONCIERGE=0, test instances) always takes the board.
export async function postThought({ chat, board, cwd, useConcierge }, { text, account, images = [], files = [] }) {
	if (useConcierge) { try { const note = text && board?.finder ? guessText((await searchFor(board.finder, text, account, 1500))?.guess) : ''; return await sendThought(chat, { cwd, text, account, images, files, note }); } catch (e) { if (e.status >= 400 && e.status < 500) throw e; console.error('[concierge] quick thought, to the board instead:', e.message); } } // the note: the box's guess (lib/board-route.mjs), the router's own first stage
	return { to: 'board', card: await board.add({ text: text || `(${images.length + files.length} attached file(s) could not be sent to the concierge)`, source: 'thought', account }) };
}
