/* One "show more / show less" for every group of chats in the sidebar (Ben, 2026-12-18, task board: "Make it so I can view more or
   less in a pinned section or project. Try to unify the behavior of the sections with projects."). The Pinned chats ('pin'), a pinned
   project's group ('p:<name>') and one of his sections ('s:<id>') all go through here, so they behave alike:
   - open, a group shows its first GROUP_MAX chats (or its own number, below); the rest wait behind "Show N more" (GROUP_STEP, 5, each press);
   - an open group ends in a collapse button (an up chevron) beside Show more, which shuts the group like its header does;
   - once shown past GROUP_MAX, "Show less" folds it back to GROUP_MAX (one line with "Show more" while there is still more);
   - the open chat is never hidden by the limit: if it sits further down, the group shows down to it (in place, so the order stays the
     group's own and a drag still saves a true order);
   - how many each group shows is kept per device (localStorage groupShow), like the folds (projFold, sectFold, pinFold); a group back at
     GROUP_MAX is not stored. Unpinning a project or deleting a section forgets its count (forget). A chat just pinned (menu or drag) that
     lands past the limit raises the Pinned count to show it (showAtLeast).
   The footer is a div carrying the group's own classes and data attributes (projmore + data-project, sectmore + data-section) so the
   drag code (js/sidebar-drag.js measure) still counts it as part of its group. Nothing runs at load: initGroupMore(ctx) makes the
   closures once per page (S.GM) and every caller gets the same ones. */
import { h } from '/js/core.js'; import { iconSvg } from '/js/icons.js';
export const GROUP_MAX = 8, GROUP_STEP = 5; // Show more: 5 a press (Ben, 2026-12-22: "show more should be show 5 more, not 25")
// Each group's own base (Ben, 2026-12-18, task board: "Each pinned project should be able to adjust how many of its chats are shown
// before the 'disclose more' button"): "Chats shown: N" in a pinned project's or a section's header menu (limitItem) picks from
// LIMITS or All; kept per device (localStorage groupMax {key: n}, 0 = all; the default GROUP_MAX is not stored). Show less goes back to it.
export const LIMITS = [3, 5, 8, 10, 15, 20, 30, 50];
const obj = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
export function initGroupMore({ S, cachedEl, armFold, paintSessions, keyList, closeSheet }) {
	if (S.GM) return S.GM;
	S.groupShow = obj('groupShow'); S.groupMax = obj('groupMax');
	// write only the map that changed, read fresh first: another tab's change to the other map (or to other keys) is not undone (reviewer, 2026-12-18)
	function store(name, key, v) { const m = obj(name); if (v === undefined) delete m[key]; else m[key] = v; try { localStorage.setItem(name, JSON.stringify(m)); } catch {} }
	const save = (key) => store('groupShow', key, S.groupShow[key]), saveMax = (key) => store('groupMax', key, S.groupMax[key]);
	// the group's base: its own choice (1..200, 0 = all) or GROUP_MAX; a bad stored value counts as none
	const base = (key) => { const v = S.groupMax[key]; return v === 0 ? Infinity : Number.isInteger(v) && v >= 1 && v <= 200 ? v : GROUP_MAX; }; // only a number counts (null, "", [] are none, not All)
	const asked = (key) => { const b = base(key), v = Number(S.groupShow[key]); return Number.isFinite(v) ? Math.max(b, Math.floor(v)) : b; };
	function set(key, n) { if (n > base(key)) S.groupShow[key] = n; else delete S.groupShow[key]; save(key); armFold?.(); paintSessions(); }
	// the chats to draw: the first asked(key), or down to the open chat when it is further
	function cut(key, list) { let n = asked(key); if (list.length <= n) return list; const i = list.findIndex((s) => s.id === S.current); if (i >= n) n = i + 1; return list.slice(0, n); }
	// the footer under the drawn chats, or null. Its parts: a collapse button (an up chevron, when the caller gives fold(); Ben, 2026-12-22:
	// "pinned project sections should have button at the bottom, make it have an icon, adjacent to show more to collapse section"),
	// so an open group with chats always ends in it; "Show N more" while some are left; "Show less" once he asked for more than its base
	function foot(key, list, shown, attrs = {}, fold = null) {
		const b = base(key), left = list.length - shown, less = asked(key) > b && shown > b, name = attrs['aria-label'] || 'this group';
		if (left <= 0 && !less && !(fold && list.length)) return null;
		const { 'aria-label': _al, ...rest } = attrs;
		return cachedEl('gm:' + key, `${left}|${less}|${shown}|${b}|${Boolean(fold)}|${name}|${attrs.class || ''}`, () => h('div', { ...rest, class: 'grpmore' + (attrs.class ? ' ' + attrs.class : '') },
			fold ? h('button', { class: 'gm-fold', type: 'button', title: 'Collapse', 'aria-label': `Collapse ${name}`, html: iconSvg('chevUp', 16), onclick: () => { const hd = fold(); if (hd?.isConnected) { hd.focus({ preventScroll: true }); hd.scrollIntoView({ block: 'nearest' }); } } }) : null,
			left > 0 ? h('button', { class: 'jobmore gm-more', type: 'button', title: `${left} more not shown`, onclick: () => set(key, shown + GROUP_STEP) }, `Show ${Math.min(GROUP_STEP, left)} more`) : null,
			less ? h('button', { class: 'jobmore gm-less', type: 'button', onclick: () => set(key, b) }, 'Show less') : null));
	}
	// draw a group's chats with its footer: kids gets the elements, rows the chats in drawn order (the keyboard's list); fold() shuts the group
	// and returns its header element (focused and scrolled into view after, as the button goes with the group)
	function draw(key, list, row, kids, rows, attrs, fold) { const show = cut(key, list); for (const s of show) { rows?.push(s); kids.push(row(s)); } const f = foot(key, list, show.length, attrs, fold); if (f) kids.push(f); return show; }
	// show at least n (a chat just pinned below the limit must not land behind Show more); the caller repaints
	function showAtLeast(key, n) { if (n > asked(key)) { S.groupShow[key] = n; save(key); } }
	function forget(key) { if (key in S.groupShow) { delete S.groupShow[key]; save(key); } if (key in S.groupMax) { delete S.groupMax[key]; saveMax(key); } }
	// pick the group's base; a new base starts the group afresh at it (what Show more had added is dropped)
	function setLimit(key, n) { if (n === GROUP_MAX) delete S.groupMax[key]; else S.groupMax[key] = n === Infinity ? 0 : n; delete S.groupShow[key]; save(key); saveMax(key); armFold?.(); paintSessions(); }
	const limitWord = (key) => (base(key) === Infinity ? 'all' : String(base(key)));
	function limitSheet(key, title) {
		const cur = base(key), opts = [...LIMITS, Infinity];
		const items = opts.map((n) => ({ name: n === Infinity ? 'All chats' : `${n} chats`, desc: n === cur ? 'Now' : n === GROUP_MAX ? 'The default' : null, run: () => setLimit(key, n) }));
		keyList({ title: `${title}: chats shown before Show more`, items, sel: Math.max(0, opts.indexOf(cur)), onPick: (it) => { closeSheet?.(); it.run(); }, cls: 'rowmenu' });
	}
	// the header menu's item for it
	const limitItem = (key, title) => (keyList ? { name: `Chats shown: ${limitWord(key)}`, desc: 'How many show before Show more', run: () => limitSheet(key, title) } : null);
	S.GM = { cut, foot, draw, forget, set, showAtLeast, setLimit, limitItem, base };
	return S.GM;
}
