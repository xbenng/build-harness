/* Recent files in the files pane (Ben, 2026-12-23, Quick thought: "file explorer should put recently accessed files below pinned
   section"). A "Recent" section directly under Pinned lists the files opened in this browser, newest first, at most SHOW (10) of them, all in view (no "Show more").
   - Kept per device in localStorage `files-recent`: [{path, at}], newest first, MAX stored. Every file the viewer opens is added by
     viewer.js (the pane's rows, links in the chat, ⌃G search all go through openViewer); folders and attached pictures are not.
   - Rows are the pane's own file rows (viewer.js fileRow), so they open, pin and show state the same way; a file that no longer
     exists is left out (the pane's check marks it `.missing`; the section never shows missing rows).
   - The heading folds the list (remembered in `files-recent-folded`); "Clear" empties it; the × on a row removes that file.
   Nothing here runs at load: the store is read when the pane is drawn. */
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';

const KEY = 'files-recent', FOLD = 'files-recent-folded', MAX = 30, SHOW = 10;
const read = () => { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((r) => r && typeof r.path === 'string') : []; } catch { return []; } };
const write = (a) => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, MAX))); } catch { /* storage full or blocked: the list just is not kept */ } };

export const recentFiles = () => read().slice(0, SHOW + 10); // ten show; a few spare ones stand in for files that are gone (viewer.js filesRefold)
export function recentAdd(path) { if (path) write([{ path, at: Date.now() }, ...read().filter((r) => r.path !== path)]); }
export const recentRemove = (path) => write(read().filter((r) => r.path !== path));
export const recentClear = () => { try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ } };

// the section, or null while the list is empty. make(path) draws a file row; changed() redraws the pane after a remove or clear.
export function recentSection(make, changed) {
	const list = recentFiles(); if (!list.length) return null;
	let folded = false; try { folded = localStorage.getItem(FOLD) === '1'; } catch { /* default open */ }
	const kids = list.map((r) => {
		const row = make(r.path);
		const x = h('span', { class: 'frx', role: 'button', tabindex: -1, title: 'Remove from Recent (Delete)', 'aria-label': 'Remove from Recent' }, icon('close', 13));
		x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); recentRemove(r.path); changed(); });
		(row.querySelector('.ftags') || row).append(x);
		return row;
	});
	const fold = h('button', { class: 'frfold', type: 'button', 'aria-expanded': String(!folded), title: folded ? 'Show recent files' : 'Fold recent files' }, 'Recent', h('span', { class: 'sub' }, String(Math.min(list.length, SHOW))));
	const clear = h('button', { class: 'frclear', type: 'button', title: 'Clear the recent files list' }, 'Clear');
	const sec = h('div', { class: 'fsec frecent' + (folded ? ' folded' : ''), 'data-sec': 'recent' }, h('div', { class: 'fsech' }, fold, clear), h('div', { class: 'vdir' }, kids));
	fold.addEventListener('click', () => { const f = !sec.classList.contains('folded'); sec.classList.toggle('folded', f); fold.setAttribute('aria-expanded', String(!f)); fold.title = f ? 'Show recent files' : 'Fold recent files'; try { localStorage.setItem(FOLD, f ? '1' : '0'); } catch { /* not kept */ } });
	clear.addEventListener('click', () => { recentClear(); changed(); if (matchMedia('(pointer: fine)').matches) document.querySelector('.vfiles .ffilter')?.focus({ preventScroll: true }); }); // the section is gone: a keyboard goes on from the filter
	return sec;
}
