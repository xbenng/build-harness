// The sidebar (Ben, 2026-11-16 on): the conversation list (paintSessions, reconcile, the FLIP slide, previews, the living marks, rows),
// row gestures and pin order, the row menu, the search box and its server round trips, the filter chips, list focus, Brody's pocket,
// openById / stepSession / archiveCurrent / toggleSidebar, and the settings sheet's Mark box. Moved verbatim out of app.js (Stage 5 of
// the architecture roadmap, wave 2) like composer.js: pure helpers come from core.js, the chat marks from marks.js, the app-level
// pieces it needs are handed in by app.js (ctx). `BD` and `CTRL` (declared further down in app.js) are read through `app` getters, and
// `ACCENT_OVER` (a `let` app.js reassigns) is set through its setter. The global keyboard map stays in app.js and calls in through what initSidebar returns.
import { $, h, api, ago, trunc, toast, fail, splitJobHits, jobHitsLine } from '/js/core.js'; import { initSidebarJump } from '/js/sidebar-jump.js'; import { kl } from '/js/keys.js';
import { payerMark, apiBit } from '/js/apicost.js';
import { initRowDrag } from '/js/row-drag.js'; import { initRowMenuKey } from '/js/row-menu-key.js'; import { initMoveChat, moveWord } from '/js/move-chat.js';
import { rowParts } from '/js/row-parts.js'; import { iconSvg } from '/js/icons.js'; import { inlineMd } from '/js/inline-md.js'; import { initPinnedProjects } from '/js/pinned-projects.js'; import { initSidebarDrag } from '/js/sidebar-drag.js'; import { initCalmOrder } from '/js/calm-order.js'; import { initRowWheel } from '/js/row-wheel.js'; import { initFoldMotion, foldChev } from '/js/fold-motion.js'; import { initSections } from '/js/sections.js'; import { wakeBit, wakeSig, wakeMenuItem } from '/js/wake-marks.js';
import { MARKS, IDENT_HUES, identicon, identHue, identHash, identCells, identUrl, identColor, hexHue, hslHex, noteMark, headIdent, folderColor, folderIdent } from '/js/marks.js';
export function initSidebar(ctx) {
const { app, S, $app, $input, POPOUT, wide, fine, acctStyle, acctTag, chatAccent, closeSheet, keyList, go, openViewer, loadSessions, pfObserver, pfTop, popOut, popTarget, prefetch, syncDrawer, setShowJobs, convoOn, convoMark, renameSheet, renameChat, bdFocusBack, setStatus, setPinnedProjects, openSheet } = ctx; const FM = initFoldMotion(); // js/fold-motion.js: a fold toggled by a click opens and shuts with the Cascade
const HOLD_MS = 420, ARM_MS = 6000, { moveChat, cancelMove } = initMoveChat({ S, setStatus, loadSessions }); // js/move-chat.js
const CO = initCalmOrder({ S, box: $('sessions'), shown: () => (wide.matches ? !$app.classList.contains('side-hidden') : $app.classList.contains('drawer-open') || $('drawer').classList.contains('dragging')), urgent: (s) => isAttn(s), repaint: () => paintSessions() }); /* js/calm-order.js: streaming chats do not keep jumping (CALM.SETTLE_MS) */ const RG = { on: null, lock: false, repaint: false, swallow: 0, tok: 0, touchAt: 0 }; // row gestures, see rowMenu() below
function paintSessions(force = false) {
	if (RG.on && performance.now() - RG.at < 15000) { RG.repaint = true; return; } CO.note(); // a finger (or the mouse) is on a row: its element must not be rebuilt or moved under it; then the calm order's rank times (js/calm-order.js)
	// Ben, 2026-11-06: both Claude accounts in one list; account chips first, then project chips for that account (the first account
	// chip says "All" since 2026-11-30, was "Everyone": the row also holds the status chip, and it has to fit a 320 px sidebar)
	const inAcct = S.sessions.filter((s) => !S.account || s.account === S.account);
	// job runs (Ben, 2026-11-29): a project made only of hidden runs gets no chip
	const projects = [...new Set(inAcct.filter((s) => S.showJobs || !isJob(s) || keepJob(s)).map((s) => s.project || 'Home'))]; // a chat with no folder name is Home, as its group and tag say (so "Show only this project" works for Home)
	if (S.project && !projects.includes(S.project)) S.project = '';
	// two rows (Ben, 2026-11-16): accounts on top, projects for that account below; each row scrolls sideways on its own
	const acctChips = S.accounts.length > 1 ? [h('button', { class: 'chip-f' + (S.account || S.live ? '' : ' on'), type: 'button', title: `Every account, every chat · ${kl('⌃] next profile, ⌃⇧] previous')}`, onclick: () => { S.account = ''; S.live = false; paintSessions(); } }, 'All'), ...S.accounts.map((a) => h('button', { class: 'chip-f acctchip acct-' + a + (S.account === a ? ' on' : ''), style: acctStyle(a), type: 'button', title: `${a} only · ${kl('⌃] next profile, ⌃⇧] previous')}`, onclick: () => { S.account = S.account === a ? '' : a; paintSessions(); } }, a))] : [];
	// the status chip (Ben, 2026-11-30: "a button to filter by unread/waiting or active with a counter ... preserve height utilization ...
	// don't need the jobs button"): at the end of the account row where ⏱ Jobs was (job runs: App Settings, or the Recent label's button).
	// It counts the chats that need him (unread, waiting) and the working ones, and lists only those while on (S.live).
	const live = liveCount(inAcct.filter((s) => !S.project || (s.project || 'Home') === S.project));
	acctChips.push(h('button', { class: 'chip-f stchip' + (S.live ? ' on' : ''), type: 'button', 'aria-pressed': String(Boolean(S.live)), 'aria-label': `Show only chats that need you or are working: ${live.attn} unread or waiting, ${live.active} working`, title: (S.live ? 'Show every chat' : 'Show only unread, waiting and working chats') + ` (${live.attn} unread or waiting, ${live.active} working) · ${kl('⌃U')}`, onclick: () => setLive() },
		h('span', { class: 'stn attn' + (live.attn ? '' : ' zero') }, h('i'), String(live.attn)), h('span', { class: 'stn active' + (live.active ? '' : ' zero') }, h('i'), String(live.active))));
	const projChips = projects.length > 1 ? [h('button', { class: 'chip-f' + (S.project ? '' : ' on'), type: 'button', onclick: () => pickProject('') }, 'All'), ...projects.map((p) => h('button', { class: 'chip-f pchip' + (S.project === p ? ' on' : ''), type: 'button', style: folderColor(p) ? '--fc:' + folderColor(p) : null, onclick: () => pickProject(S.project === p ? '' : p) }, p))] : [];
	// the chips are rebuilt on every paint: the keyboard's place on them (see chipKeys) is put back, and each row is one Tab stop
	const cf = document.activeElement?.classList?.contains('chip-f') ? { box: document.activeElement.parentElement.id, text: document.activeElement.textContent, st: document.activeElement.classList.contains('stchip') } : null;
	for (const row of [acctChips, projChips]) for (const c of row) c.tabIndex = c.classList.contains('on') && !c.classList.contains('stchip') ? 0 : -1;
	if (acctChips.length && !acctChips.some((c) => c.tabIndex === 0)) acctChips[0].tabIndex = 0; // one Tab stop always: the status chip alone (one account), or All while only the status filter is on
	// ...but only when they would draw differently: replacing ~40 chips on every feed event restyled the drawer each time
	const chipSig = (cs) => cs.map((c) => c.className + '\x1f' + c.textContent + '\x1f' + (c.getAttribute('style') || '') + '\x1f' + (c.getAttribute('aria-label') || '')).join('\x1e'); // the label: the status chip's counts with a separator ("1","20" and "12","0" read the same as text)
	const popen = Boolean(S.projOpen) && projChips.length > 0; // the folder row shows only while its drop-down is open (below)
	for (const [box, cs] of [[$('chips-acct'), acctChips], [$('chips'), projChips]]) {
		const sig = chipSig(cs);
		if (box.dataset.sig !== sig || box.children.length !== cs.length) { box.replaceChildren(...cs); box.dataset.sig = sig; }
		const hide = !cs.length || (box.id === 'chips' && !popen);
		if (box.hidden !== hide) box.hidden = hide;
	}
	// the folder row is a drop-down (Ben, 2026-11-30: "make the project level filtering accessible via drop down or disclosure menu.
	// don't need to be shown all the time"): the folder button beside the search box opens it; a pick closes it, and the button then
	// carries the chosen folder's name, so a filter in force is never out of sight
	const pb = $('projbtn');
	if (pb.hidden !== !projChips.length) pb.hidden = !projChips.length;
	if (pb.classList.contains('on') !== Boolean(S.project)) pb.classList.toggle('on', Boolean(S.project));
	if (pb.classList.contains('open') !== popen) pb.classList.toggle('open', popen);
	if (pb.getAttribute('aria-expanded') !== String(popen)) pb.setAttribute('aria-expanded', String(popen));
	const pname = S.project || '', ptitle = (popen ? 'Hide folders' : 'Filter by folder') + (pname ? ` (now: ${pname})` : '');
	if (pb.lastElementChild.textContent !== pname) pb.lastElementChild.textContent = pname;
	if (pb.title !== ptitle) { pb.title = ptitle; pb.setAttribute('aria-label', ptitle); }
	if (cf) { const box = $(cf.box); (box.hidden ? (cf.box === 'chips' && !pb.hidden ? pb : $('sq')) : (cf.st ? box.querySelector('.stchip') : [...box.children].find((c) => c.textContent === cf.text)) || box.querySelector('.on') || box.firstChild)?.focus({ preventScroll: true }); }
	// with the drawer closed, the menu button is the only hint that another session wants attention
	const others = S.sessions.filter((s) => s.id !== S.current);
	$('menu').classList.toggle('needs', others.some((s) => s.state === 'requires_action' || s.asks));
	$('menu').classList.toggle('news', others.some((s) => s.unread));
	let rows = inAcct.filter((s) => !S.project || (s.project || 'Home') === S.project); const sectOn = !(S.q || '').trim() && !S.live && !S.project && S.sections.length > 0, inSect = sectOn ? SX.members(inAcct) : null; if (inSect?.size) rows = rows.filter((s) => !inSect.has(s.id)); // his own sections (js/sections.js; Ben, 2026-12-10): a filed chat shows in its section only, so it leaves Pinned, the groups, the job runs and Recent
	// job runs (Ben, 2026-11-29: "their own section so they don't clutter the main chat feed", hidden by default): out of the flat list,
	// into the Scheduled runs section when it is shown. A pinned run, the open one, or one waiting for him stays a normal row.
	const all = rows, jobRuns = rows.filter((s) => isJob(s) && !keepJob(s));
	if (jobRuns.length) { const out = new Set(jobRuns); rows = rows.filter((s) => !out.has(s)); }
	// Scratch chats hidden unless pinned (2026-11-18, shared setting `hideScratch`): not when the Scratch chip is chosen, never the open
	// chat or one waiting for him or unread (the ☰ glow would point at nothing); the "Recent" label says how many are hidden and its button shows them in this page until the next reload (S.showScratch)
	let scratchHidden = 0;
	// the status chip on: only the chats that need him or are working (and the open one), Scratch ones too; no Scheduled or Archived fold (search still sees all)
	const liveOnly = S.live && !(S.q || '').trim();
	// pinned projects (Ben, 2026-12-02): collapsible groups under the pinned chats; none while searching, with the status chip on or with one folder chosen
	const grouping = !(S.q || '').trim() && !S.live && !S.project && S.pinnedProjects.length > 0;
	if (liveOnly) rows = all.filter((s) => s.id === S.current || (isLive(s) && (S.showJobs || !isJob(s) || keepJob(s)))); // the open chat stays (opening an unread one marks it read: it must not vanish under him); it is not counted
	else if (S.hideScratch && S.project !== 'Scratch' && !(grouping && S.pinnedProjects.includes('Scratch'))) { const keep = rows.filter((s) => s.project !== 'Scratch' || s.pinned || s.id === S.current || s.state === 'requires_action' || s.asks || s.unread); scratchHidden = rows.length - keep.length; if (!S.moreOpen) rows = keep; }
	// the sidebar search (Ben, 2026-11-16: Ctrl+K inline, not a dialog): every conversation, whatever the chips say
	const words = (S.q || '').toLowerCase().split(/\s+/).filter(Boolean);
	// The server's answer for exactly this query (POST /api/search: transcript text, typo-tolerant, best first) when it is here;
	// until then, or if it fails, the old filter over what the page already has.
	const res = words.length && qresFresh() ? S.qres : null;
	if (res) { const live = new Map(S.sessions.map((s) => [s.id, s])); rows = res.rows.map((r) => ({ ...(live.get(r.id) || r), hit: r.hit, archivedRow: r.archivedRow })); }
	else if (words.length) rows = (S.qAll ? S.sessions.concat(S.archived || []) : S.sessions).filter((s) => { const hay = `${s.title} ${s.project || 'home'} ${s.account} ${s.firstPrompt || ''} ${s.preview || PV.get(s.id)?.text || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
	const jh = words.length && !S.showJobs ? splitJobHits(rows, (s) => isJob(s) && !keepJob(s)) : null, jobHits = jh ? jh.hits : 0; if (jh) rows = jh.rows; // hidden job runs stay out of search too (2026-12-02)
	$('drawer').classList.toggle('searching', Boolean(words.length));
	// a search draws its first QMAX matches only: each keystroke rebuilds the list, and 300+ rows made typing lag
	const more = res ? res.total - rows.length - jobHits : words.length && rows.length > QMAX ? rows.length - QMAX : 0;
	if (more) rows = rows.slice(0, QMAX); let fewHid = 0; S.qFew = 0; if (words.length && !S.qOpen && rows.length > QFEW) { fewHid = rows.length - QFEW + Math.max(0, more); rows = rows.slice(0, QFEW); S.qFew = fewHid; } // only the first QFEW word matches, then the related results by meaning (js/search-all.js); "Show N more chats" opens the rest (Ben, 2026-12-03)
	// a repaint (any session's status change) must not drop the keyboard's place in the list: it made ← "select mode" come and go
	const fi = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *)')].indexOf(document.activeElement), fid = fi >= 0 ? (S.visible?.[fi]?.id ?? '') : null;
	// pinned chats get their own section (the server already sorts them first); not while searching
	const nPinned = words.length ? 0 : rows.filter((s) => s.pinned).length, nHid = words.length || liveOnly ? 0 : scratchHidden;
	const hidRuns = words.length || liveOnly || S.showJobs ? [] : jobRuns, total = words.length || liveOnly ? 0 : nHid + hidRuns.length + (S.archivedN || 0);
	const sect = (t) => SECT[t] ||= h('div', { class: 'slabel' }, t), recent = () => (!total ? sect('Recent') : recentLabel(total));
	// rows are kept between paints (every /api/feed "changed" repainted all ~330 rows, mid-swipe too): a row whose data is unchanged keeps
	// its element, and the list is reconciled in place, because detaching and re-attaching a subtree throws away its style and layout
	const used = new Map(), kids = [], pinned = rows.slice(0, nPinned), pinShown = S.pinOpen && nPinned ? SX.pinCut(pinned) : []; // the Pinned chats drawn: the first GROUP_MAX, Show more / Show less (js/group-more.js)
	// pinned projects: the group rows come out of Recent (a chat is in one place); the pool is every chat of the account that is not pinned itself or a hidden job run
	if (PGEL.size > S.pinnedProjects.length) for (const n of PGEL.keys()) if (!S.pinnedProjects.includes(n)) PGEL.delete(n); // an unpinned project's header goes, even while no groups are drawn
	const gr = grouping ? groupSection(inAcct.filter((s) => !s.pinned && !(isJob(s) && !keepJob(s)) && !inSect?.has(s.id)), used, force) : { kids: [], rows: [], taken: null };
	const rest0 = gr.taken?.size ? rows.slice(nPinned).filter((s) => !gr.taken.has(s)) : rows.slice(nPinned), rest = words.length ? rest0 : CO.calmSort(rest0); // a search keeps its best-first order
	const sx = sectOn ? SX.groups(inAcct.filter((s) => inSect.has(s.id)), used, force) : { kids: [], rows: [] }, jobs = !words.length && !liveOnly && S.showJobs && jobRuns.length ? jobSection(jobRuns, used, force) : { kids: [], rows: [] };
	const moreSec = words.length || liveOnly ? { kids: [], rows: [] } : moreSection(hidRuns, used, force); // closed it draws nothing; the link is in the Recent header
	const gx = SX.interleave(gr, sx); S.visible = pinShown.concat(gx.rows, jobs.rows, moreSec.rows, rest); pfTop(); // the order drawn: pinned chats, pinned projects' rows, Scheduled and Archived, Recent
	S.qsel = Math.min(S.qsel || 0, Math.max(0, S.visible.length + QB() + (words.length && XT ? XT.rows.length : 0) - 1)); // the order keyboard navigation follows (the rows as drawn; its top rows are fetched ahead); a selection past the chats is a file or meeting row (js/search-all.js)
	if (nPinned || gr.kids.length) kids.push(nPinned ? SX.pinHead(pinned) : sect('Pinned'), ...pinShown.map((s) => rowFor(s, used, force)), ...(pinShown.length ? SX.pinFoot(pinned, pinShown) : [])); kids.push(...gx.kids); // the Pinned fold: js/sections.js pinHead; // the pinned projects' groups and his sections in one order (js/sections.js layout) // the groups carry no label of their own
	kids.push(...jobs.kids, ...moreSec.kids); // the opened Hidden · Archived folds sit above the Recent header that holds their link
	if ((nPinned || gr.kids.length || sx.kids.length || total || jobs.kids.length) && (rest.length || total)) kids.push(recent());
	kids.push(...rest.map((s) => rowFor(s, used, force)));
	if (!rows.length && !sx.kids.length && !(S.showJobs && jobRuns.length && !words.length && !liveOnly) && !moreSec.rows.length) kids.push(h('div', { class: 'empty' }, words.length ? 'Nothing matches.' : liveOnly ? 'Nothing unread, waiting or working.' : 'No chats here.'));
	if (fewHid) kids.push(cachedEl('qmore', String(fewHid), () => h('button', { class: 'jobmore qmore', type: 'button', onclick: () => { S.qOpen = true; paintSessions(); $('sq').focus({ preventScroll: true }); } }, `Show ${fewHid} more chat${fewHid === 1 ? '' : 's'}`))); else if (more > 0) kids.push(h('div', { class: 'empty more' }, `${more} more. Keep typing to narrow it.`));
	if (jobHits) kids.push(jobHitsLine(jobHits, () => toggleJobs(true)));
	if (res?.pending) kids.push(h('div', { class: 'empty more' }, `Still reading ${res.pending} chat${res.pending === 1 ? '' : 's'}…`));
	if (words.length && XT) kids.push(XT.el); // "Files and meetings" (js/search-all.js), below the chats; its rows are drawn by the module
	const fh = document.activeElement?.classList?.contains('projhead') ? document.activeElement.dataset.project : null; // a moved header loses the focus
	const flip = flipStart($('sessions'), S.visible, ROWS); // before the old rows move: where each one is on screen
	ROWS = used;
	const fm = FM.prepare($('sessions'), kids, used); reconcile($('sessions'), fm.kids); FM.play($('sessions'), fm); // a toggled fold: ghosts of what left shrink, what is new drops in
	if (words.length || document.activeElement === $('sq')) { markHit(true, S.hitQ !== S.q); S.hitQ = S.q; } else { markHit(false); S.hitQ = null; } // kept rows would keep a stale search mark
	if (fh && document.activeElement?.dataset?.project !== fh) PGEL.get(fh)?.querySelector('.projhead')?.focus({ preventScroll: true });
	flip?.(used); // after markHit: its scrollIntoView must measure rows at rest, not mid-slide
	if (fid != null) { const els = $('sessions').querySelectorAll('.srow:not(.fold-leaving *)'), j = S.visible.findIndex((r) => r.id === fid); (els[j >= 0 ? j : Math.min(fi, els.length - 1)])?.focus({ preventScroll: true }); }
	lmSync(); if (!LM.timer && !LM.busy) lmPoll(); app.SJ?.sync(); // living marks: rows rebuilt by this paint get their mark back; a chat that started working starts the poll
}
/* status spinners keep one phase (Ben, 2026-11-17: "chat spinner skips and restarts"): a row is still rebuilt when its data changes
   (a working chat's time moves), and a new element starts its animation at 0°. Every looping status animation is pinned to the
   document timeline's origin instead, so a rebuilt spinner carries on at the angle the old one had. */
const PHASED = new Set(['spin', 'pulse']);
document.addEventListener('animationstart', (e) => {
	if (!PHASED.has(e.animationName) || e.pseudoElement || !e.target.getAnimations) return;
	for (const a of e.target.getAnimations()) if (a.animationName === e.animationName && a.startTime !== 0) a.startTime = 0;
}, true);
/* Puts box's children in the order of kids with as few DOM moves as possible (2026-11-17, perf pass 2). The old walk inserted
   every later row again whenever ONE row was rebuilt (the stale element sat in the cursor's way and never matched), so a working
   chat's new message re-attached all ~200 rows below it, and re-attaching throws their style and layout away: a full restyle and
   relayout of the sidebar on most feed events. Now stale nodes are removed, the longest run already in order stays put, and only
   the rest move (one row moving to the top = one insert). */
function reconcile(box, kids) {
	const want = new Map(kids.map((k, i) => [k, i]));
	for (let c = box.firstChild; c;) { const nx = c.nextSibling; if (!want.has(c)) c.remove(); c = nx; }
	const seq = [...box.childNodes].map((c) => want.get(c)), keep = new Set(), tails = [], prev = new Array(seq.length);
	for (let i = 0; i < seq.length; i++) { // longest increasing subsequence of the current positions (patience, O(n log n))
		let lo = 0, hi = tails.length;
		while (lo < hi) { const m = (lo + hi) >> 1; if (seq[tails[m]] < seq[i]) lo = m + 1; else hi = m; }
		prev[i] = lo ? tails[lo - 1] : -1; tails[lo] = i;
	}
	for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(kids[seq[i]]);
	let ref = null;
	for (let i = kids.length - 1; i >= 0; i--) { const k = kids[i]; if (!keep.has(k)) box.insertBefore(k, ref); ref = k; } // each mover goes just before its successor, already in place
}
/* Rows slide to their new places when the order changes (Ben, 2026-11-18, task board: "reordering the sidebar should animate the
   chats sliding into place"). FLIP: flipStart() notes where the rows near the screen are (by session id, so a row rebuilt because its
   data changed still slides from where its old element was; section labels by element), reconcile() moves them, and the closure it
   returns starts each moved row at its old place and lets it glide to the new one (WAAPI transform only). Nothing is measured unless
   the drawn order of chats really changed, so the ordinary status repaint costs nothing; not while searching (every key reorders),
   mid-swipe, with the sidebar off screen or under Reduce Motion. A jump longer than the list's height is cut to that height; a new
   row in view fades in. A repaint mid-slide measures where the row is drawn now, so it carries on from there. */
let FLIP_IDS = [], FLIP_KEY = '';
function flipStart(box, rows, oldRows) {
	const ids = rows.map((r) => r.id), prev = FLIP_IDS; FLIP_IDS = ids;
	const key = [S.q || '', S.qAll, S.account, S.project, S.showScratch, S.hideScratch, S.showJobs, S.live, S.jobsOpen, S.moreOpen, S.archivedN, [...S.jobOpen].join(','), [...(S.jobAll || [])].join(','), S.archOpen, S.archShow, JSON.stringify(S.projFold), JSON.stringify(S.sectFold), JSON.stringify(S.groupShow)].join('\x1f'), was = FLIP_KEY; FLIP_KEY = key;
	if (key !== was) return null; // a chip, the search box or the scratch toggle changed WHICH chats are listed: that is not chats moving
	if (S.q || !prev.length || ids.length === prev.length && ids.every((id, i) => id === prev[i])) return null;
	if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.visibilityState !== 'visible') return null;
	const keep = new Set(ids);
	if ([...box.querySelectorAll('.srow-wrap.sw .srow')].some((r) => keep.has(r.dataset.id)) || $('drawer').classList.contains('dragging')) return null;
	const view = box.getBoundingClientRect();
	if (!view.height || view.right <= 0 || view.left >= innerWidth) return null; // closed phone drawer, hidden sidebar
	const idOf = (map) => { const m = new Map(); for (const [id, r] of map) m.set(r.el, id); return m; };
	const oldId = idOf(oldRows), before = new Map(), pad = view.height;
	for (const el of box.children) {
		const top = el.getBoundingClientRect().top;
		if (top > view.bottom + pad) break; // children are in order: the rest are further down
		if (top >= view.top - pad) before.set(oldId.get(el) ?? el, top);
	}
	return (used) => {
		for (const a of box.getAnimations({ subtree: true })) if (a.id === 'flip') a.cancel(); // their old places were taken as drawn, mid-slide
		for (const el of box.querySelectorAll('.flipping')) el.classList.remove('flipping');
		const newId = idOf(used), moves = [];
		for (const el of box.children) {
			const r = el.getBoundingClientRect();
			if (r.top > view.bottom) break;
			if (r.bottom < view.top) continue; // only rows that end up on screen move
			const was = before.get(newId.get(el) ?? el);
			if (was == null) { if (newId.has(el)) moves.push([el, null]); continue; }
			const dy = Math.max(-view.height, Math.min(view.height, was - r.top));
			if (Math.abs(dy) >= 1) moves.push([el, dy, r.height]);
		}
		for (const [el, dy, ht] of moves) {
			const a = dy == null
				? el.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 80, easing: 'ease-out', fill: 'backwards' })
				: el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
			a.id = 'flip';
			if (dy > ht) { el.classList.add('flipping'); setTimeout(() => { if (!el.getAnimations().some((x) => x.id === 'flip')) el.classList.remove('flipping'); }, 360); } // a row going UP is drawn over the ones it passes
		}
	};
}
const QMAX = 80, QFEW = 5, SECT = {}, QB = () => (S.qFew && S.q?.trim() ? 1 : 0); // QB: "Show N more chats" is drawn and takes a keyboard stop
let RECENT_LBL = null;
// "Recent" with the one quiet disclosure for everything hidden (Ben, 2026-12-06): scratch chats, scheduled job runs and archived chats.
// Closed by default, opened only by a click (never by code), remembered in localStorage moreOpen; open, the hidden Scratch chats join
// Recent and the Scheduled runs and Archived folds sit below it (moreSection).
function recentLabel(total) {
	const open = Boolean(S.moreOpen), sig = total + ':' + open;
	if (RECENT_LBL?.dataset.sig === sig) return RECENT_LBL;
	RECENT_LBL = h('div', { class: 'slabel scratchlbl', 'data-sig': sig, 'data-fold': 'more' }, h('span', null, 'Recent'),
		h('button', { class: 'morelink' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open), title: 'Scratch, scheduled and archived chats', onclick: (e) => { S.moreOpen = !open; try { localStorage.setItem('moreOpen', S.moreOpen ? '1' : ''); } catch {} keepFocus(e, '.morelink'); } }, `Hidden · Archived ${total}`, foldChev()));
	return RECENT_LBL;
}
/* Scheduled job runs (Ben, 2026-11-29, task board: "periodic job transcripts, like memory dream and other scheduled runs, show in their
   own section so they don't clutter the main chat feed, and add a filter so Ben can show or hide them"; he picked layout A, hidden by
   default). The server marks a row's `job` (its name; lib/chat.mjs jobOf). Shown, they are one folded "Scheduled runs" row under
   Pinned; open, a row per job (newest run first); a job opens into its runs, drawn as normal rows titled by when they ran. */
const isJob = (s) => Boolean(s.job) && !s.pinned;
// the folder drop-down: open/shut per browser (localStorage projOpen), shut after a pick
function setProjOpen(on) { S.projOpen = Boolean(on); try { localStorage.setItem('projOpen', S.projOpen ? '1' : ''); } catch {} }
function pickProject(p) { S.project = p; setProjOpen(false); paintSessions(); }
try { S.projOpen = localStorage.getItem('projOpen') === '1'; } catch {}
$('projbtn').addEventListener('click', (e) => {
	const open = !S.projOpen; setProjOpen(open); paintSessions();
	if (open && e.detail === 0) focusChips(1); // by keyboard (Enter/Space): onto the open row, where ←→ and Enter pick
});
// ↓ from the folder button: onto the open folder row, else the list (as from a chip row); ↑ back to the search box
$('projbtn').addEventListener('keydown', (e) => {
	if (e.altKey || e.ctrlKey || e.metaKey) return;
	if (e.key === 'ArrowDown') { e.preventDefault(); if (!focusChips(1)) { const row = $('sessions').querySelector('.srow, .projhead, .secthead, .pinhead'); row?.focus(); row?.scrollIntoView({ block: 'nearest' }); } }
	else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); (e.key === 'ArrowLeft' && $('chips-acct').lastElementChild || $('sq')).focus(); } // ← back along its row (the account row's end), ↑ the search box
});
const keepJob = (s) => s.id === S.current || s.state === 'requires_action' || s.asks || s.unread;
// the status chip's two counts: needs him (waiting for an answer, or unread and not the open chat: the row's own unread mark) and
// working (a turn running, or background tasks; a working chat with unread news counts here, as its row shows the spinner). A hidden job run counts only when it is kept as a row (keepJob), like the list.
const isAttn = (s) => s.state === 'requires_action' || Boolean(s.asks) || (Boolean(s.unread) && s.id !== S.current && s.state !== 'running');
const isActive = (s) => s.state === 'running' || s.bg > 0;
const isLive = (s) => isAttn(s) || isActive(s); function setLive(say) { S.live = !S.live; paintSessions(); if (say) toast(S.live ? 'Sidebar: only unread, waiting and working chats (⌃U again for all)' : 'Sidebar: every chat'); } // the chip and ⌃U; the key says what it did (the sidebar may be hidden)
function liveCount(rows) {
	let attn = 0, active = 0;
	for (const s of rows) { if (isJob(s) && !S.showJobs && !keepJob(s)) continue; if (isAttn(s)) attn++; else if (isActive(s)) active++; }
	return { attn, active };
}
const JOB_MAX = 8, WEEK = 7 * 86400_000;
function toggleJobs(on = !S.showJobs) {
	setShowJobs(on);
	api('PUT', '/api/prefs', { showJobs: on, tab: app.TAB }).catch(fail);
}
function runTitle(s) {
	const d = new Date(s.createdAt || s.last), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	const day = new Date(); day.setHours(0, 0, 0, 0);
	const n = Math.round((day - new Date(d).setHours(0, 0, 0, 0)) / 86400_000);
	return (n === 0 ? 'Today' : n === 1 ? 'Yesterday' : d.toLocaleDateString([], { month: 'short', day: 'numeric' })) + ' ' + t;
}
// a toggle rebuilds the button that had the keyboard (its signature changed): put the focus on its replacement
function keepFocus(e, sel) { const had = document.activeElement === e.currentTarget; FM.arm(); paintSessions(); if (had) document.querySelector(sel)?.focus({ preventScroll: true }); }
const JOBEL = new Map(); // element cache for the section's own rows (fold, per-job heads), keyed by name, kept while the signature holds
function cachedEl(key, sig, make) { const o = JOBEL.get(key); if (o && o.sig === sig) return o.el; const el = make(); JOBEL.set(key, { sig, el }); return el; }
function jobSection(runs, used, force, inMore) {
	const groups = new Map();
	for (const s of runs) { if (!groups.has(s.job)) groups.set(s.job, []); groups.get(s.job).push(s); }
	const list = [...groups].map(([name, rs]) => ({ name, rs: rs.sort((a, b) => b.last - a.last) })).sort((a, b) => b.rs[0].last - a.rs[0].last);
	const now = Date.now(), week = runs.filter((s) => now - s.last < WEEK).length, working = runs.some((s) => s.state === 'running');
	const open = Boolean(S.jobsOpen), kids = [], rows = [];
	const lbl = cachedEl('lbl', '', () => h('div', { class: 'slabel scratchlbl jobslbl' }, h('span', null, 'Scheduled'),
		h('button', { class: 'scratchtog', type: 'button', title: 'Hide scheduled job runs (also in App Settings)', onclick: () => toggleJobs(false) }, 'Hide')));
	const latest = list.slice(0, 3).map((g) => `${g.name} ${ago(g.rs[0].last)}`).join(' · ');
	const foldSig = [open, week, runs.length, working, latest].join('\x1f');
	const fold = cachedEl('fold', foldSig, () => h('button', { class: 'jobfold' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open), 'data-fold': 'jobs', onclick: (e) => { S.jobsOpen = !open; try { localStorage.setItem('jobsOpen', S.jobsOpen ? '1' : ''); } catch {} keepFocus(e, '.jobfold'); } },
		h('div', { class: 'l1' }, h('span', { class: 'pg-bar', 'aria-hidden': 'true' }), h('span', { class: 'dot ' + (working ? 'running' : 'asleep') }), h('span', { class: 'name' }, 'Scheduled runs'), h('span', { class: 'when' }, week ? `${week} this week` : `${runs.length} run${runs.length === 1 ? '' : 's'}`), foldChev()),
		h('div', { class: 'l2' }, latest)));
	if (!inMore) kids.push(lbl); kids.push(fold);
	if (!open) return { kids, rows };
	for (const g of list) {
		const gOpen = S.jobOpen.has(g.name), gWeek = g.rs.filter((s) => now - s.last < WEEK).length, gWork = g.rs.some((s) => s.state === 'running');
		const sig = [gOpen, g.rs.length, gWeek, gWork, g.rs[0].last, g.rs[0].preview || ''].join('\x1f');
		kids.push(cachedEl('job:' + g.name, sig, () => h('button', { class: 'jobhead' + (gOpen ? ' open' : ''), type: 'button', 'aria-expanded': String(gOpen), 'data-job': g.name, 'data-fold': 'job:' + g.name, onclick: (e) => { if (gOpen) S.jobOpen.delete(g.name); else S.jobOpen.add(g.name); keepFocus(e, `.jobhead[data-job="${CSS.escape(g.name)}"]`); } },
			h('div', { class: 'l1' }, h('span', { class: 'dot ' + (gWork ? 'running' : 'asleep') }), h('span', { class: 'name' }, g.name), h('span', { class: 'when' }, ago(g.rs[0].last)), foldChev()),
			h('div', { class: 'l2' }, `${g.rs.length} run${g.rs.length === 1 ? '' : 's'}` + (gWeek && gWeek !== g.rs.length ? `, ${gWeek} this week` : '')))));
		if (!gOpen) continue;
		const all = S.jobAll?.has(g.name), show = all ? g.rs : g.rs.slice(0, JOB_MAX);
		for (const s of show) { rows.push(s); kids.push(rowFor(s, used, force, 'jobrun', runTitle(s))); } // the row keeps the real title (rename, toasts); only the drawn name is the time
		if (show.length < g.rs.length) kids.push(cachedEl('more:' + g.name, String(g.rs.length - show.length), () => h('button', { class: 'jobmore', type: 'button', onclick: (e) => { (S.jobAll ||= new Set()).add(g.name); keepFocus(e, `.jobhead[data-job="${CSS.escape(g.name)}"]`); } }, `Show ${g.rs.length - show.length} older`)));
	}
	return { kids, rows };
}
/* The folds under the Recent header's disclosure (S.moreOpen): Scheduled runs (job runs hidden by the showJobs pref) and Archived. */
function moreSection(runs, used, force) {
	const kids = [], rows = [];
	if (S.moreOpen) for (const x of [runs.length ? jobSection(runs, used, force, true) : null, archSection(used, force)]) if (x) { kids.push(...x.kids); rows.push(...x.rows); }
	return { kids, rows };
}
const ARCH_STEP = 10, ARCH_MAX = 2000; // loadArchived's limit
let ARCH_FETCH = 0, ARCH_FORCE = false;
function archSection(used, force) {
	const n = S.archivedN || 0, open = Boolean(S.archOpen);
	// not loaded, its count differs from the list's (capped at the fetch limit), or just opened: refetch, once per 5 s at most unless forced
	if (open && (ARCH_FORCE || (Date.now() - ARCH_FETCH > 5000 && (!S.archived || S.archived.length !== Math.min(n, ARCH_MAX))))) { const arm = ARCH_FORCE; ARCH_FORCE = false; ARCH_FETCH = Date.now(); loadArchived(true).then(() => { if (arm) FM.arm(); paintSessions(); }); } // just opened: its rows drop in when they come
	const all = (S.archived || []).filter((s) => (!S.account || s.account === S.account) && (!S.project || (s.project || 'Home') === S.project));
	const count = S.archived && S.archived.length === Math.min(n, ARCH_MAX) ? (n > ARCH_MAX ? n - S.archived.length + all.length : all.length) : n;
	if (!count && !open) return { kids: [], rows: [] };
	const kids = [], rows = [];
	const sig = [open, count, Boolean(S.archived)].join('\x1f');
	kids.push(cachedEl('arch', sig, () => h('button', { class: 'archfold' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open), 'data-fold': 'arch', onclick: (e) => { S.archOpen = !open; if (S.archOpen) ARCH_FORCE = true; try { localStorage.setItem('archOpen', S.archOpen ? '1' : ''); } catch {} keepFocus(e, '.archfold'); } },
		h('div', { class: 'l1' }, h('span', { class: 'pg-bar', 'aria-hidden': 'true' }), h('span', { class: 'dot asleep' }), h('span', { class: 'name' }, 'Archived'), h('span', { class: 'when' }, `${count}`), foldChev()))));
	if (!open) return { kids, rows };
	if (!S.archived) { kids.push(h('div', { class: 'empty more' }, 'Loading…')); return { kids, rows }; }
	const show = all.slice(0, Math.max(ARCH_STEP, S.archShow || 0));
	for (const s of show) { rows.push(s); kids.push(rowFor(s, used, force, 'archrun')); }
	if (show.length < all.length) kids.push(cachedEl('archmore', String(all.length - show.length), () => h('button', { class: 'jobmore', type: 'button', onclick: (e) => { S.archShow = show.length + 25; keepFocus(e, '.archfold'); } }, `Show ${Math.min(25, all.length - show.length)} more of ${all.length - show.length}`)));
	if (!all.length) kids.push(h('div', { class: 'empty more' }, 'No archived chats here.'));
	return { kids, rows };
}
async function unarchive(s) {
	try { await api('PATCH', `/api/sessions/${s.id}`, { archived: false }); } catch (e) { return fail(e); }
	S.archived = S.archived?.filter((x) => x.id !== s.id) || null; S.qres = null; ARCH_FORCE = true;
	await loadSessions();
	toast(`Unarchived "${trunc(s.title, 28)}"`, { label: 'Undo', run: async () => { await api('PATCH', `/api/sessions/${s.id}`, { archived: true }).catch(fail); S.archivedAt = 0; ARCH_FORCE = true; loadSessions(); } });
}
const setInline = (el, text) => el.replaceChildren(...inlineMd(text));
let ROWS = new Map(); // session id -> { sig, el } of the rows drawn last time
function rowFor(s, used, force, cls = '', title = s.title) {
	const hit = PV.get(s.id);
	// everything sessionRow draws from the data, except the preview text: pvFlush writes that into the live element
	const sig = [title, s.app, s.mark ? (s.mark.seed || '') + '/' + (s.mark.hue ?? '') : '', s.state, s.pinned, s.last, s.project, s.account, s.bg, s.queued, s.queuedWhy, s.pendingMove ? s.pendingMove.project + '/' + s.pendingMove.account : '', convoOn(s), s.meeting, s.payer, s.payerKind, s.archivedRow, s.preview, s.hit ? s.hit.at + ':' + s.hit.len + s.hit.text : '', S.accounts.length > 1, S.defaultAccount, fine, s.job || '', cls, s.inSect, wakeSig(s)].join('\x1f');
	const old = force ? null : ROWS.get(s.id);
	let el;
	if (old && old.sig === sig) {
		el = old.el; const l2 = el.querySelector('.l2');
		if (l2?.classList.contains('pending') && (s.preview?.trim() || (hit && hit.last === s.last))) { const text = s.preview?.trim() || hit.text; setInline(l2, text || '(no messages yet)'); l2.classList.remove('pending', 'ld'); l2.classList.toggle('none', !text); } // fetched while this row was out of the list
		const r = el.querySelector('.srow'); r._s = s; rowMarks(r, s);
	} else { el = sessionRow(s, title); if (cls) el.classList.add(cls); }
	used.set(s.id, { sig, el }); return el;
}
// the search box's selection: the same outline as the list's keyboard focus, moved between the rows already drawn (no rebuild)
let hitEl = null;
function markHit(on = true, scroll = false) {
	hitEl?.classList.remove('qhit'); hitEl = null; XT?.select(-1);
	if (!on) return;
	const nv = S.visible?.length || 0, qb = JOBEL.get('qmore')?.el; if (QB() && (S.qsel || 0) === nv && qb) { qb.classList.add('qhit'); if (scroll) qb.scrollIntoView({ block: 'nearest' }); hitEl = qb; return; } if (XT && S.q?.trim() && (S.qsel || 0) >= nv + QB() && XT.rows.length) { XT.select(Math.min(XT.rows.length - 1, (S.qsel || 0) - nv - QB())); return; } // "Show N more chats" (a stop of its own after the first 5), then a file, meeting or related row (js/search-all.js)
	const el = ROWS.get(S.visible?.[S.qsel || 0]?.id)?.el.querySelector('.srow'); // the last paint's row for that result: no scan of the list
	el?.classList.add('qhit'); if (scroll) el?.scrollIntoView({ block: 'nearest' }); hitEl = el || null;
}
/* preview line on every row (Ben, 2026-11-16: "lazy load but always show"): a placeholder until the row
   scrolls into view, then its transcript's last words from POST /api/previews, fetched in batches */
const PV = new Map(); // id -> { last, text }: kept per session's last-activity time, so a new turn refetches
let pvQueue = new Set(), pvTimer = null;
const pvObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
	for (const e of entries) if (e.isIntersecting) { pvObserver.unobserve(e.target); e.target.classList.add('ld'); pvQueue.add(e.target.dataset.pv); }
	if (pvQueue.size && !pvTimer) pvTimer = setTimeout(pvFlush, 120);
}, { root: null, rootMargin: '300px 0px' }) : null;
async function pvFlush() {
	pvTimer = null; const ids = [...pvQueue].slice(0, 60); ids.forEach((id) => pvQueue.delete(id));
	if (!ids.length) return;
	let r; try { r = await api('POST', '/api/previews', { ids }); } catch { return; }
	for (const id of ids) {
		const s = S.sessions.find((x) => x.id === id), text = r.previews?.[id] || (s?.firstPrompt ? 'You: ' + s.firstPrompt.replace(/\s+/g, ' ').slice(0, 200) : '');
		PV.set(id, { last: s?.last, text });
		for (const el of [ROWS.get(id)?.el.querySelector('.l2[data-pv]')]) if (el) { setInline(el, text || '(no messages yet)'); el.classList.remove('pending'); el.classList.toggle('none', !text); }
	}
	if (pvQueue.size) pvTimer = setTimeout(pvFlush, 50);
}
function previewLine(s) {
	// a search result found in the conversation's text shows that place, the found word marked
	if (s.hit?.text) return h('div', { class: 'l2 hitline' }, s.hit.text.slice(0, s.hit.at), h('mark', {}, s.hit.text.slice(s.hit.at, s.hit.at + s.hit.len)), s.hit.text.slice(s.hit.at + s.hit.len));
	const hit = PV.get(s.id), text = s.preview?.trim() || (hit && hit.last === s.last ? hit.text : null);
	if (text != null) return h('div', { class: 'l2' + (text ? '' : ' none') }, inlineMd(text || '(no messages yet)'));
	const el = h('div', { class: 'l2 pending', 'data-pv': s.id }, ' ');
	if (pvObserver) requestAnimationFrame(() => el.isConnected && pvObserver.observe(el)); else { pvQueue.add(s.id); pvTimer ||= setTimeout(pvFlush, 120); }
	return el;
}
/* Living marks (Ben, 2026-11-19, picked "G" on workspace/pages/build-ident-motion: "living pixels with frame and constellations", dots
   "Files + calls"; then "we should be able to tell if it is stuck or thrashing visually. should make constellation and animation
   elements switchable in settings"). A WORKING chat's sidebar mark comes alive, fed by GET /api/pulse (lib/pulse.mjs) every 2 s
   while the sidebar is on screen and something is working:
   - pattern: breathes while thinking; a call lights one mirrored pair of cells in its kind's colour (red when it failed); cells
     twinkle faster with CPU; a lighter level rises in the tile with RAM; plan / progress lights the cells in reading order.
   - frame: green trace = progress, a comet whose lap time is CPU (it replaces the spinner badge), glow and width = RAM, a tick per call.
   - constellation: the last 90 s of calls as dots just outside the frame, grouped by kind, a running one pulsing; files further out
     as hollow squares, direction = their folder, coloured by what was done, drifting out and fading; a line from a running call to
     its file; subagents circle the mark.
   - stuck (lib/pulse.mjs healthOf: no output for 1-4 min with nothing busy, or the API retrying): the comet slows to a stop, the
     pattern greys, the frame turns grey with a slow blink; thrashing (many failed or repeated calls): the frame flickers coral and
     the comet jerks back and forth. The row's "working" word says "slow", "stuck?" or "thrashing?", and the mark's title says why.
   Each part is a switch in App Settings → Sidebar marks (this browser, localStorage `markFx`). Idle rows are untouched (a data:
   background, as before); one animation loop draws only the working marks and stops when there are none. Reduce Motion slows it,
   never freezes it (a still mark would look stuck). */
const LM_KCOL = { read: '#8fb8f2', edit: '#f2c94c', write: '#f0956a', search: '#7fd0cf', command: '#a9cf8e', web: '#c4a7f5', agent: '#f59ac4', ask: '#f06a6a', plan: '#b8b2a7', other: '#8a857c', bash: '#a9cf8e' };
const LM_KORD = ['read', 'search', 'edit', 'write', 'command', 'web', 'agent', 'plan', 'other', 'ask'];
const LM_FX_KEYS = ['pattern', 'frame', 'orbit', 'health'];
function lmFx() { let v = null; try { v = JSON.parse(localStorage.getItem('markFx') || 'null'); } catch {} return Object.fromEntries(LM_FX_KEYS.map((k) => [k, v?.[k] !== false])); }
const LM = { fx: lmFx(), data: new Map(), seen: new Map(), flash: new Map(), marks: new Map(), raf: 0, timer: 0, busy: false, last: 0 };
const lmAny = () => LM_FX_KEYS.some((k) => LM.fx[k]);
function lmSet(k, on) { LM.fx[k] = on; try { localStorage.setItem('markFx', JSON.stringify(LM.fx)); } catch {} for (const id of [...LM.marks.keys()]) lmDrop(id); lmSync(); lmPoll(); }
const lmSidebarShown = () => { const d = $('drawer'); if (!d || document.visibilityState !== 'visible') return false; const r = d.getBoundingClientRect(); return r.width > 0 && r.right > 4 && r.left < innerWidth - 4; };
function lmPoll() {
	clearTimeout(LM.timer); LM.timer = 0;
	if (!lmAny() || !S.sessions?.some((s) => s.state === 'running')) { if (LM.data.size) { LM.data.clear(); lmSync(); } return; }
	if (!lmSidebarShown()) { LM.timer = setTimeout(lmPoll, 2000); return; }
	if (LM.busy) return;
	LM.busy = true;
	api('GET', '/api/pulse').then((r) => {
		const now = performance.now() / 1000, ids = new Set();
		for (const p of r.chats || []) {
			ids.add(p.id); const was = LM.data.get(p.id);
			// a call not seen before, and new enough, lights its cells and a tick on the frame
			const seen = LM.seen.get(p.id) || new Set(), first = !LM.seen.has(p.id), fl = LM.flash.get(p.id) || [];
			for (const c of p.calls) if (!seen.has(c.id)) { seen.add(c.id); if (!first && c.age < 4000) fl.push({ pair: identHash(c.id) % 15, tick: identHash(c.id + 't') % 1000 / 1000, kind: c.kind, err: c.err, t: now }); }
			if (seen.size > 200) LM.seen.set(p.id, new Set([...seen].slice(-100))); else LM.seen.set(p.id, seen);
			LM.flash.set(p.id, fl.filter((f) => now - f.t < 4));
			LM.data.set(p.id, { ...p, got: now, cpuE: was?.cpuE ?? p.cpu ?? 0, ramE: was?.ramE ?? p.ram ?? 0 });
		}
		for (const id of [...LM.data.keys()]) if (!ids.has(id)) { LM.data.delete(id); LM.seen.delete(id); LM.flash.delete(id); }
		lmSync();
	}, () => {}).finally(() => { LM.busy = false; clearTimeout(LM.timer); LM.timer = setTimeout(lmPoll, 2000); });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lmPoll(); });
window.lmDebug = (id) => { const d = LM.data.get(id); return { fx: { ...LM.fx }, polling: Boolean(LM.timer || LM.busy), marks: [...LM.marks.keys()], shown: lmSidebarShown(), health: d?.health || null, age: d ? Math.round(performance.now() / 1000 - d.got) : null }; }; // read-only, for tests
const lmS = (tag, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); if (at) for (const k in at) e.setAttribute(k, at[k]); return e; };
const LM_FRAME = 'M0 -14.5 H7.5 A7 7 0 0 1 14.5 -7.5 V7.5 A7 7 0 0 1 7.5 14.5 H-7.5 A7 7 0 0 1 -14.5 7.5 V-7.5 A7 7 0 0 1 -7.5 -14.5 Z';
function lmMake(id, host) {
	const svg = lmS('svg', { class: 'lm', viewBox: '-28 -28 56 56', 'aria-hidden': 'true' }), o = { id, host, svg, tw: [], off: 0, dir: 1 };
	o.orbit = lmS('g'); svg.append(o.orbit);
	if (LM.fx.pattern) {
		const s = S.sessions.find((x) => x.id === id), m = s && 'mark' in s ? s.mark : undefined;
		o.hue = identHue(id, m);
		const g = lmS('g', { transform: 'translate(-13 -13) scale(1.0833)' });
		const clip = 'lmc' + id.slice(0, 8);
		const cp = lmS('clipPath', { id: clip }); cp.append(lmS('rect', { width: 24, height: 24, rx: 5.5 })); svg.append(cp);
		g.setAttribute('clip-path', `url(#${clip})`);
		g.append(lmS('rect', { width: 24, height: 24, fill: `hsl(${o.hue} 42% 22%)` }));
		o.water = lmS('rect', { x: 0, y: 24, width: 24, height: 0, fill: `hsl(${o.hue} 42% 31%)` }); g.append(o.water);
		o.cells = identCells(id, m).map((c) => { const r = lmS('rect', { x: c.x, y: c.y, width: 4.5, height: 4.5 }); r._pair = c.pair; g.append(r); return r; });
		svg.append(g);
	}
	if (LM.fx.frame) {
		o.glow = lmS('path', { d: LM_FRAME, fill: 'none', 'stroke-width': 3, opacity: 0, class: 'lm-glow' });
		o.track = lmS('path', { d: LM_FRAME, fill: 'none', stroke: 'rgba(235,232,227,.12)', 'stroke-width': 1.3, pathLength: 100, class: 'lm-track' }); // .ident.fc colours its bottom/left run (app.css)
		o.prog = lmS('path', { d: LM_FRAME, fill: 'none', stroke: '#4cb782', 'stroke-width': 1.5, pathLength: 100, 'stroke-dasharray': '0 100' });
		o.comet = lmS('path', { d: LM_FRAME, fill: 'none', stroke: '#f2a640', 'stroke-width': 2, pathLength: 100, 'stroke-dasharray': '9 91', 'stroke-linecap': 'round' });
		o.tick = lmS('path', { d: LM_FRAME, fill: 'none', 'stroke-width': 2.4, pathLength: 100, 'stroke-dasharray': '4 96', opacity: 0 });
		svg.append(o.glow, o.track, o.prog, o.comet, o.tick);
	}
	o.sats = lmS('g'); svg.append(o.sats);
	host.append(svg);
	return o;
}
function lmDrop(id) {
	const o = LM.marks.get(id); if (!o) return;
	o.svg.remove(); o.host.removeAttribute('title');
	const row = o.host.closest('.srow'); row?.classList.remove('lm-on', 'lm-frame', 'lm-pat'); lmWord(row, null);
	LM.marks.delete(id);
}
// the row's "working" word follows the health check
function lmWord(row, hl) {
	const bit = row && [...row.querySelectorAll('.l3 .bit')].find((b) => b.dataset.lm || b.textContent === 'working'); if (!bit) return;
	bit.dataset.lm = '1';
	const t = !hl || hl.s === 'ok' ? 'working' : hl.s === 'slow' ? 'working · slow' : hl.s === 'stuck' ? 'stuck?' : 'thrashing?';
	if (bit.textContent !== t) bit.textContent = t;
	bit.classList.toggle('attn', Boolean(hl && (hl.s === 'stuck' || hl.s === 'thrash')));
}
function lmSync() {
	const want = new Map();
	if (lmAny()) for (const [id, d] of LM.data) { const el = ROWS.get(id)?.el?.querySelector('.srow .ident'); if (el && d.working) want.set(id, el); }
	for (const [id, o] of LM.marks) if (want.get(id) !== o.host || !o.host.isConnected) lmDrop(id);
	for (const [id, el] of want) {
		if (!LM.marks.has(id)) LM.marks.set(id, lmMake(id, el));
		const row = el.closest('.srow'); row.classList.add('lm-on'); row.classList.toggle('lm-frame', LM.fx.frame); row.classList.toggle('lm-pat', LM.fx.pattern);
		const hl = LM.fx.health ? LM.data.get(id).health : null;
		lmWord(row, hl);
		const tip = hl && hl.s !== 'ok' ? `${hl.s === 'thrash' ? 'Thrashing' : hl.s === 'stuck' ? 'Stuck' : 'Slow'}: ${hl.why}` : '';
		if (tip) el.setAttribute('title', tip); else el.removeAttribute('title');
	}
	if (LM.marks.size && !LM.raf) { LM.last = performance.now() / 1000; LM.raf = requestAnimationFrame(lmFrame); }
}
function lmFrame(ms) {
	LM.raf = 0;
	if (!LM.marks.size) return;
	if (document.visibilityState !== 'visible') { setTimeout(() => { if (!LM.raf && LM.marks.size) LM.raf = requestAnimationFrame(lmFrame); }, 1000); return; }
	const t = ms / 1000, dt = Math.min(.1, Math.max(0, t - LM.last)); LM.last = t;
	const rm = matchMedia('(prefers-reduced-motion: reduce)').matches, onScreen = lmSidebarShown();
	if (onScreen) for (const o of LM.marks.values()) { const d = LM.data.get(o.id); if (d) try { lmDraw(o, d, t, dt, rm); } catch (e) { console.error('[lm]', e); } }
	LM.raf = requestAnimationFrame(lmFrame);
}
function lmDraw(o, d, t, dt, rm) {
	const fx = LM.fx, sp = rm ? .35 : 1, el = t - d.got; // seconds since this reading arrived: ages keep growing between polls
	d.cpuE += ((d.cpu ?? 0) - d.cpuE) * Math.min(1, dt * 2); d.ramE += ((d.ram ?? 0) - d.ramE) * Math.min(1, dt);
	const cpuF = Math.min(1, d.cpuE / 200), ramF = Math.min(1, Math.max(0, (d.ramE - 150e6) / 1850e6));
	const hl = fx.health ? d.health : null, stuckL = hl && (hl.s === 'stuck' || hl.s === 'slow') ? hl.level : 0, thrL = hl?.s === 'thrash' ? hl.level : 0;
	const frac = d.prog != null ? d.prog : d.plan ? d.plan[0] / d.plan[1] : null;
	const flashes = LM.flash.get(o.id) || [];
	if (o.cells) {
		const n = o.cells.length, lit = frac == null ? n : Math.max(1, Math.round(frac * n));
		const breath = d.think && !stuckL ? (rm ? .85 : .72 + .28 * (.5 + .5 * Math.sin(t * 2.4))) : 1;
		if (!stuckL && Math.random() < cpuF * dt * 14 * sp) o.tw.push({ i: Math.random() * n | 0, t });
		o.tw = o.tw.filter((x) => t - x.t < .35);
		const sat = 72 * (1 - stuckL * .85), lig = 66 * (1 - stuckL * .25);
		o.cells.forEach((r, i) => {
			const dim = i >= lit; let col = `hsl(${o.hue} ${sat}% ${dim ? lig * .55 : lig}%)`, op = (dim ? .45 : 1) * breath;
			const f = flashes.findLast((x) => x.pair === r._pair && t - x.t < 1.6);
			if (f) { col = f.err ? '#f06a6a' : LM_KCOL[f.kind] || LM_KCOL.other; op = Math.max(op, 1 - (t - f.t) / 1.6 * .6); }
			else if (o.tw.some((x) => x.i === i)) { col = `hsl(${o.hue} 90% 82%)`; op = 1; }
			r.setAttribute('fill', col); r.setAttribute('opacity', op.toFixed(2));
		});
		const h = 24 * ramF; o.water.setAttribute('y', (24 - h).toFixed(2)); o.water.setAttribute('height', h.toFixed(2));
	}
	if (o.comet) {
		const grey = stuckL, glowCol = thrL ? '#f06a6a' : `hsl(${o.hue ?? identHue(o.id)} 72% 66%)`;
		o.glow.setAttribute('stroke', glowCol);
		o.glow.setAttribute('opacity', (thrL ? .25 + .45 * thrL * (rm ? 1 : .5 + .5 * Math.sin(t * 22)) : d.think && !grey ? (rm ? .45 : .25 + .3 * (.5 + .5 * Math.sin(t * 2.4))) : (.12 + ramF * .35) * (1 - grey * .7)).toFixed(2));
		o.glow.setAttribute('stroke-width', (2 + ramF * 4).toFixed(1));
		o.prog.setAttribute('stroke-dasharray', frac == null ? '0 100' : `${(frac * 100).toFixed(1)} 100`);
		o.track.setAttribute('stroke', thrL ? `rgba(240,106,106,${(.15 + .35 * thrL).toFixed(2)})` : stuckL ? `rgba(160,155,147,${(.15 + .25 * stuckL).toFixed(2)})` : 'rgba(235,232,227,.12)'); o.track.classList.toggle('lm-hl', Boolean(thrL || stuckL)); // a red/grey tint beats the folder colour (app.css)
		const lap = 2.6 - 2.1 * cpuF; // seconds a lap: 2.6 s at rest, 0.5 s flat out
		if (thrL && !rm && Math.random() < dt * 3) o.dir = -o.dir; else if (!thrL) o.dir = 1;
		o.off = (o.off + o.dir * dt / lap * 100 * sp * (1 - stuckL * .97)) % 100;
		o.comet.setAttribute('stroke-dashoffset', (-o.off).toFixed(1));
		o.comet.setAttribute('stroke', thrL ? '#f06a6a' : stuckL ? '#a09b93' : '#f2a640');
		const blink = stuckL >= 1 ? (rm ? .6 : (t % 2.5 < .25 ? 1 : .3)) : 1;
		o.comet.setAttribute('opacity', ((d.think && !stuckL ? .25 : 1) * blink).toFixed(2));
		const f = flashes.at(-1);
		if (f && t - f.t < 1.2) { o.tick.setAttribute('stroke', f.err ? '#f06a6a' : LM_KCOL[f.kind] || LM_KCOL.other); o.tick.setAttribute('stroke-dashoffset', (-f.tick * 100).toFixed(1)); o.tick.setAttribute('opacity', (1 - (t - f.t) / 1.2).toFixed(2)); }
		else o.tick.setAttribute('opacity', 0);
	}
	const kids = [];
	if (LM.fx.orbit) {
		const per = new Map(), pos = new Map(), phase = identHash(o.id) % 1000 / 1000;
		for (const c of d.calls) {
			const age = c.age / 1000 + el; if (age > 90 && !c.open) continue;
			const n = per.get(c.kind) || 0; per.set(c.kind, n + 1); if (n >= 6) continue;
			const k = Math.max(0, LM_KORD.indexOf(c.kind)), ang = k / 7 * 6.283 - 1.5708 + phase + ((n % 3) - 1) * .2, rad = 16.8 + Math.floor(n / 3) * 2;
			const x = Math.cos(ang) * rad, y = Math.sin(ang) * rad; pos.set(c.id, { x, y });
			const col = c.err ? '#f06a6a' : LM_KCOL[c.kind] || LM_KCOL.other;
			kids.push(lmS('circle', { cx: x.toFixed(2), cy: y.toFixed(2), r: (c.open ? (rm ? 1.5 : 1.3 + .4 * Math.sin(t * 8)) : 1).toFixed(2), fill: col, opacity: (c.open ? 1 : .35 + .65 * Math.max(0, 1 - age / 90)).toFixed(2) }));
		}
		for (const f of d.files) {
			const age = f.age / 1000 + el; if (age > 150 && !f.open) continue;
			const ang = f.d * 6.283 + (f.h - .5) * .9, rad = 20.6 + 1.8 * Math.min(1, age / 90), fade = Math.max(0, 1 - age / 150);
			const x = Math.cos(ang) * rad, y = Math.sin(ang) * rad, c = pos.get(f.call), col = LM_KCOL[f.kind] || LM_KCOL.other;
			if (f.open && c) kids.push(lmS('line', { x1: c.x.toFixed(2), y1: c.y.toFixed(2), x2: x.toFixed(2), y2: y.toFixed(2), stroke: col, 'stroke-width': .5, opacity: .7 }));
			kids.push(lmS('rect', { x: (x - 1.1).toFixed(2), y: (y - 1.1).toFixed(2), width: 2.2, height: 2.2, rx: .4, fill: 'none', stroke: col, 'stroke-width': .7, opacity: (.25 + .75 * fade).toFixed(2) }));
		}
	}
	o.orbit.replaceChildren(...kids);
	const sats = [];
	if (LM.fx.orbit || LM.fx.frame) for (let i = 0; i < Math.min(3, d.subs || 0); i++) { const a = t * (1.2 + cpuF * 2) * sp + i * 6.283 / Math.min(3, d.subs); sats.push(lmS('circle', { cx: (Math.cos(a) * 18.5).toFixed(2), cy: (Math.sin(a) * 18.5).toFixed(2), r: 1.6, fill: `hsl(${o.hue ?? identHue(o.id)} 72% 72%)` })); }
	o.sats.replaceChildren(...sats);
}
// the settings sheet's Mark section: the mark large, New pattern / Original, the 12 hues, Auto and any colour from the system picker
function markBox(id) {
	const box = h('div', { class: 'markbox' });
	let busy = false;
	const send = async (patchM) => {
		if (busy) return; busy = true;
		try { const r = await api('PATCH', `/api/sessions/${id}`, { mark: patchM }); noteMark(id, r?.status?.mark ?? null); markChanged(id); paint(); loadSessions(); } catch (e) { fail(e); } finally { busy = false; }
	};
	const paint = () => {
		const m = MARKS.get(id), auto = !Number.isInteger(m?.hue) || !!m.auto, hue = identHue(id);
		const pick = h('input', { type: 'color', class: 'markpick', value: identColor(id), title: 'Any colour', 'aria-label': 'Any colour for this chat\'s mark' });
		pick.addEventListener('change', () => send({ hue: hexHue(pick.value) }));
		box.replaceChildren(
			h('span', { class: 'ident markbig', 'aria-hidden': 'true', style: 'background-image:' + identUrl(id) }),
			h('div', { class: 'markctl' },
				h('div', { class: 'markrow' },
					h('button', { class: 'btn sm', type: 'button', title: 'Draw a different pattern (keeps the colour)', onclick: () => send({ seed: Math.random().toString(36).slice(2, 10) || 'x' }) }, 'New pattern'),
					m?.seed ? h('button', { class: 'btn sm', type: 'button', title: 'Back to the pattern from the chat\'s id', onclick: () => send({ seed: null }) }, 'Original pattern') : null),
				h('div', { class: 'markrow markhues', role: 'radiogroup', 'aria-label': 'Mark colour' },
					h('button', { type: 'button', class: 'mhue auto' + (auto ? ' on' : ''), role: 'radio', 'aria-checked': String(auto), title: m?.auto ? 'Auto (the colour it was given when it started)' : 'Auto (from the chat\'s id)', onclick: () => send({ hue: null }) }, 'Auto'),
					IDENT_HUES.map((x) => h('button', { type: 'button', class: 'mhue' + (!auto && hue === x ? ' on' : ''), role: 'radio', 'aria-checked': String(!auto && hue === x), 'aria-label': `Hue ${x}`, style: `background:${hslHex(x, .72, .66)}`, onclick: () => send({ hue: x }) })),
					pick)));
	};
	paint(); return box;
}
// a mark changed (here or on another page): the header, the accent and the list row follow
function markChanged(id) { if (id === S.current) { headIdent(id); app.ACCENT_OVER = null; chatAccent(); } }
/* pinning (Ben, 2026-11-16: "add ability to pin"): pinned chats sit in their own section on top. The row's pin button (hover),
   ⌃P on the open or focused conversation, or Pin in session settings (the phone's swipe right is archive now). */
// an ongoing meeting (Ben, 2026-11-18: "ongoing meeting should show an icon in the sidebar"): the people icon after the title
const MEET_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.1a4.6 4.6 0 0 1 4.8 4.9"/></svg>';
const meetMark = () => h('span', { class: 'meetmark', title: 'A meeting is being transcribed in this chat', 'aria-label': 'meeting on', html: MEET_SVG });
// the failover pill (payerMark) and the "using API" word (apiBit) are in js/apicost.js
const PIN_SVG = iconSvg('pin', 13);
const { groupSection, moveProject, pinProject, projOf, togglePinProject, unpinProject, setProjFold, projMenu, chipMenu, PGEL } = initPinnedProjects({ app, S, fine, $, $app, $input, PIN_SVG, HOLD_MS, keyList, closeSheet, go, loadSessions, syncDrawer, setPinnedProjects, paintSessions, rowFor, cachedEl, isAttn, isActive, pickProject, calmSort: CO.calmSort, armFold: FM.arm, groupMoves: (k) => SX.groupMoves(k) }); /* js/pinned-projects.js */ const SX = initSections({ moveProject, S, $, fine, keyList, openSheet, closeSheet, paintSessions, loadSessions, rowFor, cachedEl, isAttn, isActive, calmSort: CO.calmSort, armFold: FM.arm }); // js/sections.js: his own sections
const { timeSlot, whereTag } = rowParts({ S, fine, acctTag, unarchive }); // time and tag places (row-parts.js; no pin, no ✕: Taller rows, 2026-12-04)
async function togglePin(s) {
	if (!s || s.archivedRow) return;
	const on = !s.pinned;
	try { await api('PATCH', `/api/sessions/${s.id}`, { pinned: on }); } catch (e) { paintSessions(true); return fail(e); }
	await loadSessions(); if (on && S.GM) { const i = S.sessions.filter((x) => x.pinned).findIndex((x) => x.id === s.id); if (i >= 0) { S.GM.showAtLeast('pin', i + 1); paintSessions(); } } // a new pin goes last: past the Pinned limit it still shows (js/group-more.js)
	toast(on ? `Pinned "${trunc(s.title, 28)}"` : `Unpinned "${trunc(s.title, 28)}"`);
}
// which chat is open and whether a row is unread are set on the live element (rowMarks), not by rebuilding it: a rebuilt row
// restarted its working spinner every time the selection changed (Ben, 2026-11-17)
function rowMarks(row, s) {
	const cur = s.id === S.current, unread = Boolean(s.unread) && !cur, dot = row.querySelector('.dot');
	row.classList.toggle('current', cur); row.classList.toggle('unread', unread);
	dot.classList.toggle('unread', unread && s.state !== 'running' && s.state !== 'requires_action');
	// only when it differs: setAttribute with the same value still queues a mutation, and this runs for every row on every paint
	const label = dot.classList.contains('unread') ? 'unread' : { running: 'working', requires_action: 'waiting for you', idle: 'ready', asleep: 'asleep' }[s.state] || s.state;
	if (dot.getAttribute('aria-label') !== label) dot.setAttribute('aria-label', label);
	const when = row.querySelector('.when'), t = ago(s.last); // the age ticks ("4m" -> "5m") without rebuilding the row
	if (when && when.textContent !== t) when.textContent = t; row.querySelector('.wakebit')?._wk?.(); // and the wake-up's "2h" and late tone (js/wake-marks.js)
}
// a message that has not gone out yet (the message box's chips), said on the chat's row too
function queuedWord(s) {
	if (!s.queued) return null;
	const n = s.queued; // short: the row is narrow
	return s.queuedWhy === 'held' ? `${n} not sent` : s.queuedWhy === 'restart' ? `${n} queued for restart` : s.queuedWhy === 'slot' ? `${n} queued for a slot` : `${n} queued`;
}
function sessionRow(s, title = s.title) {
	const fc = folderColor(s.project || 'Home'); // the folder's colour: a glow and a bottom/left edge on the identicon, and the folder tag
	const row = h('button', { class: 'srow', type: 'button', 'data-id': s.id },
		folderIdent(identicon(s.id, 'mark' in s ? s.mark : undefined), fc),
		h('div', { class: 'l1' }, h('span', { class: 'dot ' + s.state }), h('span', { class: 'name' }, inlineMd((s.app ? '📱 ' : '') + title)), convoOn(s) ? convoMark() : null, s.meeting ? meetMark() : null, payerMark(s)),
		previewLine(s),
		h('div', { class: 'l3' }, s.archivedRow ? h('span', { class: 'tag archtag' }, 'archived') : null, s.job ? h('span', { class: 'tag jobtag', title: 'A scheduled job run: ' + s.job }, '⏱ job') : null, s.machine ? h('span', { class: 'tag machtag' + (s.offline ? ' off' : ''), title: `Runs on ${s.machineName || s.machine}${s.offline ? ' (offline now)' : ''}` }, s.machineName || s.machine, s.offline ? ' · offline' : '') : null, whereTag(s, fc),
			[s.state === 'running' ? 'working' : null, apiBit(s), s.state === 'requires_action' || s.asks ? 'waiting for you' : null, s.bg ? `${s.bg} in background` : null, queuedWord(s), moveWord(s)].filter(Boolean).map((t) => h('span', { class: 'bit' + (t === 'waiting for you' || / not sent$/.test(t) ? ' attn' : '') }, t)), wakeBit(s.wakeList), timeSlot(s))); // wakeBit: the clock of a chat with wake-ups waiting, last and muted (js/wake-marks.js, 2026-12-11) // the time ends the chip line, at the row's bottom right (2026-12-04)
	rowMarks(row, s); row.querySelector('.dot').setAttribute('role', 'img');
	// Phone gestures: a swipe RIGHT arms the row, a second one archives it (Ben, 2026-11-16); a press and hold opens the row's
	// menu, and a held pinned row can be dragged to a new place (2026-11-18). All of it is the delegated handler below (RG).
	const armed = () => S.armId === s.id && Date.now() - (S.armAt || 0) < ARM_MS;
	const under = h('div', { class: 'under' }, armed() ? 'Release to archive' : 'Swipe again to archive');
	const wrap = h('div', { class: 'srow-wrap' + (armed() ? ' armed' : '') + (s.pinned && !s.archivedRow ? ' pin' : ''), 'data-id': s.id, 'data-project': projOf(s) }, under, row);
	pfObserver?.observe(row);
	row.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'mouse') return; clearTimeout(row._pf); row._pf = setTimeout(() => prefetch(s.id, true), 120); }); row.addEventListener('pointerleave', () => clearTimeout(row._pf));
	row.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll on a middle press
	row.addEventListener('auxclick', (e) => { if (e.button !== 1 || s.archivedRow) return; e.preventDefault(); popOut(s.id); }); // middle-click pops out
	row.addEventListener('contextmenu', (e) => { e.preventDefault(); if (Date.now() < RG.swallow || Date.now() - RG.touchAt < 1500 || Date.now() - (RG.kbMenu || 0) < 1000) return; rowMenu(row._s); }); // right-click or the menu key (a touch's own hold opens it on a phone; Android's long-press contextmenu is ignored)
	row.addEventListener('click', (e) => { if (Date.now() < RG.swallow) { e.preventDefault(); return; } if (e.metaKey && !e.ctrlKey && !e.altKey && !s.archivedRow) { e.preventDefault(); popOut(s.id); return; } go(`#/s/${s.id}`); if (S.current === s.id) $app.classList.remove('drawer-open'); if (fine && !$input.disabled) $input.focus({ preventScroll: true }); }); // desktop: straight to the message box (Ben, 2026-11-16)
	row._s = s;
	return wrap;
}
async function archive(s) {
	try { await api('PATCH', `/api/sessions/${s.id}`, { archived: true }); } catch (e) { paintSessions(true); fail(e); return false; }
	S.archivedAt = 0; ARCH_FORCE = true; // the Archived fold refetches // repaint: the swiped row slides back (a fresh row, not the kept one)
	if (S.current === s.id) go('#/');
	await loadSessions();
	toast(`Archived "${trunc(s.title, 28)}"`, { label: 'Undo', run: async () => { await api('PATCH', `/api/sessions/${s.id}`, { archived: false }).catch(fail); S.archived = S.archived?.filter((x) => x.id !== s.id) || null; ARCH_FORCE = true; loadSessions(); } }); // never in Archived and Recent at once
	return true;
}
/* Row gestures (2026-11-18, task board: "pinned chat order should be fixed, and able to be reordered by dragging. Pinning should be
   doable on mobile by a press and hold that opens a menu ... The swipe to archive on mobile is a bit unresponsive").
   One delegated handler on #sessions instead of pointer events on each row. What made the swipe feel dead: (1) every /api/feed
   repaint could rebuild or move the row under the finger (a working chat changes its row every few seconds), which dropped the
   pointer capture and ended the stroke, so paintSessions() now waits while a finger is on a row (RG.on) and repaints once at
   the end; (2) the row moved on raw pointermove with a hard stop at 120 px, 80 px needed, so it felt stuck: it now follows the
   finger one to one up to the threshold (a third of the row, 70-110 px) with a little rubber band past it, drawn once a frame,
   the label and tint say when letting go will count, and a quick flick counts too; (3) the browser could claim the stroke as a
   scroll before 12 px of sideways travel; the decision is now made at 8 px, sideways wins at 1.1x.
   Two swipes to archive stay (his choice, 2026-11-16): the first arms the row (6 s), the second archives.
   Press and hold (HOLD_MS, still) lifts the row; letting go opens rowMenu() (also right-click / the menu key on desktop).
   A held PINNED row that then moves up or down is dragged: the other pinned rows make room, letting go drops it there
   (PUT /api/pins). With a mouse a pinned row is dragged straight away (8 px vertical). Not while searching (no Pinned section).
   An UNPINNED row dragged up into the Pinned section pins it there (task board, 2026-12-01: "Dragging up from the unpinned
   section to the pinned section should pin the chats"): its drag list is the pinned rows plus itself at the end; once its top
   is above the last pinned row's bottom (+ PIN_REACH) it shows .pinning, and letting go there pins it in that slot (PATCH
   pinned, then PUT /api/pins). Let go below that and it slides back, unchanged. Only upward strokes start it, and only while
   there is a Pinned section (the menu's Pin covers the rest). */
function rgDone(tok) { if (tok != null && tok !== RG.tok) return; RG.on = null; RG.lock = false; if (RG.repaint) { RG.repaint = false; paintSessions(); } }
initRowMenuKey({ RG, rowMenu, headMenu: (hd) => (hd.classList.contains('secthead') ? SX.sectMenu(hd.dataset.section) : projMenu(hd.dataset.project)) }); /* js/row-menu-key.js: ⌥Enter / ⇧F10 / the menu key on a focused row */ const rowDrag = initRowDrag({ S, paintSessions, loadSessions }), { movePin } = rowDrag; /* js/row-drag.js */ const { dragStart, dragMove, dragEnd, rowDraggable, rowUp, moveItems } = initSidebarDrag({ S, RG, $, HOLD_MS, paintSessions, projOf, moveProject, pinProject, setProjFold, moveChat, projMenu, chipMenu, keyList, closeSheet, rowDrag, SX }); let RPM = null; const RP = { peekCard: (s) => (RPM ||= import('/js/row-peek.js').then((m) => m.initRowPeek({ fine }))).then((p) => p.peekCard(s), () => { RPM = null; }) }; initRowWheel({ S, RG, ARM_MS, list: $('sessions'), archive, toast, paintSessions }); app.SJ = initSidebarJump({ $, h }); // js/sidebar-drag.js: chip, header and chat drags onto the groups; js/row-peek.js: the held row's preview card (loaded the first time a row menu opens); js/row-wheel.js: the trackpad's swipe to archive (Taller rows, 2026-12-04)
// the row's menu: press and hold on a phone, right-click or the menu key on desktop
function rowMenu(s) {
	if (!s) return;
	const pins = S.visible.filter((x) => x.pinned && !x.archivedRow), pi = pins.findIndex((x) => x.id === s.id), searching = Boolean((S.q || '').trim());
	const items = s.archivedRow ? [
		{ name: 'Open', run: () => openById(s.id) },
		{ name: 'Unarchive', desc: 'Back in the list', run: () => unarchive(s) },
	] : [
		{ name: s.pinned ? 'Unpin' : 'Pin', run: () => togglePin(s) },
		...moveItems(s),
		{ name: (S.pinnedProjects.includes(projOf(s)) ? 'Unpin project ' : 'Pin project ') + trunc(projOf(s), 24), desc: 'A group under the pinned chats', run: () => togglePinProject(projOf(s)) }, ...SX.rowItems(s), // Move to section… (js/sections.js)
		s.pinned && !searching && pi > 0 ? { name: 'Move up', desc: 'Or hold and drag it', run: () => movePin(s, -1) } : null,
		s.pinned && !searching && pi >= 0 && pi < pins.length - 1 ? { name: 'Move down', desc: 'Or hold and drag it', run: () => movePin(s, 1) } : null,
		{ name: 'Rename', run: () => renameSheet(s) }, { name: 'Auto-rename', desc: 'Name it from what the chat is about', run: () => renameChat(s.id, '') }, // Auto-rename (Ben, 2026-12-04): the Haiku naming of /rename with no name (composer.js renameChat)
		s.pendingMove ? { name: 'Cancel move', desc: moveWord(s).slice(2), run: () => cancelMove(s) } : null, s.unread ? { name: 'Mark as read', run: async () => { try { await api('POST', `/api/sessions/${s.id}/seen`, {}); loadSessions(); } catch (e) { fail(e); } } } : null,
		wakeMenuItem(s, { openSheet, closeSheet, go, current: S.current }), fine && !POPOUT ? { name: 'Open in a new window', run: () => popOut(s.id) } : null, // wakeMenuItem: Wake-ups, when it has any (js/wake-marks.js)
		{ name: 'Archive', desc: 'Hide it from the list (Undo in the toast)', run: () => archive(s) },
	].filter(Boolean);
	keyList({ title: trunc(s.title, 60), items, onPick: (it) => { closeSheet(); it.run(); }, cls: 'rowmenu' })?.then?.(() => RP.peekCard(s)); // then the held row's whole preview above the sheet (js/row-peek.js; keyList opens the sheet once its module is in)
}
(() => {
	const list = $('sessions');
	let G = null; // the stroke under way: { s, row, wrap, x0, y0, dx, mode: null|'held'|'swipe'|'drag'|'scroll', timer, drag, vx, lt, lx, raf }
	const rowAt = (t) => { const row = t?.closest?.('.srow'); return row && !t.closest('.row-pin, .row-archive') && row._s ? row : null; };
	const past = (g = G) => Math.max(70, Math.min(110, (g.w || 300) / 3));
	const drawSwipe = () => {
		if (G.raf) return;
		G.raf = requestAnimationFrame(() => {
			if (!G) return; G.raf = 0;
			const T = past(), x = G.dx <= T ? Math.max(0, G.dx) : T + (G.dx - T) * 0.4; // a little give past the point that counts
			G.row.style.transform = `translateX(${x}px)`;
			const on = G.dx >= T, armed = S.armId === G.s.id && Date.now() - (S.armAt || 0) < ARM_MS;
			if (on !== G.on || G.armed !== armed) { G.on = on; G.armed = armed; G.wrap.classList.toggle('past', on); G.under.textContent = on ? (armed ? 'Release to archive' : 'Release, then swipe again') : armed ? 'Swipe to archive' : 'Swipe again to archive'; if (on) navigator.vibrate?.(8); }
		});
	};
	const begin = (e, mouse) => {
		const row = rowAt(e.target); if (!row) return false;
		const t = mouse ? e : e.touches[0], wrap = row.parentElement;
		G = { s: row._s, row, wrap, under: wrap.querySelector('.under'), x0: t.clientX, y0: t.clientY, dx: 0, mode: null, mouse, w: row.getBoundingClientRect().width, trail: [[performance.now(), t.clientX]] };
		RG.on = G.s.id; RG.at = performance.now(); G.tok = ++RG.tok;
		const drag = rowDraggable(wrap, G.s); G.up = rowUp(wrap, G.s); // an unpinned row starts upward only (the Pinned section), unless a pinned project's group lies below it
		if (!mouse) G.timer = setTimeout(() => {
			if (!G || G.mode) return;
			G.mode = 'held'; G.canDrag = drag; RG.lock = true; navigator.vibrate?.(12);
			wrap.classList.add('held');
			// nothing to drag: the menu at once (G stays, so the lift's touchend is eaten and does not also open the chat)
			if (!drag) { G.menued = true; wrap.classList.remove('held'); RG.on = null; rowMenu(G.s); if (RG.repaint) { RG.repaint = false; paintSessions(); } }
		}, HOLD_MS);
		else G.canDrag = drag;
		return true;
	};
	const move = (e, mouse) => {
		if (!G || G.mouse !== mouse) return;
		if (mouse && !e.buttons) return finish(false); // let go outside the window
		const t = mouse ? e : e.touches[0], dx = t.clientX - G.x0, dy = t.clientY - G.y0;
		const now = performance.now(); G.trail.push([now, t.clientX]); while (G.trail.length > 2 && now - G.trail[0][0] > 100) G.trail.shift(); // speed over the last 0.1 s, for a flick
		G.dx = dx;
		if (!G.mode) {
			if (mouse) { if (G.canDrag && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) && !(G.up && dy > 0)) { G.drag = dragStart(G.wrap, G.y0); G.mode = G.drag ? 'drag' : 'scroll'; RG.lock = Boolean(G.drag); } else if (!G.s.archivedRow && dx > 8 && dx > Math.abs(dy) * 1.1) { G.mode = 'swipe'; RG.lock = true; G.wrap.classList.add('sw'); G.row.style.transition = 'none'; G.x0 += 8; G.dx = t.clientX - G.x0; } else if (Math.hypot(dx, dy) > 8) G.mode = 'scroll'; if (G.mode !== 'drag' && G.mode !== 'swipe') return; } // a mouse drag to the right swipes like a finger (Taller rows, 2026-12-04)
			else {
				if (Math.hypot(dx, dy) < 8) return;
				clearTimeout(G.timer);
				if (!G.s.archivedRow && dx > 0 && dx > Math.abs(dy) * 1.1) { G.mode = 'swipe'; RG.lock = true; G.wrap.classList.add('sw'); G.row.style.transition = 'none'; G.x0 += dx > 8 ? 8 : 0; G.dx = t.clientX - G.x0; }
				else { G.mode = 'scroll'; G = null; rgDone(); return; } // the list scrolls; the sidebar's own swipe-left is the drawer's
			}
		}
		if (G.mode === 'held') {
			if (G.menued) { if (e.cancelable) e.preventDefault(); return; }
			if (G.canDrag && Math.abs(dy) > 6 && !(G.up && dy > 0)) { G.drag = dragStart(G.wrap, G.y0); G.wrap.classList.remove('held'); G.mode = G.drag ? 'drag' : 'held'; }
			if (e.cancelable) e.preventDefault(); // a held row does not scroll the list
			if (G.mode !== 'drag') return;
		}
		if (G.mode === 'swipe') { if (e.cancelable) e.preventDefault(); drawSwipe(); }
		else if (G.mode === 'drag') { if (e.cancelable) e.preventDefault(); dragMove(G.drag, t.clientY, t.clientX); }
	};
	const finish = (ok, e) => {
		const g = G; if (!g) return; G = null; clearTimeout(g.timer); cancelAnimationFrame(g.raf);
		const { row, wrap, s } = g;
		if (g.mode && g.mode !== 'scroll') { RG.swallow = Date.now() + 450; if (e?.cancelable) e.preventDefault(); }
		if (g.mode === 'held') { wrap.classList.remove('held'); if (ok && !g.menued) rowMenu(s); }
		else if (g.mode === 'drag') { dragEnd(g.drag, ok); rgDone(g.tok); if (g.drag.still && !g.mouse) rowMenu(s); return; } // the DOM is already in its new order; the save goes on without holding the list
		else if (g.mode === 'swipe') {
			const now = performance.now(), recent = g.trail.filter(([t]) => now - t <= 100), vx = recent.length > 1 ? (recent[recent.length - 1][1] - recent[0][1]) / Math.max(16, now - recent[0][0]) : 0; // moving at the release, not before a pause
			const T = past(g), counted = ok && (g.dx >= T || (g.dx > 40 && vx > 0.35)), armed = S.armId === s.id && Date.now() - (S.armAt || 0) < ARM_MS;
			window.__rgLast = { dx: g.dx, vx, counted, armed }; // read by test/e2e-row-gestures.mjs
			wrap.classList.remove('past');
			row.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
			if (counted && armed) { S.armId = null; row.style.transform = 'translateX(100%)'; setTimeout(() => { rgDone(g.tok); archive(s); }, 170); return; }
			row.style.transform = '';
			if (counted) { S.armId = s.id; S.armAt = Date.now(); for (const w of document.querySelectorAll('.srow-wrap.armed')) w.classList.remove('armed'); wrap.classList.add('armed'); toast('Swipe right again to archive'); setTimeout(() => { if (!(S.armId === s.id && Date.now() - (S.armAt || 0) < ARM_MS)) wrap.classList.remove('armed'); }, ARM_MS + 100); }
			setTimeout(() => { row.style.transition = ''; if (!row.style.transform) wrap.classList.remove('sw'); }, 220);
		}
		rgDone(g.tok);
	};
	document.addEventListener('touchstart', () => { if (G) finish(false); }, { capture: true, passive: true }); // a stroke whose end never came (the menu's sheet took the touch)
	list.addEventListener('touchstart', (e) => { RG.touchAt = Date.now(); if (e.touches.length === 1) begin(e, false); }, { passive: true });
	list.addEventListener('touchmove', (e) => move(e, false), { passive: false });
	// a row rebuilt while held gets its touchend on the removed element, which reaches nobody: so the flag also runs out (1.5 s)
	for (const t of ['touchend', 'touchcancel']) document.addEventListener(t, (e) => { if (!e.touches.length) RG.touchAt = 0; }, { capture: true, passive: true });
	list.addEventListener('touchend', (e) => finish(true, e), { passive: false });
	list.addEventListener('touchcancel', () => finish(false));
	list.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' || e.button !== 0 || G) return; begin(e, true); });
	addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') move(e, true); });
	addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse' && G?.mouse) finish(true, e); });
	addEventListener('keydown', (e) => { if (e.key === 'Escape' && G?.mode === 'drag') { e.preventDefault(); e.stopPropagation(); finish(false); } }, true);
	addEventListener('blur', () => { if (G) finish(false); });
})();
/* Brody's pocket (Ben, 2026-11-17: "scrolling down in sidebar should expose the brody gif so that the chats at top of the list
   become reachable from bottom of screen"; "a little bit of resistance before showing the brody gif ... it should snap").
   Phone layout only. At the top of the list a downward pull first moves the list only a little (RES px of finger for ~GIVE px
   of list), then follows the finger; let go past the resistance and the list snaps down by H with Brody above it, else it
   snaps back. Open, an upward drag follows the finger and snaps it shut. Taps on rows work in both states. The pocket closes
   when the sidebar closes.
   Past Brody (task board, 2026-11-29: "swiping down past the Brody panel should focus the search bar"): pulling on down once
   the list is at Brody's height (open, or the same long stroke from shut) stretches it a little with a hint at the top; let go
   SEARCH px of finger past that and the pocket shuts and the search box takes focus (in the touchend itself, so iOS raises
   the keyboard). Less than that and it settles open as before. */
const brody = (() => {
	const wrap = $('sesswrap'), list = $('sessions'), pocket = $('brody');
	const RES = 70, GIVE = 18, PAST = 36; // finger px of resistance, list px it gives meanwhile, px past it that opens on release
	const SEARCH = 90, STRETCH = 0.45, STRETCH_MAX = 48; // finger px past Brody that focus the search box; how the list stretches meanwhile
	const hint = $('brodyhint');
	let H = 0, open = false, y0 = null, x0 = 0, dx1 = 0, base = 0, off = 0, mode = null, beyond = 0; // mode: null undecided, 'pull', 'none'; beyond: finger px past Brody
	const size = () => { H = 224; // about Brody's height (Ben: "only about the height of the gif, mid way down the screen")
		 wrap.style.setProperty('--brody-h', H + 'px'); };
	const draw = (px) => {
		off = px; list.style.transform = px ? `translateY(${px}px)` : '';
		const k = Math.max(0, Math.min(1, (px - GIVE) / Math.max(1, H * 0.6 - GIVE)));
		pocket.style.opacity = String(px <= GIVE ? 0 : Math.min(1, k * 1.4)); wrap.style.setProperty('--brody-s', String(0.7 + 0.3 * k));
	};
	const snap = (to) => {
		open = to; wrap.classList.add('snapping'); wrap.classList.toggle('brody-open', to); draw(to ? H : 0);
		clearTimeout(snap.t); snap.t = setTimeout(() => { wrap.classList.remove('snapping', 'pulling'); }, 360);
	};
	const pullAt = (dy) => dy <= RES ? GIVE * Math.sin((dy / RES) * Math.PI / 2) : GIVE + (dy - RES) * 0.95; // eases into the stop, then follows
	const atH = () => RES + (H - GIVE) / 0.95; // finger px of a pull from shut that bring the list to Brody's height
	const past = (e) => { // e finger px further down than Brody's height: stretch a little, show the hint
		beyond = Math.max(0, e); draw(H + Math.min(STRETCH_MAX, beyond * STRETCH));
		const k = Math.min(1, beyond / SEARCH), go = beyond >= SEARCH;
		hint.style.opacity = String(beyond > 6 ? Math.max(0.35, k) : 0);
		if (go !== hint.classList.contains('go')) { hint.classList.toggle('go', go); hint.textContent = go ? 'Release to search' : 'Pull to search'; }
	};
	const unhint = () => { beyond = 0; hint.style.opacity = '0'; hint.classList.remove('go'); hint.textContent = 'Pull to search'; };
	list.addEventListener('touchstart', (e) => {
		y0 = null; mode = null; if (wide.matches || e.touches.length !== 1 || $('drawer').classList.contains('searching')) return;
		if (!open && list.scrollTop > 0) return;
		size(); unhint(); const t = e.touches[0]; y0 = t.clientY; x0 = t.clientX; dx1 = 0; base = open ? H : 0;
	}, { passive: true });
	list.addEventListener('touchmove', (e) => {
		if (y0 == null || mode === 'none') return;
		if (RG.lock && mode !== 'pull') { mode = 'none'; return; } // a held or dragged row
		const t = e.touches[0], dy = t.clientY - y0, dx = t.clientX - x0; dx1 = dx;
		if (!mode) {
			if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) { mode = 'none'; return; } // a row swipe or closing the sidebar
			if (Math.abs(dy) < 6) return;
			if (!open && (dy < 0 || list.scrollTop > 0)) { mode = 'none'; return; } // an ordinary scroll down the list
			mode = 'pull'; wrap.classList.remove('snapping'); wrap.classList.add('pulling');
		}
		if (e.cancelable) e.preventDefault();
		if (!open) { const d = Math.max(0, dy); if (d <= atH()) { beyond = 0; draw(pullAt(d)); } else past(d - atH()); }
		else if (dy < 0) { beyond = 0; draw(Math.max(0, H + dy)); }
		else past(dy);
		if (!beyond && hint.style.opacity !== '0') unhint();
	}, { passive: false });
	const end = (e) => {
		if (y0 == null) return; y0 = null; if (mode !== 'pull') { mode = null; return; } mode = null;
		// not when the stroke also went well sideways (the drawer's own swipe may be closing it) or the drawer is shut
		const toSearch = beyond >= SEARCH && e?.type === 'touchend' && Math.abs(dx1) <= 40 && !$('drawer').inert && $app.classList.contains('drawer-open'); unhint();
		if (toSearch) { snap(false); const q = $('sq'); q.focus({ preventScroll: true }); q.select(); return; } // past Brody: to the search box
		if (!open) snap(off > GIVE + PAST * 0.95); // past the resistance: open
		else snap(off > H - 50); // dragged up more than 50 px: shut
	};
	list.addEventListener('touchend', end); list.addEventListener('touchcancel', end);
	addEventListener('resize', () => { if (open) { size(); draw(H); } });
	return { close: () => { y0 = null; mode = null; if (open || off) { open = false; wrap.classList.remove('brody-open', 'pulling', 'snapping'); unhint(); draw(0); } }, isOpen: () => open };
})();
/* hide the sidebar on desktop (Ben, 2026-11-16): a click on its edge (2026-11-17; was « in its header), Ctrl+[ , or ☰ to bring it back; kept per browser */
function toggleSidebar(hide = !$app.classList.contains('side-hidden')) {
	if (POPOUT) return; // a popped-out chat has no sidebar
	if (!wide.matches) { $app.classList.toggle('drawer-open'); if ($app.classList.contains('drawer-open')) loadSessions(); syncDrawer(); return; } // phone: the drawer instead
	$app.classList.toggle('side-hidden', hide);
	try { localStorage.setItem('sidebar-hidden', hide ? '1' : ''); } catch {}
}
function openById(id) { if (!id || POPOUT) return; go(`#/s/${id}`); $app.classList.remove('drawer-open'); syncDrawer(); requestAnimationFrame(() => { document.querySelector('.srow.current')?.scrollIntoView({ block: 'nearest' }); if (fine) $input.focus(); }); }
// Ctrl+X (Ben, 2026-11-16; was ⌥X, ⌥A): archive the open conversation, then open its neighbour in the list (the next one, or the one above if it was last)
async function archiveCurrent() {
	if (!S.current) return toast('Open a chat to archive it.');
	const rows = S.visible || [], i = rows.findIndex((s) => s.id === S.current);
	const s = rows[i] || S.sessions.find((x) => x.id === S.current); if (!s) return toast('This chat is not in the list yet.');
	const next = i >= 0 ? (rows[i + 1] || rows[i - 1])?.id : rows[0]?.id; // outside the filtered list: the list's first row
	if (POPOUT) { if (await archive(s)) window.close(); return; } // archiving a popped-out chat closes its window
	if (await archive(s) && next) openById(next);
}
function stepSession(d) {
	if (POPOUT) return; // a popped-out window holds its one chat
	const ids = (S.visible || []).map((s) => s.id); if (!ids.length) return;
	const i = ids.indexOf(S.current), hid = i < 0 && !S.pinOpen && S.sessions.find((x) => x.id === S.current)?.pinned, nb = i < 0 && (SX.near(d) || (hid && d > 0 && ids[0])); if (hid && d < 0) { focusSearch(Boolean(S.qAll)); return; } if (nb) return openById(nb); if (d < 0 && i === 0) { if (document.activeElement !== $('sq')) focusSearch(Boolean(S.qAll)); return; } // ⌃/⌥↑ from the top conversation: the search box, like ↑ past the first row (Ben, 2026-11-30) // hid: a pinned chat the shut Pinned fold hides: ⌃↓ the first chat drawn, ⌃↑ the search box (as from the top chat)
	openById(ids[i < 0 ? (d > 0 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, i + d))]);
}
/* the conversation list by keyboard: entered with ← from the start of the message box */
function focusList() {
	if (POPOUT) return;
	if (wide.matches) { if ($app.classList.contains('side-hidden')) toggleSidebar(false); }
	else { $app.classList.add('drawer-open'); syncDrawer(); }
	requestAnimationFrame(() => { const row = $('sessions').querySelector('.srow.current') || $('sessions').querySelector('.secthead.current, .pinhead.current') || $('sessions').querySelector('.srow, .projhead, .secthead, .pinhead'); row?.focus(); row?.scrollIntoView({ block: 'nearest' }); });
}
$('sessions').addEventListener('keydown', (e) => {
	const row = e.target.closest?.('.srow, .projhead, .secthead, .pinhead'); if (!row) return; if (SX.pinKey(row, e) || (row.classList.contains('secthead') ? SX.headKey : SX.rowKey)(row, e)) return;
	if (row.classList.contains('projhead') && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); e.stopPropagation(); setProjFold(row.dataset.project, e.key === 'ArrowRight' && row.getAttribute('aria-expanded') !== 'true'); return; } // a group header: → toggles (Ben, 2026-12-11, as the sections' headers), ← shuts (Enter and Space click it)
	if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && row.dataset.id && !S.visible?.find((x) => x.id === row.dataset.id)?.archivedRow) { e.preventDefault(); e.stopPropagation(); popOut(row.dataset.id); return; } // ⌃/⌘Enter: pop it out
	if (e.altKey || e.ctrlKey || e.metaKey) { if (e.key === 'ArrowUp' && (e.ctrlKey !== e.altKey) && !e.metaKey && !e.shiftKey && row === $('sessions').querySelector('.srow, .projhead, .secthead, .pinhead')) { e.preventDefault(); e.stopPropagation(); $('sq').focus(); } return; } // ⌃/⌥↑ on the first row: the search box, like ↑ (Ben, 2026-11-30); elsewhere they step the open chat
	// typing on the list searches it (Ben, 2026-11-17): the letter goes into the search box, which takes focus (? stays the shortcuts sheet)
	if (!e.isComposing && ((e.key.length === 1 && e.key !== '?' && e.key !== ' ') || e.key === 'Backspace')) {
		e.preventDefault(); e.stopPropagation();
		const q = $('sq'); q.focus({ preventScroll: true });
		q.value = e.key === 'Backspace' ? q.value.slice(0, -1) : q.value + e.key; q.setSelectionRange(q.value.length, q.value.length);
		q.dispatchEvent(new Event('input')); return;
	}
	const rows = [...$('sessions').querySelectorAll('.srow:not(.fold-leaving *), .projhead:not(.fold-leaving *), .secthead:not(.fold-leaving *), .pinhead:not(.fold-leaving *)')], i = rows.indexOf(row); // the group headers are stops on the way; a fold's ghost is not (js/fold-motion.js)
	const to = e.key === 'ArrowDown' ? rows[i + 1] : e.key === 'ArrowUp' ? rows[i - 1] : e.key === 'Home' ? rows[0] : e.key === 'End' ? rows.at(-1) : null;
	if (to) { e.preventDefault(); to.focus(); to.scrollIntoView({ block: 'nearest' }); }
	else if (e.key === 'ArrowUp' && i === 0) { e.preventDefault(); focusChips(-1) || $('sq').focus(); } // the filter chips (Ben, 2026-11-30: "up from chats should still focus the filter buttons"); ⌃/⌥↑ go straight to search
	else if (['ArrowDown', 'ArrowUp'].includes(e.key)) e.preventDefault(); // at an end: stay put, do not scroll the page
	else if (e.key === 'ArrowRight' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!wide.matches) { $app.classList.remove('drawer-open'); syncDrawer(); } if (app.BD.on) bdFocusBack(); else if (!$input.disabled) $input.focus({ preventScroll: true }); }
});

/* Ctrl+Shift+F: the sidebar's own search box (shown on the sidebar, opened if hidden) */
// ⌃R (Ben, 2026-11-16: "ctrl r to open archive or a search all"): the same box over everything, archived conversations too
async function loadArchived(force = false) {
	if (!force && S.archived && Date.now() - (S.archivedAt || 0) < 60_000) return;
	try { S.archived = (await api('GET', '/api/sessions?scope=archive&limit=2000')).sessions.map((x) => ({ ...x, archivedRow: true })); S.archivedAt = Date.now(); } catch {}
}
function setSearchAll(all) {
	S.qAll = all; S.qOpen = false; $('sq').placeholder = all ? 'Search all, including archived' : 'Search chats, files and meetings';
	$('drawer').classList.toggle('search-all', all); $('sqk').textContent = fine ? `${app.CTRL}${all ? 'R' : 'G'}` : '';
	if (all) loadArchived().then(() => S.qAll && paintSessions());
	paintSessions(); if (S.q?.trim()) S.qwait = runSearch();
}
function focusSearch(all = false) {
	if (POPOUT) return;
	setSearchAll(all);
	if (wide.matches) { if ($app.classList.contains('side-hidden')) toggleSidebar(false); }
	else { $app.classList.add('drawer-open'); syncDrawer(); }
	const q = $('sq'); q.focus(); q.select(); if (document.activeElement !== q) requestAnimationFrame(() => { q.focus(); q.select(); }); // now when it can (keys typed right after ⌃G must land), after the layout when the drawer or sidebar was just opened
}
/* The search itself runs on the server (Ben, 2026-11-17: "more fuzzy including more of the transcripts"): one request at a time,
   the newest typing next. The list keeps what it shows until the answer is here (usually well under 0.1 s), so rows do not jump
   twice a key; after 350 ms without one it falls back to the page's own filter. */
const qresFresh = () => Boolean(S.qres && S.qres.q === (S.q || '').trim() && S.qres.all === Boolean(S.qAll));
let qBusy = false, qNext = false, qFallback = null, qRetry = null;
let qRun = null; // the running round of requests: typing during it joins it, so Enter can wait for the newest answer
function runSearch() { if (qBusy) { qNext = true; return qRun; } qBusy = true; return (qRun = searchLoop()); }
async function searchLoop() {
	try {
		for (;;) {
			qNext = false; clearTimeout(qRetry);
			const q = (S.q || '').trim(), all = Boolean(S.qAll); if (!q) break;
			let r = null; try { r = await api('POST', '/api/search', { q, all }); } catch {}
			if (q === (S.q || '').trim() && all === Boolean(S.qAll)) {
				clearTimeout(qFallback);
				if (r?.rows) {
					const keep = S.qmoved ? S.visible?.[S.qsel]?.id : null;
					S.qres = { q, all, rows: r.rows, total: r.total, pending: r.pending };
					if (keep) { const j = r.rows.findIndex((x) => x.id === keep); S.qsel = j >= 0 && (S.qOpen || j < QFEW) ? j : 0; }
					// the index is still being filled (first search after a restart): ask again shortly
					if (r.pending) qRetry = setTimeout(() => { if (qresFresh()) S.qwait = runSearch(); }, 1500);
				}
				paintSessions();
			}
			if (!qNext) break;
		}
	} finally { qBusy = false; }
}
/* Files and meetings below the chats (Ben, 2026-12-02 design review: one search box; ⌃G used to open a palette): js/search-all.js, imported on the first keystroke. */ let XT = null, XTLoading = false;
function extras(q) {
	if (XT) return XT.query(q); if (XTLoading) return; XTLoading = true;
	import('/js/search-all.js').then((m) => { XT = m.createExtras({ openViewer, go, popTarget, all: () => Boolean(S.qAll), done: () => { endSearch(false); if (!wide.matches) { $app.classList.remove('drawer-open'); syncDrawer(); } },
		onChange: () => { if (!XT.el.isConnected && qresFresh()) return paintSessions(); /* the section joins the list with the next paint of the chat answer */ S.qsel = Math.min(S.qsel || 0, Math.max(0, (S.visible?.length || 0) + QB() + XT.rows.length - 1)); markHit(document.activeElement === $('sq') || Boolean(S.qmoved), false); } });
		if (S.q?.trim()) XT.query(S.q); }).catch(() => { XTLoading = false; }); // offline: the chat results still work
}
function endSearch(back) { XT?.clear(); S.qOpen = false; const q = $('sq'); const had = Boolean(q.value || S.qAll); q.value = ''; S.q = ''; S.qsel = 0; S.qres = null; clearTimeout(qFallback); clearTimeout(qRetry); if (S.qAll) setSearchAll(false); else paintSessions(); if (back) { if (!wide.matches) { $app.classList.remove('drawer-open'); syncDrawer(); } if (fine) $input.focus(); } return had; }
$('sq').addEventListener('input', (e) => {
	S.q = e.target.value; S.qsel = 0; S.qmoved = false; S.qOpen = false; clearTimeout(qFallback);
	if (!S.q.trim()) { S.qres = null; XT?.clear(); paintSessions(); return; }
	extras(S.q);
	S.qwait = runSearch(); qFallback = setTimeout(() => { if (!qresFresh()) paintSessions(); }, 350);
});
$('sq').addEventListener('focus', () => { S.qsel = 0; markHit(true, true); });
// phone: while the search box has focus the sidebar's foot (host bar, usage, New / view buttons) is hidden, so more rows show above the keyboard.
// It comes back a moment after the blur, so a tap on a row lands before the list changes height.
// the box's clear button: empties the text (an "all, including archived" search stays on) and leaves the focus where it was,
// so the phone keyboard neither closes nor opens
$('sqx').addEventListener('mousedown', (e) => e.preventDefault());
$('sqx').addEventListener('click', () => { const q = $('sq'); if (!q.value) return; q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); });
let sqFootT = 0;
$('sq').addEventListener('focus', () => { clearTimeout(sqFootT); $('drawer').classList.add('sqfocus'); });
$('sq').addEventListener('blur', () => { clearTimeout(sqFootT); sqFootT = setTimeout(() => { if (document.activeElement !== $('sq')) $('drawer').classList.remove('sqfocus'); }, 300); });
$('sq').addEventListener('blur', () => setTimeout(() => { if (!S.q && document.activeElement !== $('sq')) markHit(false); }, 150)); // the highlight goes with the focus
$('sq').addEventListener('keydown', async (e) => {
	if (e.isComposing) return;
	const n = (S.visible?.length || 0) + QB() + (S.q?.trim() && XT ? XT.rows.length : 0); // the chats, "Show N more chats", then the related, file and meeting rows
	if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey && !e.ctrlKey) {
		e.preventDefault();
		// with nothing typed, ↑ from the top goes to the filter chips instead of wrapping to the oldest conversation
		if (e.key === 'ArrowUp' && !S.q && !(S.qsel || 0) && focusChips(-1)) { markHit(false); return; }
		if (!n) return; S.qsel = ((S.qsel || 0) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; S.qmoved = true; markHit(true, true);
	}
	else if (e.key === 'Enter') {
		e.preventDefault(); const pop = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey; if (pop) e.stopPropagation(); // ⌃/⌘Enter: the selected result opens in a window of its own; the search stays (Ben, 2026-12-03)
		// Enter typed faster than the answer: wait for it briefly, so it opens the best match of what was typed, not of the list before
		if (S.q.trim() && !qresFresh()) { await Promise.race([S.qwait, new Promise((r) => setTimeout(r, 800))]); if (!qresFresh()) paintSessions(); }
		if (S.q.trim() && XT && XT.pend) await Promise.race([XT.pend, new Promise((r) => setTimeout(r, 800))]);
		const xi = (S.qsel || 0) - (S.visible?.length || 0) - QB(); if (QB() && xi === -1) { S.qOpen = true; paintSessions(); markHit(true, true); return; } // Enter on "Show N more chats": the rest, selection stays (now on the 6th)
		if (XT && S.q.trim() && XT.rows[xi]) return pop ? e.repeat || XT.pop(xi) : XT.open(xi); // a file or meeting row (its done() ends the search)
		const hit = S.visible?.[S.qsel], id = hit?.id; if (pop) { if (id && !hit.archivedRow && !e.repeat) popOut(id); return; } endSearch(false); if (id) openById(id);
	}
	else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!endSearch(false)) endSearch(true); }
});
/* The filter chips by keyboard (Ben, 2026-11-17: "navigable by arrow keys and space/enter should select them"): ←→ Home End walk a
   row, ↑↓ go between the search box, the account row, the project row and the list, Space or Enter picks the chip in focus.
   Reached with ↑ from the first conversation of the list, ↑ in the empty search box, or Tab. */
function focusChips(which, at = null) { // which: 0 the account row, 1 the project row, -1 the lowest one showing
	if ($('drawer').classList.contains('searching')) return false;
	const boxes = [$('chips-acct'), $('chips')].filter((b) => !b.hidden && b.children.length);
	const box = which === -1 ? boxes.at(-1) : boxes.find((b) => b === [$('chips-acct'), $('chips')][which]);
	const c = box && (at === 'first' ? box.firstElementChild : box.querySelector('.on') || box.firstElementChild); if (!c) return false;
	c.focus(); c.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return true;
}
function chipKeys(e) {
	const c = e.target.closest?.('.chip-f'); if (!c || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
	const box = c.parentElement, all = [...box.children], i = all.indexOf(c), top = box.id === 'chips-acct';
	let to = null, done = true;
	if (e.key === 'ArrowRight') to = all[i + 1] || (top && !$('projbtn').hidden ? $('projbtn') : null); else if (e.key === 'ArrowLeft') to = all[i - 1]; // → past the account row's last chip: the folder button
	else if (e.key === 'Home') to = all[0]; else if (e.key === 'End') to = all.at(-1);
	else if (e.key === 'ArrowUp') { if (top || !focusChips(0)) $('sq').focus(); }
	else if (e.key === 'ArrowDown') { if (!top || !focusChips(1)) { const row = $('sessions').querySelector('.srow, .projhead, .secthead, .pinhead'); row?.focus(); row?.scrollIntoView({ block: 'nearest' }); } }
	else if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) c.click(); } // paintSessions puts the focus back on the rebuilt chip
	else if (e.key === 'Escape' && !top) { setProjOpen(false); paintSessions(); $('projbtn').focus(); } // the folder drop-down shuts
	else done = false;
	if (to) { to.focus(); to.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
	if (done) { e.preventDefault(); e.stopPropagation(); }
}
$('chips-acct').addEventListener('keydown', chipKeys); $('chips').addEventListener('keydown', chipKeys);
// Space is "pressed" on keyup for a button: the keydown above already picked it
for (const id of ['chips-acct', 'chips']) $(id).addEventListener('keyup', (e) => { if (e.key === ' ' && e.target.closest?.('.chip-f')) e.preventDefault(); });
return { SX, moveToSection: (s) => SX.moveSheet(s), manageSections: () => SX.manageSheet(), LM, RG, moveChat, cancelMove, moveProject, pinProject, projOf, togglePinProject, unpinProject, archive, unarchive, archiveCurrent, brody, focusList, focusSearch, lmSet, markBox, markChanged, openById, paintSessions, setSearchAll, stepSession, togglePin, toggleSidebar, toggleLive: () => setLive(true), cycleAccount: (d) => { const o = ['', ...S.accounts]; if (o.length < 3) return; S.account = o[(Math.max(0, o.indexOf(S.account)) + d + o.length) % o.length]; paintSessions(); toast('Sidebar: ' + (S.account || 'every account') + (S.live ? ', unread and working only (⌃U for all)' : '')); } };
}
