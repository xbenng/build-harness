/* Where a chat compacts its context (task board, 2026-12-13; server side lib/compaction.mjs): the chat sheet's "Auto-compact at" row with
   its picker and the Compact now actions, and App Settings' one default (Ben, 2026-12-13: "just should have one default autocompact
   setting", "each chat then has its own"). Loaded on first use (js/chat-sheets.js compactMod,
   js/settings.js); nothing runs at load.
   A value is tokens (where compaction fires), 'off', 'auto' (Claude Code's own, ~967k) or null (the chat follows the default). */
import { h, api, fail, toast } from '/js/core.js';
import { discloseRow } from '/js/sheets.js';
import { icon } from '/js/icons.js';
import { ctxFor } from '/js/activity.js';

export const PRESETS = ['off', 100_000, 200_000, 400_000, 600_000, 800_000];
export const FLOOR = 70_000, MAX_AT = 967_000; // lib/compaction.mjs FLOOR / MAX_AT (the server checks again)
export const DEFAULT = 400_000; // lib/compaction.mjs DEFAULT (test/compaction.test.mjs keeps them equal)
const kt = (n) => `${Math.round(n / 1000)}k`;
export const RESERVE = 33_000; // lib/compaction.mjs RESERVE: Claude Code compacts this far below the model's window
/* Where Auto fires: 33k below the window the chat last measured (a 400k window → 367k), else the 1M window's 967k (nothing measured yet). */
export const autoAt = (win) => (win > RESERVE ? Math.min(MAX_AT, win - RESERVE) : MAX_AT);
export const name = (v, win) => (v === 'off' ? 'Off' : v === 'auto' ? `Auto (~${kt(autoAt(win))})` : typeof v === 'number' ? kt(v) : 'Default');
const LOSS = 'Compacting loses detail: Claude keeps a summary of the conversation instead of the conversation, and messages from before it cannot be gone back to.';
// "250k", "0.3M", "250000", "250" (read as thousands) -> tokens, or null
export function parseSize(s) {
	const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(String(s || '')); if (!m) return null;
	const n = Number(m[1]), u = m[2].toLowerCase();
	return Math.round((u === 'm' ? n * 1e6 : u === 'k' || n < 1000 ? n * 1000 : n) / 1000) * 1000;
}

/* The chips plus a custom size: cur is the value picked (null = Default), dflt what Default means here (shown on its chip, or null for
   none), onPick(v) saves (v: a value or 'default'). Arrow keys move along the chips (one tab stop), Enter in the box sets a custom size. */
export function picker({ cur, dflt, onPick, withDefault = true, label = 'Auto-compact at', win = 0 }) {
	const opts = [...PRESETS, 'auto', ...(withDefault ? ['default'] : [])];
	const isOn = (o) => (o === 'default' ? cur == null : o === cur);
	const custom = typeof cur === 'number' && !PRESETS.includes(cur);
	const chips = opts.map((o) => h('button', { type: 'button', class: 'btn-chip' + (isOn(o) ? ' on' : ''), role: 'radio', 'aria-checked': String(isOn(o)), tabindex: isOn(o) ? '0' : '-1', 'data-v': String(o),
		title: o === 'off' ? 'Never compact on its own (Compact now still works); it can run out of room at the model\'s limit' : o === 'auto' ? `Claude Code's own point: ${kt(autoAt(win))}${win ? ` (this chat's ${kt(win)} window less ${kt(RESERVE)})` : ' on a 1M model'}` : o === 'default' ? 'Follow the default (App Settings)' : null,
		onclick: () => onPick(o) }, o === 'default' ? (dflt != null ? `Default · ${name(dflt, win)}` : 'Default') : name(o, win)));
	if (!chips.some((c) => c.tabIndex === 0)) chips[0].tabIndex = 0;
	const row = h('div', { class: 'cpick-chips', role: 'radiogroup', 'aria-label': label }, chips);
	row.addEventListener('keydown', (e) => {
		const i = chips.indexOf(document.activeElement); if (i < 0) return;
		const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0; if (!d) return;
		e.preventDefault(); const n = chips[(i + d + chips.length) % chips.length]; for (const c of chips) c.tabIndex = -1; n.tabIndex = 0; n.focus();
	});
	const box = h('input', { class: 'field cpick-in', type: 'text', inputmode: 'decimal', enterkeyhint: 'done', placeholder: 'e.g. 300k', 'aria-label': `${label}: a size of your own (${kt(FLOOR)} to ${kt(MAX_AT)})`, value: custom ? kt(cur) : '', autocomplete: 'off', spellcheck: 'false' });
	const set = h('button', { type: 'button', class: 'btn sm', disabled: true }, 'Set');
	const err = h('div', { class: 'sub cpick-err', hidden: true });
	const check = () => { const n = parseSize(box.value); const ok = n != null && n >= FLOOR && n <= MAX_AT; set.disabled = !ok; err.hidden = !box.value.trim() || ok; err.textContent = n == null ? 'A size such as 300k.' : `${kt(FLOOR)} to ${kt(MAX_AT)}: below ${kt(FLOOR)} it would compact again right away.`; return ok ? n : null; };
	const go = () => { const n = check(); if (n != null) onPick(n); };
	box.addEventListener('input', check); box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
	set.onclick = go;
	return h('div', { class: 'cpick' }, row, h('div', { class: 'cpick-own' }, h('span', { class: 'sub' }, 'Your own:'), box, set), err);
}

/* The chat sheet's rows: "Auto-compact at" (opens to the picker) and the two Compact now actions. st: the chat's status. */
export function compactRows(st, { closeSheet }) {
	const c = st.compact || {}, win = (st.context && ctxFor(st.context, { value: 'auto' })?.max) || 0; // the window Auto has for this chat, as the ring derives it (0: nothing measured yet)
	const stateOf = (cc) => [cc.at == null ? `${name(cc.value, win)} · default` : name(cc.value, win), cc.pending ? 'from the next turn' : null].filter(Boolean).join(' · ');
	let cur = c;
	const r = discloseRow({ id: 'compact-row', ico: icon('narrow', 18), label: 'Auto-compact at', state: stateOf(c), title: 'Where this chat summarises its context on its own', body: () => [
		picker({ cur: cur.at, dflt: cur.dflt, win, onPick: async (v) => {
			try {
				const res = await api('PATCH', `/api/sessions/${st.id}`, { compactAt: v });
				cur = res.status?.compact || cur; r.set(stateOf(cur)); r.refresh();
				toast(cur.pending ? `Auto-compact at ${name(cur.value, win)}: applies from the next turn.` : `Auto-compact at ${name(cur.value, win)}.`);
			} catch (e) { fail(e); }
		} }),
		h('div', { class: 'sub cpick-note' }, `${LOSS} Default is the one set in App Settings.${cur.pausedUntil ? ` Automatic compaction is paused until ${new Date(cur.pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (it compacted moments ago).` : ''}`),
		cur.pending ? h('div', { class: 'sub cpick-pend' }, `Running at ${name(cur.running, win)} now; ${name(cur.value, win)} applies from the next turn.`) : null
	] });
	const now = (note) => async () => {
		closeSheet();
		try { const x = await api('POST', `/api/sessions/${st.id}/compact`, { note }); toast(x.queued ? 'Compacts when this turn ends.' : note ? 'Compacting, with a handoff note.' : 'Compacting.'); } catch (e) { fail(e); }
	};
	return h('div', { class: 'mlist compactlist' }, r.el,
		h('button', { type: 'button', class: 'mrow', id: 'compact-now', title: `Summarise the context now (/compact). ${LOSS}`, onclick: now(false) }, icon('narrow', 18), h('b', null, 'Compact now'), h('span', { class: 'mstate' }, st.state === 'running' ? 'after this turn' : '')),
		h('button', { type: 'button', class: 'mrow', id: 'compact-note', title: 'Compact, keeping a short note of open tasks, pending decisions, followed chats and wake-ups (/compact-note)', onclick: now(true) }, icon('narrow', 18), h('b', null, 'Compact and keep a summary note'), h('span', { class: 'mstate' }, 'tasks, decisions, follows')));
}

/* App Settings → Auto-compact default: the one default every chat follows unless it has its own pick, and why. prefs: GET /api/prefs
   (prefs.compact: a value; an object is the older by-kind form, whose `worker` value is the default). */
export function compactSettings(prefs, { onSaved } = {}) {
	const pc = prefs.compact;
	let cur = (pc && typeof pc === 'object' ? pc.worker : pc) ?? DEFAULT;
	const box = h('div', { class: 'cpick-one' });
	const paint = () => box.replaceChildren(picker({ cur, withDefault: false, label: 'Default: auto-compact at', onPick: async (v) => {
		try { await api('PUT', '/api/prefs', { compact: v }); prefs.compact = cur = v; paint(); toast(`Chats auto-compact at ${name(v)} unless they have their own. Running chats take it from their next message.`); onSaved?.(); } catch (e) { fail(e); }
	} }));
	paint();
	return [h('div', { class: 'sub mb-2' },
		'Where chats compact their context unless a chat has its own pick (its settings → Auto-compact at). Auto means the point Claude Code picks, 33k below the model window (about 967k in a 1M window, 367k in a 400k one), so long chats re-send hundreds of thousands of tokens with every message; compacting earlier cuts that, but ', h('b', null, 'it loses detail'), '. Lowest 70k. Scheduled runs use it too.'), box];
}

// chat-level usage under the Context rows (status.stats, lib/chat-stats.mjs): finished turns, time worked, cost at API prices
export function usageRows(st) {
	const x = st.stats; if (!x) return [h('h3', null, 'Usage'), h('div', { class: 'sub' }, 'Counts from the next finished turn.')];
	const mins = Math.round(x.workMs / 60000), t = x.workMs < 60000 ? `${Math.round(x.workMs / 1000)} s` : mins < 90 ? `${mins} min` : `${(mins / 60).toFixed(1)} h`;
	return [h('h3', null, 'Usage'), h('div', { class: 'sub' }, [`${x.turns} ${x.turns === 1 ? 'turn' : 'turns'}`, `${t} working`, x.cost ? `$${x.cost < 10 ? x.cost.toFixed(2) : Math.round(x.cost)} at API prices in all` : null].filter(Boolean).join(' · '))];
}
