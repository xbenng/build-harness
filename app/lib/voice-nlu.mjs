// Model fallback for spoken commands (Ben, 2026-11-17). lib/voice.mjs tries its regexes first (fast, local, STOP never gets here);
// an utterance that matches none of them but is short and command-ish is classified here by a small fast model, so fuzzy phrasings
// ("take me to the kitchen remodel one", "what chats do I have") and speech-to-text slips still work. Anything unsure, slow or failing
// returns null and the utterance goes to Claude exactly as before.
import Anthropic from '@anthropic-ai/sdk';
import { readFileSync, appendFileSync, statSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultConfigDir } from './bootenv.mjs';

export const NLU_MODEL = process.env.VOICE_NLU_MODEL || 'claude-haiku-5-5';
export const NLU_TIMEOUT_MS = Number(process.env.VOICE_NLU_TIMEOUT_MS || 2500); // counted from the speculative start (see interpret)
const OFF = process.env.VOICE_NLU === '0';
export const NLU_COMMANDS = ['next', 'previous', 'back', 'new', 'status', 'list', 'pin', 'unpin', 'archive', 'reread', 'reread2', 'help', 'switch', 'catch_up', 'search', 'show', 'mute', 'quick_thought', 'send', 'stop_chat', 'none'];

// cheap gate: short, and either names a chat/conversation/session or starts like a command (or asks what is running). Everything else
// never costs a model call: a call adds ~1.5 s before Claude hears the utterance, so "Go ahead." or "Run the tests again." must not
// pass. Tuned by replaying voice-nlu.log (architecture review, 2026-11-25).
const NOUN = /\b(chats?|conversations?|sessions?)\b/i;
const LEAD = /^(?:(?:hey|ok|okay|so|and|then|now|wait|um|uh|please|no|actually|can you|could you|would you|will you)[,\s]+)*(?:switch|jump|open|pin|unpin|archive|repeat|next|previous|prev|back|list|help|status|new|catch me up|update me|fill me in|recap|search|show me|mute|quick thought|note to self|start (?:a )?(?:new|fresh)|go (?:to|back|over)|take me|bring|pull|read (?:that|it|the|me)|say (?:that|it) again|what(?:'s| is| are)? (?:is |are )?(?:we |you )?(?:running|working)|what (?:are|is) (?:we|you) working|is anything (?:running|working))\b/i;
const STATUS = /\b(?:say|read) (?:that|it|the last (?:bit|part|one)|that last bit) again\b|\b(?:what|anything)\b.*\b(?:running|working on)\b/i;

// Replies to Claude (Ben says "yes", "go ahead", "why ...", "can you help me ..." to Claude all day) never wait for the model unless
// they also name a chat or start with an app action word (voice intents stage 1, 2026-12-08: "a stricter gate so replies to Claude never wait").
const REPLY = /^(?:(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|so|and|but|well|right|sure|actually|wait|hmm|um|uh)\b[,.!\s]*)*(?:yes|yeah|yep|no|nope|why|how|what if|what about|can you|could you|would you|will you|please|go ahead|do it|i think|i want|i need|let'?s|we should|is it|are you|did you|does it|do you|it'?s|that'?s|this is|there'?s)\b/i;
const ACTION = /\b(?:switch|jump|open|pin|unpin|archive|next|previous|go back|take me|bring me|pull up|read (?:that|it|the last|me)|say (?:that|it) again|repeat that|list (?:my |the |all )?(?:chats|them)|new chat|start a new|catch me up|update me|mute|quick thought|note to self)\b/i;
export function plausibleCommand(text, maxWords = 7) {
	text = String(text ?? '').trim();
	const w = text.split(/\s+/).filter(Boolean);
	if (!w.length || w.length > maxWords) return false;
	if (REPLY.test(text) && !NOUN.test(text) && !ACTION.test(text)) return false;
	return NOUN.test(text) || LEAD.test(text) || STATUS.test(text);
}

/* ---- one model call: the command AND the chat it names (stage 1, 2026-12-08) ----
   Was two calls in series (classify, then pickChat when the title matcher was stuck), each with its own 1.5 s cap; 43% of calls hit
   the cap. Measured 2026-12-08 from the maintainer's server: ~0.75-0.9 s on a warm connection, ~1.15-1.3 s after an idle gap (the TLS connection is
   re-opened; prompt size and prompt caching barely matter at this size). So the call now starts on the transcript snapshot taken in
   the end-of-speech pause (Voice.speculate), and the budget, 2.5 s, counts from that start: the pause hides most of it.
   The chats are labelled c1..cN; the model answers with a label, never free text, and only a label that was offered is accepted. */
const SCHEMA = {
	type: 'object',
	properties: {
		command: { type: 'string', enum: NLU_COMMANDS },
		chat: { type: ['string', 'null'], description: 'for switch: the label (c1, c2, ...) of the one chat meant, or null when none fits or several fit equally' },
		target: { type: ['string', 'null'], description: 'switch / catch_up: the words naming the chat as said; new: the folder/project name; show: files, desktop, board, list or close; otherwise null' },
		text: { type: ['string', 'null'], description: 'quick_thought: the thought; search: the words to search for; new: what the new chat should start on, if said; otherwise null' },
		confidence: { type: 'string', enum: ['high', 'medium', 'low'] }
	},
	required: ['command', 'chat', 'target', 'text', 'confidence'],
	additionalProperties: false
};
export const CC = "You are Claude Code, Anthropic's official CLI for Claude."; // a subscription (OAuth) token is only accepted with this as the first system block
// fixed, so it is cached (cache_control below; Haiku 5.5 caches prefixes from 512 tokens, this one is about 900)
export const SYSTEM = `You read one spoken utterance (speech-to-text, so it may contain mishearings) heard by a voice-controlled chat app, and decide whether the speaker is giving a command to the APP, or talking to the AI assistant in the open chat. Most utterances are for the assistant.

Commands:
- next: the next chat in the list. previous: the previous / last chat in the list. back: return to the chat they were just in.
- new: start a new chat; target = the folder/project name said, or null.
- status: what is running or waiting ("what are my chats up to", "is anything running").
- list: read out the recent chats.
- pin / unpin / archive: this chat (chat = null), or the chat named (chat = its label). Each is asked back before it happens.
- send: send a message to ANOTHER chat ("tell the kitchen remodel chat to rerun the scrape"); chat = its label, text = the message as said. Asked back first.
- stop_chat: stop ANOTHER chat that is working ("stop the kitchen remodel chat"); chat = its label.
- reread: read the assistant's last reply again. reread2: the reply before that.
- help: what can I say.
- catch_up: a short spoken update on what a chat did last and where it stands ("catch me up on the kitchen remodel chat", "how's the ice cream scoop chat doing", "update me on the last chat"); chat = its label, or null for the open chat. Not for a question about a topic.
- search: search their build chats for words, only when they ask for that ("search my chats for ratgdo"); text = the words. Searching code, files or the web is work for the assistant: none.
- show: put something on screen; target = files (the files pane), desktop, board (the task board), list (the chat list) or close (close the viewer / pane).
- mute: mute the microphone.
- quick_thought: a note or idea for later, handed to the concierge ("quick thought: ...", "note to self ..."); text = the thought as said.
- switch: open a particular chat. Set chat to the label of the chat meant, going by title and project (speech-to-text slips: "focus" for "Opus", "expert" for "effort", "walsh energies" for "Walsh Energy", "rat go" for "ratgdo"; words run together or split apart). Also set target to the words that named it. If no chat fits, or several fit equally, chat = null.
- none: anything else.

Rules:
- Choose a command ONLY if the whole utterance is a request to control the app. Requests to do work (write, fix, check, run, explain, search, change code, dispatch or start a task), questions about content, answers to the assistant ("yes", "go ahead", "no, the other way"), and sentences that merely mention chats are none.
- "that chat", "it", "the one you just made": the chats the assistant's last reply linked to or started (given below) are the likely ones; if none fits, none.
- A leading "no", "actually", "yes" or "okay" does not change the command: "No, open a new chat and switch to it" -> new.
- When unsure, none, or low confidence. A wrong command swallows what the speaker meant for the assistant, so it is worse than a missed one.
- new, pin, unpin, archive and quick_thought need a clear request (high confidence).

Examples:
"take me over to the kitchen remodel one" -> switch, chat = the label of "Kitchen remodel plan", target "kitchen remodel", high.
"switch me to the rat go one" -> switch, chat = the label of a ratgdo chat if there is one.
"what chats have I got" -> list. "list them all" -> list. "say that last bit again" -> reread. "wait, say that again" -> reread.
"what are my other chats up to" -> status. "what are we working on now" -> status.
"start fresh in birch agent" -> new, target "birch agent". "can you start a new chat" -> new, target null. "new chat in maple about the camera" -> new, target "maple", text "the camera".
"switch to that chat" right after the assistant started one -> switch to that chat's label. "mute the microphone" -> mute. "show me the files" -> show, target files.
"actually switch back to concierge chat" -> switch to the Concierge chat (back is only for "go back" / "switch back" with no name).
"open the file and check it" -> none. "can you archive the old logs folder" -> none. "can you dispatch a chat to debug this" -> none.
"yes, go ahead" -> none. "why didn't it start" -> none. "can you help me order DoorDash" -> none. "what did we decide about the budget" -> none.
"tell me about the stocks again" -> none. "what's the status of the anthropic IPO" -> none.`;

let client = null, clientKey = '';
function credentials() {
	if (process.env.ANTHROPIC_API_KEY) return { apiKey: process.env.ANTHROPIC_API_KEY };
	try {
		const f = path.join(defaultConfigDir(), '.credentials.json');
		const o = JSON.parse(readFileSync(f, 'utf8')).claudeAiOauth; // state-ok: Claude Code's credentials, read only
		if (o?.accessToken && (!o.expiresAt || o.expiresAt > Date.now() + 5000)) return { authToken: o.accessToken };
	} catch {}
	return null;
}
export function getClient() {
	const c = credentials(); if (!c) return null;
	const key = c.apiKey || c.authToken;
	if (key !== clientKey) {
		clientKey = key;
		client = new Anthropic({ ...(c.apiKey ? c : { authToken: c.authToken, apiKey: null, defaultHeaders: { 'anthropic-beta': 'oauth-2025-04-20' } }), maxRetries: 0, timeout: NLU_TIMEOUT_MS });
	}
	return client;
}

// the chat list as the model sees it: labels only, newest first (pinned first), with project and state
export const chatLines = (rows) => rows.map((r, i) => `c${i + 1}. ${String(r.title || 'Untitled').slice(0, 80)}${r.project ? `  [${r.project}]` : ''}${r.pinned ? ' (pinned)' : ''}${r.state === 'running' ? ' (working)' : r.state === 'requires_action' ? ' (waiting)' : ''}`).join('\n') || '(none)';
// The real model call. -> parsed { command, chat, target, confidence } or throws.
export async function callModel(utterance, rows, { signal, openLabel = null, context = '' } = {}) {
	const c = getClient(); if (!c) throw new Error('no credentials');
	const r = await c.messages.create({
		model: NLU_MODEL, max_tokens: 120, system: [{ type: 'text', text: CC }, { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
		thinking: { type: 'disabled' }, output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
		messages: [{ role: 'user', content: `Chats:\n${chatLines(rows)}\n\n${context || `Open chat: ${openLabel || 'none of these'}`}\n\nUtterance: ${JSON.stringify(utterance)}` }]
	}, { signal, timeout: NLU_TIMEOUT_MS });
	const t = r.content.find((b) => b.type === 'text')?.text;
	return JSON.parse(t);
}

// -> { cmd: { name, args, soft, row?, viaModel } | null, result, error, ms }. Never throws; bounded by `timeoutMs` counted from `startedAt`
// (the speculative start). rows: [{id, title, project, pinned, state}] in list order; openId: the chat he is in. `call` is injectable for tests.
export async function interpret(utterance, rows, { call = callModel, log = () => {}, timeoutMs = NLU_TIMEOUT_MS, startedAt = Date.now(), openId = null, spec = false, context = '' } = {}) {
	if (OFF) return { cmd: null, result: null, error: 'off', ms: 0 };
	const t0 = startedAt; let res = null, err = null;
	const list = rows.slice(0, 66), open = list.findIndex((r) => r.id === openId); // 60 newest + the chats the conversation pointed at (withLinked), at most 6 of them
	try {
		const ac = new AbortController(); let timer;
		res = await Promise.race([
			call(utterance, list, { signal: ac.signal, openLabel: open >= 0 ? `c${open + 1}` : null, context }),
			new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error('timeout')); }, Math.max(1, timeoutMs - (Date.now() - t0))); })
		]).finally(() => clearTimeout(timer));
	} catch (e) { err = e.message || String(e); }
	let cmd = null;
	if (res && NLU_COMMANDS.includes(res.command) && res.command !== 'none' && res.confidence !== 'low') {
		const strict = ['new', 'pin', 'unpin', 'archive', 'quick_thought'].includes(res.command); // only on a clear reading
		if (!(strict && res.confidence !== 'high')) {
			const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
			const target = str(res.target), words = str(res.text);
			const m = typeof res.chat === 'string' ? /^c(\d+)$/.exec(res.chat.trim().toLowerCase()) : null;
			const row = m ? list[Number(m[1]) - 1] || null : null; // validated: only a label that was offered
			const c = res.command, mk = (name, args, extra = {}) => ({ name, args, soft: false, viaModel: true, ...extra });
			if (c === 'switch') cmd = row || target ? mk('switch', [target || row.title], { soft: !row, row }) : null; // a switch with no chat and no words goes to Claude
			else if (c === 'pin' || c === 'unpin') cmd = mk('pin', [c, row?.title || null], row ? { row, named: true } : {});
			else if (c === 'archive') cmd = mk('archive', [row?.title || null], row ? { row, named: true } : {});
			else if (c === 'send') cmd = row && words ? mk('send', [row.title, words], { row, words }) : null;
			else if (c === 'stop_chat') cmd = row ? mk('stop_chat', [row.title], { row }) : null;
			else if (c === 'catch_up') cmd = row || target || res.confidence === 'high' ? mk('catch_up', [row ? null : target], { row }) : null; // the open chat (no name) only on a clear reading: "update me" is usually for Claude
			else if (c === 'search') cmd = words || target ? mk('search', [words || target]) : null;
			else if (c === 'show') cmd = ['files', 'desktop', 'board', 'list', 'close'].includes(target) ? mk('show', [target], target === 'close' ? { close: true } : {}) : null;
			else if (c === 'quick_thought') cmd = words ? mk('quick_thought', [words]) : null;
			else if (c === 'new') cmd = mk('new', [target, words]);
			else cmd = mk(c, [target]);
		}
	}
	const lm = typeof res?.chat === 'string' ? /^c(\d+)$/.exec(res.chat.trim().toLowerCase()) : null;
	const out = { cmd, result: res, error: err, ms: Date.now() - t0, labelRow: lm ? list[Number(lm[1]) - 1] || null : null };
	log({ utterance, result: res, error: err, acted: cmd ? cmd.name + (cmd.row ? ':' + cmd.row.id : '') : null, ms: out.ms, spec });
	return out;
}

// JSON-lines log next to the app state, one entry per model classification; rolled at 1 MB.
export function fileLog(file) {
	return (e) => {
		try {
			try { if (statSync(file).size > 1_000_000) renameSync(file, file + '.1'); } catch {}
			appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n');
		} catch {}
	};
}

// open the TLS connection ahead of the first classification (a cold connect costs ~0.5 s of the 1.5 s budget)
export function warm() { if (!OFF && credentials()) fetch('https://api.anthropic.com/', { method: 'HEAD', signal: AbortSignal.timeout(3000) }).catch(() => {}); }
