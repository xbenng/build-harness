// The file viewer's split screen on a phone (2026-11-30). See initViewerSplit() below.
import { h, api } from '/js/core.js'; import { kl } from '/js/keys.js';
import { iconSvg, icon } from '/js/icons.js';
import { initInlFold } from '/js/inl-fold.js';
import { along, ownsSwipe, leftScrollable, selectionIn, Trail, reduceMotion } from '/js/gesture.js';

/* Split screen on a phone (Ben, 2026-11-30, task board: "add split screen file view on mobile similar to desktop view. add a
   button to toggle while viewing the file. make the shade adjustable and come from top"). On a wide screen the viewer is a pane
   beside the chat; on a phone it covered the chat. Split puts it in a shade that drops from the top, with the chat below it and
   still usable (read a reply, type, tap another file link and the shade shows that one). The header's split button (btn())
   toggles split and full screen while a file is open; the choice is kept per browser (localStorage viewer-split, default full
   screen). The grip at the shade's foot (grip()) sets its height, a share of the app's height (viewer-splitf, --vsplit); dragged
   near the top it closes (a swipe up on the header had no room: it sits at the top), as does a swipe to the right anywhere on it. The layout is CSS only:
   #app.vsplit.viewing under 900 px, the chat's header hidden (Ben: "dont need chat header displayed"); nothing changes on a wide screen or in a viewer tab of its own. Called by viewer.js's
   initViewer() with $app, the wide-screen query, STANDALONE, its state V (V.head, V.stack), closeViewer() and back() (viewerBack);
   does nothing at load.
   Then (Ben, same day): "in split mode, just show the file at top, dont even show the file menu header bar". The shade has no
   header: the file starts at the top, and the grip strip at its foot carries the only controls, ‹ back (when there is a
   back stack), full screen and ✕ (grip(); its back button follows the stack each time the viewer repaints its header), and the
   header's "Updated" / "Deleted" mark, mirrored. */
/* Pulling the files pane out with a finger (Ben, 2026-12-23: "Make the file viewer gesture animate pulling out the pane when swiping left"),
   shared by the phone's swipe (app.js) and the wide layout's (initWideFilesSwipe): begin() once the stroke is clearly theirs, move(dx), end() at
   the lift, which settles it by distance and flick (design guide §11). The wide layout lays it over the chat while it moves (#app.vpull), so
   the transcript does not reflow under the finger. Thresholds, timing and why: docs/features/file-viewer.md ("The pane follows the finger"). */
const FLICK_V = 0.5, OPEN_SHARE = 0.3, OPEN_MAX = 160; // px: a full-width pane on a big screen (an iPad in portrait, 834) opens past 160 px, not 250
// Smooth on an iPad (Ben, 12-23: "still jittery"): no layout, fetch or rebuild while the finger moves (open(): the pane's frame, the chat's last
// list or "Loading…"; fill() two frames into the settle, a compositor transition), the width read at the lift, one transform write a frame.
export function initFilesPull({ V, $app, wide, open, fill, warm, close }) {
	let p = null, settleT = 0, mo = null; // p: the pull under way { x: px pulled out, trail, wide, cur, raf }; mo: drops .vpulled when the viewer closes
	const hook = () => { if (mo || !V.el) return; mo = new MutationObserver(() => { if (V.el.hidden) V.el.classList.remove('vpulled'); }); mo.observe(V.el, { attributes: true, attributeFilter: ['hidden'] }); V.body.addEventListener('scroll', () => { V.scrolledFiles = V.body.scrollTop > 2; }, { passive: true }); }; // a list left scrolled is not reused (it would jump to the top once filled; read in its own scroll, no layout)
	if (warm && matchMedia('(pointer: coarse)').matches) setTimeout(() => (window.requestIdleCallback || ((f) => f()))(() => { warm(); hook(); }), 2000); // the viewer's element made (hidden) when idle on a touch screen: the first pull does not lay the page out
	const at = (el, x) => { el.style.transform = `translateX(max(0px, calc(100% - ${Math.round(x)}px)))`; }; // max(): never past its resting place, with no width read
	return { get on() { return p !== null; },
		begin(ts) {
			clearTimeout(settleT); open();
			hook();
			V.el.classList.add('vpulled'); // the phone split shade's drop-in animation stays off for this opening (removed while hidden, so it never restarts)
			const w = wide.matches; if (w) $app.classList.add('vpull');
			V.el.classList.remove('vsettle'); V.el.classList.add('vpulling');
			p = { x: 0, trail: new Trail(0, ts), wide: w, cur: V.cur, raf: 0 }; at(V.el, 0);
		},
		move(dx, ts) { const q = p; if (!q) return; q.x = Math.max(0, Math.min(innerWidth, -dx)); q.trail.push(q.x, ts); q.raf ||= requestAnimationFrame(() => { q.raf = 0; if (p === q) at(V.el, q.x); }); },
		end(ts, lifted) {
			const s = p; p = null; if (!s) return; cancelAnimationFrame(s.raf);
			const el = V.el, w = el.offsetWidth || innerWidth, x = Math.min(s.x, w), v = lifted && s.trail.moved ? s.trail.speed(ts) : 0; // px/ms, + toward open
			const keep = v > FLICK_V || (v >= -FLICK_V && x > Math.min(w * OPEN_SHARE, OPEN_MAX)), left = keep ? w - x : x, mine = () => V.cur === s.cur && !el.hidden; // not if a row tapped while it slid (or a chat switch) put something else in it
			const done = () => { el.classList.remove('vpulling', 'vsettle'); el.style.transform = ''; el.style.removeProperty('--settle'); if (s.wide) $app.classList.remove('vpull'); if (!keep && mine()) close(); };
			if (reduceMotion() || left < 1) { done(); if (keep && mine()) fill(); return; }
			const ms = Math.round(Math.max(90, Math.min(180, Math.abs(v) > 0.05 ? left / Math.abs(v) : 180)));
			el.style.setProperty('--settle', `${ms}ms`); el.classList.add('vsettle'); at(el, keep ? w : 0);
			if (keep) requestAnimationFrame(() => requestAnimationFrame(() => { if (mine()) fill(); }));
			settleT = setTimeout(done, ms + 30);
		},
	};
}
/* The files pane by a touch swipe left on the chat in the wide layout (Ben, 2026-12-22, task board, on an iPad in landscape: "it doesn't
   open with a swipe gesture"; only the phone layout's swipe in app.js and the trackpad's opened it). Since 12-23 the pane follows the
   finger (initFilesPull above): undecided until the stroke goes 10 px left and 1.5 times more sideways than up or down, so taps and
   scrolling are untouched (given up once it goes 10 px right or scrolls more than it moves sideways); from then on the touch is claimed
   (no page scroll) and the pane moves with it. Not from something with touches of its own (ownsSwipe: the viewer, fields, toasts, dialogs),
   nor over a block that would scroll left, nor while text in the chat is selected (selectionIn), nor with a sheet up or the page
   pinch-zoomed, nor in a pop-out. Called once by viewer.js's initViewer() with the wide-screen query, can(el) (a chat is open, the touch is
   on it, no viewer is up) and the pull. */
export function initWideFilesSwipe({ wide, can, pull }) {
	let g = null; // the stroke: { x0, y0, on (claimed: the pane follows) }
	const el = (t) => (t?.nodeType === 1 ? t : t?.parentElement);
	const stop = (ts, lifted) => { const s = g; g = null; if (s?.on) pull.end(ts, lifted); };
	document.addEventListener('touchstart', (e) => {
		if (g?.on) return stop(e.timeStamp, false); // a second finger: settle by distance
		g = null; const t = el(e.target);
		if (!wide.matches || e.touches.length !== 1 || window.visualViewport?.scale > 1.02 || !t?.closest?.('#chat') || ownsSwipe(t) || leftScrollable(t) || selectionIn(t.closest('#chat')) || !document.getElementById('sheet')?.hidden || document.documentElement.classList.contains('popout') || !can(t)) return;
		g = { x0: e.touches[0].clientX, y0: e.touches[0].clientY, on: false };
	}, { passive: true });
	document.addEventListener('touchmove', (e) => {
		if (!g) return; if (e.touches.length !== 1) return stop(e.timeStamp, false);
		const x = e.touches[0].clientX, dx = x - g.x0, dy = Math.abs(e.touches[0].clientY - g.y0);
		if (!g.on) {
			if (dx > 10 || (dy > 10 && dy > Math.abs(dx))) { g = null; return; } // going right, or a scroll: not this
			if (!(along(-dx, dy, 10, 1.5) && e.cancelable)) return;
			g.on = true; g.x0 = x; document.activeElement?.blur?.(); pull.begin(e.timeStamp); // counted from here, so nothing jumps
		}
		e.preventDefault(); pull.move(x - g.x0, e.timeStamp);
	}, { passive: false });
	document.addEventListener('touchend', (e) => stop(e.timeStamp, true));
	document.addEventListener('touchcancel', (e) => stop(e.timeStamp, false)); // the system took the touch (a text selection, a system gesture)
}

// From one picture of the chat to the next (js/picture-steps.js), loaded with the first file opened, not at boot (perf watch 2026-12-20: its
// static import in viewer.js was one more request on every page load, past the budget). Until it has loaded, or if it cannot, it does nothing.
export function lazyPictureSteps(o) {
	let real = null, load = null, last = null; // last: the open it was told of while loading, given to it once it is there
	const ready = () => (load ||= import('/js/picture-steps.js').then((m) => { real = m.initPictureSteps(o); if (o.V.el) real.wire(); if (last && o.V.el && !o.V.el.hidden) real.opened(...last); last = null; }, () => { load = null; })); // could not load: inert, tried again on the next open
	return { ready, loaded: () => Boolean(real), opened: (...a) => (real ? real.opened(...a) : void (last = a)), wire: () => real?.wire(), on: () => Boolean(real?.on()), step: (...a) => real?.step(...a),
		closed: () => { last = null; real?.closed(); }, head: () => real?.head() || [], dress: (box) => (real ? real.dress(box) : box) };
}
export function initViewerSplit({ $app, wide, STANDALONE, V, closeViewer, back, openViewer, FILES }) {
const SP = { on: false, f: 0.45, ready: false };
const MIN = 0.2, MAX = 0.8, CLOSE_AT = 0.12;
const SPLIT_SVG = iconSvg('split', 18);
const FULL_SVG = iconSvg('fullscreen', 18);
// the saved choice, read once on the first use (the viewer is built on its first open); none saved: full screen on a phone, split on a tablet
// (a touch screen whose short side is 700 px or more, so not a desktop; Ben, 2026-12-23, iPad portrait in the app: "It doesn't resize")
const TABLET = () => Math.min(screen.width || 0, screen.height || 0) >= 700 && matchMedia('(pointer: coarse)').matches;
function load() {
	if (SP.ready) return; SP.ready = true;
	try { const saved = localStorage.getItem('viewer-split'); SP.on = saved == null ? TABLET() : saved === '1'; SP.f = Math.min(MAX, Math.max(MIN, Number(localStorage.getItem('viewer-splitf')) || SP.f)); } catch {}
	$app.classList.toggle('vsplit', SP.on && !STANDALONE); $app.style.setProperty('--vsplit', String(SP.f));
}
const on = () => { load(); return SP.on && !wide.matches && !STANDALONE; };
function set(v, keep = true) { // keep: also the default for chats with no record of their own (a restored chat's choice is not)
	SP.on = v; if (keep) try { localStorage.setItem('viewer-split', v ? '1' : '0'); } catch {}
	$app.classList.toggle('vsplit', v && !STANDALONE);
	for (const b of V.head?.querySelectorAll('.vsplitbtn') || []) paintBtn(b);
}
function paintBtn(b) {
	b.innerHTML = SP.on ? FULL_SVG : SPLIT_SVG;
	b.title = SP.on ? 'Full screen' : 'Split screen: the file on top, the chat below';
	b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', String(SP.on));
}
// called by every header paint, so it also brings the strip's back button up to date with the back stack
function btn() { load(); const b = h('button', { class: 'vbtn vsplitbtn', type: 'button', onclick: () => set(!SP.on) }); paintBtn(b); if (SP.back) SP.back.disabled = !V.stack.length; return b; }
const sbtn = (cls, label, html, run) => h('button', { class: 'vsbtn ' + cls, type: 'button', title: label, 'aria-label': label, html, onclick: (e) => { e.stopPropagation(); run(); } });
const BACK_SVG = iconSvg('back', 18);
const CLOSE_SVG = iconSvg('close', 18);
const TOC_SVG = iconSvg('outline', 18);
const EDIT_SVG = iconSvg('edit', 18);
// the shade's foot: drag to set its height (follows the finger, kept on release); let go near the top and it closes
function grip() {
	load();
	SP.back = sbtn('vsback', 'Back', BACK_SVG, () => { back(); if (SP.back.disabled) V.body?.focus({ preventScroll: true }); }); SP.back.disabled = true; // a press that empties the stack hides it: focus to the file
	const live = h('span', { class: 'vslive', 'aria-live': 'polite' });
	// the whole strip drags (but its buttons); only its middle says so to a screen reader, as a separator's children would be flattened
	const g = h('div', { class: 'vshade-grip', role: 'group', 'aria-label': 'File viewer', title: 'Drag to resize · drag to the top to close' },
		SP.back, live, h('span', { class: 'vsgap', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Drag to resize the file viewer' }),
		SP.toc = sbtn('vstoc', kl('Outline (⌃⇧O)'), TOC_SVG, () => V.head?.querySelector('.vtocbtn')?.click()), // the header's Outline button (js/outline.js)
		SP.edit = sbtn('vsedit', 'Edit this file here', EDIT_SVG, () => V.head?.querySelector('.vedit')?.click()), // the canvas (initCanvasHook below)
		sbtn('vsfull', 'Full screen', FULL_SVG, () => { set(false); V.head?.querySelector('.vsplitbtn')?.focus({ preventScroll: true }); }), sbtn('vsclose', 'Close (Esc)', CLOSE_SVG, closeViewer));
	SP.edit.hidden = true; SP.toc.hidden = true;
	// the header is hidden in split: its "Updated" / "Deleted" mark (viewer.js: live preview) is mirrored here, and every header
	// repaint (a lock screen's too) brings the back button up to date
	if (V.head) new MutationObserver(() => { const m = V.head.querySelector('.vlive'); live.replaceChildren(...(m ? [m.cloneNode(true)] : [])); SP.back.disabled = !V.stack.length; const e = V.head.querySelector('.vedit'); SP.edit.hidden = !e; SP.edit.classList.toggle('on', e?.getAttribute('aria-pressed') === 'true'); const t = V.head.querySelector('.vtocbtn'); SP.toc.hidden = !t; SP.toc.classList.toggle('on', t?.getAttribute('aria-pressed') === 'true'); }).observe(V.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed'] }); // aria-pressed: the Outline button paints itself a beat after the header
	g.addEventListener('pointerdown', (e) => {
		if (e.button || !on() || e.target.closest('button')) return; // the strip's buttons are taps, not drags
		e.preventDefault(); g.setPointerCapture(e.pointerId); $app.classList.add('vsplit-drag');
		let f = SP.f;
		const move = (ev) => { const r = $app.getBoundingClientRect(); f = Math.max(0.06, Math.min(MAX, (ev.clientY - r.top) / r.height)); $app.style.setProperty('--vsplit', f.toFixed(3)); $app.classList.toggle('vsplit-closing', f < CLOSE_AT); }; // CSS keeps a floor, so past the close line the shade fades instead of following
		const up = (ev) => {
			g.removeEventListener('pointermove', move); $app.classList.remove('vsplit-drag', 'vsplit-closing');
			if (ev.type === 'pointerup' && f < CLOSE_AT) { $app.style.setProperty('--vsplit', String(SP.f)); closeViewer(); return; } // pushed back into the top: closed, the old height next time
			const r = $app.getBoundingClientRect(), shown = V.el ? V.el.getBoundingClientRect().height / r.height : f; // what CSS let it be (its floor and ceiling in px)
			SP.f = Math.min(MAX, Math.max(MIN, Math.min(f, shown + 0.005))); $app.style.setProperty('--vsplit', SP.f.toFixed(3));
			try { localStorage.setItem('viewer-splitf', SP.f.toFixed(3)); } catch {}
		};
		g.addEventListener('pointermove', move); g.addEventListener('pointerup', up, { once: true }); g.addEventListener('pointercancel', up, { once: true });
	});
	return g;
}
/* The viewer follows each chat (Ben, 2026-11-30: "split screen and file viewer should follow each chat"). Each chat keeps its own
   viewer: the file (or the files pane) it had open, split or full screen, and how far it was scrolled. Leaving a chat records it
   (follow(from, to), called by openSession() in js/session.js on every switch, and pagehide for the open chat, so a reload
   brings it back); arriving shows that chat's viewer, or closes the viewer when it had none, the files pane included (until
   12-01 an open pane carried over to a chat with no viewer of its own and was then recorded for it, so it spread to every chat
   visited: Ben, "opens it on other chats even if it wasn't open in that chat"; viewer-chats2 drops those records once). A
   Following row in the pane keeps the pane for the chat it opens, on a wide screen (chat-sheets.js, paneAfter). Kept per
   browser in localStorage viewer-chats2 ({id: {p, split, top, at}}, newest CHATS_MAX); a chat left while its file is still loading
   keeps the record it had. Restoring a chat's split choice does not change the default (viewer-split) for chats with no record;
   toggling the button does. A popped-out window restores its chat's viewer but records nothing. The other views (board, jobs…)
   hide the viewer, and it is back with its chat. */
const CHATS_KEY = 'viewer-chats2', CHATS_MAX = 200;
// v2 (2026-12-01): the files pane no longer carries over, but it had been recorded for every chat it was carried into; those records go
function migrate() {
	try {
		const old = localStorage.getItem('viewer-chats'); if (old == null) return;
		const m = JSON.parse(old) || {};
		if (localStorage.getItem(CHATS_KEY) == null) localStorage.setItem(CHATS_KEY, JSON.stringify(Object.fromEntries(Object.entries(m).filter(([, r]) => r && typeof r.p === 'string' && r.p !== FILES))));
		localStorage.removeItem('viewer-chats');
	} catch {}
}
const chats = () => {
	try { const m = JSON.parse(localStorage.getItem(CHATS_KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).filter(([, r]) => r && typeof r.p === 'string')) : {}; } catch { return {}; }
};
const shown = () => Boolean(V.el && !V.el.hidden && V.cur);
const settled = () => V.cur === FILES || Boolean(V.data && V.data.path === V.cur); // drawn, not still loading (or failed): its path and scroll are real
function remember(id) {
	if (!id || STANDALONE) return;
	if (shown() && !settled()) return; // left while loading: the record it came with stays as it was
	const m = chats();
	if (shown()) m[id] = { p: V.cur, split: SP.on, at: Date.now() }; else delete m[id];
	const ids = Object.keys(m); if (ids.length > CHATS_MAX) for (const k of ids.sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, ids.length - CHATS_MAX)) delete m[k];
	try { localStorage.setItem(CHATS_KEY, JSON.stringify(m)); } catch {}
}
let followGen = 0, leaving = null;
async function follow(from, to) {
	if (STANDALONE) return;
	try {
		load(); if (!followGen) migrate();
		// a reload, a closed tab or an app sent to the background (iOS may never send pagehide) keeps the open chat's viewer; not from
		// a popped-out window, whose one chat is the main window's too
		if (!leaving && !document.documentElement.classList.contains('popout')) { leaving = () => remember(V.chat); addEventListener('pagehide', () => leaving()); document.addEventListener('visibilitychange', () => { if (document.hidden) leaving(); }); }
		followGen++;
		if (from) remember(from);
		V.chat = to || null;
		const r = to && chats()[to];
		if (!r) { closeViewer(); return; } // no viewer of its own, the files pane included (it carried over before: Ben, 12-01, "opens it on other chats even if it wasn't open in that chat")
		if (Boolean(r.split) !== SP.on) set(Boolean(r.split), false);
		if (!(shown() && V.cur === r.p && settled())) await openViewer(r.p); // the file's own place comes back with it (js/file-places.js; a PDF's page and zoom too)
	} catch (e) { console.warn('viewer follow', e); }
}
// on(): the viewer is a split shade right now; beside(): the chat stays in sight with the viewer open (a wide screen or split)
// record: the chat's viewer as it is now, for a pop-out of this chat about to open (the main window was not hidden, so nothing recorded it)
const record = (id) => { if (!document.documentElement.classList.contains('popout')) remember(id); };
return { on, beside: () => wide.matches || on(), btn, grip, set, follow, record };
}

/* The arrow keys in the viewer's lists (the files pane, folder views), used by viewer.js's keydown handler, Back and the pane's redraws
   (Ben, 2026-12-02: "the highlighting for item selection in file explorer seems broken when navigating with arrows"). `body` is the
   viewer's scrolling body (V.body). Here and not in viewer.js, which may not grow; nothing runs at load. */
// the rows on show (a row inside a hidden section, all its files missing, is not), and each section's "Show N more" / "Show fewer"
// button while it shows (Ben, 2026-12-03: "make the show more selectable via keys ... in file explorer"; filtering hides them by CSS)
export const navRows = (body) => [...body.querySelectorAll('.vrow, .fmore')].filter((r) => !r.closest('[hidden]') && r.getClientRects().length);
// after "Show N more" was pressed from the keyboard: the first row it revealed takes the focus, so the arrows go on into them
export function moreFocus(body, sec, n) { const rows = rowsOnly(body).filter((r) => sec.contains(r)); return rowFocus(body, rows.find((r) => r.classList.contains('fover')) || rows[n]); } // the first row the button revealed (media tiles are no arrow stops: focus stays on the button)
// a row found again after a redraw or on Back: same section and target, else (byPlace) the same place
const isMore = (r) => r.classList.contains('fmore');
const rowsOnly = (body) => navRows(body).filter((r) => !isMore(r));
// a section's "Show more" button is kept by its section (it has no target of its own); byPlace counts rows only, never landing on a button
export const rowKey = (body, r) => r && (isMore(r) ? { sec: r.closest('.fsec')?.dataset.sec, more: true, i: -1 } : { sec: r.closest('.fsec')?.dataset.sec, fp: r.dataset.fp, href: r.getAttribute('href'), i: rowsOnly(body).indexOf(r) });
export const findRow = (body, k, byPlace) => k ? (k.more ? navRows(body).find((r) => isMore(r) && r.closest('.fsec')?.dataset.sec === k.sec) : rowsOnly(body).find((r) => r.closest('.fsec')?.dataset.sec === k.sec && r.dataset.fp === k.fp && r.getAttribute('href') === k.href)) || (byPlace && k.i >= 0 ? rowsOnly(body)[k.i] : null) : null;
// focus a row and scroll it into view BELOW the files pane's sticky filter bar (which covered it going up)
export function rowFocus(body, r) {
	if (!r) return false;
	r.focus({ preventScroll: true });
	const b = body.getBoundingClientRect(), o = r.getBoundingClientRect(), top = b.top + (body.querySelector(':scope > .ffwrap')?.offsetHeight || 0);
	if (o.top < top) body.scrollTop -= top - o.top; else if (o.bottom > b.bottom) body.scrollTop += o.bottom - b.bottom;
	return true;
}
// ↑↓ Home End over the rows (keydown on the viewer, V.el). The first arrow puts .kbnav on the viewer: the row under a resting pointer drops its
// hover look (it looked like a second, stale selection, and jumped as the list scrolled under it; app.css) until the mouse really moves.
export function rowNav(V) {
	V.el.addEventListener('keydown', (e) => {
		const rows = ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) && !e.altKey && !e.ctrlKey ? navRows(V.body) : []; // listed only for these keys, not on every letter typed in the filter
		if (!rows.length) return;
		e.preventDefault(); V.el.classList.add('kbnav');
		const i = rows.indexOf(document.activeElement?.closest?.('.vrow, .fmore')); // from a row's own pin/hide button too, not back to the top
		rowFocus(V.body, rows[e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]);
	});
	let px = 0, py = 0;
	V.el.addEventListener('pointermove', (e) => { if (Math.abs(e.screenX - px) + Math.abs(e.screenY - py) > 2) V.el.classList.remove('kbnav'); px = e.screenX; py = e.screenY; }); // a real move, not one the browser makes up as the list scrolls under it
}

/* The viewer's edit mode: the Markdown canvas (Ben, 2026-12-03/04: "canvas capability", then "the canvas should be treated like a pane
   like the fileviewer view today. it can already be split with chat"). The same pane and phone shade as any file; Edit in its header
   (or ✎ on the shade's strip) makes a writable Markdown file editable in place, Formatted or Markdown, autosaved. Here because viewer.js
   may not grow; the editor (js/canvas.js, js/canvas-keys.js) is imported on the first Edit, never at page load. Called by initViewer().
   - wants(d): this chat had Edit on for this file (localStorage canvas-edit, {"<chat>|<path>": when}, newest 300), so it opens editing;
   - head(d): the header's Edit switch for a file /api/file calls writable (lib/canvas.mjs: an existing .md under the workspace), and
     while editing the Formatted / Markdown switch (kept per browser, canvas-view) and the save status (mirrored on the phone strip);
   - body(d): the editor's box (the editor mounts into it once loaded); live(d): the live poll's newer file, true when the editor took
     it in; leave(): save at once and take the editor down (another file, the viewer closed, Edit off). */
export function initCanvasHook({ V, repaint, md, dirOf }) {
	const KEY = 'canvas-edit', VKEY = 'canvas-view', MAX = 300;
	let ed = null, gen = 0;
	const key = (d) => (V.chat || '-') + '|' + d.path;
	const marks = () => { try { const m = JSON.parse(localStorage.getItem(KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
	const can = (d) => Boolean(d && d.kind === 'markdown' && d.writable && d.hash && !d.host && !d.tooBig);
	const wants = (d) => can(d) && !d.line && Boolean(marks()[key(d)]);
	function remember(d, on) {
		const m = marks(); if (on) m[key(d)] = Date.now(); else delete m[key(d)];
		const ks = Object.keys(m); if (ks.length > MAX) for (const k of ks.sort((a, b) => m[a] - m[b]).slice(0, ks.length - MAX)) delete m[k];
		try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {}
	}
	const view = () => { try { return localStorage.getItem(VKEY) === 'markdown' ? 'markdown' : 'formatted'; } catch { return 'formatted'; } };
	const setStatus = (txt, state) => { for (const el of V.el?.querySelectorAll('.vcvst') || []) { el.textContent = txt; el.dataset.state = state || ''; } };
	function leave() { gen++; if (ed) { ed.leave(); ed = null; } }
	function toggle(d) { const on = V.mode !== 'edit'; remember(d, on); if (!on) leave(); V.mode = on ? 'edit' : 'rendered'; repaint(); }
	function head(d) {
		if (!can(d)) return [];
		const on = V.mode === 'edit';
		const b = h('button', { class: 'vbtn vicon vedit' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), 'aria-label': on ? 'Stop editing' : 'Edit', title: on ? 'Stop editing (back to the preview)' : 'Edit this file here (autosaves; ⌘/ lists the keys)', html: iconSvg('edit', 18), onclick: () => toggle(d) });
		if (!on) return [b];
		const v = view(), seg = h('span', { class: 'vcvseg', role: 'group', 'aria-label': 'Edit as' });
		for (const [k, t] of [['formatted', 'Formatted'], ['markdown', 'Markdown']]) seg.append(h('button', { class: 'vbtn' + (v === k ? ' on' : ''), type: 'button', 'aria-pressed': String(v === k), onclick: (e) => {
			try { localStorage.setItem(VKEY, k); } catch {}
			for (const x of seg.children) { const me = x === e.currentTarget; x.classList.toggle('on', me); x.setAttribute('aria-pressed', String(me)); }
			ed?.setView(k === 'markdown' ? 'm' : 'f');
		} }, t));
		return [b, seg, h('span', { class: 'vlive vcvst', role: 'status' }, 'Saved')];
	}
	function body(d) {
		leave(); const my = gen;
		const box = h('div', { class: 'cv-box' }, h('div', { class: 'vmsg' }, 'Opening the editor…'));
		import('/js/canvas.js').then((m) => {
			if (my !== gen || V.mode !== 'edit' || V.data?.path !== d.path) return; // left (or another file) while it loaded
			ed = m.mountCanvas(box, d, { V, md, dir: dirOf(d.path), setStatus, view: view() });
			if (matchMedia('(pointer: fine)').matches) ed.focus();
		}).catch((e) => { box.replaceChildren(h('div', { class: 'vmsg err' }, 'The editor could not load: ' + (e?.message || e))); });
		return box;
	}
	return { wants, head, body, leave, live: (d) => Boolean(ed && ed.path === d.path && ed.live(d)) };
}

/* ← and → page up and down in a preview (Ben, 2026-12-04: "left/right arrows should page up / down"), as Page Up / Page Down do:
   Markdown, text and code, PDFs and converted documents. Not in a text box or the editor, not in the files pane (its rows), not
   when something nearer took the key (the width grip), and not on a PDF zoomed in past its width, where the arrows still pan it. */
export function pageKeys(V, FILES) {
	V.el.addEventListener('keydown', (e) => {
		if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
		if (V.cur === FILES || V.mode === 'edit' || e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(e.target.tagName) || e.target.closest('[role=slider]')) return; // a player's ← → seek
		const box = V.body.querySelector('.zdocwrap .zdoc'), sc = box || V.body;
		if (box ? box.scrollWidth > box.clientWidth + 1 : V.body.querySelector('.zpic')) return; // a zoomed-in page pans; a picture keeps its keys
		if (sc.scrollHeight <= sc.clientHeight) return;
		e.preventDefault();
		sc.scrollBy({ top: (e.key === 'ArrowRight' ? 1 : -1) * Math.max(40, sc.clientHeight * 0.875), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
	});
}

/* A live redraw keeps Ben's place (2026-12-04, task board: "when refreshing document view on change, should attempt to keep scroll
   place in document"). keepPlace(root, pick) is called just before a preview's content is replaced (viewerRefresh's paintViewer, an
   inline preview's redraw); the function it returns, called just after, puts the same text back at the same height. The scroller is
   pick(root) (default: root itself), asked again after the redraw, as an inline code row's scrolling box is itself replaced. Per kind:
   - Markdown, folders (anything with blocks): the first blocks at the top edge, matched by their text (a folder row by its path),
     a block whose text is unique before and after first, so text added or removed above does not move what Ben is reading; else
     the nearest heading above; else the same fraction of the scroll range.
   - the source view (.vsrc, one fixed line height): the top line, found again by its text nearest its old number.
   - a PDF or converted document (.zdocwrap, which scrolls itself): its zoom, page and place in the page (zoomDoc's _place/_restore).
   - at the end (a growing log): stays at the end.
   Layout that changes for a moment afterwards (pictures loading, wide tables measuring) is followed for SETTLE_MS (at most every
   TICK_MS), with the browser's own scroll anchoring off meanwhile, until Ben scrolls: a wheel, touch, click or key, or a scroll
   position other than the one last put (a fling or a scrollbar drag already under way). A newer redraw of the same root ends the
   older one's follow.
   Frames (an HTML page, a spreadsheet) have no scripts and are cross-origin: their own scroll is not readable and is not kept. */
const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,pre:not(.vsrc):not(.vgut),tr,blockquote,dt,dd,hr,img,figure,.vrow';
const HEAD = /^H[1-6]$/, SETTLE_MS = 2000, TICK_MS = 100, ANCHORS = 8, settling = new WeakMap();
const keyOf = (el) => (el.matches('.vrow') ? 'r:' + (el.dataset.fp ?? el.getAttribute('href') ?? el.textContent) : el.tagName === 'IMG' ? 'i:' + el.getAttribute('src') : el.tagName + ':' + el.textContent.trim().slice(0, 240));
const leaves = (root) => [...root.querySelectorAll(BLOCKS)].filter((e) => !e.querySelector(BLOCKS) && e.getClientRects().length);
const yIn = (sc, el) => el.getBoundingClientRect().top - sc.getBoundingClientRect().top; // px below the scroller's top edge
const count = (keys, k) => keys.reduce((n, x) => n + (x === k), 0);
// a block's or line's text as kept: short (its start and a hash of all of it), so a file's place stays small in localStorage
// (js/file-places.js keeps these per file); folder rows differ only at the end of a long path, so the hash covers the whole key
const short = (k) => { if (k.length <= 48 || !k.trim()) return k.length <= 48 ? k : ''; let x = 0x811c9dc5; for (let i = 0; i < k.length; i++) x = Math.imul(x ^ k.charCodeAt(i), 16777619); return k.slice(0, 24) + '\u2026' + (x >>> 0).toString(36) + k.length; };
// a source view's place: its top line (number, height, the text of it and the next lines)
function srcAnchor(sc) {
	const pre = sc.querySelector('pre.vsrc'), lh = parseFloat(getComputedStyle(pre).lineHeight) || 20;
	const n = Math.max(0, Math.floor(-yIn(sc, pre) / lh));
	return { n, off: yIn(sc, pre) + n * lh, lines: pre.textContent.split('\n').slice(n, n + ANCHORS).map(short) };
}
// the scrollTop that puts the same top line back at its height (found again by its text nearest its old number), or null
const srcFind = (a) => (sc) => {
	const p = sc.querySelector('pre.vsrc'); if (!p) return null;
	const now = p.textContent.split('\n').map(short), plh = parseFloat(getComputedStyle(p).lineHeight) || 20, n = a.n;
	for (let j = 0; j < a.lines.length; j++) { // the nearest line with the same text (blank lines are no anchor)
		const t = a.lines[j]; if (!t.trim()) continue;
		for (let d = 0; n + j - d >= 0 || n + j + d < now.length; d++) { const i = [n + j - d, n + j + d].find((k) => k >= 0 && now[k] === t); if (i != null) return sc.scrollTop + yIn(sc, p) + (i - j) * plh - a.off; }
	}
	return null;
};
// the same for blocks: anchors at and below the top edge, and the nearest heading above
function blockAnchors(sc) {
	const all = leaves(sc);
	let i = all.findIndex((e) => yIn(sc, e) + e.offsetHeight > 0); if (i < 0) i = all.length;
	let h = -1; for (let j = i - 1; j >= 0; j--) if (HEAD.test(all[j].tagName)) { h = j; break; }
	const keys = all.slice(0, i + ANCHORS).map((e) => short(keyOf(e))), at = [...keys.keys()].slice(i, i + ANCHORS).concat(h >= 0 ? [h] : []);
	return at.map((j) => ({ k: keys[j], at: j, off: Math.round(yIn(sc, all[j])), one: count(keys, keys[j]) === 1 }));
}
const blockFind = (anchors) => (sc) => {
	const nk = leaves(sc), now = nk.map((e) => short(keyOf(e)));
	for (const pass of [true, false]) for (const a of anchors) { // first a block whose text is unique, before and after
		const same = []; now.forEach((k, j) => { if (k === a.k) same.push(j); });
		if (!same.length || (pass && !(a.one && same.length === 1))) continue;
		const j = same.length === 1 ? same[0] : same.reduce((b, c) => (Math.abs(c - a.at) < Math.abs(b - a.at) ? c : b));
		return sc.scrollTop + yIn(sc, nk[j]) - a.off;
	}
	return null;
};
// where a preview is scrolled to, as plain data (JSON): null at the very top
export function capturePlace(sc, { pic = false } = {}) {
	const pdf = sc.querySelector('.zdocwrap')?._place?.();
	if (pdf) return { pdf };
	const csv = sc.querySelector('.csvwrap, .dbcwrap'); if (csv?._place) { const p = csv._place(); return p ? { csv: p } : null; } // a CSV table (js/csv-view.js) or a CAN database (js/dbc-view.js) scrolls itself: its own place (top row, sort, filter, selection)
	const z = pic && sc.querySelector('.zpic'); if (z) { const p = z._place?.(); return p ? { pic: p } : null; } // a picture: its zoom and centre (viewer.js zoomPic)
	const max = sc.scrollHeight - sc.clientHeight, top = Math.round(sc.scrollTop);
	if (!top) return null;
	const pl = { top, frac: max > 0 ? top / max : 0 };
	if (top >= max - 40) pl.end = true; else if (sc.querySelector('pre.vsrc')) pl.src = srcAnchor(sc); else pl.blocks = blockAnchors(sc);
	return pl;
}
/* puts a captured place back in pick(root) and follows late layout (see above). strict: only by its anchors (a file that changed
   since: a place whose text is gone is no place), else the same fraction of the scroll range. Returns false when it could not. */
export function applyPlace(root, pl, { pick = (r) => r, strict = false } = {}) {
	settling.get(root)?.();
	const base = root && pick(root); if (!base) return false;
	if (pl?.pic) { const z = base.querySelector('.zpic'); if (!z?._restore) return false; z._restore(pl.pic); return true; } // waits for the picture itself
	if (pl?.csv) { const t = base.querySelector('.csvwrap, .dbcwrap'); if (!t?._restore) return false; t._restore(pl.csv); return true; } // waits for the rows (js/csv-view.js)
	let sc = base;
	const find = !pl || pl.pdf || pl.end ? null : pl.src ? srcFind(pl.src) : pl.blocks ? blockFind(pl.blocks) : null, top = pl?.top || 0;
	const at = () => { const m = sc.scrollHeight - sc.clientHeight; if (pl?.end) return m; const y = find?.(sc); return y != null ? y : strict ? null : top && Math.round((pl.frac || 0) * m); };
	let last = null, put = () => { const y = at(); if (y == null) return false; sc.scrollTop = y; last = sc.scrollTop; return true; };
	if (pl?.pdf) put = () => { const w = base.querySelector('.zdocwrap'); if (!w?._restore) return false; sc = w._restore(pl.pdf); last = sc.scrollTop; return true; }; // the pages scroll in their own box (a holder until zoom-doc.js has come)
	if (!put()) return false;
	if (!top && !pl?.pdf) return true;
	// pictures or tables that take their size a moment later move the text again: follow them until Ben scrolls himself
	const stop = new AbortController(), quit = () => { ro.disconnect(); stop.abort(); clearTimeout(tm); clearTimeout(tk); sc.style.overflowAnchor = ''; if (settling.get(root) === quit) settling.delete(root); };
	sc.style.overflowAnchor = 'none'; // the browser's own scroll anchoring (Chrome, Firefox; not Safari) would move it too, and look like Ben scrolling
	let tk = 0, due = 0;
	const tick = () => { tk = 0; due = Date.now() + TICK_MS; if (Math.abs(sc.scrollTop - last) > 2) quit(); else put(); };
	const ro = new ResizeObserver(() => { if (!tk) tk = setTimeout(tick, Math.max(0, due - Date.now())); });
	for (const el of sc.children) ro.observe(el);
	for (const ev of ['wheel', 'touchstart', 'pointerdown']) sc.addEventListener(ev, quit, { passive: true, signal: stop.signal });
	(sc.closest('#viewer, .inl') || sc).addEventListener('keydown', quit, { signal: stop.signal }); // a key anywhere in the viewer (← → from a header button)
	const tm = setTimeout(quit, SETTLE_MS); settling.set(root, quit);
	return true;
}
export function keepPlace(root, pick = (r) => r) {
	settling.get(root)?.();
	const sc = root && pick(root); if (!sc) return () => {};
	const pl = capturePlace(sc);
	return () => { applyPlace(root, pl, { pick }); };
}

/* A live redraw that does not flash, and shows what changed (Ben, 2026-12-04: "can we make the refresh flicker less", then "it
   should at least not jump around. maybe a nice animation or shine or visual indication that the page was updated").
   calmSwap(body, next, lh) runs after the new content is built and before it replaces the old (viewer.js paintViewer):
   - Markdown: each top-level block of the new text that is the same as one shown (its source HTML, `_sig`, signed in md-zoom.js
     when built) is swapped for the old element, so pictures do not load again, tables keep their measured layout, code keeps its
     colours. Headings, and blocks holding one, stay the new ones (the outline holds those). The blocks that are new or changed get `.vchg`, a short accent
     shine that fades; inside a changed list or table only the items or rows that changed. More than half the blocks changed (a
     rewrite): the whole text fades in softly instead (`.vfresh`).
   - the source view: the lines that changed (a common start and end cut off) get a band that fades (`.vchgl`); lines only
     deleted, a thin line where they were.
   - a PDF or converted document: each new page starts with the picture shown now, so the page never goes blank; the new
     picture takes its place once it has loaded (an <img> keeps showing its picture while a new src loads).
   The function it returns, called after the header's "Updated" mark is in, moves that mark to float just under the header (the
   header's buttons no longer shift), and makes it a button when every change is out of view: "Updated ↑" / "↓", which scrolls
   to the first change and shines it again. */
const LIST_PARTS = 'li, tr', HEADS = 'h1, h2, h3, h4, h5, h6';
const shine = (els) => { for (const e of els) { e.classList.remove('vchg'); void e.offsetWidth; e.classList.add('vchg'); e.addEventListener('animationend', () => e.classList.remove('vchg'), { once: true }); } };
function partsChanged(n, o) { // the items or rows of a changed list or table that were not there before (innermost)
	if (!o || !n.querySelector(LIST_PARTS)) return [n];
	const had = new Set([...o.querySelectorAll(LIST_PARTS)].map((e) => e.outerHTML)), all = [...n.querySelectorAll(LIST_PARTS)];
	const parts = all.filter((e) => !had.has(e.outerHTML)).filter((e, _, a) => !a.some((x) => x !== e && e.contains(x)));
	return parts.length && parts.length < all.length ? parts : [n];
}
export function calmSwap(body, next, lh = 20) {
	let marks = [];
	const was = body.querySelector(':scope > .vmd > .prose'), now = next?.matches?.('.vmd') && next.querySelector(':scope > .prose');
	if (was && now) {
		const pool = new Map(), gone = [], at = new Map([...was.children].map((c, i) => [c, i]));
		for (const c of was.children) if (c._sig) { if (!pool.has(c._sig)) pool.set(c._sig, []); pool.get(c._sig).push(c); }
		const fresh = [];
		[...now.children].forEach((c, i) => {
			const old = pool.get(c._sig)?.shift(); at.set(c, i);
			if (!old) { fresh.push(c); return; }
			if (c.matches(HEADS) || c.querySelector(HEADS)) return; // headings stay the new ones: the outline holds those
			old.classList.remove('vchg'); for (const e of old.querySelectorAll('.vchg')) e.classList.remove('vchg'); // moved, it would replay a shine still running
			c.replaceWith(old);
		});
		for (const list of pool.values()) gone.push(...list);
		if (fresh.length > Math.max(3, now.children.length / 2)) next.classList.add('vfresh');
		else for (const c of fresh) { // a changed list or table is compared with the removed one of its kind nearest its place (old and new places
			// share `at`: only near, once blocks came or went above, which at worst shines a few more items or the whole block)
			let o = null; for (const g of gone) if (g.tagName === c.tagName && (!o || Math.abs(at.get(g) - at.get(c)) < Math.abs(at.get(o) - at.get(c)))) o = g;
			if (o) gone.splice(gone.indexOf(o), 1);
			marks.push(...partsChanged(c, o));
		}
	}
	const op = body.querySelector('pre.vsrc'), np = next?.querySelector?.('pre.vsrc'), box = np?.closest('.vcode');
	if (op && np && box) {
		const a = op.textContent.split('\n'), b = np.textContent.split('\n');
		let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
		let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
		const to = b.length - s;
		if (to > p || a.length - s > p) { const band = h('div', { class: 'vhl vchgl' + (to > p ? '' : ' del'), style: `top:calc(${p * lh}px * var(--mdz, 1));height:${to > p ? `calc(${(to - p) * lh}px * var(--mdz, 1))` : '2px'}` }); box.append(band); marks = [band]; }
	}
	const oi = [...body.querySelectorAll('.zdocwrap .zpg')], ni = next?.querySelectorAll ? [...next.querySelectorAll('.zpg')] : [];
	ni.forEach((im, i) => { const src = oi[i]?.dataset.ok; if (src && !im.getAttribute('src')) im.src = src; });
	if (!marks.some((m) => m.classList.contains('vchgl'))) shine(marks);
	return (head) => { // the "Updated" mark floats under the header (nothing in the header moves), a button to the change when none is in view
		const tag = head?.querySelector('.vlive:not(.vgone):not(.vcvst)'), label = tag?.textContent || 'Updated', host = head?.parentElement; if (!tag || !host) return;
		host.querySelector(':scope > .vfloat')?.remove();
		if (!head.offsetHeight) return; // a header not shown (the phone's split shade, whose grip mirrors the header's mark): the mark stays there
		const r = body.getBoundingClientRect(), first = marks[0];
		const away = first?.isConnected && !marks.some((m) => { const q = m.getBoundingClientRect(); return q.bottom > r.top && q.top < r.bottom; });
		const pill = away ? h('button', { class: 'vlive vfloat vjump', type: 'button', title: 'Show what changed' }, first.getBoundingClientRect().bottom <= r.top ? label + ' ↑' : label + ' ↓') : h('span', { class: 'vlive vfloat', role: 'status' }, label);
		pill.addEventListener('animationend', () => pill.remove(), { once: true }); // faded: gone, not an invisible button
		if (away) pill.addEventListener('click', () => { if (!body.contains(first)) { pill.remove(); return; } first.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); if (first.classList.contains('vchgl')) { first.classList.remove('vchgl'); void first.offsetWidth; first.classList.add('vchgl'); } else shine(marks); pill.remove(); });
		pill.style.top = Math.round(head.offsetTop + head.offsetHeight + 8) + 'px';
		tag.remove(); host.append(pill);
	};
}

/* Inline previews in a Markdown file (Ben, 2026-12-09, task board: "can linked files be previewed inline in markdown viewer. make it
   toggleable"). The viewer's rendered Markdown can show the files it links to right under the paragraph, list item or table that
   names them, with the transcript's own inlineFiles() (viewer.js): pictures at the column's width, PDFs and Word/PowerPoint as their
   first page (more on a tap), other Markdown, text and CSV as a folded excerpt, code as a folded snippet, audio and video players.
   Here every mention counts, links and paths in code alike (the transcript previews a .md only from a real link), up to MAX of
   each kind. Nothing heavy loads up front: pictures load lazily, a PDF only near the screen, a text row only when opened.
   One header button (btn()) switches between plain links and previews, for every Markdown file in this browser
   (localStorage md-inline, '1' on; default off: a long document stays as fast and as short as before); a viewer tab of its own
   (the pop-out) follows the same switch, and repaints when another tab flips it (the storage event). Each preview folds and
   opens by itself as in the transcript (its state kept per file, inl-fold.js), with its own fold kept apart from the
   transcript's scroll keeping (F scrolls the viewer). Folded rows whose file is missing or not allowed are dropped after one
   POST /api/files/check, so they stay plain links (pictures and PDFs already drop themselves when they fail to load). The
   previews are blocks like any other for a live redraw (calmSwap keeps the unchanged ones, so pictures do not load again)
   and the outline leaves headings inside them out (js/outline.js). Called by viewer.js's initViewer(); nothing at load. */
export function initMdInline({ V, inlineFiles, repaint, session }) {
	const KEY = 'md-inline', MAX = 40;
	let F = null, heard = false;
	const on = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
	const shown = () => Boolean(V.el && !V.el.hidden && V.data?.kind === 'markdown' && V.mode === 'rendered');
	function drop(prose) { // folded text and code rows of files the viewer could not open: no row, the link stays
		const rows = [...prose.querySelectorAll('details.inldoc[data-inl]')], paths = [...new Set(rows.map((r) => r.dataset.inl))];
		if (!paths.length) return;
		api('POST', '/api/files/check', { session: session(), paths }).then((r) => { for (const row of rows) if (r?.states?.[row.dataset.inl]?.ok === false) row.remove(); }, () => {}); // session: the chat's folder and host resolve a relative path, as the row's own fetch does (fileUrl)
	}
	function apply(prose) {
		if (!prose || !on()) return prose;
		F ??= initInlFold({ $log: V.body });
		inlineFiles(prose, { all: true, max: MAX, pages: 1, fold: F, scroller: V.body });
		drop(prose);
		return prose;
	}
	function btn() {
		if (!heard) { heard = true; addEventListener('storage', (e) => { if (e.key === KEY && shown()) repaint({ quiet: true }); }); } // another tab (a pop-out) flipped it: no focus taken from the message box
		const now = on(), b = h('button', { class: 'vbtn vicon vinlbtn', type: 'button', 'aria-pressed': String(now), 'aria-label': 'Inline previews', title: now ? 'Inline previews on: show linked files as plain links' : 'Inline previews: show linked files under their links' }, icon('previews', 18));
		b.addEventListener('click', () => { try { localStorage.setItem(KEY, now ? '0' : '1'); } catch {} repaint(); V.head?.querySelector('.vinlbtn')?.focus({ preventScroll: true }); });
		return b;
	}
	return { apply, btn, on };
}

/* The media overlay (Ben, 2026-12-10; js/media-overlay.js has the story). One rule decides it: what a path is, by its extension (KIND), and
   which of those kinds open in the overlay (OVERLAY: media with a shape of their own; text reflows to the pane, audio has no picture).
   initOverlayHook(): on a desktop (wide, fine pointer, not a viewer tab of its own), a click in the chat that opens such a file while the
   viewer is closed shows it in the overlay, unless Settings says the file pane (localStorage media-open = 'pane'). The module loads on
   the first such click; viewer.js asks H.arm / H.head / H.leave / H.drop and reads H.on. */
export const KIND = {};
for (const [k, exts] of Object.entries({ picture: 'png jpg jpeg gif webp avif bmp svg', video: 'mp4 mov webm m4v', audio: 'mp3 wav m4a ogg flac', pdf: 'pdf', pages: 'docx doc odt pptx ppt odp', model: 'stl obj glb gltf 3mf step stp iges igs', sheet: 'xlsx xls ods csv tsv' })) for (const e of exts.split(' ')) KIND[e] = k;
export const OVERLAY = new Set(['picture', 'video', 'pdf', 'pages', 'model']);
export const kindOf = (p) => KIND[(/\.([A-Za-z0-9]+)$/.exec(String(p || '').replace(/(?::\d+(?:-\d+)?|#L\d+)$/, '').replace(/[?#].*$/, ''))?.[1] || '').toLowerCase()] || null;
export const wantsOverlay = (p) => OVERLAY.has(kindOf(p));
export const MEDIA_OPEN = 'media-open'; // 'overlay' (default) | 'pane'
export const mediaOpen = () => { try { return localStorage.getItem(MEDIA_OPEN) === 'pane' ? 'pane' : 'overlay'; } catch { return 'overlay'; } };
export function initOverlayHook(deps) {
	let mod = null, modP = null;
	const H = {
		on: false,
		// false at once when it does not apply (no wait for anyone else); else a promise: the module (loaded once, however many clicks) opens it
		arm(p, src) {
			if (deps.STANDALONE || !deps.fine || !deps.wide.matches || !src?.closest?.('#log') || mediaOpen() === 'pane' || !wantsOverlay(p)) return false;
			modP ||= import('/js/media-overlay.js').then((m) => (mod = m.initMediaOverlay({ ...deps, H })), (e) => { modP = null; throw e; }); // a failed load is tried again next click
			return modP.then((m) => m.open(p, src), () => false); // could not load it: the pane, as before
		},
		// another file opened inside the overlay (a link, Back, ⌃G, a pin): one that is not media moves to the pane (the same viewer)
		keep(p) { if (H.on && !wantsOverlay(p)) mod.promote({ place: false }); },
		head: () => (H.on && mod ? mod.head() : []),
		leave: (back) => Boolean(mod?.leave(back)),
		drop: () => { if (H.on) deps.closeViewer(); },
		get mod() { return mod; },
	};
	return H;
}

/* Folder listings sort by a column header (Ben, 2026-12-14, task board: "the build harness file explorer should let me sort directory
   listings by most recent or by title by clicking the column header"). A header row (Name | Modified) above every folder list, the
   files pane's Folder section and the viewer's folder views alike; a click sorts by that column, a second click on the same one
   reverses it. Folders stay above files either way. The choice is one per browser (localStorage `dir-sort`: name, name-desc, recent,
   recent-asc; default name, the server's own order). The server lists at most 500 entries, so fileUrl() asks for `sort=recent`
   (the order, on listing requests only: fileUrl's `list`) and routes/files.mjs sorts before cutting; a header click on a cut listing fetches it again (`reload`).
   Rows are moved, not redrawn: focus and the arrow keys' place stay on the row. Nothing runs at load. */
export const DIR_SORT = 'dir-sort';
export const dirSort = () => { try { const v = localStorage.getItem(DIR_SORT); return ['name-desc', 'recent', 'recent-asc'].includes(v) ? v : 'name'; } catch { return 'name'; } };
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
export function sortEntries(entries, mode = dirSort()) {
	const rev = mode === 'name-desc' || mode === 'recent-asc' ? -1 : 1, recent = mode.startsWith('recent');
	return [...entries].sort((a, b) => (!!b.dir - !!a.dir) || rev * (recent ? (b.mtime || 0) - (a.mtime || 0) || byName(a, b) : byName(a, b)));
}
// the folder list: `row(e)` draws an entry's row, `up` the ".." row or null, `reload()` fetches the listing again (sorted by the server)
export function dirView(d, { row, up, reload }) {
	const rows = new Map(d.entries.map((e) => [e, row(e)]));
	const cols = [['name', 'Name', 'name-desc'], ['recent', 'Modified', 'recent-asc']];
	const btns = cols.map(([m, label, alt]) => h('button', { class: 'vdsort', type: 'button', 'data-sort': m, onclick: () => pick(dirSort() === m ? alt : m) }, h('span', null, label), h('span', { class: 'vdarrow', 'aria-hidden': 'true' })));
	const head = h('div', { class: 'vdhead' }, ...btns);
	const mark = (mode) => btns.forEach((b, i) => {
		const [m, label, alt] = cols[i], on = mode === m || mode === alt, down = mode === 'name' || mode === 'recent' ? m === 'recent' : m === 'name';
		b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
		b.lastChild.innerHTML = on ? iconSvg(down ? 'chevDown' : 'chevUp', 12) : '';
		b.title = on ? `Sorted by ${label.toLowerCase()}, ${m === 'name' ? (mode === m ? 'A to Z' : 'Z to A') : (mode === m ? 'newest first' : 'oldest first')}: click to reverse` : `Sort by ${m === 'name' ? 'name' : 'most recent'}`;
	});
	const place = (mode) => { const after = up || head, a = document.activeElement, keep = a && after.parentNode?.contains(a) && a; sortEntries(d.entries, mode).reduceRight((next, e) => { const r = rows.get(e); after.parentNode.insertBefore(r, next); return r; }, after.nextSibling); if (keep && keep !== document.activeElement) keep.focus({ preventScroll: true }); }; // a moved row loses focus: give it back
	function pick(mode) {
		const was = dirSort(); try { localStorage.setItem(DIR_SORT, mode); } catch {}
		mark(mode);
		if (d.more && was !== mode && reload) { reload(); return; } // a cut listing: the server picks which 500 (Z to A or oldest first are other 500)
		place(mode);
	}
	const box = h('div', { class: 'vdir' }, head, up, ...sortEntries(d.entries).map((e) => rows.get(e)),
		!d.entries.length ? h('div', { class: 'vmsg' }, 'Empty folder') : null, d.more ? h('div', { class: 'vmsg' }, `${d.more} more not shown`) : null);
	mark(dirSort());
	return box;
}
