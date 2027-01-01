/* Keyboard shortcuts: the one list of them, the sheet that shows it, and the keys added with it (Ben's task board, 2026-12-14: "Make
   sure keyboard shortcuts are assigned for every action in build, and that the whole UI is keyboard navigable on all platforms ...
   Include a shortcut reference"). The full reference with the per-view keys is docs/features/keyboard-shortcuts.md; keep the two true.

   The sheet (? when not typing, ⌃/ from anywhere, App Settings → Show shortcuts): a filter box over every shortcut, grouped. ↑↓ walk
   it, Enter RUNS the highlighted one when it is an action (so the list is also a way to do anything by name), Esc closes. Under the
   shortcuts it lists "Buttons on this screen": every labelled button the current view shows (the top bar, the viewer's header, a
   page's header, the sidebar's foot), so an action with no key of its own is still two keys away: ⌃/, type its name, Enter.

   Keys added here (each guarded off a terminal and a remote desktop, which own their keys):
     ⌥⇧J Jobs · ⌥⇧D Desktops · ⌥⇧E Meetings · ⌥⇧P Projects · ⌥⇧A Agents (again: back, as the sidebar's buttons do) · ⌥⇧V the Vault
     ⌥⇧B the side chat shade (js/btw.js) hidden / shown (2026-12-18) · ⌥⇧U attach a file · ⌥⇧C copy the last reply · ⌥⇧L into the transcript (↑↓ PgUp PgDn Home End scroll, Esc back) · ⌥Z the toast's
     button (Undo) · ↑ in the empty message box onto a waiting approval card's buttons, ⌃D there denies it.
   Then (Ben, same day: "audit menu nav and focus switching. link selection in transcript via keyboard"):
     ⌥⇧K the links in this chat: every link, file path and file preview in the transcript, newest first, as a filterable list; Enter
       scrolls to it and opens it (⌥Enter: to it only, focused, so ⌘Enter / ⌥Enter / Tab go on from there).
     F6 / ⇧F6 the next / previous area (⌥⇧R the next, for a browser that keeps F6 for itself): the sidebar's list, the chat's
       top bar, the transcript, the message box, the file viewer or files pane; on another page (board, jobs…) that page instead of
       the chat's three. Each area gets the focus on its natural spot (the current row, the title, the transcript, the box).
     ⌥Enter (and ⇧F10 on a Mac, which has no menu key; other systems send their own) on any focused element that is not a text field:
       its right-click menu, by a contextmenu event at it. Every menu build has is a right-click one too (a reply, a tool step, a
       file in the pane, a card, a meeting, a stashed text, a chip), so each is reachable from the keyboard. The menus themselves are
       keyboard lists (js/keylist.js: ↑↓ Home End, Enter, 1–9, Esc, focus back to where it was).
   Keys are read by e.code (a Mac's ⌥ letters type symbols). Nothing runs at load: initShortcuts(ctx) installs the listeners. */
import { h, toast, fail, api, $ } from '/js/core.js'; import { kl, letter, layoutChar } from '/js/keys.js'; // kl: the labels in Mac symbols here, Ctrl+ / Alt+ / Shift+ off a Mac (js/keys.js)

export function shortcutGroups(MAC) {
	const ALT = '⌥', C = '⌃', A = (k) => `⌥⇧${k}`; // written with the Mac's symbols; the sheet shows them through kl()
	return [
		{ name: 'Anywhere', rows: [
			['?  ⌃/', 'These shortcuts (⌃/ works while typing too); Enter runs the highlighted one', 'keys'],
			[MAC ? '⌘K' : '⌃K', 'Quick thought and search: find chats, projects, files and meetings (↓ Enter opens, Tab its actions, ⌘Enter does the chosen action and opens that chat in its own window)', 'quick'],
			[`${C}⇧N  ${ALT}⇧N`, 'New window: build on its home screen in a tabless window of its own (start or pick a chat there)', 'newwin'],
			[`${C}N  ${ALT}N`, 'New chat in a project', 'newchat'],
			[`${C}G  ${C}⇧F`, 'Search everything: the sidebar search box (chats, files you opened, files Claude touched, meetings)', 'search'],
			[`${C}R`, 'Search all, archived chats too (⌃R in the box toggles)', 'searchall'],
			[`${C},`, 'App settings', 'settings'],
			[`${C}[`, 'Hide / show the sidebar', 'sidebar'],
			[MAC ? '⌘←  ⌘→' : '⌃←  ⌃→', 'Back / forward through the views you opened (in a text box with text, the cursor moves as usual)'],
			['F6  ⇧F6  ' + A('R'), 'Next / previous area: chat list, top bar, transcript, message box, file viewer (or the page you are on)', 'region'],
			[`${ALT}Enter`, 'On anything focused (not a text box): its right-click menu (a reply, a step, a file, a card…)' + (MAC ? '; ⇧F10 too' : '; ⇧F10 and the menu key too')],
			[`${ALT}Z`, 'The button in the message at the bottom of the screen (Undo after an archive, a move, a send)', 'toast'],
			['Esc', 'Close (the file viewer first), then back to the message box'],
		] },
		{ name: 'Pages', rows: [
			[`${C}B`, 'Task board and back (↑↓←→ between cards, ← from the first column into the list)', 'board'],
			[A('J'), 'Scheduled jobs and back (↑↓ between jobs, Enter opens one)', 'jobs'],
			[A('E'), 'Meetings and back (↑↓ between meetings, N starts one)', 'meetings'],
			[A('P'), 'Projects: each project’s memory, and back', 'projects'],
			[A('D'), 'Desktops and back', 'desktops'],
			[A('A'), 'Agents (the visualizer) and back; it is a picture, Esc leaves it', 'agents'],
			[A('V'), 'The Vault (your secrets, in a sheet)', 'vault'],
			['', 'What’s new: what each update changed (Esc goes back)', 'whatsnew'],
			[`${C}\``, 'Terminal and back (tmux shells that survive restarts; every other key goes to the shell)', 'term'],
			[`${C}⇧\``, 'New terminal tab (from a chat: in its folder and account)'],
		] },
		{ name: 'Chats in the sidebar', rows: [
			[`${ALT}↑↓  ${C}↑↓`, 'Previous / next chat (from the top one on to the search box)', 'next'],
			['⌃⇧1–9', 'Open chat 1–9 of the list as it is drawn: chats in folded sections or filtered out are not counted; during a search, its matches are (hold ⌃⇧ to see the numbers on the rows). Control on a Mac too, like the other keys; works in Chrome on Windows and Linux, which keeps ⌃1–9 for its tabs. Enter here lists the nine to pick from', 'nth'],
			[`${ALT}1–9  ${C}1–9`, 'The same where the browser lets them through (Chrome keeps ⌃1–9 for tabs off a Mac, and on Linux Alt+1–9 too; hold ⌃ to see the numbers)'],
			['←', 'At the start of the message box: into the chat list (↑↓ Home End walk it, Enter opens, → or Esc back, typing searches)', 'list'],
			['↑ ← →', 'From the top of the list or the empty search box: the filter chips (←→ walk, Space or Enter picks, ↓ back)'],
			[`${C}U`, 'Only the unread, waiting and working chats; again for every chat', 'unread'],
			[`${C}]  ${C}⇧]`, 'Next / previous profile (All, then each account)', 'profile'],
			[`${ALT}Enter  ⇧F10`, 'On a focused chat, section or project header: its menu, as a right-click (Pin, Move, Rename, Archive, New chat here…); the menu key too'],
			['→  ←', 'On a section or project header: open / fold it'],
			[`${C}P`, 'Pin / unpin the focused chat, else the open one', 'pin'],
			[`${C}⇧P`, 'Pin / unpin the file open in the viewer to this chat; otherwise the project of the focused or open chat as a group'],
			[`${C}⇧M  ${ALT}⇧M`, 'Move the focused or open chat to one of your sections (or a new one)', 'move'],
			['F2', 'Rename the focused chat, else the open one', 'rename'],
			[`${C}X ${C}X`, 'Archive the focused chat, else the open one (Undo in the toast, or ⌥Z)', 'archive'],
			[MAC ? '⌃Enter  double-click  ⌘click  middle-click' : '⌃Enter  double-click  middle-click', 'On a chat in the list: pop it out into a window of its own'],
		] },
		{ name: 'The open chat', rows: [
			[`${C}F`, 'Find in this chat (Enter / ⇧Enter or ↑↓ next / previous, Esc closes)', 'find'],
			[`${C}M`, 'This chat’s model and settings (↑↓ Enter in the list)', 'model'],
			[`${C}E`, 'Files pane: files this chat linked, read or edited, and its folder', 'files'],
			[`${C}J`, 'Conversation mode on / off (talk and listen)', 'convo'],
			[`${C}.`, 'Read the last reply aloud / stop reading', 'read'],
			[`${C}⇧,`, 'Claude’s voice quieter (conversation mode, the voice page, Read aloud; this device)', 'speechdown'],
			[`${C}⇧.`, 'Claude’s voice louder', 'speechup'],
			[`${C}${ALT}.`, 'Mute / unmute Claude’s voice (this device)', 'speechmute'],
			[MAC ? '⌃Esc' : '⌃Esc  ⌃⇧Backspace', 'Stop the current turn (the Stop button; Ctrl+Esc is the Start menu on Windows)', 'stop'],
			[MAC ? `${C}O  ${ALT}O` : `${ALT}O`, 'Pop the chat out into a window of its own', 'popout'],
			[A('T'), 'Start a meeting in this chat (a live transcript of the call that Claude sees with each message); again closes it, the transcript is kept. On a chat focused in the list: starts it there and opens that chat', 'meeting'],
			[A('B'), 'Side chat (/btw): hide / show the shade above the message box (its top edge drags taller or shorter; ↑↓ on it too)', 'sidechat'],
			[A('C'), 'Copy the last reply', 'copyreply'],
			[A('K'), 'The links in this chat (links, file paths, previews; newest first): type to filter, Enter opens it, ⌥Enter only goes to it', 'links'],
			[A('L'), 'Into the transcript: ↑↓ PgUp PgDn Home End scroll it, Tab walks its buttons and links, Esc back to the message box', 'transcript'],
			[MAC ? '⌘↓' : '⌃End', 'To the end of the chat, following new replies again (from the message box: from the end of its text)', 'jump'],
			['⇧↑ ⇧↓', 'Scroll the chat a little (from the message box: when it is empty, or the selection already reaches that end)'],
			['Esc Esc', 'Pick a message to rewind or fork from (↑↓ Enter)', 'rewind'],
			[MAC ? '⌘click  ⌘Enter' : '⌃Enter', 'On a link, a chat link, a file path or a search result: open it in a new window'],
		] },
		{ name: 'Message box', rows: [
			['Enter', 'Send (while Claude works: queued, Enter again sends it now)'],
			[`${ALT}Enter  ⇧Enter`, 'New line'],
			['/', 'Commands and skills (↑↓ Tab Enter)'],
			[A('U'), 'Attach a file', 'attach'],
			[`${C}S  ${C}⇧S`, 'Stash the text / put the newest stashed one back', 'stash'],
			['↑', 'When empty: into Claude’s question card, or onto a waiting approval card’s buttons (Tab between them, Enter picks, Esc back)'],
			['1–9  ⌃D', 'When empty, with a question card in view: pick an option / decline it; ⌃D also denies an approval card in view'],
			[`${C}Enter`, 'Send the answers of the question card'],
		] },
		{ name: 'File viewer and files pane', rows: [
			['Esc  Alt+←', 'Close the viewer / back inside it'],
			[`${C}⇧O`, 'Outline on / off: headings of a Markdown, PDF or Word file, or a PDF’s pages (↑↓ walk, ← → fold, Enter jumps)'],
			['↑↓ Home End', 'Files pane: walk the files (← → a page at a time, Enter opens)'],
			['P  C  H', 'Files pane, on a file: pin it / copy its link / hide or show it'],
			['← →', 'In a picture or video opened from the chat: the previous / next one'],
			[`${ALT}PageUp  ${ALT}PageDown`, 'In a spreadsheet: the sheet before / after (← → Home End move between its sheet tabs)'],
			[MAC ? '⌘+  ⌘−  ⌘0' : '⌃+  ⌃−  ⌃0', 'Text, a spreadsheet or a table in the viewer: bigger / smaller / 100% (pinch does the same)'],
		] },
		{ name: 'Lists, sheets and dialogs', rows: [
			['↑↓  Home End', 'Move in any list (sheets, menus, settings options, the slash list)'],
			['Enter  Space', 'Pick'],
			['1–9', 'Pick the Nth item of a list without a filter box'],
			['⌫  ←', 'Back to the previous list'],
			['Tab  ⇧Tab', 'Next / previous control; a dialog keeps Tab inside it'],
			['← →', 'Between tabs (the board’s, a meeting’s, Tools & connectors, desktops)'],
			['Esc', 'Close the sheet or menu; the focus goes back where it was'],
		] },
	];
}

export function initShortcuts(ctx) {
	const { MAC, POPOUT, fine, S, $input, $log, openSheet, closeSheet, actions } = ctx;
	// Claude's voice, beside ⌃. Read aloud (js/speech-vol.js): ⌃⇧, ⌃⇧. quieter / louder (⌃< ⌃>), ⌃⌥. mute; ⌃, stays App Settings.
	// AltGr (Ctrl+Alt on Windows, js/keys.js) is never taken: it types characters there
	const nat = { NATIVE: ctx.NATIVE, NV: ctx.NV, nativePost: ctx.nativePost }, sv = (k) => () => import('/js/speech-vol.js').then((m) => toast(m.speechVolKey(k, nat)), () => {}); // loaded on first use
	Object.assign(actions, { speechdown: sv('down'), speechup: sv('up'), speechmute: sv('mute') });
	const speechKey = (e) => (!e.ctrlKey || e.metaKey || e.getModifierState?.('AltGraph') ? '' : e.shiftKey && !e.altKey ? { Comma: 'speechdown', Period: 'speechup' }[e.code] : e.altKey && !e.shiftKey && e.code === 'Period' ? 'speechmute' : '') || '';
	const groups = shortcutGroups(MAC);
	const visible = (el) => el.getClientRects().length > 0 && !el.closest('[hidden], [inert]') && getComputedStyle(el).visibility !== 'hidden';
	// every labelled button the current view shows, outside the chat list, the transcript and any sheet
	function onScreen() {
		const seen = new Set(), out = [];
		for (const b of document.querySelectorAll('#app button, #app [role="button"], #app a[href]')) {
			if (b.disabled || b.closest('#sessions, #log, #sheet, .sheet') || !visible(b)) continue;
			const name = (b.getAttribute('aria-label') || b.title || b.textContent || '').replace(/\s+/g, ' ').trim();
			if (!name || name.length > 80 || seen.has(name)) continue;
			seen.add(name); out.push({ name, b });
		}
		return out;
	}
	function sheet(text = '') {
		const shown = onScreen(); // read before the sheet makes the app inert
		const q = h('input', { class: 'field kfilter', type: 'text', placeholder: 'Type a key or what you want to do', 'aria-label': 'Filter shortcuts', autocomplete: 'off', spellcheck: 'false' });
		const list = h('div', { class: 'keys sclist', role: 'listbox', 'aria-label': 'Keyboard shortcuts' });
		let rows = [], sel = 0;
		const run = (r) => { if (!r?.run) return; closeSheet(); requestAnimationFrame(() => r.run()); };
		const paint = () => {
			const words = q.value.toLowerCase().split(/\s+/).filter(Boolean), hit = (s) => words.every((w) => s.toLowerCase().includes(w));
			const parts = []; rows = [];
			const add = (g, items) => { const got = items.filter((r) => hit(`${g} ${r.k} ${kl(r.k || '')} ${r.what}`)); if (!got.length) return; parts.push(h('div', { class: 'kgroup', role: 'presentation' }, g)); for (const r of got) { const i = rows.length; rows.push(r); parts.push(h('div', { class: 'krow' + (r.run ? ' krun' : ''), role: 'option', id: `sc-${i}`, 'aria-selected': 'false', onclick: () => { sel = i; run(r); } }, h('kbd', null, r.k ? kl(r.k) : '·'), h('span', null, kl(r.what)))); } };
			for (const g of groups) add(g.name, g.rows.map(([k, what, id]) => ({ k, what, run: id && actions[id] ? actions[id] : null })));
			add('Buttons on this screen', shown.map(({ name, b }) => ({ k: '', what: name, run: () => b.isConnected && b.click() })));
			list.replaceChildren(...(parts.length ? parts : [h('div', { class: 'empty' }, 'Nothing matches.')]));
			sel = Math.max(0, Math.min(sel, rows.length - 1)); mark();
		};
		const mark = () => { for (const el of list.querySelectorAll('.krow.hl')) { el.classList.remove('hl'); el.setAttribute('aria-selected', 'false'); } const el = list.querySelector(`#sc-${sel}`); if (el) { el.classList.add('hl'); el.setAttribute('aria-selected', 'true'); list.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } };
		q.addEventListener('input', () => { sel = 0; paint(); const ph = q.value.trim().toLowerCase(), i = ph.includes(' ') ? rows.findIndex((r) => `${r.what}`.toLowerCase().includes(ph)) : -1; if (i > 0) { sel = i; mark(); } }); // several words: the highlight goes to the first entry that has them as a phrase ("start a meeting")
		q.addEventListener('keydown', (e) => {
			if (e.isComposing) return;
			const n = rows.length; if (!n) return;
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; mark(); }
			else if ((e.key === 'Home' || e.key === 'End') && !q.value) { e.preventDefault(); sel = e.key === 'Home' ? 0 : n - 1; mark(); }
			else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); sel = Math.max(0, Math.min(n - 1, sel + (e.key === 'PageDown' ? 8 : -8))); mark(); }
			else if (e.key === 'Enter') { e.preventDefault(); const r = rows[sel]; if (r?.run) run(r); else toast('That one is a key to press, not an action to run.'); }
		});
		openSheet(h('div', { class: 'keylist shortcuts' }, h('h2', null, 'Keyboard shortcuts'), q, list,
			h('div', { class: 'sub khint' }, '↑↓ walk · Enter runs it · Esc closes · the full list: docs/features/keyboard-shortcuts.md')));
		q.value = text; paint(); requestAnimationFrame(() => q.focus());
	}
	const own = (t) => t?.closest?.('#term, .xterm, #kin, #deskview'); // a terminal or a remote desktop keeps its keys
	// ⌃⇧1-9: chat N of the list as drawn, S.visible, the same rows ⌃1-9 and the number hints count (Ben's task board,
	// 2026-12-16: "Ctrl+Shift+number ... should select from the visible chats in the sidebar", then "no i mean ctrl shift on mac as well": Control
	// on every platform, no ⌘⇧, whose 3/4/5/6 are macOS screenshots; Chrome off a Mac keeps Ctrl+1-9 for tabs). By e.code: Shift turns the
	// digit into ! @ # (or AZERTY's digits themselves).
	const nthKey = (e) => e.shiftKey && e.ctrlKey && !e.altKey && !e.metaKey && /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : 0;
	function nth(n) { const s = S.visible?.[n - 1]; if (s) ctx.openById(s.id); else toast(S.visible?.length ? `The list shows ${S.visible.length} chat${S.visible.length === 1 ? '' : 's'}.` : 'No chats in the list.'); }
	// the list's entry: the nine as a list to pick from (1-9 or ↑↓ Enter)
	function nthPick() { if (POPOUT) return toast('This window holds one chat: the list is in the main window.'); const it = (S.visible || []).slice(0, 9).map((s, i) => ({ name: s.title || 'Untitled', desc: s.project || '', i })); if (!it.length) return toast('No chats in the list.'); ctx.keyList({ title: 'Chats in the list', items: it, onPick: (x) => { closeSheet(); nth(x.i + 1); } }); }
	const GO = { B: 'sidechat', T: 'meeting', J: 'jobs', E: 'meetings', P: 'projects', D: 'desktops', A: 'agents', V: 'vault', U: 'attach', C: 'copyreply', L: 'transcript', K: 'links', R: 'region' };
	const goKey = (e) => Object.keys(GO).find((L) => letter(e, L)); // by the letter typed (AZERTY, Dvorak), by position where it types none (a Mac's ⌥ symbols)
	addEventListener('keydown', (e) => {
		if (e.isComposing || e.repeat) return;
		const t = e.target;
		if (layoutChar(e)) return; // ⌥ typing [ ] { } | @ ~ on a non-US Mac layout is typing, not a shortcut
		if ((e.key === '/' || (e.code === 'Slash' && !/^[ -~]$/.test(e.key))) && e.ctrlKey && !e.metaKey && !e.altKey && !own(t)) { e.preventDefault(); if (!$('sheet').hidden) closeSheet(); sheet(); return; }
		{ const k = !own(t) && speechKey(e); if (k) { e.preventDefault(); actions[k](); return; } }
		if (e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey && !own(t) && $('sheet').hidden) { e.preventDefault(); region(e.shiftKey ? -1 : 1); return; }
		if (((e.key === 'Enter' && e.altKey && !e.shiftKey) || (MAC && e.key === 'F10' && e.shiftKey && !e.altKey)) && !e.ctrlKey && !e.metaKey && !own(t) && !e.defaultPrevented && !TEXT(t)) { menuAt(t); e.preventDefault(); return; }
		{ const n = !POPOUT && !own(t) && $('sheet').hidden && nthKey(e); if (n) { e.preventDefault(); nth(n); return; } }
		if (own(t) || e.ctrlKey || e.metaKey || !e.altKey) return;
		const L = e.shiftKey && goKey(e); if (L && TEXT(t) && t !== $input) return; // other text boxes (search, rename, forms) keep a Mac's ⌥⇧ characters (Î Ô ∏ ◊ …); the message box, where the focus lives, takes the keys
		if (L && !(POPOUT && !['copyreply', 'transcript', 'attach', 'links', 'region', 'meeting', 'sidechat'].includes(GO[L]))) { e.preventDefault(); if (!$('sheet').hidden) closeSheet(); actions[GO[L]]?.(); return; }
		if (!e.shiftKey && letter(e, 'Z') && !layoutChar(e)) { const b = $('toast')?.querySelector('button'); if (b && visible(b)) { e.preventDefault(); b.click(); } }
	});
	// a waiting approval card from the empty message box: ↑ onto its buttons (never one pressed by a key alone), ⌃D denies it.
	// app.js's own handler for a question card runs first; if it took the key, nothing happens here.
	const inView = (el) => { const r = el.getBoundingClientRect(), lr = $log.getBoundingClientRect(); return r.bottom > lr.top && r.top < lr.bottom; };
	const pending = () => [...$log.querySelectorAll('.pcard')].filter((c) => c.querySelector('button.no:not([disabled])')).pop();
	$input.addEventListener('keydown', (e) => { // capture: before app.js's ↑, which scrolls to your last message in a chat that scrolls
		if (e.defaultPrevented || e.isComposing || S.rw || !$('slash').hidden || $input.value || e.altKey || e.metaKey || e.shiftKey) return;
		if (!(e.key === 'ArrowUp' && !e.ctrlKey) && !(e.ctrlKey && letter(e, 'D'))) return;
		const c = pending(); if (!c || !inView(c) || $log.querySelector('.qform')) return;
		e.preventDefault();
		if (e.ctrlKey) c.querySelector('button.no').click(); else c.querySelector('button.no').focus();
	}, true);
	// Esc from the approval card's buttons goes back to the box (the global Esc does that for anything that is not a text field)
	// the transcript by key: focusable only while it is in use, so a click in it never keeps the focus away from the message box
	function intoLog() {
		if (!S.current) return toast('Open a chat first.');
		$log.tabIndex = -1; $log.focus({ preventScroll: true });
		$log.addEventListener('blur', () => $log.removeAttribute('tabindex'), { once: true });
		arrive();
	}
	// a pane reached by a key flashes its focus ring once (.kbarrive in app.css); a pane never keeps a ring while it is read (Ben, 2026-12-14)
	function arrive() {
		const f = document.activeElement; if (!(f instanceof HTMLElement) || f === document.body) return;
		f.classList.remove('kbarrive'); void f.offsetWidth; f.classList.add('kbarrive');
		clearTimeout(f._kbArrive); f._kbArrive = setTimeout(() => f.classList.remove('kbarrive'), 1300);
	}
	// the right-click menu of the focused element: a contextmenu event at its middle (the listeners that own menus read the target)
	const TEXT = (el) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
	function menuAt(el) {
		if (!(el instanceof Element) || el === document.body) return;
		const r = el.getBoundingClientRect();
		el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: r.left + Math.min(r.width / 2, 40), clientY: r.top + Math.min(r.height / 2, 20), button: 2 }));
	}
	// F6: the areas of the screen in order, each with where its focus lands
	const first = (box, sel) => [...box.querySelectorAll(sel)].find((x) => visible(x) && !x.disabled);
	const FOCUSABLE = 'button, [href], [tabindex]:not([tabindex="-1"]), input, textarea, select';
	function areas() {
		const out = [], app = $('app');
		if (visible($('drawer')) && !app.classList.contains('side-hidden')) out.push({ el: $('drawer'), go: actions.list });
		if (visible($('chat'))) {
			if (visible($('top'))) out.push({ el: $('top'), go: () => first($('top'), FOCUSABLE)?.focus() });
			if (S.current) out.push({ el: $log, go: intoLog });
			if (!$input.disabled) out.push({ el: $input.closest('form, .composer, .box') || $input, go: () => $input.focus() });
		} else { const pg = [...app.children].find((c) => c.tagName === 'SECTION' && !c.hidden && visible(c)); if (pg) out.push({ el: pg, go: () => (first(pg, '.bd-card, .jb-card, .mm-card, [role="tab"][tabindex="0"], ' + FOCUSABLE) || pg).focus?.() }); }
		const v = $('viewer'); if (v && visible(v)) out.push({ el: v, go: () => (first(v, '.frow, .view-body, .vrow') || first(v, FOCUSABLE))?.focus() });
		return out;
	}
	function region(step) {
		const list = areas(); if (!list.length) return;
		const a = document.activeElement, at = list.findIndex((x) => x.el.contains(a));
		const next = list[((at < 0 ? (step > 0 ? -1 : 0) : at) + step + list.length) % list.length];
		next.go?.();
		if (!next.el.contains(document.activeElement)) { next.el.tabIndex = -1; next.el.focus(); next.el.addEventListener('blur', () => next.el.removeAttribute('tabindex'), { once: true }); }
		arrive();
	}
	// ⌥⇧K: the links in this chat
	function links() {
		if (!S.current) return toast('Open a chat first.');
		const seen = new Set(), items = [];
		for (const el of [...$log.querySelectorAll('a[href], [data-fp]')].reverse()) {
			if (!visible(el) && !el.closest('details')) continue;
			const where = el.dataset.fp || el.getAttribute('href') || '', name = (el.innerText || el.getAttribute('aria-label') || el.title || where).replace(/\s+/g, ' ').trim().slice(0, 90);
			if (!name || seen.has(where + '|' + name)) continue; seen.add(where + '|' + name);
			items.push({ name, desc: where === name ? '' : where.slice(0, 120), el });
		}
		if (!items.length) return toast('No links in this chat yet.');
		const to = (el) => { for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) d.open = true; el.scrollIntoView({ block: 'center' }); if (!el.matches('a[href], button, [tabindex]')) el.tabIndex = -1; el.focus({ preventScroll: true }); };
		let only = false;
		const ready = ctx.keyList({ title: 'Links in this chat', items, filter: true, placeholder: 'Type to filter the links', hintExtra: kl('⌥Enter go to it only'),
			onPick: (it) => { closeSheet(); requestAnimationFrame(() => { if (!it.el.isConnected) return toast('That link is gone.'); to(it.el); if (!only) it.el.click(); only = false; }); } });
		// ⌥Enter in the list: go to the link without opening it (the list's own Enter would open it); on this list's own box, so it goes with it
		Promise.resolve(ready).then(() => { const box = $('sheet').querySelector('.keylist'); box?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.altKey) { only = true; e.preventDefault(); e.stopPropagation(); box.querySelector('.optc.hl')?.click(); } }, true); });
	}
	// ⌥⇧T: meeting mode in the focused chat (Ben's task board, 2026-12-16: "a keyboard shortcut to start a meeting (meeting mode / recording)
	// in the focused chat"): the chat row the list's keyboard focus is on, else the open chat. In the open chat it toggles, like the chat
	// sheet's Meeting / End meeting button (toggleMeeting, js/convo.js); a focused row that is not open gets its meeting switched on and opens.
	async function meeting() {
		const r = ctx.rowAt?.();
		if (r && r.id !== S.current) {
			if (r.archivedRow) return toast('Unarchive it first.');
			try { await api('PATCH', `/api/sessions/${r.id}`, { meeting: true }); } catch (e) { return fail(e); } // always: the row's meeting flag can be stale (ended on another device a moment ago)
			ctx.openById(r.id);
			return toast(r.meeting ? 'That chat already has a meeting: opened it.' : 'Meeting started in that chat.');
		}
		if (!S.status) return toast('Open a chat first.');
		const was = Boolean(S.status.meeting), id = S.status.id;
		await ctx.toggleMeeting();
		if (S.status?.id !== id || Boolean(S.status.meeting) === was) return; // it failed (toggleMeeting said why) or the chat changed
		toast(was ? 'Meeting closed. The transcript is kept.' : `Meeting started. ${kl('⌥⇧T')} again closes it.`);
	}
	// the keys in the buttons' tooltips (the design guide: tooltips show the key)
	if (fine) for (const [id, k] of [['open-jobs', 'J'], ['open-mtg', 'E'], ['open-mem', 'P'], ['open-desk', 'D'], ['open-viz', 'A'], ['attach', 'U']]) { const b = $(id); if (b && !/\(.+\)$/.test(b.title)) b.title = `${b.title || b.getAttribute('aria-label')} (${kl('⌥⇧' + k)})`; }
	// found without knowing ? (issue #53): /shortcuts in the message box
	addEventListener('build-shortcuts', () => sheet());
	return { sheet, intoLog, links, region, meeting, nthPick };
}
