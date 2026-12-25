// What build tells the chats it starts for the task board and the Jobs panel, and the extra instructions for meeting minutes and task
// routing (issue #148; lib/task-notes.mjs). Under the chat prompts in Settings → System prompts: a tab per note, its parts in the order
// they are sent, the editable ones as editors (Save, Reset to built-in, as the chat prompts' segments) and the fixed ones as read-only
// text (the status lines the board reads, the words a note starts with). Nothing runs at load.
import { h, api, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';

const NS = { tab: 'board', dirty: new Map() }; // dirty: unsaved edits, segment id -> text, kept over repaints
export function notesBox() {
	const box = h('div', { id: 'prompt-notes', class: 'mt-4' }, h('div', { class: 'sub' }, 'Checking…'));
	const put = async (b, msg) => { try { const r = await api('PUT', '/api/prompts/segment', b); if (msg) toast(msg); paint(r); return r; } catch (e) { fail(e); return null; } };
	const paint = (r) => {
		const notes = r.notes || [], note = notes.find((n) => n.id === NS.tab) || notes[0]; if (!note) { box.replaceChildren(); return; }
		const tabs = h('div', { class: 'pseg-tabs', role: 'tablist' }, notes.map((n) => h('button', { type: 'button', role: 'tab', class: 'pseg-tab' + (n.id === note.id ? ' on' : ''), 'aria-selected': String(n.id === note.id), onclick: () => { NS.tab = n.id; paint(r); } }, n.name)));
		const editor = (s) => {
			const text = h('textarea', { class: 'field mono-edit', rows: s.text.length > 300 ? 6 : 3, maxlength: String(r.max.segment), spellcheck: 'false', 'aria-label': s.name, placeholder: 'Empty: nothing is sent for this part.' }, NS.dirty.get(s.id) ?? s.text);
			const save = h('button', { class: 'btn go sm', type: 'button', disabled: true }, 'Save');
			const dirty = () => { save.disabled = text.value.trim() === s.text.trim(); if (save.disabled) NS.dirty.delete(s.id); else NS.dirty.set(s.id, text.value); };
			if (NS.dirty.has(s.id)) dirty();
			text.addEventListener('input', dirty);
			const go = async () => { save.disabled = true; NS.dirty.delete(s.id); if (!(await put({ id: s.id, text: text.value }, 'Saved. Used from the next task, job or minutes pass.'))) dirty(); };
			save.onclick = go;
			text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!save.disabled) go(); } });
			return h('div', { class: 'pseg-ed mt-2' },
				h('div', { class: 'sub mb-1' }, h('b', null, ((t) => t.charAt(0).toUpperCase() + t.slice(1))(s.name.replace(/^[^:]+: /, '')))),
				text,
				h('div', { class: 'row mt-1 fwrap gap-2' }, save,
					h('button', { class: 'btn sm', type: 'button', disabled: !s.edited, title: 'Back to the text build ships with', onclick: async () => { if (await askConfirm({ title: `Reset “${s.name}”?`, body: 'Back to the text build ships with. Your edit is lost.', ok: 'Reset', danger: true })) { NS.dirty.delete(s.id); put({ id: s.id, reset: true }, 'Reset to the built-in text.'); } } }, 'Reset to built-in'),
					h('span', { class: 'sub' }, `${s.text.length.toLocaleString()} characters${s.edited ? ' · edited' : ' · built-in'}`)));
		};
		const fixed = (x) => h('div', { class: 'sub mt-2' }, x.aside ? '' : h('b', null, 'Fixed: '), x.aside ? x.locked : h('span', { class: 'mono' }, x.locked.trim()));
		box.replaceChildren(h('h3', { class: 'mb-1' }, 'What other chats are told'),
			h('div', { class: 'sub mb-2' }, 'The notes build adds for the task board and scheduled jobs, and extra instructions for meeting minutes and task routing. Fixed parts are what build reads back (status lines) or recognises a note by.'),
			tabs, h('div', { class: 'sub mt-2' }, note.desc), ...note.parts.map((x) => (x.seg ? editor(x) : fixed(x))));
	};
	api('GET', '/api/prompts').then(paint, (e) => { if (e.message !== 'Locked') box.replaceChildren(h('div', { class: 'sub' }, `Could not read them (${e.message}).`)); });
	return box;
}
