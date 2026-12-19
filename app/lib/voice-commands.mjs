/* The spoken-command layer of conversation mode, moved out of lib/voice.mjs (voice intents stage 1, 2026-12-08). Voice.hear() asks
   decide() what an utterance is, runs it with runCommand(), and logs every decision (lib/voice-decisions.mjs).
   - Grammar first (lib/voice-grammar.mjs), then ONE model call (lib/voice-nlu.mjs interpret: command and chat label together) for a
     short, command-ish utterance, or for a hard "switch to X" the title matcher could not settle.
   - The model call starts early: speculate() runs on the transcript snapshot the page posts to /api/voice/stt during the end-of-speech
     pause, so by the time the same words reach /turn its answer is usually back. The cache is per chat, keyed by the normalised text. */
import { busyWhy } from './chat.mjs';
import { norm, matchCommand, resolveChat, resolveProject, words, nameScore } from './voice-grammar.mjs'; import { Sections } from './sections.mjs';
import { plausibleCommand, interpret, warm as nluWarm, NLU_TIMEOUT_MS } from './voice-nlu.mjs';
import { clip, andList, speakable, detailsWords } from './voice-text.mjs';
import { heardMissed, markHeard } from './voice-heard.mjs';
import { contextFor, linkedChats, waitingCard } from './voice-context.mjs';

// said on its own, this is the one thing that does stop Claude
export const STOP = /^(stop|stop it|stop that|stop talking|please stop|cancel|cancel that|never ?mind|be quiet|quiet|shut up|enough)[.!]*$/i;
// Stage 3 (Ben, 2026-12-08: "confirm all of them", and a confirm word specific to the action, never "yes" or "go ahead" alone, which
// he says to Claude all day): a risky action asks, and only its own word, as (nearly) the whole utterance, within CONFIRM_MS acts.
export const CONFIRM_MS = 15_000;
const confirmRe = (word) => new RegExp(`^(?:(?:yes|yeah|ok|okay)\\s+)?(?:please\\s+)?(?:${word})(?:\\s+(?:it|that|them|this|this one|the chat))?(?:\\s+(?:now|please))?$`);
function ask(v, { word, phrase = `${word} it`, say, cancel, run, undo = null, text = '' }) { v.cmdPending = { until: Date.now() + CONFIRM_MS, word, cancel, run, undo, text }; return { say: `${say} Say ${phrase}, or no.`, asking: word }; }
const NO = /^(?:no|nope|cancel|never ?mind|don'?t|do not|stop|abort)$/;
export const HELP = "You can say: switch to, and a chat name. Next chat, previous chat, or back. New chat, or new chat about something. What's running, or what's waiting. Catch me up on a chat. Show the files, the desktop or the board. Search for something. Quick thought, and the thought. Mute. Approve or deny, or option two, for a waiting card. Tell the kitchen remodel chat to, and the words. Stop the kitchen remodel chat. Pin, unpin or archive this chat, or one by name, or move this chat to the ideas section: each asks first, then say its word, like send it or archive it. Just after a command: undo, that was for Claude, or no, I meant, and the name. To send Claude one of these phrases as a message, start with: tell Claude.";
export const FIX_MS = 20_000; // the correction window after a voice action
const THAT = /^(?:that|it|that one|there|this one|the new one|that new one|the one you (?:just )?(?:made|started|opened|created|dispatched|mentioned))(?: chat| conversation)?$/;
const PAGE = new Set(['show', 'search']); // actions only a chat page can carry out (mute works on every client)
const SPEC_MS = 20_000; // a snapshot's model answer is used by the /turn that follows within this long (and dropped by any other /turn)
const FRESH_MS = Math.min(1500, NLU_TIMEOUT_MS); // a call that starts only at /turn (no snapshot) keeps master's 1.5 s cap: nothing hides it

// The chats he can switch between: the main list, pinned first then newest, as the sidebar shows it.
export async function chatRows(voice) { return (await voice.chat.list({ scope: 'main', limit: 400 })).map((r) => ({ id: r.id, title: r.title, project: r.project, state: r.state, pinned: r.pinned })); }

// Would `text` need the model? -> { m: grammar match | null, model: false | 'classify' | 'pick' } (no IO except the chat list for a hard switch)
async function needs(voice, v, text) {
	if (STOP.test(text.trim())) return { m: null, model: false };
	const m = matchCommand(text);
	if (m?.escape) return { m, model: false };
	if (m && m.name === 'switch' && !m.soft && words(m.args.find(Boolean) || '').length <= 6) {
		const rows = await chatRows(voice).catch(() => []);
		return { m, model: rows.length && resolveChat(m.args.find(Boolean), rows).status !== 'match' ? 'pick' : false, rows };
	}
	if (m) return { m, model: false };
	return { m: null, model: plausibleCommand(text) ? 'classify' : false };
}
// the model's list: the newest 60 chats, plus any the conversation just pointed at that are further down ("switch to that chat" must find it)
function withLinked(v, all) { const top = all.slice(0, 60), more = linkedChats(v, all).filter((r) => !top.includes(r)); return more.length ? [...top, ...more] : top; }
// the model's reading of `text` in chat v: the speculative one if it is for the same words, else a new call
function model(voice, v, text, { spec = false, rows } = {}) {
	const key = norm(text), s = v.nluSpec;
	if (!spec && s && s.key === key && Date.now() - s.at < SPEC_MS) { v.nluSpec = null; return s.p.then((r) => ({ ...r, spec: true })); }
	const at = Date.now();
	const p = (rows ? Promise.resolve(rows) : chatRows(voice)).catch(() => []).then((all) => withLinked(v, all)).then((rs) => voice.interpret(text, rs, { log: voice.nluLog, startedAt: at, openId: v.id, spec, ...(!spec && { timeoutMs: FRESH_MS }), context: contextFor(voice, v, rs, { screen: v.screen, last: voice.last }).lines })).catch((e) => ({ cmd: null, error: e.message, ms: Date.now() - at }));
	if (spec) v.nluSpec = { key, at, p };
	return p;
}
// /api/voice/stt's transcript, during his pause: start the model now if the final words will need it. Never throws, never acts.
export async function speculate(voice, v, text) {
	try {
		text = String(text || '').trim(); if (!text || v.cmdPending) return;
		const n = await needs(voice, v, text);
		if (n.model) { model(voice, v, text, { spec: true, rows: n.rows }); }
	} catch {}
}
export function warm(voice) { if (voice.interpret === interpret && Date.now() - (voice.nluWarmed || 0) > 30_000) { voice.nluWarmed = Date.now(); nluWarm(); } }

// -> { result } (a pending question was answered: say this) | { m } (a command or escape to run, or null: an ordinary message)
export async function decide(voice, v, text, { skip, held = false, rec }) {
	const pend = v.cmdPending && v.cmdPending.until > Date.now() ? v.cmdPending : null; v.cmdPending = null;
	if (pend) {
		const n = norm(text), lead = String(text).trim().toLowerCase().replace(/^[^a-z]+/, '');
		if (STOP.test(String(text).trim())) return { m: null }; // the stop word: the question lapses and hear() stops this chat, as always
		if (skip || held) return { m: null }; // possibly Claude's own voice (it just said the confirm word: too short for echoOf) or the rest of a cut-off sentence: never a yes
		const leadNo = /^(?:no|nope|nah|cancel|never ?mind|don'?t|do not|abort)\b/.test(lead);
		if (NO.test(n) || (leadNo && (!n || confirmRe(pend.word).test(n)))) { rec.path = 'confirm'; rec.confirmed = 'no'; for (const sp of v.speakers || []) sp.cut(); return { result: { say: pend.cancel } }; } // "No, archive it" is a no
		if (leadNo) return { m: null }; // "No, let's fix the bug first": the question lapses and the words go to Claude
		if (confirmRe(pend.word).test(n)) { rec.path = 'confirm'; rec.confirmed = pend.word; for (const sp of v.speakers || []) sp.cut(); return { result: await pend.run(), confirmed: pend }; }
	} // anything else: the question lapses and the words are handled as usual
	if (skip) return { m: null };
	const n = await needs(voice, v, text);
	if (n.m?.escape) { rec.path = 'escape'; return { m: n.m }; }
	if (n.m?.correction && !fixable(voice, v, n.m.name)) return { m: null }; // "undo", "I meant ..." with no voice action just before here: words for Claude
	if (n.m) { rec.path = 'grammar'; rec.grammar = n.m.name; return { m: { ...n.m, text, rows: n.rows, needPick: n.model === 'pick' } }; }
	if (n.model !== 'classify') return { m: null };
	const r = await model(voice, v, text);
	rec.path = 'model'; rec.model = logModel(r);
	return { m: r.cmd ? { ...r.cmd, text } : null };
}
const fresh = (voice) => voice.last && Date.now() - voice.last.at < FIX_MS;
// a correction applies only to the voice action just taken in this chat (or the chat it moved to), and only when there is something to
// correct: undo needs an undo, "I meant X" a switch; "that was for Claude" works after any command
const fixable = (voice, v, name) => fresh(voice) && (voice.last.chat === v.id || voice.last.to === v.id) && (name === 'undo' ? Boolean(voice.last.undo) : name === 'correct' ? Boolean(voice.last.to) : !voice.last.confirmed); // a confirmed action was meant: its words are not for Claude
const logModel = (r) => ({ command: r.result?.command, chat: r.result?.chat, target: r.result?.target, conf: r.result?.confidence, ms: r.ms, spec: r.spec || undefined, error: r.error || undefined });

// -> { say, event?: { action:'open', id, title, ... } } or null when a soft command turns out to be an ordinary sentence
// how a spoken command's words came in (rec.src from Voice.hear: 'audio' | 'spoken' | 'text'), for the message's hidden mode note
const viaOf = (rec) => (rec?.src === 'text' ? 'typed' : 'spoken');
export async function runCommand(voice, v, cmd, rec = {}, { caps, held = false } = {}) {
	const { name, args, soft, text, viaModel } = cmd;
	if (PAGE.has(name) && caps && !caps.includes('page')) return null; // a client that cannot do it: the words go to Claude (a swallowed sentence is worse)
	const open = (row, lead) => openRow(voice, v, row, lead);
	const arg = args.find(Boolean);
	switch (name) {
		case 'switch': {
			if (cmd.row) return open(cmd.row);
			if (words(arg).length > 6) return null; // a sentence, not a name
			const rows = cmd.rows || await chatRows(voice);
			if (THAT.test(norm(arg))) { // "switch to that chat": the one the last reply linked to or started (stage 2 context)
				const l = linkedChats(v, rows, { textOnly: soft }); if (l.length && (!soft || l.length === 1)) return open(l[0]);
				if (soft) return null; // "open it": probably the file or link Claude just named
				if (!viaModel) { const got = await model(voice, v, text || arg, { rows }); rec.model = logModel(got); if (got.cmd?.name === 'switch' && got.cmd.row) return open(got.cmd.row); }
				return null; // not resolved: the words go to Claude, who has show_chat and the context (never "I could not find that chat")
			}
			let r = resolveChat(arg, rows, { soft });
			// stuck (nothing, or several, found) on what was clearly a switch command: the model picks among the titles
			// (never for a soft "open X" that found nothing: probably an ordinary sentence, and never twice for the model path)
			if (r.status !== 'match' && !viaModel && (!soft || r.status === 'ambiguous') && rows.length) {
				const pool = r.status === 'ambiguous' ? r.candidates : rows;
				const got = await model(voice, v, text || arg, { rows: pool }); // the candidates only, when there are some (as master's pickChat did)
				rec.model = logModel(got);
				// a clear "switch to X": the chat label counts even when the model's command is not switch
				const byLabel = got.result?.confidence !== 'low' && !got.spec ? got.labelRow || null : null; // the label as the model's own list numbered it
				const pick = (got.cmd?.name === 'switch' && got.cmd.row) || byLabel;
				const row = pick && pool.find((x) => x.id === pick.id);
				if (row) r = { status: 'match', best: row };
			}
			if (r.status === 'match') { const o = open(r.best); if (o.event && r.candidates) o.alts = r.candidates; return o; }
			if (r.status === 'ambiguous' && cmd.tentative) return null; // "let's switch to dark mode" landing on two titles: words for Claude
			if (r.status === 'ambiguous') { const t = [...new Set(r.candidates.map((c) => clip(c.title, 40)))]; return { say: t.length === 1 ? `There are ${r.candidates.length} chats called ${t[0]}. Say next chat, or open one in the app.` : `I found ${andList(t)}. Which one? Say switch to, and more of the name.` }; }
			return soft || cmd.tentative ? null : { say: `I could not find a chat called ${clip(arg, 40)}. Nothing changed.` }; // "let's switch to postgres": words for Claude
		}
		case 'next': case 'previous': {
			const rows = await chatRows(voice), i = rows.findIndex((x) => x.id === v.id), j = name === 'next' ? i + 1 : i - 1;
			if (i < 0) return rows[0] ? open(rows[0]) : { say: 'There are no other chats.' };
			return rows[j] ? open(rows[j]) : { say: `This is already the ${name === 'next' ? 'last' : 'first'} chat in the list.` };
		}
		case 'back': {
			const to = voice.backTo.get(v.id); if (!to) return { say: 'There is no earlier chat to go back to.' };
			const row = (await chatRows(voice)).find((x) => x.id === to);
			return row ? open(row, 'Going back to') : { say: 'That chat is not in the list any more.' };
		}
		case 'new': {
			// this computer's folders, then each online paired machine's as "<name> on <machine>" (lib/machine-projects.mjs); no folder named: Home on
			// the machine this profile's new chats start on
			const mp = voice.chat.machineProjects, mine = (mp?.list() || []).filter((x) => !x.offline);
			const all = [...voice.projects(), ...mine.map((x) => ({ ...x, name: `${x.name} on ${x.machineName}` }))];
			const def = (await voice.chat.newMachineFor?.(voice.account)) || 'local';
			const home = (def !== 'local' && all.find((x) => x.machine === def && x.path === mine.find((y) => y.machine === def && y.name === 'Home')?.path)) || all.find((x) => x.name === 'Home') || all[0]; // the same folder the app's quick-start takes
			let p = home;
			if (arg) { const r = resolveProject(arg, all); if (r.status === 'ambiguous') return { say: `Which folder? I found ${andList(r.candidates.map((c) => c.name))}.` }; if (r.status === 'none') return { say: `I could not find a folder called ${clip(arg, 40)}. No chat was made.` }; p = r.best; }
			if (!p) return { say: 'There is no folder to start a chat in.' };
			if (p.machine) { const m = voice.chat.paired?.get(p.machine); if (!m) return { say: 'That machine is not paired any more.' }; try { await m.checkCwd(p.path); } catch (e) { return { say: clip(e.message, 160) }; } }
			const n = await voice.chat.create({ cwd: p.path, account: voice.account, ...(p.machine ? { machine: p.machine } : {}) });
			rec.project = p.name; // which folder a spoken new chat went to (concierge friction #1: watch the routing)
			const first = args[1] || cmd.words ? firstWords(text, args[1] || cmd.words) : ''; // "new chat about the camera": that is its first message, in his words as heard
			if (first) await voice.chat.message(n, { text: first, via: viaOf(rec) });
			return open({ id: n.id, title: 'a new chat' + (p === home ? (p.machine ? ` on ${p.machineName}` : '') : ` in ${p.name}`) + (first ? ` about ${clip(first, 40)}` : '') }, 'Starting');
		}
		case 'status': {
			const rows = await chatRows(voice), w = args[0] === 'waiting' ? [] : rows.filter((x) => x.state === 'running'), a = rows.filter((x) => x.state === 'requires_action');
			if (args[0] === 'waiting' && !a.length) return { say: 'No chat is waiting for you.' };
			const some = (xs) => { const t = xs.slice(0, 3).map((x) => clip(x.title, 40)); return andList(xs.length > 3 ? [...t, `${xs.length - 3} more`] : t); };
			const out = [w.length && `${w.length === 1 ? 'One chat is' : `${w.length} chats are`} working: ${some(w)}.`, a.length && `${a.length === 1 ? 'One is' : `${a.length} are`} waiting for you: ${some(a)}.`].filter(Boolean);
			return { say: out.join(' ') || 'Nothing is running.' };
		}
		case 'list': {
			const rows = (await chatRows(voice)).slice(0, 5);
			return { say: rows.length ? `Your latest chats: ${rows.map((x, i) => `${i + 1}, ${clip(x.title, 50)}`).join('. ')}.` : 'There are no chats.' };
		}
		case 'pin': {
			const on = args[0] === 'pin', word = on ? 'pin' : 'unpin';
			const t = cmd.named ? await namedChat(voice, v, args[1], cmd) : { view: v, title: 'this chat' };
			if (!t) return null; if (t.say) return t;
			const flip = (x) => () => { voice.chat.pin(t.view, x, { by: 'voice' }); voice.chat.pingFeed(); return { say: x ? 'Pinned.' : 'Unpinned.' }; };
			return ask(v, { word, say: `${on ? 'Pin' : 'Unpin'} ${t.title}?`, cancel: `Okay, not ${on ? 'pinning' : 'unpinning'} it.`, run: flip(on), undo: flip(!on) });
		}
		case 'section': { // his sidebar sections (lib/sections.mjs): file this chat in one by name, or take it out; asks first like pin
			const SX = (voice.sections ||= new Sections(voice.store)), /* the server's own instance; tests give none */ cur = SX.of(v.id), meta = () => ({ origin: voice.store.session(v.id)?.origin || 'adopted', cwd: v.cwd });
			const put = (id, say) => () => { SX.assign(v.id, id, meta()); voice.chat.pingFeed(); return { say }; };
			if (args[0] === '\u0000out') { if (!cur) return { say: 'This chat is not in a section.' }; const was = SX.get(cur).name; return ask(v, { word: 'remove', say: `Take this chat out of ${clip(was, 40)}?`, cancel: 'Okay, it stays there.', run: put(null, `Out of ${clip(was, 40)}.`), undo: put(cur, `Back in ${clip(was, 40)}.`) }); }
			const want = String(args[0] || args[1] || '').trim(), all = SX.list();
			if (!all.length) return { say: 'You have no sections yet. Make one in the sidebar first.' };
			let sec = null; try { sec = SX.find(want); } catch {} if (!sec) { const best = all.map((x) => ({ x, sc: nameScore(want, x.name) })).sort((a, b) => b.sc - a.sc)[0]; if (best?.sc > 0) sec = best.x; }
			if (!sec) return { say: `There is no section called ${clip(want, 40)}. Your sections are ${andList(all.slice(0, 6).map((x) => clip(x.name, 30)))}.` };
			if (cur === sec.id) return { say: `This chat is already in ${clip(sec.name, 40)}.` };
			return ask(v, { word: 'move', say: `Move this chat to the ${clip(sec.name, 40)} section?`, cancel: 'Okay, not moving it.', run: put(sec.id, `Moved to ${clip(sec.name, 40)}.`), undo: put(cur, cur ? `Back in ${clip(SX.get(cur)?.name || '', 40)}.` : 'Out of the section again.') });
		}
		case 'archive': {
			const t = cmd.named ? await namedChat(voice, v, arg, cmd) : { view: v, title: 'this chat' };
			if (!t) return null; if (t.say) return t;
			if (busyWhy(t.view.live, { deep: true })) return { say: `Claude is still busy in ${t.view === v ? 'this chat' : clip(t.title, 40)}, so I did not archive it.${t.view === v ? ' Say stop first.' : ''}` };
			return ask(v, { word: 'archive', say: `Archive ${t.view === v ? 'this chat' : clip(t.title, 50)}?`, cancel: 'Okay, not archiving.', run: () => (t.view === v ? archive(voice, v) : archiveOther(voice, t.view)) });
		}
		case 'send': {
			const name = args[0] || args[2], words = sentWords(text) || args[1] || args[3] || cmd.words;
			const t = cmd.row ? { view: await voice.chat.view(cmd.row.id), title: cmd.row.title } : await namedChat(voice, v, name, { ...cmd, hard: true });
			if (!t) return null; if (t.say) return t; if (!t.view) return { say: 'That chat is not there any more.' };
			if (t.view.id === v.id) return null; // "tell this chat to ..." is just a message here
			if (!words) return { say: `What should I send to ${clip(t.title, 40)}? Say tell the chat, and the words.` };
			return ask(v, { word: 'send', say: `Send to ${clip(t.title, 50)}: ${clip(words, 160).replace(/[.!?…]+$/, '')}.`, cancel: 'Okay, not sent.', run: async () => { await voice.chat.message(t.view, { text: words, when: 'now', via: viaOf(rec) }); return { say: `Sent to ${clip(t.title, 50)}.` }; } });
		}
		case 'stop_chat': {
			const t = cmd.row ? { view: await voice.chat.view(cmd.row.id), title: cmd.row.title } : await namedChat(voice, v, arg, { ...cmd, hard: true });
			if (!t) return null; if (t.say) return t; if (!t.view) return { say: 'That chat is not there any more.' };
			if (t.view.id === v.id) return null; // this chat: the plain stop word does that, at once
			if (!t.view.live?.working && !t.view.live?.bgTasks?.length) return { say: `${clip(t.title, 50)} is not working on anything.` };
			return ask(v, { word: 'stop (?:the|that) chat', phrase: 'stop the chat', say: `Stop ${clip(t.title, 50)}?`, cancel: 'Okay, it keeps going.', run: async () => { await t.view.live?.interrupt(); return { say: `Stopped ${clip(t.title, 50)}.` }; } });
		}
		case 'card': return held ? null : answerCard(voice, v, cmd); // held back as possible echo (the card read ends "say approve"): never an answer
		case 'reread': case 'reread2': {
			const t = voice.lastReplies(v, name === 'reread' ? 1 : 2)[name === 'reread' ? 0 : 1];
			return t ? { read: t, say: '' } : { say: 'There is no reply to read yet.' };
		}
		case 'rest': { // the part of the last reply not heard, as it was spoken (lib/voice-heard.mjs)
			if (!v.heard?.log?.length) return null; // nothing known of the last reply's playback (no player reports, or long ago): his words go to Claude
			const rest = heardMissed(v);
			if (!rest.length) return { say: 'You heard all of my last reply.' };
			markHeard(v); return { lines: rest, say: '' };
		}
		case 'details': { // the shown-only part of the last reply (public/js/speech-split.js), read out item by item; none: the whole reply
			const t = voice.lastReplies(v, 1)[0];
			if (!t) return { say: 'There is no reply to read yet.' };
			const d = detailsWords(t);
			return d ? { lines: d.split(/(?<=[.!?…])\s+/).filter(Boolean).slice(0, 80), say: '' } : { read: t, say: '' };
		}
		case 'help': return { say: HELP };
		case 'catch_up': return catchUp(voice, v, cmd);
		case 'show': {
			const what = cmd.close ? 'close' : /file/.test(arg) ? 'files' : /desktop/.test(arg) ? 'desktop' : /board/.test(arg) ? 'board' : /list|sidebar|chats/.test(arg) ? 'list' : arg;
			const SAY = { files: 'Showing the files.', desktop: 'Showing the desktop.', board: 'Opening the board.', list: 'Showing your chats.', close: 'Closing it.' };
			return SAY[what] ? { say: SAY[what], event: { action: 'show', what } } : null;
		}
		case 'search': { const q = String(arg || '').slice(0, 120); return q ? { say: `Searching for ${clip(q, 50)}.`, event: { action: 'search', q } } : null; }
		case 'mute': return { say: 'Muted. Tap the microphone to unmute.', event: { action: 'mute' } };
		case 'quick_thought': {
			const t = (/(?:quick thought|note to self|new thought|add a thought|add to (?:the |my )?board)[,:.]?\s*(.+)$/i.exec(text || '')?.[1] || arg || '').trim();
			if (!t || !voice.board) return t ? { say: 'The board is not available, so nothing was sent.' } : null;
			await voice.board.add({ text: t, source: 'voice' });
			return { say: 'Sent to the concierge.' };
		}
		case 'undo': case 'for_claude': case 'correct': return correction(voice, v, cmd, rec);
	}
	return null;
}
// a chat named in a command ("pin the kitchen remodel chat"): -> { view, title } | { say } (not found / which one) | null (not a chat: words for Claude)
async function namedChat(voice, v, name, cmd) {
	if (!cmd.row && (!name || FILLER_NAME.test(norm(name)))) return null; // "stop this chat", "tell me about the chat feature": words for Claude
	const rows = await chatRows(voice), r = cmd.row ? { status: 'match', best: cmd.row } : resolveChat(name || '', rows);
	if (r.status === 'ambiguous') return { say: `I found ${andList([...new Set(r.candidates.map((c) => clip(c.title, 40)))])}. Which one? Say it again with more of the name.` };
	if (r.status !== 'match') return null; // no chat by that name: probably not about a chat at all, so the words go to Claude
	const twins = rows.filter((x) => x.id !== r.best.id && norm(x.title || '') === norm(r.best.title || '')).length;
	if (twins) return { say: `There are ${twins + 1} chats called ${clip(r.best.title, 40)}. Do that one in the app.` };
	const view = r.best.id === v.id ? v : await voice.chat.view(r.best.id);
	return view ? { view, title: r.best.title } : { say: 'That chat is not there any more.' };
}
const FILLER_NAME = /^(?:this|that|it|the|current|this one|me|him|her|them|us|you|user|the user|someone|everyone|team|my|our|other|another|new|old)(?: \w+)?$|^(?:me|him|her|them|us|you) /;
// "tell the kitchen remodel chat to rerun the scrape": the words to send, from what he said (not the lower-cased grammar match)
function sentWords(text) {
	const m = /^(?:\W*(?:hey|ok|okay|so|no|actually|and|also|please)\W+)*(?:tell|ask|message|send (?:a message )?to)\s+(?:the |my |our |this )?.+?\s(?:chat|conversation|session)\b(?:\s+(?:to|that|saying)\b|,)?\s*(.+?)$/i.exec(String(text || '').trim());
	return m ? m[1].trim().replace(/^[,:]\s*/, '') : '';
}
async function archiveOther(voice, view) {
	try { await voice.chat.archive(view, true, { by: 'voice' }); } catch (e) { if (e.status === 409) return { say: 'Claude is busy in that chat now, so I did not archive it.' }; throw e; }
	voice.chat.pingFeed(); return { say: 'Archived.' };
}
// Answering the waiting card in this chat by voice (Ben, 2026-12-08: "only an action-specific confirm word acts"): approve / deny for a
// permission card, option N for a one-question card; the word itself is the confirmation (the card was read aloud when it came, see
// cardSpeech). Never for a card that needs Face ID (danger, vault) or several questions: those say to use the app.
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const VOICE_TOOLS = new Set(['Bash', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch']); // what a card read aloud can say plainly; others (MCP tools: orders, messages...) are answered in the app
// a command longer than what is read aloud, or one that chains or substitutes, is approved in the app: what is heard must be all that runs
const longCmd = (ev) => ev.tool === 'Bash' && (String(ev.input?.command || '').length > 140 || /[;&|`]|\$\(/.test(String(ev.input?.command || '')));
const needsApp = (ev, p) => ev.t === 'plan' || Boolean(ev.danger || p?.danger || p?.vault) || (ev.t === 'permission' && (!VOICE_TOOLS.has(ev.tool) || longCmd(ev)));
export function markRead(v, reqId) { const m = (v.cardsRead ||= new Map()), now = Date.now(); for (const [k, t] of m) if (now - t > READ_MS) m.delete(k); m.set(reqId, now); }
export function cardSpeech(ev, p) {
	if (ev.t === 'permission') return needsApp(ev, p) ? `Claude needs your approval in the app: ${clip(permText(ev), 120)}.` : `Claude asks to ${clip(permText(ev), 160)}. Say approve, or deny.`;
	if (ev.t === 'question') { const qs = ev.questions || []; if (qs.length !== 1 || qs[0].multiSelect) return 'Claude has a question for you in the app.'; const q = qs[0]; return `${clip(q.question, 160)} ${(q.options || []).slice(0, 5).map((o, i) => `Option ${i + 1}, ${clip(o.label, 50)}.`).join(' ')} Say option, and the number.`; }
	if (ev.t === 'plan') return 'Claude has a plan for you to approve in the app.';
	return 'I need an answer from you in the build app before I can go on.';
}
// what will really run, not Claude's own description of it (the page shows the command too)
const permText = (ev) => { const i = ev.input || {}; const what = i.command ? String(i.command) : i.file_path || i.notebook_path ? String(i.file_path || i.notebook_path).split('/').slice(-2).join('/') : i.url || i.pattern || i.query || ''; return `${ev.tool === 'Bash' ? 'run' : `use ${ev.tool}`}${what ? `: ${String(what).slice(0, 140)}` : ''}`; };
const READ_MS = 10 * 60_000; // a card counts as heard for this long after it was read aloud
async function answerCard(voice, v, cmd) {
	const q = waitingCard(v, 'question') || openAskCard(voice, v), any = waitingCard(v) || q;
	const card = cmd.option ? q : cmd.read ? any : waitingCard(v, 'permission') || waitingCard(v, 'plan') || null;
	if (!card) return null; // nothing of that kind waiting: the word was for Claude
	const p = v.live?.pending?.get(card.reqId), ev = card.ev;
	if (/^\W*(?:no|not|don'?t|do not|never)\b/i.test(cmd.text || '')) return null; // "No, approve it": not an answer
	const heard = (v.cardsRead?.get(card.reqId) || 0) > Date.now() - READ_MS;
	if (cmd.read || !heard) { markRead(v, card.reqId); return { say: cardSpeech(ev, p) }; } // not heard yet: read it first, answer next
	if (card.kind === 'permission' || card.kind === 'plan') {
		if (needsApp(ev, p)) return { say: 'Answer this one in the app.' };
		const allow = /approve|allow/.test(cmd.args[0]);
		if (!v.live?.respond(card.reqId, { decision: allow ? 'allow' : 'deny', always: false, feedback: '' })) return { say: 'That request is no longer waiting.' };
		return { say: allow ? 'Approved.' : 'Denied.' };
	}
	const qs = ev.questions || []; if (qs.length !== 1 || qs[0].multiSelect) return { say: 'That card has more than one question: answer it in the app.' };
	const n = NUM[cmd.args[0]] || Number(cmd.args[0]), opt = (qs[0].options || [])[n - 1];
	if (!opt) return { say: `There is no option ${n}.` };
	const answers = { [qs[0].question]: opt.label };
	const ok = card.async ? await voice.chat.answerAsk(v, card.reqId, { answers, notes: {}, note: '' }) : v.live?.respond(card.reqId, { answers, notes: {}, note: '' });
	return ok ? { say: `Answered: ${clip(opt.label, 60)}.` } : { say: 'That card is no longer waiting.' };
}
// a question card that does not hold the chat (lib/asks.mjs openAsk), newest first
function openAskCard(voice, v) {
	const asks = voice.chat.asksOf?.(v.id) || {}; let best = null;
	for (const [id, a] of Object.entries(asks)) if (a?.state === 'open' && (!best || (a.at || 0) >= (best.a.at || 0))) best = { id, a };
	return best ? { kind: 'question', reqId: best.id, async: true, ev: { t: 'question', questions: best.a.questions || [] } } : null;
}
// "new chat about X" / "new chat to fix X": the words after about/to, from what he said (not the lower-cased grammar match)
function firstWords(text, said) {
	const ws = String(said || '').split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	if (!ws.length) return '';
	const m = new RegExp(`\\b(?:about|saying)\\W+(${ws.join("[\\W_]+")}\\W*)`, 'i').exec(String(text || '')); // the same words as heard, in his casing
	return (m ? m[1].replace(/[\s,.!?]+$/, '') : said).trim().slice(0, 4000);
}
// A short spoken update on a chat (Ben's log: "update me on the last chat", "how's the ice cream scoop chat doing"): get_chat_summary's
// Haiku call (ChatManager.summarize, cached per transcript size), focused on the latest turn. Takes a few seconds, so it says
// "Checking ..." at once and the summary follows (`later`).
async function catchUp(voice, v, cmd) {
	const arg = cmd.args.find(Boolean); let row = cmd.row || null;
	const rows = await chatRows(voice);
	if (!row && arg && /^(?:the )?(?:last|previous|other) (?:chat|one)$/.test(norm(arg))) { const to = voice.backTo.get(v.id); row = rows.find((x) => x.id === to) || rows[rows.findIndex((x) => x.id === v.id) + 1] || null; }
	if (!row && arg && !THAT.test(norm(arg))) { const r = resolveChat(arg, rows); if (r.status === 'match') row = r.best; else if (r.status === 'ambiguous') return { say: `I found ${andList([...new Set(r.candidates.map((c) => clip(c.title, 40)))])}. Which one?` }; else return cmd.viaModel || !/chat|conversation/.test(cmd.text || '') ? null : { say: `I could not find a chat called ${clip(arg, 40)}.` }; }
	if (!row && arg && THAT.test(norm(arg))) row = linkedChats(v, rows)[0] || null;
	const id = row?.id || v.id, title = row?.title || rows.find((x) => x.id === v.id)?.title || 'this chat';
	const view = id === v.id ? v : await voice.chat.view(id);
	if (!view) return { say: 'That chat is not there any more.' };
	const later = voice.chat.summarize(view, { focus: 'what happened most recently and where it stands now, as two short spoken sentences with no lists' })
		.then((r) => { const t = speakable(r.summary || '').replace(/\s+/g, ' '); const cut = t.length > 320 ? t.slice(0, t.lastIndexOf('. ', 320) + 1 || 320) : t; return { say: cut || 'There is nothing to say about it yet.' }; }, (e) => ({ say: `I could not sum it up. ${e.message}` }));
	return { say: `Checking ${clip(title, 50)}.`, later };
}
// The correction window (stage 2): within FIX_MS of a voice action. "undo" reverses it; "that was for Claude" reverses it and sends
// the words to Claude in the chat where they were said; "no, I meant X" / "the other one" reverses a switch and opens X instead.
async function correction(voice, v, cmd, rec) {
	const of = voice.last?.decision, r = await correct1(voice, v, cmd, rec);
	if (r && of) { rec.corrects = of; voice.decisions?.note(of, { ev: 'correction', how: cmd.name, by: rec.id }); } // logged only when it acted
	return r;
}
async function correct1(voice, v, cmd, rec) {
	const last = voice.last; voice.last = null;
	const here = last.to && last.to !== v.id ? (await voice.chat.view(last.to)) || v : v; // the chip may post from the chat that was left
	const back = cmd.name !== 'correct' && last.undo ? await last.undo(here) : null;
	if (cmd.name === 'undo') return back || { say: 'There is nothing to undo for that.' };
	if (cmd.name === 'for_claude') {
		const where = last.chat === v.id ? v : await voice.chat.view(last.chat);
		if (!where) return { say: 'That chat is not there any more.' };
		await voice.chat.message(where, { text: last.text, when: 'now', via: viaOf(rec) });
		return { ...(back || {}), say: `${back?.event ? `${back.say} ` : ''}Sent to Claude: ${clip(last.text, 80)}` };
	}
	// correct: another chat instead
	const rows = (await chatRows(voice)).filter((x) => x.id !== last.to), arg = cmd.args[0];
	let row = null;
	if (arg) { const r = resolveChat(arg, rows); row = r.status === 'match' ? r.best : null; if (r.status === 'ambiguous') return { ...(back || {}), say: `I found ${andList([...new Set(r.candidates.map((c) => clip(c.title, 40)))])}. Which one?` }; }
	else row = (last.alts || []).find((x) => x.id !== last.to) || null;
	if (!row) return arg ? null : { say: 'Which one did you mean? Say switch to, and the name.' }; // "I meant <not a chat>": words for Claude
	const o = openRow(voice, here, row); if (o.event) voice.backTo.set(row.id, last.chat); return o; // "back" from X returns to where he first was
}
// what "undo" does for an action just taken (stage 2): a switch goes back, a pin flips back; others have none
export function undoFor(voice, v, name, r, args) {
	if (r.asking) return null; // only asked so far: nothing happened
	if (r.event?.action === 'open') { const title = voice.store.session(v.id)?.title || v.status?.().title || 'the last chat'; return (now) => openRow(voice, now, { id: v.id, title }, 'Going back to'); }
	if (name === 'pin_done') return () => { const on = args[0] !== 'pin'; voice.chat.pin(v, on, { by: 'voice' }); voice.chat.pingFeed(); return { say: on ? 'Pinned again.' : 'Unpinned again.' }; };
	return null;
}
// the command event for a switch from v to `row`: who to turn conversation mode off on / on for is the page's job (it knows when it
// has finished speaking), so the flags it needs ride along
export function openRow(voice, v, row, lead = 'Switching to') {
	if (row.id === v.id) return { say: `You are already in ${clip(row.title)}.` };
	voice.backTo.set(row.id, v.id);
	const m = voice.store.session(v.id) || {};
	return { say: `${lead} ${clip(row.title)}.`, event: { action: 'open', id: row.id, title: row.title, from: v.id, fromConvo: Boolean(m.convo), toConvo: Boolean(voice.store.session(row.id)?.convo) } };
}
// Archive the chat he is in (as PATCH archived does), then move to its neighbour in the list so the bar has somewhere to be.
export async function archive(voice, v) {
	if (busyWhy(v.live, { deep: true })) return { say: 'Claude is busy in this chat now, so I did not archive it.' };
	const rows = await chatRows(voice), i = rows.findIndex((x) => x.id === v.id), next = rows[i + 1] || rows[i - 1];
	try { await voice.chat.archive(v, true, { by: 'voice' }); } catch (e) { if (e.status === 409) return { say: 'Claude is busy in this chat now, so I did not archive it.' }; throw e; } // it started working while the list was read
	voice.chat.pingFeed();
	if (!next || next.id === v.id) return { say: 'Archived.' };
	const r = openRow(voice, v, next, 'Switching to'); r.say = `Archived. ${r.say}`; return r;
}
