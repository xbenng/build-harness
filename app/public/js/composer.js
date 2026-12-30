// The message box (Ben's phone-first composer): growing box, send/submit, /rename, /clear and /model, the Enter-pushes-the-queue chip,
// drafts shared between browsers (prefs), the slash list, attachments (file input, paste, drop), the Esc Esc rewind picker and a
// message's action list. Moved verbatim out of app.js (roadmap stage 5, 2026-11-27) like settings.js: pure helpers come from core.js,
// the app-level pieces are handed in by app.js (ctx). `R`, `stuck` and `ACCENT` are `let`s that app.js reassigns, so they are read and
// written through `app` (accessors defined in app.js), never copied. The keyboard map stays in app.js and calls in through what this returns.
import { h, $, api, trunc, toast, fail, lsGet, lsSet, smooth, fitHeight, hooks } from '/js/core.js'; import { kl, composing } from '/js/keys.js';
import { Trail } from '/js/gesture.js';
import { initStash } from '/js/stash.js';
import { icon, setIcon } from '/js/icons.js';
import { startUpload, cancelUpload, uploading, progressText, pct, fmtBytes } from '/js/upload.js';
export function initComposer(ctx) {
const { app, S, $log, $input, $send, TAB, settingsSheet, loadSessions, go, checkVersion, peerFrom, closeSheet, loadAllOlder, isPinned, togglePinned, msgLabel, setAcctColors, setHideScratch, setShowJobs, setPinnedProjects, setAccent, noteSent, cardDraftIn, md, describe, WA, sidesChanged } = ctx;
// /btw side chats (js/btw.js): loaded the first time /btw is used or a chat with a side chat card opens, so the page boots without it; a failed load tries again next time
let BTWP = null; const btwMod = () => (BTWP ||= import('/js/btw.js').then((m) => m.initBtw({ S, md, sendText, describe, WA, go, sidesChanged }), (e) => { BTWP = null; throw e; }));
const btwAsk = (q, id, settle) => btwMod().then((b) => b.btwAsk(q, id, settle), (e) => { toast('Could not load side chats: ' + (e.message || e)); return false; });
const btwOpen = (side) => btwMod().then((b) => b.btwOpen(side), (e) => toast('Could not load side chats: ' + (e.message || e))); // a Side chats row in the files pane (js/chat-sheets.js)
const btwShade = (show) => btwMod().then((b) => b.btwShade(show), (e) => toast('Could not load side chats: ' + (e.message || e))); // ⌥⇧B and the files pane's Show / Hide (js/btw.js): the side chat shade
const btwFollow = () => { if (BTWP || (S.current && (lsGet('btw-open') || '').includes(S.current))) btwMod().then((b) => b.btwFollow(), () => {}); }; // session.js on a chat switch: a chat whose card was showing (btw.js OPEN_KEY) loads it
/* Esc Esc (Ben, 2026-11-16, like the CLI): an inline picker above the message box, oldest message first, the
   newest selected. The selected message is highlighted in the chat. Enter shows that message's options in the same
   place (rewind, rewind and restore files, fork); Esc or ← goes back a step, Esc again closes. */
function rewindPicker() {
	if (S.older && !S.rwLoaded) { // covers the whole chat: load the rest first, then open with what loaded (if he is still here with nothing else open or typed)
		if (S.rwPending) return; S.rwPending = true; const id = S.current; toast('Loading the earlier messages…');
		loadAllOlder().finally(() => { S.rwPending = false; if (S.current !== id || !$('sheet').hidden || !$('slash').hidden || $input.value.trim()) return; S.rwLoaded = true; try { rewindPicker(); } finally { S.rwLoaded = false; } });
		return;
	}
	const userEls = [...$log.querySelectorAll('.user')];
	const msgs = app.R.users.map((u, i) => ({ ...u, el: userEls[i] })).filter((u) => u.uuid && !u.command);
	if (!msgs.length) return toast('Nothing to rewind to yet.');
	S.rw = { msgs, sel: msgs.length - 1, acts: null, asel: 0 };
	paintRewind();
}
function rwMark(el) { for (const x of $log.querySelectorAll('.user.rw-target')) x.classList.remove('rw-target'); if (el) { el.classList.add('rw-target'); el.scrollIntoView({ block: 'center', behavior: smooth() }); } }
function paintRewind() {
	const rw = S.rw, box = $('slash'); if (!rw) return;
	const label = (u) => u.text.replace(/\s+/g, ' ') || [u.images ? `${u.images} image(s)` : null, u.files ? `${u.files} file(s)` : null].filter(Boolean).join(', ') || '(empty)';
	const n = rw.msgs.length;
	if (!rw.acts) {
		box.replaceChildren(h('div', { class: 'rwhead' }, 'Rewind to a message', h('small', null, '↑↓ choose · Enter options · Esc cancel')),
			...rw.msgs.map((u, i) => h('button', { type: 'button', class: 'rwitem' + (i === rw.sel ? ' on' : ''), onclick: () => { rw.sel = i; rwOpen(); } },
				h('span', { class: 'rwt' }, label(u)), h('small', null, i === n - 1 ? 'latest' : `${n - 1 - i} back`))));
		rwMark(rw.msgs[rw.sel].el);
	} else {
		const u = rw.msgs[rw.sel];
		box.replaceChildren(h('button', { type: 'button', class: 'rwhead back', onclick: () => { rw.acts = null; paintRewind(); } }, '‹ ', h('span', { class: 'rwt' }, label(u)), h('small', null, 'Esc back')),
			...rw.acts.map((a, i) => h('button', { type: 'button', class: 'rwitem' + (i === rw.asel ? ' on' : ''), onclick: () => { hideSlash(); a.run(); } }, h('b', null, a.label), a.desc ? h('small', { class: 'rwd' }, a.desc) : null)));
	}
	box.hidden = false;
	box.querySelector('.rwitem.on')?.scrollIntoView({ block: 'nearest' });
}
function rwOpen() { const rw = S.rw, u = rw.msgs[rw.sel]; rw.acts = messageActions(u.uuid, u.text, { first: u.first }); rw.asel = 0; paintRewind(); }
// keys go to the picker first while it is open (capture phase), so the arrows do not move the caret
addEventListener('keydown', (e) => {
	const rw = S.rw; if (!rw || composing(e)) return;
	const list = rw.acts || rw.msgs, key = rw.acts ? 'asel' : 'sel';
	if (e.key === 'ArrowUp' || e.key === 'ArrowDown') rw[key] = Math.min(list.length - 1, Math.max(0, rw[key] + (e.key === 'ArrowDown' ? 1 : -1)));
	else if (e.key === 'Enter') { if (rw.acts) { const a = rw.acts[rw.asel]; hideSlash(); a.run(); } else rwOpen(); e.preventDefault(); e.stopImmediatePropagation(); return; }
	else if (e.key === 'Escape' || (e.key === 'ArrowLeft' && rw.acts)) { if (rw.acts) rw.acts = null; else { hideSlash(); S.lastEsc = 0; } }
	else return; // other keys: the picker stays, typing goes on
	e.preventDefault(); e.stopImmediatePropagation();
	if (S.rw) paintRewind();
}, true);

function messageActions(userUuid, text, { first, command } = {}) {
	const act = async (path, body, done) => { try { const r = await api('POST', `/api/sessions/${S.current}/${path}`, body); closeSheet(); hideSlash(); done(r); } catch (e) { fail(e); } };
	const refill = (r) => { $input.value = r.text || text; paintComposer(); grow(); $input.focus(); };
	// Sean, 2026-09-30: the first message can be rewound to as well (he often wants to edit it right after sending).
	// The session starts over under the same id; the server shelves the old transcript.
	const rewound = (r) => (r.fresh ? 'Starting over. Edit and send.' : 'Rewound. Edit and send.');
	const copy = { label: 'Copy', desc: null, run: () => { navigator.clipboard?.writeText(text); closeSheet(); hideSlash(); toast('Copied'); } };
	if (!userUuid || command) return [copy];
	const pinned = isPinned('msg', userUuid);
	const pin = { label: pinned ? 'Unpin message' : 'Pin message', desc: pinned ? null : kl('Keeps it in the Pinned list at the top of this chat’s files pane (⌃E), one tap from here.'), run: () => { closeSheet(); hideSlash(); togglePinned('msg', userUuid, { label: msgLabel(peerFrom(text)?.text || text), who: 'user' }); } }; // commands are not stored as messages
	return [
		{ label: 'Rewind to here', desc: 'Opens a new branch that stops just before this message and puts the text back in the box to edit. This chat keeps everything, and you can switch between the branches. Files stay as they are.', run: () => act('rewind', { userUuid }, async (r) => { await loadSessions(); go(`#/s/${r.id}`); setTimeout(() => refill(r), 300); toast('New branch. Edit and send.'); }) },
		{ label: 'Rewind and restore files', desc: 'Same, and also puts files back the way they were at this message.', run: () => act('rewind', { userUuid, files: true }, async (r) => { await loadSessions(); go(`#/s/${r.id}`); setTimeout(() => refill(r), 300); toast(r.fileResult?.canRewind === false ? `New branch. Files could not be restored: ${r.fileResult.error || 'no checkpoint'}` : 'New branch, files restored.'); }) },
		{ label: 'Rewind in place', desc: first ? 'Starts this chat over: drops this message and everything after it.' : 'Drops this message and everything after it from this chat, no branch. The old messages stay only in the transcript file.', run: () => act('rewind', { userUuid, branch: false }, (r) => { refill(r); toast(rewound(r)); }) },
		first ? null : { label: 'Fork from here', desc: 'Same new branch as Rewind, but the text is not the point: a copy of the chat up to this message. This chat stays untouched.', run: () => act('fork', { userUuid }, async (r) => { await loadSessions(); go(`#/s/${r.id}`); setTimeout(() => refill(r), 300); }) },
		pin, copy,
	].filter(Boolean);
}
/* ---------- composer ---------- */
function grow() { fitHeight($input, $('composer'), innerHeight * 0.38); $input.style.overflowY = $input.scrollHeight > $input.clientHeight + 2 ? 'auto' : ''; $input.parentElement.classList.toggle('multi', $input.scrollHeight > 52); } // fitHeight holds #composer's height while it measures, so typing never moves the transcript (core.js, 2026-12-17). Scrolls only past the cap (JS 38% or CSS 38vh, whichever is lower; the 2 px slack absorbs a rounded scrollHeight: Safari drew both scrollbars on an empty box, 2026-12-07). .multi: more than one line, so the buttons sit at the bottom; one line, they are centred on it
const hasContent = () => Boolean($input.value.trim() || S.files.length);
function paintComposer() {
	const busy = S.status && (S.status.state === 'running' || S.status.state === 'requires_action');
	const content = hasContent();
	// (Sean's second button while Claude works, "Queue" for after the turn, is gone: Ben, 2026-11-18, "remove the queue in the chat box. this is redundant")
	const mode = busy && !content ? 'stop' : 'send'; // the icon is an SVG now: tests read data-mode
	if ($send.dataset.mode !== mode) { $send.dataset.mode = mode; setIcon($send, mode === 'stop' ? 'stop' : 'up'); }
	const wait = S.sendWhenUp?.at === S.current && uploading(S.files); $send.classList.toggle('wait', wait); // Send pressed while files go up (js/upload.js)
	$send.setAttribute('aria-label', wait ? 'Sends when the uploads finish' : busy && !content ? 'Stop' : busy ? 'Send now' : 'Send');
	$send.disabled = !S.current || (!busy && !content);
	$input.disabled = !S.current; $('attach').disabled = !S.current; $('mchip').hidden = !S.current;
	$input.placeholder = busy ? 'Add a message' : '';
}
/* One send (#114): to `chat` (the open one unless said), with an id the server uses to answer a repeat with the first result
   (lib/send-once.mjs) and a time limit (30 s, plus 1 s per 100 KB of attachments), so a hung request fails instead of holding
   the box. onFail(e) instead of the plain toast. */
const SEND_MS = 30_000;
const newCid = () => (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '');
async function sendText(text, when = 'now', attached = [], { chat = S.current, cid = newCid(), onFail = fail } = {}) {
	if (!chat) return;
	const images = attached.filter((a) => a.kind !== 'pdf').map((i) => ({ mediaType: i.mediaType, data: i.data }));
	const files = attached.filter((a) => a.kind === 'pdf').map((f) => (f.upload ? { name: f.name, mediaType: f.mediaType, upload: f.upload } : { name: f.name, mediaType: f.mediaType, data: f.data }));
	const size = [...images, ...files].reduce((n, a) => n + (a.data?.length || 0), 0);
	S.sending = (S.sending || 0) + 1;
	try { await api('POST', `/api/sessions/${chat}/messages`, { text, images, files, when, cid }, { timeout: SEND_MS + Math.round(size / 100) }); } catch (e) { onFail(e); return false; } finally { S.sending--; }
	return true;
}
// a send that failed or timed out (its text put back in the box) but reached the chat after all: its user event carries the send's id (js/transcript.js
// render), so the text it put back comes out of the box again, leaving anything typed since; the kept id goes too
hooks.sentArrived = (ev) => {
	const at = S.current; let k = null; try { k = JSON.parse(lsGet(`sendId:${at}`) || 'null'); } catch {}
	if (!at || k?.id !== ev.cid) return;
	lsSet(`sendId:${at}`, null);
	const back = putBackText.get(at); putBackText.delete(at); if (!back) return;
	if (!$input.value.startsWith(back)) return toast('That message went through after all (the text in the box was changed, so it was left there).');
	$input.value = $input.value.slice(back.length).replace(/^\n+/, ''); grow(); paintComposer(); saveDraft();
	toast('That message went through after all: it is out of the box.');
};
const putBackText = new Map(); // chat id -> the text a failed send put back in the box
// a message that did not go out goes back to the chat it was written in (#114): into the box if that chat is still open (ahead of
// anything typed since), otherwise into that chat's draft and attachments, with a toast that opens it
function putBack(at, held, e) {
	const join = (a, b) => (b.trim() ? `${a}\n\n${b}` : a);
	if (S.current === at) { const same = !$input.value.trim(); $input.value = join(held.text, $input.value); putBackText.set(at, held.text); S.files = [...held.images, ...S.files]; paintThumbs(); grow(); return fail(e.timedOut ? new Error(`${e.message} The text is back in the box${same ? ': sending it again as it is will not send it twice' : ''}.`) : e); }
	const text = join(held.text, lsGet(`draft:${at}`) || '');
	lsSet(`draft:${at}`, text); clearTimeout(draftPush.get(at)); draftPush.delete(at);
	prefPut({ draft: { id: at, text } }).then((r) => { if (r?.at && (lsGet(`draft:${at}`) || '') === text) lsSet(`draftAt:${at}`, String(r.at)); });
	if (held.images.length) S.filesBy.set(at, [...held.images, ...(S.filesBy.get(at) || [])]);
	const name = S.sessions.find((x) => x.id === at)?.title;
	const why = e.timedOut ? 'No answer in time (it may still have arrived).' : `Not sent: ${e.message || e}`;
	toast(`${why} The message is back in the draft of ${name ? `"${trunc(name, 40)}"` : 'the chat it was written in'}.`, { label: 'Open', run: () => go(`#/s/${at}`) });
}
async function submit(when) {
	const text = $input.value.trim();
	if (!hasContent()) return;
	if (/^\/(clear|reset|new)\b/.test(text)) { $input.value = ''; grow(); return newSameProject(); }
	if (text === '/model' || text === '/permissions') { $input.value = ''; grow(); paintComposer(); return settingsSheet('model'); }
	// /rename (Ben, 2026-11-18): build's own. Alone, Haiku names the chat from a summary of all of it; with words, they are the name
	const rn = /^\/rename(?:\s+([\s\S]*))?$/.exec(text);
	if (rn) { $input.value = ''; /* attachments waiting in the box stay there */ hideSlash(); grow(); paintComposer(); saveDraft(); return renameChat(S.current, rn[1]); }
	// /compact [instructions] and /compact-note (2026-12-13, lib/compaction.mjs): through build, which queues it behind a running turn (never into it)
	const cp = /^\/compact(-note)?(?:\s+([\s\S]*))?$/.exec(text);
	if (cp) { $input.value = ''; hideSlash(); grow(); paintComposer(); saveDraft(); return api('POST', `/api/sessions/${S.current}/compact`, { note: Boolean(cp[1]), extra: cp[2]?.trim() || undefined }).then((x) => toast(x.queued ? 'Compacts when this turn ends.' : 'Compacting.'), fail); }
	if (text === '/shortcuts') { $input.value = ''; hideSlash(); grow(); paintComposer(); saveDraft(); return dispatchEvent(new Event('build-shortcuts')); } // js/shortcuts.js opens its sheet
	if (text === '/restart') { $input.value = ''; hideSlash(); grow(); paintComposer(); saveDraft(); return import('/js/restart-claude.js').then((m) => m.restartClaude(S.current), fail); } // loaded on first use, not at boot
	// /btw (2026-12-04, js/btw.js): a side question in a card above the box, never sent to the chat; works mid-turn. Attachments stay
	const bw = /^\/btw(?:\s+([\s\S]*))?$/.exec(text);
	if (bw) { if (!bw[1]?.trim()) { toast('Type a question after /btw: Claude answers it beside the chat, without stopping its work.'); return; } const at = S.current; if (!(await btwAsk(bw[1].trim(), at)) || S.current !== at) return; /* one still out, the module did not load, or he moved to another chat while it loaded: the box is left alone */ $input.value = ''; hideSlash(); grow(); paintComposer(); saveDraft(); return; }
	// files still going up (issue #169): the message goes out by itself when the last one is stored; Send again stops the wait
	if (uploading(S.files)) { if (S.sendWhenUp?.at === S.current) { S.sendWhenUp = null; toast('Not sending yet. Send again when you are ready.'); } else { S.sendWhenUp = { at: S.current, when }; toast('Sends when the uploads finish.'); } return paintComposer(); }
	S.sendWhenUp = null;
	$send.disabled = true;
	const at = S.current, held = { text: $input.value, images: S.files };
	// one id per composed message, kept with it until it is answered: sending the same text again after a failure reuses it (#114)
	// (for 9 minutes, inside the server's 10: the same short text sent on purpose later is a new message, never taken for a repeat)
	let cid = null; try { const k = JSON.parse(lsGet(`sendId:${at}`) || 'null'); if (k?.text === text && typeof k.id === 'string' && Date.now() - k.at < 9 * 60_000) cid = k.id; } catch {}
	cid ||= newCid(); lsSet(`sendId:${at}`, JSON.stringify({ id: cid, text, at: Date.now() }));
	$input.value = ''; S.files = []; S.filesBy.delete(at); paintThumbs(); hideSlash(); paintComposer(); grow(); // buttons first, then the height
	app.stuck = true;
	if (await sendText(text, when, held.images, { chat: at, cid, onFail: (e) => putBack(at, held, e) })) { lsSet(`sendId:${at}`, null); noteSent?.(); } // gesture hints count sends
	saveDraft(); // sent: the draft is gone here and in every other browser (a failed send keeps the text; reloaded mid-send, the kept id stops a second copy)
	paintComposer(); grow();
	checkVersion();
}
async function renameChat(id, name) {
	name = String(name || '').replace(/\s+/g, ' ').trim();
	try {
		if (name) { await api('PATCH', `/api/sessions/${id}`, { title: name.slice(0, 120) }); toast(`Renamed: ${trunc(name, 80)}`); }
		else { toast('Naming this chat from what it is about…'); const r = await api('POST', `/api/sessions/${id}/autoname`); if (!r.superseded) toast(`Renamed: ${trunc(r.title, 80)}`); }
		loadSessions();
	} catch (e) { fail(e); }
}
// /new: the same folder, on the same machine
async function newSameProject() { try { const r = await api('POST', '/api/sessions', { cwd: S.status.cwd, account: S.status.account, ...(S.status.machine ? { machine: S.status.machine } : {}) }); await loadSessions(); go(`#/s/${r.id}`); } catch (e) { fail(e); } }
let pushing = false; // one push at a time: a quick second Enter would send the same (already gone) chip again
async function pushQueued() {
	const st = S.status, q = st?.queued?.[0]; if (!q || pushing) return;
	pushing = true;
	try { const r = await api('POST', `/api/sessions/${st.id}/push`, { id: q.id }); if (!r.sent) toast(r.reason === 'slot' ? 'Moved to the front. It goes out when a slot frees.' : r.reason === 'restart' ? 'Moved to the front. It goes out after the update restart.' : 'Moved to the front of the queue.'); }
	catch (e) { fail(e); } finally { pushing = false; }
}
/* Drafts and the accent colour are shared between browsers (Ben, 2026-11-16). localStorage stays the instant, offline copy
   (`draft:<id>`, with `draftAt:<id>` = the server time of the copy it matches); the server (GET/PUT /api/prefs) keeps the
   newest of each and the feed carries a change to the other open pages. Typing is pushed 1.2 s after the last key. An incoming
   draft replaces the open message box only when this page is not the one being typed in. */
function prefPut(b) { return fetch('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...b, tab: TAB }), keepalive: true }).then((r) => (r.ok ? r.json() : null)).catch(() => null); }
const draftPush = new Map(); // session id -> timer
function saveDraft(now = true) {
	if (now) cdFlush();
	const id = S.current; if (!id) return;
	const v = $input.value.trim() ? $input.value : '';
	if ((lsGet(`draft:${id}`) || '') === v && !draftPush.has(id)) return;
	lsSet(`draft:${id}`, v);
	clearTimeout(draftPush.get(id));
	const push = () => { draftPush.delete(id); const text = lsGet(`draft:${id}`) || ''; prefPut({ draft: { id, text } }).then((r) => { if (r?.at && (lsGet(`draft:${id}`) || '') === text) lsSet(`draftAt:${id}`, String(r.at)); }); };
	if (now) push(); else draftPush.set(id, setTimeout(push, 1200));
}
// another window of this browser changed the open chat's draft (Quick thought's ⌘Enter on Continue here writes it, then pops this chat
// out into a window that may already be open; Ben, 2026-12-16): the box takes it unless this window has unsaved typing of its own
addEventListener('storage', (e) => {
	const id = S.current; if (!id || e.key !== `draft:${id}` || draftPush.has(id)) return;
	if ($input.value !== (e.newValue || '') && $input.value === (e.oldValue || '')) loadDraft();
});
function draftIn(id, d) { // a copy from the server (boot, tab return, or another browser's change)
	if (!d || d.at <= Number(lsGet(`draftAt:${id}`) || 0) || draftPush.has(id)) return;
	const typing = id === S.current && document.hasFocus() && document.activeElement === $input && $input.value !== (lsGet(`draft:${id}`) || '');
	if (typing) return;
	lsSet(`draft:${id}`, d.text); lsSet(`draftAt:${id}`, String(d.at));
	if (id === S.current && $input.value !== d.text) loadDraft();
}
function prefsIn(ev) {
	if (ev.acctColors) setAcctColors(ev.acctColors);
	if (ev.hideScratch != null) setHideScratch(ev.hideScratch);
	if (ev.showJobs != null) setShowJobs(ev.showJobs);
	if (ev.pinnedProjects) setPinnedProjects(ev.pinnedProjects);
	if (ev.accent && ev.accent.at > Number(lsGet('accentAt') || 0)) { app.ACCENT = setAccent(ev.accent.v); lsSet('accentAt', String(ev.accent.at)); }
	if (ev.draft) draftIn(ev.draft.id, ev.draft);
	if (ev.card) cardIn(ev.card.key, ev.card);
}
async function prefsSync() {
	let P; try { const r = await fetch('/api/prefs'); if (!r.ok) return; P = await r.json(); } catch { return; }
	setAcctColors(P.acctColors || {}); setHideScratch(P.hideScratch); setShowJobs(P.showJobs === true); setPinnedProjects(P.pinnedProjects || []);
	if (P.accent) prefsIn({ accent: P.accent }); else if (app.ACCENT) prefPut({ accent: app.ACCENT }); // first run: this browser's colour becomes the shared one
	for (const [id, d] of Object.entries(P.drafts || {})) draftIn(id, d);
	// card drafts changed here that the server never confirmed (offline, or the page went before the answer) are the newest: they go up first
	const unsent = new Set(); try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('qdraft:')) unsent.add(k.slice(7)); } } catch {}
	for (const key of unsent) { const d = cdGet(key); if (d && !d.at && (d.v || P.cards?.[key])) cardDraftSet(key, d.v, true, true); else { unsent.delete(key); if (d?.at > 0 && !P.cards?.[key]) { CD.delete(key); try { localStorage.removeItem(`qdraft:${key}`); } catch {} } } } // gone from the server (aged out): gone here
	for (const [k, d] of Object.entries(P.cards || {})) if (!unsent.has(k)) cardIn(k, d);
	// drafts this browser has that the server has never seen (from before sharing, or written offline)
	try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!k.startsWith('draft:')) continue; const id = k.slice(6); if (!P.drafts?.[id] && !lsGet(`draftAt:${id}`)) prefPut({ draft: { id, text: localStorage.getItem(k) } }).then((r) => r?.at && lsSet(`draftAt:${id}`, String(r.at))); } } catch {}
}
/* Partly answered question cards (Ben, 2026-12-03; lib/card-drafts.mjs): picks, "Something else" and notes per card, until it is sent,
   declined, dismissed or settled. In memory (CD) for a chat switch, localStorage `qdraft:<chat>:<card>` = { v, at } for a reload (at: the
   server time of the copy, 0 = not on the server yet), the server's prefs for the other browsers and the iPhone app. A change is pushed
   0.8 s after the last one, at once when cleared or on leaving the chat; cards.js asks with cardDraft(key) and says what changed with
   cardDraftSet(key, v), and hears another browser's change through ctx.cardDraftIn(key, v). Secret forms never come here. */
const CD = new Map(), cdPush = new Map(), cdFly = new Set(), cdLate = new Map(); // key -> { v, at } (at -1: too big for the server, kept here only); key -> timer;
// keys being sent; key -> another browser's copy that came while ours was on its way (taken once ours is answered, if it is the newer)
function cdGet(key) { if (!CD.has(key)) { let d = null; try { d = JSON.parse(localStorage.getItem(`qdraft:${key}`) || 'null'); } catch {} if (d) CD.set(key, d); } return CD.get(key) || null; }
function cdKeep(key, d) { CD.set(key, d); try { if (d.v || !d.at) localStorage.setItem(`qdraft:${key}`, JSON.stringify(d)); else localStorage.removeItem(`qdraft:${key}`); } catch {} }
function cardDraft(key) { return cdGet(key)?.v || null; }
function cardDraftSet(key, v, now = false, force = false) {
	const d = cdGet(key);
	if (!force && (d ? JSON.stringify(d.v) === JSON.stringify(v) : !v)) return; // nothing new (a settled card with no draft pushes nothing)
	cdKeep(key, { v, at: 0 });
	clearTimeout(cdPush.get(key));
	const push = () => {
		cdPush.delete(key); const sent = JSON.stringify(cdGet(key)?.v ?? null);
		if (sent.length > 19_000) return cdKeep(key, { v, at: -1 }); // over what lib/card-drafts.mjs takes: this browser keeps it, nothing is re-sent
		cdFly.add(key); // while it is on its way, an older server copy (a prefsSync on tab return) must not put the card back
		prefPut({ card: { key, v: JSON.parse(sent) } }).then((r) => { cdFly.delete(key); const cur = cdGet(key); if (r?.at && cur && JSON.stringify(cur.v) === sent) cdKeep(key, { v: cur.v, at: r.at }); const late = cdLate.get(key); cdLate.delete(key); if (late && late.at > (r?.at || 0)) cardIn(key, late); });
	};
	if (now || !v) push(); else cdPush.set(key, setTimeout(push, 800));
}
function cdFlush() { for (const [key, t] of [...cdPush]) { clearTimeout(t); cdPush.delete(key); cardDraftSet(key, cdGet(key)?.v ?? null, true, true); } }
function cardIn(key, d) { // the server's copy (boot, tab return, another browser's change)
	const mine = cdGet(key);
	if (d && cdFly.has(key)) { if (!(cdLate.get(key)?.at >= d.at)) cdLate.set(key, d); return; }
	if (!d || cdPush.has(key) || mine?.at === -1 || (mine && d.at <= mine.at)) return; // -1: kept here only (too big), never replaced by a server copy
	cdKeep(key, { v: d.v ?? null, at: d.at });
	cardDraftIn?.(key, d.v ?? null);
}
function loadDraft() { $input.value = localStorage.getItem(`draft:${S.current}`) || ''; paintComposer(); grow(); paintSlash(); stash.paintStash(); }
addEventListener('pagehide', saveDraft);
let growRaf = 0, growW = 0; const regrow = () => { if ($input.value && !growRaf) growRaf = requestAnimationFrame(() => { growRaf = 0; grow(); }); }; addEventListener('resize', regrow); // a new width rewraps the draft and a new height moves its cap: re-measure (once a frame while a window is dragged), so it scrolls exactly when it passes the cap
// the box's own width changes without the window's: a file opening beside the chat, the split or the sidebar dragged (2026-12-21: the end of a draft was out of reach until the next key)
if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if ($input.offsetWidth !== growW) { growW = $input.offsetWidth; regrow(); } }).observe($input);
/* slash commands: the three Sean actually uses come first. Every match is listed (the box scrolls), and ↑↓ walk it
   (Ben, 2026-11-17): nothing is highlighted until an arrow is pressed, so a typed Enter still sends what was typed;
   with a row highlighted Enter (or a tap) picks it (/compact, /clear, /model run at once, as a tap did), Tab only completes the
   highlighted (or first) row into the box, Esc closes the list. */
const PINNED = ['compact', 'clear', 'model'];
function hideSlash() { $('slash').hidden = true; S.slash = null; if (S.rw) { S.rw = null; rwMark(null); } }
function pickSlash(c, run = true) { $input.value = `/${c}`; hideSlash(); if (run && (PINNED.includes(c) || c === 'rename' || c === 'restart' || c === 'shortcuts' || c === 'compact-note')) { submit('now'); document.dispatchEvent(new Event('focus-return')); } else { $input.value += ' '; $input.focus(); paintComposer(); grow(); } }
function markSlash() {
	const sl = S.slash; if (!sl) return;
	[...$('slash').children].forEach((b, i) => { b.classList.toggle('on', i === sl.sel); b.setAttribute('aria-selected', String(i === sl.sel)); });
	$('slash').children[sl.sel]?.scrollIntoView({ block: 'nearest' });
}
// the chat's commands and skills with their descriptions, asked once per chat when a / is typed (lib/commands.mjs): the chat's own stream
// names them only while its process runs, so a chat that is asleep had none. The list repaints when they arrive.
const SK = { id: null, at: 0, map: new Map() };
function skills() {
	const id = S.current; if (!id) return new Map();
	if (SK.id !== id) Object.assign(SK, { id, at: 0, map: new Map() });
	if (Date.now() - SK.at > 60_000) {
		SK.at = Date.now();
		api('GET', `/api/sessions/${id}/commands`).then((r) => { if (SK.id !== id || S.current !== id) return; SK.map = new Map((r.commands || []).map((c) => [c.name, c.desc])); if (/^\/[\w:-]*$/.test($input.value) && document.activeElement === $input) paintSlash(); }, () => { SK.at = 0; });
	}
	return SK.map;
}
// names that start with what was typed, then names with a later word that does (/memory finds productivity:memory-management)
const matching = (names, q) => { const at = (c) => { const n = c.toLowerCase(); return n.startsWith(q) ? 0 : q && n.split(/[:_-]/).some((w) => w.startsWith(q)) ? 1 : 2; }; return [0, 1].flatMap((k) => names.filter((c) => at(c) === k)); };
function paintSlash() {
	if (S.rw) return; // the Esc Esc picker has the spot
	const m = /^\/([\w:-]*)$/.exec($input.value);
	if (!m) return hideSlash();
	const sk = skills(), q = m[1].toLowerCase(), all = matching([...new Set([...PINNED, 'rename', 'restart', 'btw', 'compact-note', 'shortcuts', ...S.commands, ...sk.keys()])], q);
	if (!all.length) return hideSlash();
	const prev = S.slash?.list[S.slash.sel];
	S.slash = { list: all, sel: prev ? all.indexOf(prev) : -1 };
	const hint = { compact: 'summarize to free up context (after this turn)', 'compact-note': 'compact, keeping a note of open tasks, decisions, follows', clear: 'fresh chat, same folder', model: 'switch model', rename: 'name the chat from a summary (or type a name)', btw: 'side question: answered beside the chat, not added to it', restart: 'load new MCP servers, plugins and settings; keeps the chat', shortcuts: 'every keyboard shortcut (? also opens it)' };
	$('slash').replaceChildren(...all.map((c) => h('button', { type: 'button', class: 'slitem', role: 'option', tabindex: '-1', onmousedown: (e) => e.preventDefault(), onclick: () => pickSlash(c) }, `/${c}`, hint[c] || sk.get(c) ? h('small', null, hint[c] || sk.get(c)) : null)));
	$('slash').hidden = false; $('slash').scrollTop = 0;
	markSlash();
}
// keys for the list while it is open; returns true when it took the key
function slashKey(e) {
	const sl = S.slash;
	if (!sl || S.rw || $('slash').hidden || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
	const n = sl.list.length;
	if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (e.shiftKey) return false; sl.sel = e.key === 'ArrowDown' ? (sl.sel + 1) % n : (sl.sel <= 0 ? n - 1 : sl.sel - 1); markSlash(); }
	else if (e.key === 'PageDown' || e.key === 'PageUp') { sl.sel = Math.max(0, Math.min(n - 1, sl.sel < 0 ? 0 : sl.sel + (e.key === 'PageDown' ? 8 : -8))); markSlash(); }
	else if ((e.key === 'Home' || e.key === 'End') && sl.sel >= 0) { sl.sel = e.key === 'Home' ? 0 : n - 1; markSlash(); }
	else if (e.key === 'Tab' && !e.shiftKey) pickSlash(sl.list[Math.max(0, sl.sel)], false); // completes the text only, never runs it
	else if (e.key === 'Enter' && !e.shiftKey && sl.sel >= 0) pickSlash(sl.list[sl.sel]);
	else if (e.key === 'Escape') { hideSlash(); S.lastEsc = 0; }
	else return false;
	e.preventDefault(); e.stopImmediatePropagation();
	return true;
}
/* attachments: images are downscaled on the phone so a 4 MB screenshot goes up as ~300 KB; PDFs go up as they are
   (Sean, 2026-10-20: the + button only offered images) and reach Claude as a file on the box it opens with its Read tool */
const fileTag = (name) => { const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(name || '')?.[1] || 'file').toUpperCase(); return h('span', { class: 'fi' + (ext === 'PDF' ? ' pdf' : '') }, ext); };
const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
const b64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
const fmtSize = fmtBytes;
async function addFiles(files) {
	for (const f of files) {
		// Any file can be attached (Ben, 2026-11-16). Pictures go to Claude as pictures; everything else (kind 'pdf' in this code for
		// historical reasons: a stored file) is saved on this machine and Claude is given its path. A picture the browser cannot decode
		// (SVG, HEIC on some browsers) is sent as a file instead of being refused.
		const asFile = async () => {
			if (S.files.filter((a) => a.kind === 'pdf').length >= 8) { toast('At most 8 files per message.'); return; }
			// streamed up at once with its progress on the tile (js/upload.js, issue #169); the server says if it is over its limit
			const a = { kind: 'pdf', mediaType: isPdf(f) ? 'application/pdf' : f.type || 'application/octet-stream', name: f.name || (isPdf(f) ? 'document.pdf' : 'file'), size: f.size, file: f };
			S.files.push(a); startUpload(a, S.current, { onDone: uploaded, onFail: upFailed });
		};
		if (isPdf(f) || !/^image\/(png|jpe?g|webp|gif|heic|heif|bmp|avif)$/i.test(f.type)) { await asFile(); continue; }
		if (S.files.filter((a) => a.kind !== 'pdf').length >= 12) { toast('At most 12 images per message.'); continue; }
		try {
			const bmp = await createImageBitmap(f);
			const scale = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
			const keep = scale === 1 && f.size < 600_000 && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.type);
			let blob = f;
			if (!keep) { const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88)); }
			S.files.push({ kind: 'image', mediaType: blob.type || 'image/jpeg', data: await b64(blob), url: URL.createObjectURL(blob) });
		} catch { await asFile(); }
	}
	paintThumbs(); paintComposer();
}
// an upload finished or failed (js/upload.js): a message waiting for it goes out once nothing is left going up
function uploaded() { const w = S.sendWhenUp; if (w && w.at === S.current && !uploading(S.files)) submit(w.when); else paintComposer(); }
function upFailed(a, e) {
	for (const list of [S.files, ...S.filesBy.values()]) { const i = list.indexOf(a); if (i >= 0) list.splice(i, 1); }
	if (S.sendWhenUp) { S.sendWhenUp = null; toast(`${e.message} The message was not sent.`); } else toast(e.message);
	paintThumbs(); paintComposer();
}
// one tile per attachment ({kind: 'pdf' = any stored file | 'image', name, size, url}); the Quick thought sheet draws its files with it too.
// A file still going up shows its percent, bytes and a bar; its ✕ cancels the upload.
function thumbTiles(list, onRemove) {
	const remove = (i, a) => h('button', { type: 'button', 'aria-label': a?.state === 'up' ? `Cancel uploading ${a.name}` : 'Remove', onclick: () => { cancelUpload(a); onRemove(i); } }, icon('close', 14));
	return list.map((a, i) => {
		if (a.kind !== 'pdf') return h('div', { class: 'thumb' }, h('img', { src: a.url, alt: 'attachment' }), remove(i));
		const note = h('small', null, a.state === 'up' ? progressText(a) : fmtSize(a.size)), bar = h('span', { class: 'fbar', 'aria-hidden': 'true' }, h('i'));
		const tile = h('div', { class: 'thumb file' + (a.state === 'up' ? ' up' : ''), title: a.name, role: a.state === 'up' ? 'progressbar' : null, 'aria-label': a.state === 'up' ? `Uploading ${a.name}` : null }, fileTag(a.name), h('span', { class: 'ft' }, h('span', { class: 'fn' }, a.name), note), bar, remove(i, a));
		a.paint = () => {
			if (!tile.isConnected) return;
			tile.classList.toggle('up', a.state === 'up'); note.textContent = a.state === 'up' ? progressText(a) : fmtSize(a.size);
			bar.style.setProperty('--p', `${pct(a)}%`); if (a.state === 'up') tile.setAttribute('aria-valuenow', String(pct(a))); else { tile.removeAttribute('role'); tile.removeAttribute('aria-valuenow'); tile.removeAttribute('aria-label'); }
		};
		a.paint();
		return tile;
	});
}
function paintThumbs() {
	$('thumbs').replaceChildren(...thumbTiles(S.files, (i) => { S.files.splice(i, 1); paintThumbs(); paintComposer(); }));
}
$('attach').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
$input.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
$('chat').addEventListener('dragover', (e) => e.preventDefault());
$('chat').addEventListener('drop', (e) => { e.preventDefault(); addFiles([...(e.dataTransfer?.files || [])]); });
// A swipe down on the message bar (js/composer.js): docs/features/sidebar-and-keyboard.md "js/sidebar.js notes"
{
	const area = $('composer'), SLOP = 6, LINE = 20, REST_MS = 300, FLICK = 12, FLICK_V = 0.3; // px, px, ms, px, px/ms
	let g = null; // the stroke: { x0, y0, t0, moved, on (ours), done (closed), trail (js/gesture.js Trail: the last 100 ms) }
	const scrolled = (el) => { for (; el && el !== area; el = el.parentElement) if (el.scrollTop > 2 && el.scrollHeight > el.clientHeight + 2) return true; return false; };
	area.addEventListener('touchstart', (e) => {
		g = null;
		if (e.touches.length !== 1 || document.activeElement !== $input || scrolled(e.target)) return;
		if (e.target === $input && $input.selectionStart !== $input.selectionEnd) return;
		const t = e.touches[0]; g = { x0: t.clientX, y0: t.clientY, t0: e.timeStamp, moved: false, on: false, done: false, trail: new Trail(0, e.timeStamp) };
	}, { passive: true });
	area.addEventListener('touchmove', (e) => {
		if (!g) return;
		if (g.done) { if (e.cancelable) e.preventDefault(); return; } // closed: the rest of the stroke moves nothing either
		if (e.touches.length !== 1 || document.activeElement !== $input) { g = null; return; }
		const t = e.touches[0], dy = t.clientY - g.y0, dx = Math.abs(t.clientX - g.x0);
		if (!g.moved) { g.moved = true; g.trail.restart(Math.max(g.t0, e.timeStamp - 16)); } // a flick's time starts when the finger starts moving (a frame before its first move), not when it landed
		if (!g.on) {
			if (Math.max(Math.abs(dy), dx) < SLOP) return; // still within a tap's wobble
			if (e.timeStamp - g.t0 > REST_MS || dy < dx) { g = null; return; } // a long-press first, or not mostly down: not ours
			g.on = true;
		}
		if (e.cancelable) e.preventDefault();
		g.trail.push(dy, e.timeStamp);
		if (dy >= LINE) { g.done = true; $input.blur(); }
	}, { passive: false });
	area.addEventListener('touchend', (e) => {
		const s = g; g = null;
		if (!s?.on || s.done) return;
		const z = s.trail.last; // a flick: far enough, and still moving down over its last 100 ms, timed to the release
		if (s.trail.moved && z.v >= FLICK && s.trail.speed(e.timeStamp) >= FLICK_V && document.activeElement === $input) $input.blur();
	}, { passive: true });
	area.addEventListener('touchcancel', () => { g = null; }, { passive: true });
}
// stashed messages (⌃S / ⌃⇧S, hold ↑ on a phone): js/stash.js
const stash = initStash({ S, $input, $send, sendText, sideAsk: (q, id) => btwAsk(q, id, true), paintComposer, grow, saveDraft, paintSlash, stick: () => { app.stuck = true; }, checkVersion });
return { btwFollow, btwOpen, btwShade, cardDraft, cardDraftSet, grow, hasContent, paintComposer, sendText, submit, renameChat, newSameProject, pushQueued, prefPut, saveDraft, draftIn, loadDraft, prefsIn, prefsSync, hideSlash, pickSlash, markSlash, paintSlash, slashKey, fileTag, addFiles, paintThumbs, thumbTiles, rewindPicker, messageActions };
}
