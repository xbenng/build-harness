// Pinned projects (Ben, 2026-12-02): collapsible groups in the sidebar. Moved out of sidebar.js; initSidebar hands in the pieces it shares
// (the row builder and element cache, the status predicates, the folder pick, the ctx of app.js, armFold from js/fold-motion.js).
import { h, api, ago, trunc, toast, fail } from '/js/core.js';
import { folderColor } from '/js/marks.js';
import { foldChev } from '/js/fold-motion.js';
import { wakeStn, paintStn, wakeAgg, wakeWords } from '/js/wake-marks.js';
import { initGroupMore } from '/js/group-more.js';
export function initPinnedProjects({ app, S, fine, $, $app, $input, PIN_SVG, HOLD_MS, keyList, closeSheet, go, loadSessions, syncDrawer, setPinnedProjects, paintSessions, rowFor, cachedEl, isAttn, isActive, pickProject, calmSort, armFold, groupMoves = null }) { // groupMoves(key): the Move up / Move down items in the one order of groups and sections (js/sections.js)
/* Pinned projects (Ben, 2026-12-02, task board: "pin projects as collapsible groups"; his choices: a pinned chat stays in Pinned only,
   the groups sit under the pinned chats with no label of their own, open or shut is per device, a shut group shows its header with
   counts only). The shared pref `pinnedProjects` (ordered project names, PUT /api/prefs, synced through the feed) says which projects
   are groups; `S.projFold` ({name: open}, localStorage projFold) says which are open (a project not in it is open).
   A group is a header (div.projhead-wrap[data-project] holding button.projhead[data-project]: the folder colour as a short bar (header A "Bar", 2026-12-08), the name in small caps,
   the name, the status chip's counts, the newest activity) and, open, that project's chats (div.srow-wrap.projrun[data-project]) newest
   first, the first GROUP_MAX of them with Show more / Show less (js/group-more.js, shared with the Pinned chats and his sections). Shut, only the open chat of that project shows, under the header. Chats of a pinned
   project are not in Recent. None of it while searching, with the status chip on or with one folder chosen (the flat list as before).
   The order is set by index: pinProject(name, { at }), moveProject(name, index), unpinProject(name) (part C's drags call these). */
const PG_LIMIT = 50;
const PGEL = new Map(); // project name -> its header element (kept: counts and time are patched in place, so focus and FLIP are not lost)
const projOf = (s) => s.project || 'Home';
const projIsOpen = (n) => S.projFold[n] !== false;
function saveFold() { try { localStorage.setItem('projFold', JSON.stringify(S.projFold)); } catch {} }
function setProjFold(name, open) { S.projFold[name] = open; saveFold(); armFold?.(); paintSessions(); } // armFold: the next paint opens or shuts it with the Cascade (js/fold-motion.js)
function groupHead(name, list, open, attn, active, sel) {
	let el = PGEL.get(name);
	if (!el) {
		const chev = foldChev(), bar = h('span', { class: 'pg-bar', 'aria-hidden': 'true' }), nm = h('span', { class: 'name' }, name), when = h('span', { class: 'when' });
		const a = h('span', { class: 'stn attn' }, h('i'), h('b')), w = h('span', { class: 'stn active' }, h('i'), h('b')), wk = wakeStn(); // wk: a shut group's chats with wake-ups waiting (js/wake-marks.js)
		const st = h('span', { class: 'pg-st' }, a, w, wk);
		const btn = h('button', { class: 'projhead', type: 'button', 'data-project': name, onclick: () => setProjFold(name, !projIsOpen(name)) }, bar, nm, st, when, chev); // header A "Bar" (Ben, 2026-12-08): colour bar, name in small caps, counts, time, chevron
		const fc = folderColor(name);
		el = h('div', { class: 'projhead-wrap', 'data-project': name, style: fc ? '--fc:' + fc : null }, btn,
			fine ? h('span', { class: 'pg-acts' },
				h('button', { class: 'pg-act pg-new', type: 'button', tabindex: '-1', title: `New chat in ${name}`, 'aria-label': `New chat in ${name}`, onclick: () => newChatIn(name) }, '+'),
				h('button', { class: 'pg-act pg-unpin', type: 'button', tabindex: '-1', title: 'Unpin this project', 'aria-label': `Unpin project ${name}`, html: PIN_SVG, onclick: () => unpinProject(name) })) : null);
		el._pg = { btn, chev, a, w, wk, when, last: {} };
		PGEL.set(name, el);
	}
	const g = el._pg, L = g.last, t = ago(Math.max(...list.map((s) => s.last))), n = list.length; // the newest activity (the calm order may draw another chat first)
	if (L.open !== open) { L.open = open; g.btn.setAttribute('aria-expanded', String(open)); g.btn.classList.toggle('open', open); }
	if (L.sel !== sel) { L.sel = sel; g.btn.classList.toggle('current', sel); if (sel) g.btn.setAttribute('aria-current', 'true'); else g.btn.removeAttribute('aria-current'); } // the chosen folder, or the one the open chat is in: the same highlight as a selected chat row
	if (L.attn !== attn) { L.attn = attn; g.a.hidden = !attn; g.a.lastChild.textContent = String(attn); }
	if (L.active !== active) { L.active = active; g.w.hidden = !active; g.w.lastChild.textContent = String(active); }
	if (L.t !== t) { L.t = t; g.when.textContent = t; } // the age ticks without rebuilding the header
	const agg = open ? null : wakeAgg(list); paintStn(g.wk, agg); // only while shut: an open group's rows show their own clocks
	const lab = `${name}, pinned project, ${n} chat${n === 1 ? '' : 's'}${attn ? `, ${attn} unread or waiting` : ''}${active ? `, ${active} working` : ''}${wakeWords(agg)}`;
	if (L.lab !== lab) { L.lab = lab; g.btn.setAttribute('aria-label', lab); }
	return el;
}
// pool: the chats a group may hold (the account's, not pinned, not a hidden job run). Returns the drawn kids and rows, and `taken`: every pool chat of a pinned project (they leave Recent)
function groupSection(pool, used, force) {
	const by = new Map(S.pinnedProjects.map((n) => [n, []])), kids0 = [], rows0 = [], taken = new Set(), blocks = new Map(); // blocks: name -> its own kids and rows, for js/sections.js interleave()
	let kids = kids0, rows = rows0;
	for (const s of pool) { const l = by.get(projOf(s)); if (l) { l.push(s); taken.add(s); } }
	for (const n of PGEL.keys()) if (!by.has(n)) PGEL.delete(n); // an unpinned project's header goes
	for (const [name, list0] of by) {
		if (!list0.length) continue; // nothing in it for this account
		const list = calmSort(list0); // newest first, calmly (js/calm-order.js)
		let attn = 0, active = 0;
		for (const s of list) { if (isAttn(s)) attn++; else if (isActive(s)) active++; }
		const open = projIsOpen(name), blk = { kids: [], rows: [] }; blocks.set(name, blk); kids = blk.kids; rows = blk.rows;
		kids.push(groupHead(name, list, open, attn, active, S.project === name || list.some((s) => s.id === S.current)));
		if (open) {
			GM().draw('p:' + name, list, (s) => rowFor(s, used, force, 'projrun'), kids, rows, { class: 'projmore', 'data-project': name, 'aria-label': name }, () => (setProjFold(name, false), PGEL.get(name)?.querySelector('.projhead'))); // the first GROUP_MAX, Show more / Show less (js/group-more.js)
		} else { const cur = list.find((s) => s.id === S.current); if (cur) { rows.push(cur); kids.push(rowFor(cur, used, force, 'projrun')); } } // shut: the open chat stays visible
	}
	for (const b of blocks.values()) { kids0.push(...b.kids); rows0.push(...b.rows); }
	return { kids: kids0, rows: rows0, taken, blocks };
}
// The shared list, saved at once on this page (optimistic) and PUT; a failure puts the old one back
let PUTQ = Promise.resolve(); // the saves go one after another, so the server ends with the last list the page showed
function savePinned(list) {
	const prev = S.pinnedProjects; setPinnedProjects(list);
	PUTQ = PUTQ.then(() => api('PUT', '/api/prefs', { pinnedProjects: list, tab: app.TAB })).then(() => true, (e) => { if (S.pinnedProjects.join('\x1f') === list.join('\x1f')) setPinnedProjects(prev); fail(e); return false; }); // a later change is not undone by an earlier failure
	return PUTQ;
}
function pinProject(name, { at = null, quiet = false } = {}) {
	if (!name || S.pinnedProjects.includes(name)) return;
	if (S.pinnedProjects.length >= PG_LIMIT) return toast(`At most ${PG_LIMIT} pinned projects.`);
	const list = S.pinnedProjects.slice(); list.splice(at == null ? list.length : Math.max(0, Math.min(list.length, at)), 0, name);
	S.projFold[name] = true; saveFold(); // a new pin starts open
	savePinned(list);
	if (!quiet) toast(`Pinned project ${trunc(name, 28)}`, { label: 'Undo', run: () => unpinProject(name, { quiet: true }) });
}
function unpinProject(name, { quiet = false } = {}) {
	const i = S.pinnedProjects.indexOf(name); if (i < 0) return;
	savePinned(S.pinnedProjects.filter((x) => x !== name)); delete S.projFold[name]; GM().forget('p:' + name); saveFold();
	if (!quiet) toast(`Unpinned project ${trunc(name, 28)}`, { label: 'Undo', run: () => pinProject(name, { at: i, quiet: true }) });
}
// the order: move a pinned project to `index` (0 = first group)
function moveProject(name, index) {
	const list = S.pinnedProjects.filter((x) => x !== name); if (list.length === S.pinnedProjects.length) return;
	list.splice(Math.max(0, Math.min(list.length, index)), 0, name);
	if (list.join('\x1f') !== S.pinnedProjects.join('\x1f')) savePinned(list);
}
const togglePinProject = (name) => (S.pinnedProjects.includes(name) ? unpinProject(name) : pinProject(name));
async function newChatIn(name) {
	const src = S.sessions.find((s) => projOf(s) === name && (!S.account || s.account === S.account)) || S.sessions.find((s) => projOf(s) === name);
	if (!src?.cwd) return toast('No folder known for that project yet.');
	try {
		const r = await api('POST', '/api/sessions', { cwd: src.cwd, account: S.account || src.account || S.defaultAccount });
		await loadSessions(); go(`#/s/${r.id}`); $app.classList.remove('drawer-open'); syncDrawer(); setTimeout(() => { if (fine && !$input.disabled) $input.focus(); }, 250);
	} catch (e) { fail(e); }
}
function projMenu(name) {
	const list = S.pinnedProjects, i = list.indexOf(name);
	const items = [
		{ name: 'Unpin project', run: () => unpinProject(name) },
		...(groupMoves ? groupMoves('p:' + name) : [i > 0 ? { name: 'Move up', run: () => moveProject(name, i - 1) } : null, i >= 0 && i < list.length - 1 ? { name: 'Move down', run: () => moveProject(name, i + 1) } : null]),
		GM().limitItem('p:' + name, trunc(name, 40)), // how many of its chats show before Show more (js/group-more.js)
		{ name: 'Show only this project', desc: 'The folder filter', run: () => pickProject(name) },
		{ name: 'New chat here', run: () => newChatIn(name) },
	].filter(Boolean);
	keyList({ title: trunc(name, 60), items, onPick: (it) => { closeSheet(); it.run(); }, cls: 'rowmenu' });
}
// the folder chips' menu (press and hold, right-click): pin or unpin that project
function chipMenu(name) {
	const on = S.pinnedProjects.includes(name);
	keyList({ title: trunc(name, 60), items: [{ name: on ? 'Unpin project' : 'Pin project', desc: on ? 'Back in Recent' : 'A group under the pinned chats', run: () => togglePinProject(name) }], onPick: (it) => { closeSheet(); it.run(); }, cls: 'rowmenu' });
}
/* press and hold (a phone) or right-click / the menu key (desktop) on what `resolve(target)` finds: it returns the function that opens the
   menu, or null. One delegated handler on the box; the lift after a hold does not also click. */
function holdMenu(box, resolve, { touch = true } = {}) { // touch: false = the touch hold belongs to the drag gestures (js/sidebar-drag.js), which open the menu on release
	let timer = 0, x = 0, y = 0, touchAt = 0, held = false;
	box.addEventListener('touchstart', (e) => {
		touchAt = Date.now(); held = false; clearTimeout(timer); timer = 0;
		const open = touch && e.touches.length === 1 && resolve(e.target); if (!open) return;
		x = e.touches[0].clientX; y = e.touches[0].clientY;
		timer = setTimeout(() => { timer = 0; held = true; navigator.vibrate?.(12); open(); }, HOLD_MS);
	}, { passive: true });
	box.addEventListener('touchmove', (e) => { if (timer && Math.hypot(e.touches[0].clientX - x, e.touches[0].clientY - y) > 8) { clearTimeout(timer); timer = 0; } }, { passive: true });
	box.addEventListener('touchend', (e) => { clearTimeout(timer); timer = 0; if (held) { held = false; if (e.cancelable) e.preventDefault(); } }, { passive: false });
	box.addEventListener('touchcancel', () => { clearTimeout(timer); timer = 0; });
	box.addEventListener('contextmenu', (e) => { const open = resolve(e.target); if (!open) return; e.preventDefault(); if (Date.now() - touchAt < 1500) return; open(); });
}
try { S.projFold = JSON.parse(localStorage.getItem('projFold') || '{}') || {}; } catch { S.projFold = {}; }
const GM = () => initGroupMore({ S, cachedEl, armFold, paintSessions, keyList, closeSheet }); // one per page (S.GM)
holdMenu($('sessions'), (t) => { const hd = t.closest?.('.projhead'); return hd ? () => projMenu(hd.dataset.project) : null; }, { touch: false });
holdMenu($('chips'), (t) => { const c = t.closest?.('.pchip'); return c ? () => chipMenu(c.textContent) : null; }, { touch: false });
return { groupSection, moveProject, pinProject, projOf, togglePinProject, unpinProject, setProjFold, projMenu, chipMenu, PGEL };
}
