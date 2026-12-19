// Conversation mode, meeting mode and the iPhone app bridge (Ben, 2026-11-16 onward; docs/features/voice-and-conversation.md, meeting.md).
// Moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-27) like settings.js: pure helpers come from core.js, the
// app-level pieces it needs are handed in by app.js (ctx), and it hands back what app.js and settings.js call. It registers the window
// 'message' listeners of the voice bar and the meeting panel (origin and source checks unchanged) and the iPhone bar's swipe when
// initConvo() runs. `stuck` is a `let` app.js reassigns, so it is written through `app`, never copied.
import { h, $, api, trunc, toast, fail } from '/js/core.js';
import { icon, iconSvg } from '/js/icons.js';
import { identColor } from '/js/marks.js';
export function initConvo(ctx) {
const { app, S, $input, go, loadSessions, openById, paintSessions, readStop, sendText, grow, paintComposer, saveDraft, openViewer } = ctx;
// conversation mode is on in a chat (Ben, 2026-11-18: "a little indicator to show conversation mode is on"): sound bars after the
// title on its sidebar row and in the chat header; in the iPhone app also the chat its audio engine is talking in
// conversation mode's mark: sound bars, not a microphone (Ben, 2026-11-18: "mic might mean dictation")
const MIC_SVG = iconSvg('wave', 12);
/* A tap on the conversation button answers at once (task board, 2026-12-05: "tapping the conversation button takes a noticeable moment
   before the UI shows it is listening or starting"). The page draws the switch the moment it is tapped and tells the server alongside:
   `want` is that switch until the server has it (a status from before it cannot undo it meanwhile), `saving` settles true/false with
   the PATCH. A refused switch goes back. While the bar's own page loads, a stand-in bar says "Starting…" (startCover). */
let want = null, saving = Promise.resolve(true);
const wantOn = (s) => (want && s?.id === want.id ? want.on : Boolean(s?.convo));
const convoOn = (s) => { if (wantOn(s)) return true; try { return Boolean(NATIVE && NV.phase !== 'off' && s?.id && NV.id === s.id && !ncancel); } catch { return false; } }; // NATIVE/NV/ncancel are declared further down
const convoMark = () => h('span', { class: 'convomark', title: 'Conversation mode is on', 'aria-label': 'conversation mode on', html: MIC_SVG });
function syncConvoMark(st) {
	const t = document.querySelector('.tline'); if (!t) return;
	const on = Boolean(st) && convoOn(st), cur = $('tconvo');
	if (on && !cur) t.append(Object.assign(convoMark(), { id: 'tconvo' })); else if (!on) cur?.remove();
	const m = $('tconvo'), list = convoMics(st);
	if (m) m.title = 'Conversation mode is on' + (list.length ? ` · listening: ${list.map(micLabel).join(', ')}` : '');
}
/* microphones on this chat's conversation, on any device (Ben, 2026-11-18; lib/mics.mjs): status.mics. One per open conversation
   stream: a browser's bar, the /voice/ page or the iPhone app's audio engine. */
const convoMics = (st) => (st?.mics || []).filter((m) => m.kind === 'convo');
const micLabel = (m) => m.device + (m.muted ? ' (muted)' : '');
const micShort = (m) => (m.device === 'iPhone app' ? 'iPhone' : m.device.split(' on ')[1] || m.device) + (m.muted ? ' (muted)' : ''); // "Chrome on Mac" → "Mac", for a phone's width
/* conversation mode (Ben, 2026-11-16: "add conversation mode to any chat and make it able to be toggled on/off"): the voice
   page, embedded as a slim bar above the composer and bound to the open chat (/voice/?embed=1&session=<id>). The chat keeps
   showing the text; the bar listens, speaks and shows who has the floor. The flag is the session's `convo` meta. */
function syncConvo(st) {
	syncConvoMark(st);
	if (NATIVE) return nativeBar(st);
	const box = $('convo'), btn = $('convo-btn'), id = st?.id || '', to = S.current || '';
	let cur = box.querySelector('iframe');
	if (want?.carry && want.saved && st?.id === want.id && Boolean(st.convo) === want.on) want = null; // the server's status has the carried switch now
	if (cur && to && cur.dataset.id !== to && (!st || st.id === to) && carryOk() && barLive(cur)) carry(cur, to); // he opened another chat while it listens: the bar goes with him
	if (st && st.id === S.convoSpoken?.id) S.convoSpoken = null; // the spoken switch's chat is open (carried or not): a later plain switch on a phone is not spoken
	if (!st && cur && to && cur.dataset.id === to && wantOn({ id: to })) { btn.hidden = true; return; } // the chat is still opening and the bar came along: keep it
	const on = wantOn(st);
	btn.hidden = !st; btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on));
	cur = box.querySelector('iframe');
	if (!on) { if (cur) { try { cur.contentWindow.voiceEnd?.(); } catch {} cur.remove(); } uncover(); box.replaceChildren(); box.hidden = true; return; }
	if (cur?.dataset.id === id) { try { cur.contentWindow.voiceMics?.(convoMics(st)); } catch {} return; } // the bar says who else is listening
	cur?.remove(); uncover();
	const fr = h('iframe', { src: `/voice/?embed=1&session=${id}`, title: 'Conversation mode', allow: 'microphone; autoplay; screen-wake-lock', 'data-id': id });
	const tapped = () => S.convoTap && Date.now() - S.convoTap < 6000, saved = want?.id === id ? saving : Promise.resolve(true);
	// start listening straight away where the browser lets a framed page use the tap that switched the mode on; else its mic button does.
	// Started by a tap, the stand-in bar covers the frame until it is told to start (its first paint would say "Tap the mic to talk").
	fr.addEventListener('load', async () => {
		try { fr.contentWindow.voiceMics?.(convoMics(S.status?.id === id ? S.status : st)); } catch {}
		if (tapped()) {
			if (!(await saved) || !fr.isConnected) { S.convoTap = 0; return; } // the server refused the switch, or another chat: the bar is gone
			let go = null; try { go = fr.contentWindow.voiceStart; } catch {}
			if (typeof go !== 'function') { S.convoTap = 0; return coverSay(fr, 'The conversation bar did not load · turn it off and on to retry'); } // an error page
			try { go(); } catch {}
		}
		S.convoTap = 0; uncover(fr);
	});
	box.replaceChildren(fr); box.hidden = false;
	if (tapped()) startCover(fr);
}
/* Conversation mode follows him to the chat he opens (task board, 2026-12-08, Ben: "allow listening mode to carry across switching chats
   in build on desktop"). Before, opening a chat (openSession → syncConvo(null)) threw the bar's frame away, so the microphone stopped
   and the new chat had no bar. Now, while the bar is listening (or starting), the SAME frame is re-pointed at the chat he opened
   (window.voiceRetarget in voice.js: the microphone, detector and audio stay open; only its stream and session change), conversation
   mode goes on for that chat and off for the one he left, so speech goes to the new chat and its replies are spoken. On a desktop
   (sidebar layout, 900 px and up) for any switch; on a phone only for a spoken "switch to …" / show_chat (S.convoSpoken, set by voiceSwitch),
   so a phone's chat switching is otherwise as it was. A bar that is on but not listening stays with its chat, as before.
   The old chat's speech still playing is cut there (its heard report says 'end', so Claude knows he did not hear the rest). */
const carryOk = () => matchMedia('(min-width: 900px)').matches || Boolean(S.convoSpoken && S.convoSpoken.id === S.current && Date.now() - S.convoSpoken.at < 6000);
let lastCarry = Promise.resolve(); // the previous carry's PATCH: the chat it turned on is turned off only after it (A→B→C quickly, B's on then off, in that order)
function barLive(fr) { try { const w = fr.contentWindow, p = w.voicePhase?.(); return (p === 'on' || p === 'loading') && typeof w.voiceRetarget === 'function'; } catch { return false; } }
function carry(fr, to) {
	const from = fr.dataset.id; S.convoTap = 0; S.convoSpoken = null; // the frame is not new: nothing to start from its load handler
	const req = api('PATCH', `/api/sessions/${to}`, { convo: true }), mine = want = { id: to, on: true, carry: true };
	saving = req.then(() => true, () => false);
	const prev = lastCarry; lastCarry = saving;
	fr.dataset.id = to;
	try { fr.contentWindow.voiceRetarget(to, saving); } catch {}
	req.then(() => {
		mine.saved = true; if (S.status?.id === to) S.status.convo = true;
		setTimeout(() => { if (want === mine) { want = null; if (S.status?.id === to) syncConvo(S.status); } }, 10000); // the server never echoed it: its word stands
	}, (e) => { if (want === mine) { want = null; if (S.current === to) syncConvo(S.status); } fail(e); }); // refused: the bar ends
	if (from && from !== to) prev.then(() => api('PATCH', `/api/sessions/${from}`, { convo: false })).catch(() => {}).finally(() => loadSessions());
	else req.then(() => loadSessions(), () => {});
}
// the stand-in bar over a starting frame: drawn like the iPhone app's bar (.nbar), the mic pulsing as in the real bar's "Getting ready…"
let cover = null; // { fr, el, timer }
function startCover(fr) {
	const el = h('div', { class: 'nbar loading cstart', role: 'status' },
		h('span', { class: 'ntalk', html: NB_MIC }), h('span', { class: 'ntext' }, h('span', { class: 'nlabel' }, 'Starting…')));
	cover = { fr, el, timer: setTimeout(() => coverSay(fr, 'Still loading the conversation bar…'), 6000) };
	fr.classList.add('covered'); $('convo').append(el); $('convo-btn').classList.add('pending');
}
// a final word is not replaced by the 6 s one
function coverSay(fr, text) { if (cover?.fr !== fr) return; clearTimeout(cover.timer); const l = cover.el.querySelector('.nlabel'); if (l) l.textContent = text; cover.el.classList.remove('loading'); }
function uncover(fr) {
	if (!cover || (fr && cover.fr !== fr)) return;
	clearTimeout(cover.timer); cover.el.remove(); cover.fr.classList.remove('covered'); cover = null; $('convo-btn').classList.remove('pending');
}
/* meeting mode (Ben, 2026-11-17; lib/meeting.mjs): a transcript panel (/meeting/?session=<id>) that listens to the mic and/or a
   shared call tab; every message sent in the chat carries the new transcript lines to Claude. Meta `meeting`. Started from the
   chat's settings sheet (Ben, 2026-11-18: no button in the message box). Layout (meetLayout()): a side pane right of the chat when
   the chat is at least MEET_WIDE px wide, else a one-line strip above the composer that grows to a taller panel; the panel's grow
   button swaps side ↔ strip on a wide chat (kept per browser, `meeting-layout`) and strip ↔ tall otherwise. Only CSS moves it:
   the iframe stays where it is, so a running microphone or call share is never reloaded. */
const MEET_WIDE = 820;
let meetTall = false; // the phone's taller panel; reset when no meeting is left
const MEET_HID = new Set(); // chats whose transcript he hid (the panel keeps listening)
let meetSt = null; // the open chat's status, for the header's start icon and Meeting pill
const MEET = new Map(); // chat id -> the last state its panel posted {on, talk, err, screens}
const MEET_CARDS = new Map(); // chat id -> how many watcher cards its panel shows (lib/meeting-watch.mjs)
/* Meetings keep running while other chats are open (Ben, 2026-11-18: "it should persist even if meeting is hidden or switching
   chats"): each meeting chat has its own frame in #meeting; the open chat's is shown, the others stay in the page clipped to
   nothing (`.bg`), so their mic, call audio and shared screens carry on, until that chat's meeting goes off (here, in another
   browser: the list row says so) or the page is closed. The header pill then reads "Meeting · <chat>" and opens it. */
const meetFrames = () => [...$('meeting').querySelectorAll('iframe')];
const meetFrame = (id) => meetFrames().find((f) => f.dataset.id === id);
const meetOnFor = (id) => { if (meetSt?.id === id) return Boolean(meetSt.meeting); const row = S.sessions.find((x) => x.id === id); return row ? Boolean(row.meeting) : true; };
const meetBusy = () => [...MEET.entries()].some(([id, m]) => meetFrame(id) && (m.on || m.screens));
function meetDrop(id) { const f = meetFrame(id); if (!f) return; try { f.contentWindow.meetingEnd?.(); } catch {} f.remove(); MEET.delete(id); MEET_HID.delete(id); MEET_CARDS.delete(id); }
function syncMeeting(st) {
	// the chat being left is judged by its own last status (the list may not have caught up with a meeting just started), and a
	// frame under 8 s old is never dropped on the list's word
	const was = meetSt; meetSt = st || null;
	const box = $('meeting'), id = st?.id || '', on = Boolean(st?.meeting);
	const keep = (f) => (f.dataset.id === was?.id ? Boolean(was.meeting) : Date.now() - Number(f.dataset.at) < 8000 || meetOnFor(f.dataset.id));
	for (const f of meetFrames()) if (f.dataset.id === id ? !on : !keep(f)) meetDrop(f.dataset.id);
	if (on && !meetFrame(id)) {
		const fr = h('iframe', { src: `/meeting/?session=${id}`, title: 'Meeting transcript', allow: 'microphone; display-capture; screen-wake-lock', 'data-id': id, 'data-at': String(Date.now()) });
		fr.addEventListener('load', () => meetLayout());
		box.append(fr);
	}
	for (const f of meetFrames()) f.classList.toggle('bg', f.dataset.id !== id);
	box.hidden = !meetFrames().length;
	if (box.hidden) meetTall = false;
	meetLayout();
}
// the list says another browser (or End & summarize there) switched a background meeting off
// (a frame under 8 s old is left alone: a list fetched before it started may still say off)
function meetSweep() { for (const f of meetFrames()) if (f.dataset.id !== meetSt?.id && Date.now() - Number(f.dataset.at) > 8000 && !meetOnFor(f.dataset.id)) meetDrop(f.dataset.id); if (!meetFrames().length) $('meeting').hidden = true; meetLayout(); }
function meetLayout() {
	const box = $('meeting'), chat = $('chat'), id = meetSt?.id || '', cur = id ? meetFrame(id) : null, on = Boolean(cur), hid = on && MEET_HID.has(id);
	const wide = chat.clientWidth >= MEET_WIDE, side = on && wide && localStorage.getItem('meeting-layout') !== 'strip';
	const mode = side ? 'side' : wide || !meetTall ? 'strip' : 'tall';
	chat.classList.toggle('meet-side', side && !hid);
	// hidden (Ben, 2026-11-18: "give the transcript an ability to hide it"): clipped to nothing, not display:none, so the frame and
	// its microphone keep running; the header's Meeting pill brings it back. With only background meetings the box is clipped too.
	box.dataset.layout = on ? (hid ? 'hidden' : mode) : meetFrames().length ? 'hidden' : '';
	box.inert = !on || hid; // no Tab stops or screen reader in a hidden panel
	// the pill: away (a meeting runs in another chat: opens it) or this chat's hide/show; none without a meeting (#meetstart then)
	const away = on ? null : meetFrames().sort((a, b) => Number(Boolean(MEET.get(b.dataset.id)?.on)) - Number(Boolean(MEET.get(a.dataset.id)?.on)))[0] || null;
	const pill = $('meetpill'), st8 = MEET.get(on ? id : away?.dataset.id || '') || {};
	// the pill only while a meeting runs (here or in another chat); with none, the chat's sheet starts one (its top bar icon is hidden since 2026-12-04) (Ben, 2026-11-18:
	// "the meeting pill should only be shown if a meeting is active. the button should show icon")
	pill.hidden = !on && !away;
	$('meetstart').hidden = on || Boolean(away) || !meetSt; pill.classList.toggle('away', Boolean(away)); pill.classList.toggle('off', hid);
	pill.dataset.go = away?.dataset.id || '';
	// a meeting in another chat wears that chat's colour (its identicon's, as its own header does when open), so it reads as that chat
	// (Ben, 2026-12-16: "meeting pill when other chats focused should be the color of the meeting chat"); app.css .meetpill.away
	if (away) pill.style.setProperty('--mc', identColor(away.dataset.id)); else pill.style.removeProperty('--mc');
	pill.setAttribute('aria-pressed', String(on && !hid));
	const awayTitle = away ? (S.sessions.find((x) => x.id === away.dataset.id)?.title || 'another chat') : '';
	pill.querySelector('.ml').textContent = away ? `Meeting · ${awayTitle}` : 'Meeting';
	pill.title = away ? `A meeting is running in "${awayTitle}"${st8.on ? ' and listening' : ''}: open it` : hid ? 'Show the meeting transcript' : 'Hide the transcript (it keeps listening)';
	pill.classList.toggle('rec', Boolean(st8.on || st8.screens)); pill.classList.toggle('talk', Boolean(st8.talk)); pill.classList.toggle('err', Boolean(st8.err));
	if (st8.err && (hid || away)) pill.title = `Meeting: ${String(st8.err).slice(0, 200)} (tap to ${away ? 'open' : 'show'})`;
	// the watcher's cards: the open panel's strip grows for up to two (its frame's data-cards); hidden or away, a count on the pill
	const nc = MEET_CARDS.get(on ? id : away?.dataset.id || '') || 0;
	pill.classList.toggle('cards', nc > 0 && (hid || Boolean(away))); pill.dataset.n = nc ? String(nc) : '';
	if (nc && (hid || away)) pill.title += ` · ${nc} card${nc === 1 ? '' : 's'} from the watcher`;
	try { cur?.contentWindow.meetingLayout?.(mode, wide); } catch {}
}
// a card's Ask (send) or ✎ (into the message box). Only the open chat's panel can be tapped (background frames are clipped).
function meetAsk(text, send) {
	text = String(text || '').trim().slice(0, 4000);
	if (!text || !S.current) return;
	if (send) { app.stuck = true; sendText(text); return; }
	const cur = $input.value.trim();
	$input.value = cur ? `${cur}\n${text}` : text;
	grow(); paintComposer(); saveDraft();
	$input.focus(); $input.setSelectionRange($input.value.length, $input.value.length);
}
function meetSize() {
	if ($('chat').clientWidth >= MEET_WIDE) { localStorage.setItem('meeting-layout', $('chat').classList.contains('meet-side') ? 'strip' : 'side'); }
	else meetTall = !meetTall;
	meetLayout();
}
new ResizeObserver(() => { if (!$('meeting').hidden) meetLayout(); }).observe($('chat'));
async function toggleMeeting() {
	const st = S.status; if (!st) return toast('Open a chat first.');
	const on = !st.meeting;
	try { await api('PATCH', `/api/sessions/${st.id}`, { meeting: on }); } catch (e) { return fail(e); }
	if (S.status?.id === st.id) { S.status.meeting = on; syncMeeting(S.status); }
}
async function toggleConvo() {
	const st = S.status; if (!st) return toast('Open a chat first.');
	if (NATIVE) return nativeToggle(st);
	const on = !wantOn(st); S.convoTap = on ? Date.now() : 0;
	const req = api('PATCH', `/api/sessions/${st.id}`, { convo: on }), mine = want = { id: st.id, on };
	saving = req.then(() => true, () => false);
	syncConvo(st); // drawn now (button, header mark, bar or stand-in), not after the round trip; the sidebar row follows the server as before
	try { await req; } catch (e) {
		if (want === mine) { want = null; S.convoTap = 0; if (S.status?.id === st.id) syncConvo(S.status); paintSessions(); } // back as it was (a row painted meanwhile showed the mark)
		return fail(e);
	}
	if (S.status?.id === st.id) S.status.convo = on;
	if (want === mine) want = null; // a later tap's switch stays drawn until the server has that one too
	if (S.status?.id === st.id) syncConvo(S.status);
}
// A spoken "switch to ..." (voice.js, after the confirmation has been spoken): conversation mode follows him. The target gets convo on
// BEFORE we navigate, the chat he left gets it off after. Since 2026-12-08 the listening bar is re-pointed rather than rebuilt (carry()
// above, S.convoSpoken marks the switch as spoken so it carries on a phone too); a bar that cannot be (not listening, an older voice page)
// is rebuilt as before, and S.convoTap lets that new bar start listening without another tap where the browser allows it.
async function voiceSwitch({ id, from, fromConvo }) {
	if (id === S.current) return;
	try { await api('PATCH', `/api/sessions/${id}`, { convo: true }); await loadSessions(); } catch (e) { return fail(e); }
	S.convoTap = Date.now(); S.convoSpoken = { id, at: S.convoTap }; go(`#/s/${id}`);
	if (fromConvo && from && from !== id) api('PATCH', `/api/sessions/${from}`, { convo: false }).then(loadSessions).catch(() => {});
}
/* the iPhone app (Ben, 2026-11-16: "wrap the whole mobile app so that voice can work in the background"): workspace/ios-voice
   shows this page full screen in a WKWebView and runs conversation mode on its own audio engine, which keeps listening and
   speaking with the screen locked (a framed web page cannot). Here the bar above the composer only shows what the app reports.
   Page → app: webkit.messageHandlers.build.postMessage({t: 'ready'|'convo'|'end'|'stop'|'mute'|'settings'|'prefs'|'share', ...}) ('prefs': {threshold}; 'share': {url, title}, only once the app's state says share: true).
   App → page: window.buildNative.state(NV), .open({id}) after a spoken "switch to ...". The app's conversation keeps going
   while other chats are open: the bar then names the chat it is in, and a tap on that name goes back to it. */
// the Mac app (apps/macos, 2026-12-17) and the Windows app (apps/windows, 2026-12-18) have the same bridge for push and opening chats, but
// conversation mode stays this page's own browser voice there
const MAC_APP = ['mac', 'windows'].includes(window.buildNative?.platform);
const NATIVE = MAC_APP ? null : window.webkit?.messageHandlers?.build || null;
const NV = { phase: 'off', id: '', title: '', text: '', look: 'off', canStop: false, muted: false }; // threshold: the app's mic sensitivity (newer app builds)
// microphone sensitivity, the same five steps on every device (Settings, sensPref): ios = the iPhone app's energy-threshold multiplier
// (Prefs.threshold, its slider runs 0.5-2.5), the browser's step is a key of SENS in voice/voice.js (the speech detector's threshold)
const MIC_SENS = [
	{ key: 'vhigh', name: 'Very sensitive', desc: 'Hears soft or distant speech; may also take the TV or people nearby.', ios: 0.5 },
	{ key: 'high', name: 'Sensitive', ios: 0.75 },
	{ key: 'normal', name: 'Normal', ios: 1 },
	{ key: 'low', name: 'Less sensitive', ios: 1.5 },
	{ key: 'vlow', name: 'Least sensitive', desc: 'Only clear speech close to the microphone: for a noisy room.', ios: 2.2 }];
const nativePost = (m) => { try { NATIVE?.postMessage(m); } catch {} };
/* A tap answers at once in the iPhone app too (task board, 2026-12-08: "it is still laggy in iphone"). The app used to be the only
   one drawing: it started its audio engine (holding its main thread, which also puts the web view's frames on screen) and waited for
   the server before the bar changed, and meanwhile its state named the chat it had talked in before. Now the page draws the start
   itself: `nstart` is a start it asked the app for, shown as "Starting…" (then the app's "Getting ready…") with the button on, until
   the app reports it on in that chat; the message to the app goes after the frame is painted. If the app goes back to off instead
   (or says nothing for NSTART_MS) `nfail` shows why for a while (the app's `error`, newer builds) with "tap the mic to try again".
   The ✕ while starting cancels: the app is told to end once it is on. */
const NSTART_MS = 12000, NFAIL_MS = 7000, NCANCEL_MS = 15000;
let nstart = null, nfail = null, ncancel = null, nstartTimer = 0; // ncancel: { id, seen }, a start cancelled before the app was on
function nativeStart(st) {
	nfail = null; ncancel = null; NV.error = ''; // an earlier failure's reason is not this start's
	const msg = { t: 'convo', on: true, id: st.id, title: (S.status?.id === st.id ? S.status.title : st.title) || '', at: Date.now() }; // the title as it is now: a rename keeps this bar
	nstart = { id: st.id, seen: false, msg };
	clearTimeout(nstartTimer);
	nstartTimer = setTimeout(() => { if (nstart) nativeFailed(nstart.id, 'The app did not start listening'); }, NSTART_MS);
	syncConvo(S.status);
	requestAnimationFrame(() => setTimeout(() => nativePost(msg), 0));
}
function nativeFailed(id, text) {
	nstart = null; clearTimeout(nstartTimer);
	nfail = { id, text, until: Date.now() + NFAIL_MS };
	setTimeout(() => syncConvo(S.status), NFAIL_MS + 50);
	syncConvo(S.status);
}
// what the app's latest state means for a start this page asked for
function nativeSettle() {
	if (ncancel && Date.now() - ncancel.at > NCANCEL_MS) ncancel = null; // the app never answered the cancel: stop hiding it
	if (ncancel) {
		if (NV.phase !== 'off' && NV.phase !== 'loading' && NV.id === ncancel.id) { if (!ncancel.ended) nativePost({ t: 'end' }); ncancel.ended = ncancel.seen = true; } // hidden until it is off
		else if (NV.phase !== 'off') ncancel.seen = true;
		else if (ncancel.seen) ncancel = null; // the app gave up by itself
	}
	if (!nstart) return;
	if (NV.phase !== 'off' && NV.phase !== 'loading' && NV.id === nstart.id) { nstart = null; clearTimeout(nstartTimer); return; } // on (any working phase)
	if (NV.phase !== 'off') {
		nstart.seen = true;
		if (NV.phase === 'loading') nstart.loading = true;
		// the app was busy starting another chat (it ignores a start meanwhile): now on there, ask again so it moves here. Not when it
		// was on elsewhere from the start: it moves without a loading phase, and the first message does that.
		else if (nstart.loading && !nstart.again) {
			nstart.again = true; nativePost({ ...nstart.msg, at: Date.now() });
			clearTimeout(nstartTimer); nstartTimer = setTimeout(() => { if (nstart) nativeFailed(nstart.id, 'The app did not start listening'); }, NSTART_MS);
		}
		return;
	}
	if (nstart.seen) nativeFailed(nstart.id, NV.error || 'Could not start listening');
}
function nativeBar(st) {
	nativeSettle();
	const starting = Boolean(st && nstart?.id === st.id), failing = Boolean(st && nfail?.id === st.id && Date.now() < nfail.until);
	const box = $('convo'), btn = $('convo-btn'), here = starting || Boolean(st && !ncancel && NV.phase !== 'off' && NV.id === st.id);
	btn.hidden = !st; btn.classList.toggle('on', here); btn.classList.toggle('pending', starting); btn.setAttribute('aria-pressed', String(here));
	box.querySelector('iframe')?.remove();
	// a cancelled start: what the app reports until it has ended (still getting ready, briefly on) is not shown
	const live = starting || (NV.phase !== 'off' && !ncancel);
	if (!live && !st?.convo && !failing) { box.hidden = true; box.replaceChildren(); return; }
	const elsewhere = !starting && live && st?.id !== NV.id;
	// other devices on this chat's conversation (a browser monitoring it can share its mic too): named beside the status words
	const away = convoMics(st).filter((m) => m.device !== 'iPhone app');
	if (here) nativeMute(st);
	// drawn like the browser's bar (Ben, 2026-11-18: "the mobile should look more like the desktop"): mic button (a tap mutes, struck out
	// while muted), the five-bar wave by state, the same status words ("Listening · tap to mute", "Muted · Thinking…")
	const look = starting ? 'loading' : live ? (NV.look === 'muted' ? 'listening' : NV.look || 'listening') : 'off', mute = !starting && live && Boolean(NV.muted);
	// talking in another chat: the chat's name matters more than the hint and the wave, on a phone's width
	const label = starting ? (NV.phase === 'loading' ? 'Getting ready…' : 'Starting…') : !live && failing ? `${nfail.text} · tap the mic to try again`
		: elsewhere ? nativeLabel(live, look, mute).replace(/ · tap to (un)?mute/, '').replace(/ · \d+ background jobs? running$/, '')
		: !live && away.length ? `Tap the mic to join · ${away.map(micLabel).join(', ')} listening` : nativeLabel(live, look, mute);
	const also = live && !elsewhere && away.length ? away.map(micLabel).join(', ') : '', alsoShort = also && away.map(micShort).join(', ');
	// the server's status (about once a second while Claude works) redraws this too: keep the same bar when nothing it shows changed,
	// so the wave's animation is not restarted
	const key = JSON.stringify([look, mute, label, elsewhere, elsewhere && NV.title, NV.id, !starting && live && NV.canStop, st?.id, also, starting]);
	const cur = box.querySelector(':scope > .nbar');
	if (cur && cur.dataset.key === key) { box.hidden = false; return; }
	const tap = () => (starting ? null : live ? nativePost({ t: 'mute', on: !NV.muted }) : nativeStart(st));
	const tip = live ? (mute ? 'Unmute the microphone' : 'Mute the microphone') : 'Start talking';
	box.replaceChildren(h('div', { class: `nbar ${look}${mute ? ' muted' : ''}${elsewhere ? ' away' : ''}`, 'data-key': key },
		h('button', { class: 'ntalk', type: 'button', 'aria-label': tip, title: tip, 'aria-pressed': String(mute), onclick: tap, html: mute ? NB_MICOFF : NB_MIC }),
		look === 'off' || look === 'loading' || elsewhere ? null : h('span', { class: 'nwave', 'aria-hidden': 'true' }, [1, 2, 3, 4, 5].map(() => h('i'))),
		h('button', { class: 'ntext', type: 'button', title: tip, onclick: tap },
			h('span', { class: 'nlabel' }, label), elsewhere ? h('span', { class: 'nwhere' }, ` · in ${trunc(NV.title || 'another chat', 26)}`) : null),
		also ? h('span', { class: 'nmics', title: `Also listening: ${also}. Claude's replies play on every device that is listening.` }, `+ ${alsoShort}`) : null,
		elsewhere ? h('button', { class: 'pill-btn', type: 'button', onclick: () => openById(NV.id) }, 'Open') : null,
		!starting && live && NV.canStop ? h('button', { class: 'pill-btn nstop', type: 'button', onclick: () => nativePost({ t: 'stop' }) }, 'Stop') : null,
		h('button', { class: 'icon nend', type: 'button', 'aria-label': 'End conversation mode', title: 'End conversation mode', onclick: () => (starting ? nativeCancel(st) : live ? nativePost({ t: 'end' }) : (nfail = null, nativeOff(st))) }, icon('close'))));
	box.hidden = false;
}
const NB_MIC = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 0 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a1 1 0 1 1 2 0 8 8 0 0 1-7 7.94V22a1 1 0 1 1-2 0v-2.56a8 8 0 0 1-7-7.94 1 1 0 1 1 2 0 6 6 0 0 0 12 0Z"/></svg>';
const NB_MICOFF = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M15.5 11.3V5.5a3.5 3.5 0 0 0-6.86-.98ZM18.95 14.75A7.9 7.9 0 0 0 20 11.5a1 1 0 1 0-2 0 5.9 5.9 0 0 1-.55 2.5ZM3.3 2.3a1 1 0 0 0-1.4 1.4L8.5 10.3v1.2a3.5 3.5 0 0 0 5.17 3.08l1.5 1.5A6 6 0 0 1 6 11.5a1 1 0 1 0-2 0 8 8 0 0 0 7 7.94V22a1 1 0 1 0 2 0v-2.56a7.9 7.9 0 0 0 3.6-1.42l3.7 3.7a1 1 0 0 0 1.4-1.42Z"/></svg>';
// the status words of the browser's bar (voice.js render()), from the app's state; the app's own text supplies the tool and job counts
function nativeLabel(live, look, mute) {
	if (!live) return 'Tap the mic to talk';
	// the app says when an AirPods press changed the mute (headsetAt, its clock in ms; newer app builds): said for a moment, as voice.js does
	if (NV.headsetAt && Math.abs(Date.now() - NV.headsetAt) < HS_SHOW_MS) return mute ? 'Muted by AirPods · press again to unmute' : 'Listening · AirPods press mutes';
	const t = NV.text || '', jobs = (/ · \d+ background jobs? running$/.exec(t) || [''])[0];
	const words = look === 'loading' ? 'Getting ready…' : look === 'hearing' ? 'Listening…' : look === 'thinking' ? (/^Working…/.test(t) ? t : 'Thinking…')
		: look === 'speaking' ? (mute ? 'Speaking…' : t || 'Speaking…') : null;
	const label = mute ? (words && look !== 'loading' ? 'Muted · ' + words : 'Muted · tap to unmute' + jobs) : words || 'Listening · tap to mute' + jobs;
	// where the app is playing and listening (its output route: "AirPods", "Speaker", "Car"...), after the first part of the label (Ben,
	// 2026-12-05: AirPods left in their case made the app silent and deaf without any sign of it). Apps without `route` send none.
	const r = String(NV.route || '').slice(0, 24);
	return r ? label.replace(/^(.+?)( · |$)/, (_, a, b) => `${a} · ${r}${b}`) : label; // a function: a "$&" in a device name stays literal (review)
}
// the app's mute, for the other devices' lists: the server cannot see it (the app's audio engine just keeps its stream open), this
// page can (NV.muted). Sent when it differs from what the server lists for the app, at most every 3 s.
let nativeMuteAt = 0;
const HS_SHOW_MS = 2500;
function nativeMute(st) {
	const mine = convoMics(st).filter((m) => m.device === 'iPhone app');
	if (!mine.length || mine.every((m) => m.muted === Boolean(NV.muted)) || Date.now() - nativeMuteAt < 3000) return;
	nativeMuteAt = Date.now();
	api('POST', '/api/mics', { session: st.id, kind: 'convo', app: true, muted: Boolean(NV.muted) }).catch(() => {});
}
async function nativeOff(st) {
	try { await api('PATCH', `/api/sessions/${st.id}`, { convo: false }); } catch (e) { return fail(e); }
	if (S.status?.id === st.id) S.status.convo = false;
	syncConvo(S.status);
}
// the conversation button / ⌃J: on in this chat (the app moves an ongoing conversation here), or end it; the app PATCHes `convo` itself
function nativeToggle(st) {
	if (nstart?.id === st.id) return nativeCancel(st);
	if (ncancel?.id === st.id) return nativeStart(st); // cancelled while the app was still getting ready: start again
	if (NV.phase !== 'off' && NV.id === st.id) return nativePost({ t: 'end' });
	nativeStart(st);
}
function nativeCancel(st) { nstart = null; clearTimeout(nstartTimer); ncancel = { id: st.id, seen: NV.phase !== 'off', at: Date.now() }; nativePost({ t: 'end' }); syncConvo(S.status); paintSessions(); } // the row's mark too
if (NATIVE) {
	document.documentElement.classList.add('native');
	window.buildNative = {
		...window.buildNative, // what the app's own shim set first (the Android app: platform 'android', js/notices.js)
		state(o) { if (o?.share === true) this.share = true; /* the app has its own share sheet (js/share-sheet.js shareOut) */ const was = NV.phase !== 'off' ? NV.id : '', hs = NV.headsetAt; Object.assign(NV, o || {}); if (NV.headsetAt !== hs) setTimeout(() => syncConvo(S.status), HS_SHOW_MS + 100); syncConvo(S.status); if ((NV.phase !== 'off' ? NV.id : '') !== was) paintSessions(); },
		open({ id } = {}) { if (/^[0-9a-f-]{36}$/i.test(id || '') && id !== S.current) { loadSessions(); openById(id); } },
		command(ev = {}) { if (ev && ev.action !== 'open') voiceActs(ev); }, // the app's voice stream: show / search / chip (mute is the app's own)
	};
	nativePost({ t: 'ready' });
} else if (MAC_APP) window.buildNative = { ...window.buildNative, open({ id } = {}) { if (/^[0-9a-f-]{36}$/i.test(id || '') && id !== S.current) { loadSessions(); openById(id); } } }; // a notification or the desktop app's menu-bar / tray list opens a chat
$('convo-btn').addEventListener('click', toggleConvo);
// starting by keyboard: the start icon hides itself, so focus moves on to the pill that replaces it
$('meetstart').addEventListener('click', async () => { const kb = document.activeElement === $('meetstart'); await toggleMeeting(); if (kb && !$('meetpill').hidden) $('meetpill').focus(); });
$('meetpill').addEventListener('click', () => {
	const pill = $('meetpill');
	if (pill.dataset.go) return go(`#/s/${pill.dataset.go}`);
	const id = meetSt?.id; if (!id) return;
	if (MEET_HID.has(id)) MEET_HID.delete(id); else MEET_HID.add(id);
	meetLayout();
});
addEventListener('message', (e) => {
	if (e.origin !== location.origin) return;
	const f = meetFrames().find((x) => x.contentWindow === e.source); if (!f) return;
	const fid = f.dataset.id, mine = fid === meetSt?.id, t = e.data?.t;
	if (t === 'meeting-size' && mine) meetSize();
	else if (t === 'meeting-hide' && mine) { MEET_HID.add(fid); meetLayout(); }
	else if (t === 'meeting-state') { MEET.set(fid, { on: Boolean(e.data.on), talk: Boolean(e.data.talk), err: e.data.err ? String(e.data.err) : '', screens: Number(e.data.screens) || 0 }); meetLayout(); }
	else if (t === 'meeting-cards') { const n = Math.max(0, Number(e.data.n) || 0); MEET_CARDS.set(fid, n); if (n) f.dataset.cards = String(Math.min(n, 2)); else delete f.dataset.cards; meetLayout(); }
	else if (t === 'meeting-open-file' && mine && typeof e.data.path === 'string' && e.data.path.length <= 1000 && /\/meetings\/.*\/(minutes|transcript)\.md$/.test(e.data.path) && !e.data.path.includes('..')) openViewer(e.data.path); // the panel's Open file: only this chat's own panel, only a meeting's minutes.md / transcript.md
	else if (t === 'meeting-open-source' && mine && Number.isInteger(e.data.card)) api('GET', `/api/meeting/${fid}/card/${e.data.card}/source`).then((r) => r?.path && openViewer(r.path), () => {}); // an insight's source: the server resolves the card to a file it checked; the page never takes a path from the panel
	else if (t === 'meeting-ask' && mine) meetAsk(e.data.text, Boolean(e.data.send));
	else if (t === 'meeting-off') { if (mine && S.status?.meeting) toggleMeeting(); else if (!mine) { meetDrop(fid); meetLayout(); api('PATCH', `/api/sessions/${fid}`, { meeting: false }).then(loadSessions, fail); } }
});
// closing or reloading the page ends any meeting it is capturing: the browser asks first
addEventListener('beforeunload', (e) => { if (meetBusy()) { e.preventDefault(); e.returnValue = ''; } });
// A swipe down on the conversation bar while the keyboard is up puts the keyboard away and does nothing else; with the keyboard
// down the same swipe ends conversation mode (Ben, 2026-11-28, task board: "swiping down on the listening bar no longer reliably
// closes the keyboard ... make sure it doesn't clash with the swipe-to-stop-conversation gesture"). The keyboard swipe was only
// ever on #composer, and the bar sits right above it, so a stroke that started a few px too high ended the conversation instead.
// One stroke, one action: a swipe that closed the keyboard never also ends the mode.
// "Keyboard up" = a field that types text has focus (not a checkbox, range, select or button: those show no keyboard).
const TEXTY = 'textarea, [contenteditable=""], [contenteditable="true"], input:not([type]), input[type=text], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=password], input[type=number]';
const typing = () => { const a = document.activeElement; return a && a !== document.body && a.matches?.(TEXTY) && !a.disabled && !a.readOnly ? a : null; };
// the embedded voice bar reports a swipe down on itself: keyboard away if it is up, else conversation mode off (same-origin frame only).
// The frame also reports where the finger landed ('convo-swipe-start'), and the keyboard is judged at that moment, like the iPhone
// app's bar: should iOS move focus into the frame on touch (and so drop the keyboard itself), the stroke still counts as the keyboard's.
let frameKb = { el: null, t: 0 };
addEventListener('message', (e) => {
	const t = e.data?.t; if (e.origin !== location.origin || (t !== 'convo-swipe-down' && t !== 'convo-swipe-start') || e.source !== $('convo').querySelector('iframe')?.contentWindow) return;
	if (t === 'convo-swipe-start') { frameKb = { el: typing(), t: Date.now() }; return; }
	const was = Date.now() - frameKb.t < 3000 ? frameKb.el : null; frameKb = { el: null, t: 0 };
	const kb = typing() || was; if (kb) { if (document.activeElement === kb) kb.blur(); return; }
	if (S.status?.convo) toggleConvo();
});
// iPhone app: the page draws the bar itself (nativeBar(), no frame), so a swipe down on it ends conversation mode like its ✕
// (Ben, 2026-11-18). The bar follows the finger; past 36 px down on release it ends, otherwise it slides back. Moves are taken
// on the touched element and the bar looked up afresh each time: a status or app-state push redraws it mid-stroke.
// With the keyboard up (a text field focused when the finger lands) the stroke is the keyboard's instead: the bar stays put and
// 28 px down, mostly vertical, blurs the field like the message box's own swipe; it never ends the mode (typing() above).
(() => {
	let y0 = null, x0 = 0, d = 0, swallow = 0, later = 0, kb = null;
	const bar = () => document.querySelector('#convo .nbar');
	const pose = () => { const b = bar(); if (!b) return; b.style.transition = 'none'; b.style.transform = d ? `translateY(${d}px)` : ''; b.style.opacity = d ? String(1 - d / 90) : ''; };
	const back = () => { d = 0; const b = bar(); if (!b) return; b.style.transition = 'transform .18s, opacity .18s'; b.style.transform = ''; b.style.opacity = ''; };
	new MutationObserver(() => { if (y0 != null) pose(); }).observe($('convo'), { childList: true });
	const move = (e) => {
		if (y0 == null) return; const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
		if (kb) { if (dy > 28 && dy > dx * 1.5) { y0 = null; swallow = Date.now() + 500; kb.blur(); kb = null; } else if (dy < -12 || dx > 40) { y0 = null; kb = null; } return; }
		if (dy < -12 || (dx > 30 && dx > dy)) { y0 = null; back(); return; }
		d = Math.max(0, Math.min(dy, 60)); pose();
	};
	const end = async (e) => {
		if (y0 == null) return; const t = e.changedTouches[0], dy = t.clientY - y0, dx = Math.abs(t.clientX - x0); y0 = null;
		if (kb) { kb = null; return; } // a keyboard stroke that never got far enough: nothing to undo, nothing ends
		if (!(dy > 36 && dy > dx * 1.5)) return back();
		swallow = Date.now() + 500; const st = S.status;
		if (st && nstart?.id === st.id) { nativeCancel(st); back(); } // still starting: cancel it (the app ignores an end until it is on)
		else if (NV.phase !== 'off') { nativePost({ t: 'end' }); later = setTimeout(back, 1500); } // the app's state push redraws it; if none comes, put it back
		else if (st?.convo) { await nativeOff(st); back(); } else back();
	};
	const cancel = () => { kb = null; if (y0 != null) { y0 = null; back(); } };
	// a touch's events keep going to the element it started on, even once a redraw has detached it (then they bubble nowhere),
	// so the rest of the stroke is listened for on that element itself
	document.addEventListener('touchstart', (e) => {
		if (y0 != null) back(); // a second finger: give the stroke up and put the bar back
		y0 = null; d = 0; kb = null;
		if (!NATIVE || e.touches.length !== 1 || !e.target.closest?.('#convo .nbar')) return;
		clearTimeout(later); y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; kb = typing();
		const el = e.target, off = () => { el.removeEventListener('touchmove', move); el.removeEventListener('touchend', fin); el.removeEventListener('touchcancel', can); };
		const fin = (ev) => { off(); end(ev); }, can = () => { off(); cancel(); };
		el.addEventListener('touchmove', move, { passive: true }); el.addEventListener('touchend', fin, { passive: true }); el.addEventListener('touchcancel', can, { passive: true });
	}, { passive: true });
	$('convo').addEventListener('click', (e) => { if (Date.now() < swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
})();
addEventListener('message', (e) => { if (e.origin === location.origin && e.data?.t === 'voice-read-stop' && e.source === $('convo').querySelector('iframe')?.contentWindow) readStop(); });
addEventListener('message', (e) => { const d = e.data; if (e.origin === location.origin && d?.t === 'voice-command' && d.action === 'open' && /^[0-9a-f-]{36}$/i.test(d.id || '') && e.source === $('convo').querySelector('iframe')?.contentWindow && wantOn(S.status)) voiceSwitch(d); });
// stage 2 (2026-12-08): screen actions and the correction chip from the bar's frame or the iPhone app (js/voice-actions.js, loaded on first use)
const voiceActs = (ev) => import('/js/voice-actions.js').then((m) => (ev.t === 'voice-chip' || ev.action === 'chip' ? m.chip(ev, { S, following: () => Boolean(S.status?.convo || NV.phase !== 'off') }) : m.pageAction(ev, { go, S })), () => {});
addEventListener('message', (e) => { const d = e.data; if (e.origin === location.origin && (d?.t === 'voice-chip' || (d?.t === 'voice-command' && d.action !== 'open')) && e.source === $('convo').querySelector('iframe')?.contentWindow) voiceActs(d); });

// sounds for the open chat outside conversation mode (js/chat-sounds.js), only when its switch is on: fetched now, nothing otherwise
try { if (localStorage.chatSounds === '1') import('/js/chat-sounds.js').then((m) => m.initChatSounds({ NV, status: S.status }), () => {}); } catch {}
return { convoOn, convoMark, syncConvo, syncMeeting, meetSweep, meetDrop, meetBusy, toggleConvo, toggleMeeting, NATIVE, NV, MIC_SENS, nativePost };
}
