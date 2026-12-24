// Voice mode (Ben, 2026-11-14): talk to a Claude Code session and hear the reply.
// Two ways in, both in server.mjs: the /voice/ page (audio in, audio out, streamed) and
// POST /api/voice/ask (text in, text out) for a Siri Shortcut.
//
// A voice conversation is an ordinary chat with conversation mode on (meta `convo`, as ⌃J sets it; since 2026-11-19 there is no
// separate `voice` flag, Ben: "deprecate voice only mode"): it gets the Conversation prompt (lib/prompts.mjs) and shows up in the
// main list like any other, with the conversation bar when opened.
// Speech engines are a separate local service, voice-svc (NAS workspace/tools/voice-svc). OpenAI speech was removed on
// 2026-11-27 (Ben: "drop openai tts"); see the note at SVC and cleanOpenai below.

import { loadStateSync, writeJsonAtomic } from './store.mjs';
import { busyWhy } from './chat.mjs';
import { chatLink } from './applink.mjs'; import { heardSaid, heardCut, heardResume, heardPlays, heardRef } from './voice-heard.mjs';
import { ttsMp3, ttsPieces, speakOne, estimateMs } from './voice-tts.mjs';
import { echoOf, stripEcho, judgeEcho, ECHO_LEVELS, wordsOf, endsOnFunctionWord, isContinuation, CONT_MARK } from './voice-echo.mjs';
import { PUBLIC_ORIGIN } from './config.mjs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { interpret, fileLog } from './voice-nlu.mjs';
import * as cmds from './voice-commands.mjs';
import { STOP } from './voice-commands.mjs';
import { Decisions } from './voice-decisions.mjs';
import { VoiceAudio } from './voice-audio.mjs';
import { speakable, spokenWords, spokenPlain } from './voice-text.mjs';
import { SpeechSplit } from '../public/js/speech-split.js';
import { forSpeech, setLexicon, asSentence } from './speech-text.mjs';
import { SpokenLog } from './voice-spoken.mjs';
import * as cbx from './voice-chatterbox.mjs';
import { injected } from '../public/js/injected.js';

export const SVC = process.env.VOICE_SVC || 'http://127.0.0.1:8110';
// OpenAI speech was removed on 2026-11-27 (Ben: "drop openai tts"): OpenAI retires gpt-4o-mini-tts, tts-1 and tts-1-hd on
// 2027-01-06. Speech out is always voice-svc; a saved cfg that chose OpenAI is cleaned at load (cleanOpenai).
export const VOICE_SAMPLE = 'Here is how I sound now. The build finished, all forty tests passed, and the change is live.';
// the Siri Shortcut's two paths: a valid bearer is mandatory for every caller that is not a process on this box, whatever Origin it sends (architecture review, 2026-11-25)
export const SHORTCUT_PATHS = ['/api/voice/ask', '/api/voice/more'];
export const shortcutGate = (pathname, who, hasBearer) => (SHORTCUT_PATHS.includes(pathname) && !who.local && !hasBearer ? 401 : 0);
// delete the old OpenAI choices from a saved voice cfg; true when anything was there
export function cleanOpenai(cfg) {
	let hit = cfg.engine === 'openai';
	delete cfg.engine; // 'local' was the only other value, and the only engine now
	for (const k of ['openaiVoice', 'openaiTone', 'openaiToneText']) if (k in cfg) { hit = true; delete cfg[k]; }
	return hit;
}
const MODEL = process.env.VOICE_MODEL || 'sonnet';
const TRACE = process.env.VOICE_TRACE === '1';
const RESUME_WAIT_MS = 300; // see sp.resume
const CWD = process.env.VOICE_CWD || os.homedir();
const CONTINUE_MS = Number(process.env.VOICE_CONTINUE_MS || 15 * 60_000); // the Shortcut keeps talking to the same session this long
const ASK_DEADLINE_MS = Number(process.env.VOICE_ASK_DEADLINE_MS || 40_000); // a Shortcut's web request gives up at about a minute

export { speakable };

// Cuts streamed text into sentences as they complete and turns each into words for the synthesizer. Which part of a reply is
// spoken (before a "---" line, inside <spoken>, not inside <display>, the fallback when there is neither) is decided by
// public/js/speech-split.js, shared with the page so the transcript shows the same split; how it is said by lib/speech-text.mjs.
// onSentence(text, { md, rescue }): text = the words sent to speech; md = the markdown it came from; rescue = build's own words
// (the fallback's "The rest is in the chat." and a question from the part not spoken). flush() ends a text block and returns
// { segs, how, said } (what is shown where; see speech-split.js).
export class Sentences {
	// opts.fallback: false for reading on request (no fallback, no words of build's own); opts.hold: build's own words (the fallback's
	// "The rest is in the chat." and its questions) are kept in `held` instead of said: a turn's working notes before a tool call must
	// not say them, so listen() says them only when the turn ends on that block
	constructor(onSentence, { fallback = true, hold = false } = {}) {
		this.on = onSentence; this.held = [];
		this.split = new SpeechSplit((md, rescue) => { const t = asSentence(forSpeech(md)); if (!/[\p{L}\p{N}]/u.test(t)) return; if (rescue && hold) this.held.push(t); else this.on(t, { md, rescue }); }, { fallback });
	}
	get first() { return this.split.first; }
	set first(v) { this.split.first = v; }
	get buf() { return this.split.buf + this.split.para; } // what is waiting for the rest of its sentence (VOICE_TRACE)
	set buf(v) { if (!v) { const f = this.split.first; this.split.reset(); this.split.first = f; } } // a cut drops it
	set muted(v) {} // (the old "---" mute is part of the split now)
	push(text) { this.split.push(text); }
	flush() { return this.split.end(); }
}

// A closing remark, said on its own, ends a Shortcut conversation (the Shortcut loops until `end` is true).
const POLITE = "(?:ok(?:ay)?|all ?right|alright|great|cool|perfect|thanks|thank you|no|nope|claude)";
export const CLOSING = new RegExp(`^(?:${POLITE}[,.! ]+)*(?:good ?bye|bye(?:[- ]bye)?|bye for now|see you(?: later)?|see ya|talk (?:to you )?later|good ?night|that'?s all|that is all|that'?s it|that is it|that'?ll be all|that will be all|that'?s everything|nothing else|we'?re done|we are done|i'?m done|i am done|i'?m all set|all set|all done|end (?:the )?conversation|stop listening|no,? that'?s (?:all|it))(?:[,.! ]+(?:for now|for today|${POLITE}))*[.!]*$`, 'i');
const PHANTOM = /^(thank you|thanks for watching|thank you for watching|you|uh|um|hmm|\.+)[.!?]*$/i;

// Claude hearing itself, and a sentence cut off mid-way: lib/voice-echo.mjs
export { echoOf, ECHO_WINDOW_MS } from './voice-echo.mjs';

// the spoken-command grammar and chat-name matching: lib/voice-grammar.mjs
export { COMMANDS, norm, matchCommand, phon, nameMatch, nameScore, resolveChat, resolveProject } from './voice-grammar.mjs';

// the text of Claude's finished replies in a chat (newest first), one entry per text block, read from the session's own event log;
// the same rule everywhere a reply is read aloud: the visible part only (before a line holding only ---), markdown stripped by Sentences
export function lastReplies(v, n = 1) {
	const out = [];
	for (let i = (v.events?.length || 0) - 1; i >= 0 && out.length < n; i--) {
		const ev = v.events[i]; if (ev.t !== 'assistant' || ev.parent || ev.synthetic) continue;
		for (const b of ev.blocks.filter((x) => x.type === 'text' && x.text?.trim()).reverse()) { if (out.length < n) out.push(b.text); }
	}
	return out;
}
export function replyText(v, uuid, block) {
	const ev = (v.events || []).find((e) => e.t === 'assistant' && !e.parent && e.uuid === uuid);
	return ev?.blocks.filter((x) => x.type === 'text')[Number(block) || 0]?.text || null;
}
const HELP = "You can say: switch to, and a chat name. Next chat, previous chat, or back. New chat. What's running. List chats. Pin this, unpin this, or archive this. To send Claude one of these phrases as a message, start with: tell Claude.";

/* ---------- the manager ---------- */
export class Voice {
	constructor({ chat, store, sections = null, file, account, projects, keepAudio = () => true }) {
		this.projects = projects || (() => []); this.backTo = new Map(); // backTo: chat id -> the chat he left to get here
		this.chat = chat; this.store = store; this.sections = sections; /* the server's lib/sections.mjs instance (voice-commands falls back to its own over the store) */ this.file = file; this.account = account;
		this.interpret = interpret; this.nluLog = fileLog(path.join(path.dirname(file), 'voice-nlu.log')); // the command model (lib/voice-nlu.mjs); tests replace `interpret`
		this.decisions = new Decisions({ dir: path.join(path.dirname(file), 'voice') }); this.audio = new VoiceAudio({ dir: path.join(path.dirname(file), 'voice', 'audio'), decisions: this.decisions, on: keepAudio }); // keepAudio: App Settings switch (prefs keepVoiceAudio)
		const st = loadStateSync(file, () => ({})); this.cfg = st.data; this.cfgReadOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		this.spoken = new SpokenLog({ dir: path.join(path.dirname(file), 'voice', 'spoken') }); setLexicon(this.lexicon); // what was spoken per reply; his pronunciations
		if (cleanOpenai(this.cfg)) { console.log('[voice] removed the saved OpenAI speech settings (OpenAI speech was dropped on 2026-11-27)'); this.save(); }
		if (!this.cfg.token) { this.cfg.token = randomBytes(24).toString('base64url'); this.save(); }
	}
	save() { if (!this.cfgReadOnly) writeJsonAtomic(this.file, this.cfg, 0o600); }
	// his pronunciations (Settings → Conversation; lib/speech-text.mjs lexicon): { word: how to say it }
	get lexicon() { const l = this.cfg.lexicon; return l && typeof l === 'object' && !Array.isArray(l) ? l : {}; }
	setLexicon(entries) { this.cfg.lexicon = entries; this.save(); setLexicon(entries); }
	// a text block of Claude's reply has ended: record what of it was spoken (lib/voice-spoken.mjs), and tie its sentences to it for the
	// heard notes (lib/voice-heard.mjs heardRef)
	spokenBlock(v, sp, uuid, block, how, held = []) {
		const s = sp.cur || []; sp.cur = [];
		sp.rest = held.length && uuid ? { uuid, block, held, base: s.length } : null; // said at the turn's end if no later block comes (sayRest)
		if (!s.length || !uuid) return;
		this.spoken.add(v.id, { uuid, block, s, how }); // before heardRef: a pending cut it records must follow the block's record in the log
		heardRef(v, new Map(s.map((x, i) => [x.n, { uuid, block, i }])));
	}
	// the turn ended on a block whose fallback left something unsaid: build's line for it, and its questions, now (and on the record)
	sayRest(v, sp, say) {
		const r = sp.rest; sp.rest = null; if (!r) return;
		const s = r.held.map((text) => ({ n: say(text), text, rescue: true }));
		this.spoken.more(v.id, { uuid: r.uuid, block: r.block, s });
		heardRef(v, new Map(s.map((x, i) => [x.n, { uuid: r.uuid, block: r.block, i: r.base + i }]))); // after the block's own sentences, as the record appends them (more)
	}
	get token() { return this.cfg.token; }
	newToken() { this.cfg.token = randomBytes(24).toString('base64url'); this.save(); return this.cfg.token; }
	// The Shortcut cannot hold a cookie or send an Origin, so it carries this token instead.
	bearer(header) {
		const m = /^Bearer\s+(\S+)$/.exec(header || '');
		if (!m) return false;
		const a = createHash('sha256').update(m[1]).digest(), b = createHash('sha256').update(this.cfg.token).digest();
		return timingSafeEqual(a, b);
	}

	async engines() {
		try { const r = await fetch(`${SVC}/health`, { signal: AbortSignal.timeout(2000) }); return r.ok ? await r.json() : null; } catch { return null; }
	}
	async stt(buf) {
		let r; try { r = await fetch(`${SVC}/stt`, { method: 'POST', body: buf, signal: AbortSignal.timeout(90_000) }); } catch { throw Object.assign(new Error('The speech service is not running (voice-svc).'), { status: 503 }); }
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw Object.assign(new Error(j.detail || 'Could not understand that recording.'), { status: r.status === 400 ? 400 : 502 });
		// Whisper hears these stock phrases in a cough or a door closing. In a hands-free conversation that would
		// start a turn nobody asked for, so a short clip that is only one of them counts as nothing heard.
		const text = j.text || '';
		if ((j.audio_s || 0) < 2.5 && PHANTOM.test(text.trim())) return '';
		return text;
	}
	get speed() { const x = Number(this.cfg.speed); return x >= 0.75 && x <= 2 ? x : 1; }
	async tts(text, tr) {
		if (tr) tr.req = Date.now();
		return this.ttsLocal(text, tr);
	}
	get knobs() { return cbx.knobsFor(this.cfg, this.cfg.voice); } // Chatterbox knobs for the selected voice, else undefined
	ttsLocal(text, tr) { return ttsMp3(SVC, { text, voice: this.cfg.voice, speed: this.speed, knobs: this.knobs }, tr); } // lib/voice-tts.mjs; 503 when voice-svc is down

	// The session to talk to: the one named, else (Shortcut) the last one while it is recent, else a new one.
	async session({ id, fresh, recent } = {}) {
		if (id && !fresh) { const v = await this.chat.view(id); const m = v && this.store.session(v.id); if (m?.convo) return v; }
		if (recent && !fresh && this.cfg.lastId && Date.now() - (this.cfg.lastAt || 0) < CONTINUE_MS) { const v = await this.chat.view(this.cfg.lastId); if (v) return v; }
		const v = await this.chat.create({ cwd: CWD, account: this.account });
		this.store.upsertSession(v.id, { convo: true, model: MODEL });
		return v;
	}

	/* ----- the voice page: a standing stream per conversation (Ben, 2026-11-15) -----
	   Speech does not interrupt work: what he says while Claude is busy is delivered into the running turn, and
	   Claude is told (VOICE_NOTE) to put long jobs in the background and hand the floor back. So Claude also has to
	   be able to speak when nobody asked, when such a job reports in. Hence one listener per open page that turns
	   everything Claude says in the session into speech, whoever or whatever started the turn. */
	listen(v, send, { embedded, heard, stream } = {}) {
		if (v.awayTap) { v.taps.delete(v.awayTap); v.awayTap = null; }
		// Epochs never go backwards: a page keeps the highest it has seen (minEpoch) across stream reconnects and build restarts, so a
		// new listener starts at the wall clock in ms (or at its siblings' epoch, which they share) instead of 0; cuts add 1.
		if (!v.speakers?.size) v.voiceEpoch = Math.max(Date.now(), v.voiceEpoch || 0); // one epoch per chat, shared by every listener (architecture review, 2026-11-25)
		const sp = { get epoch() { return v.voiceEpoch; }, heard: Boolean(heard), stream: Boolean(stream), pending: 0, inBlock: false, skip: false, streamed: false, seq: 0, tBuf: 0, chain: Promise.resolve() };
		// Sentences are synthesized as soon as they exist (a few at a time, the service queues them) and sent strictly in
		// order, so the next one is usually ready when the last one ends. A cut (epoch change) drops whatever is pending.
		let live = 0; const waiting = [];
		const gate = async (fn) => { if (live >= 3) await new Promise((r) => waiting.push(r)); live++; try { return await fn(); } finally { live--; waiting.shift()?.(); } };
		// VOICE_TRACE=1: per-sentence timestamps (ms since epoch) ride along on each audio event; see docs/LATENCY.md
		const say = (text, force) => {
			const e = sp.epoch, n = heardSaid(v, sp, text, force); // n: the sentence's number, for the page's playback reports (lib/voice-heard.mjs)
			(v.saidLog ||= []).push({ at: Date.now(), words: wordsOf(text), text: String(text).slice(0, 600), n }); if (v.saidLog.length > 60) v.saidLog.shift(); // for the echo check in hear()
			const tr = TRACE ? { text0: sp.tBuf || Date.now(), cut: Date.now(), n: ++sp.seq } : null;
			if (TRACE) sp.tBuf = sentences.buf.trim() ? Date.now() : 0;
			const paced = !cbx.isChatterbox(this.cfg.voice); // Chatterbox paces a reply's sentences itself (lib/voice-tts.mjs, paced)
			sp.chain = speakOne({ sp, e, n, text, force, tr, send, gate, solo: paced && sp.stream, speed: this.speed, mp3: () => this.tts(text, tr), pieces: sp.stream ? (alive, on, stats, ahead) => { if (tr) tr.req = Date.now(); return ttsPieces(SVC, { text, voice: this.cfg.voice, speed: this.speed, knobs: this.knobs }, on, { alive, stats, ahead, estMs: paced ? estimateMs(text, this.speed) : 0 }); } : null }); // whole mp3, or streamed pieces (lib/voice-tts.mjs)
			return n;
		};
		// each sentence of Claude's reply, kept per text block until the block ends: the exact record (lib/voice-spoken.mjs)
		const sentences = new Sentences((t, info) => { const n = say(t); (sp.cur ||= []).push({ n, text: t, rescue: info.rescue }); }, { hold: true });
		v.spokenCut ||= (c) => this.spoken.cut(v.id, c);
		const words = (t) => { if (sp.skip) return; if (TRACE && !sp.tBuf) sp.tBuf = Date.now(); send({ t: 'delta', text: t }); sp.rest = null; /* a later block: the last one's "rest is in the chat" was a working note's */ sentences.push(t); };
		const status = () => { const st = v.status(); send({ t: 'status', working: st.state === 'running', waiting: st.state === 'requires_action', bg: st.bgTasks.length, mics: (st.mics || []).filter((m) => m.kind === 'convo') }); };
		const tap = (ev) => {
			if (ev.t === 'delta' && ev.kind === 'text' && !ev.parent) { sp.inBlock = sp.streamed = true; words(ev.text); }
			else if (ev.t === 'assistant' && !ev.parent) {
				let ti = 0;
				for (const b of ev.blocks) {
					if (b.type === 'text') { if (!sp.streamed) words(b.text); sp.streamed = sp.inBlock = false; if (!sp.skip) send({ t: 'break' }); sp.skip = false; const r = sentences.flush(); this.spokenBlock(v, sp, ev.uuid, ti++, r.how, sentences.held.splice(0)); }
					else if (b.type === 'tool_use') { sentences.flush(); send({ t: 'tool', name: b.name, id: b.id }); }
				}
			}
			else if (ev.t === 'tool_result' && !ev.parent) send({ t: 'toolend', id: ev.id }); // the page tells tool time from thinking time by sound
			// the thinking stream for the page's thinking sounds (Ben, 2026-12-08, public/voice/cues.js thinkStream): Claude Code's running token
			// estimate as it comes, and the main agent's thinking TEXT gathered for 120 ms (the page finds words and sentence starts in it; it is
			// never spoken: it does not reach words()/Sentences). A subagent's thinking is only a character count (lib/chat.mjs sub_think), gathered
			// for 150 ms on its own timer: its pace, no text.
			else if (ev.t === 'thinking_tokens') { const n = ev.tokens || 0; if (n !== sp.thinkLast) { sp.thinkLast = n; send({ t: 'think', tokens: n }); } } // an unchanged estimate (redacted thinking pings) is not sent again
			else if (ev.t === 'delta' && ev.kind === 'thinking' && !ev.parent && ev.text) { sp.thinkText = (sp.thinkText || '') + ev.text; sp.thinkTimer ||= setTimeout(() => { sp.thinkTimer = null; const x = sp.thinkText; sp.thinkText = ''; if (x) send({ t: 'think', text: x.slice(-400) }); }, 120); }
			else if (ev.t === 'sub_think' && ev.chars > 0) { sp.subChars = (sp.subChars || 0) + ev.chars; sp.subN = Math.max(sp.subN || 0, ev.parents || 1); sp.subTimer ||= setTimeout(() => { sp.subTimer = null; const n = sp.subChars, c = sp.subN || 1; sp.subChars = 0; sp.subN = 0; if (n) send({ t: 'think', sub: 1, subCount: c, chars: n }); }, 150); }
			else if (ev.t === 'user') { sentences.first = true; const inj = injected(ev.text, ev.src, ev.srcChats); send({ t: 'user', text: ev.text, midTurn: Boolean(ev.midTurn), ...(inj ? { from: 'build', src: inj.kind, label: inj.label, summary: inj.summary } : {}) }); } // from: build's own message, not his words (public/js/injected.js): the voice page and the iPhone app show it as a note
			else if (ev.t === 'status') status();
			else if (ev.t === 'question' || ev.t === 'permission' || ev.t === 'plan') { const t = cmds.cardSpeech(ev, v.live?.pending?.get(ev.reqId)); if (ev.reqId) cmds.markRead(v, ev.reqId); send({ t: 'note', text: t }); say(t); } // read aloud, so it can be answered by voice (stage 3)
			else if (ev.t === 'result') { sentences.flush(); sentences.held.length = 0; /* a block that never ended (stopped mid-reply) */ sp.cur = []; this.sayRest(v, sp, say); sentences.first = true; send({ t: 'turnend' }); sp.chain = sp.chain.then(() => send({ t: 'spoken' })); /* the last sentence of the turn has gone out */ if (ev.isError) send({ t: 'note', text: ev.text || 'That turn ended with an error.', bad: true }); }
			else if (ev.t === 'error' || ev.t === 'takeover') send({ t: 'note', text: ev.text || 'The session stopped.', bad: true });
		};
		// He started talking: drop what is waiting to be spoken and the rest of the sentence Claude is in the middle of.
		// Audio carries the epoch so the page can tell late arrivals from the answer to what he just said.
		// a command's confirmation (see hear): spoken whatever is going on, then `ev` follows strictly after the audio
		sp.announce = (text, ev) => { say(text, true); if (ev) sp.chain = sp.chain.then(() => send(ev)); };
		// "read that again": any text, spoken sentence by sentence like Claude's own words (code and a --- section stay silent)
		sp.lines = (list) => { for (const t of list) say(t, true); }; // words already written for speech ("what did I miss")
		sp.read = (text) => { const ss = new Sentences((x) => say(x, true), { fallback: false }); ss.first = true; ss.push(text.slice(0, 20000) + '\n'); ss.flush(); };
		sp.send = send; // the chip (command()) goes straight out, not behind the audio
		sp.cut = () => { v.voiceEpoch++; sp.rest = null; sentences.held.length = 0; sentences.buf = ''; sentences.muted = false; sp.skip = sp.inBlock; return sp.epoch; };
		// an echo cut playback (hear()): what was cut is said again from the start of its sentence, under the new epoch echoDropped set (the old
		// audio still on its way is dropped), called once /turn's answer is written, plus a short wait. The sentence being written goes on.
		sp.resume = (texts) => { sp.chain = sp.chain.then(() => new Promise((r) => setTimeout(r, RESUME_WAIT_MS))); for (const t of texts) say(t); };
		v.taps.add(tap); (v.speakers ||= new Set()).add(sp);
		send({ t: 'hello', epoch: sp.epoch, keep: this.audio.on() }); // the page adopts it as its minEpoch on every (re)connect
		status();
		return () => {
			clearTimeout(sp.thinkTimer); clearTimeout(sp.subTimer); // gathered thinking frames due after the stream closed
			v.taps.delete(tap); v.speakers.delete(sp);
			// not busyWhy(): only working or bg tasks matter for 'tell him on the phone'; a waiting question has its own notification
			if (!embedded && !v.speakers.size && v.live && (v.live.working || v.live.bgTasks.length)) this.away(v); // embedded = the chat itself is on screen
		};
	}
	// The page went away while Claude was still on a job: what it says when it is done goes to the phone instead.
	away(v) {
		let text = '';
		const tap = (ev) => {
			if (ev.t === 'assistant' && !ev.parent) for (const b of ev.blocks) { if (b.type === 'text') text += b.text + '\n'; else if (b.type === 'tool_use') text = ''; }
			else if (ev.t === 'result') {
				const reply = spokenPlain(text); text = '';
				if (reply) notify(reply, v.id);
				if (!v.live?.bgTasks.length) { v.taps.delete(tap); if (v.awayTap === tap) v.awayTap = null; }
			}
		};
		v.awayTap = tap; v.taps.add(tap);
	}
	// Pre-warm (see ChatManager.prewarm): wake the chat's process and open the fuzzy-command model's connection ahead of his words.
	// At most one wake per chat in flight; errors are swallowed (the turn itself will report them).
	async warm(v) {
		cmds.warm(this); // a HEAD request: keeps a TLS connection to the API open
		const t = Date.now(); v.voiceAt = t; // he is talking to this chat: a status note waits for his sentence (lib/concierge-notes.mjs)
		v.prewarming ||= this.chat.prewarm(v).catch((e) => `error: ${e.message}`).finally(() => { v.prewarming = null; });
		return { state: await v.prewarming, ms: Date.now() - t };
	}
	// The snapshot's transcript (/api/voice/stt), during his pause: start the command model now if these words will need it (lib/voice-commands.mjs).
	// `wav`: the snapshot itself, held (one per chat, 60 s) so the recording is kept from it when the same words come to /turn: the page
	// need not upload it again (Ben, 2026-12-08: "what are the user device's resource and bandwidth impacts").
	speculate(v, text, wav) { v.voiceAt = Date.now(); if (wav && this.audio.on()) v.lastSnap = { text: String(text || '').trim(), wav, at: Date.now() }; return cmds.speculate(this, v, text); }
	keepSnapshot(v, text, id) { const s = v.lastSnap; v.lastSnap = null; if (s && s.text === String(text).trim() && Date.now() - s.at < 60_000) return this.keep(v, id, s.wav); return Promise.resolve({ kept: false }); }
	// What he said, from the page. Never stops the work, unless that is all he said. Every call is one line in the decision log
	// (lib/voice-decisions.mjs); its id comes back as `decision`, for the recording the page uploads afterwards (keep()).
	// opts.held: the page's echo guard was not convinced it was him; opts.near: it began while Claude was audible or within NEAR_MS after.
	// Those are checked against what Claude said (lib/voice-echo.mjs): all echo is dropped, an echoed opening is cut off and the rest goes on.
	// opts.src: 'audio' (transcribed here) | 'spoken' (the snapshot's words) | 'text'.
	async hear(v, text, opts = {}) {
		const t0 = Date.now(), rec = await this.decisions.begin({ chat: v.id, src: opts.src || (opts.audio ? 'audio' : 'text'), text: String(text).trim().slice(0, 4000), near: opts.near, held: opts.held });
		try {
			v.screen = opts.screen || null; // what the page showed, for the command model's context (lib/voice-context.mjs)
			const r = await this.#hear(v, text, opts, rec);
			rec.out = r.stopped ? 'stop' : r.echo ? 'echo' : r.command ? r.command : r.heard ? (r.continued || r.joined ? 'continuation' : 'message') : 'empty';
			if (r.said) rec.say = r.said;
			return { ...r, decision: rec.id, keep: this.audio.on() };
		} catch (e) { rec.out = 'error'; rec.error = e.message; throw e; }
		finally { rec.ms = Date.now() - t0; this.decisions.end(rec); if (v.nluSpec && v.nluSpec.at <= t0) v.nluSpec = null; } // a speculation from before this turn that it did not use is stale; one for his next words (begun meanwhile) stays
	}
	async #hear(v, text, opts, rec) {
		text = text.trim();
		const epoch = () => Math.max(0, ...[...(v.speakers || [])].map((sp) => sp.epoch));
		if (!text) return { heard: '', epoch: epoch() };
		let echoCut = null, echoAll = false;
		if (opts.audio && (opts.held || opts.near) && !STOP.test(text)) {
			const level = this.echoLevel;
			if (level === 'relaxed') { // the filter as it was until 2026-12-12: exact words only, dropped only when the page held it back
				if (echoOf(text, v.saidLog)) { if (opts.held) { rec.path = 'echo'; return this.echoDropped(v, text, opts, { why: 'held back, matches what Claude said' }, epoch); } echoAll = true; }
				else { echoCut = stripEcho(text, v.saidLog); if (echoCut) { text = echoCut.rest; rec.echoCut = echoCut.echo; } }
			} else {
				const j = judgeEcho(text, { log: v.saidLog, plays: heardPlays(v), start: opts.start, level });
				rec.echo = { why: j.why, score: j.score, exact: j.exact, timed: Boolean(j.timed) };
				// dropped when it lined up in time with the playback, or the page held it back, or the filter is strict; with no timing at all a
				// near-only match may be his answer quoting Claude, so it goes on marked (as before)
				if (j.echo && (j.timed || opts.held || level === 'strict')) { rec.path = 'echo'; return this.echoDropped(v, text, opts, j, epoch); }
				if (j.echo) echoAll = true;
				else if (j.rest) { rec.echoCut = j.matched; echoCut = { echo: j.matched, rest: j.rest, around: true }; text = j.rest; } // he talked over it: only his words go on (a bare "stop" among them stops, below)
				else if (!j.answer) { echoCut = stripEcho(text, v.saidLog); if (echoCut) { text = echoCut.rest; rec.echoCut = echoCut.echo; } } // his words after it survive (Claude is told what was cut, below)
			}
		}
		const prevSaid = v.lastHeard; v.lastHeard = null; // a fragment continuing a cut-off sentence (isContinuation): not a command, not a new task
		const cont = opts.audio && !STOP.test(text) && isContinuation(prevSaid, text);
		// spoken commands (lib/voice-commands.mjs): not sent to Claude. A pending archive question takes the next utterance first.
		const d = await cmds.decide(this, v, text, { skip: cont || echoAll, held: Boolean(opts.held), rec }); // held: the page was not sure it was him
		if (d.result) { if (d.confirmed) this.last = { at: Date.now(), name: 'confirmed', text, chat: v.id, decision: rec.id, undo: d.confirmed.undo || null, confirmed: true }; return this.command(v, text, epoch, d.result); } // a confirmed pin can still be undone
		const m = d.m; let cmd = null;
		if (m?.escape) text = m.escape;
		else if (m) cmd = m;
		if (!m?.escape && STOP.test(text)) rec.path = 'stop'; else if (cont) rec.path = 'continuation'; else if (echoAll) rec.path = 'echo-near';
		heardCut(v, !m?.escape && STOP.test(text) ? 'stop' : 'barge'); for (const sp of v.speakers || []) sp.cut(); // playback ends here at the latest (the page reports its own cut sooner)
		if (!m?.escape && STOP.test(text)) { await v.live?.interrupt(); return { heard: text, stopped: true, epoch: epoch() }; }
		if (cmd) {
			const r = await cmds.runCommand(this, v, cmd, rec, { caps: opts.caps, held: Boolean(opts.held) }).catch((e) => ({ say: `That did not work. ${e.message}` }));
			if (r) { // remembered for the correction window (lib/voice-commands.mjs): undo, "that was for Claude", "no, I meant ..."
				if (!cmd.correction || (cmd.name === 'correct' && r.event)) this.last = { at: Date.now(), name: cmd.name, text, chat: v.id, to: r.event?.action === 'open' ? r.event.id : null, decision: rec.id, undo: cmds.undoFor(this, v, cmd.name, r, cmd.args), alts: r.alts };
				return this.command(v, text, epoch, { ...r, decision: rec.id, chip: !cmd.correction });
			}
			rec.soft = 'not a command';
		}
		if (this.store.session(v.id)?.convo) { this.cfg.lastId = v.id; this.cfg.lastAt = Date.now(); this.save(); } // the Shortcut follows the chat he last talked to in conversation mode
		const now = Date.now(), tail = opts.audio && endsOnFunctionWord(text);
		if (cont) { // still waiting to go out (a slot, the turn's end): one message; else it goes in marked as the rest of the last one
			const q = (v.queued || []).findLast((x) => !x.system && x.text === prevSaid.sent && x.at >= prevSaid.at);
			if (q) { q.text += ' ' + text; if (opts.audio) q.via = 'spoken'; v.saveQueue?.(); v.pushStatus?.(); v.lastHeard = { at: now, tail, sent: q.text }; return { heard: text, queued: true, joined: true, epoch: epoch() }; }
		}
		const out = (cont ? CONT_MARK : '') + (echoCut ? `(${echoCut.around ? 'they talked over you: the words around this' : 'the start of this'}, "${echoCut.echo}", matched what you just said, so it was probably your own voice from the speaker and was left out) ` : echoAll ? '(all of this matched what you just said, so it may be your own voice from the speaker) ' : '') + text;
		if (opts.audio) v.lastHeard = { at: now, tail, sent: out };
		rec.path ||= 'message';
		const r = await this.chat.message(v, { text: out, when: 'now', via: opts.audio ? 'spoken' : 'typed' }); // while Claude is working this joins the running turn; via: speech or the voice page's text box
		return { heard: text, queued: r.queued || undefined, ...(cont && { continued: true }), ...(echoCut && { echoCut: echoCut.echo }), ...(echoAll && { echoLikely: true }), epoch: epoch() };
	}
	// The echo filter's level (App Settings → Voice; voice.json `echo`): relaxed (the old exact check), normal, strict. lib/voice-echo.mjs.
	get echoLevel() { return ECHO_LEVELS.includes(this.cfg.echo) ? this.cfg.echo : 'normal'; }
	// Claude's own voice, dropped before it reaches Claude: a folded "Ignored: echo" row in the chat (public/js/sysmsg.js; Send to Claude
	// there if it was him after all), and when the player had already cut Claude off for it, the reply carries on from the cut sentence
	// (lib/voice-heard.mjs heardResume; one listener only: with two devices the other is still playing and would hear it twice).
	echoDropped(v, text, opts, j, epoch) {
		v.emit({ t: 'echo', text: String(text).slice(0, 600), why: j.why, matched: j.matched || '', score: j.score ?? null });
		const sps = [...(v.speakers || [])].filter((sp) => sp.heard);
		let resume;
		if (sps.length === 1 && v.speakers.size === 1) {
			const again = heardResume(v, sps[0], (opts.start ?? Date.now() - 20_000) - 1500), ns = new Set(again.map((x) => x.n));
			// said again, logged afresh: the epoch moves now (it goes back in the answer), the audio only once the route has written that
			// answer (`resume`, routes/voice.mjs), so the player is no longer deaf when it comes (review, 12-12)
			if (again.length) { v.saidLog = (v.saidLog || []).filter((e) => !ns.has(e.n)); v.voiceEpoch++; resume = () => sps[0].resume(again.map((x) => x.text)); }
		}
		return { heard: text, echo: true, epoch: epoch(), ...(resume && { resume }) };
	}
	// Keep the recording of decision `id` in chat v (lib/voice-audio.mjs). Only a decision of this chat from the last 10 minutes, once.
	// id null: an utterance the page itself dropped (echo, too short to prove it was him): it gets a log line of its own first.
	async keep(v, id, wav, { why } = {}) {
		let e = id ? this.decisions.get(id) : null;
		if (!this.audio.on() || (id && (!e || e.chat !== v.id || e.kept))) return { kept: false };
		if (!id) { e = await this.decisions.begin({ chat: v.id, src: 'dropped', path: 'dropped', out: String(why || 'dropped').slice(0, 40) }); this.decisions.end(e); }
		e.kept = true;
		const file = await this.audio.keep(v.id, e.id, wav);
		return { kept: Boolean(file), decision: e.id };
	}
	lastReplies(v, n) { return lastReplies(v, n); }
	// show_chat (POST /api/voice/show): open chat `id` wherever chat `from` is on screen. A conversation in `from` follows as a spoken switch
	// does (its bar or the iPhone app turns conversation mode over); pages without one get a `show` event and simply navigate.
	async show(from, id) {
		const row = (await cmds.chatRows(this)).find((r) => r.id === id) || await this.chat.view(id).then((x) => x && { id: x.id, title: x.status().title || 'that chat' });
		if (!row) throw Object.assign(new Error('no such chat'), { status: 404 });
		const r = cmds.openRow(this, from, row, 'Opening'), listeners = from.speakers?.size || 0;
		if (listeners) for (const sp of from.speakers) sp.announce(r.say, r.event && { t: 'command', ...r.event });
		else from.emit({ t: 'show', id: row.id, title: row.title }, { store: false });
		return { shown: true, id: row.id, title: row.title, via: listeners ? 'conversation' : 'page' };
	}
	// The chip's Undo / Send as message (POST /api/voice/correct): the same as saying "undo" / "that was for Claude" in the window.
	async correct(v, id, how) {
		const last = this.last;
		if (!last || last.decision !== id || Date.now() - last.at > cmds.FIX_MS || (how === 'undo' && !last.undo)) return { done: false, said: 'That can no longer be changed.' };
		const here = last.to ? (await this.chat.view(last.to)) || v : v; // the chip posts from the chat it was shown in, often the one just left
		const rec = await this.decisions.begin({ chat: here.id, src: 'chip', text: how, path: 'chip', grammar: how });
		try {
			if (this.last !== last) return { done: false, said: 'That can no longer be changed.' }; // another command came meanwhile
			const r = await cmds.runCommand(this, here, { name: how, args: [], correction: true, text: how }, rec);
			const out = this.command(here, how, () => 0, r || { say: 'Done.' }); rec.out = out.command; return { done: true, ...out };
		} finally { this.decisions.end(rec); }
	}

	// Text to speech for the chat page's speaker buttons: sentences (Sentences, as in conversation mode) synthesized a few ahead and
	// yielded in order, so a long reply starts after its first sentence. `closed()` stops starting work for a listener that left.
	async *readAloud(text, closed = () => false) {
		const parts = []; const ss = new Sentences((x) => parts.push(x), { fallback: false }); ss.push(String(text).slice(0, 20000) + '\n'); ss.flush();
		const made = []; let next = 0;
		const start = () => { if (next < parts.length && !closed()) { const x = parts[next++]; made.push(this.tts(x).then((buf) => ({ text: x, buf }), (err) => ({ text: x, err }))); } };
		for (let i = 0; i < 3; i++) start();
		for (let i = 0; i < parts.length && !closed(); i++) { const r = await made[i]; start(); if (r.err) throw r.err; yield r; }
	}
	// A command was understood: say what happened through every page listening to this chat, then tell them to act.
	// The audio goes out flagged `force` (the page may be mid-"deaf" while his own utterance is still being posted) and the
	// command event follows the audio in the same ordered stream, so the page can let the sentence finish before it moves.
	// A `later` answer (a catch-up summary) is spoken when it comes; a chip (stage 2) offers Undo / Send as message on the page for FIX_MS.
	command(v, heard, epoch, r) {
		for (const sp of v.speakers || []) { if (r.read) sp.read(r.read); else if (r.lines) sp.lines(r.lines); else sp.announce(r.say, r.event && { t: 'command', ...r.event }); }
		if (r.chip) for (const sp of v.speakers || []) sp.send?.({ t: 'command', action: 'chip', text: r.say || 'Reading the last reply.', heard, decision: r.decision, undo: Boolean(this.last?.undo), ms: cmds.FIX_MS });
		r.later?.then((x) => { if (x?.say) for (const sp of v.speakers || []) sp.announce(x.say); });
		return { heard, command: r.event?.action || 'say', said: r.say || (r.read || r.lines ? 'Reading the last reply.' : ''), ...(r.event?.id && { id: r.event.id }), epoch: epoch() };
	}
	// One spoken exchange (the Shortcut). Resolves when the turn ends: { reply, said, error?, waiting? }.
	//   reply = what Claude said after its last tool call (the answer); said = everything it said.
	// onDelta(text) gets the words as they stream, onSentence(text) each finished sentence, onTool(name) each tool call.
	async turn(v, text, { onDelta, onSentence, onTool } = {}) {
		// A question while Claude is busy (this chat may be a project chat he last talked to) must not stop that turn: the words
		// join the running turn like speech does in hear(), and the reply is read up to its next result. Only the stop word
		// interrupts (quick()). A turn that is still starting is waited for briefly. (architecture review, 2026-11-25)
		for (let i = 0; i < 50 && v.starting && !v.live?.working; i++) await new Promise((r) => setTimeout(r, 100));
		const joining = Boolean(v.live?.working);
		let reply = '', said = '', streamed = false, done;
		const sentences = new Sentences((s) => onSentence?.(s));
		const result = new Promise((r) => (done = r));
		const finish = (extra = {}) => { v.taps.delete(tap); sentences.flush(); done({ reply: spokenWords(reply) || spokenWords(said), said, ...extra }); };
		const words = (t) => { reply += t; said += t; onDelta?.(t); sentences.push(t); };
		const tap = (ev) => {
			if (ev.t === 'delta' && ev.kind === 'text' && !ev.parent) { streamed = true; words(ev.text); }
			else if (ev.t === 'assistant' && !ev.parent) {
				for (const b of ev.blocks) {
					if (b.type === 'text') { if (!streamed) words(b.text); streamed = false; said += '\n'; reply += '\n'; sentences.flush(); }
					else if (b.type === 'tool_use') { sentences.flush(); reply = ''; onTool?.(b.name); }
				}
			}
			else if (ev.t === 'question' || ev.t === 'permission' || ev.t === 'plan') finish({ waiting: 'Claude is waiting for an answer that needs the build app.' });
			else if (ev.t === 'result') finish(ev.isError ? { error: ev.text || 'That turn ended with an error.' } : {});
			else if (ev.t === 'error' || ev.t === 'takeover') finish({ error: ev.text || 'The session stopped.' });
		};
		v.taps.add(tap);
		this.cfg.lastId = v.id; this.cfg.lastAt = Date.now(); this.save();
		this.chat.message(v, joining ? { text, when: 'now', via: 'spoken' } : { text, via: 'spoken' }).then((r) => { if (r.queued) finish({ error: 'Other sessions are busy, so this was queued. It will run when one finishes.' }); }, (e) => finish({ error: e.message }));
		return result.then((r) => { this.cfg.lastAt = Date.now(); this.save(); return r; });
	}

	// The Shortcut's question: answer within the deadline, or say so and send the answer to the phone when it is ready.
	// What needs no Claude: a closing remark or a stop word ends a looping Shortcut's conversation.
	// `end` tells the Shortcut to stop listening; `next` says the same as text, which a Shortcut's If can compare.
	async quick(text) {
		if (CLOSING.test(text.trim())) return out({ done: true, reply: 'Okay. Talk to you later.' }, 'end');
		if (STOP.test(text.trim())) {
			const last = this.cfg.lastId && Date.now() - (this.cfg.lastAt || 0) < CONTINUE_MS ? await this.chat.view(this.cfg.lastId) : null;
			await last?.live?.interrupt(); this.stream = null;
			return out({ done: true, reply: 'Okay, stopped.' }, 'end');
		}
		return null;
	}
	async ask(text, { fresh } = {}) {
		const q = await this.quick(text); if (q) return q;
		const v = await this.session({ fresh, recent: true });
		const turn = this.turn(v, text);
		const late = Symbol('late');
		let timer, first;
		// a fast answer (or a failed turn) must not leave the 40 s timer holding the process (the unit suite waited on it); a slow turn
		// lets it fire first, so `late` wins and the answer goes out through notify() below (test/voice-ask-deadline.test.mjs)
		try { first = await Promise.race([turn, new Promise((r) => (timer = setTimeout(r, ASK_DEADLINE_MS, late)))]); } finally { clearTimeout(timer); }
		if (first !== late) return out({ session: v.id, done: true, reply: first.error || first.waiting || first.reply || 'Done.' }, 'listen');
		turn.then((r) => notify(r.error || r.waiting || r.reply || 'Done.', v.id)).catch(() => {});
		return out({ session: v.id, done: false, reply: STILL }, 'listen');
	}

	// The Shortcut, sentence by sentence (Ben, 2026-11-15: "can we have siri stream sentences?"). A Shortcut cannot read
	// a stream, so the answer is handed over in pieces: `ask` with stream:true returns the first sentences and
	// next:"more", and the Shortcut speaks them, then calls `more` for whatever has been said meanwhile, until next is
	// "listen" (or "end"). The newest sentence is held back until another follows, a tool call starts or the turn ends,
	// so a piece marked "more" is always followed by something to say and the Shortcut never has to speak nothing.
	async askStream(text, { fresh } = {}) {
		const q = await this.quick(text); if (q) return q;
		const v = await this.session({ fresh, recent: true });
		const st = this.stream = { v, ready: [], held: null, done: false, left: false, wake: null };
		const poke = () => { st.wake?.(); st.wake = null; };
		const release = () => { if (st.held) { st.ready.push(st.held); st.held = null; } };
		this.turn(v, text, { onSentence: (s) => { release(); st.held = s; poke(); }, onTool: () => { release(); poke(); } })
			.then((r) => { release(); const tail = r.error || r.waiting; if (tail) st.ready.push(tail); return r; }, (e) => { st.ready.push(e.message); return {}; })
			.then((r) => { st.done = true; poke(); if (st.left) notify(r.error || r.waiting || r.reply || 'Done.', v.id); });
		return this.more();
	}
	async more() {
		const st = this.stream;
		if (!st) return out({ done: true, reply: 'That was all.' }, 'listen');
		const until = Date.now() + ASK_DEADLINE_MS;
		while (!st.ready.length && !st.done && Date.now() < until) await new Promise((r) => { st.wake = r; setTimeout(r, Math.max(50, until - Date.now())); });
		const finished = st.done; // everything Claude will say this turn is in `ready`
		if (finished && this.stream === st) this.stream = null;
		if (st.ready.length) return out({ session: st.v.id, done: finished, reply: st.ready.splice(0).join(' ') }, finished ? 'listen' : 'more');
		if (finished) return out({ session: st.v.id, done: true, reply: 'Done.' }, 'listen');
		st.left = true; if (this.stream === st) this.stream = null; // a long job: the rest goes to the phone as a notification
		return out({ session: st.v.id, done: false, reply: STILL }, 'listen');
	}
}

const STILL = 'Still working on it. I will send a notification when it is done.';
// what a Shortcut does next: "more" (ask for the next piece), "listen" (the user's turn) or "end" (stop the loop)
// `has_more` and `ended` exist only when true: a Shortcut's If on a value of unknown type offers nothing but "has any value"
const out = (r, next) => ({ ...r, end: next === 'end', next, ...(next === 'more' ? { has_more: 'yes' } : {}), ...(next === 'end' ? { ended: 'yes' } : {}) });


// Ben's phone push. Messages show on the lock screen, so only the start of the spoken answer goes out.
// server.mjs hands it to the notification router (lib/notify.mjs); unset, nothing is sent
let voicePush = null;
export function setVoicePush(fn) { voicePush = fn; }
function notify(text, id) {
	if (process.env.VOICE_NOTIFY === '0') return;
	const origin = (process.env.ORIGINS || PUBLIC_ORIGIN).split(',')[0];
	const args = ['-t', 'Claude answered', '--click', chatLink(origin, id), text.length > 240 ? text.slice(0, 240) + '…' : text];
	if (voicePush) void Promise.resolve(voicePush(args)).catch((e) => console.error('[voice] push', e.message));
}
