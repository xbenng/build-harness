// The open chat's session: the stream (connect), older stretches (loadOlder, loadAllOlder), status frames (setStatus and the header),
// the jump anchor, suggestions, openSession, branches, seen and stop. Moved verbatim out of app.js (wave 3): `R` and `stuck` are reached
// as `app.R` and `app.stuck`; what a later init returns comes in as a wrapper (so do checkVersion and lockedOut, from js/shell.js).
import { $, h, api, ago, toast, fail, userRe, fitHeight } from '/js/core.js';
import { headPill, onApi, usd } from '/js/apicost.js'; import { prChip, handChip, paintSideTasks } from '/js/turn-cards.js';
import { noteMark, headIdent, headFolder, folderColor } from '/js/marks.js';
import { tagPair, foreignTag } from '/js/row-parts.js'; import { ctxGauge, ctxTok, ctxFor } from '/js/activity.js';
import { bareModel, shortModel as shortModelOf, headLabel } from '/js/model-label.js'; import { icon } from '/js/icons.js'; import { headWake } from '/js/wake-marks.js';
export function initSession(ctx) {
const { app, S, $app, $log, $input, fine, go, focusBox, syncPopwin, syncTabTitle, acctTag, chatAccent,
	END, GEN, GLIDE, endMark, endReset, closeGroup, closeLive, liveText, paintStep, setOpen, startThink, thinkText, newR, render, resetRender, revealLate, revealLog, scrollDown, paintJump, paintWorking, noteFollows,
	filesFollow, filesShown, filesSoon, pinsFollow, msgPinMarks, inlObserver, paintHeld, qBarSoon, qReconcile, qShowCard, qres, SP, spAnchor, spDig, spFind, spOldest, spPlace, spRestore, spSave, hcNote, hcSave, hcSoon, openCached, pfCancel, viewerFollow,
	chatShown, checkVersion, lockedOut, hideSlash, btwFollow, loadDraft, saveDraft, paintComposer, paintThumbs, markChanged, paintSessions, paintTasks, newChat, syncConvo, syncMeeting, paintDeskPill } = ctx;
async function loadOlder() {
	if (!S.older || S.olderBusy || !S.current || !app.R || app.R.catching || Date.now() < (S.olderWait || 0)) return;
	S.olderBusy = true; const id = S.current, epoch = S.epoch, before = S.older;
	try {
		const d = await api('GET', `/api/sessions/${id}/older?before=${before}&epoch=${epoch}`);
		if (S.current !== id || S.epoch !== epoch || S.older !== before || app.R.catching) return;
		const live = app.R, box = document.createElement('div');
		app.R = newR(); app.R.target = box; app.R.older = true; app.R.catching = true; app.R.userIdx = d.older ? 1 : 0;
		try { for (const ev of d.events) { try { render(ev); } catch (e) { console.warn('older event', e); } } closeLive(); closeGroup(); }
		finally { const old = app.R; app.R = live; app.R.users = old.users.concat(app.R.users); for (const [k, f] of old.files) if (!app.R.files.has(k)) app.R.files.set(k, f); for (const [k, f] of old.cards) if (!app.R.cards.has(k)) app.R.cards.set(k, f); for (const [k, f] of old.anas) if (!app.R.anas.has(k)) app.R.anas.set(k, f); } // cards too: a later answer must still find its card
		const fromEnd = $log.scrollHeight - $log.scrollTop;
		msgPinMarks(box); $log.prepend(...box.childNodes);
		qReconcile(S.status, true); // its cards went to the dock: only the ones still waiting may stay
		$log.scrollTop = $log.scrollHeight - fromEnd; // the same lines stay under the reader
		if (END.top != null) { GEN.n++; endMark(); } // everything moved down by what came in above: the records of where blocks sit start again
		if (JA.el && !JA.anim) JA.pos = posIn(JA.el); // already kept in place: the jump anchor must not shift it a second time
		S.older = d.older; S.olderFails = 0; $log.classList.toggle('has-older', !!S.older);
		if (filesShown()) filesSoon();
		paintBranches(); // a branch point in the stretch just drawn gets its ‹ › (it used to arrive with the background fill)
	} catch (e) {
		// 6. a rebuilt log (409): stop asking; the stream's next start-over brings the right stretch. Anything else: wait 3 s before asking again
		if (/history changed/i.test(e.message || '')) { S.older = 0; $log.classList.remove('has-older'); } else { console.warn('older history', e); S.olderFails = (S.olderFails || 0) + 1; S.olderWait = Date.now() + 3000 * Math.min(S.olderFails, 10); } // backs off
	}
	finally { S.olderBusy = false; }
	if (S.older && S.current === id && $log.scrollTop < 900) setTimeout(loadOlder, 30); // still near the top: keep filling now
}
$log.addEventListener('scroll', () => { if (S.older && $log.scrollTop < 900) loadOlder(); }, { passive: true });
$log.addEventListener('scroll', () => { if ($log.querySelector('.qdock') || !$('qbar').hidden) qBarSoon(); }, { passive: true }); // the question bar (paintQBar)
addEventListener('resize', () => qBarSoon());
for (const t of ['wheel', 'touchstart', 'touchmove']) $log.addEventListener(t, () => { S.scrollAt = performance.now(); }, { passive: true }); // his own gestures only, not the page's own scrolling
/* No background fill any more (Ben, 2026-11-19, after Safari reloaded build for using too much memory: "stop loading the whole
   transcript by itself; load older parts on scroll-up, find, or the files pane"). From 2026-11-18 until then every stretch followed
   by itself, so every long chat ended up whole on the page. Now an older stretch comes in only near the top (scroll-up, or a chat
   shorter than the screen), for ⌃F and the rewind picker (loadAllOlder()); the files pane asks the server about the part not drawn
   (chatRefs(), GET …/refs). */
async function loadAllOlder() { // every stretch still on the server (⌃F, files pane, rewind picker)
	const id = S.current;
	// a chat just switched to may not know yet whether there is more (hello not in): give it a few seconds to find out
	for (let t = 0; t < 50 && S.current === id && !S.older && (!S.shown || app.R?.catching); t++) await new Promise((r) => setTimeout(r, 100));
	for (let i = 0, stuck = 0; i < 200 && S.older && S.current === id && stuck < 40; i++) {
		while (S.olderBusy || app.R?.catching || Date.now() < (S.olderWait || 0)) { await new Promise((r) => setTimeout(r, 60)); if (S.current !== id) return; }
		const before = S.older; if (!before) return; await loadOlder();
		if (S.older === before) { stuck++; await new Promise((r) => setTimeout(r, 100)); } else stuck = 0; // a refused or failed stretch is asked again, not given up on
	}
}
function connect() {
	const id = S.current; if (!id) return;
	S.es?.close();
	const es = (S.es = new EventSource(`/api/sessions/${id}/events?after=${S.seq}&epoch=${S.epoch}&tail=1`));
	S.lastBeat = Date.now();
	es.onmessage = (m) => {
		if (S.es !== es) return;
		S.lastBeat = Date.now(); S.retry = 0;
		const ev = JSON.parse(m.data);
		if (ev.t === 'beat') return checkVersion(ev.version, ev.notes);
		if (ev.t === 'hello') { checkVersion(ev.version); if (S.current) loadSuggests(S.current); /* a suggestion that came in while the stream was down */
			if (ev.reset || !app.R) { // starting over: behind a cached copy that is on screen, the fresh one is built off screen and swapped in at caughtup
				if (S.shown && $log.children.length) { app.R = newR(); app.R.target = document.createElement('div'); } else resetRender();
				S.older = ev.older || 0; app.R.userIdx = S.older ? 1 : 0; S.cacheEv = []; S.cacheOlder = S.older; S.cacheMid = false;
				qres(true); // the replay brings every answer again
			}
			app.R.catching = true; S.epoch = ev.epoch; S.projectName = ev.project; if (ev.models?.length) S.models = ev.models; app.R.partial = ev.partial; setStatus(ev.status); return; }
		if (ev.t === 'caughtup') {
			const first = !S.caught, keep = !first && !app.stuck && S.shown ? spAnchor() : null; S.caught = true; // a reconnect (phone back from the background) keeps his spot
			if (app.R.target) { // a fresh copy built off screen replaces the cached one: what checked isConnected while it was built gets its turn now
				const box = app.R.target; app.R.target = null; $log.replaceChildren(...box.childNodes); endReset();
				if (inlObserver) for (const w of $log.querySelectorAll('.inlwait')) if (w.parentElement?._load) inlObserver.observe(w.parentElement);
				qReconcile(S.status, true); // a stale card from the history leaves the dock before it can take the focus
				const qf = [...$log.querySelectorAll('.qform')].pop(), a = document.activeElement;
				if (fine && qf && (a === document.body || !a || (a === $input && !$input.value.trim()))) requestAnimationFrame(() => (qf._focus ? qf._focus(false) : qf.querySelector('.qopt')?.focus({ preventScroll: true }))); // _focus: the question on screen (a restored draft may be on question 2)
			}
			app.R.catching = false; S.shown = true; $log.classList.toggle('has-older', !!S.older);
			qReconcile(S.status, true);
			// a turn under way when the page connected: its steps open as they would have, and the thinking in flight resumes
			if (app.R.group && S.status?.state === 'running') { app.R.group.auto = true; setOpen(app.R.group, true); }
			if (app.R.partial?.thinking || app.R.partial?.tokens) { const T = startThink(); T.step.since = app.R.partial.since || Date.now(); T.step.tokens = app.R.partial.tokens || 0; if (app.R.partial.thinking) thinkText(app.R.partial.thinking); paintStep(T.step); }
			if (app.R.partial?.text) { if (app.R.live) app.R.live.buf = ''; liveText(app.R.partial.text); }
			app.R.partial = null; if (!$log.children.length) welcome(); paintWorking();
			if (first && S.deep?.id === S.current) { const ref = S.deep.ref; revealLog(); itemLand(ref); } // a link to one of its messages (js/item-links.js)
			else if (first) { if (!spRestore(true)) { scrollDown(true); revealLog(); } } // opening the chat: its saved spot, else the end
			else { const el = keep && !keep.end ? spFind(keep.at) : null; if (el) spPlace(el, keep.off); else if (keep && !keep.end && S.older && spOldest() > keep.at) { SP.want = keep; SP.wantId = S.current; app.stuck = false; SP.quiet = SP.placedAt = performance.now(); $log.scrollTop = 0; paintJump(); spDig(S.current, keep); } else scrollDown(true); revealLog(); } // a rebuilt log draws less: fetch back up to his spot
			if (filesShown()) filesSoon(); hcSoon(); if (S.older && $log.scrollHeight < $log.clientHeight + 900) loadOlder(); return;
		}
		if (ev.t === 'status') return setStatus(ev.status);
		if (ev.seq) { S.seq = ev.seq; hcNote(ev); }
		if (app.R.welcome) { app.R.welcome = false; $log.replaceChildren(); }
		render(ev);
	};
	es.onerror = async () => {
		if (S.es !== es) return; es.close();
		if (await lockedOut()) return;
		const gone = await fetch(`/api/sessions/${id}`).then((r) => r.status === 404).catch(() => false);
		if (S.es !== es) return;
		if (gone) { S.es = null; toast('That chat no longer exists.'); go('#/', { replace: true }); return; } // its view-history entry becomes home
		S.retry = Math.min(S.retry + 1, 6);
		if (S.retry > 1) $('sub').textContent = 'reconnecting…';
		setTimeout(() => { if (S.es === es) connect(); }, 400 * S.retry);
	};
}
/* The home pane with no chat open (Ben 2026-12-02 design review, P2-7): on a wide screen the sidebar is already beside it, so it lists what
   needs him and what is working, from the rows the sidebar already has (S.sessions, no new call), plus New. The phone's home is the sidebar. */
function paintHome() {
	if (S.current || app.R?.welcome) return; // a chat is open, or the new-session welcome is up
	const wideScr = matchMedia('(min-width: 900px)').matches, cur = $log.firstChild;
	if (!wideScr) { if (!cur || !cur.classList?.contains('welcome')) $log.replaceChildren(h('div', { class: 'welcome' }, h('b', null, 'Build'), 'Pick a chat from the menu, or start a new one.', h('div', { class: 'mt-4' }, h('button', { class: 'primary', type: 'button', onclick: newChat }, 'New chat')))); return; }
	const rows = (S.sessions || []).filter((r) => !r.job && !r.archivedRow);
	const need = rows.filter((r) => r.state === 'requires_action' || r.asks || (r.unread && r.state !== 'running')), work = rows.filter((r) => r.state === 'running' && !need.includes(r));
	const row = (r, why) => h('button', { class: 'home-row', type: 'button', onclick: () => go(`#/s/${r.id}`) }, h('span', { class: 'dot ' + r.state }), h('span', { class: 'hn' }, r.title || 'New chat'), h('span', { class: 'sub' }, [r.project || 'Home', why].filter(Boolean).join(' · ')));
	const sect = (name, list, why) => list.length ? h('div', { class: 'home-sec' }, h('h3', null, name), ...list.slice(0, 5).map((r) => row(r, why(r))), list.length > 5 ? h('div', { class: 'sub' }, `and ${list.length - 5} more in the sidebar`) : null) : null;
	const sig = JSON.stringify([need.map((r) => [r.id, r.title, r.state, r.asks, r.unread, r.project]), work.map((r) => [r.id, r.title, r.project])]);
	if (cur?.dataset?.sig === sig) return;
	const box = h('div', { class: 'welcome home', 'data-sig': sig }, h('b', null, 'Build'),
		sect('Needs you', need, (r) => (r.state === 'requires_action' || r.asks ? 'waiting for you' : 'unread')), sect('Working now', work, () => 'working'),
		need.length || work.length ? null : h('p', { class: 'sub' }, 'Nothing needs you.'),
		h('div', { class: 'mt-4' }, h('button', { class: 'primary', type: 'button', onclick: newChat }, 'New chat')));
	$log.replaceChildren(box);
}
function welcome() { app.R.welcome = true; $log.replaceChildren(h('div', { class: 'welcome' }, h('b', null, S.projectName ? `New chat in ${S.projectName}` : 'Build'), 'Say what you want to build or fix. Attach screenshots or PDFs with ＋.')); }

// The "question / secret waiting" chips above the message box (Ben, 2026-11-27: "clicking the pinned bar … should scroll up to it, not
// only when clicking the arrow"; "sometimes it doesn't scroll up because the chat keeps locking to the bottom"). A tap anywhere on the
// chip brings the card up, and the jump lets go of the end: `stuck` was left on, so on a phone (a tap is not a reading-up gesture) the
// next change in the transcript (a streaming step, a timer, a picture) put the view back at the bottom mid-scroll, and the smooth
// scroll's own first event, still within 32 px of the end, turned following back on (SP.quiet: only his own wheel or touch after this
// may re-stick it). A card in a stretch not drawn yet is fetched first (an open question card then lands in the dock, the end of the
// chat, where qShowCard follows the end again). Otherwise nothing pulls the view back down until he scrolls to the end.
async function showAbove(sel, focusSel) {
	const id = S.current;
	let el = $log.querySelector(sel);
	for (let i = 0; !el && i < 60 && S.older && S.current === id; i++) { // the card is older than what the page has drawn
		while (S.olderBusy || app.R?.catching) { await new Promise((r) => setTimeout(r, 60)); if (S.current !== id) return; }
		const before = S.older; await loadOlder(); el = $log.querySelector(sel);
		if (S.older === before && !el) await new Promise((r) => setTimeout(r, 150));
	}
	if (!el || S.current !== id) return; // nothing to show: the chat keeps following as it was
	if (el.closest('.qdock')) { await new Promise(requestAnimationFrame); qShowCard(el); return; } // a docked card is the end of the chat: show it there and follow again, as the Answer bar does
	const pos = posIn(el), ch = $log.clientHeight, max = $log.scrollHeight - ch;
	jumpTo(el, Math.min(max, Math.max(0, el.offsetHeight > ch - 24 ? pos - 12 : pos - (ch - el.offsetHeight) / 2))); // centred, or its top for a tall one
	if (focusSel) el.querySelector(focusSel)?.focus({ preventScroll: true });
}
// The jump and its anchor (Ben, 2026-11-27: "make that jump break the lock-to-bottom scroll, so the chat stays where it was sent").
// jumpTo() lets go of the end (stuck off, END cleared, SP.quiet so the scroll's own events cannot re-stick it) and slides to `top` with
// its own animation, whose target moves with the card: the browser's smooth scroll, restarted for every message a working chat adds,
// eased in again each time and crawled. Then the card is kept where the jump put it while the chat changes around it (new messages
// going in above the dock, a picture loading, an older stretch drawn above). It lets go when he scrolls himself (wheel, finger drag,
// scroll keys, the scrollbar), the view follows the end again, the chat changes or the card goes. Kept up from the transcript's own
// changes (the MutationObserver below), so it costs nothing while the chat is quiet. Used by showAbove and by qShowCard short of the end.
const JA = { el: null, pos: 0, id: '', anim: 0, at: 0 };
function posIn(el) { return $log.scrollTop + el.getBoundingClientRect().top - $log.getBoundingClientRect().top; } // where it is in the transcript, wherever it is scrolled
function jumpTo(el, top) {
	app.stuck = false; END.top = null; GEN.n++; SP.quiet = performance.now(); paintJump();
	const a = ++JA.anim, t0 = performance.now(), p0 = posIn(el), from = $log.scrollTop - p0, to = top - p0; // both relative to the card, so content going in above it mid-slide moves the whole slide with it
	Object.assign(JA, { el, pos: p0, id: S.current, at: t0 });
	const dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Math.min(520, 220 + Math.abs(to - from) / 25);
	const step = () => {
		if (JA.anim !== a) return;
		if (JA.el !== el || app.stuck || !el.isConnected) { JA.anim = 0; return; }
		const t = dur ? Math.min(1, (performance.now() - t0) / dur) : 1, e = 1 - (1 - t) ** 3, p = posIn(el);
		SP.quiet = performance.now(); $log.scrollTop = Math.min($log.scrollHeight - $log.clientHeight, Math.max(0, p + from + (to - from) * e));
		JA.pos = posIn(el);
		if (t < 1) requestAnimationFrame(step); else { JA.anim = 0; paintJump(); }
	};
	step();
}
function anchorFix() {
	const el = JA.el; if (!el || JA.anim) return; // mid-slide the slide itself follows the card
	if (app.stuck || !el.isConnected || S.current !== JA.id) { JA.el = null; return; }
	const d = posIn(el) - JA.pos; if (Math.abs(d) < 1) return;
	SP.quiet = performance.now(); $log.scrollTop += d; JA.pos = posIn(el);
}
{
	const drop = () => { JA.el = null; JA.anim = 0; };
	$log.addEventListener('wheel', () => { if (performance.now() - (JA.at || 0) > 300) drop(); }, { passive: true }); // not a trackpad's coasting tail right after the tap
	$log.addEventListener('touchmove', drop, { passive: true });
	// any key or press outside the card (the scrollbar, a fold above it, ⌃F, ↑ from the message box, the rewind picker…) hands the view
	// back to him; inside the card (picking an option, typing an answer) it stays held
	for (const t of ['keydown', 'pointerdown']) document.addEventListener(t, (e) => { if (JA.el && !JA.el.contains(e.target)) drop(); }, true);
	let raf = 0; const soon = () => { if (JA.el && !raf) raf = requestAnimationFrame(() => { raf = 0; anchorFix(); }); };
	new MutationObserver(soon).observe($log, { childList: true, subtree: true, characterData: true });
	$log.addEventListener('load', soon, true); $log.addEventListener('toggle', soon, true);
}
// Header squeeze order (Ben 2026-12-02 design review): model and context never shrink; the folder keeps 8 characters (CSS min-width: 8ch; a shorter name keeps all of itself, .short);
// when the line still does not fit, the chip's profile word leaves it (.tight; no dot in the header, Ben 2026-12-03: the tooltip still
// names it), and only then does the folder shrink further (in .tight the folder has no 8-character floor, so the chip never clips it).
let fitKey = '';
function fitHead(force) {
	const sub = $('sub'), tp = sub.querySelector('.tagpair.s0'); if (!tp) { fitKey = ''; return; }
	const key = `${$('titlebox').clientWidth}|${sub.textContent}|${tp.textContent}`; if (!force && key === fitKey) return;
	tp.classList.remove('tight', 'gone'); if (tp.scrollWidth > tp.clientWidth + 1) tp.classList.add('tight'); // the folder's 8 characters (or a short name whole) no longer fit beside the profile: the profile goes and the folder may shrink (with one profile, only the latter)
	const pj = tp.querySelector('.tag:last-child'); if (pj && pj.scrollWidth > pj.clientWidth + 1 && pj.clientWidth < 3 * parseFloat(getComputedStyle(pj).fontSize)) tp.classList.add('gone'); // a stub of a letter or two says nothing: no chip (its tooltip and the chat's sheet still name both)
	fitKey = key;
}
if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitHead()).observe($('titlebox'));
// the title on the header's own centre line (Ben, 2026-12-03): both side columns are as wide as the wider side (the menu button, or the
// buttons on the right), so a long title shrinks evenly instead of drifting off centre (app.css #top --hside). When that would leave
// the title less than HEAD_MIN (a narrow header: the files pane or a docked desktop beside the chat, a phone with the meeting and
// desktop pills), the sides go back to their own widths and the title takes the room between them, off centre but readable.
const HEAD_MIN = 200;
function sides() {
	const top = $('top'), m = $('menu'), a = top?.querySelector('.hacts'); if (!a) return;
	const side = Math.ceil(Math.max(m?.offsetWidth || 0, a.offsetWidth)), cs = getComputedStyle(top);
	const room = top.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2 * (parseFloat(cs.columnGap) || 0) - 2 * side;
	const v = room >= HEAD_MIN ? side + 'px' : 'auto'; if (top.style.getPropertyValue('--hside') !== v) { top.style.setProperty('--hside', v); top.classList.toggle('hcenter', v !== 'auto'); } // .hcenter: centred (tests read it)
}
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(sides); ro.observe($('top')); ro.observe($('menu')); ro.observe($('top').querySelector('.hacts')); }
function setStatus(st) {
	const fresh = st !== S.status; // a repaint of the same status must not put back a mark the list has since changed
	S.status = st; paintSideTasks(st); // the suggested side tasks' cards (js/turn-cards.js)
	if (fresh) { S.statusAt = performance.now(); if (app.R && !app.R.catching) qReconcile(st); }
	if (app.R) { app.R.activity = st.activity || null; app.R.turnSince = st.since || null; } // the server's word on the phase and the turn's start
	const row = S.sessions.find((s) => s.id === st.id);
	/* a new name shows at once (Ben, 2026-12-21: "can you make the chat title more responsive?"): a rename (his, /rename, or the automatic
	   topic title) reaches this page first in the chat's status, while the list row kept the old name until the feed's list reload came in
	   (250 ms debounce plus the list's rebuild). A title that changed between two statuses of this chat wins over the row and is written
	   into the row, so the sidebar shows it too. The first status after opening still defers to the row (the transcript's own name). */
	const prevT = S.stTitle?.id === st.id ? S.stTitle.t : undefined; S.stTitle = { id: st.id, t: st.title };
	if (row && st.title && prevT !== undefined && prevT !== st.title && (row.title === prevT || (prevT == null && !row.job))) { row.title = st.title; paintSessions(); } // a row that showed the old status name, or a chat's first name (no title before; a job's row has its own form of the name)
	$('title').textContent = row?.title || st.title || 'New chat'; syncTabTitle(); // the list's title is the transcript's own first, so a /rename in Claude Code shows here too
	// no status word in the header (Ben, 2026-12-01: "remove all the status words in header"); the spinner, dot and cards say it. #sub[data-state] keeps the state for tests.
	if (fresh && st.state === 'idle' && S.prevRunning === st.id) document.dispatchEvent(new CustomEvent('focus-return', { detail: { take: false } })); // a turn ended: the cursor back in the box if it was lost (js/focus.js)
	if (st.state === 'running' || st.state === 'requires_action') S.prevRunning = st.id; else S.prevRunning = null; // an approval wait is still the same turn
	document.documentElement.classList.toggle('chatbusy', st.state === 'running'); // Shine's moving line under the header
	if (fresh && 'mark' in st && noteMark(st.id, st.mark)) markChanged(st.id);
	chatAccent();
	window.buildTaps?.status?.(st); // the open chat's sounds (js/chat-sounds.js), when on
	paintTasks(st); syncConvo(st); syncMeeting(st); filesFollow(); pinsFollow(); noteFollows(st); paintDeskPill(st); headWake($('twake'), st); // the clock after the title while wake-ups wait (js/wake-marks.js)
	// question cards waiting for him that do not hold the chat (Ben, 2026-11-19): the chat goes on, so the card scrolls away; this finds it
	const nq = Math.max(0, (st.asks || 0) - (st.secrets || 0)); // st.asks counts secret forms too (lib/chat.mjs openAsks)
	// …unless its card is in the dock at the bottom of the chat: then the bar (paintQBar) stands in for it while it is out of view
	const asksChip = nq && !$log.querySelector('.qdock > .qcard') ? h('div', { class: 'qitem qasks', title: 'Show the question', onclick: () => showAbove('.qcard', '.qopt') }, h('span', null, nq === 1 ? 'A question is waiting for your answer' : `${nq} questions are waiting for your answers`),
		h('button', { type: 'button', class: 'qshow', 'aria-label': 'Show the question', title: 'Show the question' }, icon('up', 18))) : null;
	paintHeld(st);
	qBarSoon();
	const secretChip = st.secrets ? h('div', { class: 'qitem qasks', title: 'Show the form', onclick: () => showAbove('.scard:has(.sfield)', '.sfield:not(.suser)') }, h('span', null, st.secrets === 1 ? 'Claude is waiting for a secret from you' : `Claude is waiting for ${st.secrets} secrets from you`),
		h('button', { type: 'button', class: 'qshow', 'aria-label': 'Show the form', title: 'Show the form' }, icon('up', 18))) : null;
	// approval and plan cards Claude is held on (Ben, 2026-12-01: "a jump-to bar when Claude is asking for permission, similar to the
	// existing bars for questions and secrets"): st.approvals (lib/chat.mjs status), the oldest first. Nothing takes the focus: a stray
	// Enter must not approve anything.
	const apv = Array.isArray(st.approvals) ? st.approvals : [], ap0 = apv[0];
	const apText = apv.length > 1 ? `${apv.length} approvals are waiting for you` : ap0?.kind === 'plan' ? 'Claude\'s plan is waiting for your approval' : ap0?.danger ? 'Claude needs your OK for something on your danger list' : 'Claude is asking permission';
	const permChip = ap0 ? h('div', { class: 'qitem qasks qperm' + (apv.some((a) => a.danger) ? ' danger' : ''), title: 'Show the request', onclick: () => showAbove(`.pcard[data-req="${CSS.escape(ap0.id)}"]`) }, h('span', null, apText),
		h('button', { type: 'button', class: 'qshow', 'aria-label': 'Show the request', title: 'Show the request' }, icon('up', 18))) : null;
	// build's own queue (View.queued): "Sent after this reply" while a turn runs, "Goes next, stopping this turn" for a preempt or ⤒ (`cut`); a message already inside the running turn shows its state under its bubble instead (js/transcript.js deliveryFlag)
	$('queue').replaceChildren(...(permChip ? [permChip] : []), ...(asksChip ? [asksChip] : []), ...(secretChip ? [secretChip] : []), ...st.queued.map((q, qi) => h('div', { class: 'qitem' + (q.reason === 'held' ? ' held' : ''), title: qi === 0 && fine ? 'Enter on an empty message box sends this one now' : null },
		h('span', null, (q.reason === 'slot' ? 'Waiting for a free slot: ' : q.reason === 'restart' ? 'After the update restart: ' : q.reason === 'held' ? 'Not sent: ' : q.cut && st.state === 'running' ? 'Goes next, stopping this turn: ' : st.state === 'running' || st.state === 'requires_action' ? 'Sent after this reply: ' : 'Queued: ') + (new RegExp(`^${userRe()} (answered|declined to answer) your question card`).test(q.text || '') ? 'your reply to the question card' : /^\S.{0,60}? (saved the secret|cancelled the secret form) \[/.test(q.text || '') ? 'the note that you saved or cancelled the secret form' : q.text || [q.images ? `${q.images} image(s)` : null, q.files ? `${q.files} PDF(s)` : null].filter(Boolean).join(', '))),
		q.reason === 'held' || q.reason === 'restart' ? h('button', { type: 'button', 'aria-label': q.reason === 'restart' ? 'Send now anyway; the restart waits for it' : 'Send this message now', title: q.reason === 'restart' ? 'Send now anyway (the restart waits for it)' : 'Send now', onclick: () => api('POST', `/api/sessions/${st.id}/unqueue`, { id: q.id, send: true, anyway: q.reason === 'restart' }).catch(fail) }, '↑') : null,
		// jump the queue (Ben, 2026-11-18): stop the running turn and send this one next, ahead of the others
		(q.reason === 'after' || q.reason === 'slot' || !q.reason) && !q.cut && st.state === 'running' ? h('button', { type: 'button', class: 'qjump', 'aria-label': 'Jump the queue: stop the current turn and send this now', title: 'Jump the queue: stop the current turn and send this now', onclick: () => api('POST', `/api/sessions/${st.id}/jump`, { id: q.id }).catch(fail) }, '⤒') : null,
		h('button', { type: 'button', 'aria-label': 'Remove', onclick: () => api('POST', `/api/sessions/${st.id}/unqueue`, { id: q.id }).catch(fail) }, icon('close', 18)))));
	const model = headModel(st.model).name + (st.effort ? ` (${st.effort} effort)` : '') + (st.ultracode ? ', ultracode' : ''), mode = MODES[st.mode]?.short || st.mode;
	cardInfo = { model, mode: MODES[st.mode]?.name || mode }; cardMod?.then((m) => m?.refreshCard({ st, ...cardInfo })); // the context card, if shown (above)
	$('meta').textContent = [model, mode, st.context ? ctxGauge(ctxFor(st.context, st.compact))?.words : null, st.payer ? `paid by the ${st.payerKind === 'api' ? 'API key' : 'spare login'} "${st.payer}"` : null, onApi(st, S.api) || st.apiSpent ? `${usd(st.apiSpent)} on API keys so far` : null].filter(Boolean).join(' · ');
	// the chat's header bar (Ben, 2026-11-17: "put the model info and context info in the top of the chat bar"): under the
	// title, project · state on the left part (shortened first on a narrow screen), then model and context, which always show;
	// the context share turns amber at 75 % and red at 90 %. The chip in the message box and the line under it are gone.
	const g = ctxGauge(ctxFor(st.context, st.compact)), pct = g?.pct; // the share of the auto-compact point (js/activity.js ctxGauge), coloured as the usage bars' pace
	// the profile (Ben, 2026-11-18, only with more than one) and the folder first, as the sidebar rows' chip (2026-12-01); then the state
	const acct = foreignTag(st) || (S.accounts.length > 1 && st.account ? acctTag(st.account) : null), pn = S.projectName || '', where = acct || pn ? Object.assign(tagPair(acct, pn, pn ? folderColor(pn) : null), { title: [st.foreignAccount ? acct.title : acct ? `Profile (Claude account): ${st.account}` : null, pn ? `Folder: ${pn}` : null].filter(Boolean).join('. ') }) : ''; if (where) { where.classList.add('s0'); where.querySelector('.projtag')?.classList.toggle('short', pn.length <= 8); } // a short folder name: its own width, no 8ch floor (app.css)
	headFolder(folderColor(pn || row?.project || 'Home')); // the folder's glow and edge on the header's identicon, as on its sidebar row (Home chats are "Home" there too)
	const hm = headModel(st.model, st.effort); $('sub').dataset.state = st.state; cardInfo.dflt = Boolean(hm.isDefault);
	$('sub').replaceChildren(where, h('span', { class: 's1' }),
		h('span', { class: 's2', title: '' }, hm.text, // title '': the context card replaces the title box's tooltip here
			pct != null ? h('span', { class: `ctx h-${g.level}`, role: 'img', style: `--p:${Math.min(100, pct)}${g.color ? `;color:${g.color}` : ''}`, 'aria-label': g.words }) : null, pct >= 60 ? h('span', { class: 'ctxn', style: g.color ? `color:${g.color}` : null }, ctxTok(st.context.used)) : null, // a ring, not the words (Ben, 2026-12-01); its tokens beside it from 60 % of the auto-compact point (2026-12-13)
			headPill(st, S.api), prChip(st.pr), handChip(st.handedFrom))); // handChip: the chat this one carries on (lib/handoff.mjs). prChip: a pull request linked to the chat (js/turn-cards.js). headPill: a spare login or API key paying; in API usage mode what the chat has cost (js/apicost.js)
	$('titlebox').title = `${$('meta').textContent}. Model and chat settings`;
	// phones: the same line as a chip inside the message box (the line under it is hidden there), model + context only
	const chip = $('mchip'); chip.textContent = [hm.text, pct != null ? `${pct}%` : null].filter(Boolean).join(' · ');
	chip.title = $('meta').textContent; chip.setAttribute('aria-label', `${$('meta').textContent}. Model and chat settings`);
	fitHead(true);
	if (app.R) paintWorking();
	paintComposer();
}
const MODES = {
	bypassPermissions: { short: 'runs freely', name: 'Run freely', desc: 'No permission prompts.' },
	auto: { short: 'auto mode', name: 'Auto mode', desc: 'Claude Code decides what is safe to run without asking.' },
	acceptEdits: { short: 'asks before commands', name: 'Edits allowed', desc: 'File edits go through. Commands ask first.' },
	default: { short: 'asks before acting', name: 'Ask first', desc: 'Asks before edits and commands.' },
	plan: { short: 'plan mode, read only', name: 'Plan mode', desc: 'Reads and plans. Changes nothing until you approve the plan.' }
};
// Which picker row a session is on: the row Sean picked (by its alias, "opus[1m]"), else the first row
// that resolves to the model the process reported, else Default when nothing was ever picked.
function pickedModel(models, st) {
	const key = st.chosen; // a pick from this sheet only; nothing picked = the Default row, whatever the session is running on
	if (!key) return models.findIndex((m) => m.value === 'default');
	const byValue = models.findIndex((m) => bareModel(m.value) === bareModel(key));
	return byValue >= 0 ? byValue : models.findIndex((m) => m.resolvedModel && bareModel(m.resolvedModel) === bareModel(key));
}
const shortModel = (m) => shortModelOf(S.models, m);
const headModel = (m, effort) => headLabel(S.models, m, effort);

/* Suggested messages from a chat's public link (Ben, 2026-11-18: "allow chat suggestions that may be approved by me"): a card per
   waiting suggestion above the message box. Send puts the text in as his own message, Edit lets him change it first, Dismiss drops
   it; nothing reaches Claude otherwise. The list comes with the chat (GET …/suggestions) and live as {t:'suggest'} on its stream. */
function loadSuggests(id) { api('GET', `/api/sessions/${id}/suggestions`).then((r) => { if (S.current === id) paintSuggests(r.items || []); }, () => {}); }
const SUGG_EXP = new Set(); // suggestion ids whose whole text Ben has shown
function paintSuggests(items) {
	for (const k of [...SUGG_EXP]) if (!items.some((x) => x.id === k)) SUGG_EXP.delete(k);
	const box = $('suggests'); if (!box) return;
	const id = S.current, open = new Map([...box.querySelectorAll('.sugg.editing')].map((c) => [c.dataset.id, c.querySelector('textarea')?.value]));
	box.replaceChildren(...items.map((x) => {
		const ta = h('textarea', { class: 'qother', rows: '3', 'aria-label': 'Edit the suggestion', hidden: true }); ta.value = open.get(x.id) ?? x.text;
		// a long suggestion shows its first lines and "N more"; Send stays disabled until it is expanded, so no hidden part goes out as Ben's words (architecture review, 2026-11-25)
		const lines = x.text.split('\n'), long = lines.length > 6 || x.text.length > 600;
		const head = lines.slice(0, 6).join('\n').slice(0, 600), more = lines.length > 6 ? `${lines.length - 6} more lines` : `${x.text.length - head.length} more characters`;
		// exp = the whole text has been shown (kept per suggestion id across repaints); an open editor counts only because its textarea is grown to show everything
		const text = h('div', { class: 'stext' }), card = h('div', { class: 'sugg' + (open.has(x.id) ? ' editing' : ''), 'data-id': x.id });
		const showAll = h('button', { class: 'btn sm', type: 'button', onclick: () => { SUGG_EXP.add(x.id); sync(); } }, `… ${more}: show all`);
		const grow = () => fitHeight(ta, $('composer')); // the suggestions sit in the message box's footer: hold it while measuring (core.js)
		const sync = () => {
			const ed = card.classList.contains('editing'), exp = !long || SUGG_EXP.has(x.id);
			text.textContent = exp ? x.text : head; text.hidden = ed; ta.hidden = !ed; showAll.hidden = exp || ed; send.disabled = !(exp || ed); send.title = send.disabled ? 'Show all of it first' : '';
			edit.textContent = ed ? 'Cancel edit' : 'Edit'; if (ed) { grow(); requestAnimationFrame(grow); }
		};
		ta.addEventListener('input', grow);
		const send = h('button', { class: 'btn sm go', type: 'button', onclick: () => act({ action: 'send', text: card.classList.contains('editing') ? ta.value : x.text }, 'Sent to Claude.') }, 'Send');
		const act = async (body, msg) => { for (const b of card.querySelectorAll('button')) b.disabled = true; try { await api('POST', `/api/sessions/${id}/suggestions`, { id: x.id, ...body }); toast(msg); card.remove(); box.hidden = !box.childElementCount; } catch (e) { fail(e); for (const b of card.querySelectorAll('button')) b.disabled = false; sync(); } };
		const edit = h('button', { class: 'btn sm', type: 'button', onclick: () => { const on = !card.classList.contains('editing'); card.classList.toggle('editing', on); if (!on) ta.value = x.text; sync(); if (on) ta.focus(); } }, 'Edit');
		card.append(h('div', { class: 'shead' }, h('b', null, x.name || 'Someone'), ` suggested from the public link · ${ago(x.at)}${long ? ` · ${lines.length} lines, ${x.text.length} characters` : ''}`), text, showAll, ta,
			h('div', { class: 'row' }, send, edit,
				h('button', { class: 'btn sm', type: 'button', onclick: () => act({ action: 'dismiss' }, 'Dismissed.') }, 'Dismiss')));
		sync(); return card;
	}), items.length > 1 ? h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', onclick: (e) => { e.target.disabled = true; api('POST', `/api/sessions/${id}/suggestions`, { action: 'dismiss-all' }).then((r) => toast(`Dismissed ${r.dismissed}.`), fail); } }, `Dismiss all ${items.length}`)) : null);
	box.hidden = !items.length;
}

// a link to one item of a chat (#/s/<id>/<ref>, app.js routeTo sets S.deep): js/item-links.js, loaded the first time one is opened
let ILM = null; const itemMod = () => (ILM ||= import('/js/item-links.js').catch((e) => { ILM = null; throw e; }));
function itemLand(ref) { S.deep = null; itemMod().then((m) => m.land(ref, { S, $log, app, paintJump, loadOlder }), (e) => toast(`Could not open that link: ${e.message}`)); }
function openSession(id) {
	if (S.current === id && S.es) { seen(); return focusBox(); }
	if (S.current && S.current !== id) spSave();
	{ const row = id && S.sessions.find((r) => r.id === id); SP.want = (id && !row?.convo && !(S.convoTap && Date.now() - S.convoTap < 6000) && SP.map.get(id)) || null; } // a spoken conversation follows the end
	SP.wantId = id || ''; SP.hold = null; SP.quiet = 0; SP.placedAt = 0;
	saveDraft(); if (S.current && S.current !== id) hcSave(); if (id) pfCancel(id);
	if (S.current) S.filesBy.set(S.current, S.files); // attachments wait with their session, like the draft does
	const vfFrom = S.current; // the file viewer follows each chat (js/viewer-split.js): this one's is kept, that one's shown, once S.current is the new chat
	cardReset(); S.es?.close(); S.es = null; S.current = id; S.epoch = ''; S.seq = 0; S.status = null; paintDeskPill(null); headWake($('twake'), null); S.projectName = ''; /* the new chat's hello names its project */ document.documentElement.classList.remove('chatbusy'); S.commands = []; S.files = (id && S.filesBy.get(id)) || []; paintThumbs();
	if (vfFrom !== id) viewerFollow?.(vfFrom, id);
	syncConvo(null); syncMeeting(null); hideSlash(); btwFollow?.(); app.stuck = true; $('jump').hidden = true; $('jump').classList.remove('glow'); $('meta').textContent = ''; $('mchip').textContent = ''; $('bgbar').hidden = true; $('queue').replaceChildren(); paintSuggests([]);
	resetRender(); $('title').textContent = (id && S.sessions.find((s) => s.id === id)?.title) || ''; S.stTitle = null; $('sub').textContent = ''; headIdent(id); headFolder(id ? folderColor(S.sessions.find((s) => s.id === id)?.project || 'Home') : null); syncPopwin(); // the row's name at once, not a blank until the stream's hello
	// opening a chat jumps to its end (Ben, 2026-11-17: "selecting new chat still scrolls through whole transcript on mobile. it should just
	// jump to bottom"): on a phone the history arrives in pieces over a second or so and the view followed each piece down, so the
	// transcript scrolled past. The pane stays hidden until the history is in and pinned (`caughtup`, at most 3 s), then shows at the end.
	clearTimeout(S.revealT); $log.classList.toggle('loading', !!id); S.openAt = Date.now(); if (id) S.revealT = setTimeout(revealLate, 3000);
	chatAccent(); GLIDE.quietUntil = performance.now() + 1500; // the open chat's accent; no glide while it settles
	if (!id) { paintHome(); $('title').textContent = 'Build'; paintComposer(); paintSessions(); return; }
	S.shown = false; S.caught = false; S.older = 0; S.olderFails = 0; S.olderWait = 0; S.cacheEv = []; S.cacheOlder = 0; S.cacheMid = false; $log.classList.remove('has-older');
	loadDraft(); openCached(id); seen(); paintSessions(); loadSuggests(id); loadBranches(id);
	focusBox(); // a reload or any other way in lands in the message box (Ben, 2026-11-16)
	$app.classList.remove('drawer-open');
}
/* Branches (Ben, 2026-11-19): a rewind opens a new chat that shares the history before the message; GET /branches names the
   messages where chats split and who shares each. A strip under the header lists them (‹ 2/3 › switches), and the message
   itself carries the same control when it is on screen. */
function branchNav(pt, here) {
	const i = Math.max(0, pt.members.findIndex((m) => m.id === here)), n = pt.members.length;
	const to = (j) => go(`#/s/${pt.members[(j + n) % n].id}`);
	return h('span', { class: 'brnav', title: pt.members.map((m, j) => `${j + 1}. ${m.title}`).join('\n') },
		h('button', { type: 'button', 'aria-label': 'Previous branch', onclick: (e) => { e.stopPropagation(); to(i - 1); } }, '‹'),
		h('span', { class: 'brn' }, `${i + 1}/${n}`),
		h('button', { type: 'button', 'aria-label': 'Next branch', onclick: (e) => { e.stopPropagation(); to(i + 1); } }, '›'));
}
async function loadBranches(id) {
	S.branches = null; paintBranches();
	if (!id) return;
	try { const b = await api('GET', `/api/sessions/${id}/branches`); if (S.current !== id) return; S.branches = b; } catch { return; }
	paintBranches(); for (const t of [800, 2500]) setTimeout(() => S.current === id && paintBranches(), t);
}
function paintBranches() {
	const bar = $('brbar'); if (!bar) return;
	for (const el of $log.querySelectorAll('.brnav.inl')) el.remove();
	const b = S.branches, pts = b?.points || [];
	const rows = [];
	// the strip under the header shows only when THIS chat is a branch (Ben, 2026-12-07: "don't always show" the branching); the original
	// chat has the control on the branched message itself and a Branches section in its settings sheet (js/chat-sheets.js)
	for (const pt of pts) {
		const el = pt.uuid && $log.querySelector(`.user[data-uuid="${pt.uuid}"]`);
		if (el) { const nav = branchNav(pt, b.here); nav.classList.add('inl'); el.append(nav); }
		const sib = pt.members.filter((m) => m.id !== b.here).map((m) => m.title).join(', ');
		if (pt.members[0]?.id === b.here) continue;
		rows.push(h('div', { class: 'brrow' }, h('span', { class: 'brico' }, '⑂'), h('span', { class: 'brtxt' }, `Branch at message ${pt.k + 1}`, h('small', null, ` · also: ${sib}`)), branchNav(pt, b.here)));
	}
	bar.replaceChildren(...rows); bar.hidden = !rows.length;
}
// the context card (Ben, 2026-12-14: "mousing over the ring and model should disclose a floating card overviewing context"; js/ctx-card.js,
// loaded on first use): hover 500 ms on the header's model and ring or the phone's model chip, the focused title button at once, a long press
// on touch (whose click then does not open the sheet). Four listeners at boot; the press's own (move, up, click, menu) only while pressing,
// Esc and focusout while the card shows (js/ctx-card.js). The anchor is found again by selector, as setStatus rebuilds the header.
let cardMod = null, cardInfo = null, hoverEl = null, hoverT = 0, cardGen = 0; // cardGen: a reset cancels an open still loading the module
const CARD_AT = '#sub .s2, #mchip', cardEl = (t) => (t?.nodeType === 1 ? t : t?.parentElement)?.closest?.(CARD_AT);
const anchorOf = (el) => (el?.id === 'mchip' ? () => $('mchip') : () => $('sub').querySelector('.s2'));
const card = () => (cardMod ||= import('/js/ctx-card.js').catch(() => { cardMod = null; return null; }));
const openCard = (el, how, gen = cardGen) => (S.status && cardInfo ? card().then((m) => { if (!m || gen !== cardGen || !anchorOf(el)()?.isConnected) return false; m.showCard(anchorOf(el), { st: S.status, ...cardInfo }, how); return true; }) : Promise.resolve(false));
const hideCard = (only) => cardMod?.then((m) => m && (!only || m.cardHow() === only) && m.hideCard(only === 'hover' ? 150 : 0));
const cardReset = () => { cardGen++; clearTimeout(hoverT); hoverEl = null; hideCard(); }; // a chat switch, a click on the model
document.addEventListener('pointerover', (e) => {
	if (e.pointerType !== 'mouse') return; const el = cardEl(e.target); if (!el || el === hoverEl) return; // moving among its own parts
	hoverEl = el; clearTimeout(hoverT); hoverT = setTimeout(() => openCard(el, 'hover'), 500);
	cardMod?.then((m) => { if (m?.cardShown()) { clearTimeout(hoverT); openCard(el, 'hover'); } }); // one already up: no wait
});
document.addEventListener('pointerout', (e) => { if (e.pointerType !== 'mouse') return; const el = cardEl(e.target); if (el && !el.contains(e.relatedTarget) && !cardEl(e.relatedTarget)) { hoverEl = null; clearTimeout(hoverT); hideCard('hover'); } });
document.addEventListener('focusin', (e) => { if (e.target.id === 'titlebox' && e.target.matches(':focus-visible') && $('sub').offsetParent) openCard($('sub').querySelector('.s2'), 'focus'); });
document.addEventListener('pointerdown', (e) => {
	const el = cardEl(e.target);
	if (e.pointerType === 'mouse') { if (el) { cardReset(); hoverEl = el; } return; } // a click opens the sheet: no card on top of it, nor again until the pointer leaves
	hideCard('touch'); if (!el) return;
	const at0 = [e.clientX, e.clientY], ac = new AbortController(), o = { capture: true, signal: ac.signal }; let shown = false;
	const t = setTimeout(() => openCard(el, 'touch').then((ok) => { shown = ok; }), 450), cap = setTimeout(() => ac.abort(), 10_000); // shown only when a card did show; cap: a press that never ends
	const end = () => { clearTimeout(t); clearTimeout(cap); if (!shown) ac.abort(); else setTimeout(() => ac.abort(), 600); }; // a shown card keeps the click guard a moment
	document.addEventListener('pointermove', (m) => { if (!shown && Math.hypot(m.clientX - at0[0], m.clientY - at0[1]) > 10) end(); }, o);
	document.addEventListener('pointerup', end, o); document.addEventListener('pointercancel', end, o);
	document.addEventListener('click', (c) => { if (shown && cardEl(c.target)) { c.preventDefault(); c.stopPropagation(); } ac.abort(); }, o); // the long press showed the card: no settings sheet
	document.addEventListener('contextmenu', (c) => c.preventDefault(), o); // the phone's own long-press menu, only during this press
}, true);
let seenTimer = null;
function seen() { clearTimeout(seenTimer); if (!chatShown()) return; seenTimer = setTimeout(() => S.current && chatShown() && api('POST', `/api/sessions/${S.current}/seen`, {}).catch(() => {}), 400); }
async function stop() { try { await api('POST', `/api/sessions/${S.current}/interrupt`, {}); } catch (e) { fail(e); } }
return { paintHome, loadOlder, loadAllOlder, connect, welcome, showAbove, JA, posIn, jumpTo, anchorFix, setStatus, MODES, bareModel, pickedModel, shortModel, loadSuggests, SUGG_EXP, paintSuggests, openSession, branchNav, loadBranches, paintBranches, seen, stop, itemLand };
}
