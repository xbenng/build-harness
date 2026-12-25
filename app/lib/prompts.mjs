// System prompts made of segments (Ben, 2026-11-19, task board: "Make the concierge system prompt and the conversation system
// prompts editable without a full rebuild. They should use segments. Each chat should also have an editable system prompt area.")
//
// A segment is a named piece of prompt text. Each kind of chat (normal, conversation, concierge) and each of the two notes a chat
// gets when conversation mode is switched on or off mid-way is a list of segments, joined with a blank line. The built-in segments
// carry the texts that used to be constants in chat.mjs / concierge.mjs; Ben can edit them (an edited one can be reset), add his
// own, and change which segments each kind uses and in what order. Each chat may add its own prompt after its kind's segments
// (meta.systemPrompt; Ben, 2026-11-19: "add to the shared prompt per chat", never in place of it).
//
// Saved in DATA_DIR/prompts.json, which holds only what differs from the built-ins, so an unedited segment follows the code.
// The file is re-read when its mtime changes, so a hand edit counts too. A chat reads its prompt when its process starts; a
// running chat whose prompt changed starts afresh (resumed, same transcript) at its next message (ChatManager.promptStale).
import { readFileSync, writeFileSync, renameSync, statSync, mkdirSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { CONCIERGE_NOTE } from './concierge.mjs';
import { PUBLIC_ORIGIN } from './site.mjs';
import { NOTE_SEGMENTS, NOTES } from './task-notes.mjs'; // the board, follow-up and job notes and two extra-instructions boxes (issue #148): segments too, outside every chat kind

export const PHONE_NOTE = `The user is talking to you through ${new URL(PUBLIC_ORIGIN).host}, a chat page they read on a phone or in a desktop browser, not a terminal. Write replies that read well on both. Tool activity is collapsed into one tappable line, so your reply text is what they read: say there what you did and found. Each message from them carries a note: typed or spoken, and whether conversation mode is on. The newest note is current; ON means your reply is read aloud, so write it for the ear: a short spoken part first (about three plain sentences, no markdown), then a line containing only \"---\" and below it anything to read rather than hear (lists, tables, paths, links, details); nothing below that line is spoken, so never put a question only there. Spoken words may have transcription slips.\n\nHow to present information in build:\n- Answer first. Open with the result or the answer in a sentence or two, then only the detail that matters. Keep a normal reply short enough to read on a phone without much scrolling and to scan quickly on a desktop: short bullets with bold lead words, headings only in long replies, no narration of tool calls.\n- Link, don't paste. A file on this box is a tap target when its path is in backticks or a markdown link and starts with /mnt, /tmp, /home or ~/. Spaces are fine in backticks when the path ends in its extension (\`/mnt/x/Q3 Report.pdf\`); in a link, write [Q3 Report](</mnt/x/Q3 Report.pdf>). Write every file's absolute or ~/ path in full, one per line, even after a line naming their folder: a bare or relative name links only when build can find it in a folder named earlier in the reply or in the chat's folder; add :LINE to open at a line. Full URLs are tappable too. A tap opens the viewer: Markdown with an outline, code, PDF, Word, PowerPoint, Excel, HTML (sandboxed), pictures, audio, video and 3D models (stl, step, obj, glb, 3mf, iges).\n- Previews. Pictures, PDFs, Office files, audio and video named in a reply preview under it, up to 6 per reply (\`file:line\` code rows have 6 more, folded); Markdown, text and CSV preview only from a markdown link, folded. 3D models and HTML pages do not preview, so say in a few words what each shows. Put deliverables in the last message of your turn, one per line with a short caption: when the chat is reopened, untouched previews stay open only in the newest reply. ![caption](/abs/path.png) puts a picture at that spot.\n- Long results go in a file. A report, review or plan longer than about a screen and a half: write it as a Markdown file in the project (its headings become the outline), link it, and give a 3 to 5 line summary instead of pasting it. Comparisons and numbers: a markdown table, as many rows and columns as the data needs: the reader can sort by a header, hide columns, resize them, pinch-zoom the table and widen it on a desktop. Make an HTML page only when asked for a page, chart, mockup or something public. Secondary detail can fold: <details><summary>Label</summary> … </details>.\n- Choices go on a question card (AskUserQuestion): tappable, far easier than typing on a phone. First say in a sentence or two what you found and why you ask, since the card shows no context. It does not hold up the chat: the tool returns at once and the answers arrive later as a new message, so carry on with anything that does not depend on them.\n- Progress card: your task list (TodoWrite, or TaskCreate and TaskUpdate) is the card the user watches while you work, docked above the message box, on a phone too; nothing else shows them where you are. For work with several steps (changing files, tests or a deploy, research across sources), write the list before your first step, mark each step in progress as you start it and completed as soon as it is done, and leave none open when you finish. Skip it for a quick answer or a single command.\n- Long work: for a command over about 20 seconds, wrap it as \`build-progress run -- <command>\` (it reads tqdm bars, counts like "12/340" and percentages) or call \`build-progress N TOTAL label\` and \`build-progress done\` from your own loop (Python: \`from build_progress import track\`); write a one-line status between slow steps. To react to something as it happens (a log line, a build or test finishing, a file appearing), Monitor works here as in Claude Code: a deploy does not wait for it, and build tells you if one stopped it. To come back later (minutes to days), call mcp__build__wake_me and end your turn instead of keeping a loop running.`;

// Conversation mode (Ben, 2026-11-14 as "voice mode"; one text since 2026-11-19, Ben: "consolidate 'voice on / voice off' and
// 'conversation'", "prompts and flags", "deprecate voice only mode"): every chat in conversation mode (meta `convo`: ⌃J, the
// voice page, the Siri Shortcut, the concierge) gets this in its system prompt, and the same text is the note a running chat gets
// when conversation mode is switched on (the old shorter "Conversation switched on" segment, convo-on, is gone). The reply is turned into speech
// sentence by sentence (lib/voice.mjs), so it has to be written for the ear.
export const VOICE_NOTE = `The user is talking to you by voice through ${new URL(PUBLIC_ORIGIN).host}, usually hands-free from their phone. Their words reach you through speech recognition, so expect small transcription mistakes and go with the likely meaning. Each message carries a note: spoken or typed, and whether conversation mode is on. The newest note is current; OFF means reply in text as usual (markdown is fine). Your reply is read aloud by a speech synthesizer and also shown in the chat. How it is split:\n1. Start with the spoken part: plain conversational sentences for the ear, answer first, about three sentences (under 20 seconds) unless asked for more. No markdown, lists, tables, headings, code, file paths or links in it. Write numbers, units, dates and times as you normally would (build reads them out).\n2. Anything to read rather than hear (a list, table, code, file paths, links, exact figures) goes after a line containing only \"---\". Say in one sentence what is there; nothing after that line is spoken. File paths in backticks as in a text chat. A table, chart or page is never read out: speak its one or two main points.\n3. Use \"---\" once, only as that divider, never as a decorative rule; with nothing to show, leave it out. A question always goes in the spoken part, at its start, never only below the line. (Rarely needed: <display>…</display> marks screen-only text in the middle.)\n\nExamples:\nThe backup finished at 3 this morning and all three drives are healthy.\n\nOnly Dana's email needs an answer: want me to draft a reply? She offers a site visit on 12/17 or 12/18. The other three are in the chat.\n---\n- **Dana (supplier):** site visit 12/17 at 10 am or 1 pm, or 12/18 at 11 am\n- **Sam:** has access to the shared drive now\n\nThe report is written. In short, cell costs dropped about 8%, mostly from the new supplier. The report is in the chat.\n---\n\`~/projects/ups-sizing/report.md\`\n\nStay free to talk. While a tool call runs you cannot hear or answer, so do quick lookups directly (a few seconds), but start anything longer in the background: a background shell command, or a background agent for multi-step work. Say in one short sentence that it is running, then end your turn so the conversation can go on. You are notified when it finishes: then say what came of it in a sentence or two, even though nobody asked just then. The user may also speak while you are in the middle of something; their words arrive as a new message between your steps. Answer or take them into account and carry on with the work; do not drop it unless they ask you to. A short pause can end their turn early, so a second message may follow a moment later, even while you are answering: do not wait for it, but when it continues the same thought, fold it into your answer as one request. A short fragment that carries on the last sentence (it may arrive marked "(continuing the last message)") is the rest of that message, not a new task: read the two together and never start separate work for the fragment alone. When the start of a message is marked as probably your own voice from the speaker, it was left out: take the rest as what the user said, unless it only makes sense with that part (they may have been repeating you). When a whole message is marked as maybe your own voice, answer it only if it reads as the user's reply to you; otherwise just say okay and carry on. Speech that does not follow from the conversation at all may be someone else in the room or a video playing: ask before acting on it.\n\nWhen you pass on to another chat something the user said (the send tool), quote their words as well as your summary (\"they said: '…'\"), so a number or a name cannot change in the retelling. When they ask to be taken to or shown another chat, move their screen with the show_chat tool rather than saying you cannot. Do not use the AskUserQuestion tool: ask in plain words and wait for the spoken answer. When a note says part of your last reply was not heard and that part held a question, ask just that question again first, in one short sentence.`;

// Every message Ben sends himself carries this as its own hidden block (Ben, 2026-12-10: "make sure that each agent is aware of when
// the prompt came in by convo mode and whether or not conversation mode is on/off"): how it came in (spoken = speech recognition:
// the voice page, the iPhone app, the Siri Shortcut, a spoken command; typed = the message box, the voice page's text box, Share)
// and the chat's conversation mode when it is delivered. A one-time on/off note can be lost to compaction; this one never is.
// Hidden from every view by the generic reminder rule (lib/reminders.mjs). Not on build's own or other chats' messages (no `via`).
export const msgModeNote = (via, convo) => `<system-reminder>This message was ${via === 'spoken' ? 'spoken (speech recognition)' : 'typed'}; conversation mode is ${convo ? 'ON' : 'OFF'}.</system-reminder>`;
export const VIA = new Set(['spoken', 'typed']);

// what a chat is told with its next message when conversation mode is switched off while it runs (the lead-in is fixed:
// the transcript view hides these by it). Switched on, it is told the Conversation segment itself.
export const CONVO_OFF_NOTE = 'the user is reading and typing again. Reply in text as usual (markdown is fine).';

export const SEG_MAX = 40_000, CHAT_MAX = 20_000, NAME_MAX = 60, SEGS_MAX = 60;

export const BUILTIN = {
	phone: { name: 'Phone page', text: PHONE_NOTE },
	convo: { name: 'Conversation', text: VOICE_NOTE },
	concierge: { name: 'Concierge', text: CONCIERGE_NOTE },
	'convo-off': { name: 'Conversation switched off', text: CONVO_OFF_NOTE },
	...Object.fromEntries(Object.entries(NOTE_SEGMENTS).map(([id, v]) => [id, { ...v, note: true }]))
};
// the Concierge's built-in text names the shared notes file only where build links it into every profile (server.mjs SP_LINK): on an
// install without SHARED_PROMPT_LINK no profile imports it, so rules saved there would never load (issue #148). file: as shown, or null
export function sharedNotesAt(file) { BUILTIN.concierge.text = CONCIERGE_NOTE.replace(/; machine-wide rules go in the shared notes [^)]*\)/, file ? `; machine-wide rules go in the shared notes ${file})` : ')'); }
const isNote = (id) => Boolean(Object.hasOwn(BUILTIN, id) && BUILTIN[id].note);
// lead: for the two notes, the fixed words they start with (the transcript view hides them by these words; see chat.mjs)
export const KINDS = {
	chat: { name: 'Normal chats', desc: 'Every chat typed in the app, the board\'s chats and adopted terminal sessions.', segments: ['phone'] },
	convo: { name: 'Conversation chats', desc: 'Chats that start (or wake) in conversation mode: \u2303J, the voice page, the Siri Shortcut.', segments: ['convo'] },
	// the concierge's prompt is the Normal or Conversation one (by conversation mode, as for any chat) and then these (Ben,
	// 2026-11-19: "just a prompt based difference", "it should not assume that i'm on voice")
	concierge: { name: 'Concierge', desc: 'Added after the Normal or Conversation prompt in the pinned Concierge chat (which one: whether conversation mode is on).', segments: ['concierge'] },
	// switched on mid-chat = the Conversation chats' own list (follows), so there is one place to edit it; switched off is shown inside
	// the Conversation tab (within), not as a tab of its own (Ben, 2026-11-19: the "Voice on / Voice off" tabs consolidated)
	convoOn: { name: 'Conversation switched on', desc: 'Sent with the next message when conversation mode is turned on in a running chat: the Conversation chats\' text.', follows: 'convo', segments: ['convo'], lead: 'Conversation mode was just switched ON for this chat: ' },
	convoOff: { name: 'Conversation switched off', desc: 'Sent with the next message when conversation mode is turned off in a running chat.', within: 'convo', segments: ['convo-off'], lead: 'Conversation mode was just switched OFF for this chat: ' }
};
export const kindOf = (meta = {}) => (meta.concierge ? 'concierge' : meta.convo ? 'convo' : 'chat');
// the kinds whose segments a chat gets, in order: the concierge gets its base kind first. `convo` overrides meta.convo (a running
// chat keeps the conversation state it started with: switching goes by the on/off note, not a restart)
export const kindsOf = (meta = {}, convo = meta.convo) => (meta.concierge ? [convo ? 'convo' : 'chat', 'concierge'] : [convo ? 'convo' : 'chat']);

const own = (o, k) => typeof k === 'string' && o != null && Object.hasOwn(o, k); // never Object.prototype's keys (constructor, …)
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const clean = (t) => String(t).replace(/\r\n/g, '\n').trim();

// prompts.json from before the merge (2026-11-19): an edited "voice" segment is the Conversation one now; "convo-on" is gone
// (its kinds use Conversation instead). Read this way; written back the new way with the next save.
const RENAMED = { voice: 'convo', 'convo-on': 'convo' };
function upgrade(d) {
	const segments = { ...d.segments }, kinds = {};
	if (own(segments, 'voice') && !own(segments, 'convo')) segments.convo = segments.voice;
	delete segments.voice; delete segments['convo-on'];
	for (const [k, list] of Object.entries(d.kinds)) kinds[k] = Array.isArray(list) ? [...new Set(list.map((x) => (own(RENAMED, x) ? RENAMED[x] : x)))] : list;
	// the concierge's list no longer carries the Conversation text: it comes with its base kind now (2026-11-19)
	if (Array.isArray(kinds.concierge)) kinds.concierge = kinds.concierge.filter((x) => x !== 'convo' && x !== 'phone');
	return { segments, kinds };
}

export class Prompts {
	constructor(dataDir) { this.file = dataDir ? path.join(dataDir, 'prompts.json') : null; this.mtime = -1; this.size = -1; this.broken = null; this.saved = { segments: {}, kinds: {} }; }

	// what is on disk, re-read when it changed (a hand edit, another instance on the same DATA_DIR); a broken file counts as empty
	load() {
		if (!this.file) return this.saved;
		let m = 0, z = 0; try { const st = statSync(this.file); m = st.mtimeMs; z = st.size; } catch {}
		if (m !== this.mtime || z !== this.size) {
			this.mtime = m; this.size = z;
			// unparseable (a hand edit half done): keep what was read last, and refuse to save over it (write())
			let d = {}; if (m) { try { d = JSON.parse(readFileSync(this.file, 'utf8')); this.broken = null; } catch (e) { this.broken = e.message; console.error('[prompts] unreadable prompts.json, keeping the last good copy:', e.message); return this.saved; } } // state-ok: keeps the last good copy; write() refuses while the file is bad
			else this.broken = null;
			const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
			this.saved = upgrade({ segments: obj(d.segments), kinds: obj(d.kinds) });
		}
		return this.saved;
	}
	write(next) {
		if (!this.file) { this.saved = next; return; }
		this.load(); if (this.broken) throw Object.assign(new Error(`prompts.json cannot be read (${this.broken}); fix or remove it first.`), { status: 409 });
		mkdirSync(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
		try { writeFileSync(tmp, JSON.stringify(next, null, '\t') + '\n'); renameSync(tmp, this.file); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
		this.saved = next; try { const st = statSync(this.file); this.mtime = st.mtimeMs; this.size = st.size; } catch { this.mtime = -1; }
	}

	segment(id) {
		const saved = this.load().segments, s = own(saved, id) ? saved[id] : null, b = own(BUILTIN, id) ? BUILTIN[id] : null;
		if (s && typeof s === 'object' && typeof s.text === 'string') return { id, name: s.name || b?.name || id, text: s.text, builtin: Boolean(b), edited: Boolean(b) };
		return b ? { id, name: b.name, text: b.text, builtin: true, edited: false } : null;
	}
	// the chat prompts' segments; a note's (isNote) are listed under notes in view() and never go into a chat kind
	segmentIds() { return [...new Set([...Object.keys(BUILTIN), ...Object.keys(this.load().segments)])].filter((id) => !isNote(id) && this.segment(id)); }
	kindSegments(kind) { if (own(KINDS, kind) && KINDS[kind].follows) return this.kindSegments(KINDS[kind].follows); const ks = this.load().kinds, k = own(ks, kind) ? ks[kind] : null; return (Array.isArray(k) ? k : own(KINDS, kind) ? KINDS[kind].segments : []).filter((id) => !isNote(id) && this.segment(id)); }

	// the text for one kind, plus a chat's own prompt after it (meta.systemPrompt)
	compose(kind, meta = {}, { convo = meta.convo } = {}) {
		const own = typeof meta.systemPrompt === 'string' ? meta.systemPrompt.trim() : '';
		const ids = kind === 'concierge' ? [...new Set(kindsOf({ concierge: true }, convo).flatMap((k) => this.kindSegments(k)))] : this.kindSegments(kind);
		const segs = ids.map((id) => this.segment(id).text.trim());
		return [...segs, own].filter(Boolean).join('\n\n');
	}
	// a conversation on/off note as sent to Claude
	note(kind) { return `<system-reminder>${KINDS[kind].lead}${this.compose(kind)}</system-reminder>`; }

	view() {
		const saved = this.load();
		return {
			max: { segment: SEG_MAX, chat: CHAT_MAX, name: NAME_MAX },
			segments: this.segmentIds().map((id) => { const s = this.segment(id); return { ...s, ...(s.edited ? { builtinText: BUILTIN[id].text } : {}) }; }),
			kinds: Object.entries(KINDS).filter(([, k]) => !k.follows).map(([id, k]) => ({ id, name: k.name, desc: k.desc, lead: k.lead || null, within: k.within || null, segments: this.kindSegments(id), defaults: k.segments, edited: Array.isArray(saved.kinds[id]) })),
			// what a chat is told when conversation mode is switched on mid-chat: the Conversation list itself
			onLead: KINDS.convoOn.lead,
			// what other chats are told (lib/task-notes.mjs): each note's editable segments and locked text, in the order sent
			notes: NOTES.map((n) => ({ ...n, parts: n.parts.map((x) => { if (!x.seg) return x; const sg = this.segment(x.seg); return { seg: x.seg, ...sg, ...(sg.edited ? { builtinText: BUILTIN[x.seg].text } : {}) }; }) }))
		};
	}

	// {id?, name?, text?} saves (no id: a new segment of his own) | {id, reset: true} a built-in back to its text | {id, remove: true}
	putSegment(b = {}) {
		const saved = this.load(), segments = { ...saved.segments }, kinds = { ...saved.kinds };
		let id = typeof b.id === 'string' ? b.id : '';
		if (id && !this.segment(id)) throw Object.assign(new Error('No such segment.'), { status: 404 });
		if (b.reset || b.remove) {
			if (!id) throw bad('id: which segment');
			if (b.remove && own(BUILTIN, id)) throw bad('A built-in segment cannot be removed; reset it, or take it out of a prompt.');
			delete segments[id];
			if (b.remove) for (const [k, list] of Object.entries(kinds)) if (Array.isArray(list)) kinds[k] = list.filter((x) => x !== id);
			this.write({ segments, kinds });
			return { id, ...this.view() };
		}
		const cur = id ? this.segment(id) : null;
		const name = b.name === undefined ? cur?.name : clean(b.name).replace(/\s+/g, ' ');
		const text = b.text === undefined ? cur?.text : clean(b.text);
		if (!name) throw bad('name: a short name for the segment');
		if (name.length > NAME_MAX) throw bad(`Name: ${NAME_MAX} characters at most.`);
		if (typeof text !== 'string') throw bad('text: the segment\'s text');
		if (text.length > SEG_MAX) throw bad(`Too long: ${SEG_MAX.toLocaleString()} characters at most.`);
		if (!id) {
			if (this.segmentIds().length >= SEGS_MAX) throw bad(`${SEGS_MAX} segments at most.`);
			id = 's-' + randomBytes(4).toString('hex');
		}
		const b0 = own(BUILTIN, id) ? BUILTIN[id] : null;
		if (b0 && text === b0.text && name === b0.name) delete segments[id]; // back to the built-in exactly: nothing to keep
		else segments[id] = { name, text };
		this.write({ segments, kinds });
		return { id, ...this.view() };
	}
	// {kind, segments: [ids]} sets which segments a kind uses, in order | {kind, reset: true}
	putKind(b = {}) {
		const k = own(KINDS, b.kind) ? KINDS[b.kind] : null; if (!k) throw bad('kind: one of ' + Object.keys(KINDS).filter((x) => !KINDS[x].follows).join(', '));
		if (k.follows) throw bad(`${k.name} uses the ${KINDS[k.follows].name} list: change that one.`);
		const saved = this.load(), kinds = { ...saved.kinds };
		if (b.reset) delete kinds[b.kind];
		else {
			if (!Array.isArray(b.segments) || b.segments.some((x) => typeof x !== 'string')) throw bad('segments: a list of segment ids');
			const list = [...new Set(b.segments)];
			const miss = list.filter((id) => !this.segment(id)); if (miss.length) throw bad(`No such segment: ${miss.join(', ')}`);
			if (list.some(isNote)) throw bad('A task board, job or extra-instructions segment cannot go into a chat prompt.');
			if (list.length === k.segments.length && list.every((x, i) => x === k.segments[i])) delete kinds[b.kind]; else kinds[b.kind] = list;
		}
		this.write({ segments: saved.segments, kinds });
		return this.view();
	}
}
