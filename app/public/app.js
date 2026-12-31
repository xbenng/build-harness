'use strict';
import { initJobs } from '/js/jobs.js';
import { initMemory } from '/js/memory.js';
import { initMeetings } from '/js/meetings.js';
import { initBoard } from '/js/board.js';
import { initTerm } from '/js/term-host.js';
import { initDesk } from '/js/desk-host.js';
import { initViz } from '/js/viz-host.js';
import { initSettings } from '/js/settings.js';
import { initCards } from '/js/cards.js';
import { initViewer } from '/js/viewer.js';
import { initTheme } from '/js/theme.js';
import { initMarkdown, mdHooks } from '/js/markdown.js';
import { initSheets } from '/js/sheets.js';
import { initChatSheets } from '/js/chat-sheets.js';
import { initActivity } from '/js/activity.js';
import { initConvo } from '/js/convo.js';
import { initSignin } from '/js/signin.js';
import { initComposer } from '/js/composer.js';
import { initSidebar } from '/js/sidebar.js';
import { identicon, noteMark, identColor, setMarkSource, marksReady } from '/js/marks.js';
import { initTranscript } from '/js/transcript.js';
import { initScrollMemory } from '/js/scroll-memory.js';
import { initHistory } from '/js/history.js';
import { initSession } from '/js/session.js';
import { initFind } from '/js/find.js';
import { initFocus } from '/js/focus.js';
import { initShell, initRestart } from '/js/shell.js';
import { initNotices } from '/js/notices.js';
import { initViewHistory } from '/js/view-history.js';
import { initKeyHints } from '/js/keyhints.js';
import { initHints } from '/js/hints.js';
import { $, smooth, hooks, h, api, toast, lsSet, tabTitle, pageTitle, setSite, ownsSwipe, appWindows } from '/js/core.js';
import { upStroke, along, wheelStroke, leftScrollable, initCoastTap, stopCoast, dragEdge, followTouch, initSidePull, WHEEL_IDLE_MS, GAP_MS } from '/js/gesture.js';
import { paintFailover } from '/js/apicost.js'; import { paintNotFrom } from '/js/sysmsg.js'; import { initSpokenView } from '/js/spoken-view.js'; import { initImeGuard, letter, layoutChar, labels } from '/js/keys.js'; import { initShortcuts } from '/js/shortcuts.js';
hooks.locked = (...a) => showLock(...a); // api() shows the lock screen on a 401 'locked'
/* Build client. Consumes one thing per session: a replayable event log over
   SSE (see lib/chat.mjs). Everything on screen is derived from those events, so a
   phone that was locked for an hour reconnects with ?after=<seq> and simply catches up. */
window.BUILD_VERSION = document.querySelector('meta[name="build-version"]')?.content || '';
// One look (Ben, 2026-11-18: "drop the other themes flat and classic"): Obsidian + Shine, both fixed in index.html.
// Clear what the old Theme / Polish pickers left behind.
try { localStorage.removeItem('theme'); localStorage.removeItem('shine'); } catch {}
initImeGuard(); const { setFont, ACCENTS, setAccent, pickAccent, acctStyle, chatAccent, acctTag, setAcctColors } = initTheme({ st: { get ACCENT() { return ACCENT; }, set ACCENT(v) { ACCENT = v; }, get ACCENT_OVER() { return ACCENT_OVER; }, set ACCENT_OVER(v) { ACCENT_OVER = v; }, get ACOL() { return ACOL; }, set ACOL(v) { ACOL = v; }, get S() { return S; } }, prefPut: (b) => prefPut(b), identColor: (...a) => identColor(...a), paintSessions: (...a) => paintSessions(...a), setStatus: (...a) => setStatus(...a) });
let FONT = null; try { const f = JSON.parse(localStorage.getItem('font') || 'null'); if (f && /^[A-Za-z0-9 ]+$/.test(f.family) && /^\/userfonts\/[\w-]+\/font\.css$/.test(f.css)) FONT = setFont(f); } catch {}
let ACCENT_OVER = '';
let ACCENT = ''; try { ACCENT = setAccent(localStorage.getItem('accent') || ''); } catch {}
let ACOL = {}; try { ACOL = JSON.parse(localStorage.getItem('acctColors') || '{}') || {}; } catch {}
const $app = $('app'), $log = $('log'), $input = $('input'), $send = $('send');
const { escHtml, md } = initMarkdown();
/* the viewer in a tab of its own (Ben, 2026-11-16: "open in new tab"): /#/view?p=<path>, full page, no chat */
const STANDALONE = /^#\/view\?p=/.test(location.hash);
let stale = false;
/* the pop-out windows, self-update and the Face ID lock (js/shell.js): initShell runs below, after S and stuck exist */
/* ---------- state ---------- */
let NT = null; // native notifications (js/notices.js): presence, the toast stack, the chat's bell; set once the sheets and the router exist (below)
const S = { filesBy: new Map(), sessions: [], project: '', account: '', accounts: [], defaultAccount: '', current: null, status: null, projectName: '', es: null, epoch: '', seq: 0, lastBeat: 0, retry: 0, commands: [], models: [], files: [], showJobs: (() => { try { return localStorage.getItem('showJobs') === '1'; } catch { return false; } })(), jobsOpen: (() => { try { return localStorage.getItem('jobsOpen') === '1'; } catch { return false; } })(), jobOpen: new Set(), moreOpen: (() => { try { return localStorage.getItem('moreOpen') === '1'; } catch { return false; } })(), archOpen: (() => { try { return localStorage.getItem('archOpen') === '1'; } catch { return false; } })(), hideScratch: (() => { try { return localStorage.getItem('hideScratch') === '1'; } catch { return false; } })(), pinnedProjects: (() => { try { const v = JSON.parse(localStorage.getItem('pinnedProjects') || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } })() };
let R = null; // render state of the open session
// "stuck" = the reader is at the bottom and wants to stay there. It is never inferred from where the
// scroll position happens to be: layout changes (the text box growing, the keyboard, scroll anchoring)
// move that without the reader doing anything, and used to un-stick the view so a streaming reply ran
// off screen. Only an upward gesture un-sticks; only arriving at the bottom (or the ↓ button) re-sticks.
let stuck = true, held = false; let HINTS = null; // held: his finger is on the chat and has moved, so nothing follows the end under it (below) // gesture hints (js/hints.js), made once the chat views exist
const { POPOUT, APPWIN, popWindow, popOut, popNew, popTarget, checkVersion, reloadApp, WA, showLock, unlock, lockedOut, deviceName, routeWn, wnBack, wnSettings } = initShell({ app: { get stale() { return stale; }, set stale(v) { stale = v; }, get stuck() { return stuck; } }, S, $input,
	go, meetDrop: (...a) => meetDrop(...a), meetBusy: (...a) => meetBusy(...a), saveDraft: (...a) => saveDraft(...a), loadSessions, connect: (...a) => connect(...a), feed, chatShown: () => chatShown(), beforePop: (...a) => beforePop(...a), syncViewSel, closeSheet: (...a) => closeSheet(...a), keyList: (...a) => keyList(...a) });
const fine = matchMedia('(pointer: fine)').matches;
const wide = matchMedia('(min-width: 900px)'); // was further down: the viewer module is handed it here
// the sheet framework (js/sheets.js): the viewer and the cards are handed closeSheet and keyList; SH.owner and SH.gen are its state
// the cursor returns to the message box when something that had it ends (js/focus.js); chatShown is a const further down
const { restoreFocus } = initFocus({ S, $input: $('input'), fine, chatShown: () => chatShown() });
const { openSheet, closeSheet, optBtn, keyList, radioList, SH } = initSheets({ $app, fine, checkVersion, restoreFocus });
// the file viewer, files pane, pins and inline previews (js/viewer.js); R and stuck are reassigned here, so it reads them through accessors
const { beforePop, sidesChanged, fileUrl, localRef, linkFiles, inlObserver, inlineFiles, V, openViewer, closeViewer, filesShown, noteToolFile, filesSoon, mediaKind, toggleFiles, filesPull, filesSwipe, chatHasFiles, filesFollow, isPinned, togglePinned, pinsFollow, msgPinMarks, msgLabel, replyPin, viewerFollow } = initViewer({ hideSide: () => toggleSidebar(true), st: { get R() { return R; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; } }, S, $app, $log, $input, md, STANDALONE, showLock, fine, wide, paintJump: (...a) => paintJump(...a), loadAllOlder: (...a) => loadAllOlder(...a), closeSheet, keyList, go, btwOpen: (...a) => btwOpen(...a), btwShade: (...a) => btwShade(...a), popTarget });
const { noteView } = initViewHistory({ go, toast, POPOUT }); // ⌘← ⌘→ (Ctrl off a Mac) through the views this tab showed (js/view-history.js)
initKeyHints({ S, POPOUT }); // hold ⌃ 0.5 s: 1-9 over the first nine identicons, the ⌃1-9 targets (js/keyhints.js)
Object.assign(mdHooks, { fileUrl, localRef, linkFiles }); /* md() reaches the viewer through these */
mdHooks.chatTitle = (id) => S.sessions.find((x) => x.id === id)?.title || null; /* chat links in replies show the chat's title (js/markdown.js chatChip) */

/* the transcript renderer (js/transcript.js): the cards, the sign-in card, the message sheet, the composer's file tag, and seen, stop and paintSuggests
   (initSession's, below) come from inits further down, so they go in as wrappers: a plain value would be read before it exists and stop the page at
   load. identColor and identicon are imports from js/marks.js, so those two wrappers are only a habit. */
const { describe, hlLangOf, hlPre, diffEl, newR, resetRender, nearBottom, paintJump, revealLate, revealLog, END, endFrom, endTop, endMark, endReset, GEN, follow, scrollDown, GLIDE, dockOf, append, glowJump, setOpen, closeGroup, railEl, railFold, setDetail, slimEv, paintStep, startThink, thinkText, closeLive, liveText, peerFrom, noteFollows, followingBox, RD, readStop, readLast, paintWorking, render } = initTranscript({ app: { get R() { return R; }, set R(v) { R = v; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; }, get held() { return held; } }, S, $log, md, escHtml, fileUrl, inlObserver, inlineFiles, replyPin, filesShown, filesSoon, noteToolFile, mediaKind, isPinned, identColor: (...a) => identColor(...a), identicon: (...a) => identicon(...a), seen: (...a) => seen(...a), stop: (...a) => stop(...a), paintSuggests: (...a) => paintSuggests(...a),
	fileTag: (...a) => fileTag(...a), loginCard: (...a) => loginCard(...a), messageSheet: (...a) => messageSheet(...a), carrySoon: (...a) => carrySoon(...a), permAnalysis: (...a) => permAnalysis(...a), permissionCard: (...a) => permissionCard(...a), planCard: (...a) => planCard(...a), qResolved: (...a) => qResolved(...a), questionCard: (...a) => questionCard(...a), secretCard: (...a) => secretCard(...a) });

// the cards (permission, plan, question, secret) live in js/cards.js
const { permissionCard, permAnalysis, planCard, paintHeld, carrySoon, secretCard, questionCard, qres, qResolved, qReconcile, qBarSoon, qShowCard, cardDraftIn } = initCards({ st: { get R() { return R; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; }, get sheetOwner() { return SH.owner; } },
	S, $log, $input, fine, WA, md, describe, hlLangOf, hlPre, diffEl, dockOf, append, closeLive, closeGroup, scrollDown, closeSheet, jumpTo: (...a) => jumpTo(...a), cardDraft: (...a) => cardDraft(...a), cardDraftSet: (...a) => cardDraftSet(...a) });
// the sign-in cards and sheets live in js/signin.js
const { loginCard, apiKeySheet, spareSheet, signInSheet, LX } = initSignin({ app: { get sheetOwner() { return SH.owner; } }, S, $app, append, closeLive, closeGroup, openSheet, closeSheet });

/* ---------- the open chat's session (js/scroll-memory.js, js/history.js, js/session.js) ----------
   The scroll memory, the history cache with prefetch, and the stream, status, openSession, suggestions and branches. They call each other
   (connect uses spRestore and hcNote, spDig loads older stretches, openCached opens the stream), so each takes what a later init returns as a
   wrapper; what comes from inits further down (the message box, the sidebar, the conversation and activity panels, the sheets) goes in as a
   wrapper too: a plain value would be read before it exists and stop the page at load. checkVersion and lockedOut are wrappers as well,
   though initShell (above) has already run. Scroll memory comes first because the other two take SP and spRestore by value, so its
   'scroll-pos' load and its keydown/pointerdown listeners register before the history's and the session's (they do not depend on each other). */
const { SP, spAnchor, spSave, spFind, spOldest, spPlace, spRestore, spDig, fineKey } = initScrollMemory({ app: { get R() { return R; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; } }, S, $log, nearBottom, revealLog, scrollDown, paintJump, glowJump,
	convoOn: (...a) => convoOn(...a), loadOlder: (...a) => loadOlder(...a), chatShown: () => chatShown() });
const { hcNote, hcSoon, hcSave, prefetch, pfCancel, pfObserver, pfTop, openCached } = initHistory({ app: { get R() { return R; } }, S, $log, POPOUT, STANDALONE, slimEv, render, revealLog, scrollDown, spRestore,
	connect: (...a) => connect(...a) });
const { paintHome, loadOlder, loadAllOlder, connect, jumpTo, setStatus, MODES, pickedModel, paintSuggests, openSession, branchNav, seen, stop, itemLand } = initSession({
	app: { get R() { return R; }, set R(v) { R = v; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; } }, S, $app, $log, $input, fine, go, focusBox, syncPopwin, syncTabTitle, acctTag, chatAccent,
	END, GEN, GLIDE, endMark, endReset, closeGroup, closeLive, liveText, paintStep, setOpen, startThink, thinkText, newR, render, resetRender, revealLate, revealLog, scrollDown, paintJump, paintWorking, noteFollows,
	filesFollow, filesShown, filesSoon, pinsFollow, msgPinMarks, inlObserver, paintHeld, qBarSoon, qReconcile, qShowCard, qres, SP, spAnchor, spDig, spFind, spOldest, spPlace, spRestore, spSave, hcNote, hcSave, hcSoon, openCached, pfCancel, viewerFollow,
	chatShown: (...a) => chatShown(...a), checkVersion: (...a) => checkVersion(...a), lockedOut: (...a) => lockedOut(...a), hideSlash: (...a) => hideSlash(...a), btwFollow: (...a) => btwFollow(...a), loadDraft: (...a) => loadDraft(...a), saveDraft: (...a) => saveDraft(...a),
	paintComposer: (...a) => paintComposer(...a), paintThumbs: (...a) => paintThumbs(...a), markChanged: (...a) => markChanged(...a), paintSessions: (...a) => paintSessions(...a), paintTasks: (...a) => paintTasks(...a),
	newChat: (...a) => newChat(...a), syncConvo: (...a) => syncConvo(...a), syncMeeting: (...a) => syncMeeting(...a), paintDeskPill: (...a) => { paintDeskPill(...a); NT?.paintBell(a[0]); } }); // NT: the chat's bell (js/notices.js)
// desktop: picking a chat, or closing the board onto one, lands in the message box (Ben, 2026-11-17), unless a sheet or the search box has focus
function focusBox() { if (fine && !BD.on) requestAnimationFrame(() => { if ($('sheet').hidden && document.activeElement !== $('sq') && !$input.disabled && !BD.on) $input.focus({ preventScroll: true }); }); }
// the chat pane is on screen (not behind the board, jobs, terminal, agents or desk view); S.current stays set under those (architecture review, 2026-11-25)
const chatShown = () => !(BD.on || jobsOn() || TM.on || VZ.on || DK.on || memOn() || mtgOn());

/* ---------- drawer ---------- */
async function loadSessions() {
	if (!S.accounts.length) try { const a = await api('GET', '/api/accounts'); S.accounts = a.accounts; S.defaultAccount = a.default; } catch {}
	if (!S.models.length) try { S.models = (await api('GET', '/api/models')).models || []; } catch {} // the picker's rows before any session is open
	try { const r = await api('GET', '/api/sessions?scope=main&limit=400&jobs=300'); S.sessions = r.sessions; S.archivedN = r.archived || 0; S.api = r.api || null; if (Array.isArray(r.sections)) S.sections = r.sections; if (Array.isArray(r.sectionLayout)) S.sectLayout = r.sectionLayout; } catch { return; } // sections: his own sidebar sections (js/sections.js), synced with the list
	for (const r of S.sessions) if ('mark' in r && noteMark(r.id, r.mark)) markChanged(r.id); marksReady(); // another page changed a chat's mark; then ask for the marks the list does not name (js/marks.js)
	paintSessions(); if (!S.current) paintHome(); paintFailover(S); NT?.badge(); // the sidebar foot: failover, "Using API" (js/apicost.js)
	if (S.status) setStatus(S.status); else { syncTabTitle(); if (S.current && !$('title').textContent) $('title').textContent = S.sessions.find((s) => s.id === S.current)?.title || ''; } // a chat still loading is named from its row, header too
	meetSweep();
}
/* the sidebar (rows, gestures, search, chips, list focus, Brody's pocket, the living marks, the Mark box) lives in js/sidebar.js, the chat marks
   in js/marks.js. It runs before initConvo (which takes openById, paintSessions); what initConvo, initBoard and initChatSheets return
   (convoOn, convoMark, BD, bdFocusBack, renameSheet) and the consts declared further down (BD, CTRL) come in as wrappers and accessors. */
const { moveToSection, manageSections, LM, RG, moveChat, cancelMove, archive, unarchive, archiveCurrent, brody, focusList, focusSearch, lmSet, markBox, markChanged, openById, paintSessions, setSearchAll, stepSession, togglePin, togglePinProject, toggleSidebar, toggleLive, cycleAccount } = initSidebar({
	app: { get BD() { return BD; }, get CTRL() { return CTRL; }, get TAB() { return TAB; }, set ACCENT_OVER(v) { ACCENT_OVER = v; } },
	S, $app, $input, POPOUT, wide, fine, acctStyle, acctTag, chatAccent, closeSheet, keyList, go, openViewer, loadSessions, pfObserver, pfTop, popOut, popTarget, prefetch, syncDrawer, setShowJobs, setPinnedProjects, openSheet,
	convoOn: (...a) => convoOn(...a), convoMark: (...a) => convoMark(...a), renameSheet: (...a) => renameSheet(...a), renameChat: (...a) => renameChat(...a), bdFocusBack: (...a) => bdFocusBack(...a), setStatus }); setMarkSource((ids) => api('GET', `/api/marks?ids=${ids.join(',')}`).then((r) => r.marks), markChanged); // marks the list has not named yet (js/marks.js)
/* conversation mode, meeting mode and the iPhone bridge live in js/convo.js; the message box's functions go in as wrappers, since
   initComposer runs further down (a plain value here would be read before it exists and stop the page at load) */
const { convoOn, convoMark, syncConvo, syncMeeting, meetSweep, meetDrop, meetBusy, toggleConvo, toggleMeeting, NATIVE, NV, MIC_SENS, nativePost } = initConvo({ app: { set stuck(v) { stuck = v; } }, S, $input, go, loadSessions, openById, paintSessions, readStop,
	sendText: (...a) => sendText(...a), grow: (...a) => grow(...a), paintComposer: (...a) => paintComposer(...a), saveDraft: (...a) => saveDraft(...a), openViewer }); initSpokenView({ S, convoOn }); // conversation mode in the transcript: shown-only folds, the Spoken button (js/spoken-view.js)

/* ---------- sheets (the framework is js/sheets.js; the chat's own sheets js/chat-sheets.js) ---------- */
addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('sheet').hidden) { closeSheet(); e.closedSheet = true; return; } else $app.classList.remove('drawer-open'); syncDrawer(); } });
$('sheet-scrim').addEventListener('click', closeSheet);
// the activity panel, /context breakdown, subagent sheet and task output sheet live in js/activity.js
const { paintTasks, contextView, subagentSheet, taskOutputSheet } = initActivity({ app: { get R() { return R; }, get sheetGen() { return SH.gen; } },
	md, describe, railEl, setDetail, openSheet, closeSheet });

// coming back to the window or tab puts the cursor in the message box: js/focus.js
// Phone: a swipe down on the message bar puts the keyboard away: js/composer.js
// Phone: a swipe up that starts on the message box row sends the message, like tapping ↑ (Ben, 2026-11-28, "Approve as proposed").
// Only while the box has focus (a flick up to read newer messages that starts on the bar never sends), only with something to
// send (an empty box does nothing: never Stop, never the queue), not while the slash list is open (a half-typed /command), not
// with text selected, not when the finger rests 300 ms and barely moves (iOS long-press: magnifier, caret drag, selection), and not
// when it starts in a draft that can still scroll down (that stroke scrolls the draft). A stroke counts once it is clearly
// upward (8 px, at least as far up as sideways); from then on the page does not scroll under it, ↑ rises with the finger and
// lights up past 32 px; it sends on release past that line, or on a quick flick (16 px or more, still moving up at 0.3 px/ms or
// faster when it lifts; 2026-11-30, Ben: less throw, was 56 px and no flick); dragging back below the line, or a cancelled touch, sends nothing.
(() => {
	const area = $('composer'), row = area.querySelector('.box'), LINE = 32, SLOP = 8, REST_MS = 300, FLICK = 16, FLICK_V = 0.3; // px, px, ms, px, px/ms (Ben, 2026-11-30: "less throw"; was 56 px, no flick)
	let quietUntil = 0;
	const sw = upStroke({ line: LINE, slop: SLOP, restMs: REST_MS, flick: FLICK, flickV: FLICK_V }); // the stroke (js/gesture.js): thresholds above are this bar's own
	const paint = (lift, armed) => { $send.classList.toggle('swipe', lift > 0); $send.classList.toggle('armed', armed); $send.style.transform = lift > 0 ? `translateY(${-Math.min(lift, LINE + 24) * 0.6}px)` : ''; };
	const end = () => { sw.cancel(); paint(0, false); };
	const draftScrollsDown = () => $input.scrollHeight - $input.clientHeight - $input.scrollTop > 1;
	row.addEventListener('touchstart', (e) => {
		end();
		if (e.touches.length !== 1 || document.activeElement !== $input || $input.disabled || !S.current) return;
		if (!hasContent() || !$('slash').hidden || $input.selectionStart !== $input.selectionEnd) return;
		if (e.target === $input && draftScrollsDown()) return;
		sw.begin(e);
	}, { passive: true });
	row.addEventListener('touchmove', (e) => {
		const r = sw.move(e);
		if (!r) return;
		if (r.end) return end();
		paint(Math.max(r.up, 0), r.armed);
	}, { passive: false });
	row.addEventListener('touchend', (e) => {
		const r = sw.release(e); if (!r) return;
		if (r.on) quietUntil = performance.now() + 400; paint(0, false);
		if (r.go && hasContent()) submit('now');
	}, { passive: true });
	row.addEventListener('touchcancel', end, { passive: true });
	// the stroke may have started on ↑ itself: no click on ↑ may follow it (after the send the empty box's button is Stop while
	// Claude works). Only ↑, only briefly: a tap elsewhere on the bar, or on ↑ a moment later, is never swallowed.
	area.addEventListener('click', (e) => { if (performance.now() < quietUntil && e.target.closest?.('#send')) { e.preventDefault(); e.stopPropagation(); } }, true);
})();
// ⌘↵ / ⌃↵ sends the answers of the question card on screen (Ben, 2026-11-16), from anywhere in it; from the message box only
// when that is empty, so a typed message still goes out as a message.
document.addEventListener('keydown', (e) => {
	if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing || (BD.on && $('sheet').hidden)) return; // the board hides the chat: not its question card
	if (e.target.closest?.('#sessions')) return; // ⌃Enter on a list row pops that chat out
	if (e.target.closest?.('.scard')) return; // ⌃Enter in a secret form saves it (secretCard), never a question card's Send
	const scope = $('sheet').hidden ? $log : $('sheet'), btns = [...scope.querySelectorAll('.qsend')], btn = btns.at(-1);
	if (!btn || (e.target === $input && $input.value.trim())) return;
	e.preventDefault(); e.stopPropagation();
	if (btn.disabled) toast('Answer every question first.'); else btn.click();
}, true);
$send.addEventListener('click', () => { const busy = S.status && (S.status.state === 'running' || S.status.state === 'requires_action'); if (busy && !hasContent()) stop(); else submit('now'); restoreFocus({ take: true }); });
$input.addEventListener('input', () => { paintComposer(); grow(); paintSlash(); saveDraft(false); }); // buttons first, then the height
$input.addEventListener('keydown', (e) => {
	if (slashKey(e) || fineKey(e, $input)) return; // ⇧↑↓: fine scrolling through the chat (js/scroll-memory.js)
	// ← at the very start of the message box steps out into the chat list (Ben, 2026-11-16): ↑↓ there, Enter opens, → or Esc comes back
	if (e.key === 'ArrowLeft' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && $input.selectionStart === 0 && $input.selectionEnd === 0 && $('slash').hidden && !S.rw) {
		e.preventDefault(); focusList(); return;
	}
	// ↑ in an EMPTY message box while Claude's question card waits goes into that card (Ben, 2026-11-19: "make sure the questions are
	// fully answerable via keyboard"; Esc in the card comes back here)
	if (e.key === 'ArrowUp' && !$input.value && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && $('slash').hidden && !S.rw) {
		const qf = [...$log.querySelectorAll('.qform')].pop();
		if (qf?._focus) { e.preventDefault(); qf._focus(); return; }
	}
	// the waiting card's keys from the EMPTY message box (Ben, 2026-11-19: "card keys from message box"): 1-9 pick on the question
	// on screen (only while the card is in view, so a message can still start with a digit otherwise), ⌃D declines it
	if (!$input.value && !e.altKey && !e.metaKey && !e.isComposing && $('slash').hidden && !S.rw && ((!e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) || (e.ctrlKey && !e.shiftKey && e.code === 'KeyD'))) {
		const qf = [...$log.querySelectorAll('.qform')].pop(), r = qf?.getBoundingClientRect(), lr = $log.getBoundingClientRect();
		if (qf && r.bottom > lr.top && r.top < lr.bottom) {
			if (e.ctrlKey) { e.preventDefault(); qf._decline?.(); return; }
			if (qf._pick?.(Number(e.code.slice(5)))) { e.preventDefault(); return; }
		}
	}
	// ↑ on the first line of the message box (↓ on the last) moves on into the chat, like a terminal (Ben, 2026-11-16)
	if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing && $('slash').hidden && !S.rw) {
		const v = $input.value, a = $input.selectionStart, b = $input.selectionEnd;
		// ↑ first walks the cursor up through the message's lines (wrapped ones too), then to the very start of the first line; only from position 0 does it go on into the chat (Ben, 2026-11-19)
		const edge = a === b && (e.key === 'ArrowUp' ? a === 0 : !v.slice(b).includes('\n'));
		if (e.key === 'ArrowUp' && a === b && a > 0) requestAnimationFrame(() => { if ($input.selectionStart === a && $input.selectionEnd === a) $input.setSelectionRange(0, 0); }); // first line: the browser may leave the cursor where it was
		if (edge && (e.key === 'ArrowUp' ? $log.scrollTop > 0 : !nearBottom(2))) {
			e.preventDefault();
			if (e.key === 'ArrowUp') stuck = false;
			// snap to YOUR messages (Ben, 2026-11-16: "just our messages"): ↑ brings your previous message to the top, ↓ the next one, then the bottom
			// a quick second press counts from where the first one is heading, not from mid-animation
			const base = $log.getBoundingClientRect().top - $log.scrollTop, cur = S.snapTo != null && Date.now() - S.snapAt < 700 ? S.snapTo : $log.scrollTop;
			const tops = [...$log.children].filter((el) => el.matches('.user') && el.offsetHeight).map((el) => Math.max(0, Math.round(el.getBoundingClientRect().top - base - 8)));
			const max = $log.scrollHeight - $log.clientHeight;
			let to = e.key === 'ArrowUp' ? Math.max(0, ...tops.filter((t) => t < cur - 4)) : Math.min(max, ...tops.filter((t) => t > cur + 4));
			if (e.key === 'ArrowUp' && !tops.some((t) => t < cur - 4)) to = 0;
			if (to >= max - 2) { to = max; stuck = true; }
			$log.scrollTo({ top: to, behavior: e.repeat ? 'auto' : smooth() }); S.snapTo = to; S.snapAt = Date.now();
			paintJump(); return;
		}
	}
	if (e.key !== 'Enter' || e.isComposing) return;
	// ⌥Enter / Alt+Enter is a new line like Shift+Enter (Ben, 2026-11-16). The browser inserts nothing for it, so insert it here (execCommand keeps undo)
	if (e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (!document.execCommand('insertText', false, '\n')) { $input.setRangeText('\n', $input.selectionStart, $input.selectionEnd, 'end'); $input.dispatchEvent(new Event('input')); } grow(); return; }
	// a second Enter, on the now empty box, pushes the oldest waiting message (Ben, 2026-11-17): into the running turn when Claude is working
	if (!e.shiftKey && !e.ctrlKey && !e.metaKey && fine && !hasContent() && S.status?.queued?.length) { e.preventDefault(); if (!e.repeat) pushQueued(); return; }
	if (!e.shiftKey && (fine || e.metaKey || e.ctrlKey)) { e.preventDefault(); submit('now'); } // ⌘↵ / ⌃↵ sends on a touch screen too: an iPad's keyboard (no mouse: not fine, so ↵ is a new line there; Ben, 2026-12-22)
});
const TAB = Math.random().toString(36).slice(2, 10);
// the message box lives in js/composer.js; settingsSheet goes in as a wrapper, since initChatSheets runs further down
const { btwFollow, btwOpen, btwShade, cardDraft, cardDraftSet, grow, hasContent, paintComposer, sendText, submit, renameChat, pushQueued, prefPut, saveDraft, loadDraft, prefsIn, prefsSync, hideSlash, paintSlash, slashKey, fileTag, paintThumbs, thumbTiles, rewindPicker, messageActions } = initComposer({ app: { get R() { return R; }, get stuck() { return stuck; }, set stuck(v) { stuck = v; }, get ACCENT() { return ACCENT; }, set ACCENT(v) { ACCENT = v; } }, S, $log, $input, $send, TAB, settingsSheet: (...a) => settingsSheet(...a), loadSessions, go, checkVersion, peerFrom, closeSheet, loadAllOlder, isPinned, togglePinned, msgLabel, setAcctColors, setHideScratch, setShowJobs, setPinnedProjects, setAccent, cardDraftIn, noteSent: () => HINTS?.noteSent(), md, describe, WA, sidesChanged });
// job runs in the sidebar (Ben, 2026-11-29): shared pref `showJobs`, hidden by default; this browser keeps a copy for the first paint
function setShowJobs(on) { on = Boolean(on); lsSet('showJobs', on ? '1' : ''); if (S.showJobs === on) return; S.showJobs = on; paintSessions(); }
// pinned projects (Ben, 2026-12-02): the shared pref `pinnedProjects` (ordered names); this browser keeps a copy for the first paint
function setPinnedProjects(list) { list = Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []; lsSet('pinnedProjects', JSON.stringify(list)); if (S.pinnedProjects.join('\x1f') === list.join('\x1f')) return; S.pinnedProjects = list; paintSessions(); }
function setHideScratch(on) { on = Boolean(on); lsSet('hideScratch', on ? '1' : ''); if (S.hideScratch === on) return; S.hideScratch = on; S.showScratch = false; paintSessions(); }
prefsSync();
addEventListener('pagehide', () => { hcSave(); spSave(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { hcSave(); spSave(); } });
// a click in the chat keeps the cursor in the message box (Ben, 2026-11-16: "clicking in the chat area shouldn't unfocus
// the chat box"). Desktop only; not when the click was on something with its own use, or ended a text selection.
$log.addEventListener('mousedown', (e) => { $log.dataset.down = String(e.clientX) + ',' + e.clientY; });
$log.addEventListener('mouseup', (e) => {
	if (!fine || e.button !== 0 || $input.disabled) return;
	if (e.target.closest('a, button, summary, input, textarea, select, label, [role=button], [tabindex], [contenteditable], details[open] pre, .detail')) return;
	const [x, y] = ($log.dataset.down || '').split(',').map(Number);
	if (Math.abs(e.clientX - x) > 4 || Math.abs(e.clientY - y) > 4) return; // a drag: likely selecting text
	if (String(getSelection() || '').length) return;
	requestAnimationFrame(() => { if (V.el && !V.el.hidden && V.el.contains(document.activeElement)) return; $input.focus({ preventScroll: true }); }); // not when the click opened the viewer (an inline preview): it keeps the focus
});

/* ---------- wiring ---------- */
function syncDrawer() { if (!$app.classList.contains('drawer-open') && !wide.matches) brody?.close(); $('drawer').inert = !wide.matches && !$app.classList.contains('drawer-open'); }

new MutationObserver(syncDrawer).observe($app, { attributes: true, attributeFilter: ['class'] }); wide.addEventListener('change', syncDrawer); syncDrawer();
$('menu').addEventListener('click', () => { if (wide.matches && $app.classList.contains('side-hidden')) { toggleSidebar(false); return; } $app.classList.add('drawer-open'); loadSessions(); });
$('scrim').addEventListener('click', () => $app.classList.remove('drawer-open'));
// Reading up while a reply streams (Ben, 2026-12-06: "swipe up while chat is streaming without jittering or it snapping back to bottom"). A scroll within 32 px of the end
// stuck again, so a drag up re-stuck on each scroll event and the next streamed redraw set scrollTop under the finger; and a finger on the streamed reply lost its touchmove and
// touchend once the reply was redrawn (a touch's events go to the element it landed on, off the page by then): heard there now (tgs). While a finger is on the chat no scroll sticks
// but one moving to the end near it; after the lift a fling moving up does not; a fling or the end arriving does. A finger moving down holds every follow (held).
{
	let touchY = null, touchX = 0, lastY = 0, toEnd = false, touching = false, own = 0; const P = { passive: true }, tgs = new Set(); // own: when his finger or wheel last moved the chat; toEnd: its last move was towards the end
	$log.addEventListener('wheel', (e) => { own = performance.now(); if (e.deltaY < 0) stuck = false; paintJump(); }, P);
	const move = (e) => { own = performance.now(); const t = e.touches[0], y = t?.clientY, d = y - lastY; if (touchY == null || !t || !d) return; if (Math.abs(y - touchY) + Math.abs(t.clientX - touchX) > 3) held = d > 0; toEnd = d < 0; if (y - touchY > 8 && d > 0) stuck = false; else if (d < 0 && nearBottom(32)) stuck = true; lastY = y; paintJump(); }; // finger down = reading up (held: nothing follows under it); finger up near the end = following again
	const off = () => { for (const t of tgs) for (const k of ['touchmove', 'touchend', 'touchcancel']) t.removeEventListener(k, k === 'touchmove' ? move : lift, P); tgs.clear(); }, lift = (e) => { if (e.touches.length) return; off(); touching = held = false; own = performance.now(); if (!stuck && toEnd && nearBottom(32)) stuck = true; paintJump(); }; // lifted moving to the end, near it: following again (from the next change: never a jump here, a tap's click comes after)
	$log.addEventListener('touchstart', (e) => { if (e.touches.length === 1) { off(); touching = true; held = toEnd = false; touchY = lastY = e.touches[0].clientY; touchX = e.touches[0].clientX; } const g = e.target; if (!tgs.has(g)) { tgs.add(g); for (const k of ['touchmove', 'touchend', 'touchcancel']) g.addEventListener(k, k === 'touchmove' ? move : lift, P); } }, P); // one finger: a new gesture, even if a lift was never heard
	$log.addEventListener('keydown', (e) => { if (['PageUp', 'ArrowUp', 'Home'].includes(e.key)) { stuck = false; paintJump(); } });
	let lastTop = 0;
	$log.addEventListener('scroll', () => {
		const up = $log.scrollTop < lastTop - 0.5;
		if (touching) { if (up) { held = true; stuck = false; toEnd = false; } else if (toEnd && nearBottom(32)) stuck = true; } // his finger moved it up, or to the end (Chromium sends few touchmoves while it scrolls)
		else if (nearBottom(32) && !(up && performance.now() - own < 1000)) { if (!SP.quiet || (S.scrollAt || 0) > SP.quiet) stuck = true; } // not his fling moving away from the end, nor the page placing a restored spot (spPlace)
		else if (fine && $log.scrollTop < lastTop - 40 && $log.scrollHeight - $log.clientHeight > 0 && document.activeElement !== $input) stuck = false; // dragging the scrollbar with a mouse
		if (!stuck) { if (END.top != null) { END.top = null; GEN.n++; } } else if (END.top == null) endMark(); // a pull-down from a shorter end (stuck all along) keeps END: follow() slides it
		lastTop = $log.scrollTop; paintJump();
	}, { passive: true });
}
// the log resizes when the text box grows or the keyboard opens: keep following if we were following
new ResizeObserver(() => { if (stuck && !held) { $log.scrollTop = endTop(); endMark(); } paintJump(); }).observe($log);
// Staying at the end (Ben, 2026-11-16: "a better job scrolling to the end"). The view was only pushed down when a message was
// appended or the chat area itself changed size, so anything that grew LATER left it short of the end: a picture finishing
// loading, the web font arriving and re-wrapping every paragraph, a step's text filling in, a code block rendering. While the
// reader is at the end (`stuck`), any change inside the transcript now brings the end back into view, once per frame.
(() => {
	let raf = 0;
	const keepDown = () => { if (!stuck || held || raf) return; raf = requestAnimationFrame(() => { raf = 0; if (stuck && (Math.abs(endTop() - $log.scrollTop) > 1 || endFrom() !== $log.scrollTop)) { follow(); paintJump(); } }); }; // endFrom: the end got shorter
	new MutationObserver(keepDown).observe($log, { childList: true, subtree: true, characterData: true });
	$log.addEventListener('load', keepDown, true); // pictures and frames: load does not bubble, so capture it
	$log.addEventListener('toggle', keepDown, true);
	document.fonts?.addEventListener?.('loadingdone', keepDown);
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepDown(); });
	// a just-opened chat settles over a few hundred ms (history, then fonts and pictures): check again as it does
	addEventListener('hashchange', () => { for (const ms of [120, 400, 1000, 2000]) setTimeout(keepDown, ms); });
	for (const ms of [300, 1000, 2500]) setTimeout(keepDown, ms);
})();
new ResizeObserver(() => document.documentElement.style.setProperty('--composer-h', `${$('composer').offsetHeight}px`)).observe($('composer'));
initCoastTap({ el: $('jump'), run: ({ touch }) => { scrollDown(true); if (touch || !fine) stopCoast($log, () => scrollDown(true)); } }); // ↓ works mid-coast on a phone (js/gesture.js)
$('popwin').addEventListener('click', () => { if (S.current) popOut(S.current); }); // the top bar's ↗ pops out this chat (Ben, 2026-11-17)
function syncPopwin() { $('popwin').hidden = POPOUT || !(fine || appWindows()) || !S.current; } // nothing to pop out on the home screen
syncPopwin();
// the glow class must go once it has played: a hidden button that is shown again would otherwise replay it with nothing new
$('jump').addEventListener('animationend', e => { if (e.animationName === 'jumpglow') e.currentTarget.classList.remove('glow'); });
// never call route() synchronously while the script loads: it reads VB (the agent visualizer's const, defined further down)
function route(replace) { if (QP.PANEL && QP.mod?.guard()) return; routeTo(); noteView(location.hash, replace === true); syncTabTitle(); chatAccent(); VB.ready = true; vbSync(); paintDock(); } // the docked desktop goes when the chat pane does // every route change re-picks the accent (go() uses replaceState: no hashchange)
function routeTo() {
	// a home-screen quick action of the iPhone app (Ben, 2026-11-25: long-press the icon → New chat / Quick thought; buildapp://new-chat
	// and buildapp://quick-thought arrive as these routes): the dialog the page's own button opens, over whatever was open before
	const qa = { '#/new-chat': () => projectSheet(), '#/quick-thought': () => thoughtSheet(null), '#/settings': () => settingsSheet() }[location.hash] || LX.hashAction(location.hash) || pageLink(location.hash); // #/signin/<profile>: the sign-in push (js/signin.js); #/settings/<page>: a page of App Settings (js/settings.js)
	if (qa) { history.replaceState(null, '', routeTo.last || (S.current ? `#/s/${S.current}` : '#/')); routeTo(); setTimeout(qa, 0); return; } // the board, jobs or a chat stays as it was
	routeTo.last = location.hash || '#/';
	if (routeWn(location.hash, [showBoard, showJobs, showTerm, showViz, showDesk, showMem, showMtg])) return; if (location.hash === '#/projects') { showBoard(false); showJobs(false); showTerm(false); showViz(false); showDesk(false); return showMem(true); } showMem(false); if (routeMtg(location.hash, [showBoard, showJobs, showTerm, showViz, showDesk])) return; // #/meetings (js/meetings.js)
	const dk = /^#\/desk(?:\/(\d{1,4}|t-[a-z0-9._-]{1,40}|m-[a-z0-9-]{1,60}(?:\.[0-9]{1,4})?))?$/.exec(location.hash); // a display, or t-<name>: a tunnel machine
	if (dk) { showBoard(false); showJobs(false); showTerm(false); showViz(false); return showDesk(true, dk[1] || null); }
	showDesk(false);
	if (location.hash === '#/viz') { showBoard(false); showJobs(false); showTerm(false); return showViz(true); }
	showViz(false);
	if (location.hash === '#/term') { showBoard(false); showJobs(false); return showTerm(true); }
	showTerm(false);
	if (location.hash === '#/jobs') { showBoard(false); return showJobs(true); }
	showJobs(false);
	if (location.hash === '#/board') return showBoard(true);
	showBoard(false);
	const v = /^#\/view\?p=(.+)$/.exec(location.hash);
	if (v) { if (!V.el || V.el.hidden || V.cur !== decodeURIComponent(v[1])) openViewer(decodeURIComponent(v[1])); return; }
	const m = /^#\/s\/([0-9a-f-]{36})(?:\/([\w.:%-]{1,120}))?$/.exec(location.hash); if (m?.[2]) { S.deep = { id: m[1], ref: m[2] }; history.replaceState(null, '', `#/s/${m[1]}`); } openSession(m ? m[1] : null); if (m?.[2] && S.caught && S.current === m[1]) itemLand(m[2]); // #/s/<chat>/<item>: a link to one message (js/item-links.js); the plain chat route stays in the address
}
// one title for the browser tab, a popped-out or app window and Safari's tab list, so every place names the chat the same way
// (tabTitle() in js/core.js: the chat's name, then its project). The other views say what they are (pageTitle() in js/core.js);
// a file opened in a tab of its own (STANDALONE) is named by the viewer.
function syncTabTitle() {
	if (STANDALONE) return;
	const row = S.current && S.sessions.find((s) => s.id === S.current), st = S.status?.id === S.current ? S.status : null;
	const t = pageTitle(location.hash, S.mtgTitle) || (!S.current ? 'Build' : tabTitle(row?.title || st?.title || '', row ? row.project : S.projectName));
	if (document.title !== t) document.title = t;
}
addEventListener('hashchange', route);
// Ben, 2026-11-06: switching sessions must not add history entries. iOS's edge swipe is "go back", and with one
// entry per session it walked back through sessions; now there is nothing to go back to.
function go(hash, { replace = false } = {}) { if (location.hash !== hash) history.replaceState(null, '', hash); route(replace); } // replace: in view history, instead of the current view

// Pin the app to the real bottom of the screen, or to the top of the keyboard.
// Measured on Sean's iPhone on the home screen (iOS 26, viewport-fit=cover, black-translucent):
//   no keyboard  fixed box 793 · visual viewport 793 at +0   · innerHeight 793 · 100lvh 852 = screen
//   keyboard     fixed box 793 · visual viewport 449 at +344 · innerHeight 449 · 100lvh 852
// The box fixed elements are laid out in starts at the top of the screen but is the status bar's
// height short, and only 100lvh reaches the bottom: --lost is that strip. With the keyboard up, iOS
// scrolls the visual viewport down inside the box so the box's bottom meets the keyboard, and
// innerHeight follows the visual viewport, so the box itself is the only steady reference.
// CSS pins everything at the bottom to --floor. Browser tabs never get a --lost: there 100lvh is the
// height with Safari's toolbars hidden, which would put the composer under them.
// The first three tries (2026-09-18) sized from the short heights, or subtracted from innerHeight.
// The numbers above came from a readout printed under the composer: a7874bd has it, if iOS moves again.
const KEYBOARD_MIN = 150; // the visual viewport this much shorter than the box means a keyboard
// iOS's form bar (‹ › ✓) used to be part of the keyboard. By 2026-10-27 it floats over the page instead:
// the visual viewport ends at the keys and the bar covers the composer's bottom 56pt (Sean's screenshot).
// No API hides it or reports its height, so on iOS the floor rises by it while a keyboard is up.
// Ben, 2026-11-06: on his iPhone the bar sits BELOW the visual viewport in both Safari and the home-screen app
// (screenshots: a ~58pt empty strip over the bar in each), so no lift. Sean's 58 is kept here for reference.
const FORM_BAR = 0; // was 58
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// height of a throwaway fixed element; `name` lets a test override what a unit resolves to
function probe(name, css) { const d = document.createElement('div'); d.dataset.probe = name; d.style.cssText = `position:fixed;left:0;top:0;width:1px;visibility:hidden;pointer-events:none;${css}`; document.body.append(d); const r = Math.round(d.getBoundingClientRect().height); d.remove(); return r; }
// tall: the box's no-keyboard height per width; iOS 26 shrinks the box itself under the keyboard (docs/features/sidebar-and-keyboard.md, 2026-12-23)
const tall = new Map(), touchScreen = matchMedia('(pointer: coarse)'), editing = () => touchScreen.matches && !!document.activeElement?.matches?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
function fit() {
	const vv = window.visualViewport, root = document.documentElement;
	const box = probe('fixed', 'bottom:0');
	const zoomed = !!vv && vv.scale > 1.02, top = vv && !zoomed ? vv.offsetTop : 0, visible = vv && !zoomed ? vv.height : box; // a pinch-zoomed page shrinks visualViewport: not the keyboard
	const keyboard = box - visible > KEYBOARD_MIN || editing() && (tall.get(innerWidth) ?? box) - box > KEYBOARD_MIN;
	if (!keyboard) tall.set(innerWidth, editing() ? Math.max(tall.get(innerWidth) ?? 0, box) : box); // grows only while typing
	const lost = standalone() ? Math.max(0, probe('lvh', 'height:100lvh') - box) : 0;
	root.classList.toggle('kb', keyboard);
	// Ben, 2026-11-06: in a Safari TAB the form bar (and iOS 26's address pill) already sit above the visual viewport,
	// so lifting by FORM_BAR there left a ~58pt empty strip over the keyboard. Only the home-screen app needs the lift.
	const bar = keyboard && ios && standalone() ? FORM_BAR : 0;
	root.style.setProperty('--floor', `${keyboard ? Math.max(0, Math.round(box - top - visible)) + bar : -lost}px`);
	root.style.setProperty('--lost', `${lost}px`);
	root.style.setProperty('--app-h', `${keyboard ? visible - bar : box + lost}px`); // sheets cap their height with it
	$app.style.top = `${top}px`;
	scrollDown();
}
/* ---------- keyboard: move between conversations (Ben, 2026-11-16) ----------
   ⌥↑ / ⌥↓ previous / next in the sidebar's order and filters, ⌥1-9 the Nth row, ⌘K / Ctrl+K find one by name,
   ⌥N new session, Esc back to the message box, ? the list. Keys are read by e.code: on a Mac ⌥1 types "¡". */
const { MAC, ALT, CTRL } = labels(); // ⌃ on a Mac (Ben, 2026-11-16: "I mean ^"), Ctrl+ on Windows/Linux keyboards; js/keys.js also stops every key an IME is composing
/* find in the chat (js/find.js) */
const { findOpen, findClose } = initFind({ S, $log, $input, chatShown, focusSearch, loadAllOlder });
addEventListener('keydown', (e) => {
	if (e.isComposing || e.repeat && !/^Arrow/.test(e.code) || layoutChar(e)) return; // layoutChar: ⌥ typing [ ] { } | @ ~ on a non-US Mac layout
	const t = e.target, typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
	const sheetOpen = !$('sheet').hidden;
	// Ctrl+Shift+F searches the sidebar, Ctrl+F finds in the open chat (Ben, 2026-11-17: "control f should be find in specific chat
	// control shift f should be find chat"; the sidebar was ⌘K, Ctrl+L, Ctrl+F before). Control on a Mac too, where ⌘F stays the
	// browser's find; on Windows/Linux Ctrl+F replaces the browser's while the page has focus (F3 still finds). With no chat open, Ctrl+F searches the sidebar
	if (!POPOUT && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && letter(e, 'R')) { e.preventDefault(); if (sheetOpen) closeSheet(); if (document.activeElement === $('sq')) setSearchAll(!S.qAll); else focusSearch(true); return; }
	if (!POPOUT && e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && letter(e, 'F')) { e.preventDefault(); if (sheetOpen) closeSheet(); if (!$('findbar').hidden) findClose(); focusSearch(); return; }
	if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && letter(e, 'F')) { e.preventDefault(); if (sheetOpen) closeSheet(); findOpen(); return; }
	// ⌃⇧N a quick thought from anywhere (Ben, 2026-11-17), over any open sheet; ⌥⇧N too, since Chrome on Windows/Linux keeps
	// Ctrl+Shift+N for its incognito window. It goes with the account chip's account, if one is chosen. ⌘K too (Ctrl+K off a Mac; Ben, 2026-12-10, js/quick-find.js), not in an editor that owns it (the Markdown canvas) or a terminal.
	if (letter(e, 'N') && e.shiftKey && !e.metaKey && (e.ctrlKey !== e.altKey) && fine) { e.preventDefault(); if (!e.repeat) popNew(); return; } /* ⌃⇧N / ⌥⇧N: a new window on the home screen (js/shell.js popNew; Ben 2026-12-17); a touch screen keeps them as Quick thought, below */ if ((letter(e, 'N') && e.shiftKey && !e.metaKey && (e.ctrlKey !== e.altKey)) || (letter(e, 'K') && !e.shiftKey && !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !t.isContentEditable && !t.closest?.('#term, .xterm'))) { e.preventDefault(); const ta = $('sheet').querySelector('.thoughtsheet textarea'); if (sheetOpen && ta) { ta.focus(); return; } if (sheetOpen) closeSheet(); thoughtSheet(S.account); return; } if ((e.key === ']' || e.key === '}') && e.ctrlKey && !e.metaKey && !e.altKey && !POPOUT && !sheetOpen && !t.closest?.('#term, .xterm')) { e.preventDefault(); cycleAccount(e.shiftKey ? -1 : 1); return; } /* ⌃] / ⌃⇧] cycle the sidebar's profile chip, All → each account (Ben, 2026-12-03); beside ⌃[ (sidebar); a terminal keeps ⌃]; matched by the character, not the key, so a layout whose ] is AltGr loses it rather than Ctrl++ zoom being taken */
	if (!POPOUT && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && letter(e, 'G') && !t.closest?.('#term, .xterm') && !sheetOpen) { e.preventDefault(); if (!$('findbar').hidden) findClose(); if (document.activeElement === $('sq')) $('sq').select(); else focusSearch(); return; } // ⌃G: the sidebar's one search box (chats, files, meetings; Ben 2026-12-02, was a palette); shown if hidden, drawer opened on a phone; another sheet keeps what is typed in it
	if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (S.status || rowAt())) { e.preventDefault(); const f = sheetOpen && $('sheet').querySelector('input[aria-label="Chat name"]'); if (f) { f.focus(); f.select(); } else if (!sheetOpen) { const r = rowAt(); if (r) renameSheet(r); else settingsSheet(true); } return; } if (sheetOpen || (!typing && fineKey(e))) return; // a sheet keeps its own keys; ⇧↑↓ scroll the chat a little
	if (e.altKey && !e.ctrlKey && !e.metaKey) {
		if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); stepSession(e.code === 'ArrowDown' ? 1 : -1); return; }
		const n = /^Digit([1-9])$/.exec(e.code); if (n) { e.preventDefault(); openById(S.visible?.[Number(n[1]) - 1]?.id); return; }
		if (letter(e, 'N')) { e.preventDefault(); projectSheet(); return; }
		if (letter(e, 'M') && !e.shiftKey && S.status) { e.preventDefault(); settingsSheet('model'); return; }
		if (e.code === 'Comma') { e.preventDefault(); appSettingsSheet(); return; }
	}
	// Ctrl is the primary modifier (Ben, 2026-11-16: "ctrl ^, not opt", except for moving through the sidebar). Control on a Mac too.
	// Ctrl+M model picker and this chat's settings, Ctrl+, App Settings (Ben, 2026-11-18: "Ctrl-comma should open global settings"; ⌥M / ⌥, still work)
	// sidebar navigation takes Ctrl as well as ⌥ (Ben, 2026-11-16: "support both"). On a Mac ⌃↑/⌃↓ belong to Mission Control unless turned off
	if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
		if (e.code === 'ArrowUp' || e.code === 'ArrowDown') { e.preventDefault(); stepSession(e.code === 'ArrowDown' ? 1 : -1); return; }
		const n = /^Digit([1-9])$/.exec(e.code); if (n) { e.preventDefault(); openById(S.visible?.[Number(n[1]) - 1]?.id); return; } if (letter(e, 'U') && !POPOUT && !t.closest?.('#term, .xterm')) { e.preventDefault(); toggleLive(); return; } /* ⌃U the sidebar's unread/working filter (Ben, 2026-12-02); the terminal keeps ⌃U (kill line) */
	}
	if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && letter(e, 'M') && S.status) { e.preventDefault(); settingsSheet('model'); return; }
	if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'Comma') { e.preventDefault(); appSettingsSheet(); return; }
	// Ctrl+N new session (Ben, 2026-11-16): ⌃N on a Mac (⌘N stays New Window); Chrome on Windows/Linux keeps Ctrl+N for itself, so ⌥N stays too
	if (letter(e, 'N') && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); projectSheet(); return; }
	if (letter(e, 'J') && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && chatShown()) { e.preventDefault(); toggleConvo(); return; } // ⌃J: conversation mode
	if (e.code === 'Period' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && S.status && chatShown()) { e.preventDefault(); readLast(); return; } // ⌃.: read the last reply aloud / stop
	// ⌃⇧P pins or unpins the file or folder open in the viewer to this chat (Ben, 2026-11-24)
	if (letter(e, 'P') && e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey) {
		const b = V.el && !V.el.hidden && V.head?.querySelector('.vpin');
		if (b) { e.preventDefault(); togglePinned('file', b.dataset.ref); return; }
		// no file open: pin or unpin the project of the focused row, else of the open chat, as a group in the list (Ben, 2026-12-02)
		const fi = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *)')].indexOf(document.activeElement), hp = document.activeElement?.closest?.('.projhead')?.dataset.project, s = hp ? { project: hp } : fi >= 0 ? S.visible?.[fi] : chatShown() ? S.sessions.find((x) => x.id === S.current) : null;
		e.preventDefault(); if (s) togglePinProject(s.project || 'Home'); else toast('Open a chat to pin its project.');
		return;
	}
	/* ⌃P pins or unpins: the row the list's keyboard focus is on, else the open conversation. ⌃⇧M (⌥⇧M too): Move to section… for that row or the open chat (js/sections.js; Ben, 2026-12-10) */ if (letter(e, 'M') && e.shiftKey && !e.metaKey && (e.ctrlKey !== e.altKey) && !POPOUT) { e.preventDefault(); if (sheetOpen) closeSheet(); const fi = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *)')].indexOf(document.activeElement); const s = fi >= 0 ? S.visible?.[fi] : chatShown() ? S.sessions.find((x) => x.id === S.current) : null; if (s?.archivedRow) toast('Unarchive it first.'); else moveToSection(s); return; }
	if (letter(e, 'P') && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
		e.preventDefault();
		const fi = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *)')].indexOf(document.activeElement); // not a shrinking fold ghost: the index is S.visible's
		const s = fi >= 0 ? S.visible?.[fi] : chatShown() ? S.sessions.find((x) => x.id === S.current) : null;
		if (s) togglePin(s); else toast('Open a chat to pin it.');
		return;
	}
	// Ctrl+X archives (Ben, 2026-11-16; Control on a Mac too, where ⌘X stays Cut). Elsewhere Ctrl+X is Cut, so with text selected in a field it cuts
	if (letter(e, 'X') && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
		const t = e.target, sel = t && 'selectionStart' in t && t.selectionStart !== t.selectionEnd;
		// a chord (Ben, 2026-11-16: "ctrl-x ctrl-x"): the first ⌃X only arms it, the second within 1.5 s archives
		const r = !sel && rowAt(), prevRow = S.xRow; if (r?.archivedRow) { e.preventDefault(); toast('Already archived.'); return; } if (r) { e.preventDefault(); if (Date.now() - (S.xArmed || 0) < 1500 && S.xRow === r.id) { S.xArmed = 0; archive(r); } else { S.xArmed = Date.now(); S.xRow = r.id; toast(`${CTRL}X again to archive`); } return; } S.xRow = null; if ((MAC || !sel) && chatShown()) { // armed on a row that lost the focus: start again on the open chat
			e.preventDefault();
			if (Date.now() - (S.xArmed || 0) < 1500 && !prevRow) { S.xArmed = 0; archiveCurrent(); }
			else if (S.current) { S.xArmed = Date.now(); toast(`${CTRL}X again to archive`); }
			else toast('Open a chat to archive it.');
			return;
		}
	}
	// Ctrl+[ on every platform (Ben, 2026-11-16: a bare [ is a character); on a Mac ⌘[ is the browser's Back, so it stays Control there too
	if (e.code === 'BracketLeft' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); toggleSidebar(); return; }
	if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); SC.sheet(); return; }
	// ⌃Esc stops the turn, the same call as the Stop button (Ben, 2026-11-23); only while that button is showing, and never counts toward Esc Esc
	if ((e.key === 'Escape' && !e.shiftKey || e.key === 'Backspace' && e.shiftKey) && e.ctrlKey && !e.metaKey && !e.altKey) { if (S.current && chatShown() && R?.workingEl?.isConnected) { e.preventDefault(); stop(); } return; }
	if (e.key === 'Escape' && !e.repeat && !e.closedSheet) {
		const now = Date.now();
		if (now - (S.lastEsc || 0) < 500 && S.current && chatShown() && R?.users.length) { S.lastEsc = 0; e.preventDefault(); rewindPicker(); return; }
		S.lastEsc = now;
	}
	if (e.key === 'Escape' && fine && !typing && !$app.classList.contains('drawer-open') && !document.activeElement?.closest?.('[data-keep-focus]')) (BD.on ? $('bd-input') : $input).focus(); // a row whose keyboard-opened menu just closed keeps it (js/row-menu-key.js)
});
$('sqk').textContent = fine ? `${CTRL}G` : ''; $('sqk').hidden = !fine;
try { if (POPOUT || localStorage.getItem('sidebar-hidden')) $app.classList.add('side-hidden'); } catch {}
$('drawer-resize').title = fine ? `Drag to resize · click to hide the sidebar (${CTRL}[)` : 'Drag to resize · double-tap to reset';
$('menu').title = `Chats (${CTRL}[)`; // the shortcut list: ? or ⌃/ anywhere, and App Settings (js/shortcuts.js)
if (fine) $('new').title = `New: a quick thought, or a chat in a project (${ALT}N for the project list)`;

/* ---------- resizable sidebar (desktop, Ben 2026-11-16): drag the right edge; width kept per browser. A click that does not drag hides
   the sidebar (Ben, 2026-11-17: "the collapse side can be clicking the edge of the pane divider"; it replaced the double-click reset) ---------- */
(() => {
	const grip = $('drawer-resize'), MIN = 240, DEF = 320, KEY = 'sidebar-width';
	const max = () => Math.max(MIN, Math.min(640, innerWidth - 420));
	const set = (w, save) => { w = Math.round(Math.min(max(), Math.max(MIN, w))); document.documentElement.style.setProperty('--side-w', w + 'px'); document.documentElement.classList.toggle('sb-narrow', innerWidth >= 900 && w < 316); document.documentElement.classList.toggle('sb-tight', innerWidth >= 900 && w < 284); if (save) try { localStorage.setItem(KEY, String(w)); } catch {} return w; };
	let saved = DEF; try { saved = Number(localStorage.getItem(KEY)) || DEF; } catch {}
	set(saved, false);
	addEventListener('resize', () => set(saved, false));
	dragEdge(grip, { dir: 1, width: () => $('drawer').getBoundingClientRect().width, set: (w, keep) => (saved = set(w, keep)), snaps: () => [DEF], reset: () => { saved = set(DEF, true); }, tap: () => toggleSidebar(true) });
	grip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSidebar(true); $('menu').focus(); return; } const d = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0; if (d) { e.preventDefault(); saved = set(saved + d, true); } });
})();
window.visualViewport?.addEventListener('resize', fit); window.visualViewport?.addEventListener('scroll', fit); addEventListener('resize', fit); addEventListener('pageshow', fit); fit(); if (window.ResizeObserver) { const box = document.createElement('div'); box.className = 'vp-watch'; box.setAttribute('aria-hidden', 'true'); document.body.append(box); new ResizeObserver(() => fit()).observe(box); } // iOS 26 shrinks the fixed layout box a moment after visualViewport, with no resize event: without this the keyboard counted twice (Quick thought sheet a keyboard above the keys, 2026-12-20; docs/features/sidebar-and-keyboard.md)

// a phone coming back from lock: if the stream went quiet, reconnect and catch up from the last seq
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') return saveDraft(); prefsSync(); loadSessions(); if (S.current && (Date.now() - S.lastBeat > 25000 || S.es?.readyState === 2)) connect(); if (S.current) seen(); });
setInterval(() => { if (document.visibilityState === 'visible' && S.current && Date.now() - S.lastBeat > 40000) connect(); }, 10000);

let feedTimer = null;
addEventListener('keydown', (e) => { if (letter(e, 'E') && e.ctrlKey && !e.metaKey && !e.altKey && $('sheet').hidden && chatShown()) { e.preventDefault(); if (!e.repeat) toggleFiles(); } }, true);
$('files').addEventListener('click', toggleFiles);
HINTS = initHints({ S, $app, wide, POPOUT, chatShown: () => chatShown(), hasFiles: chatHasFiles }); // one-time gesture pills on a phone (Ben, 2026-12-02)
/* Phone (Ben, 2026-11-17: "board and jobs should be view selectors on bottom row in mobile"): under 900 px the sidebar's
   bottom row has a Chats | Board | Jobs selector, the shown view lit. Chats leaves the board or jobs and keeps the list open. */
function syncViewSel() { $('open-chats').classList.toggle('on', !['boarding', 'jobsing', 'terming', 'vizing', 'desking', 'memming', 'mtging', 'wning'].some((c) => $app.classList.contains(c))); }
$('open-chats').addEventListener('click', () => {
	if (chatShown()) { if (!wide.matches) $app.classList.add('drawer-open'); return; }
	if (BD.on) boardBack(); else if (jobsOn()) jobsBack(); else if (memOn()) memBack(); else if (mtgOn()) mtgBack(); else if ($app.classList.contains('wning')) wnBack(); else if (VZ.on) vizBack(); else if (DK.on) deskBack(); else termBack();
	if (!wide.matches) { $app.classList.add('drawer-open'); syncDrawer(); loadSessions(); }
});
const { BD, BD_COLS, showBoard, boardBack, loadBoard, boardSoon, bdFocusBack } = initBoard({ S, $app, wide, fine, focusBox, loadSessions, openSheet, closeSheet, optBtn, md, go, focusList, syncDrawer, syncViewSel });
const { showJobs, jobsBack, loadJobs, jbSoon, newJobSheet, jobsOn } = initJobs({ openSheet, closeSheet, S, $app, $input, go, md, syncViewSel, saveDraft, loadSessions, openViewer });
const { showMtg, routeMtg, mtgOn, mtgBack, meetingsBlock } = initMeetings({ S, $app, go, openSheet, closeSheet, keyList, syncViewSel, loadSessions, openViewer, focusBox, syncTabTitle }); // #/meetings: minutes and transcripts
const { showMem, memBack, memOn } = initMemory({ meetingsBlock, S, $app, $input, go, md, openSheet, closeSheet, syncViewSel, saveDraft, loadSessions, openViewer, acctTag, focusBox }); // #/projects: each project's memory
const { TM, showTerm, termBack } = initTerm({ $app, S, go, focusBox, syncViewSel, loadSessions, openTermHere });
const { DK, showDesk, deskBack, paintDeskPill, paintDock, deskSheet } = initDesk({ $app, S, go, focusBox, syncViewSel, loadSessions, noteView, openTermHere, openSheet, closeSheet, optBtn, chatShown: () => chatShown() });
NT = initNotices({ S, TAB, go, openSheet, closeSheet, optBtn, deviceName, chatShown: () => chatShown() });
function openTermHere(sessionId, opts = null) { if (location.hash !== '#/term') history.replaceState(null, '', '#/term'); showBoard(false); showJobs(false); showMem(false); showMtg(false); showViz(false); showDesk(false); showTerm(true, opts || (sessionId ? { session: sessionId } : { fresh: true })); noteView('#/term'); chatAccent(); paintDock(); } // the chat pane is hidden now: the dock's stream goes too
const { VZ, VB, vbSync, showViz, vizBack, vizBgBox } = initViz({ $app, S, focusBox, loadSessions, wide, go, syncViewSel });
setTimeout(loadJobs, 1500);
/* the restart pill and Restart now (js/shell.js) */ if (window.buildNative?.platform === 'mac') import('/js/mac-chrome.js').then((m) => m.initMacChrome(), () => {}); else if (window.buildNative?.platform === 'windows') import('/js/win-chrome.js').then((m) => m.initWinChrome(), () => {}); /* the Mac/Windows app's title bar is the page's top bar (js/mac-chrome.js, js/win-chrome.js): loaded only there, so a browser pays no request for it */
const { RS, restartLoad, restartNowAsk } = initRestart({ closeSheet });
const { appSettingsSheet, toolsSoon, usageIn, PK, openVault, pageLink } = initSettings({ st: { get ACCENT() { return ACCENT; }, set ACCENT(v) { ACCENT = v; }, get FONT() { return FONT; }, set FONT(v) { FONT = v; }, get ACOL() { return ACOL; } },
	S, $app, wide, fine, WA, POPOUT, APPWIN, NATIVE, NV, MIC_SENS, CTRL, TAB, RS, RD, LM, ACCENTS, setFont, pickAccent, acctTag, setAcctColors, setHideScratch, setShowJobs, lmSet, popWindow, reloadApp, showLock, deviceName,
	readStop, apiKeySheet, spareSheet, signInSheet, LX, pickedModel, loadSessions, nativePost, openSheet, closeSheet, radioList, optBtn, keyList, go, keysSheet: () => SC.sheet(), vizBgBox, restartLoad, wnSettings, restartNowAsk, resetHints: () => HINTS?.resetHints() });
/* the chat's own sheets (js/chat-sheets.js): after initBoard and initSettings (BD, loadBoard, PK, appSettingsSheet), so settings gets keysSheet through a wrapper;
   what the activity, conversation and message box modules hand back goes in as wrappers too, so the order of the init calls does not matter */
const QP = { PANEL: /(^|[?&])panel=thought(&|$)/.test(location.search.slice(1)), mod: null }; if (QP.PANEL) import('/js/qt-panel.js').then((m) => { QP.mod = m.initQtPanel({ closeSheet, thoughtSheet: (...a) => thoughtSheet(...a) }); }); /* the Mac app's Quick thought panel: this page at ?panel=thought, its module loaded only then (js/qt-panel.js) */ const { renameSheet, projectSheet, newChat, thoughtSheet, settingsSheet, messageSheet } = initChatSheets({ thumbTiles, moveToSection, branchNav, popOut, fine, POPOUT, openViewer: QP.PANEL ? (...a) => (QP.mod ? QP.mod.viewer(openViewer)(...a) : openViewer(...a)) : openViewer, togglePin, popTarget, moveChat, cancelMove, S, $app, $input, go, BD, CTRL, togglePinProject, MODES, PK, openSheet, closeSheet, optBtn, keyList, radioList, appSettingsSheet, archive, unarchive, followingBox,
	loadBoard, loadSessions, markBox, openTermHere, pickedModel, renameChat, setStatus,
	contextView: (...a) => contextView(...a), messageActions: (...a) => messageActions(...a), sendText: (...a) => sendText(...a), subagentSheet: (...a) => subagentSheet(...a),
	taskOutputSheet: (...a) => taskOutputSheet(...a), toggleMeeting: (...a) => toggleMeeting(...a), bellSheet: () => NT?.bellSheet(), toggleFiles: () => toggleFiles(), deskSheet: (st) => deskSheet(st) });
/* keyboard shortcuts: the reference sheet (? ⌃/), the page keys ⌥⇧J/E/P/D/A/V and the rest (js/shortcuts.js); actions it can run by name */ const rowAt = () => { const fi = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *)')].indexOf(document.activeElement); return fi >= 0 ? S.visible?.[fi] : null; }; // the chat row the list's keyboard focus is on
const tap = (id) => () => { const b = $(id); if (b && !b.disabled) b.click(); else toast('Not available here.'); }, cur = () => S.sessions.find((x) => x.id === S.current), need = (f) => () => (S.current ? f(cur()) : toast('Open a chat first.')); const SC = initShortcuts({ MAC, POPOUT, fine, NATIVE, NV, nativePost, S, $input, $log, openSheet, closeSheet, keyList, rowAt, openById, toggleMeeting: (...a) => toggleMeeting(...a), actions: { keys: () => SC.sheet(), quick: () => thoughtSheet(S.account), newwin: () => popNew(), newchat: () => projectSheet(), search: () => focusSearch(), searchall: () => focusSearch(true), settings: () => appSettingsSheet(), sidebar: () => toggleSidebar(), toast: () => $('toast')?.querySelector('button')?.click(), board: () => (BD.on ? $('open-board').click() : go('#/board')), jobs: tap('open-jobs'), meetings: tap('open-mtg'), projects: tap('open-mem'), desktops: tap('open-desk'), agents: tap('open-viz'), term: tap('open-term'), vault: () => openVault(), whatsnew: () => go('#/whats-new'), next: () => stepSession(1), list: () => focusList(), unread: () => toggleLive(), profile: () => cycleAccount(1), pin: need(togglePin), move: need(moveToSection), rename: need(() => settingsSheet(true)), archive: need(() => archiveCurrent()), find: () => findOpen(), model: need(() => settingsSheet('model')), files: () => toggleFiles(), convo: need(() => toggleConvo()), read: need(() => readLast()), stop: need(() => stop()), popout: tap('popwin'), jump: tap('jump'), rewind: need(() => rewindPicker()), attach: tap('attach'), transcript: () => SC.intoLog(), links: () => SC.links(), meeting: () => SC.meeting(), sidechat: need(() => btwShade()), nth: () => SC.nthPick(), region: () => SC.region(1), copyreply: need(() => { const p = [...$log.querySelectorAll('.prose')].pop(); if (!p) return toast('No reply yet.'); navigator.clipboard.writeText(p.innerText.trim()).then(() => toast('Last reply copied.'), () => toast('Could not copy.')); }) } });
/* these three listeners stand here, not up with the other sidebar and header ones: they read the chat sheets' values when the script loads */
$('new').addEventListener('click', newChat); // the Quick thought box first; its chip opens the project list (js/chat-sheets.js)
// (the ⋯ button is gone, Ben 2026-11-18: "drop the ... button for now since clicking the title bar does the same thing")
$('titlebox').addEventListener('click', settingsSheet); $('meta').addEventListener('click', settingsSheet); $('mchip').addEventListener('click', settingsSheet); 
$('open-settings').addEventListener('click', appSettingsSheet);
$('failover').addEventListener('click', async () => { await appSettingsSheet(); setTimeout(() => $('spare-logins')?.scrollIntoView({ block: 'start' }), 300); });
/* The sidebar's live feed (Ben, 2026-11-19: "sometimes doesn't show new chats"). Its connection can die with no error event
   (a Mac waking from sleep with the window still visible, a phone moving between Wi-Fi, cellular and the VPN), and nothing noticed:
   the open chat's own stream has a watchdog (S.lastBeat), the feed had none, so the open chat kept working while the list froze until
   the next tab switch. Now the server's 15 s beat is watched (FEED_DEAD_MS), a network change reopens it at once, and every reopen
   after the first reloads the list, because whatever changed while it was down (a new chat, a finished one) was never announced. */
const FD = { es: null, at: 0, opened: false }, FEED_DEAD_MS = 40000;
function feed() {
	FD.es?.close();
	const es = (FD.es = new EventSource('/api/feed')); FD.at = Date.now();
	es.addEventListener('open', () => { if (FD.es !== es) return; FD.at = Date.now(); restartLoad(); if (FD.opened) loadSessions(); FD.opened = true; });
	es.onmessage = (m) => { if (FD.es !== es) return; FD.at = Date.now(); const ev = JSON.parse(m.data); if (ev.t === 'restart') return restartLoad(); if (ev.t === 'version' || ev.t === 'beat' || ev.t === 'notes') return checkVersion(ev.version, ev.notes ?? ev.id); if (ev.t === 'prefs') { if (ev.tab !== TAB) prefsIn(ev); return; } if (ev.t === 'board') return boardSoon(); if (ev.t === 'jobs') return jbSoon(); if (ev.t === 'tools') return toolsSoon(); if (ev.t === 'usage') return usageIn(ev); if (ev.t === 'notice') return NT?.showNotices(ev.items); if (ev.t === 'notice-gone') return NT?.gone(ev.sid); /* dismissed elsewhere: js/notices.js */ if (ev.t !== 'changed') return; if (BD.on) boardSoon(); clearTimeout(feedTimer); if (document.hidden || STANDALONE) return; feedTimer = setTimeout(loadSessions, 250); };
	es.onerror = async () => { if (FD.es !== es) return; es.close(); FD.es = null; if (await lockedOut()) return; setTimeout(() => { if (!FD.es) feed(); }, 3000); };
}
// reopen a feed that went quiet (only one that is meant to be open: a closed one is either retrying or locked out)
function feedCheck(ms = FEED_DEAD_MS) { if (FD.es && (FD.es.readyState === 2 || Date.now() - FD.at > ms)) feed(); }
setInterval(() => { if (document.visibilityState === 'visible') feedCheck(); }, 10000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') feedCheck(25000); });
// a new network: the old connections are probably dead even if they look open
addEventListener('online', () => { if (FD.es) feed(); if (S.current) connect(); });

$('unlock').addEventListener('click', unlock);
navigator.serviceWorker?.register('/sw.js').catch(() => {});
api('GET', '/api/me').then((me) => { S.hasPasskeys = me.hasPasskeys; setSite(me.site); paintNotFrom(); }).catch(() => {}); // paintNotFrom: build rows drawn before the name came (js/sysmsg.js)
loadSessions().then(() => { route(); feed(); if (!S.current && chatShown() && innerWidth < 900 && S.sessions.length) $app.classList.add('drawer-open'); });
// Swipe in from the left edge: pull the drawer out under the finger (phone layout). The touchstart is
// claimed (not passive, preventDefault) so iOS does not also treat it as its back gesture.
// Every view (Ben, 2026-11-30, task board: "swiping left to show the chat list should work in every view, including desktop and
// the terminal view ... without clashing with terminal input"): the Terminal, Agents and Desktops views are same-origin frames whose
// touches never reached this document, so the same handlers listen in each frame's window too (hooked on the frame's load). In a
// frame only a stroke that starts in the edge strip and goes clearly right is taken, and only once it shows that (nothing is claimed
// at touchstart), so a tap, a scroll or a selection in the terminal, a pan on the map or a touch on the remote desktop is untouched.
// Wide layout (from 900 px) with the sidebar hidden: the same rightward edge swipe on a touch screen, or a two-finger sideways swipe
// on a trackpad (wheel deltaX, anywhere, frames included), brings the sidebar back; the leftward one over the sidebar hides it.
(() => {
	const EDGE = 28, OPEN_AT = 70;
	let railTap = null, railAt = 0, railDy = 0, edgeTap = false;
	const sideScrolled = (el) => { for (; el && el !== document.body; el = el.parentElement) if (el.scrollLeft > 0 || el.matches?.('input[type=range], .thumbs, .chips')) return true; return false; };
	let filesOk = false; // a leftward swipe on the chat pulls the files pane in from the right (Ben, 2026-11-17; the pull and its settle: js/viewer-split.js initFilesPull, shared with the wide layout's)
	const drawer = $('drawer'), scrim = $('scrim');
	// a hold in the sidebar on a phone never starts a text selection (it used to select the whole page and swallow touches; the CSS does the same for engines that honour it)
	document.addEventListener('selectstart', (e) => { const t = e.target.nodeType === 1 ? e.target : e.target.parentElement; if (t && drawer.contains(t) && !t.closest('input, textarea, [contenteditable]') && matchMedia('(pointer: coarse)').matches) e.preventDefault(); });
	let x0 = null, y0 = 0, dx = 0, w = 0, mode = null; // mode: 'open' (from the edge) or 'close' (on the open drawer)
	// own compositor layers only while a finger is dragging
	const set = (px) => { drawer.style.transition = 'none'; scrim.style.transition = 'none'; drawer.style.willChange = 'transform'; scrim.style.willChange = 'opacity'; drawer.classList.toggle('dragging', px > 0); drawer.style.boxShadow = px > 0 ? '' : 'none'; drawer.style.transform = `translateX(${px - w}px)`; scrim.style.opacity = String(Math.max(0, Math.min(1, px / w))); scrim.style.pointerEvents = 'none'; };
	const clear = () => { drawer.classList.remove('dragging'); drawer.style.boxShadow = ''; for (const el of [drawer, scrim]) { el.style.willChange = ''; el.style.transition = ''; el.style.transform = ''; el.style.opacity = ''; el.style.pointerEvents = ''; } };
	let F = null, FT = null; // the frame the stroke started in (null: this document), and what the finger landed on in it
	const fx = (t) => t.clientX + (F ? F.getBoundingClientRect().left : 0); // a frame's touches are in its own coordinates
	const fy = (t) => t.clientY + (F ? F.getBoundingClientRect().top : 0);
	const blurAll = () => { document.activeElement?.blur?.(); try { F?.contentDocument?.activeElement?.blur?.(); } catch {} }; // the keyboard goes away, also from a frame
	const sideHidden = () => $app.classList.contains('side-hidden'), SB = initSidePull({ $app, drawer, toggle: (hide) => wide.matches && toggleSidebar(hide) }), ours = () => mode === 'open' || mode === 'side'; // SB: the wide sidebar under the finger (mode 'side')
	const take = (fr) => { try { FT?.dispatchEvent(new fr.contentWindow.Event('touchcancel', { bubbles: true, cancelable: true })); } catch {} }; // a stroke becomes ours: the frame it began in is told its touch was cancelled (the remote desktop would otherwise take the lift for a click or, after a hold, a right click)
	const start = (e, fr = null) => { if (x0 != null && e.touches.length === 1) cancel(); // one finger down while a stroke is still on: its lift was lost (the system took it); end it first, so a pulled pane or half-drawn drawer settles
		if ((POPOUT && (fr || wide.matches)) || e.touches.length !== 1 || !$('sheet').hidden || window.visualViewport?.scale > 1.02 || (fr ? fr.closest('#deskdock') : ownsSwipe(e.target))) return void cancel(); // a popout has no drawer, only the files pane's swipe (the wide layout's is js/viewer-split.js's); a pinch-zoomed page pans with its own swipes; a second finger ends the stroke (and any stroke whose end was lost); toasts, the chat's desktop, the viewer, dialogs and controls keep their touches (js/core.js OWN_SWIPE)
		F = fr;
		if (wide.matches) { SB.flush(); FT = fr ? e.target : null; // a touch screen at desktop width: a swipe in from the edge brings a hidden sidebar back, a swipe left on it hides it
			if (sideHidden() ? fx(e.touches[0]) <= EDGE : !fr && drawer.contains(e.target) && !e.target.closest?.('.chips, input, textarea')) { mode = sideHidden() ? 'wide' : 'widehide'; x0 = fx(e.touches[0]); y0 = fy(e.touches[0]); dx = 0; } else x0 = null;
			return;
		}
		const t = e.touches[0], open = !POPOUT && $app.classList.contains('drawer-open');
		if (fr) { // in a framed view: undecided until the finger goes clearly right (see 'edge' in move)
			if (open || fx(t) > EDGE) { x0 = null; return; }
			mode = 'edge'; x0 = fx(t); y0 = fy(t); dx = 0; filesOk = false; FT = e.target; return;
		}
		// a transcript's indent line can sit inside the edge strip on a phone: claimed here, a still tap on it folds it at touchend
		if (!POPOUT && !open && t.clientX <= EDGE) { mode = 'open'; edgeTap = true; railTap = e.target.closest?.('.rail') || null; railAt = Date.now(); railDy = 0; e.preventDefault(); }
		// anywhere else on the chat (Ben, 2026-11-16: "should work from everywhere"): undecided until the finger shows it is a
		// rightward swipe, so taps and vertical scrolling are untouched. Not while the file viewer covers the chat, and not on
		// something that is itself scrolled sideways (a wide code block or table goes back to its start first).
		else if (!open && (!document.querySelector('.viewer:not([hidden])') || ($app.classList.contains('vsplit') && e.target.closest?.('#chat'))) && !sideScrolled(e.target) && !(BD.on && BD.tab !== BD_COLS[0][0] && e.target.closest?.('#bd-cols'))) mode = 'maybe'; // on the board past its first column a sideways swipe changes column
		else if (open && !e.target.closest?.('.chips, input, textarea')) mode = 'close'; // anywhere on the open sidebar or the scrim; the filter chips keep their own sideways scroll
		else return;
		x0 = t.clientX; y0 = t.clientY; dx = 0; w = drawer.getBoundingClientRect().width;
		filesOk = mode === 'maybe' && Boolean(S.current) && !document.querySelector('.viewer:not([hidden])') && chatShown() && Boolean(e.target.closest?.('#chat')) && !leftScrollable(e.target);
	};
	const move = (e, fr = null) => {
		if (x0 == null || fr !== F) return; if (e.touches.length > 1) return cancel();
		if (RG.lock) { if (mode === 'side') return cancel(); if (mode === 'close' || mode === 'widehide') { x0 = null; mode = null; clear(); } return; } // a row is held, swiped or dragged
		const t = e.touches[0]; dx = fx(t) - x0;
		if (mode === 'wide' || mode === 'widehide') { // undecided until it goes clearly the sidebar's way; then the sidebar follows it, as on a phone
			const sg = mode === 'wide' ? 1 : -1, dy = Math.abs(fy(t) - y0);
			if (dx * sg < -10 || (dy > 10 && dy > Math.abs(dx))) { x0 = null; mode = null; return; } // the other way, or a scroll
			if (!along(dx * sg, dy, 14, 1.5)) return;
			mode = 'side'; x0 += 14 * sg; dx -= 14 * sg; take(fr); clearTimeout(wT); wpull = 0; SB.begin(e.timeStamp, Boolean(fr)); // (focus stays where it was: no keyboard in the way here)
		}
		if (mode === 'side') { if (e.cancelable) e.preventDefault(); if (fr) e.stopPropagation(); SB.move(dx, e.timeStamp); return; }
		if (mode === 'edge') {
			const dy = Math.abs(fy(t) - y0);
			if (dx < -10 || (dy > 10 && dy > Math.abs(dx))) { x0 = null; mode = null; return; } // the frame's own touch (a scroll, a drag left)
			if (!(along(dx, dy, 14, 1.5) && e.cancelable)) return;
			mode = 'open'; x0 = fx(t); dx = 0; blurAll(); take(fr); // from here the drawer follows the finger, and the frame sees no more of the stroke
		}
		if (fr && mode === 'open') e.stopPropagation();
		if (edgeTap) railDy = Math.max(railDy, Math.abs(t.clientY - y0));
		if (mode === 'maybe') {
			const dy = Math.abs(t.clientY - y0);
			if (filesOk && along(-dx, dy, 14, 1.5) && e.cancelable) { // leftward: the files pane follows the finger in
				mode = 'files'; x0 = t.clientX; dx = 0; document.activeElement?.blur?.(); filesPull.begin(e.timeStamp);
				e.preventDefault(); return;
			}
			if ((!filesOk && dx < -10) || (POPOUT && dx > 10) || (dy > 10 && dy > Math.abs(dx))) { x0 = null; mode = null; return; } // leftward with no pane to pull, rightward with no drawer, or a scroll
			if (dx < 0) return;
			if (along(dx, dy, 14, 1.5) && e.cancelable) { mode = 'open'; x0 = t.clientX; dx = 0; blurAll(); } else return; // from here the drawer follows the finger
		}
		if (mode === 'files') { e.preventDefault(); filesPull.move(dx, e.timeStamp); return; }
		if (mode === 'close' && Math.abs(t.clientY - y0) > Math.abs(dx) && Math.abs(dx) < 12) { x0 = null; mode = null; clear(); return; } // a scroll, not a swipe (clear(): a drag that had already moved the drawer left it stuck half-drawn)
		if (mode === 'open') { e.preventDefault(); set(Math.max(0, Math.min(w, dx))); }
		else if (dx < -12) { e.preventDefault(); set(Math.max(0, w + dx)); }
	};
	document.addEventListener('touchstart', (e) => { start(e); if (x0 != null && !F) followTouch(e, move, end); }, { passive: false }); // the touched line may be redrawn mid-stroke (gesture.js followTouch)
	document.addEventListener('touchmove', (e) => move(e), { passive: false });
	const end = (e, fr = null) => {
		if (x0 == null || fr !== F) return; x0 = null; F = null; FT = null;
		if (mode === 'side') { mode = null; SB.end(e?.timeStamp ?? performance.now(), e?.type === 'touchend'); return; } // only a real lift counts (a touch the system cancelled is not a swipe)
		if (mode === 'edge' || mode === 'wide' || mode === 'widehide') { mode = null; return; } // never became a swipe
		if (mode === 'files') { mode = null; filesPull.end(e?.timeStamp ?? 0, e?.type === 'touchend'); return; } // open or back out by distance and flick
		// the list refresh waits for the .22 s settle (2026-11-17, perf pass 2): its fetch + repaint landed on the release frames
		if (mode === 'open' && edgeTap && e?.type === 'touchend' && Math.abs(dx) < 8 && railDy < 8 && Date.now() - railAt < 500) {
			if (railTap?.isConnected) railFold(railTap);
			else { // the touchstart's preventDefault cancelled the click: give a still tap its target back (architecture review, 2026-11-25)
				const c = e.changedTouches?.[0], el = c && document.elementFromPoint(c.clientX, c.clientY)?.closest('button, a, summary, input, textarea, [role=button]');
				if (el && !el.disabled) { if (el.matches('input, textarea')) el.focus(); else el.click(); }
			}
		}
		railTap = null; edgeTap = false;
		if (mode === 'open') { clear(); if (dx > OPEN_AT) { $app.classList.add('drawer-open'); setTimeout(loadSessions, 260); } }
		else if (mode === 'close') { clear(); if (dx < -OPEN_AT) $app.classList.remove('drawer-open'); }
		syncDrawer(); mode = null;
	};
	document.addEventListener('touchend', (e) => end(e)); document.addEventListener('touchcancel', (e) => end(e)); const cancel = () => { if (x0 != null) { dx = 0; end({ type: 'touchcancel' }, F); } }; document.addEventListener('touchstart', (e) => { if (e.touches.length > 1) cancel(); }, { capture: true, passive: true }); // a pinch: the stroke given up, nothing done (capture: a table's pinch stops its touches bubbling)
	// Trackpad (wide layout): a two-finger sideways swipe. Natural scrolling: fingers to the right = deltaX < 0 = show the hidden
	// sidebar (anywhere); fingers to the left over the sidebar = hide it. Mostly sideways (twice the vertical), 120 px within one
	// gesture (events less than 250 ms apart), then the rest of that gesture (its momentum) is ignored. Not on something that would
	// itself scroll that way (a wide code block not at its start, the filter chips), never with ⌃ (a pinch).
	// The remote desktop's frames are left out: a sideways scroll there is the remote machine's.
	const WS = wheelStroke(); let wdone = false, wside = false, wleft = false; // wleft: began over something that scrolls left (decided once, at its start); WS: the gesture's sums (js/gesture.js), 250 ms apart = a new gesture
	let wpull = 0, wT = 0; const wend = () => { clearTimeout(wT); wpull = 0; SB.end(performance.now(), Math.abs(WS.x) >= WS.y * 2, 120 - GRAB, false); }, GRAB = 24; // wpull: the sidebar is following this gesture (±1, the fingers' way); 120 px in all count, judged when the wheel falls quiet; a scroll after all: back it goes. RG.side: the time of its last event, no row takes them (js/row-wheel.js)
	const wheel = (e, fr = null) => { if (Date.now() - RG.side < GAP_MS) RG.side = Date.now();
		if (wpull) { if (e.ctrlKey) return; clearTimeout(wT); if (!SB.on) { wpull = 0; return; } WS.fresh(); WS.add(e, innerWidth); SB.move(-WS.x - GRAB * wpull, e.timeStamp); if (SB.full || WS.y > Math.abs(WS.x)) wend(); else wT = setTimeout(wend, WHEEL_IDLE_MS); return; }
		if (!(POPOUT || wide.matches) || e.ctrlKey || !$('sheet').hidden || fr?.closest('#deskview, #deskdock') || e.defaultPrevented || ownsSwipe(e.target)) return; // claimed (a toast's or the viewer's swipe), or over one of theirs (js/core.js OWN_SWIPE)
		if (WS.fresh()) { wdone = false; wside = sideScrolled(e.target); wleft = leftScrollable(e.target); } // judged where the gesture starts: a block scrolled back to its start mid-gesture still counts as scrolling
		if (wdone) return;
		WS.add(e, innerWidth); const wx = WS.x, wy = WS.y;
		if (Math.abs(wx) < GRAB || Math.abs(wx) < wy * 2) return;
		const show = wx < 0;
		if (!POPOUT && (show ? sideHidden() && !wside : !sideHidden() && !fr && !wside && drawer.contains(e.target))) { SB.flush(); if (sideHidden() !== show || RG.lock || mode === 'side') return; wdone = true; RG.side = Date.now(); wpull = show ? 1 : -1; SB.begin(e.timeStamp); SB.move(-wx - GRAB * wpull, e.timeStamp); wT = setTimeout(wend, WHEEL_IDLE_MS); return; }
		if (Math.abs(wx) < 120) return;
		wdone = true; if (!show && !fr && !wside && !drawer.contains(e.target)) filesSwipe(e.target, () => !chatShown() || wleft); // fingers left over the chat: the files pane (initViewer filesSwipe: the same toggleFiles as the button; not with a viewer open or a sideways-scrolling block under the pointer; Ben, 2026-12-08)
	};
	document.addEventListener('wheel', (e) => wheel(e), { passive: true });
	// the framed views: the same handlers in each frame's window, (re)attached whenever a frame loads
	const hooked = new WeakSet();
	const hook = (fr) => {
		let fw, doc; try { fw = fr.contentWindow; doc = fw?.document; if (!doc || hooked.has(doc)) return; } catch { return; } // not same-origin: leave it
		hooked.add(doc); // by document: a frame's contentWindow stays the same object when it reloads, its listeners do not
		const o = { capture: true, passive: false }; // capture: decided before the frame's own handlers see the move
		fw.addEventListener('touchstart', (e) => start(e, fr), o);
		fw.addEventListener('touchmove', (e) => move(e, fr), o);
		fw.addEventListener('pointermove', (e) => { if (F === fr && ours() && e.pointerType === 'touch') e.stopPropagation(); }, true); // the Agents map pans on pointer events: not while the drawer follows the finger
		const fend = (e) => { if (!e.isTrusted) return; if (F === fr && ours()) e.stopPropagation(); end(e, fr); }; // a claimed stroke's lift never reaches the frame (it had its touchcancel)
		fw.addEventListener('touchend', fend, true); fw.addEventListener('touchcancel', fend, true);
		fw.addEventListener('wheel', (e) => wheel(e, fr), { capture: true, passive: true });
	};
	const FRAMED = '#termview iframe, #vizview iframe, #deskview iframe, #deskdock iframe';
	document.addEventListener('load', (e) => { if (e.target.matches?.(FRAMED)) hook(e.target); }, true);
	for (const fr of document.querySelectorAll(FRAMED)) hook(fr);
})();


/* The views row in the sidebar foot (Jobs; Board while shown): icon buttons on every width since 2026-11-30 (Ben: "it should just be
   a timer icon like mobile"), no disclosure menu. On a phone a long press shows an icon's label (title attributes never show on touch). */
(() => {
	const vm = document.getElementById('viewmenu'); if (!vm) return;
	const phone = matchMedia('(max-width: 899px)');
	// long press on a phone icon shows its label (title attributes never show on touch)
	let lp = null, tip = null, tipT = null;
	const hideTip = () => { clearTimeout(lp); clearTimeout(tipT); if (tip) { tip.remove(); tip = null; } };
	vm.addEventListener('touchstart', (e) => {
		const b = e.target.closest('.vm-pop .boardbtn'); if (!b || !phone.matches) return;
		hideTip(); lp = setTimeout(() => { const r = b.getBoundingClientRect(); tip = document.createElement('div'); tip.className = 'vtip'; tip.textContent = b.getAttribute('aria-label') || b.title; tip.style.left = Math.min(Math.max(r.left + r.width / 2, 40), innerWidth - 40) + 'px'; tip.style.top = (r.top - 6) + 'px'; document.body.append(tip); b.dataset.lp = '1'; tipT = setTimeout(hideTip, 1500); }, 450);
	}, { passive: true });
	for (const ev of ['touchend', 'touchcancel', 'touchmove']) vm.addEventListener(ev, () => { clearTimeout(lp); setTimeout(() => vm.querySelectorAll('[data-lp]').forEach((x) => delete x.dataset.lp), 400); }, { passive: true });
	vm.addEventListener('click', (e) => { const b = e.target.closest('.vm-pop .boardbtn'); if (b && b.dataset.lp) { delete b.dataset.lp; e.stopPropagation(); e.preventDefault(); } }, true);
})();
