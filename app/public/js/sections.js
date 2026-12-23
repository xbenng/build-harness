/* Custom sidebar sections (Ben, 2026-12-10, task board: "allow for making new arbitrary sections in the sidebar that i can categorize
   chats into and collapse them"). His own categories, independent of projects and accounts (lib/sections.mjs keeps them in build's
   state; GET /api/sessions carries the list as `sections`, so every page, the phone, the desktop and the iPhone app's web view, gets a
   change with the chat list the feed already makes it reload).
   Rules (docs/features/sidebar-sections.md):
   - a chat is in at most ONE section; while it is, it shows there only: not in Pinned, not in a pinned project's group, not in Recent
     (its project still shows as the row's folder chip and the colour glow on its icon). Inside a section the chats are in his own
     order (2026-12-11; a pinned one too, not pulled first); chats with no place yet after them, newest first, calmly (js/calm-order.js).
   - the sections sit under Pinned, in one order with the pinned projects' groups (2026-12-11, layout()), above Recent; header A "Bar" like the groups
     (colour bar, name in small caps, the counts, the newest activity, chevron), the same Cascade fold (js/fold-motion.js).
   - open or shut is per device (localStorage sectFold, as the pinned projects' groups: the design guide's "folds remember their state
     per device"); a new section starts open. A shut section shows how many chats it holds, ● unread or waiting, ○ working; none of
     its chats, the open one included (its header carries the .current mark; Ben, 2026-12-14).
   - like the groups, none of it while searching, with the status chip on or with one folder chosen (the flat list as before).
   - delete puts its chats back under their projects; Undo (the toast) brings the section, its place and its chats back. Moving a chat
     has Undo too. Nothing here runs at load: initSections(ctx) makes the closures, the sidebar calls them. */
import { h, api, ago, trunc, toast, fail } from '/js/core.js'; import { kl } from '/js/keys.js';
import { IDENT_HUES, identHash, hslHex } from '/js/marks.js';
import { foldChev } from '/js/fold-motion.js';
import { iconSvg, icon } from '/js/icons.js';
import { wakeStn, paintStn, wakeAgg, wakeWords } from '/js/wake-marks.js';
import { initGroupMore } from '/js/group-more.js';
export const SECTION_ICONS = ['pin', 'clock', 'code', 'chart', 'bubble', 'globe', 'file', 'files', 'desktop', 'terminal', 'meeting', 'bell', 'link', 'edit']; // lib/sections.mjs SECTION_ICONS
// a section's colour: its chosen hue of the project palette, else one picked from its name (as a folder's is)
export const hueOf = (sec) => (Number.isInteger(sec?.hue) ? sec.hue : identHash('section:' + (sec?.name || '')) % IDENT_HUES.length);
export const sectColor = (sec) => hslHex(IDENT_HUES[hueOf(sec)], .7, .6);
export function initSections({ S, $, fine, keyList, openSheet, closeSheet, paintSessions, loadSessions, rowFor, cachedEl, isAttn, isActive, calmSort, armFold, moveProject }) {
const GM = () => initGroupMore({ S, cachedEl, armFold, paintSessions, keyList, closeSheet }); // Show more / Show less, one per page (S.GM), shared with the pinned projects and the Pinned chats
const HEL = new Map(); // section id -> its header element (kept: counts and time are patched in place, so focus and FLIP survive)
try { S.sectFold = JSON.parse(localStorage.getItem('sectFold') || '{}') || {}; } catch { S.sectFold = {}; }
S.sections ||= []; S.sectLayout ||= [];
const isOpen = (id) => S.sectFold[id] !== false;
const PEND = new Map(); // chat id -> the section a filing still on its way to the server puts it in (null = out): a feed reload in between must not draw it back
const eff = (s) => (PEND.has(s.id) ? PEND.get(s.id) : s.section);
const byId = () => new Map(S.sections.map((x) => [x.id, x]));
const secOf = (s) => { const id = s && eff(s); return id ? S.sections.find((x) => x.id === id) || null : null; };
function saveFold() { try { localStorage.setItem('sectFold', JSON.stringify(S.sectFold)); } catch {} }
function setFold(id, open) { S.sectFold[id] = open; saveFold(); armFold?.(); paintSessions(); }
// the ids of the chats in `pool` filed in a section that exists (a stale id counts as none)
function members(pool) { const ok = byId(), out = new Set(); for (const s of pool) { const id = eff(s); if (id && ok.has(id)) out.add(s.id); } return out; }

function head(sec, list, open, attn, active, sel) {
	let el = HEL.get(sec.id);
	const sig = sec.name + '\x1f' + hueOf(sec) + '\x1f' + (sec.icon || '');
	if (!el || el._sx.sig !== sig) {
		const chev = foldChev(), bar = h('span', { class: 'pg-bar', 'aria-hidden': 'true' }), nm = h('span', { class: 'name' }, sec.name), when = h('span', { class: 'when' }), n = h('span', { class: 'sc-n' });
		const a = h('span', { class: 'stn attn' }, h('i'), h('b')), w = h('span', { class: 'stn active' }, h('i'), h('b')), wk = wakeStn(); // wk: a shut section's chats with wake-ups waiting (js/wake-marks.js)
		const btn = h('button', { class: 'secthead', type: 'button', 'data-section': sec.id, onclick: () => setFold(sec.id, !isOpen(sec.id)) }, bar, sec.icon ? h('span', { class: 'sc-ico', 'aria-hidden': 'true', html: iconSvg(sec.icon, 12) }) : null, nm, n, h('span', { class: 'pg-st' }, a, w, wk), when, chev);
		el = h('div', { class: 'secthead-wrap', 'data-section': sec.id, style: '--fc:' + sectColor(sec) }, btn,
			fine ? h('span', { class: 'pg-acts' }, h('button', { class: 'pg-act', type: 'button', tabindex: '-1', title: 'Section menu (or right-click)', 'aria-label': `Menu for section ${sec.name}`, html: iconSvg('more', 16), onclick: () => sectMenu(sec.id) })) : null);
		el._sx = { sig, btn, a, w, wk, n, when, last: {} };
		HEL.set(sec.id, el);
	}
	const g = el._sx, L = g.last, t = list.length ? ago(Math.max(...list.map((s) => s.last))) : '', cnt = list.length;
	if (L.open !== open) { L.open = open; g.btn.setAttribute('aria-expanded', String(open)); g.btn.classList.toggle('open', open); }
	if (L.sel !== sel) { L.sel = sel; g.btn.classList.toggle('current', sel); }
	if (L.attn !== attn) { L.attn = attn; g.a.hidden = !attn; g.a.lastChild.textContent = String(attn); }
	if (L.active !== active) { L.active = active; g.w.hidden = !active; g.w.lastChild.textContent = String(active); }
	const nt = open ? '' : String(cnt); if (L.nt !== nt) { L.nt = nt; g.n.textContent = nt; g.n.hidden = !nt; } // shut: how many chats it holds
	if (L.t !== t) { L.t = t; g.when.textContent = t; }
	const agg = open ? null : wakeAgg(list); paintStn(g.wk, agg); // only while shut: an open section's rows show their own clocks
	const lab = `${sec.name}, section, ${cnt} chat${cnt === 1 ? '' : 's'}${attn ? `, ${attn} unread or waiting` : ''}${active ? `, ${active} working` : ''}${wakeWords(agg)}`;
	if (L.lab !== lab) { L.lab = lab; g.btn.setAttribute('aria-label', lab); }
	return el;
}
// the sections as drawn: pool = the account's chats (S.account), inSect = members(pool). Returns the kids and the rows (S.visible's order)
/* his own order inside a section (Ben, 2026-12-11: "Chats inside a section"): sectOrder smallest first; chats filed before that have none
   and come after the ordered ones, newest first, calmly. */
function inOrder(all) { const ord = all.filter((s) => s.sectOrder != null).sort((a, b) => a.sectOrder - b.sectOrder); return ord.concat(calmSort(all.filter((s) => s.sectOrder == null))); }
function groups(pool, used, force) {
	const kids0 = [], rows0 = [], blocks = new Map(), by = new Map(S.sections.map((x) => [x.id, []])); let kids, rows;
	for (const s of pool) by.get(eff(s))?.push(s);
	for (const id of HEL.keys()) if (!by.has(id)) HEL.delete(id);
	for (const sec of S.sections) {
		const list = inOrder(by.get(sec.id)), blk = { kids: [], rows: [] }; blocks.set(sec.id, blk); kids = blk.kids; rows = blk.rows;
		let attn = 0, active = 0; for (const s of list) { if (isAttn(s)) attn++; else if (isActive(s)) active++; }
		const open = isOpen(sec.id);
		kids.push(head(sec, list, open, attn, active, list.some((s) => s.id === S.current)));
		const row = (s) => { rows.push(s); const el = rowFor({ ...s, inSect: sec.id }, used, force, 'sectrun'); el.classList.remove('pin'); el.dataset.section = sec.id; return el; }; // inSect is in the row's signature: a row drawn in a section is never reused outside it
		if (open) {
			GM().draw('s:' + sec.id, list, row, kids, null, { class: 'projmore sectmore', 'data-section': sec.id, 'aria-label': sec.name }, () => (setFold(sec.id, false), HEL.get(sec.id)?._sx.btn)); // the first GROUP_MAX, Show more / Show less (js/group-more.js); row() pushes to rows itself
			if (!list.length) kids.push(cachedEl('scempty:' + sec.id, String(fine), () => h('div', { class: 'sect-empty', 'data-section': sec.id }, fine ? 'Empty. Drag a chat here, or right-click a chat: Move to section.' : 'Empty. Hold a chat, then Move to section.')));
		} // shut: none of its chats, the open one included (Ben, 2026-12-14: ← on a child must collapse the section; the header's .current mark says the open chat is in it)
	}
	for (const b of blocks.values()) { kids0.push(...b.kids); rows0.push(...b.rows); }
	return { kids: kids0, rows: rows0, blocks };
}
/* One order for the groups under Pinned (Ben, 2026-12-11: "custom sections should also be able to be reordered amongst projects"):
   'p:<project>' and 's:<section id>' keys. S.sectLayout (server: lib/sections.mjs layout) says how the two kinds interleave; the slots of
   each kind are filled in that kind's own order (S.pinnedProjects, S.sections), so a reorder of either list never leaves the layout
   stale. A kind's item the layout does not name goes after the previous one of its kind (a project with none before it: first; a
   section: last), so an empty layout is the old order: the pinned projects, then the sections. */
function layout() {
	const P = S.pinnedProjects, X = S.sections.map((x) => x.id), want = new Set([...P.map((n) => 'p:' + n), ...X.map((id) => 's:' + id)]);
	const slots = (S.sectLayout || []).filter((k, i, a) => want.has(k) && a.indexOf(k) === i);
	const inP = P.filter((n) => slots.includes('p:' + n)), inX = X.filter((id) => slots.includes('s:' + id));
	const out = slots.map((k) => (k.startsWith('p:') ? 'p:' + inP.shift() : 's:' + inX.shift()));
	const place = (list, pre, first) => list.forEach((v, i) => { const k = pre + v; if (out.includes(k)) return; let j = -1; for (let q = i - 1; q >= 0 && j < 0; q--) j = out.indexOf(pre + list[q]); out.splice(j >= 0 ? j + 1 : first(), 0, k); });
	place(P, 'p:', () => 0); place(X, 's:', () => out.length);
	return out;
}
// the drawn groups (pinned projects' from js/pinned-projects.js, ours) in that one order
function interleave(gr, sx) {
	if (!gr.blocks?.size || !sx.blocks?.size) return { kids: [...gr.kids, ...sx.kids], rows: [...gr.rows, ...sx.rows] }; // one kind only: nothing to interleave
	const kids = [], rows = [];
	for (const k of layout()) { const b = k.startsWith('p:') ? gr.blocks.get(k.slice(2)) : sx.blocks.get(k.slice(2)); if (b) { kids.push(...b.kids); rows.push(...b.rows); } }
	return { kids, rows };
}
// move a group (a pinned project or a section) to `index` in that one order: saved as the layout; a project that changed places among the
// projects also moves in pinnedProjects (js/pinned-projects.js moveProject)
async function moveGroup(key, index) {
	const was = layout(), keys = was.filter((k) => k !== key); keys.splice(Math.max(0, Math.min(keys.length, index)), 0, key);
	if (keys.join('\x1f') === was.join('\x1f')) return;
	const prevL = S.sectLayout, prevS = S.sections, prevP = S.pinnedProjects.slice();
	S.sectLayout = keys;
	const sx = keys.filter((k) => k.startsWith('s:')).map((k) => k.slice(2)); S.sections = sx.map((id) => S.sections.find((x) => x.id === id)).filter(Boolean);
	if (key.startsWith('p:')) { const projs = keys.filter((k) => k.startsWith('p:')).map((k) => k.slice(2)), name = key.slice(2), at = projs.indexOf(name); if (at !== S.pinnedProjects.indexOf(name)) moveProject?.(name, at); }
	armFold?.(); paintSessions();
	try { sync(await api('PUT', '/api/sections/layout', { keys })); } catch (e) { S.sectLayout = prevL; S.sections = prevS; if (key.startsWith('p:')) { const name = key.slice(2), i = prevP.indexOf(name); if (i >= 0 && S.pinnedProjects.indexOf(name) !== i) moveProject?.(name, i); } paintSessions(); fail(e); } // the project's own place goes back too
}
// a header menu's Move up / Move down, in that one order
function groupMoves(key) { const L = layout(), i = L.indexOf(key); if (i < 0) return []; return [i > 0 ? { name: 'Move up', desc: 'Or hold and drag it', run: () => moveGroup(key, i - 1) } : null, i < L.length - 1 ? { name: 'Move down', desc: 'Or hold and drag it', run: () => moveGroup(key, i + 1) } : null].filter(Boolean); }
// the chats of a section in their drawn order, and a new order for some of them (`shown`, the ones a drag or a menu could see) folded into it
const chatsIn = (id) => inOrder(S.sessions.filter((s) => eff(s) === id));
async function orderChats(id, shown) {
	const full = chatsIn(id).map((s) => s.id), set = new Set(shown); let k = 0;
	const ids = full.map((x) => (set.has(x) ? shown[k++] : x));
	const prev = new Map(S.sessions.filter((s) => eff(s) === id).map((s) => [s.id, s.sectOrder]));
	ids.forEach((x, i) => { const s = S.sessions.find((y) => y.id === x); if (s) s.sectOrder = i; });
	paintSessions();
	try { await api('PUT', `/api/sections/${id}/order`, { ids }); } catch (e) { for (const [x, o] of prev) { const s = S.sessions.find((y) => y.id === x); if (s) s.sectOrder = o; } paintSessions(); fail(e); }
}
function moveChatBy(s, by) { const id = eff(S.sessions.find((x) => x.id === s.id) || s), ids = chatsIn(id).map((x) => x.id), i = ids.indexOf(s.id), j = i + by; if (!id || i < 0 || j < 0 || j >= ids.length) return; ids.splice(j, 0, ids.splice(i, 1)[0]); return orderChats(id, ids); }

// ---- saving. Each change is applied on this page at once and sent; the feed's reload brings the server's word (another page's too).
const sync = (r) => { if (Array.isArray(r?.sections)) { S.sections = r.sections; if (Array.isArray(r.layout)) S.sectLayout = r.layout; paintSessions(); } return r; };
async function create(name, { hue = null, icon: ic = null, at = null } = {}) {
	const r = await api('POST', '/api/sections', { name, hue, icon: ic, at }); S.sectFold[r.section.id] = true; saveFold(); sync(r); return r.section;
}
async function update(id, patch) { try { sync(await api('PATCH', `/api/sections/${id}`, patch)); return true; } catch (e) { fail(e); return false; } }
async function moveSection(id, index) {
	const L = S.sections.filter((x) => x.id !== id), me = S.sections.find((x) => x.id === id); if (!me) return;
	L.splice(Math.max(0, Math.min(L.length, index)), 0, me); if (L.every((x, i) => x === S.sections[i])) return;
	const prev = S.sections; S.sections = L; paintSessions();
	try { sync(await api('PUT', '/api/sections', { ids: L.map((x) => x.id) })); } catch (e) { S.sections = prev; paintSessions(); fail(e); }
}
async function remove(id) {
	const sec = S.sections.find((x) => x.id === id); if (!sec) return;
	let r; try { r = await api('DELETE', `/api/sections/${id}`); } catch (e) { return fail(e); }
	for (const s of S.sessions) if (s.section === id) s.section = null;
	for (const [k, v] of PEND) if (v === id) PEND.delete(k);
	sync(r); delete S.sectFold[id]; GM().forget('s:' + id); saveFold();
	const n = r.removed.chats.length;
	toast(`Deleted section ${trunc(sec.name, 24)}${n ? `; ${n} chat${n === 1 ? '' : 's'} back under ${n === 1 ? 'its project' : 'their projects'}` : ''}`, { label: 'Undo', run: async () => { try { sync(await api('POST', '/api/sections', { restore: r.removed })); loadSessions(); } catch (e) { fail(e); } } });
}
// file a chat in a section (id) or take it out (null); quiet: no toast (an Undo itself)
async function assign(s, id, { quiet = false } = {}) {
	const row = S.sessions.find((x) => x.id === s.id) || s, cur = eff(row), was = cur && byId().has(cur) ? cur : null;
	if (was === id) return;
	PEND.set(s.id, id); armFold?.(); paintSessions();
	const mine = () => PEND.get(s.id) === id; // a later filing of the same chat owns the slot now
	try { await api('PATCH', `/api/sessions/${s.id}`, { section: id }); } catch (e) { if (mine()) { PEND.delete(s.id); paintSessions(); } return fail(e); }
	const live = S.sessions.find((x) => x.id === s.id); if (mine()) { if (live) live.section = id; PEND.delete(s.id); } // the list may not have reloaded yet: this page's copy says so until it does
	if (quiet) return;
	const name = (x) => trunc(S.sections.find((y) => y.id === x)?.name || '', 24);
	toast(id ? `Moved to ${name(id)}` : `Out of ${name(was)}, back under ${trunc(row.project || 'Home', 24)}`, { label: 'Undo', run: () => assign(row, was, { quiet: true }) });
}

// ---- sheets and menus
// the name, colour and icon of a new or existing section
function editSheet(sec = null, then = null) {
	let hue = sec ? sec.hue ?? null : null, ic = sec?.icon || null;
	const f = h('input', { class: 'field', type: 'text', value: sec?.name || '', maxlength: '60', placeholder: 'Section name', 'aria-label': 'Section name' });
	const sw = (v) => h('button', { class: 'sc-sw' + (hue === v ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String(hue === v), 'aria-label': v == null ? 'Colour from the name' : `Colour ${v + 1}`, title: v == null ? 'From the name' : '', style: v == null ? null : '--sw:' + hslHex(IDENT_HUES[v], .7, .6), onclick: () => { hue = v; paint(); } }, v == null ? 'Auto' : null);
	const ib = (v) => h('button', { class: 'sc-ib' + (ic === v ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String(ic === v), 'aria-label': v ? `Icon ${v}` : 'No icon', title: v || 'No icon', onclick: () => { ic = v; paint(); } }, v ? icon(v, 16) : 'None');
	const sws = h('div', { class: 'sc-sws', role: 'radiogroup', 'aria-label': 'Colour' }), ibs = h('div', { class: 'sc-ibs', role: 'radiogroup', 'aria-label': 'Icon' });
	const paint = () => { sws.replaceChildren(sw(null), ...IDENT_HUES.map((_, i) => sw(i))); ibs.replaceChildren(ib(null), ...SECTION_ICONS.map(ib)); };
	paint();
	const save = async () => {
		const name = f.value.replace(/\s+/g, ' ').trim(); if (!name) { f.focus(); return toast('Give it a name.'); }
		try {
			if (sec) { if (await update(sec.id, { name, hue, icon: ic })) closeSheet(); }
			else { const made = await create(name, { hue, icon: ic }); closeSheet(); toast(`Made section ${trunc(made.name, 28)}`); then?.(made); }
		} catch (e) { fail(e); }
	};
	f.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } });
	openSheet(h('div', { class: 'setsheet sectsheet' }, h('h2', null, sec ? 'Edit section' : 'New section'),
		h('div', { class: 'namerow' }, f, h('button', { class: 'btn sm primary', type: 'button', onclick: save }, sec ? 'Save' : 'Make')),
		h('h3', null, 'Colour'), sws, h('h3', null, 'Icon'), ibs));
	requestAnimationFrame(() => { f.focus(); f.select(); });
}
// "Move to section…": the sections (the current one says so), out of it, and a new one from what is typed
function moveSheet(s) {
	if (!s) return toast('Open a chat to file it in a section.');
	const cur = eff(S.sessions.find((x) => x.id === s.id) || s) || null;
	const items = [
		...S.sections.map((x) => ({ name: x.name, desc: x.id === cur ? 'In it now' : null, id: x.id })),
		cur && byId().has(cur) ? { name: 'No section', desc: `Back under ${s.project || 'Home'}`, id: null, pin: true } : null,
		{ name: 'New section…', pin: true, raw: true, typed: (t) => (t.trim() ? `Make "${trunc(t.trim(), 30)}" and move it there` : 'Name, colour and icon'), make: true },
		S.sections.length ? { name: 'Manage sections…', pin: true, manage: true } : null,
	].filter(Boolean);
	keyList({ title: `Move "${trunc(s.title || 'chat', 40)}" to a section`, items, filter: fine || S.sections.length > 5, placeholder: 'Type to filter, or a new name', cls: 'rowmenu', onPick: async (it, typed) => {
		closeSheet();
		if (it.manage) return manageSheet();
		if (it.make) { const t = (typed || '').trim(); if (!t) return editSheet(null, (made) => assign(s, made.id)); try { const made = await create(t); assign(s, made.id); } catch (e) { fail(e); } return; }
		assign(s, it.id);
	} });
}
function sectMenu(id) {
	const i = S.sections.findIndex((x) => x.id === id), sec = S.sections[i]; if (!sec) return;
	keyList({ title: trunc(sec.name, 60), cls: 'rowmenu', items: [
		{ name: isOpen(id) ? 'Collapse' : 'Expand', desc: fine ? '→ toggles, ← folds' : null, run: () => setFold(id, !isOpen(id)) },
		{ name: 'Edit section', desc: 'Name, colour, icon', run: () => editSheet(sec) },
		GM().limitItem('s:' + id, trunc(sec.name, 40)), // how many of its chats show before Show more (js/group-more.js)
		...groupMoves('s:' + id), // among the pinned projects' groups and the other sections (2026-12-11)
		{ name: 'New section…', run: () => editSheet() },
		{ name: 'Manage sections…', run: () => manageSheet() },
		{ name: 'Delete section', desc: 'Its chats go back under their projects (Undo in the toast)', run: () => remove(id) },
	].filter(Boolean), onPick: (it) => { closeSheet(); it.run(); } });
}
// the row menu's items for a chat
function rowItems(s) {
	if (s.archivedRow) return [];
	const sec = secOf(S.sessions.find((x) => x.id === s.id) || s);
	const ids = sec ? chatsIn(sec.id).map((x) => x.id) : [], i = ids.indexOf(s.id); // its place in the section's own order (2026-12-11)
	return [{ name: sec ? 'Move to another section…' : 'Move to section…', desc: kl('⌃⇧M'), run: () => moveSheet(s) }, sec ? { name: 'Remove from ' + trunc(sec.name, 24), desc: 'Back under its project', run: () => assign(s, null) } : null,
		i > 0 ? { name: 'Move up in ' + trunc(sec.name, 20), desc: 'Or hold and drag it', run: () => moveChatBy(s, -1) } : null, i >= 0 && i < ids.length - 1 ? { name: 'Move down in ' + trunc(sec.name, 20), desc: 'Or hold and drag it', run: () => moveChatBy(s, 1) } : null].filter(Boolean);
}
// the Sections manage view: every section with its count, edit, move up/down, delete; and New
function manageSheet() {
	const count = new Map(); for (const s of S.sessions) { const id = eff(s); if (id) count.set(id, (count.get(id) || 0) + 1); }
	const box = h('div', { class: 'sc-list', role: 'list' });
	const paint = () => box.replaceChildren(...(S.sections.length ? S.sections.map((sec, i) => h('div', { class: 'sc-row', role: 'listitem', style: '--fc:' + sectColor(sec) },
		h('span', { class: 'pg-bar', 'aria-hidden': 'true' }), sec.icon ? h('span', { class: 'sc-ico', html: iconSvg(sec.icon, 14) }) : null,
		h('button', { class: 'sc-name', type: 'button', title: 'Edit name, colour and icon', onclick: () => editSheet(sec) }, sec.name), h('span', { class: 'sc-cnt' }, `${count.get(sec.id) || 0} chat${count.get(sec.id) === 1 ? '' : 's'}`),
		h('span', { class: 'sc-acts' },
			h('button', { type: 'button', disabled: i === 0 || null, title: 'Move up', 'aria-label': `Move ${sec.name} up`, onclick: async () => { await moveSection(sec.id, i - 1); paint(); } }, icon('chevUp', 16)),
			h('button', { type: 'button', disabled: i === S.sections.length - 1 || null, title: 'Move down', 'aria-label': `Move ${sec.name} down`, onclick: async () => { await moveSection(sec.id, i + 1); paint(); } }, icon('chevDown', 16)),
			h('button', { type: 'button', title: 'Edit', 'aria-label': `Edit ${sec.name}`, onclick: () => editSheet(sec) }, icon('edit', 16)),
			h('button', { class: 'sc-del', type: 'button', title: 'Delete (Undo in the toast)', 'aria-label': `Delete ${sec.name}`, onclick: async () => { await remove(sec.id); paint(); } }, icon('close', 16)))))
		: [h('p', { class: 'sub' }, 'No sections yet. A section is your own group in the chat list: file chats from any project or profile into it, and fold it away.')]));
	paint();
	openSheet(h('div', { class: 'setsheet sectsheet' }, h('h2', null, 'Sections'),
		h('p', { class: 'sub' }, `A chat is in one section at most and shows only there. Deleting a section puts its chats back under their projects. File a chat from its menu (${kl('⌃⇧M')}), its settings, or by dragging it onto a section.`),
		box, h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => editSheet() }, icon('plus', 16), 'New section'))));
}
// right-click / the menu key on a header (a phone's hold is the drag module's: it opens this menu on release)
let touchAt = 0;
$('sessions').addEventListener('touchstart', () => { touchAt = Date.now(); }, { passive: true, capture: true });
$('sessions').addEventListener('contextmenu', (e) => { const hd = e.target.closest?.('.secthead'); if (!hd) return; e.preventDefault(); if (Date.now() - touchAt < 1500) return; sectMenu(hd.dataset.section); });
// the list's keyboard on a header (Ben, 2026-12-11: "sidebar sections should collapse when in the selection and typing right arrow"): → folds an open
// section and opens a shut one, ← shuts it (Enter and Space click it)
function headKey(el, e) { if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return false; e.preventDefault(); e.stopPropagation(); const id = el.dataset.section; setFold(id, e.key === 'ArrowRight' && !isOpen(id)); return true; }
// ← on a chat drawn in a section shuts that section and puts the focus on its header (Ben, 2026-12-14: "a sidebar section should collapse when
// the left arrow is pressed while focused on an item in that section"); the open chat goes too (the header carries its mark)
function rowKey(el, e) { const id = el.closest('.sectrun')?.dataset.section; if (!id || e.key !== 'ArrowLeft' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false; e.preventDefault(); e.stopPropagation(); if (isOpen(id)) setFold(id, false); const b = HEL.get(id)?._sx.btn; if (b?.isConnected) { b.focus(); b.scrollIntoView({ block: 'nearest' }); } return true; }
/* The Pinned chats fold (Ben, 2026-12-17, task board: "make pinned section collapsible"): the "Pinned" label over the pinned chats is a
   fold header like a section's (name, counts, chevron, the Cascade), kept per device (localStorage pinFold, as sectFold). Shut, it shows
   how many chats are pinned and their ● unread or waiting and ○ working counts, and none of them, the open one included (the header carries
   .current). Tap or click it; on a focused header → toggles and ← shuts; ← on a pinned chat shuts it and focuses the header. It folds the
   pinned CHATS only: the pinned projects' groups and the sections under it keep their own folds. No pinned chats: the plain label as before. */
try { S.pinOpen = localStorage.getItem('pinFold') !== 'shut'; } catch { S.pinOpen = true; }
let PIN = null;
function setPinFold(open) { S.pinOpen = open; try { localStorage.setItem('pinFold', open ? 'open' : 'shut'); } catch {} armFold?.(); paintSessions(); }
function pinHead(list) {
	if (!PIN) {
		const a = h('span', { class: 'stn attn' }, h('i'), h('b')), w = h('span', { class: 'stn active' }, h('i'), h('b')), wk = wakeStn(), n = h('span', { class: 'sc-n' });
		const btn = h('button', { class: 'pinhead', type: 'button', 'data-fold': 'pinned', onclick: () => setPinFold(!S.pinOpen) }, h('span', { class: 'name' }, 'Pinned'), n, h('span', { class: 'pg-st' }, a, w, wk), foldChev());
		PIN = { el: h('div', { class: 'pinhead-wrap' }, btn), btn, a, w, wk, n, last: {} };
	}
	const g = PIN, L = g.last, open = S.pinOpen, cnt = list.length, sel = list.some((s) => s.id === S.current);
	let attn = 0, active = 0; for (const s of list) { if (isAttn(s)) attn++; else if (isActive(s)) active++; }
	if (L.open !== open) { L.open = open; g.btn.setAttribute('aria-expanded', String(open)); g.btn.classList.toggle('open', open); }
	if (L.sel !== sel) { L.sel = sel; g.btn.classList.toggle('current', sel); }
	if (L.attn !== attn) { L.attn = attn; g.a.hidden = !attn; g.a.lastChild.textContent = String(attn); }
	if (L.active !== active) { L.active = active; g.w.hidden = !active; g.w.lastChild.textContent = String(active); }
	const nt = open ? '' : String(cnt); if (L.nt !== nt) { L.nt = nt; g.n.textContent = nt; g.n.hidden = !nt; }
	const agg = open ? null : wakeAgg(list); paintStn(g.wk, agg);
	const lab = `Pinned, ${cnt} chat${cnt === 1 ? '' : 's'}${attn ? `, ${attn} unread or waiting` : ''}${active ? `, ${active} working` : ''}${wakeWords(agg)}`;
	if (L.lab !== lab) { L.lab = lab; g.btn.setAttribute('aria-label', lab); }
	return g.el;
}
// the list's keys for it: → on the header toggles, ← shuts; ← on a pinned chat shuts it and puts the focus on the header
function pinKey(el, e) {
	if (e.altKey || e.ctrlKey || e.metaKey || !PIN?.btn.isConnected) return false;
	if (el.classList.contains('pinhead')) { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return false; e.preventDefault(); e.stopPropagation(); setPinFold(e.key === 'ArrowRight' && !S.pinOpen); return true; }
	if (e.key !== 'ArrowLeft' || e.shiftKey || !el.parentElement?.classList.contains('pin') || el.closest('.sectrun')) return false;
	e.preventDefault(); e.stopPropagation(); setPinFold(false); PIN.btn.focus(); PIN.btn.scrollIntoView({ block: 'nearest' }); return true;
}
// ⌃↓ / ⌃↑ from an open chat that a shut section hides (it is not in S.visible): the drawn chat just after (or before) that section's header
function near(d) { const sid = secOf(S.sessions.find((x) => x.id === S.current))?.id, wrap = sid && HEL.get(sid); if (!wrap?.isConnected || isOpen(sid)) return null; const rows = [...wrap.parentNode.querySelectorAll('.srow:not(.fold-leaving *)')]; const r = d > 0 ? rows.find((x) => wrap.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING) : rows.findLast((x) => wrap.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING); return r?.closest('[data-id]')?.dataset.id || null; }
// the Pinned chats' Show more / Show less (js/group-more.js, key 'pin'): pinCut(list) = the ones to draw, pinFoot(list, shown) = [footer] or []
const pinCut = (list) => GM().cut('pin', list), pinFoot = (list, shown) => { const f = GM().foot('pin', list, shown.length, { class: 'pinmore', 'aria-label': 'Pinned' }, () => (setPinFold(false), PIN?.btn)); return f ? [f] : []; };
return { pinCut, pinFoot, pinHead, pinKey, setPinFold, near, members, groups, interleave, layout, moveGroup, groupMoves, orderChats, assign, create, moveSection, remove, setFold, sectMenu, moveSheet, editSheet, manageSheet, rowItems, headKey, rowKey, secOf, HEL };
}
