// The memory explorer (#/projects; Ben, 2026-11-30: "Create a project explorer view so we can manage each project's memory").
// Server: lib/memory.mjs, routes/memory.mjs. Notes: docs/features/memory-explorer.md. Replaces the chat pane like Jobs:
//   list     every profile's memory folders in one list (profile chip on each), "No memory yet" projects, folded Leftovers
//   project  its notes by type, health with one-tap fixes, what a chat there loads, recent memory activity, Ask Claude
//   note     a sheet: the note rendered, Edit (name, description, type, index line, text), Move to…, Delete (Undo), Ask Claude
// Nothing happens at load: initMemory wires the buttons; the view fetches only while it is shown.
import { emptyState, h, $, api, toast, fail, ago, trunc } from '/js/core.js';
import { icon } from '/js/icons.js';
import { cardKeys } from '/js/tabkeys.js';
import { initRecap } from '/js/memory-recap.js';
import { projectTree } from '/js/memory-tree.js';
export function initMemory(ctx) {
const { meetingsBlock, S, $app, $input, go, md, openSheet, closeSheet, syncViewSel, saveDraft, loadSessions, openViewer, acctTag, focusBox } = ctx;
const recap = initRecap({ md, acctTag, repaint: () => { if (MM.on && !MM.open) paintList(); } }); // the weekly recap band (js/memory-recap.js)
const MM = { on: false, last: null, data: null, open: null, detail: null, chats: null, allChats: false, setEl: null, q: '', nq: '', built: false, seq: 0 };
const TYPE_NAMES = { feedback: 'Feedback', project: 'Project', reference: 'Reference', user: 'User', other: 'Other type', '': 'No type' };
const WHY = { tmp: 'test folder under /tmp', worktree: 'a worktree', gone: 'its folder is gone', unknown: 'no chat or project matches it', empty: 'no notes' };
const key = (a, f) => `${a}\0${f}`;
// the list's folder folds (js/memory-tree.js): shut unless opened, per device (the design guide: folds remember their state per device)
let folds = null;
const foldOpen = (k) => { if (!folds) { try { folds = JSON.parse(localStorage.getItem('mmFolds') || '{}') || {}; } catch { folds = {}; } } return Boolean(folds[k]); };
const setFold = (k, on) => { foldOpen(k); if (on) folds[k] = 1; else delete folds[k]; try { localStorage.setItem('mmFolds', JSON.stringify(folds)); } catch {} };
const NAV = '.mm-card, .mm-tsum';
const writable = (account) => MM.data?.accounts.find((a) => a.name === account)?.writable;
// a paired machine's memory is one more profile, `m:<machine id>` (lib/machine-memory.mjs, issue #39): its chip names the machine
const acctOf = (account) => MM.data?.accounts.find((a) => a.name === account);
const onMachine = (account) => (String(account).startsWith('m:') ? String(account).slice(2) : null);
const tagOf = (account) => { const x = acctOf(account); return x?.machine ? h('span', { class: 'tag acctag mm-mach', title: x.offline ? `${x.label} is offline: shown as last seen, read-only` : `On ${x.label}` }, x.offline ? `${x.label} · offline` : x.label) : acctTag(account); };

function build() {
	if (MM.built) return; MM.built = true;
	const filter = h('input', { id: 'mm-filter', class: 'field mm-filter', type: 'search', placeholder: 'Filter projects', 'aria-label': 'Filter', autocomplete: 'off',
		oninput: (e) => { if (MM.open) { MM.nq = e.target.value; paintDetail(); } else { MM.q = e.target.value; paintList(); } } });
	$('memview').append(
		h('header', { class: 'bd-top mm-top' },
			h('button', { id: 'mm-menu', class: 'icon', type: 'button', 'aria-label': 'Chats', onclick: () => { $app.classList.add('drawer-open'); loadSessions(); } }, icon('menu')),
			h('button', { id: 'mm-back', class: 'icon', type: 'button', 'aria-label': 'All projects', title: 'All projects', hidden: true, onclick: () => openProject(null) }, '‹'),
			h('b', { id: 'mm-title', class: 'bd-title' }, 'Projects'),
			filter,
			h('button', { id: 'mm-ask', class: 'bd-btn', type: 'button', hidden: true, title: 'Start a chat that reviews this project’s memory', onclick: () => MM.detail && askProject(MM.detail) }, 'Ask Claude'),
			h('button', { id: 'mm-close', class: 'icon', type: 'button', 'aria-label': 'Back to the chat', title: 'Back to the chat', onclick: memBack }, icon('close'))),
		h('div', { id: 'mm-body', class: 'jb-list mm-body' }));
}
function showMem(on) {
	if (on === MM.on) return; MM.on = on;
	if (on) build();
	$('memview').hidden = !on; $app.classList.toggle('memming', on); $('open-mem').classList.toggle('on', on); syncViewSel();
	if (on) { MM.mtgFor = null; MM.last = S.current || MM.last; $app.classList.remove('drawer-open'); loadList(); recap.load(); if (MM.open) loadDetail(); else paintList(); }
	else focusBox();
}
const memBack = () => go(MM.last ? `#/s/${MM.last}` : '#/');
async function loadList() {
	try { MM.data = await api('GET', '/api/memory'); } catch (e) { if (!MM.data) $('mm-body').replaceChildren(h('div', { class: 'bd-empty' }, e.message)); return; }
	if (MM.on && !MM.open) paintList();
}
async function loadDetail({ chats = true } = {}) {
	const o = MM.open; if (!o) return; const seq = ++MM.seq;
	let d; try { d = await api('GET', `/api/memory/folder?account=${encodeURIComponent(o.account)}&folder=${encodeURIComponent(o.folder)}`); } catch (e) { if (seq === MM.seq) $('mm-body').replaceChildren(h('div', { class: 'bd-empty' }, e.message)); return; }
	if (seq !== MM.seq || !MM.open || key(o.account, o.folder) !== key(MM.open.account, MM.open.folder)) return;
	MM.detail = d; if (MM.on) paintDetail();
	if (chats || !MM.chats || MM.chats.error) loadChats(d, seq); // a note action changes no chats: keep the list it has
}
// the project's chats (Ben, 2026-11-30: "should also show project's chats"): the sidebar's own list, filtered by the folder's name and
// profile on the server, then by the exact folder here (two projects can share a folder name); archived ones too, folded
/* which chats of the session list are this folder's: { project, account, keep(s) }, or null when it cannot be told. d.project: the name the
   server files the folder's chats under (projectName(), lib/transcripts.mjs). A paired machine's folder (account m:<id>, issue #39) goes by
   its last name, its chats keep their own profile with `machine` set, and a Windows path matches in any case and with either slash. */
export function folderChats(d) {
	const mid = onMachine(d.account), project = mid ? d.path?.split(/[\\/]+/).filter(Boolean).pop() : d.project;
	if (!d.path || !project) return null;
	const win = /^[a-z]:[\\/]/i.test(d.path), norm = (p) => (win ? String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : p), here = norm(d.path);
	return { project, account: mid ? '' : d.account, keep: (s) => norm(s.cwd) === here && (mid ? s.machine === mid : !s.machine) };
}
async function loadChats(d, seq) {
	const f = folderChats(d);
	if (!f) { MM.chats = { live: [], archived: [], jobs: 0 }; if (MM.on && seq === MM.seq) paintDetail(); return; }
	const q = (scope) => api('GET', `/api/sessions?scope=${scope}&project=${encodeURIComponent(f.project)}&account=${encodeURIComponent(f.account)}&limit=2000&jobs=2000`).then((r) => r.sessions.filter(f.keep));
	let main, arch;
	try { [main, arch] = await Promise.all([q('main'), q('archived')]); } catch (e) { if (seq === MM.seq && MM.detail === d) { MM.chats = { error: e.message }; if (MM.on) paintDetail(); } return; }
	if (seq !== MM.seq || MM.detail !== d) return;
	MM.chats = { live: main.filter((s) => !s.job), archived: arch.filter((s) => !s.job), jobs: main.filter((s) => s.job).length + arch.filter((s) => s.job).length };
	if (MM.on) paintDetail();
}
const refresh = () => { MM.data = null; loadList(); if (MM.open) loadDetail({ chats: false }); };
function openProject(o) {
	MM.open = o; MM.detail = null; MM.chats = null; MM.allChats = false; MM.setEl = null; MM.nq = '';
	const f = $('mm-filter'); f.value = o ? '' : MM.q; f.placeholder = o ? 'Filter notes' : 'Filter projects';
	$('mm-back').hidden = !o; $('mm-ask').hidden = !o; $('mm-title').textContent = o ? o.name || o.folder : 'Projects';
	$('mm-body').scrollTop = 0;
	if (o) { $('mm-body').replaceChildren(h('div', { class: 'bd-empty' }, 'Loading…')); loadDetail(); } else paintList();
}

/* ---------- the list ---------- */
const match = (r, q) => !q || `${r.name} ${r.path || ''} ${r.account}`.toLowerCase().includes(q.toLowerCase());
function card(r, label = r.name) {
	const lines = r.indexLines || 0, cap = lines > 200 ? ' bad' : lines > 150 ? ' warn' : '';
	const el = h('div', { class: 'jb-card mm-card' + (r.problems ? ' s-failed' : ''), tabindex: 0, role: 'button', 'data-key': key(r.account, r.folder) },
		h('div', { class: 'jb-h' }, r.problems ? h('span', { class: 'jb-dot failed', title: `${r.problems} problem${r.problems > 1 ? 's' : ''}` }) : null, h('b', { class: 'jb-n', title: r.path || r.folder }, label), tagOf(r.account), h('span', { class: 'jb-st' }, `${r.notes} note${r.notes === 1 ? '' : 's'}`)),
		h('div', { class: 'bd-m mm-m' }, h('span', { class: 'mm-cap' + cap }, `index ${lines}/200`), h('span', null, `${r.chats} chat${r.chats === 1 ? '' : 's'}`),
			r.lastWritten ? h('span', null, `written ${ago(r.lastWritten)}`) : null, r.lastTidied ? h('span', null, `tidied ${ago(r.lastTidied)}`) : null),
		r.types ? h('div', { class: 'mm-types' }, Object.entries(r.types).filter(([, n]) => n).map(([t, n]) => h('span', { class: 'bd-tag' }, `${t} ${n}`))) : null);
	const open = () => openProject({ account: r.account, folder: r.folder, name: r.name });
	el.addEventListener('click', open); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) open(); else cardKeys(e, el, NAV); });
	return el;
}
// one level of the folder tree: runs of plain folders as a grid of cards, a folder with projects inside as a fold (its own cards first)
function treeLevel(items, q) {
	const out = []; let grid = null;
	for (const it of items) {
		if (it.kind === 'leaf') { if (!grid) out.push(grid = h('div', { class: 'jb-grid' })); grid.append(...it.rows.map((r) => card(r, it.label))); continue; }
		grid = null; out.push(treeFold(it, q));
	}
	return out;
}
function treeFold(g, q) {
	const sum = h('summary', { class: 'mm-tsum', title: g.key },
		h('b', { class: 'mm-tn' }, g.label), g.problems ? h('span', { class: 'jb-dot failed', title: `${g.problems} problem${g.problems > 1 ? 's' : ''} inside` }) : null,
		...g.accounts.map((a) => tagOf(a)), h('span', { class: 'jb-st' }, `${g.count} inside`), g.newest ? h('span', { class: 'mm-tw' }, `written ${ago(g.newest)}`) : null);
	sum.addEventListener('keydown', (e) => cardKeys(e, sum, NAV));
	const own = g.rows.length ? [{ kind: 'leaf', label: g.label, rows: g.rows }] : [];
	const box = h('details', { class: 'mm-tree', 'data-key': g.key, open: q || foldOpen(g.key) ? true : null }, sum, h('div', { class: 'mm-tree-b' }, treeLevel([...own, ...g.children], q)));
	box.addEventListener('toggle', () => { if (!MM.q.trim()) setFold(g.key, box.open); }); // a filter opens every fold with a match: not saved
	return box;
}
function leftoverRow(r) {
	const ok = writable(r.account);
	const del = h('button', { class: 'bd-btn', type: 'button', disabled: !ok, onclick: async () => {
		if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tap again to remove'; setTimeout(() => { delete del.dataset.sure; del.textContent = 'Remove'; }, 3000); return; }
		try { const x = await api('POST', '/api/memory/drop', { account: r.account, folder: r.folder }); refresh(); toast(`Removed the memory folder of ${trunc(r.name, 30)}.`, undoAction(x.undo)); } catch (e) { fail(e); }
	} }, 'Remove');
	return h('div', { class: 'mm-left' },
		h('div', { class: 'mm-lh' }, h('b', null, r.name), tagOf(r.account), h('span', { class: 'jb-st' }, `${r.notes} note${r.notes === 1 ? '' : 's'} · ${WHY[r.why] || r.why}`)),
		h('code', { class: 'mm-folder' }, r.folder),
		h('div', { class: 'bd-opts' }, r.notes ? h('button', { class: 'bd-btn', type: 'button', disabled: !ok, onclick: () => pickTarget({ account: r.account, folder: r.folder, title: `Merge ${r.name}'s ${r.notes} note${r.notes === 1 ? '' : 's'} into…`, suggest: suggestFor(r), run: (t) => merge(r, t) }) }, 'Merge into…') : null,
			h('button', { class: 'bd-btn', type: 'button', onclick: () => openProject({ account: r.account, folder: r.folder, name: r.name }) }, 'Open'), del));
}
function paintList() {
	const D = MM.data, body = $('mm-body');
	if (!D) { if (!body.firstChild) body.replaceChildren(h('div', { class: 'bd-empty' }, 'Loading…')); return; }
	const q = MM.q.trim(), rows = D.folders.filter((r) => match(r, q)), gaps = D.gaps.filter((r) => match(r, q)), left = D.leftovers.filter((r) => match(r, q));
	const out = [];
	if (!D.accounts.some((a) => a.writable)) out.push(h('div', { class: 'mm-note-ro' }, 'Read-only here: this instance may not change these profiles’ memory.'));
	const rb = recap.band(); if (rb) out.push(rb);
	out.push(h('div', { class: 'jb-group' }, h('div', { class: 'bd-sep' }, `Projects · ${rows.length}`, h('span', null, 'by folder, newest change first')), rows.length ? h('div', { class: 'mm-treel' }, treeLevel(projectTree(rows, { root: D.root, home: D.home }), q)) : (q ? emptyState('Nothing found.') : emptyState('No projects yet.', 'Memory appears here once a chat saves a note.'))));
	if (gaps.length) out.push(h('div', { class: 'jb-group' }, h('div', { class: 'bd-sep' }, `No memory yet · ${gaps.length}`, h('span', null, 'chats ran here, nothing was saved')),
		h('div', { class: 'mm-gaps' }, gaps.map((g) => h('button', { type: 'button', class: 'mm-gap', onclick: () => openProject({ account: g.account, folder: g.folder, name: g.name }) }, h('b', null, g.name), tagOf(g.account), h('span', { class: 'jb-st' }, `${g.chats} chat${g.chats === 1 ? '' : 's'}`))))));
	if (left.length) out.push(h('details', { class: 'jb-group mm-lefts', open: q ? true : null }, h('summary', { class: 'bd-sep' }, h('b', null, `Leftovers · ${left.length}`), h('span', null, 'test, worktree and empty folders')), left.map(leftoverRow)));
	body.replaceChildren(...out);
}

/* ---------- a project ---------- */
const HEALTH = {
	missing: (x) => [`The index links to ${x.file}, which does not exist.${x.shared ? ' The line also links other notes: edit MEMORY.md (Open file) or Ask Claude.' : ''}`, 'Remove the line'],
	unindexed: (x) => [`${x.file} is not in the index (MEMORY.md), so chats never see it listed.`, 'Add it'],
	long: (x) => [`The index is ${x.lines} lines; Claude Code reads only the first 200.`, null],
	nofront: (x) => [`${x.file} has no name or description in its frontmatter.`, null],
	dup: (x) => [`${x.files.length} notes are named “${x.name}”: ${x.files.join(', ')}.`, null],
};
function healthRow(d, x) {
	const [text, fixLabel] = HEALTH[x.kind](x);
	const acts = [];
	if (fixLabel && d.writable && x.fix) acts.push(h('button', { class: 'bd-btn', type: 'button', onclick: async () => { try { await api('POST', '/api/memory/fix', { account: d.account, folder: d.folder, kind: x.kind, file: x.file }); toast('Fixed.'); refresh(); } catch (e) { fail(e); } } }, fixLabel));
	if (x.kind === 'long') acts.push(h('button', { class: 'bd-btn', type: 'button', onclick: () => askProject(d, 'shorten') }, 'Ask Claude to shorten it'));
	if (x.kind === 'nofront' && d.writable) acts.push(h('button', { class: 'bd-btn', type: 'button', onclick: () => noteSheet(d, x.file, { edit: true }) }, 'Edit'));
	return h('div', { class: 'mm-health' }, h('span', { class: 'mm-hx' }, '!'), h('span', { class: 'mm-ht' }, text), acts.length ? h('span', { class: 'mm-ha' }, acts) : null);
}
function noteRow(d, n) {
	const meta = [n.mtime ? `changed ${ago(n.mtime)}` : null, n.lastRead ? `read ${ago(n.lastRead)}` : 'no reads logged'].filter(Boolean).join(' · ');
	return h('button', { type: 'button', class: 'mm-nrow', onclick: () => noteSheet(d, n.file) },
		h('b', null, n.name || n.file.replace(/\.md$/, '')), n.indexLine ? null : h('span', { class: 'bd-tag mm-warn' }, 'not in index'),
		n.description ? h('span', { class: 'mm-nd' }, n.description) : null, h('span', { class: 'mm-nm' }, meta));
}
const chatRow = (s) => h('button', { type: 'button', class: 'mm-chat' + (s.id === S.current ? ' cur' : ''), onclick: () => go(`#/s/${s.id}`) },
	s.state === 'working' ? h('span', { class: 'tspin' }) : s.unread ? h('span', { class: 'mm-unread', title: 'unread' }) : null,
	h('span', { class: 'mm-ct' }, s.title || 'New chat'), s.pinned ? h('span', { class: 'bd-tag' }, 'pinned') : null, h('span', { class: 'mm-when' }, ago(s.last)));
function chatsBlock(d) {
	const C = MM.chats;
	if (!C) return [h('h3', { class: 'bd-sep' }, 'Chats'), h('div', { class: 'sub mm-chats-wait' }, 'Loading…')];
	if (C.error) return [h('h3', { class: 'bd-sep' }, 'Chats'), h('div', { class: 'sub mm-chats-wait' }, `Could not load this project’s chats: ${C.error} `, h('button', { type: 'button', class: 'bd-btn', onclick: () => { MM.chats = null; paintDetail(); loadChats(MM.detail, MM.seq); } }, 'Retry'))];
	const n = C.live.length, show = MM.allChats ? C.live : C.live.slice(0, 5);
	const out = [h('h3', { class: 'bd-sep' }, `Chats · ${n}`, C.jobs ? h('span', null, `+ ${C.jobs} job run${C.jobs === 1 ? '' : 's'}`) : null)];
	if (!n && !C.archived.length) out.push(h('div', { class: 'sub mm-chats-wait' }, d.path ? 'No chats here in build’s list.' : 'Folder unknown: its chats cannot be listed.'));
	if (n) out.push(h('div', { class: 'mm-chats' }, show.map(chatRow)));
	if (n > 5) out.push(h('button', { type: 'button', class: 'bd-btn mm-more', onclick: () => { MM.allChats = !MM.allChats; paintDetail(); } }, MM.allChats ? 'Show fewer' : `Show all ${n}`));
	if (C.archived.length) out.push(h('details', { class: 'mm-links' }, h('summary', { class: 'sub' }, `Archived · ${C.archived.length}`), h('div', { class: 'mm-chats' }, C.archived.map(chatRow))));
	return out;
}
/* Project settings (Ben, 2026-12-01): the project's entry in the projects file (lib/projects-file.mjs), what the task board's dispatcher
   knows about it. Loaded when the fold opens; the form is one element kept across repaints, so typing survives a repaint. */
const DEFAULTS = { auto: true, merge: true, hide: false };
function settingsBlock(d) {
	if (MM.setEl && MM.setEl.dataset.key === d.projectKey) return MM.setEl;
	const box = h('details', { class: 'mm-set', 'data-key': d.projectKey }, h('summary', { class: 'bd-sep' }, h('b', null, 'Project settings'), h('span', null, 'what the board knows about it')));
	const body = h('div', { class: 'mm-setb' }, h('div', { class: 'sub' }, 'Loading…'));
	box.append(body);
	box.addEventListener('toggle', () => { if (box.open) { body.replaceChildren(h('div', { class: 'sub' }, 'Loading…')); loadSettings(d, body); } }); // fresh on every open (a 409 says reopen)
	return (MM.setEl = box);
}
async function loadSettings(d, body) {
	let r; try { r = await api('GET', `/api/memory/project?key=${encodeURIComponent(d.projectKey)}`); } catch (e) { body.replaceChildren(h('div', { class: 'sub jb-msg bad' }, e.message)); return; }
	const e = r.entry, accounts = [...new Set([...(r.accounts || []), ...(e.account ? [e.account] : [])])]; // the entry's own value is always offered: a save never drops it by accident
	const lab = (t, el, hint) => h('label', { class: 'mm-lab' }, h('span', { class: 'sub' }, t), el, hint ? h('span', { class: 'sub mm-hint' }, hint) : null);
	const chk = (t, k, hint) => { const c = h('input', { type: 'checkbox', checked: (e[k] ?? DEFAULTS[k]) ? true : null }); return [c, h('label', { class: 'mm-chk' }, c, h('span', null, t), hint ? h('span', { class: 'sub' }, ` · ${hint}`) : null)]; };
	const about = h('textarea', { class: 'field', rows: 2, placeholder: 'One line: what this project is' }); about.value = e.about || '';
	const aliases = h('input', { class: 'field', value: (e.aliases || []).join(', '), placeholder: 'other names you use, comma separated' });
	const acct = h('select', { class: 'field' }, h('option', { value: '' }, 'guess from the folder'), accounts.map((a) => h('option', { value: a, selected: e.account === a ? true : null }, a)));
	const [auto, autoL] = chk('Tasks start by themselves', 'auto', 'off: a task waits for your tap (questions still start)');
	const [merge, mergeL] = chk('Finished work merges into the main branch', 'merge', 'off: it waits for your review');
	const [hide, hideL] = chk('Hidden from the dispatcher', 'hide');
	const shipKind = e.ship === true ? 'yes' : typeof e.ship === 'string' && e.ship ? 'steps' : 'no';
	const ship = h('select', { class: 'field' }, [['no', 'No: stop after merging'], ['yes', 'Yes: merge and deploy once tests pass'], ['steps', 'Yes, with this project’s own steps']].map(([v, t]) => h('option', { value: v, selected: v === shipKind ? true : null }, t)));
	const steps = h('textarea', { class: 'field mono', rows: 5, placeholder: 'The steps a task here follows to merge and deploy' }); steps.value = typeof e.ship === 'string' ? e.ship : '';
	const stepsL = lab('Ship steps', steps); const syncSteps = () => { stepsL.hidden = ship.value !== 'steps'; }; ship.addEventListener('change', syncSteps); syncSteps();
	const instr = h('textarea', { class: 'field', rows: 4, maxlength: '3000', placeholder: 'Added to the task board note for tasks here, and wins where the two differ. For example: leave changes uncommitted for my review' }); instr.value = e.instructions || '';
	const msg = h('div', { class: 'sub jb-msg' });
	let before = e;
	const save = async () => {
		const want = { about: about.value.trim(), aliases: aliases.value.split(',').map((x) => x.trim()).filter(Boolean), account: acct.value, auto: auto.checked, merge: merge.checked, hide: hide.checked,
			ship: ship.value === 'no' ? false : ship.value === 'yes' ? true : steps.value.trim(), instructions: instr.value.trim() };
		const has = { about: before.about || '', aliases: before.aliases || [], account: before.account || '', auto: before.auto ?? DEFAULTS.auto, merge: before.merge ?? DEFAULTS.merge, hide: before.hide ?? DEFAULTS.hide, ship: before.ship ?? false, instructions: before.instructions || '' };
		const change = {}; for (const k of Object.keys(want)) if (JSON.stringify(want[k]) !== JSON.stringify(has[k])) change[k] = want[k];
		if (!Object.keys(change).length) { msg.className = 'sub jb-msg'; msg.textContent = 'Nothing changed.'; return; }
		try { const x = await api('PUT', '/api/memory/project', { key: d.projectKey, change, before }); before = x.entry; msg.className = 'sub jb-msg good'; msg.textContent = 'Saved. The dispatcher uses it from the next thought.'; }
		catch (err) { msg.className = 'sub jb-msg bad'; msg.textContent = err.message; }
	};
	body.replaceChildren(lab('About', about), lab('Aliases', aliases), lab('Profile', acct), autoL, mergeL, lab('Ships', ship), stepsL, lab('Instructions for tasks here', instr), hideL, msg,
		h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: save }, 'Save settings')),
		h('div', { class: 'sub mm-hint' }, `Entry “${r.key}” in `, h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); openViewer(r.file); } }, r.file)));
}
function paintDetail() {
	const d = MM.detail, body = $('mm-body'); if (!d) return;
	$('mm-title').textContent = d.name;
	const out = [];
	out.push(h('div', { class: 'mm-head' }, tagOf(d.account), d.path ? h('code', null, d.path) : h('span', { class: 'sub' }, 'folder unknown'),
		h('span', { class: 'sub' }, `${d.notes.length} note${d.notes.length === 1 ? '' : 's'} · ${d.chats} chat${d.chats === 1 ? '' : 's'}`),
		d.path ? h('button', { class: 'bd-btn', type: 'button', onclick: () => newChat(d, '') }, 'Open chat here') : null));
	if (!d.writable) out.push(h('div', { class: 'mm-note-ro' }, 'Read-only here: this instance may not change this profile’s memory.'));
	out.push(...chatsBlock(d));
	if (d.projectKey) out.push(settingsBlock(d));
	out.push(MM.mtgFor === d && MM.mtgBox ? MM.mtgBox : (MM.mtgFor = d, MM.mtgBox = meetingsBlock(d.project || d.name))); // its meetings: newest 5, then Show all (fetched once per open project)
	const probs = d.health.filter((x) => !x.info), links = d.health.filter((x) => x.kind === 'link');
	if (probs.length) out.push(h('h3', { class: 'bd-sep' }, `Health · ${probs.length}`), ...probs.map((x) => healthRow(d, x)));
	if (links.length) out.push(h('details', { class: 'mm-links' }, h('summary', { class: 'sub' }, `${links.length} link${links.length === 1 ? '' : 's'} to notes not written yet`), links.map((x) => h('div', { class: 'sub' }, `${x.file} → [[${x.link}]]`))));
	const q = MM.nq.trim().toLowerCase();
	const notes = d.notes.filter((n) => !q || `${n.name} ${n.description} ${n.file}`.toLowerCase().includes(q));
	if (!d.notes.length) out.push(h('div', { class: 'bd-empty' }, d.exists ? 'This memory folder has no notes.' : 'No memory yet. Chats here save notes as they learn things, or Ask Claude to go through this project’s past chats.'));
	for (const t of ['feedback', 'project', 'reference', 'user', 'other', '']) {
		const l = notes.filter((n) => n.type === t); if (!l.length) continue;
		out.push(h('h3', { class: 'bd-sep' }, `${TYPE_NAMES[t]} · ${l.length}`), h('div', { class: 'mm-notes' }, l.map((n) => noteRow(d, n))));
	}
	if (d.notes.length && !notes.length) out.push(emptyState('Nothing found.'));
	if (d.loaded.length) out.push(h('h3', { class: 'bd-sep' }, 'A chat here starts with'), h('div', { class: 'mm-loaded' }, d.loaded.map((x) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); openViewer(x.path); } }, x.label, d.index && x.label.startsWith('Memory index') ? ` · ${d.index.lines}/${d.index.cap} lines` : ''))));
	if (d.activity.length) out.push(h('h3', { class: 'bd-sep' }, 'Recent memory use'), h('div', { class: 'mm-act' }, d.activity.map((x) => h('div', null, h('span', { class: 'mm-when' }, ago(x.at)), ` ${x.kind}${x.denied ? ' (refused)' : ''} `, h('span', { class: 'sub' }, x.chat === 'explorer' ? 'this page' : x.chat || ''), ' ', x.files.join(', ')))));
	if (d.dream.length) out.push(h('h3', { class: 'bd-sep' }, 'Nightly tidy'), ...d.dream.map((x, i) => h('details', { class: 'mm-dream', open: i === 0 ? true : null }, h('summary', null, new Date(x.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })), h('div', { class: 'prose' }, md(x.text)))));
	body.replaceChildren(...out);
}

/* ---------- a note ---------- */
async function noteSheet(d, file, { edit = false } = {}) {
	let n; try { n = await api('GET', `/api/memory/note?account=${encodeURIComponent(d.account)}&folder=${encodeURIComponent(d.folder)}&file=${encodeURIComponent(file)}`); } catch (e) { return fail(e); }
	const box = h('div', { class: 'mm-sheet' });
	const view = () => {
		const acts = h('div', { class: 'bd-opts' });
		if (n.writable) acts.append(
			h('button', { class: 'bd-btn pri', type: 'button', onclick: () => editor() }, 'Edit'),
			h('button', { class: 'bd-btn', type: 'button', onclick: () => pickTarget({ account: d.account, folder: d.folder, title: `Move ${n.file} to…`, run: (t) => move(d, n, t) }) }, 'Move to…'),
			h('button', { class: 'bd-btn', type: 'button', onclick: () => remove(d, n) }, 'Delete'));
		if (n.writable && d.sharedEditable) acts.append(h('button', { class: 'bd-btn', type: 'button', onclick: () => promoteSheet(d, n) }, 'Promote to shared notes'));
		acts.append(h('button', { class: 'bd-btn', type: 'button', onclick: () => { closeSheet(); askNote(d, n); } }, 'Ask Claude'), h('button', { class: 'bd-btn', type: 'button', onclick: () => { closeSheet(); openViewer(n.path); } }, 'Open file'));
		box.replaceChildren(h('h2', null, n.name || n.file),
			h('div', { class: 'mm-nhead' }, n.type ? h('span', { class: 'bd-tag' }, n.type) : null, tagOf(d.account), h('span', { class: 'sub' }, `${n.file} · changed ${ago(n.mtime)}`)),
			n.description ? h('p', { class: 'mm-desc' }, n.description) : null,
			n.indexLine ? h('div', { class: 'mm-idx' }, h('span', { class: 'sub' }, 'Index line '), h('code', null, n.indexLine)) : h('div', { class: 'mm-idx sub' }, 'Not in the index (MEMORY.md).'),
			acts, h('div', { class: 'prose mm-body-md' }, md(n.body)));
	};
	const editor = () => {
		const name = h('input', { class: 'field', value: n.name, 'aria-label': 'Name', placeholder: 'name (short-kebab-case)' });
		const desc = h('textarea', { class: 'field', rows: 2, 'aria-label': 'Description', placeholder: 'one-line summary, used to decide relevance' }); desc.value = n.description;
		const type = h('select', { class: 'field', 'aria-label': 'Type' }, ['feedback', 'project', 'reference', 'user'].concat(n.type && !['feedback', 'project', 'reference', 'user'].includes(n.type) ? [n.type] : []).map((t) => h('option', { value: t, selected: t === n.type ? true : null }, t)));
		if (!n.type) type.prepend(h('option', { value: '', selected: true }, '(no type)'));
		const line = h('input', { class: 'field mono', value: n.indexLine || '', 'aria-label': 'Index line', placeholder: `- [Title](${n.file}) — hook` });
		const text = h('textarea', { class: 'field mono mm-text', rows: 14, 'aria-label': 'Text' }); text.value = n.body;
		const msg = h('div', { class: 'sub jb-msg' });
		const save = async () => {
			try {
				const r = await api('PUT', '/api/memory/note', { account: d.account, folder: d.folder, file: n.file, mtime: n.mtime, name: name.value.trim(), description: desc.value.trim(), type: type.value || null, body: text.value, indexLine: line.value.trim() || undefined });
				n = { ...n, name: name.value.trim(), description: desc.value.trim(), type: type.value, body: text.value, indexLine: line.value.trim() || n.indexLine, mtime: r.mtime };
				toast('Saved.'); view(); refresh();
			} catch (e) { msg.className = 'sub jb-msg bad'; msg.textContent = e.message; }
		};
		const lab = (t, el) => h('label', { class: 'mm-lab' }, h('span', { class: 'sub' }, t), el);
		box.replaceChildren(h('h2', null, `Edit ${n.file}`), lab('Name', name), lab('Description', desc), lab('Type', type), lab('Index line (MEMORY.md)', line), lab('Text', text), msg,
			h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: save }, 'Save'), h('button', { class: 'bd-btn', type: 'button', onclick: view }, 'Cancel')));
		setTimeout(() => text.focus({ preventScroll: true }), 50);
	};
	if (edit && n.writable) editor(); else view();
	openSheet(box);
}
// Promote (Ben, 2026-12-01): the note's lines into the shared notes every chat in every profile loads, then the note to the trash
function promoteSheet(d, n) {
	const ta = h('textarea', { class: 'field mono mm-text', rows: 10, 'aria-label': 'Lines to add' });
	ta.value = `### ${n.name || n.file.replace(/\.md$/, '')}\n${n.body.trim()}`;
	const msg = h('div', { class: 'sub jb-msg' });
	const go_ = async () => {
		try {
			const r = await api('POST', '/api/memory/promote', { account: d.account, folder: d.folder, file: n.file, mtime: n.mtime, text: ta.value });
			closeSheet(); refresh(); toast('Added to the shared notes; the note is in the trash.', undoAction(r.undo));
		} catch (e) { msg.className = 'sub jb-msg bad'; msg.textContent = e.message; }
	};
	openSheet(h('div', { class: 'mm-sheet' }, h('h2', null, 'Promote to shared notes'),
		h('p', { class: 'sub' }, 'Every chat in every profile loads the shared notes at its start. These lines go under “From memory” in your part of the file (never inside the nightly tidy’s section), and the note moves to the trash. Undo takes both back.'),
		ta, msg, h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: go_ }, 'Add to shared notes'), h('button', { class: 'bd-btn', type: 'button', onclick: closeSheet }, 'Cancel'))));
	setTimeout(() => ta.focus({ preventScroll: true }), 50);
}
const undoAction = (id) => (id ? { label: 'Undo', run: async () => { try { const r = await api('POST', '/api/memory/undo', { id }); toast(`Restored.${r.note || ''}`); refresh(); } catch (e) { fail(e); } } } : undefined);
async function remove(d, n) {
	try { const r = await api('POST', '/api/memory/delete', { account: d.account, folder: d.folder, file: n.file }); closeSheet(); refresh(); toast(`Deleted ${trunc(n.name || n.file, 40)}.`, undoAction(r.undo)); } catch (e) { fail(e); }
}
async function move(d, n, t) {
	try { await api('POST', '/api/memory/move', { account: d.account, folder: d.folder, file: n.file, toAccount: t.account, toFolder: t.folder }); closeSheet(); refresh(); toast(`Moved to ${t.name}.`); } catch (e) { fail(e); }
}
async function merge(r, t) {
	try {
		const x = await api('POST', '/api/memory/merge', { account: r.account, folder: r.folder, toAccount: t.account, toFolder: t.folder }); closeSheet(); refresh();
		toast(x.skipped.length ? `Moved ${x.moved.length}; ${x.skipped.length} kept (${trunc(x.skipped[0].why, 60)}).` : `Merged ${x.moved.length} note${x.moved.length === 1 ? '' : 's'} into ${t.name}.`); // no Undo: the notes are in their new folder, where Move can take them on
	} catch (e) { fail(e); }
}
// a leftover worktree's real project: the longest listed folder its name starts with (a Windows folder, c--Users-..., in either case: issue #149)
function suggestFor(r) {
	const fold = (f) => (/^[a-z]--/i.test(f) ? f.toLowerCase() : f);
	let best = null; for (const f of MM.data?.folders || []) if (f.account === r.account && fold(r.folder).startsWith(fold(f.folder) + '-') && (!best || f.folder.length > best.folder.length)) best = f;
	return best;
}
// the places a note can go: listed projects, projects with chats and no memory yet, and each profile's Home
function targets(account, folder) {
	const D = MM.data; if (!D) return [];
	const out = [], seen = new Set();
	const add = (t) => { const k = key(t.account, t.folder); if (seen.has(k) || (t.account === account && t.folder === folder) || !writable(t.account) || onMachine(t.account) !== onMachine(account)) return; seen.add(k); out.push(t); }; // notes move within one computer
	for (const f of D.folders) add({ account: f.account, folder: f.folder, name: f.name, notes: f.notes });
	for (const g of D.gaps) add({ account: g.account, folder: g.folder, name: g.name, notes: 0 });
	for (const a of D.accounts) add({ account: a.name, folder: a.home, name: 'Home', notes: 0 });
	return out.sort((x, y) => (x.account === account ? 0 : 1) - (y.account === account ? 0 : 1) || x.name.localeCompare(y.name));
}
function pickTarget({ account, folder, title, suggest = null, run }) {
	const all = targets(account, folder); const list = h('div', { class: 'mm-targets' });
	const paint = (q = '') => {
		const l = all.filter((t) => !q || t.name.toLowerCase().includes(q.toLowerCase()));
		if (suggest) { const i = l.findIndex((t) => t.account === suggest.account && t.folder === suggest.folder); if (i > 0) l.unshift(...l.splice(i, 1)); }
		list.replaceChildren(...l.map((t) => h('button', { type: 'button', class: 'mm-target', onclick: () => run(t) }, h('b', null, t.name), tagOf(t.account),
			suggest && t.folder === suggest.folder && t.account === suggest.account ? h('span', { class: 'bd-tag' }, 'suggested') : null,
			t.account !== account ? h('span', { class: 'mm-warn' }, 'other profile: its chats will see this') : null, h('span', { class: 'jb-st' }, t.notes ? `${t.notes} notes` : 'no notes yet'))));
		if (!l.length) list.append(emptyState('Nothing found.'));
	};
	const f = h('input', { class: 'field', type: 'search', placeholder: 'Filter', 'aria-label': 'Filter', oninput: (e) => paint(e.target.value) });
	paint(); openSheet(h('div', { class: 'mm-sheet' }, h('h2', null, title), f, list));
	setTimeout(() => f.focus({ preventScroll: true }), 50);
}

/* ---------- Ask Claude: a new chat with a draft in the message box (not sent) ---------- */
async function newChat(d, text) {
	const mid = onMachine(d.account), tries = [d.path, mid ? null : MM.data?.home].filter(Boolean); // a machine's folder: a chat on that machine
	for (const cwd of tries) {
		try {
			const r = await api('POST', '/api/sessions', mid ? { cwd, machine: mid } : { cwd, account: d.account });
			closeSheet(); await loadSessions(); go(`#/s/${r.id}`);
			if (text) setTimeout(() => { $input.value = text; $input.dispatchEvent(new Event('input')); saveDraft(); $input.focus(); }, 300);
			return;
		} catch (e) { if (cwd === tries.at(-1)) return fail(e); } // a subfolder build cannot start a chat in: Home, with the memory folder named in the draft
	}
	fail(new Error('This project’s folder is unknown.'));
}
const askProject = (d, why = '') => newChat(d, why === 'shorten'
	? `The memory index ${d.dir}/MEMORY.md is ${d.index?.lines} lines and Claude Code reads only the first 200. Shorten it: one line per note, merge notes that say the same thing, drop what is stale. Show me what you would change before changing it.`
	: `Review the memory notes in ${d.dir} (the ${d.name} project's memory, ${d.account} profile): merge duplicates, drop notes that are stale or that the repo already records, keep MEMORY.md under 200 lines and in step with the notes, fix broken [[links]]. Show me what you would change before changing anything.`);
const askNote = (d, n) => newChat(d, `Look at the memory note ${n.path}: is it still true and useful? Suggest an improvement, a merge with another note, or deleting it, and wait for my answer before changing it.`);

$('open-mem').addEventListener('click', () => (MM.on ? memBack() : go('#/projects')));
return { showMem, memBack, memOn: () => MM.on };
}
