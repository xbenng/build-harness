/* Recent files in the files pane (Ben, 2026-12-23, Quick thought: "file explorer should put recently accessed files below pinned
   section"). A "Recent" section directly under Pinned lists the files opened in this browser from this chat, "this chat" meaning the one the file
   was opened in: the newest 3 in view, the rest up to SHOW (10) behind "Show N more" (Ben, 2026-12-24).
   - Kept per device in localStorage `files-recent`: [{path, chat, at}], newest first, MAX stored over all chats. Every file the viewer opens is added by
     viewer.js (the pane's rows, links in the chat, ⌃G search all go through openViewer); folders and attached pictures are not.
   - Rows are the pane's own file rows (viewer.js fileRow), so they open, pin and show state the same way; a file that no longer
     exists is left out (the pane's check marks it `.missing`; the section never shows missing rows).
   - The heading folds the list (remembered in `files-recent-folded`); "Clear" empties this chat's list; the × on a row removes that file.
   Nothing here runs at load: the store is read when the pane is drawn. */
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';

const KEY = 'files-recent', FOLD = 'files-recent-folded', MAX = 200, SHOW = 10;
const read = () => { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((r) => r && typeof r.path === 'string') : []; } catch { return []; } };
const write = (a) => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, MAX))); } catch { /* storage full or blocked: the list just is not kept */ } };

export const recentFiles = (chat) => (chat ? read().filter((r) => r.chat === chat).slice(0, SHOW + 10) : []); // ten can show; a few spare ones stand in for files that are gone (viewer.js filesRefold)
export function recentAdd(path, chat) { if (path && chat) write([{ path, chat, at: Date.now() }, ...read().filter((r) => r.path !== path || r.chat !== chat)]); }
export const recentRemove = (path, chat) => write(read().filter((r) => r.path !== path || r.chat !== chat));
export const recentClear = (chat) => write(read().filter((r) => r.chat !== chat));

// the chat's section, or null while its list is empty. make(path) draws a file row; changed() redraws the pane after a remove or clear;
// more(sec, over) adds the pane's "Show N more" button.
export function recentSection(chat, make, changed, more) {
	const list = recentFiles(chat); if (!list.length) return null;
	let folded = false; try { folded = localStorage.getItem(FOLD) === '1'; } catch { /* default open */ }
	const kids = list.map((r) => {
		const row = make(r.path);
		const x = h('span', { class: 'frx', role: 'button', tabindex: -1, title: 'Remove from Recent (Delete)', 'aria-label': 'Remove from Recent' }, icon('close', 13));
		x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); recentRemove(r.path, chat); changed(); });
		(row.querySelector('.ftags') || row).append(x);
		return row;
	});
	const fold = h('button', { class: 'frfold', type: 'button', 'aria-expanded': String(!folded), title: folded ? 'Show recent files' : 'Fold recent files' }, 'Recent', h('span', { class: 'sub' }, String(Math.min(list.length, SHOW))));
	const clear = h('button', { class: 'frclear', type: 'button', title: 'Clear this chat\u2019s recent files' }, 'Clear');
	const sec = h('div', { class: 'fsec frecent' + (folded ? ' folded' : ''), 'data-sec': 'recent' }, h('div', { class: 'fsech' }, fold, clear), h('div', { class: 'vdir' }, kids));
	fold.addEventListener('click', () => { const f = !sec.classList.contains('folded'); sec.classList.toggle('folded', f); fold.setAttribute('aria-expanded', String(!f)); fold.title = f ? 'Show recent files' : 'Fold recent files'; try { localStorage.setItem(FOLD, f ? '1' : '0'); } catch { /* not kept */ } });
	clear.addEventListener('click', () => { recentClear(chat); changed(); if (matchMedia('(pointer: fine)').matches) document.querySelector('.vfiles .ffilter')?.focus({ preventScroll: true }); }); // the section is gone: a keyboard goes on from the filter
	more(sec, Math.min(list.length, SHOW) - 3);
	return sec;
}
