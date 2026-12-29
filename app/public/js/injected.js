/* Messages build itself puts into a chat as user turns, which the user never typed or said (Ben, 2026-12-11, task board:
   "for status update from build, show 'not from ben'"). One classifier for the server (sidebar preview, search index, the
   voice feed) and the page (transcript, share page, pop-out), so every view tells them apart the same way.

   The server tags what it injects: chat.message(v, { src, srcChats }) in lib/chat.mjs keeps the kind on the queued item,
   puts it on the live `user` event (`src`) and remembers it by the message's uuid (session meta `inj`), so a reload reads it
   back from there. The text Claude gets is never changed. Transcripts written before the tag (and a message whose record
   has been trimmed) fall back to the fixed lead each kind's text starts with.

   Kinds (`src`):
     status   "[Status update from build, not from <name>. …]" (lib/concierge.mjs updateNote, the concierge's notes)
     follow   "[Update from build on work this chat follows …]" (lib/follows.mjs; a hidden reminder: the page draws a `follow` event)
     wake     "[Wake-up <id> from build: <reason>]" (lib/wakes.mjs)
     job      "[Scheduled job "<name>" (cjob) via build tools; …]" (lib/askreply.mjs) and "(Scheduled job "<name>" from build's Jobs panel; …)" (lib/jobs-builtin.mjs)
     restart  "(build restarted while you were working on this. …)" (lib/board.mjs)
     meeting  "The meeting has ended …" (lib/meeting.mjs summaryAsk, after End & summarize)
     chat     another build chat's message or background reply (lib/askreply.mjs, lib/bgreply.mjs): it has its own card in the
              page (transcript.js peerFrom); here only so a preview or search line never calls it "You".
   Not kinds, because they are never a message of their own: the voice playback note ("Voice playback (from build, not typed by
   them)", lib/voice-heard.mjs), the conversation and meeting mode notes and the message-mode line are <system-reminder> blocks
   riding on the user's own message, and every view strips those (lib/reminders.mjs); Claude Code's "The user sent a new message
   while you were working" wrapper is only in what the model reads, never in the transcript on disk.
   Quick thoughts ("[Quick thought from <name> …]") and task-board briefs are the user's own words: not kinds. A Quick thought's
   wrapper is kept off the screen by quickThought() at the end of this file (2026-12-13).

   Pure: no DOM, nothing done at load (scripts/check-loadtime.mjs). */

export const KINDS = ['status', 'follow', 'wake', 'job', 'restart', 'meeting', 'chat'];
export const LABEL = { status: 'Build update', follow: 'Build update', wake: 'Wake-up', job: 'Scheduled job', restart: 'Build restarted', meeting: 'Meeting ended', chat: 'Another chat', compact: 'Context compacted' };
export const ICON = { echo: 'wave', status: 'bell', follow: 'bell', wake: 'clock', job: 'clock', restart: 'refresh', meeting: 'meeting', chat: 'bubble', compact: 'narrow' }; // names in js/icons.js; compact: a compaction's row (js/sysmsg.js compactRow), not a message kind
export const NOT_FROM = 'not from';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const STATUS_HEAD = /^\[Status update from build, not from [^\]\n]*\]\n?/;
const TELL_TAIL = /\n\[Tell [^\n]*\]\s*$/; // the closing instruction meant for Claude (its wording changed over time)
const WAKE_HEAD = /^\[Wake-up ([0-9a-f]{8}) from build: ([^\n]*)\]\n?/;
const CJOB_HEAD = /^\[Scheduled job "([a-z0-9][a-z0-9-]{0,40})" \(cjob\) via build tools; [^\n]*\]\n?/;
const JOB_HEAD = /^\(Scheduled job "([^"\n]{1,80})" from build's Jobs panel;[^\n]*\)\n*/;
const RESTART = /^\(build restarted while you were working on this\.[^\n]*\)\s*$/;
const MEETING = /^The meeting has ended(?: and its minutes are written: read \S|\. Write it up from the full transcript in \S)/; // summaryAsk's two forms only: "The meeting has ended." typed by him stays his
const COMPACT = /^\/compact(?:\s+([\s\S]*))?$/; // Compact now, /compact, /compact-note and idle compaction all send this
const PEER_HEAD = new RegExp(`^\\[(?:Message sent from another build chat(?: ${UUID})? via build tools|Background reply from build chat (?:"[^\\n]*" )?${UUID} )[^\\n]*\\]\\n?`);
const ITEM = new RegExp(`^- "((?:[^"\\\\]|\\\\.)*)"(?: \\(([^)\\n]*)\\))?(?: \\[chat (${UUID})\\])?: (.*)$`);

// one line of a status or follow note: what happened, in the few words a row has room for
export function stateOf(s) {
	const t = String(s || '').trim().toLowerCase();
	if (/^(failed|error|stopped with an error|ended with an error)/.test(t) || /^[^.]{0,40}\bfailed\b/.test(t)) return 'failed';
	if (/^(waiting for|needs |is asking|asking|asks)/.test(t)) return 'waiting for you';
	if (/^(done|finished|merged|answered)/.test(t)) return 'finished';
	if (/^working/.test(t)) return 'working';
	if (/^not started/.test(t)) return 'not started';
	return t.split(/[.,:;]/)[0].slice(0, 40);
}
// "- "Title" (project) [chat id]: state…" lines, with any indented lines under one (a quoted final answer) joined to it
export function noteItems(body) {
	const items = [];
	for (const line of String(body || '').split('\n')) {
		const m = ITEM.exec(line);
		if (m) items.push({ title: m[1].replace(/\\(.)/g, '$1'), project: m[2] || '', chat: m[3] || null, state: stateOf(m[4]), text: m[4] });
		else if (items.length && line.trim()) items[items.length - 1].text += '\n' + line.replace(/^ {4}/, '');
	}
	return items;
}

const one = (s, n = 140) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/* What a user-role message is, when build put it there: { kind, label, items, summary, body }, or null for the user's own.
   `src`: the server's tag (lib/chat.mjs), when it has one; `chats`: the chat ids it recorded for a status note's lines. */
export function injected(text, src = null, chats = null) {
	const s = String(text || '');
	let kind = KINDS.includes(src) ? src : null, items = [], summary = '', body = s, m;
	if ((!kind || kind === 'status') && (m = STATUS_HEAD.exec(s))) { kind = 'status'; body = s.slice(m[0].length).replace(TELL_TAIL, '').trim(); items = noteItems(body); }
	else if ((!kind || kind === 'wake') && (m = WAKE_HEAD.exec(s))) { kind = 'wake'; summary = m[2]; body = s.slice(m[0].length); }
	else if ((!kind || kind === 'job') && (m = CJOB_HEAD.exec(s) || JOB_HEAD.exec(s))) { kind = 'job'; summary = m[1]; body = s.slice(m[0].length); }
	else if ((!kind || kind === 'chat') && (m = PEER_HEAD.exec(s))) { kind = 'chat'; body = s.slice(m[0].length); }
	else if (!kind && RESTART.test(s)) kind = 'restart';
	else if (!kind && MEETING.test(s)) kind = 'meeting';
	else if (!kind && (m = COMPACT.exec(s))) { kind = 'compact'; summary = 'writing the summary…'; body = m[1] || ''; } // build's /compact (lib/compaction.mjs compactNow): the compaction row, never his bubble
	if (!kind) return null;
	if (Array.isArray(chats)) items.forEach((it, i) => { it.chat ||= chats[i] || null; });
	if (kind === 'status' && items.length) summary = `${items[0].title}: ${items[0].state}${items.length > 1 ? ` (+${items.length - 1} more)` : ''}`;
	if (!summary) summary = one(body.split('\n').find((l) => l.trim()) || '');
	return { kind, label: LABEL[kind], items, summary: one(summary), body: body.trim() };
}

// the sidebar's preview line, or a search line, for one: "Build update: Fix the sidebar: finished" (never "You: …")
export const previewLine = (inj) => `${inj.label}: ${inj.summary}`;

/* Quick thoughts without their wrapper on screen (Ben, 2026-12-13, task board: "can quick thought, prompt prefix be sent via hidden?").
   A Quick thought reaches its chat (the Concierge) as his words with a lead line before them and, sometimes, one hint line after:

     [Quick thought from <name>, typed in the Quick thought sheet, profile personal]
     <his words>
     (The box guessed: continue in “<title>” <id>)            or  (The box guessed: a new chat in <project>; “<title>” <id> was ruled out: <why>)
                                                              or  (The router sent this to you rather than to a chat: <why>)

   The model still gets exactly that (lib/chat.mjs deliver() puts the lead and the hint back around the text, so the .jsonl Claude
   resumes from keeps them), but every view shows his words alone: the server sends `text` = his words and `qt` = this module's
   record, and transcripts written before 2026-12-13 are read the same way by the text's lead (quickThought()), never rewritten.
   One parser for the server (sidebar preview, search index, meaning index, autoname, share page, voice feed) and the page
   (transcript chips, copy, the pop-out), like injected() above.
   In this module (not one of its own) so the page loads no extra file. */

export const QT_LABEL = 'Quick thought';

const LEAD = /^\[Quick thought from [^,\]\n]{1,60}, ([^\]\n]{1,160})\]\n/;
const NOTE = /\n(\((?:The box guessed: |The router sent this to you)[^\n]*\))[ \t]*$/;
const CONT = /^\(The box guessed: continue in “([^\n]*)” (\S+)\)$/;
const NEW = /^\(The box guessed: a new chat in ([^;\n]*?)(?:; “([^\n]*)” (\S+) was ruled out: ([^\n]*))?\)$/;
const ROUTER = /^\(The router sent this to you rather than to a chat: ([^\n]*)\)$/;

// the hint line as fields: { guess: {kind:'continue', chat:{id,title}} | {kind:'new', project, ruledOut:[{id,title,why}]} } or { router: why }
export function noteFields(note) {
	const n = String(note || '').trim(); let m;
	if ((m = CONT.exec(n))) return { guess: { kind: 'continue', chat: { id: m[2], title: m[1] } } };
	if ((m = NEW.exec(n))) return { guess: { kind: 'new', project: m[1] || 'Home', ruledOut: m[3] ? [{ id: m[3], title: m[2], why: m[4] }] : [] } };
	if ((m = ROUTER.exec(n))) return { router: m[1] };
	return {};
}

// the record a Quick thought's message carries (`qt`): how it came in, the profile, the hint line as it was and as fields.
// `lead` is the exact first line the model gets, so deliver() can put it back word for word.
export function qtRecord({ lead, via = '', profile = null, note = '' }) {
	return { lead: String(lead || ''), via: String(via || ''), ...(profile ? { profile: String(profile) } : {}), ...(note ? { note: String(note) } : {}), ...noteFields(note) };
}

// The model's text for a Quick thought: the lead, his words, the hint. Exactly what lib/concierge.mjs thoughtNote() wrote before.
export const qtWrap = (qt, text) => `${qt.lead}\n${text}${qt.note ? `\n${qt.note}` : ''}`;

/* A message's text, read for display: { text: his words, qt } when it is a Quick thought, or null.
   `rec`: the session's record of this message (lib/chat.mjs, by uuid) when there is one; its lead is stripped exactly. Without one
   (older transcripts, a trimmed record) the fixed lead is matched. */
export function quickThought(text, rec = null) {
	const s = String(text || '');
	if (rec?.lead && s.startsWith(rec.lead + '\n')) {
		let body = s.slice(rec.lead.length + 1);
		if (rec.note && body.endsWith('\n' + rec.note)) body = body.slice(0, -(rec.note.length + 1));
		return { text: body.trim(), qt: qtRecord(rec) };
	}
	const m = LEAD.exec(s); if (!m) return null;
	let body = s.slice(m[0].length), note = '';
	const n = NOTE.exec(body); if (n) { note = n[1]; body = body.slice(0, n.index); }
	const p = /^(.*?)(?:, profile ([\w.-]+))?$/.exec(m[1]);
	return { text: body.trim(), qt: qtRecord({ lead: m[0].slice(0, -1), via: p[1], profile: p[2] || null, note }) };
}

// his words alone, whatever the text was (a Quick thought's wrapper dropped; anything else as it is)
export const qtBody = (text, rec = null) => quickThought(text, rec)?.text ?? String(text ?? '');

// the chip's words for a hint: "Suggested: <title>", "Suggested: a new chat in <project>", "Routed to the Concierge"
export function hintLabel(qt) {
	const g = qt?.guess;
	if (g?.kind === 'continue') return `Suggested: ${g.chat?.title || 'a chat'}`;
	if (g?.kind === 'new') return `Suggested: a new chat in ${g.project || 'Home'}`;
	if (qt?.router) return 'Routed to the Concierge';
	return '';
}

// a one-line title or first prompt (the SDK's: line breaks already spaces, maybe cut with "…"): without a Quick thought's lead and hint
const FLAT_LEAD = /^\[Quick thought from [^\]\n]{1,200}\]\s*/, FLAT_NOTE = /\s\((?:The box guessed: |The router sent this to you)[^\n]*$|\s\(The(?: [a-z ]{0,16})?…$/; // the second: a hint cut short by the SDK's cap
export const qtFlat = (s) => (typeof s === 'string' && FLAT_LEAD.test(s) ? s.replace(FLAT_LEAD, '').replace(FLAT_NOTE, '') || s : s);
