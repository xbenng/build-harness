// The Meetings page (#/meetings; 2026-11-30, part C of the meeting-minutes feature; server: lib/meeting-records.mjs, routes/meetings.mjs;
// notes in docs/features/meeting.md). Replaces the chat pane like the Projects explorer:
//   #/meetings                 the list: search (server `q`), folder drop-down filter, rows, select mode (Move several at once)
//   #/meetings?project=<name>  the same, filtered to a project (the project page's "Show all")
//   #/meetings/<mid>           one meeting: title, date, project, Rename, Move, Open chat, Minutes | Transcript tabs, Copy, Open file,
//                              and "Write minutes" when it has none; New chat; the chats started from it
//   #/meetings/live/<session>  a meeting with no chat yet, live (js/meeting-live.js, loaded when first opened); the top bar's New meeting (or N) starts one
// Also hands back meetingsBlock(project) for the Projects explorer's project page (newest 5 + Show all).
// Nothing happens at load: initMeetings() builds nothing and fetches nothing; the page builds and loads when it is first shown, and
// refetches when the tab regains focus (no polling).
import { emptyState, h, $, api, toast, fail, trunc, tabName } from '/js/core.js';
import { folderColor } from '/js/marks.js';
import { meetingAudio } from '/js/meeting-audio.js';
import { initMeetingSpeakers } from '/js/meeting-speakers.js';
import { minutesView, lineAt, transcriptRows, transcriptText, copyText, fmtLen } from '/js/meeting-view.js';
import { icon } from '/js/icons.js';
import { tabKeys } from '/js/tabkeys.js';
export function initMeetings(ctx) {
const { S, $app, go, openSheet, closeSheet, keyList, syncViewSel, loadSessions, openViewer, focusBox, syncTabTitle = () => {} } = ctx;
const A = meetingAudio({ openSheet, closeSheet, keyList });
const MT = { on: false, built: false, list: null, projects: {}, project: '', q: '', mid: null, detail: null, tab: 'minutes', selecting: false, sel: new Set(), last: null, busy: false, again: false, seq: 0, popen: false, writing: false, live: '', autoWrite: null };

// the live view of a meeting with no chat: its module loads when the first one opens (nothing at page boot)
let LVp = null;
const LV = () => (LVp ||= import('/js/meeting-live.js').then((m) => m.initMeetingLive({ S, go, openSheet, closeSheet, openViewer, focusBox, loadSessions, moveSheet, projTag, ended })).catch((e) => { LVp = null; toast('Could not open the live meeting view: ' + (e.message || e)); throw e; })); // a failed load tries again next time
/* A live meeting parked while Ben is elsewhere keeps the microphone on: so a red "Listening" pill on every page (it opens the live view) and a dot on the Meetings button
   say so. js/meeting-live.js announces with a 'mtglive' event; this listener is the only thing the page boot carries. */
addEventListener('mtglive', (e) => {
	const live = e.detail?.live || [], first = live[0];
	let pill = $('livepill');
	if (first && !pill) {
		document.head.append(h('style', null, '#livepill { position: fixed; z-index: 60; top: calc(env(safe-area-inset-top, 0px) + 6px); left: 50%; transform: translateX(-50%); max-width: 80vw; display: flex; align-items: center; gap: 7px; padding: 5px 12px; border-radius: 999px; border: 1px solid #e5484d; background: color-mix(in srgb, #e5484d 18%, var(--bg)); color: var(--fg); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.3); } #livepill .dot { width: 9px; height: 9px; border-radius: 50%; background: #e5484d; animation: livepulse 1.2s infinite; flex: none; } #livepill span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } @keyframes livepulse { 50% { opacity: .3; } } #open-mtg.rec::after { content: ""; position: absolute; top: 3px; right: 3px; width: 8px; height: 8px; border-radius: 50%; background: #e5484d; } #open-mtg { position: relative; }'));
		pill = h('button', { id: 'livepill', type: 'button', hidden: true }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', null)); document.body.append(pill);
		pill.addEventListener('click', () => { if (pill.dataset.id) go(`#/meetings/live/${pill.dataset.id}`); });
	}
	if (!pill) return;
	pill.hidden = !first; $('open-mtg').classList.toggle('rec', Boolean(first));
	if (first) { pill.dataset.id = first.id; pill.lastElementChild.textContent = `Listening: ${trunc(first.title, 40)}${live.length > 1 ? ` +${live.length - 1}` : ''}`; pill.title = 'The microphone is on for this meeting: open it'; }
});

async function startMeeting() {
	if (MT.starting) return; MT.starting = true;
	try { const r = await api('POST', '/api/meetings', MT.project ? { project: MT.project } : {}); go(`#/meetings/live/${r.session}`); } catch (e) { fail(e); } finally { MT.starting = false; }
}
// a new chat for a meeting: a live host becomes that chat, any other meeting gets a new chat linked to it (composer focused, nothing sent)
async function chatFor(m) { if (chatFor.busy) return; chatFor.busy = true; try { const r = await api('POST', `/api/meetings/${m.mid}/chat`); go(`#/s/${r.session}`); loadSessions(); setTimeout(focusBox, 300); } catch (e) { fail(e); } finally { chatFor.busy = false; } }
const chatTarget = (m) => (m.host ? m.chats?.at(-1)?.id : m.session) || null; // "Open chat": the chat it was recorded in; for a host (no chat of its own) the newest chat made from it
// a host meeting ended in the live view: its detail page, with the minutes being written (polled until they are there)
function ended(mid, writing) {
	MT.autoWrite = writing ? mid : null; go(`#/meetings/${mid}`);
	if (!writing) return;
	let n = 0; clearInterval(ended.t);
	ended.t = setInterval(() => { if (!MT.autoWrite || ++n > 60) { clearInterval(ended.t); MT.autoWrite = null; if (MT.on && MT.mid === mid) paintDetail(); return; } if (MT.on && MT.mid === mid) loadDetail({ quiet: true }); }, 3000);
}
const when = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const spkN = (m) => (Array.isArray(m.speakers) ? m.speakers.length : Number(m.speakers) || 0);
function projTag(p) { const c = folderColor(p); return h('span', { class: 'bd-tag mtg-proj', style: c ? `--fc:${c}` : null, title: 'Folder' }, p || 'unfiled'); }

/* ---------- one row (the page's list and the project page's section) ---------- */
function rowEl(m, { open, menu, selecting = false, compact = false } = {}) {
	const bits = [m.durationMs != null ? fmtLen(m.durationMs) : null, spkN(m) ? plural(spkN(m), 'speaker') : null, m.openActions ? plural(m.openActions, 'open action') : null].filter(Boolean);
	const el = h('div', { class: 'mtg-row' + (MT.sel.has(m.mid) ? ' sel' : ''), tabindex: 0, role: 'button', 'data-mid': m.mid },
		selecting ? h('span', { class: 'mtg-chk', 'aria-hidden': 'true' }, MT.sel.has(m.mid) ? '✓' : '') : null,
		h('div', { class: 'mtg-main' },
			h('div', { class: 'mtg-l1' }, m.live ? h('span', { class: 'mtg-live', title: 'Live now' }) : null, h('b', { class: 'mtg-title' }, m.title || 'Meeting'), h('span', { class: 'mtg-when' }, when(m.start))),
			h('div', { class: 'mtg-l2' }, compact ? null : projTag(m.project), ...bits.map((b, i) => h('span', { class: 'mtg-bit' + (b.includes('open action') ? ' act' : '') }, b)))));
	el.addEventListener('click', () => (m.host && m.live ? go(`#/meetings/live/${m.session}`) : open(m)));
	el.addEventListener('keydown', (e) => { if (e.target === el && (e.key === 'Enter' || (e.key === ' ' && selecting))) { e.preventDefault(); if (m.host && m.live && !selecting) go(`#/meetings/live/${m.session}`); else open(m); } });
	if (menu) {
		el.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(m); });
		let t = 0, x0 = 0, y0 = 0;
		el.addEventListener('touchstart', (e) => { const p = e.touches[0]; x0 = p.clientX; y0 = p.clientY; clearTimeout(t); t = setTimeout(() => { el._held = Date.now(); menu(m); }, 520); }, { passive: true });
		el.addEventListener('touchmove', (e) => { const p = e.touches[0]; if (Math.abs(p.clientX - x0) + Math.abs(p.clientY - y0) > 10) clearTimeout(t); }, { passive: true });
		for (const ev of ['touchend', 'touchcancel']) el.addEventListener(ev, () => clearTimeout(t));
		el.addEventListener('click', (e) => { if (el._held && Date.now() - el._held < 800) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
	}
	return el;
}

/* ---------- actions ---------- */
function renameSheet(m) {
	const f = h('input', { class: 'field', type: 'text', value: m.title, 'aria-label': 'Meeting name' });
	const save = async () => {
		const t = f.value.trim(); if (!t || t === m.title) return closeSheet();
		try { const r = await api('POST', `/api/meetings/${m.mid}`, { title: t }); closeSheet(); applyRecord(r.record); toast('Renamed.'); } catch (e) { fail(e); }
	};
	f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
	openSheet(h('div', { class: 'setsheet' }, h('h2', null, 'Rename meeting'), h('div', { class: 'namerow' }, f, h('button', { class: 'btn sm', type: 'button', onclick: save }, 'Save'))));
	requestAnimationFrame(() => { f.focus(); f.select(); });
}
// a record changed on the server: keep what the page shows in step, without another fetch
function applyRecord(rec) {
	if (!rec) return;
	const l = MT.list?.find((x) => x.mid === rec.mid); if (l) Object.assign(l, { title: rec.title, project: rec.project });
	if (MT.detail?.mid === rec.mid) { Object.assign(MT.detail, { title: rec.title, project: rec.project, paths: rec.paths || MT.detail.paths }); paintDetail(); }
	if (MT.on && !MT.mid) paintList();
	if (MT.on) loadList({ quiet: true }); // folder counts
}
/* Move: the folder picker the chat Move uses (workspace projects, a New-name row), but a meeting's project is only a name: nothing is made in the workspace. */
async function moveSheet(ms) {
	let projects = []; try { projects = (await api('GET', '/api/projects')).projects || []; } catch (e) { return fail(e); }
	const names = [...new Set(['unfiled', ...Object.keys(MT.projects), ...projects.map((p) => p.name).filter((n) => n && n !== 'Home' && n !== 'Scratch')])];
	const now = new Set(ms.map((m) => m.project));
	const ANY = { name: 'New name', desc: 'type a project name', pin: true, raw: true, anyFolder: true, typed: (t) => (t ? `file under “${t}” (nothing is created in the workspace)` : 'type a project name') };
	const items = [ANY, ...names.map((n) => ({ name: n, desc: now.size === 1 && now.has(n) ? 'where it is now' : (MT.projects[n] ? plural(MT.projects[n], 'meeting') : ''), value: n }))];
	keyList({ title: ms.length > 1 ? `Move ${ms.length} meetings to…` : 'Move meeting to…', items, sel: 1, filter: true, placeholder: 'A project or a new name', fuzzy: true, hintExtra: 'or type a new name',
		onPick: async (p, typed) => {
			if (p.inert) return;
			const project = p.anyFolder ? (typed || '').trim() : p.value;
			if (!project) return toast('Type a name for the project.');
			closeSheet();
			const prev = [], bad = []; let first = '';
			for (const m of ms) {
				if (m.project === project) continue;
				try { const r = await api('POST', murl(m), { project }); prev.push({ m, project: r.previous?.project ?? m.project }); if (r.record) applyRecord(r.record); m.onMoved?.(); }
				catch (e) { bad.push(m.mid); first ||= e.message; }
			}
			if (!prev.length && !bad.length) return toast('Already there.');
			MT.sel = new Set(bad); if (!bad.length) MT.selecting = false; if (MT.on) paintList(); // the ones that failed stay ticked
			const undo = { label: 'Undo', ms: 9000, run: async () => {
				const stuck = []; let n = 0;
				for (const p of prev) { try { const r = await api('POST', murl(p.m), { project: p.project }); if (r.record) applyRecord(r.record); p.m.onMoved?.(); n++; } catch { stuck.push(p.m.mid); } }
				toast(stuck.length ? `Moved back ${n} of ${prev.length}; ${stuck.length} failed.` : 'Moved back.');
			} };
			if (bad.length) toast(prev.length ? `Moved ${prev.length} of ${ms.length}; ${bad.length} failed: ${first}` : `Could not move: ${first}`, prev.length ? undo : null);
			else toast(`Moved ${prev.length > 1 ? `${prev.length} meetings` : 'the meeting'} to ${project}.`, undo);
		} });
}
const murl = (m) => (m.host ? `/api/meetings/host/${m.session}` : `/api/meetings/${m.mid}`); // a host's meeting before its first line has no record yet
function rowMenu(m) {
	const items = [{ name: 'Open', run: () => go(`#/meetings/${m.mid}`) }, { name: 'Rename', run: () => renameSheet(m) }, { name: 'Move', run: () => moveSheet([m]) }, ...(chatTarget(m) ? [{ name: 'Open chat', desc: m.host ? 'The newest chat started from it' : 'The chat this was recorded in', run: () => go(`#/s/${chatTarget(m)}`) }] : []), { name: 'New chat', desc: 'A chat that knows this meeting', run: () => chatFor(m) }];
	keyList({ title: trunc(m.title || 'Meeting', 60), items, onPick: (it) => { closeSheet(); it.run(); }, cls: 'rowmenu' });
}

/* ---------- speakers (js/meeting-speakers.js): one edit, repaint from the answer, Undo ---------- */
const SP = initMeetingSpeakers({ openSheet, closeSheet, keyList, act: speakerAct });
function applyDetail(r) {
	if (!r || MT.mid !== r.mid || !MT.on) return;
	const { undo, changed, merged, emptied, ...d } = r; const keep = $('mt-body').scrollTop; MT.detail = d; paintDetail(); $('mt-body').scrollTop = keep;
}
async function speakerAct(body, msg) {
	const mid = MT.detail?.mid; if (!mid) return;
	try {
		const r = await api('POST', `/api/meetings/${mid}/speakers`, body); applyDetail(r);
		toast(msg(r) + (r.emptied ? ` ${r.emptied.name} has no lines left${r.emptied.profile ? '; the voice profile from this meeting was removed' : ''}.` : ''), r.undo ? { label: 'Undo', ms: 9000, run: async () => { try { applyDetail(await api('POST', `/api/meetings/${mid}/speakers`, { action: 'undo', token: r.undo })); toast('Undone.'); } catch (e) { fail(e); } } } : null);
		return r; // meeting-speakers.js reads `similar` / `split` from it
	} catch (e) { fail(e); }
}

/* ---------- the page ---------- */
function build() {
	if (MT.built) return; MT.built = true;
	$('mtgview').append(
		h('header', { id: 'mt-top', class: 'bd-top mm-top mtg-top' },
			h('button', { id: 'mt-menu', class: 'icon', type: 'button', 'aria-label': 'Chats', onclick: () => { $app.classList.add('drawer-open'); loadSessions(); } }, icon('menu')),
			h('button', { id: 'mt-back', class: 'icon', type: 'button', 'aria-label': 'All meetings', title: 'All meetings', hidden: true, onclick: () => go(MT.project ? `#/meetings?project=${encodeURIComponent(MT.project)}` : '#/meetings') }, '‹'),
			h('b', { id: 'mt-title', class: 'bd-title' }, 'Meetings'),
			h('input', { id: 'mt-q', class: 'field mm-filter mtg-q', type: 'search', placeholder: 'Search meetings', 'aria-label': 'Search meetings', autocomplete: 'off', spellcheck: 'false',
				oninput: () => { clearTimeout(build.t); build.t = setTimeout(() => { MT.q = $('mt-q').value.trim(); loadList(); }, 250); },
				onkeydown: (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); $('mt-body').querySelector('.mtg-row')?.focus(); } else if (e.key === 'Enter') { clearTimeout(build.t); MT.q = e.target.value.trim(); loadList(); } else if (e.key === 'Escape') { if (e.target.value) { e.target.value = ''; MT.q = ''; loadList(); } else back(); } } }),
			h('button', { id: 'mt-proj', class: 'sqicon projbtn', type: 'button', 'aria-controls': 'mt-chips', 'aria-expanded': 'false', title: 'Filter by folder', onclick: () => { MT.popen = !MT.popen; paintChips(); } },
				h('span', { class: 'mtg-ic', html: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>' }), h('span', { class: 'projname' })),
			h('button', { id: 'mt-gloss', class: 'bd-btn', type: 'button', hidden: true, title: 'Words this project spells in its own way', onclick: () => MT.project && glossarySheet(MT.project) }, 'Glossary'),
			h('button', { id: 'mt-new', class: 'bd-btn pri', type: 'button', title: 'Start a meeting now, with no chat (N)', onclick: startMeeting }, 'New meeting'),
				h('button', { id: 'mt-select', class: 'bd-btn', type: 'button', onclick: () => { MT.selecting = !MT.selecting; MT.sel.clear(); paintList(); } }, 'Select'),
			h('button', { id: 'mt-move', class: 'bd-btn pri', type: 'button', hidden: true, onclick: () => moveSheet(MT.list.filter((m) => MT.sel.has(m.mid))) }, 'Move…'),
			h('button', { id: 'mt-close', class: 'icon', type: 'button', 'aria-label': 'Back to the chat', title: 'Back to the chat', onclick: back }, icon('close'))),
		h('div', { id: 'mt-chips', class: 'chips mtg-chips', hidden: true }),
		h('div', { id: 'mt-body', class: 'jb-list mm-body mtg-body' }));
	document.addEventListener('keydown', (e) => { const t = e.target; if (MT.on && (!t.closest || $('mtgview').contains(t) || !t.closest('#sheet, #viewer, #drawer, input, textarea, select, [contenteditable]'))) listKeys(e); }); // anywhere on the page but a sheet, the viewer, the sidebar or another text box: the focus is lost when a button it was on is redrawn
	document.addEventListener('visibilitychange', () => { if (MT.on && !document.hidden) { loadList({ quiet: true }); if (MT.mid) loadDetail({ quiet: true }); } });
}
function back() {
	if (MT.live) return go('#/meetings');
	if (MT.mid) return go(MT.project ? `#/meetings?project=${encodeURIComponent(MT.project)}` : '#/meetings');
	go(MT.last ? `#/s/${MT.last}` : '#/');
}
function listKeys(e) {
	if (MT.live) return;
	if (e.defaultPrevented || e.isComposing || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') { if (e.key === 'Escape' && e.target.id !== 'mt-q' && MT.mid) { e.preventDefault(); back(); } return; }
	if ($('sheet') && !$('sheet').hidden) return;
	if (e.key === 'Escape') { e.preventDefault(); if (MT.popen) { MT.popen = false; paintChips(); } else if (MT.selecting && !MT.mid) { MT.selecting = false; MT.sel.clear(); paintList(); } else back(); return; }
	if (MT.mid) return;
	if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey && !MT.selecting) { e.preventDefault(); startMeeting(); return; }
	const rows = [...$('mt-body').querySelectorAll('.mtg-row')], i = rows.indexOf(document.activeElement);
	if (e.key === 'ArrowDown') { e.preventDefault(); (rows[i + 1] || rows[0])?.focus(); rows[i + 1]?.scrollIntoView({ block: 'nearest' }); }
	else if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) $('mt-q').focus(); else { rows[i - 1].focus(); rows[i - 1].scrollIntoView({ block: 'nearest' }); } }
	else if (e.key === 'ContextMenu' && i >= 0) { e.preventDefault(); rowMenu(MT.list.find((m) => m.mid === rows[i].dataset.mid)); }
}
function showMtg(on, mid = null, project = '', live = '') {
	const was = MT.on; MT.on = on;
	if (!on) { S.mtgTitle = ''; if (was) { MT.live = ''; LVp?.then((l) => l.hide(), () => {}); $('mt-top').style.display = ''; $('mt-body').hidden = false; A.stop(); $('mtgview').hidden = true; $app.classList.remove('mtging'); $('open-mtg').classList.remove('on'); syncViewSel(); clearInterval(MT.tick); } return; }
	build();
	// a live meeting with no chat: the page's own header and list give way to the live view's (js/meeting-live.js)
	const wasLive = MT.live; MT.live = live; mtgTab(); $('mt-top').style.display = live ? 'none' : ''; $('mt-body').hidden = Boolean(live); $('mt-chips').hidden = true;
	if (live) { clearInterval(MT.tick); MT.mid = null; $('mtgview').hidden = false; $app.classList.add('mtging'); $app.classList.remove('drawer-open'); $('open-mtg').classList.add('on'); syncViewSel(); if (!was) MT.last = S.current || MT.last; LV().then((l) => { if (MT.live === live) l.show(live); }, () => go('#/meetings')); return; }
	if (wasLive) LVp?.then((l) => l.hide(), () => {});
	const changed = !was || mid !== MT.mid || project !== MT.project || Boolean(wasLive);
	MT.mid = mid; MT.project = project || ''; mtgTab();
	$('mtgview').hidden = false; $app.classList.add('mtging'); $app.classList.remove('drawer-open'); $('open-mtg').classList.add('on'); syncViewSel();
	if (!was) MT.last = S.current || MT.last;
	$('mt-back').hidden = !mid; $('mt-title').textContent = mid ? (MT.detail?.mid === mid ? trunc(MT.detail.title, 40) : 'Meeting') : 'Meetings';
	for (const id of ['mt-q', 'mt-proj', 'mt-select', 'mt-new']) $(id).hidden = Boolean(mid);
	$('mt-gloss').hidden = Boolean(mid) || !MT.project;
	if (mid) { $('mt-move').hidden = true; MT.popen = false; paintChips(); }
	if (!changed) return;
	if (mid) { if (mid !== (MT.detail?.mid)) MT.tab = 'minutes'; if (MT.detail?.mid !== mid) { MT.detail = null; $('mt-body').replaceChildren(h('div', { class: 'bd-empty' }, 'Loading…')); } else paintDetail(); loadDetail(); clearInterval(MT.tick); MT.tick = setInterval(() => MT.mv?.tick(), 15000); }
	else {
		clearInterval(MT.tick);
		if (MT.listProject !== MT.project) { MT.list = null; $('mt-body').replaceChildren(h('div', { class: 'bd-empty' }, 'Loading…')); } // the old folder's rows must not sit under the new header
		else if (!was || MT.list) { paintChips(); paintList(); }
		loadList(); $('mt-body').scrollTop = 0;
	}
}
const mtgOn = () => MT.on;
// the tab / window title (app.js syncTabTitle reads S.mtgTitle; empty = "Meetings · Build"): a meeting's name once it has loaded,
// the folder a list is filtered to
function mtgTab() {
	const name = MT.mid && MT.detail?.mid === MT.mid ? tabName(MT.detail.title, 60) : '';
	S.mtgTitle = !MT.on ? '' : MT.live ? 'Live meeting \u00b7 Build' : MT.mid ? (name ? `${name} \u00b7 Meeting` : 'Meeting \u00b7 Build') : MT.project ? `Meetings \u00b7 ${MT.project}` : '';
	syncTabTitle();
}
// app.js's route(): #/meetings, #/meetings?project=<name> or #/meetings/<mid> shows this page (the other pages are hidden through `hide`); anything else hides it. True when it is ours.
function routeMtg(hash, hide) {
	const m = /^#\/meetings(?:\/([0-9a-f]{8}))?(?:\?project=([^&]*))?$/.exec(hash), lv = /^#\/meetings\/live\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(hash);
	if (!m && !lv) { showMtg(false); return false; }
	for (const f of hide) f(false);
	let pj = ''; try { pj = decodeURIComponent(m?.[2] || ''); } catch {}
	showMtg(true, m?.[1] || null, pj, lv?.[1] || ''); return true;
}

// one request at a time: a change while one is in flight runs once more when it ends
async function loadList({ quiet = false } = {}) {
	if (MT.busy) { MT.again = true; return; }
	MT.busy = true;
	try {
		const p = new URLSearchParams({ limit: '300' }); if (MT.project) p.set('project', MT.project); if (MT.q) p.set('q', MT.q);
		const d = await api('GET', `/api/meetings?${p}`);
		MT.list = d.meetings; MT.listProject = p.get('project') || ''; MT.projects = d.projects || {};
	} catch (e) { if (!quiet || !MT.list) { MT.list = null; if (MT.on && !MT.mid) $('mt-body').replaceChildren(h('div', { class: 'bd-empty' }, e.message)); } } // a failed search must not leave the old list under the new words
	finally { MT.busy = false; }
	if (MT.again) { MT.again = false; return loadList({ quiet }); }
	if (MT.on && !MT.mid) { paintChips(); paintList(); }
}
function paintChips() {
	const box = $('mt-chips'), pb = $('mt-proj'), names = Object.keys(MT.projects).sort((a, b) => (a === 'unfiled') - (b === 'unfiled') || a.localeCompare(b));
	if (MT.project && !names.includes(MT.project)) names.push(MT.project);
	const chip = (label, v, n) => { const c = folderColor(v); return h('button', { class: 'chip-f' + (v ? ' pchip' : '') + (MT.project === v ? ' on' : ''), type: 'button', style: v && c ? `--fc:${c}` : null, onclick: () => { MT.popen = false; go(v ? `#/meetings?project=${encodeURIComponent(v)}` : '#/meetings'); } }, n != null ? `${label} ${n}` : label); };
	box.replaceChildren(chip('All', ''), ...names.map((n) => chip(n, n, MT.projects[n] ?? 0)));
	box.hidden = !MT.popen || Boolean(MT.mid);
	pb.classList.toggle('open', MT.popen); pb.classList.toggle('on', Boolean(MT.project)); pb.setAttribute('aria-expanded', String(MT.popen));
	pb.lastElementChild.textContent = MT.project;
}
function paintList() {
	const body = $('mt-body'); if (MT.mid) return;
	$('mt-select').textContent = MT.selecting ? 'Done' : 'Select'; $('mt-select').classList.toggle('on', MT.selecting);
	$('mt-move').hidden = !MT.selecting || !MT.sel.size; $('mt-move').textContent = `Move ${MT.sel.size}…`;
	if (!MT.list) { if (!body.firstChild) body.replaceChildren(h('div', { class: 'bd-empty' }, 'Loading…')); return; }
	const fi = [...body.querySelectorAll('.mtg-row')].indexOf(document.activeElement);
	const open = (m) => { if (MT.selecting) { MT.sel.has(m.mid) ? MT.sel.delete(m.mid) : MT.sel.add(m.mid); paintList(); return; } go(`#/meetings/${m.mid}`); };
	const out = [];
	out.push(h('div', { class: 'bd-sep' }, `${MT.project ? MT.project : 'All meetings'} · ${MT.list.length}`, h('span', null, MT.q ? `matching “${trunc(MT.q, 30)}”` : 'newest first')));
	if (!MT.list.length) out.push((MT.q ? emptyState('Nothing found.') : MT.project ? emptyState('No meetings in this folder.', 'Tap New meeting, or start one from a chat’s header.') : emptyState('No meetings yet.', 'Tap New meeting, or start one from a chat’s header.')));
	else out.push(h('div', { class: 'mtg-list' }, MT.list.map((m) => rowEl(m, { open, menu: rowMenu, selecting: MT.selecting }))));
	body.replaceChildren(...out);
	if (fi >= 0) (body.querySelectorAll('.mtg-row')[Math.min(fi, MT.list.length - 1)])?.focus({ preventScroll: true });
}

/* ---------- one meeting ---------- */
async function loadDetail({ quiet = false } = {}) {
	const mid = MT.mid, seq = ++MT.seq; if (!mid) return;
	let d; try { d = await api('GET', `/api/meetings/${mid}`); } catch (e) { if (seq === MT.seq && !MT.detail) $('mt-body').replaceChildren(h('div', { class: 'bd-empty' }, e.message)); return; }
	if (seq !== MT.seq || mid !== MT.mid) return;
	const sig = (x) => x && JSON.stringify([x.title, x.project, x.live, x.minutes, x.minutesAt, x.chats?.map((c) => c.id + c.title).join(), x.transcript?.length, x.transcript?.at(-1)?.text, x.paths, x.people, x.transcript?.map((l) => l.who).join(), x.audioLines, x.retranscribe, x.transcript?.reduce((n, l) => n + l.text.length, 0)]);
	if (quiet && MT.detail?.mid === d.mid && sig(MT.detail) === sig(d)) return; // nothing changed: no repaint (scroll, the flash and a running write stay)
	const keep = $('mt-body').scrollTop; MT.detail = d;
	if (MT.on) { paintDetail(); if (quiet) $('mt-body').scrollTop = keep; }
}
const shotN = (d) => (d.transcript || []).filter((l) => l.img).length;
function paintDetail() {
	const d = MT.detail, body = $('mt-body'); if (!d || MT.mid !== d.mid) return;
	if (A.playing() && A.playing() !== d.mid) A.stop();
	$('mt-title').textContent = trunc(d.title, 40); mtgTab();
	const keepTab = MT.tab;
	const mv = minutesView({ onTime: (t) => { setTab('transcript'); const el = lineAt([...tr.querySelectorAll('.ln')], t); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } } });
	MT.mv = mv; mv.set({ md: d.minutes || '', at: d.minutesAt || 0, busy: false });
	const tr = h('div', { class: 'mtg-tr' }, d.transcript?.length ? transcriptRows(d.transcript, { playButton: (l) => A.lineButton(d, l), shotUrl: (l) => `/api/meetings/${d.mid}/shots/${encodeURIComponent(l.img)}`, onShot: (l) => d.paths?.folder && openViewer(`${d.paths.folder}/shots/${l.img}`) }) : h('div', { class: 'bd-empty' }, 'Nothing was said yet.'));
	SP.decorate(tr, d, { onSpeaker: (p) => SP.speakerSheet(d, p), onLine: (l) => SP.lineSheet(d, l, { playFrom: l.audio ? () => A.playFrom(d, l) : null }) });
	const writing = MT.writing === d.mid || (MT.autoWrite === d.mid && !d.minutes); // the keeper is writing them after End (a host's meeting has no chat to say so)
	const writeMsg = h('div', { class: 'sub mtg-msg', role: 'status' }, writing ? 'This can take a minute.' : MT.writeErr?.mid === d.mid ? MT.writeErr.text : '');
	const write = h('button', { class: 'bd-btn pri', type: 'button', hidden: Boolean(d.minutes), disabled: writing, onclick: async () => {
		if (MT.writing) return; MT.writing = d.mid; MT.writeErr = null; paintDetail();
		try { await api('POST', `/api/meetings/${d.mid}/minutes`, {}); MT.writing = null; await loadDetail(); }
		catch (e) { MT.writing = null; MT.writeErr = { mid: d.mid, text: /not available/i.test(e.message) ? 'Writing minutes is not available on this server yet.' : `Could not write the minutes: ${e.message}` }; if (MT.on && MT.mid === d.mid) paintDetail(); }
	} }, writing ? 'Writing minutes…' : 'Write minutes');
	const tabBtn = (id, label) => h('button', { class: 'mtab', type: 'button', role: 'tab', 'data-tab': id, 'aria-selected': String(MT.tab === id), tabindex: MT.tab === id ? '0' : '-1', onclick: () => setTab(id) }, label);
	const tabs = h('div', { class: 'mtg-tabs', role: 'tablist' }, tabBtn('minutes', 'Minutes'), tabBtn('transcript', 'Transcript'), h('span', { class: 'mt-sp' }),
		h('button', { class: 'bd-btn', type: 'button', onclick: async (e) => { const b = e.currentTarget; const t = MT.tab === 'minutes' ? mv.md : transcriptText(d); if (MT.tab === 'minutes' && !t) return toast('There are no minutes to copy.'); b.textContent = (await copyText(t)) ? 'Copied' : 'Failed'; setTimeout(() => (b.textContent = 'Copy'), 1500); } }, 'Copy'),
		h('button', { class: 'bd-btn', type: 'button', onclick: () => { const p = MT.tab === 'minutes' ? d.paths?.minutes : d.paths?.transcript; if (MT.tab === 'minutes' && !d.minutes) return toast('There are no minutes yet.'); if (p) openViewer(p); } }, 'Open file'));
	tabKeys(tabs, '.mtab');
	const mpane = h('div', { class: 'mtg-pane', 'data-pane': 'minutes' }, mv.el, write, writeMsg);
	const tpane = h('div', { class: 'mtg-pane', 'data-pane': 'transcript' }, A.bar(d, { reload: (o) => loadDetail(o), current: () => (MT.on && MT.mid === d.mid ? MT.detail : null) }), tr);
	function setTab(t) { MT.tab = t; for (const b of tabs.querySelectorAll('.mtab')) { b.setAttribute('aria-selected', String(b.dataset.tab === t)); b.tabIndex = b.dataset.tab === t ? 0 : -1; } mpane.hidden = t !== 'minutes'; tpane.hidden = t !== 'transcript'; if (t === 'minutes') mv.tick(); }
	body.replaceChildren(
		h('div', { class: 'mtg-head' }, h('h2', { class: 'mtg-h2' }, d.title, d.live ? h('span', { class: 'mtg-live', title: 'Live now' }) : null),
			h('div', { class: 'mtg-meta' }, h('span', null, when(d.start)), projTag(d.project), d.durationMs != null ? h('span', null, fmtLen(d.durationMs)) : null, spkN(d) ? h('span', null, plural(spkN(d), 'speaker')) : null, shotN(d) ? h('span', null, `Screenshots · ${shotN(d)}`) : null),
			h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn', type: 'button', onclick: () => renameSheet(d) }, 'Rename'), h('button', { class: 'bd-btn', type: 'button', onclick: () => moveSheet([d]) }, 'Move'), chatTarget(d) ? h('button', { class: 'bd-btn', type: 'button', onclick: () => go(`#/s/${chatTarget(d)}`) }, 'Open chat') : null, h('button', { id: 'mt-newchat', class: 'bd-btn', type: 'button', title: 'A chat that knows this meeting: its minutes and transcript', onclick: () => chatFor(d) }, 'New chat')),
				d.chats?.length ? h('div', { class: 'mtg-meta mtg-chats' }, h('span', null, 'Chats:'), d.chats.map((c) => h('a', { class: 'mtg-chat', href: `/#/s/${c.id}`, 'data-chat': c.id, onclick: (e) => { if (e.button || e.ctrlKey || e.metaKey) return; e.preventDefault(); go(`#/s/${c.id}`); } }, trunc(c.title, 40)))) : null,
			SP.speakerList(d, (p) => SP.speakerSheet(d, p))),
		tabs, mpane, tpane);
	setTab(keepTab); A.sync();
}

/* ---------- the spelling glossary (Ben, 2026-12-01; server: lib/meeting-glossary.mjs, routes/meetings-glossary.mjs) ---------- */
// A sheet with the project's editable file (terms one per line, optional " — note", "## Learned" for what corrections taught), Save, and read-only
// lists of the terms read from the project's notes and of the people's names. Save sends the signature the GET gave: a file changed since (a chat
// learned a word) answers 409, and the sheet says so and reloads.
async function glossarySheet(project) {
	let d; try { d = await api('GET', `/api/meetings/glossary/${encodeURIComponent(project)}`); } catch (e) { return fail(e); }
	const ta = h('textarea', { id: 'gl-text', class: 'field gl-text', rows: 10, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-label': `Glossary for ${project}`,
		placeholder: '## Terms\nAcme\nQX-7731 — the part number\n\n## Learned' });
	ta.value = d.text || '';
	const list = (title, items, id) => h('div', { class: 'gl-ro', id }, h('div', { class: 'sub' }, `${title} (${items.length})`), items.length ? h('div', { class: 'gl-chips' }, items.map((t) => h('span', { class: 'gl-chip' }, t))) : h('div', { class: 'sub' }, 'None yet.'));
	const url = `/api/meetings/glossary/${encodeURIComponent(project)}`, box = h('div', { id: 'gl-conflict', class: 'gl-conflict', hidden: true });
	const put = async (sig) => { await api('PUT', url, { text: ta.value, sig }); closeSheet(); toast('Glossary saved.'); };
	// the file changed since the sheet opened (a chat learned a word): the typed text stays; the file as it is now is shown, and the choice is Ben's
	const conflict = async () => {
		let f; try { f = await api('GET', url); } catch (e) { return fail(e); }
		const fresh = h('textarea', { id: 'gl-fresh', class: 'field gl-text gl-fresh', rows: 6, readonly: true, 'aria-label': 'The file as it is now' }); fresh.value = f.text || '';
		box.replaceChildren(h('div', { class: 'sub gl-warn' }, 'Changed since you opened it. Your text is kept above; the file as it is now:'), fresh,
			h('div', { class: 'namerow' },
				h('button', { id: 'gl-reload', class: 'btn sm', type: 'button', onclick: () => { closeSheet(); glossarySheet(project); } }, 'Reload and lose my edits'),
				h('button', { id: 'gl-over', class: 'btn sm', type: 'button', onclick: () => put(f.sig).catch((e) => (/changed since/i.test(e.message) ? conflict() : fail(e))) }, 'Overwrite anyway')));
		box.hidden = false;
	};
	const save = async () => { try { await put(d.sig); } catch (e) { if (/changed since/i.test(e.message)) conflict(); else fail(e); } };
	openSheet(h('div', { class: 'setsheet gl-sheet' },
		h('h2', null, `Glossary · ${project}`),
		h('div', { class: 'sub' }, 'Words this project uses, spelled right. The minutes and speech recognition use them. One per line, “Term — note” if you like; corrections you give in a chat are added under “## Learned”.'),
		ta,
		h('div', { class: 'namerow' }, h('button', { id: 'gl-save', class: 'btn sm', type: 'button', onclick: save }, 'Save')),
		box,
		list('From project notes', d.auto || [], 'gl-auto'),
		list('People', d.people || [], 'gl-people')));
	requestAnimationFrame(() => ta.focus());
}

/* ---------- the project page's section ---------- */
// Meetings of one project, after its chats: newest 5, then Show all (the page above filtered to it). Creates nothing in the project's folder.
function meetingsBlock(project) {
	const box = h('div', { class: 'mtg-block' });
	if (!project) return box;
	api('GET', `/api/meetings?project=${encodeURIComponent(project)}&limit=5`).then((d) => {
		const n = d.projects?.[project] ?? d.meetings.length; if (!d.meetings.length) return;
		const open = (m) => go(`#/meetings/${m.mid}`);
		box.replaceChildren(h('h3', { class: 'bd-sep' }, `Meetings · ${n}`), h('div', { class: 'mtg-list' }, d.meetings.map((m) => rowEl(m, { open, menu: rowMenu, compact: true }))),
			h('div', { class: 'bd-opts' }, n > d.meetings.length ? h('button', { type: 'button', class: 'bd-btn mm-more', onclick: () => go(`#/meetings?project=${encodeURIComponent(project)}`) }, 'Show all') : null, h('button', { type: 'button', class: 'bd-btn gl-open', onclick: () => glossarySheet(project) }, 'Glossary')));
	}).catch(() => {});
	return box;
}

$('open-mtg').addEventListener('click', () => (MT.on ? back() : go('#/meetings')));
return { showMtg, routeMtg, mtgOn, mtgBack: back, meetingsBlock, MT };
}

/* The files pane's Meetings section (Ben, 2026-12-01: "add a meetings link from chat there. should open the meeting page view"): this chat's
   meetings, newest first, under Pinned (GET /api/meetings?session=); a row opens #/meetings/<mid>. Called by viewer.js (initViewer) with S, go(),
   the pane's fSection(), closeViewer(), beside() (the chat stays in sight) and changed() (draw the pane's chat parts again). Nothing at load,
   no polling: loaded when the pane draws (open, chat switch, ↻) and when the chat's meeting mode flips (a new meeting starts / ends). No section when the chat has none. */
export function initFilesMeetings({ S, go, fSection, closeViewer, beside, changed }) {
	let sid = '', list = [], flag = null, seq = 0, box = null;
	function row(m) {
		const bits = [new Date(m.start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), m.openActions ? `${m.openActions} open action${m.openActions === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
		const title = m.title || 'Meeting', href = '#/meetings/' + m.mid;
		const a = h('a', { class: 'vrow frow ffollow fmeet', href: '/' + href, 'data-route': href, 'data-mid': m.mid, 'data-q': title + ' ' + bits + ' meeting', title: 'Open the meeting' },
			h('span', { class: 'fnm' }, h('span', { class: 'vn' }, m.live ? h('span', { class: 'mtg-live', title: 'Live now' }) : null, trunc(title, 80)), h('span', { class: 'fwhere' }, bits)));
		a.addEventListener('click', (e) => { if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; e.preventDefault(); e.stopPropagation(); go(href); if (!beside()) closeViewer(); });
		return a;
	}
	return {
		section() {
			if (!list.length || sid !== S.current) return h('div', { class: 'fmeetwrap', hidden: true });
			const sec = fSection('meetings', 'Meetings', list, row, '', 'vdir'); sec.classList.add('fmeets'); return (box = sec);
		},
		load() {
			const id = S.current, n = ++seq; flag = Boolean(S.status?.meeting); if (!id) { sid = ''; list = []; return; }
			api('GET', `/api/meetings?session=${encodeURIComponent(id)}&limit=50`).then((d) => { if (n !== seq || id !== S.current) return; sid = id; list = d.meetings || []; changed(); }).catch(() => {});
		},
		// a fresh status: the chat's meeting mode flipped (a meeting began or ended) -> fetch again
		follow() { if (!box?.isConnected) { flag = null; return; } if (flag !== null && Boolean(S.status?.meeting) !== flag && S.status?.id === S.current) this.load(); },
	};
}
