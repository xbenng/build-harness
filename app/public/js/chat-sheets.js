// The chat's own sheets: Rename, Move, New chat (the folder list with its keyboard quick start), Quick thought, the chat's settings sheet
// behind the title (model and effort, permission level, public link, system prompt, context, fork, sleep, archive), a message's sheet, the
// shortcuts list (the Archive search sheet was replaced by the sidebar's Archived fold, 2026-11-29). Moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-27) like settings.js:
// pure helpers come from core.js, the app-level pieces they need are handed in by app.js (ctx), and initChatSheets() hands back the sheets
// app.js opens. The sheet framework itself (openSheet, keyList, radioList...) is js/sheets.js, passed in through ctx.
import { h, $, api, ago, trunc, toast, fail, swipeUpSend, appWindows } from '/js/core.js'; import { letter, layoutChar, kl } from '/js/keys.js';
import { askConfirm } from '/js/confirm.js';
import { identicon, identUrl, MARKS } from '/js/marks.js';
import { discloseRow } from '/js/sheets.js';
import { icon } from '/js/icons.js';
import { wakeCards } from '/js/wake-marks.js';
import { folderComplete, pickNewFolder } from '/js/folder-pick.js';
export function initChatSheets(ctx) {
const { thumbTiles, moveToSection, branchNav, moveChat, cancelMove, S, $app, $input, go, BD, CTRL, togglePinProject, MODES, PK, openSheet, closeSheet, optBtn, keyList, radioList, appSettingsSheet, archive, unarchive, contextView, followingBox,
	loadBoard, loadSessions, markBox, messageActions, openTermHere, pickedModel, renameChat, sendText, setStatus, subagentSheet, taskOutputSheet, toggleMeeting, bellSheet, toggleFiles, deskSheet, popOut, fine, POPOUT, openViewer, togglePin, popTarget } = ctx;
function renameSheet(s) {
	const f = h('input', { class: 'field', type: 'text', value: s.title, 'aria-label': 'Chat name' });
	const save = async () => { const t = f.value.trim(); if (!t || t === s.title) return closeSheet(); try { await api('PATCH', `/api/sessions/${s.id}`, { title: t }); closeSheet(); loadSessions(); } catch (e) { fail(e); } };
	f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
	openSheet(h('div', { class: 'setsheet' }, h('h2', null, 'Rename'), h('div', { class: 'namerow' }, f, h('button', { class: 'btn sm', type: 'button', onclick: save }, 'Save'))));
	requestAnimationFrame(() => { f.focus(); f.select(); });
}
// Path completion for the folder lists (looksLikePath, folderComplete) lives in js/folder-pick.js, beside the default folder per profile.
/* Move this chat to another folder and/or account (Ben, 2026-11-16): from its settings sheet. The same keyboard lists as New chat.
   Any folder (Ben, 2026-11-30: "Chats should be able to be moved to any arbitrary folder, so that a new project can be made"): the
   pinned "New folder" row takes what is typed: a bare name is a folder in the workspace (made if new: a new project), `~/…` or a
   full path is that folder anywhere, made if missing (never straight in ~). The server decides (lib/folders.mjs). */
async function moveSheet(st) {
	let projects, root, nested; try { ({ projects, root, nested = [] } = await api('GET', '/api/projects?nested=1')); } catch (e) { return fail(e); }
	let account = st.account;
	const go2 = async (p, typed) => {
		if (p.inert) return;
		if (p.anyFolder && !typed?.trim()) return toast('Type a name for a new project folder, or a full path.');
		const cwd = p.anyFolder ? typed.trim() : p.path;
		if (cwd === st.cwd && account === st.account && !st.pendingMove) { closeSheet(); return toast('It is already there.'); }
		if (await moveChat(st, cwd, { account, create: Boolean(p.anyFolder) })) closeSheet(); // js/move-chat.js: queues for a busy chat, toast with Undo; a refusal keeps the sheet open
	};
	const where = (t) => (/^[~/]/.test(t) ? t : `${root ? root.replace(/\/$/, '') + '/' : 'workspace/'}${t}`);
	const ANY = { name: 'New folder', desc: 'type a name for a new project, or any folder’s full path', pin: true, raw: true, anyFolder: true,
		typed: (t) => (t ? `move to ${where(t)} (made if new)` : 'type a name for a new project, or any folder’s full path') };
	/* Two fields (Ben, 2026-12-16: "move dialogue should show 2 different fields -- profile and project, the project picker should tab
	   complete and also show nested projects in suggestions"): the profile as a row of chips above the project box (one sheet, no second
	   step; ←→ on the chips, ⇧Tab from the box reaches them), the project box as before plus Tab completion of the highlighted row (a
	   folder goes in as `name/`, listing what is inside it with the folder itself first, so Enter moves there) and nested projects:
	   the folders one level inside each workspace project (GET /api/projects `nested`, lib/nested-projects.mjs) plus folders chats
	   already ran in, shown only once something is typed, matched on their own name ("blog" finds work/blog). */
	const rel = (p) => (root && p.startsWith(root.replace(/\/$/, '') + '/') ? p.slice(root.replace(/\/$/, '').length + 1) : null);
	const fillOf = (p) => { const r = rel(p.path); return r != null ? r + '/' : p.name === 'Home' ? '~/' : p.path + '/'; };
	const deep = new Map();
	for (const n of nested) deep.set(n.path, n.name);
	for (const s of S.sessions) { const r = s.cwd && rel(s.cwd); if (r && r.includes('/') && !r.split('/').some((x) => x.startsWith('.') || x.startsWith('_'))) deep.set(s.cwd, r); } // folders chats already ran in
	const top = new Set(projects.map((p) => p.path));
	const quiet = [...deep].filter(([p]) => !top.has(p)).sort((a, b) => a[1].localeCompare(b[1])).map(([path, name]) => ({ name, path, quiet: true, match: name.split('/').pop(), desc: path === st.cwd ? 'where it is now' : 'inside ' + name.split('/')[0], fill: name + '/' }));
	const many = S.accounts.length > 1;
	const chips = many ? S.accounts.map((a) => h('button', { type: 'button', class: 'btn-chip' + (a === account ? ' on' : ''), role: 'radio', 'aria-checked': String(a === account), tabindex: a === account ? '0' : '-1', 'data-acct': a, title: a === st.account ? `${a}: where it is now` : `Move it to the ${a} profile`, onclick: () => pick(a, fine) }, a === st.account ? `${a} · now` : a)) : [];
	const pick = (a, back) => { account = a; for (const c of chips) { const on = c.dataset.acct === a; c.classList.toggle('on', on); c.setAttribute('aria-checked', String(on)); c.tabIndex = on ? 0 : -1; } if (back) $('sheet')?.querySelector('input.kfilter')?.focus(); };
	const group = many ? h('div', { class: 'mv-chips', role: 'radiogroup', 'aria-label': 'Profile' }, ...chips) : null;
	group?.addEventListener('keydown', (e) => {
		const i = chips.indexOf(document.activeElement); if (i < 0) return;
		if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return pick(chips[i].dataset.acct, true); }
		const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0; if (!d) return;
		e.preventDefault(); const n = chips[(i + d + chips.length) % chips.length]; pick(n.dataset.acct); n.focus();
	});
	const head = h('div', { class: 'mv-fields' }, many ? h('div', { class: 'mv-label' }, 'Profile') : null, group, h('div', { class: 'mv-label' }, 'Project'));
	const items = [ANY, ...projects.map((p) => ({ ...p, desc: p.path === st.cwd ? 'where it is now' : p.hint, fill: fillOf(p) })), ...quiet];
	keyList({ title: 'Move chat', head, items, sel: Math.max(1, items.findIndex((p) => p.path === st.cwd && !p.quiet)), onPick: go2, filter: true, placeholder: 'A project, a nested one, a new name, or a path', hintExtra: many ? '⇧Tab profile' : 'or type a new name', fuzzy: true, complete: folderComplete(null, { self: true }), cls: 'mvsheet', enter: 'move' });
}
/* New opens the Quick thought box first (Ben's task board, 2026-12-06: "make the new chat button open the Quick thought box first, as
   the default. The profile and project pickers become a secondary option within or beside that box"). newChat() is the New button
   (and the empty page's New chat button); ⌃N / ⌥N in the box opens projectSheet() below (its "New chat in a project" chip was removed 2026-12-11),
   the folder flow as it was. ⌃N / ⌥N from outside a sheet, and the iPhone app's New chat quick action, still go straight to it. */
function newChat() { $app.classList.remove('drawer-open'); thoughtSheet(S.account); }
/* `o.text`: what was typed in the Quick thought box, put in the new chat's message box as its draft (not sent); `o.back` reopens
   that box with it on ⌫ / ← from the first list. Called as a click handler too, so an Event counts as no options. */
async function projectSheet(o) {
	if (!o || o instanceof Event) o = {};
	$app.classList.remove('drawer-open');
	// js/machine-pick.js (paired machines' rows) loads with the list, not at boot: only this sheet uses it (perf watch 2026-12-18, +1 boot request)
	let projects, root, defaults, machines, machineProjects, newMachines, MP; try { [{ projects, root, defaults = {}, machines = [], machineProjects = [], newMachines = {} }, MP] = await Promise.all([api('GET', '/api/projects'), import('/js/machine-pick.js')]); } catch (e) { return fail(e); }
	const { onRow, machineItems, machineFolders, machineComplete, machineLabel } = MP;
	let account = S.account || S.defaultAccount, machine = o.machine || newMachines[account] || 'local'; // paired machines (js/machine-pick.js): the profile's default machine first
	const start = async (p) => { if (p.inert) return; try { const r = await api('POST', '/api/sessions', { cwd: p.path, account, ...(machine !== 'local' ? { machine } : p.create ? { create: true } : {}) }); if (o.text) try { localStorage.setItem(`draft:${r.id}`, o.text); } catch {} closeSheet(); await loadSessions(); go(`#/s/${r.id}`); setTimeout(() => $input.focus(), 250); } catch (e) { fail(e); } };
	// Sean, 2026-09-30: with a project chip selected in the drawer, a new session goes straight into that project. "All" still asks.
	const chosen = S.project && projects.find((p) => p.name === S.project);
	const askAccount = S.accounts.length > 1 && !S.account;
	// Quick thought (Ben, 2026-11-17: "new should allow for selecting quick thought as an input option"): one more row in New's
	// lists that opens a box posting to the task board instead of starting a chat (the dispatcher sorts it; thoughtSheet()).
	// Ben, 2026-11-17: "should be able to start typing after choosing a profile and go straight to quick thought". In the folder
	// list the row is pinned: it survives any filter text, and a sentence (a second word begun, no folder matching) moves straight
	// into the thought box with what was typed, for the chosen account. A lone word that matches nothing leaves only this row, and
	// Enter opens the box with the word in it. Nothing is ever posted from the list itself. ⌫ in the emptied box returns to the list.
	const THOUGHT = { name: 'Quick thought', desc: 'to the concierge: it answers, saves, or hands it to a chat', thought: true, pin: true, typed: (t) => `“${trunc(t, 60)}” to the concierge` };
	const pickAccount = () => keyList({ title: 'New chat as…', items: [...S.accounts.map((a) => ({ name: a, desc: a === S.defaultAccount ? 'default account' : '', value: a })), THOUGHT], sel: Math.max(0, S.accounts.indexOf(account)), onPick: (a) => { if (a.thought) return thoughtSheet(); account = a.value; machine = o.machine || newMachines[account] || 'local'; pickProject(); }, onBack: o.back || null,
		onType: (ch) => thoughtSheet(null, ch, () => pickAccount()) });
	// Just start typing on the first list (Ben, 2026-11-19: "let's make it so that typing goes straight to quick thought instead of
	// through to home"; it used to start a chat in Home with the text in its box, 2026-11-16): the Quick thought box opens with what
	// was typed (its textarea takes the following keys at once), and Add sends it to the concierge. ⌫ in the emptied box comes back.
	const toThought = (text = '') => thoughtSheet(askAccount ? account : S.account, text, () => pickProject());
	const chooseMachine = () => { const items = machineItems(machines, machine, newMachines[account] || 'local'); keyList({ title: 'Run the chat on…', items, sel: Math.max(0, items.findIndex((it) => it.value === machine)), onPick: (it) => { machine = it.value; pickProject(); }, onBack: () => pickProject() }); };
	const pickProject = (typed = '') => {
		if (machine !== 'local') return keyList({ title: `New chat on ${machineLabel(machines, machine)} in…`, items: [THOUGHT, ...machineFolders(machineProjects, machine, S.sessions), onRow(machines, machine)], sel: typed ? 0 : 1, onPick: (p, text) => (p.thought ? toThought(text) : p.pickMachine ? chooseMachine() : start(p)), filter: true, placeholder: 'A folder, a path on that machine, or a quick thought', onBack: askAccount ? pickAccount : o.back || null, initial: typed, onMiss: toThought, hintExtra: 'or type a thought', fuzzy: true, complete: machineComplete(machine) });
		if (chosen) return start(chosen);
		const recent = new Map(); for (const s of S.sessions) if (s.account === account && !recent.has(s.cwd)) recent.set(s.cwd, s.last);
		projects.sort((a, b) => (recent.get(b.path) || 0) - (recent.get(a.path) || 0));
		// the profile's default folder (js/folder-pick.js; Ben, 2026-12-03) goes first and is what Enter picks; gone = Home, saying so.
		// Without one, the most recent folder stays the one Enter picks. The last row changes the default.
		const d = defaults[account], first = d && (d.missing ? projects.find((p) => p.name === 'Home') : projects.find((p) => p.path === d.path) || { name: d.hint, path: d.path, hint: d.hint });
		const rows = (first ? [first, ...projects.filter((p) => p !== first)] : projects).map((p) => ({ ...p, desc: p === first ? (d.missing ? `default: ${d.hint} is gone, so Home` : `default · ${p.hint}`) : p.hint }));
		const CHANGE = { name: d ? 'Change default folder' : 'Set a default folder', desc: 'where new chats start when you do not pick one (also in Settings)', setDefault: true };
		const change = () => pickNewFolder({ account, many: S.accounts.length > 1, projects, root, current: d?.path || '', keyList, TAB: '', done: () => projectSheet(o), onBack: () => pickProject() });
		// the thought row comes first (easy to reach on a phone) but the default (or most recent) folder stays the one Enter picks
		keyList({ title: S.accounts.length > 1 ? `New ${account} chat in…` : 'New chat in…', items: [THOUGHT, ...rows, CHANGE, ...(machines.length ? [onRow(machines, machine)] : [])], sel: typed ? 0 : 1, onPick: (p, text) => (p.thought ? toThought(text) : p.pickMachine ? chooseMachine() : p.setDefault ? change() : start(p)), filter: true, placeholder: 'A folder, a path, or a quick thought', onBack: askAccount ? pickAccount : o.back || null, initial: typed, onMiss: toThought, hintExtra: 'or type a thought', fuzzy: true,
			complete: folderComplete((r) => ({ name: `New folder ${r.base}`, desc: 'made when the chat starts', path: r.base, create: true })) });
	};
	// "Everyone" selected: ask which Claude account first
	return askAccount ? pickAccount() : pickProject();
}

/* A quick thought (Ben, 2026-11-17): the board's capture box in a sheet, from New's lists or ⌘K / Ctrl+K anywhere (⌃⇧N until 2026-12-17). Enter adds it
   (Shift+Enter a new line), Esc closes. With an account chosen (account chip, or picked in New's first list) it goes with that
   account. `text` is what was already typed in New's folder list (typing carries on here); `back` reopens that list on ⌫ in the
   emptied box. Ben, same day: "minimal and low text, the add to board button is a bit awkwardly placed": a title, the box,
   and the send arrow inside the box at its bottom right like the message box's; no explanation or key hints. */
/* The Quick thought sheet goes to the concierge (Ben, 2026-11-19, task board: "Make quick thoughts route straight to the concierge,
   instead of going through dispatch"; asked, he chose: replace outright, only this sheet (⌃⇧N, New → Quick thought; the board's own
   box keeps the dispatcher), stay put with a toast). POST /api/concierge/thought answers { to: 'concierge', session, queued }; if the
   concierge could not take it, the server put it on the board instead ({ to: 'board' }). The concierge's reply shows as an unread
   mark on its pinned chat; work it dispatches appears on the board as usual. */
function thoughtSent(r) {
	if (r?.to === 'board') { BD.tab = 'inbox'; loadBoard(); return toast('The concierge could not take it, so it went on the board.'); }
	toast(r?.queued ? 'Sent to the concierge. It takes it after what it is doing.' : 'Sent to the concierge.'); loadSessions();
}
/* Files pasted or dropped on the Quick thought sheet (Ben, 2026-12-01: "new chat should accept pasting and dragging files. No visual
   change is needed, just accept them"): held quietly, sent with the thought. Pictures are shrunk like the message box's, anything
   else goes up as it is; the same limits as a message. */
const b64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
async function readThoughtFile(f, held) {
	const asFile = async () => {
		if (held.files.length >= 8) return toast('At most 8 files per message.');
		if (f.size > 20 << 20) return toast(`${f.name || 'That file'} is over 20 MB.`);
		if (held.bytes + f.size > 30 << 20) return toast('Over 30 MB of files in one message. Send some separately.');
		held.bytes += f.size; held.files.push({ name: f.name || 'file', mediaType: f.type || 'application/octet-stream', size: f.size, data: await b64(f) });
	};
	if (!/^image\/(png|jpe?g|webp|gif|heic|heif|bmp|avif)$/i.test(f.type)) return asFile();
	if (held.images.length >= 12) return toast('At most 12 images per message.');
	try {
		const bmp = await createImageBitmap(f), scale = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
		const keep = scale === 1 && f.size < 600_000 && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.type);
		let blob = f;
		if (!keep) { const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88)); }
		held.images.push({ mediaType: blob.type || 'image/jpeg', data: await b64(blob), url: URL.createObjectURL(blob) });
	} catch { await asFile(); }
}
/* The send-off (Ben's task board, 2026-12-03: "a satisfying animation every time a quick thought is fired off"): js/thought-fly.js,
   loaded when the sheet opens (nothing at boot). The sheet closes at once and the text glides into the Concierge row (when the
   sidebar shows it) or the ☰ button, which answers with a ring; the server's answer and its toast come after, so the next thought
   can be typed straight away. A send that fails is kept (`retry`, text and files) until a send goes through: the next Quick thought
   sheet opened empty starts with it. It reopens by itself only when nothing else is open and he is not typing somewhere else
   (a late failure must not steal his keys); otherwise the toast says so, with Edit. Only its own success clears it, a second failure joins it, and clearing the prefilled box lets it go. Prototypes (Glide is this one; Comet, Lift):
   a design prototype page */
let flyP = null, fly = null, retry = null;
const loadFly = () => (flyP ||= import('/js/thought-fly.js').then((m) => (fly = m), () => { flyP = null; }));
// the box as a search box (js/quick-find.js, Ben 2026-12-10), loaded the first time the sheet opens
let findP = null;
const loadFind = () => (findP ||= import('/js/quick-find.js').catch(() => { findP = null; return null; }));
// a new chat in a folder with what was typed as its draft (the search's "New chat with this"; projectSheet's start() does the same)
// Quick thought's "Continue here": that chat with the text in its message box after any draft it had (not sent). The text is placed
// once the chat is open, after the draft it loaded (and anything typed meanwhile), and the input event saves it like typing, so the
// server copy (other browsers, the iPhone app) gets it too. If the chat never opens, the text is kept in its local draft.
// ⌘Enter on Continue here (Ben, 2026-12-16): the chat opens in its own window, so the text goes into that chat's draft here (after any
// draft it had) and to the server copy, which the new window reads at load and an open window of it takes from the feed
function draftTo(id, text) {
	let cur = ''; try { cur = (localStorage.getItem(`draft:${id}`) || '').trimEnd(); } catch {}
	const want = cur ? `${cur}\n\n${text}` : text;
	try { localStorage.setItem(`draft:${id}`, want); } catch {}
	// the server's time, as saveDraft keeps it, so an older server copy never replaces this one (a window already showing the chat
	// takes the new draft from the storage event: js/composer.js)
	api('PUT', '/api/prefs', { draft: { id, text: want } }).then((r) => { try { if (r?.at && localStorage.getItem(`draft:${id}`) === want) localStorage.setItem(`draftAt:${id}`, String(r.at)); } catch {} }, () => toast('The draft is in this browser only: it could not be saved to the server.'));
}
async function continueIn(chat, text) {
	const join = (cur) => (cur.trimEnd() ? `${cur.trimEnd()}\n\n${text}` : text);
	go(`#/s/${chat.id}`);
	for (let i = 0; i < 100 && (S.current !== chat.id || $input.disabled); i++) await new Promise((res) => setTimeout(res, 40));
	if (S.current !== chat.id || $input.disabled) {
		try { localStorage.setItem(`draft:${chat.id}`, join(localStorage.getItem(`draft:${chat.id}`) || '')); } catch {}
		return toast(`“${trunc(chat.title || 'that chat', 40)}” did not open. What you typed is in its message box.`);
	}
	$input.value = join($input.value);
	$input.dispatchEvent(new Event('input')); $input.focus(); $input.setSelectionRange($input.value.length, $input.value.length);
}
async function newChatWith({ cwd, account, text }) {
	try { const r = await api('POST', '/api/sessions', { cwd, account: account || S.account || S.defaultAccount }); if (text) try { localStorage.setItem(`draft:${r.id}`, text); } catch {} await loadSessions(); go(`#/s/${r.id}`); setTimeout(() => $input.focus(), 50); } catch (e) { fail(e); }
}
function conciergeRow() {
	const id = S.sessions?.find((s) => s.concierge)?.id, list = $('sessions'); if (!id || !list) return null;
	const row = list.querySelector(`.srow[data-id="${CSS.escape(id)}"]`); if (!row) return null;
	const r = row.getBoundingClientRect(), l = list.getBoundingClientRect();
	return r.top >= l.top - 2 && r.bottom <= l.bottom + 2 ? row : null; // scrolled out of the list counts as not there
}
function thoughtSheet(account, text = '', back = null, kept = null) {
	loadFly();
	const fromRetry = !text && !kept && retry; if (fromRetry) ({ account, text, back, held: kept } = retry); // the thought that failed to send comes back first
	const held = kept || { files: [], images: [], bytes: 0, reading: 0 }, nheld = () => held.files.length + held.images.length;
	const inp = h('textarea', { class: 'thought', rows: '1', placeholder: 'Ask, add a task, or find a chat…', 'aria-label': 'Quick thought', enterkeyhint: 'send' });
	const send = async () => {
		const text = inp.value.trim(); if (!text && !nheld()) return inp.focus();
		if (busy || held.reading) return; busy = true; sync();
		// looks only, never in the way of the send; ☰ only when the open list is not covering it
		try { fly?.launch({ box: tbox, text: text || `${nheld()} attached`, sheet: $('sheet'), scrim: $('sheet-scrim'), target: fly.pickTarget([conciergeRow(), $app.classList.contains('drawer-open') ? null : $('menu')]), toward: $('sessions') }); } catch {}
		closeSheet(); const after = document.activeElement; // where the focus went back to
		try { const r = await api('POST', '/api/concierge/thought', { text, account: account || undefined, images: held.images.map(({ mediaType, data }) => ({ mediaType, data })), files: held.files.map(({ name, mediaType, data }) => ({ name, mediaType, data })) }); if (retry?.held === held) retry = null; for (const a of held.images) if (a.url) URL.revokeObjectURL(a.url); thoughtSent(r); } // only its own: another failed one stays
		catch (e) {
			// a second failure joins the first instead of replacing it
			retry = retry && retry.held !== held ? { account, back, text: [retry.text, text].filter(Boolean).join('\n\n'), held: { files: [...retry.held.files, ...held.files], images: [...retry.held.images, ...held.images], bytes: retry.held.bytes + held.bytes, reading: 0 } } : { account, text, back, held };
			// typing somewhere = a frame (terminal, agents, desktops), any editable he moved to since, or one with text in it
			const ae = document.activeElement, editable = ae?.isContentEditable || ae?.matches?.('input, textarea');
			const typing = ae?.tagName === 'IFRAME' || (editable && (ae !== after || String(ae.value ?? ae.textContent ?? '').trim()));
			if ($('sheet').hidden && !typing) { thoughtSheet(); fail(e); }
			else toast(`Not sent: ${e.message || e}. The next Quick thought opens with it.`, { label: 'Edit', ms: 12000, run: () => { if ($('sheet').hidden) thoughtSheet(); else toast('It opens with the next Quick thought, once this is closed.'); } });
		}
	};
	let busy = false;
	const sync = () => { add.disabled = busy || (!inp.value.trim() && !nheld()); };
	inp.addEventListener('input', sync);
	if (fromRetry) inp.addEventListener('input', () => { if (!inp.value.trim() && retry?.held === held) retry = null; }); // he cleared it: let it go
	const take = async (files) => { const n = nheld(); held.reading++; try { for (const f of files) await readThoughtFile(f, held); } finally { held.reading--; } if (nheld() > n) { paintHeld(); sync(); } };
	inp.addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files || [])]; if (files.length && !e.clipboardData.getData('text/plain')) { e.preventDefault(); take(files); } });
	const over = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); };
	const drop = (e) => { const files = [...(e.dataTransfer?.files || [])]; if (files.length) { e.preventDefault(); e.stopPropagation(); take(files); } };
	let finder = null; // the results under the box (js/quick-find.js): it takes ↓ ↑ Tab Esc and Enter on a result first
	inp.addEventListener('keydown', (e) => {
		// ⌥Enter / Shift+Enter: a new line, never a send (Ben, 2026-12-14). Shift+Enter is the textarea's own; ⌥Enter is written here
		if (e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); inp.setRangeText('\n', inp.selectionStart, inp.selectionEnd, 'end'); inp.dispatchEvent(new Event('input')); return; }
		if (finder?.onKey(e)) return;
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
		else if (back && e.key === 'Backspace' && !inp.value && !e.isComposing) { e.preventDefault(); back(); }
		else if (letter(e, 'N') && !e.shiftKey && !e.metaKey && e.ctrlKey !== e.altKey && !layoutChar(e)) { e.preventDefault(); toChat(); } // ⌃N / ⌥N: the folder flow (projectSheet)
	});
	const add = h('button', { class: 'send', type: 'button', 'aria-label': 'Send to the concierge', title: 'Send to the concierge (Enter)', onclick: send }, icon('up'));
	// the attach button (Ben, 2026-12-19: "quick thought should also allow for file upload"): the file picker, any type, the same read
	// and limits as paste and drop. Out of the Tab order (tabindex -1) so Tab still goes where it did (the results); the sheet's
	// first Tab/Enter/⌘Enter/⌥Enter keys are untouched. On the Mac panel the page's own input opens WebShell's open panel.
	const pick = h('input', { type: 'file', multiple: true, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
	pick.addEventListener('change', () => { const files = [...pick.files]; pick.value = ''; if (files.length) take(files).then(() => inp.focus()); });
	const attach = h('button', { class: 'icon tattach', type: 'button', tabindex: '-1', 'aria-label': 'Attach files', title: 'Attach files (or paste or drop them here)', onclick: () => pick.click() }, icon('plus', 20));
	attach.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the focus (and the phone's keyboard) in the box
	const tbox = h('div', { class: 'tbox' }, attach, inp, add, pick);
	const grow = () => { inp.style.height = 'auto'; inp.style.height = `${inp.scrollHeight}px`; inp.style.overflowY = inp.scrollHeight > inp.clientHeight + 2 ? 'auto' : ''; tbox.classList.toggle('multi', inp.scrollHeight > 46); }; // one line to start, grows with the text (css caps it), scrollbar only past the cap (as the message box's grow())
	inp.addEventListener('input', grow); swipeUpSend(tbox, inp, add, send);
	new ResizeObserver(() => requestAnimationFrame(() => { if (inp.isConnected && inp.value) grow(); })).observe(inp); // a narrower or shorter window (rewrap, lower 40vh cap) re-measures, so it scrolls exactly past the cap; it goes with the sheet
	// the secondary way (⌃N / ⌥N, no chip since 2026-12-11): a chat of its own, picking the profile and project (projectSheet) with whatever was typed as its draft;
	// held files stay with the thought (⌫ on the first list comes back to this box with the text and the files)
	const toChat = () => {
		const t = inp.value.trim(); if (t && fromRetry && retry?.held === held && !nheld()) retry = null; // it went into the chat instead
		if (nheld()) toast(`${nheld() === 1 ? 'The attached file stays' : 'The attached files stay'} with the quick thought (⌫ goes back to it). Attach again in the chat.`);
		projectSheet({ text: t, back: () => thoughtSheet(account, inp.value, back, held) });
	};
	// Ben, 2026-12-11: "don't show the 'new chat in a project' in quick thought": the chip is gone; ⌃N / ⌥N in the box still opens
	// the folder flow, and a project's name typed here offers "New chat with this" in the results (js/quick-find.js)
	// held files shown as the message box shows its attachments (Ben, 2026-12-14: "render the attachment preview the same way the
	// regular message composer does"): composer's thumbTiles, pictures first, each with its ✕
	const thumbs = h('div', { class: 'thumbs tthumbs' });
	function paintHeld() {
		const list = [...held.images.map((a) => ({ kind: 'image', url: a.url })), ...held.files.map((f) => ({ kind: 'pdf', name: f.name, size: f.size || 0 }))];
		thumbs.replaceChildren(...thumbTiles(list, (i) => {
			if (i < held.images.length) { const [a] = held.images.splice(i, 1); if (a.url) URL.revokeObjectURL(a.url); }
			else { const [f] = held.files.splice(i - held.images.length, 1); held.bytes -= f.size || 0; }
			paintHeld(); sync(); inp.focus();
		}));
	}
	paintHeld();
	const sheet = h('div', { class: 'thoughtsheet qf' }, /* qf: the search's fixed geometry from the first frame (js/quick-find.js, app.css) */ h('h2', null, 'Quick thought', account && S.accounts.length > 1 ? h('span', { class: 'tacct' }, account) : null), thumbs, tbox);
	sheet.addEventListener('dragover', over); sheet.addEventListener('drop', drop);
	openSheet(sheet);
	// focus NOW, inside the tap that chose it: iOS only raises the keyboard for a focus() made during the gesture, and a
	// frame later is too late (Ben, 2026-11-17: "in mobile, choosing quick thought should focus the text box immediately").
	// From the folder list he is also mid-sentence, so the caret goes after what he had typed.
	const foc = () => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); };
	if (text) inp.value = text;
	sync(); grow(); foc(); requestAnimationFrame(() => { if (document.activeElement !== inp && inp.isConnected) foc(); });
	loadFind().then((m) => { if (m && inp.isConnected && !finder) finder = m.attachFind({ S, go, openViewer, togglePin, popTarget, closeSheet, newChatWith, continueIn, draftTo, fine, held: nheld, reopen: (t) => thoughtSheet(account, t, back) }, { sheet, inp, tbox, account }); });
}

/* ---------- public view links (lib/share.mjs; Ben, 2026-11-18): js/share-sheet.js, loaded the first time a chat's sheet opens ---------- */
// the chat's compaction rows (js/compaction.js, loaded the first time the sheet opens; task board 2026-12-13)
let CPM = null; const compactMod = () => (CPM ||= import('/js/compaction.js').catch((e) => { CPM = null; throw e; }));
function compactSection(st) {
	const box = h('div', { class: 'mlist compactlist' }, h('div', { class: 'mrow mwait' }, icon('narrow', 18), h('b', null, 'Auto-compact at'), h('span', { class: 'mstate' }, 'Checking…')));
	compactMod().then((m) => { if (box.isConnected) box.replaceWith(m.compactRows(st, { closeSheet }), ...m.usageRows(st)); }, (e) => { box.querySelector('.mstate').textContent = `Could not load: ${e.message}`; });
	return box;
}
let SSM = null; const shareMod = () => (SSM ||= import('/js/share-sheet.js').catch((e) => { SSM = null; throw e; }));
/* Mark and Public link are separate rows now, each opening on a tap (Ben, 2026-12-10: "let's not group the public link and the icon in
   'more'; make them discrete concise menu listings to disclose more"; discloseRow in js/sheets.js). The sharing rows come from
   js/share-sheet.js; until it loads, a placeholder row holds their place. */
function markRow(id) {
	const sw = identicon(id); sw.classList.add('mmark');
	const word = () => { const m = MARKS.get(id), own = Number.isInteger(m?.hue) && !m.auto; return [own ? 'Own colour' : 'Auto colour', m?.seed ? 'own pattern' : ''].filter(Boolean).join(' · '); };
	const r = discloseRow({ id: 'mark-row', ico: sw, label: 'Mark', state: word(), title: 'The pattern and colour this chat shows in the list and the header', body: () => {
		const el = markBox(id); new MutationObserver(() => { sw.style.backgroundImage = identUrl(id); r.set(word()); }).observe(el, { childList: true }); return el; // the row's swatch follows a change
	} });
	return r.el;
}
function shareSection(st) {
	const box = h('div', { class: 'mlist sharelist' }, h('div', { class: 'mrow mwait' }, icon('globe', 18), h('b', null, 'Public link'), h('span', { class: 'mstate' }, 'Checking…')));
	shareMod().then((m) => { if (box.isConnected) box.replaceWith(m.shareRows(st, { title: () => $('title').textContent || st.title })); }, (e) => { box.querySelector('.mstate').textContent = `Could not load: ${e.message}`; });
	return box;
}

// this chat's own system prompt (Ben, 2026-11-19; lib/prompts.mjs): added after the segments of its kind, read when its
// process starts; a running chat starts afresh (same conversation) at its next message
const KIND_NAME = { chat: 'normal chats', convo: 'conversation chats', concierge: 'Concierge chats' };
function chatPromptBox(st) {
	// the shared prompt this chat gets (Ben, 2026-11-19: "the conversationalist mode should also expose its prompt, as well as
	// concierge"): its kind's segments, readable here, edited in Settings (they are shared by every chat of that kind)
	// the concierge's: its base kind's (Normal or Conversation, by conversation mode) and then the Concierge segments
	const kind = st.promptKind || 'chat', kinds = st.promptKinds || [kind], shared = h('div', { class: 'pseg-shared' }, h('div', { class: 'sub' }, 'Checking…'));
	const opened = new Set();
	const editIn = async (id, tab = kind) => { PK.tab = tab; PK.open.add(id); closeSheet(); await appSettingsSheet({ prompts: true }); setTimeout(() => document.querySelector(`#prompt-segs .pseg.open`)?.scrollIntoView({ block: 'start' }), 300); };
	const paint = (r) => {
		const segs = new Map(r.segments.map((x) => [x.id, x])), ks = kinds.map((id) => r.kinds.find((x) => x.id === id)).filter(Boolean);
		const k = ks.at(-1) || r.kinds[0], list = [...new Map(ks.flatMap((kk) => kk.segments.map((id) => [id, kk]))).entries()];
		shared.replaceChildren(...(list.length ? list.map(([id, kk]) => {
			const sg = segs.get(id), open = opened.has(id);
			return h('div', { class: 'pseg' + (open ? ' open' : '') },
				h('div', { class: 'pseg-head' },
					h('button', { type: 'button', class: 'pseg-name', 'aria-expanded': String(open), onclick: () => { open ? opened.delete(id) : opened.add(id); paint(r); } }, h('span', { class: 'pseg-car' }, open ? '▾' : '▸'), h('b', null, sg.name), h('span', { class: 'sub' }, ` ${trunc(sg.text, 70)}`)),
					h('button', { class: 'pill-btn', type: 'button', title: `Edit in Settings: changes every ${kk.name.toLowerCase().replace(/ chats$/, '')} chat`, onclick: () => editIn(id, kk.id) }, 'Edit')),
				open ? h('pre', { class: 'pseg-read' }, sg.text) : '');
		}) : [h('div', { class: 'sub' }, `${k.name} add nothing to Claude Code's own prompt.`)]));
	};
	api('GET', '/api/prompts').then(paint, (e) => shared.replaceChildren(h('div', { class: 'sub' }, `Could not read it (${e.message}).`)));
	const box = h('textarea', { class: 'field mono-edit', id: 'chat-prompt', rows: 5, maxlength: '20000', spellcheck: 'false', 'aria-label': 'This chat\'s own prompt', placeholder: 'Extra instructions for this chat only, e.g. "Answer in Spanish" or "This chat is about the NAS".' }, st.systemPrompt || '');
	const save = h('button', { class: 'btn go sm', type: 'button', disabled: true }, 'Save');
	let saved = st.systemPrompt || '';
	box.addEventListener('input', () => { save.disabled = box.value.trim() === saved.trim(); });
	const go = async () => { save.disabled = true; try { await api('PATCH', `/api/sessions/${st.id}`, { systemPrompt: box.value }); saved = box.value; toast('Saved. Claude gets it from your next message.'); } catch (e) { fail(e); save.disabled = false; } };
	save.onclick = go;
	box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!save.disabled) go(); } });
	return [h('div', { class: 'sub mb-1' }, `Shared by all ${KIND_NAME[kind] || 'chats'} (Settings → System prompts):`), shared,
		h('div', { class: 'sub mt-3 mb-2' }, 'This chat only, added after the shared part:'),
		box, h('div', { class: 'row mt-1' }, save)];
}
let VSP = null; const vaultMod = () => (VSP ||= import('/js/vault-sheet.js').then((m) => m.initVaultSheet({ openSheet }), (e) => { VSP = null; throw e; })); // Secrets for this chat: loaded on first use
function settingsSheet(focusName) { // true: F2, the name field; anything else: the current model is focused. The model list is always open (Ben 2026-12-02: no two-tap model picker)
	const st = S.status; if (!st) return;
	const patch = async (body, after, undo) => { try { await api('PATCH', `/api/sessions/${st.id}`, body); after?.(); loadSessions(); } catch (e) { undo?.(); fail(e); } }; // undo: put back what was drawn before the save (audit DPGE-1: a failed effort save left the knob on the unsaved stop)
	const row = S.sessions.find((s) => s.id === st.id);
	// the name commits on Enter (and closes) or on leaving the field (stays open): there is no Rename button any more (Ben 2026-12-02, design review P2-2)
	let named = $('title').textContent;
	const commitName = async (andClose) => { const t = title.value; if (!t.trim() || t === named) { if (andClose) closeSheet(); return; } const was = named; named = t; try { await api('PATCH', `/api/sessions/${st.id}`, { title: t }); if (andClose) closeSheet(); loadSessions(); } catch (e) { named = was; fail(e); } }; // a failed save can be tried again
	const title = h('input', { class: 'field', type: 'text', value: named, 'aria-label': 'Chat name', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); commitName(true); } }, onchange: () => commitName(false) });
	// Rows come from Claude Code itself (ChatManager.setModels); the short list shows only before the first session has ever booted.
	const models = (S.models.length ? S.models : [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' }]).filter((m) => !(st.machine && m.local)); // a local model runs on this server only: not for a chat on a paired machine (issue #46)
	const onModel = pickedModel(models, st);
	// Claude Code lists the current generation by alias first (default, opus, …, haiku) and then older models by full id
	const haiku = models.findIndex((m) => m.value === 'haiku');
	const olderFrom = haiku >= 0 && haiku < models.length - 1 ? haiku + 1 : Infinity;
	/* Model and effort by keyboard (Ben, 2026-11-17: "make model selection dialogue keyboard navigable and make the effort a horizontal
	   slider a la the CLI. is there ultracode?"). A pending choice: ↑↓ pick the model, ←→ move the effort slider (its stops follow the
	   picked model), U turns ultracode on/off, Enter applies all of it and closes, Esc closes without. With a mouse each tap applies at once. */
	// cur.model null when the session's model is not in the list: then any row is a change (a tap always sent the model before)
	const cur = { model: onModel >= 0 ? models[onModel].value : null, effort: st.effort || 'default', ultracode: Boolean(st.ultracode) };
	// pend.want is the effort he chose (or the session's); pend.effort is that fitted to the pending model's stops, so browsing
	// the list never lowers it for good
	const pend = { ...cur, want: cur.effort };
	const apply = () => { const b = {}; if (pend.model !== cur.model) b.model = pend.model; if (pend.effort !== cur.effort) b.effort = pend.effort; if (pend.ultracode !== cur.ultracode) b.ultracode = pend.ultracode; if (Object.keys(b).length) patch(b, closeSheet); else closeSheet(); };
	const modelList = radioList('Model', models.map((m, i) => ({ value: m.value, name: m.name, desc: m.description, on: i === onModel, older: i >= olderFrom })), (m) => { pend.model = m.value; apply(); });
	const rowOf = (v) => models.find((m) => m.value === v) || (v == null ? models[0] || {} : {}); // an unlisted model: the first row's levels, as before
	// a model Claude Code lists without levels (Haiku) takes none; before the first boot the SDK's five
	const levelsOf = (m) => m.noEffort ? [] : m.efforts?.length ? m.efforts : S.models.length ? [] : ['low', 'medium', 'high', 'xhigh', 'max'];
	const EFF = ['low', 'medium', 'high', 'xhigh', 'max'], effName = (l) => l === 'default' ? 'Default' : l === 'xhigh' ? 'Extra high' : l.charAt(0).toUpperCase() + l.slice(1);
	const effBox = h('div', { class: 'effbox' });
	const stops = () => { const lv = levelsOf(rowOf(pend.model)); return lv.length ? ['default', ...lv] : []; };
	// the session's own model and effort untouched: shown as they are, never "fixed" behind his back (the SDK maps an unsupported level itself)
	const fit = () => { const s = stops(); if (!s.length || (pend.model === cur.model && pend.want === cur.effort)) { pend.effort = pend.want; return; } if (s.includes(pend.want)) { pend.effort = pend.want; return; } const w = EFF.indexOf(pend.want); pend.effort = [...s].reverse().find((l) => l !== 'default' && EFF.indexOf(l) <= w) || 'default'; };
	const setEff = (l) => { pend.want = pend.effort = l; };
	const pick = (l) => { if (pend.model !== cur.model || l === cur.effort) { setEff(l); paintEff(); return; } patch({ effort: l }, () => { cur.effort = l; setEff(l); paintEff(); }, () => paintEff()); }; // a stop picked by pointer: at once on the chat's own model (a failed save puts the knob back), else pending like ←→
	const paintEff = (focus) => {
		// the box is rebuilt: whatever in it had focus (the slider, a stop, the switch) gets it back
		const a = document.activeElement, had = a && effBox.contains(a) ? (a.closest('.ultra') ? 'ultra' : 'slider') : null;
		focus = focus === true ? 'slider' : focus || had;
		fit(); const s = stops(), i = Math.max(0, s.indexOf(pend.effort)), dirty = pend.model !== cur.model || pend.effort !== cur.effort || pend.ultracode !== cur.ultracode;
		const slider = s.length ? h('div', { class: 'effslider', role: 'slider', tabindex: '0', 'aria-label': 'Effort', 'aria-valuemin': '0', 'aria-valuemax': String(s.length - 1), 'aria-valuenow': String(i), 'aria-valuetext': effName(s[i]), style: `--n:${s.length - 1};--i:${i}` },
			h('div', { class: 'efftrack' }, h('i', { class: 'efffill' }), s.map((l, k) => h('button', { type: 'button', tabindex: '-1', class: 'effstop' + (k <= i ? ' lit' : '') + (k === i ? ' on' : ''), title: effName(l), 'aria-label': effName(l), style: `--k:${k}`, onclick: (e) => { if (!e.detail) pick(l); } }))), // a pointer's tap is the slider's pointerup below; this is for a screen reader's click (detail 0)
			h('div', { class: 'efflabels' }, s.map((l, k) => h('span', { class: k === i ? 'on' : '', style: `--k:${k}` }, effName(l))))) : h('div', { class: 'sub' }, 'This model has no effort setting.');
		if (s.length > 1) { // drag sideways (or tap) anywhere on the track: the knob follows the pointer, the choice applies on release
			// audit DPGE-1 (2026-12-23): a finger or pen decides after SLOP px: sideways = the slider's drag; vertical = the sheet's scroll or pull down, saves nothing; no move = a tap on that stop. A mouse drags from the press
			const track = slider.querySelector('.efftrack'), stopEls = [...track.querySelectorAll('.effstop')], SLOP = 8;
			const at = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(s.length - 1, Math.round((e.clientX - r.left) / Math.max(r.width, 1) * (s.length - 1)))); };
			let drag = -1, g = null; // g: this press: its pointer, start point and axis ('x' the slider's, 'y' a scroll or the sheet's, null not yet known: a tap so far)
			const show = (k) => { drag = k; slider.style.setProperty('--i', k); stopEls.forEach((b, j) => { b.classList.toggle('lit', j <= k); b.classList.toggle('on', j === k); }); slider.querySelectorAll('.efflabels span').forEach((b, j) => b.classList.toggle('on', j === k)); };
			const take = (e) => { g.ax = 'x'; try { slider.setPointerCapture(e.pointerId); } catch {} slider.focus({ preventScroll: true }); show(at(e)); };
			const drop = () => { g = null; if (drag >= 0) { drag = -1; paintEff(); } };
			slider.addEventListener('pointerdown', (e) => { if (e.button || g) return; g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, ax: null }; if (e.pointerType === 'mouse') take(e); });
			slider.addEventListener('pointermove', (e) => { if (!g || e.pointerId !== g.id) return; if (!g.ax) { const dx = e.clientX - g.x0, dy = e.clientY - g.y0; if (Math.hypot(dx, dy) < SLOP) return; if (Math.abs(dy) > Math.abs(dx)) { g.ax = 'y'; return; } take(e); } if (g.ax === 'x') show(at(e)); });
			slider.addEventListener('pointerup', (e) => { if (!g || e.pointerId !== g.id) return; const ax = g.ax; if (ax === 'y' || $('sheet').classList.contains('dragging')) { drop(); return; } g = null; if (!ax) { slider.focus({ preventScroll: true }); show(at(e)); } drag = -1; pick(s[at(e)]); }); // a tap shows its stop at once
			slider.addEventListener('pointercancel', (e) => { if (g && e.pointerId === g.id) drop(); }); // the browser took the touch for a scroll
		}
		const ultra = h('button', { type: 'button', class: 'ultra' + (pend.ultracode ? ' on' : ''), role: 'switch', 'aria-checked': String(pend.ultracode), title: 'U', onclick: (e) => {
				if (!e.detail) { pend.ultracode = !pend.ultracode; paintEff('ultra'); return; } // Space by keyboard: pending, like U
				const want = !cur.ultracode; patch({ ultracode: want }, () => { cur.ultracode = pend.ultracode = want; paintEff(); }); } }, // a tap applies at once
			h('span', { class: 'sw' }), h('b', null, 'Ultracode'), h('span', { class: 'od' }, 'Claude plans and runs multi-agent workflows on its own, at any effort. Uses far more tokens.'));
		effBox.replaceChildren(slider, ultra, dirty ? h('div', { class: 'effpend' }, h('kbd', null, '↵'), ' applies ', [pend.model !== cur.model ? rowOf(pend.model).name || pend.model : null, pend.effort !== cur.effort ? effName(pend.effort) + ' effort' : null, pend.ultracode !== cur.ultracode ? (pend.ultracode ? 'ultracode on' : 'ultracode off') : null].filter(Boolean).join(', '), ' · Esc cancels') : ''); // replaceChildren draws null as the text "null"
		if (focus) (effBox.querySelector(focus === 'ultra' ? '.ultra' : '.effslider') || effBox.querySelector('.ultra'))?.focus();
	};
	const step = (d) => { const s = stops(); if (!s.length) return; const i = Math.max(0, s.indexOf(pend.effort)); setEff(s[d === 'home' ? 0 : d === 'end' ? s.length - 1 : Math.max(0, Math.min(s.length - 1, i + d))]); };
	const keys = (e, inSlider) => {
		if (e.altKey || e.ctrlKey || e.metaKey || e.target.tagName === 'SUMMARY') return; // Enter/Space on "Older models" opens it
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1); paintEff(inSlider); }
		else if (inSlider && (e.key === 'Home' || e.key === 'End')) { e.preventDefault(); step(e.key === 'Home' ? 'home' : 'end'); paintEff(true); }
		else if (e.key === 'u' || e.key === 'U') { e.preventDefault(); pend.ultracode = !pend.ultracode; paintEff(inSlider ? 'slider' : e.target.closest('.ultra') ? 'ultra' : null); return; }
		else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!inSlider) { const v = document.activeElement?.dataset?.value; if (v) pend.model = v; } apply(); }
	};
	modelList.addEventListener('keydown', (e) => keys(e, false));
	effBox.addEventListener('keydown', (e) => { if (e.target.closest('.effslider')) keys(e, true); else if (e.key === 'u' || e.key === 'U' || e.key === 'Enter') keys(e, false); }); // Enter on the switch applies everything too
	// ↑↓ in the list moves the pending model with the focus, so the slider shows that model's stops
	let first = cur.model == null; // ⌃M focuses the first row of an unlisted model's sheet: that is not a pick
	modelList.addEventListener('focusin', (e) => { if (first) { first = false; return; } const v = e.target.dataset?.value; if (v && v !== pend.model) { pend.model = v; for (const b of modelList.querySelectorAll('.optc')) { const on = b.dataset.value === v; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } paintEff(); } });
	paintEff();
	const modeList = radioList('Permission level', Object.entries(MODES).map(([k, m]) => ({ value: k, name: m.name, desc: m.desc, on: st.mode === k })), (m) => patch({ mode: m.value }, closeSheet));
	const ctxLine = st.context ? contextView(st.context, st.compact) : [h('div', { class: 'sub' }, 'Shows after the first reply.')];
	const sheetNav = (pt) => { const nav = branchNav(pt, S.branches.here); nav.addEventListener('click', () => closeSheet(), true); return nav; }; // switching closes the sheet
	const lbl = (t) => h('div', { class: 'rowlbl' }, t), proj = row?.project || S.projectName || 'Home';
	openSheet(h('div', { class: 'setsheet' },
		h('h2', null, 'This chat'),
		// first in the list (Ben's task board, 2026-12-05); a computer's window only: a phone has no second window and a popped-out chat is one already
		(fine || appWindows()) && !POPOUT ? h('div', { class: 'row popoutrow' }, h('button', { class: 'btn sm', type: 'button', id: 'sheet-popout', title: `Pop out this chat (${/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌃' : 'Alt+'}O)`, onclick: () => { closeSheet(); popOut(st.id); } }, icon('popout', 18), 'Pop out into its own window')) : null,
		// the name field with Auto-rename beside it (Ben, 2026-12-02: no Rename button; Enter or leaving the field commits). Auto-rename is
		// /rename with no words: Haiku names the chat from a summary of all of it (composer.js renameChat)
		h('div', { class: 'namerow' }, title,
			h('button', { class: 'btn sm autoname', type: 'button', title: 'Name it from the chat', 'aria-label': 'Auto-rename: name it from the chat', onclick: () => { closeSheet(); renameChat(st.id); } }, '✦')),
		h('h3', null, 'Model', h('small', null, `${CTRL}M · ↑↓ model · ←→ effort · U ultracode · ↵ apply`)), modelList,
		h('h3', null, 'Effort'), effBox,
		lbl('Organise'),
		h('div', { class: 'row chatbtns' },
			h('button', { class: 'btn sm', type: 'button', onclick: () => patch({ pinned: !row?.pinned }, closeSheet) }, icon('pin', 18), row?.pinned ? 'Unpin' : 'Pin'),
			h('button', { class: 'btn sm', type: 'button', title: 'Move this chat to another folder or account', onclick: () => moveSheet(st) }, icon('move', 18), 'Move'),
			h('button', { class: 'btn sm', type: 'button', title: kl('A group in the chat list for this folder (⌃⇧P)'), onclick: () => { closeSheet(); togglePinProject(proj); } }, icon('pin', 18), S.pinnedProjects.includes(proj) ? 'Unpin project' : 'Pin project'),
			h('button', { class: 'btn sm', type: 'button', title: kl('File it in one of your sidebar sections (⌃⇧M)'), onclick: () => { closeSheet(); moveToSection(S.sessions.find((x) => x.id === st.id) || { id: st.id, title: st.title, project: st.project }); } }, icon('outline', 18), (() => { const sec = S.sections?.find((x) => x.id === S.sessions.find((y) => y.id === st.id)?.section); return sec ? `Section: ${sec.name}` : 'Section'; })()),
			st.archived && !S.sessions.some((x) => x.id === st.id)
				? h('button', { class: 'btn sm', type: 'button', onclick: () => { closeSheet(); unarchive({ id: st.id, title: $('title').textContent }); } }, icon('archive', 18), 'Unarchive')
				: h('button', { class: 'btn sm', type: 'button', onclick: () => { closeSheet(); archive(row || { id: st.id, title: $('title').textContent }); } }, icon('archive', 18), 'Archive')),
		h('div', { class: 'mlist' }, markRow(st.id)),
		st.pendingMove ? h('div', { class: 'row pendmove' }, h('span', { class: 'sub' }, `→ ${st.pendingMove.project}${st.pendingMove.account !== st.account ? ` (${st.pendingMove.account})` : ''} after this turn`),
			h('button', { class: 'btn sm', type: 'button', onclick: () => { closeSheet(); cancelMove(st); } }, 'Cancel move')) : null,
		lbl('Open'),
		h('div', { class: 'row chatbtns' },
			h('button', { class: 'btn sm', type: 'button', title: 'A copy of this chat to carry on from', onclick: async () => { try { const r = await api('POST', `/api/sessions/${st.id}/fork`, {}); closeSheet(); await loadSessions(); go(`#/s/${r.id}`); toast('Forked. This is the copy.'); } catch (e) { fail(e); } } }, icon('fork', 18), 'Fork'),
			h('button', { class: 'btn sm', type: 'button', title: `Files (${CTRL}E)`, onclick: () => { closeSheet(); toggleFiles(); } }, icon('files', 18), 'Files'),
			h('button', { class: 'btn sm', type: 'button', title: kl('A shell in this chat\'s folder and account (⌃` toggles the terminal, ⌃⇧` opens a new one)'), onclick: () => { closeSheet(); openTermHere(st.id); } }, icon('terminal', 18), 'Terminal'), st.machine ? h('button', { class: 'btn sm', type: 'button', title: `Open this chat's folder on ${st.machineName} in VS Code`, onclick: () => { closeSheet(); import('/js/machine-code.js').then((c) => c.openInCode({ id: st.machine, name: st.machineName }, { path: st.cwd }, { desktop: fine, settings: openSheet }), fail); } }, icon('vscode', 18), 'VS Code') : null,
			h('button', { class: 'btn sm', type: 'button', title: 'Dock a desktop beside this chat: one it started, another one running here, or one of your tunnel machines', onclick: () => deskSheet(st)?.catch?.(fail) }, icon('desktop', 18), 'Desktop'),
			h('button', { class: 'btn sm', type: 'button', title: kl(st.meeting ? 'Close the meeting transcript (no summary; the transcript is kept) (⌥⇧T)' : 'Meeting mode: a live transcript of a call (mic and/or call audio) that Claude sees with each message (⌥⇧T)'), onclick: () => { closeSheet(); toggleMeeting(); } }, icon('meeting', 18), st.meeting ? 'End meeting' : 'Meeting'),
			// Notifications and Meeting are only here (the top bar has no icon for them: phones 2026-11-30, desktop 2026-12-04); Files is
			// here and, on desktop, in the top bar too (Ben, 2026-11-30: "on mobile, the top bar is too cluttered")
			h('button', { class: 'btn sm', type: 'button', title: 'The secrets this chat may use, what it used them for, and revoke', onclick: () => vaultMod().then((m) => m.vaultSheet(st), fail) }, icon('lock', 18), 'Secrets'),
			h('button', { class: 'btn sm', type: 'button', title: 'When this chat notifies you, and mute it for a while', onclick: () => bellSheet()?.catch(fail) }, icon($('bell')?.classList.contains('dim') ? 'bellOff' : 'bell', 18), $('bell')?.classList.contains('dim') ? 'Notifications · off' : 'Notifications')), // the bar's crossed-out bell, which a phone no longer shows
		st.wakeList?.length ? h('div', { class: 'wakesec' }, lbl('Wake-ups'), wakeCards(st.id, st.wakeList)) : null, // what this chat set wake_me for: when, what it says, Cancel (js/wake-marks.js, 2026-12-11)
		lbl('Share'), shareSection(st),
		followingBox(st),
		// the chat's branches live here and on the branched message; the strip under the header shows only on a branch itself
		(S.branches?.points || []).length ? h('div', { class: 'brsec' }, h('h3', null, 'Branches'), ...S.branches.points.map((pt) => h('div', { class: 'brrow' }, h('span', { class: 'brico' }, '⑂'), h('span', { class: 'brtxt' }, `Branch at message ${pt.k + 1}`), sheetNav(pt)))) : null,
		h('h3', null, 'Permission level'), modeList,
		h('h3', null, 'System prompt'), chatPromptBox(st),
		h('h3', null, 'Context'), ctxLine, compactSection(st), // Auto-compact at, Compact now, Compact and keep a summary note (js/compaction.js)
		st.bgTasks.length ? [h('h3', null, 'Running in the background'), st.bgTasks.map((t) => h('div', { class: 'opt' }, h('span', { class: 'ol' }, h('b', null, t.description || t.type), h('span', null, t.type === 'local_bash' ? 'shell command' : t.type === 'local_agent' ? 'subagent' : t.type)), t.type === 'local_agent' ? h('button', { class: 'pill-btn', type: 'button', onclick: () => subagentSheet(st.id, t) }, 'Open') : t.hasOutput ? h('button', { class: 'pill-btn', type: 'button', onclick: () => taskOutputSheet(st.id, t) }, 'Output') : null, h('button', { class: 'pill-btn', type: 'button', onclick: async (e) => { e.target.disabled = true; await api('POST', `/api/sessions/${st.id}/stop-task`, { taskId: t.id }).catch(fail); closeSheet(); } }, 'Stop')))] : null,
		h('div', { class: 'row more' },
			h('button', { class: 'btn sm', type: 'button', disabled: Boolean(st.restartWanted), title: 'Loads new settings, MCP servers, plugins and skills. The conversation stays.', onclick: () => import('/js/restart-claude.js').then((m) => m.restartClaude(st.id)).then(closeSheet, fail) }, icon('refresh', 18), st.restartWanted ? 'Restarts when done' : 'Restart Claude'),
			h('button', { class: 'btn sm', type: 'button', disabled: !st.awake || st.state !== 'idle' || st.bgTasks.length > 0 || st.tasks?.some((t) => t.background), onclick: () => api('POST', `/api/sessions/${st.id}/sleep`, {}).then(closeSheet, fail) }, icon('sleep', 18), 'Sleep now')),
		h('div', { class: 'sub mt-3' }, `Chat id ${st.id.slice(0, 8)} · claude --resume ${st.id}`)
	));
	// every way in (⌃M, a tap on the header, /model) puts the focus on the current model, so ↑↓ ←→ U ↵ work at once (2026-11-17:
	// only ⌃M did; opened from the header the sheet itself had the focus and the arrows just scrolled it)
	requestAnimationFrame(() => { if (!$('sheet').hidden && $('sheet').contains(modelList)) { if (focusName === true) { title.focus(); title.select(); } else modelList.querySelector('.optc[tabindex="0"]')?.focus(); } }); // scrolls an older model into view
}

function messageSheet(userUuid, text, opts = {}) {
	const acts = messageActions(userUuid, text, opts), links = h('div', { class: 'msglinks' });
	openSheet(h('div', null, h('h2', null, 'Your message'), h('div', { class: 'think scroll-short' }, trunc(text, 600)),
		acts.map((a) => optBtn(false, a.label, a.desc, a.run)), links,
		acts.length === 1 ? h('div', { class: 'sub mt-2' }, 'Commands cannot be rewound to.') : null));
	// links to this message (js/item-links.js): added as soon as the module is in (the first time a moment after the sheet opens)
	if (userUuid && !opts.command && S.current) itemMod().then((m) => { if (links.isConnected) links.replaceChildren(...m.linkActions(S.current, userUuid, { title: () => $('title').textContent }).map((a) => optBtn(false, a.name, a.desc, () => { closeSheet(); a.run(); }))); }, () => {});
}
/* The transcript's item menu (Ben, 2026-12-10: links to one message, public and private; js/item-links.js loads on first use): a reply's
   ⋯ button (shown with its pin and read-aloud buttons), a right-click on a reply or on a step's head (none with text selected, on a link or
   with Shift: the browser's own menu), the menu key, and a long press on a step's head on a touch screen. His own messages keep their sheet
   (right-click / long press, messageSheet above), which lists the same links. */
let ILM = null; const itemMod = () => (ILM ||= import('/js/item-links.js').catch((e) => { ILM = null; throw e; }));
// one reply or one file on a public link of its own (js/share-sheet.js shareItemFlow): from a reply's menu, or a 'share-item' event (the file viewer's header and the files pane's menu, js/viewer.js)
const shareItem = (req) => shareMod().then((m) => m.shareItemFlow(req, { openSheet, closeSheet }), fail);
document.addEventListener('share-item', (e) => { if (e.detail?.kind === 'file' && typeof e.detail.path === 'string') shareItem({ kind: 'file', path: e.detail.path, session: S.current || undefined }); });
const itemExtra = (el, ref, kind) => (kind === 'reply' ? [{ name: 'Share this reply publicly\u2026', desc: 'A public link to this one reply alone, checked for secrets first', run: () => shareItem({ kind: 'reply', session: S.current, ref }) }] : []);
const itemMenu = (el) => itemMod().then((m) => m.itemMenu(el, { S, keyList, closeSheet, title: () => $('title').textContent, extra: itemExtra }), fail);
const itemOf = (t) => (t.closest?.('#log') && !t.closest('a, input, textarea, .user, .card') ? t.closest('.prose[data-pin]') || t.closest('.step[data-step] > .shead')?.parentElement : null);
{
	let lp = 0, lx = 0, ly = 0, swallow = 0;
	const stopLp = () => { clearTimeout(lp); lp = 0; };
	document.addEventListener('click', (e) => {
		if (Date.now() < swallow && e.target.closest?.('#log .step > .shead, #sheet')) { e.preventDefault(); e.stopPropagation(); swallow = 0; return; } // the press that opened the menu is not also a tap
		const b = e.target.closest?.('#log .prose > .mmore'); if (!b) return;
		e.preventDefault(); e.stopPropagation(); itemMenu(b.parentElement);
	}, true);
	document.addEventListener('contextmenu', (e) => { if (e.shiftKey || String(getSelection())) return; const el = itemOf(e.target); if (!el) return; e.preventDefault(); if (Date.now() < swallow) return; itemMenu(el); });
	document.addEventListener('pointerdown', (e) => {
		stopLp(); if (e.pointerType === 'mouse') return;
		const el = e.target.closest?.('#log .step[data-step] > .shead')?.parentElement; if (!el) return;
		lx = e.clientX; ly = e.clientY; lp = setTimeout(() => { lp = 0; swallow = Date.now() + 800; navigator.vibrate?.(8); itemMenu(el); }, 550);
	}, true);
	document.addEventListener('pointermove', (e) => { if (lp && Math.hypot(e.clientX - lx, e.clientY - ly) > 10) stopLp(); }, true);
	for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, stopLp, true);
}


return { renameSheet, projectSheet, newChat, thoughtSheet, settingsSheet, messageSheet };
}

/* The files pane's Following section (Ben, 2026-11-30, task board: "each chat should list followed chats in side explorer"), here and not
   in a module of its own because the page was at its request budget (test/perf budgets.json; one more file = one more request on every
   load), and beside the settings sheet's own Following list. Called by viewer.js (initViewer), which hands in S, the wide-screen query,
   go(), the pane's fSection() and paneAfter(), and changed() (re-checks the pane's chat parts, pinsFollow()). Does nothing at load. */
export function initFilesFollowing(ctx) {
const { S, wide, go, fSection, paneAfter, changed } = ctx; // paneAfter(): after a row's switch, the files pane again for the new chat (when it has no viewer of its own)
const beside = ctx.beside || (() => wide.matches); // the chat stays in sight beside the pane: a wide screen, or a phone's split view
/* The chats this chat follows (Ben, 2026-11-30, task board: "each chat should list followed chats in side explorer"): a Following
   section under Pinned, from the follow records its status already carries (`status.follows`, lib/follows.mjs), only those that are
   on and not ended, one row per chat (newest record wins). A row opens that chat in place (the pane stays open on a wide screen, closes on a phone); its ✕
   stops following it, like Stop in the chat's settings sheet. Rows have no pane menu (viewer.js leaves .ffollow to the browser's own). No section while the chat follows nothing. */
const chatFollows = () => (S.status && S.status.id === S.current && Array.isArray(S.status.follows) ? S.status.follows : []).filter((r) => r.on && !r.ended);
const FOLLOW_HOW = { dispatch: 'dispatched', new_chat: 'new chat', send_message: 'message sent', manual: 'followed' };
function followRow(r) {
	const id = r.target, name = (id && S.sessions.find((x) => x.id === id)?.title) || r.title || (id ? 'A chat' : 'Waiting for its chat');
	const sub = r.last?.text ? trunc(r.last.text, 120) : FOLLOW_HOW[r.tool] || 'followed';
	const stop = h('span', { class: 'fhide fstop', role: 'button', tabindex: -1, title: 'Stop following it', 'aria-label': 'Stop following ' + name }, icon('close', 14));
	stop.addEventListener('click', (e) => {
		e.preventDefault(); e.stopPropagation();
		// every live record for this chat (a card's record gets its chat later, so two can point at one chat), not only the row's newest
		const ids = chatFollows().filter((x) => r.target ? x.target === r.target : x.card === r.card).map((x) => x.id);
		Promise.all(ids.map((fid) => api('PATCH', `/api/follows/${fid}`, { stop: true }))).then(() => {
			if (Array.isArray(S.status?.follows)) S.status.follows = S.status.follows.map((x) => ids.includes(x.id) ? { ...x, on: false, ended: 'stopped' } : x);
			changed(); toast('Stopped following it.');
		}, fail);
	});
	const body = [id ? identicon(id) : h('span', { class: 'ident' }), h('span', { class: 'fnm' }, h('span', { class: 'vn' }, trunc(name, 80)), h('span', { class: 'fwhere' }, sub)), h('span', { class: 'ftags' }, stop)];
	if (!id) return h('div', { class: 'vrow frow ffollow', tabindex: -1, 'data-q': name + ' ' + sub, title: 'Its chat starts when the card is picked up' }, ...body);
	const a = h('a', { class: 'vrow frow ffollow', href: '/#/s/' + id, 'data-route': '#/s/' + id, 'data-chat': id, 'data-q': name + ' ' + sub, title: 'Open ' + name }, ...body);
	// switches in place: on a wide screen the pane stays open and shows that chat's files (filesFollow()), on a phone it closes;
	// a modified click is left to the browser (new tab), like the document's data-route handler, which would close the pane
	a.addEventListener('click', (e) => { if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; e.preventDefault(); e.stopPropagation(); const keep = beside(); go('#/s/' + id); if (keep) paneAfter(); });
	return a;
}
function followSection() {
	const seen = new Set(), list = [...chatFollows()].sort((a, b) => (b.at || 0) - (a.at || 0)).filter((r) => { const k = r.target || 'card:' + r.card; if (seen.has(k)) return false; seen.add(k); return true; });
	if (!list.length) return h('div', { class: 'ffolwrap', hidden: true });
	const sec = fSection('follows', 'Following', list, followRow, '', 'vdir');
	sec.classList.add('ffollows');
	return sec;
}
return { followSection, chatFollows };
}

/* The files pane's Side chats section (Ben, 2026-12-05, task board: "Keep side chats saved so they can be recalled later from the file explorer
   sidebar, listed under the chat they came from"): the open chat's /btw side chats (lib/sidechats.mjs, GET /api/sessions/:id/sides), newest
   first, after Meetings. A row shows that side chat in the card above the message box again (btwOpen, js/btw.js; on a phone the pane closes).
   Called by viewer.js with S, the pane's fSection(), closeViewer(), beside() and changed(). Nothing at load, no polling: loaded when the pane
   draws and when js/btw.js says a side chat started (`changed()`, handed over by app.js as sidesChanged). No section while the chat has none.
   Since 2026-12-18 the card is a bottom shade that can be hidden: the section's heading has Show / Hide (btwShade, js/btw.js; Show closes the
   pane on a phone), and the row on show is marked "showing" (aria-current). js/btw.js says when it hides or shows, so the pane repaints. */
export function initFilesSides({ S, fSection, closeViewer, beside, changed, btwOpen, btwShade }) {
	let sid = '', list = [], seq = 0;
	const WHAT = { running: 'working', requires_action: 'needs you' };
	// the side chat shade (js/btw.js, not loaded here): on screen now, and which side chat it shows (its localStorage btw-open)
	const onShow = () => { const b = document.getElementById('btw'); return b && !b.hidden && !b.classList.contains('btw-out') ? b : null; }; // .btw-out: sliding away
	const showing = () => { if (!onShow()) return ''; try { return (JSON.parse(localStorage.getItem('btw-open') || '{}') || {})[S.current] || ''; } catch { return ''; } };
	function row(x, on) {
		const q = trunc(String(x.question || 'Side chat').replace(/\s+/g, ' '), 80), sub = [on ? 'showing' : '', ago(x.last), WHAT[x.state], x.preview ? trunc(x.preview, 90) : ''].filter(Boolean).join(' · ');
		const a = h('button', { type: 'button', class: 'vrow frow ffollow fside' + (on ? ' on' : ''), 'aria-current': on ? 'true' : null, 'data-side': x.id, 'data-q': q + ' ' + sub + ' side chat btw', title: 'Show this side chat in the shade above the message box' },
			h('span', { class: 'fnm' }, h('span', { class: 'vn' }, q), h('span', { class: 'fwhere' }, sub)));
		a.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); btwOpen(x.id); if (!beside()) closeViewer(); });
		return a;
	}
	function load() {
		const id = S.current, n = ++seq; if (!id) { sid = ''; list = []; return; }
		api('GET', `/api/sessions/${id}/sides`).then((d) => { if (n !== seq || id !== S.current) return; sid = id; list = d.sides || []; changed(); }).catch(() => {});
	}
	return {
		changed() { if (document.querySelector('.fchat')) load(); }, // js/btw.js: a side chat started (through app.js sidesChanged)
		section() {
			if (!list.length || sid !== S.current) return h('div', { class: 'fsidewrap', hidden: true });
			const on = showing(), sec = fSection('sides', 'Side chats', list, (x) => row(x, x.id === on), '', 'vdir'); sec.classList.add('fsides');
			// Show / Hide the shade (Ben, 2026-12-18: "should be able to hide and reopen from the file view sidebar"); kept per device by btw.js
			const vis = Boolean(onShow()), tog = h('button', { type: 'button', class: 'btn-ghost btn-sm fsidetog', 'aria-pressed': String(vis), title: kl(vis ? 'Hide the side chat shade (⌥⇧B)' : 'Show the side chat shade above the message box (⌥⇧B)') }, icon(vis ? 'chevDown' : 'chevUp', 16), vis ? 'Hide' : 'Show');
			tog.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); btwShade(!vis); if (!vis && !beside()) closeViewer(); });
			sec.querySelector('.fsech')?.append(tog); return sec;
		},
		load,
	};
}
