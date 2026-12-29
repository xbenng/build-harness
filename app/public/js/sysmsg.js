/* The row build's own messages get in a chat (Ben, 2026-12-11, task board: "for status update from build, show 'not from ben'"):
   status updates, updates on followed work, wake-ups, scheduled runs, "build restarted", the meeting's summary request (the kinds:
   public/js/injected.js). Never a bubble on his side: a compact muted row across the transcript (app.css .sysmsg) with the kind's
   icon, its label and "not from <name>", and one line saying what happened: the chat that changed (its mark and title, a link that
   opens it) and its state (finished, waiting for you, failed). Folded by default; it is a <details>, so a tap, a click, or Enter /
   Space on the focused row opens the full text, the same on every input (design guide §11). Built by js/transcript.js sysRow();
   the public share page draws the same markup from its own copy (public/share/share.js). Nothing runs at load. */
import { h, trunc, SITE, api, fail, appWindows } from '/js/core.js';
import { iconSvg } from '/js/icons.js';
import { ICON, NOT_FROM, QT_LABEL, hintLabel } from '/js/injected.js';

const ST_CLASS = { finished: 'ok', 'waiting for you': 'attn', failed: 'bad' };
const notFrom = () => `· ${NOT_FROM} ${SITE.userName}`;
// the user's name comes with /api/me (core.js setSite), which can land after a cached chat is drawn: app.js repaints the rows' label then
export function paintNotFrom(root = document) { for (const el of root.querySelectorAll('.sysmsg .smnf, .user.fromchat .who .smnf')) el.textContent = notFrom(); }
// an item's chat: the id the note or the server's record names, else (older status notes name chats only by title) the chat of that title
const chatOf = (it, sessions) => it.chat || (it.title && sessions.find((x) => x.title === it.title)?.id) || null;

function item(it, o, line) {
	const id = chatOf(it, o.sessions), title = (id && o.sessions.find((x) => x.id === id)?.title) || it.title || 'A chat';
	const name = id
		? h('a', { class: 'smchat', href: '/#/s/' + id, 'data-route': '#/s/' + id, title: 'Open ' + title, 'aria-label': 'Open ' + title, 'data-mark-c': id, style: `--pc:${o.identColor(id)}` }, o.identicon(id), h('span', null, trunc(title, 60)))
		: h('span', { class: 'smchat' }, h('span', null, trunc(title, 60)));
	const st = it.state ? h('span', { class: 'smst ' + (ST_CLASS[it.state] || '') }, it.state) : null;
	if (line) return [name, st];
	return h('div', { class: 'smitem' }, name, st, it.project ? h('small', null, it.project) : null, it.text ? h('div', { class: 'smtxt' }, it.text) : null);
}

/* inj: injected()'s answer ({ kind, label, items, summary, body }); o: { uuid, pinned, sessions (the sidebar's rows), identicon, identColor,
   extra (attachments: shown in the opened body), flag (where a message sent into a running turn is: under the row, as under his bubbles) } */
export function sysRowEl(inj, o) {
	const items = inj.items || [];
	const line = items.length ? [...item(items[0], o, true), items.length > 1 ? h('small', { class: 'smmore' }, `+${items.length - 1} more`) : null] : [h('span', { class: 'smsum' }, inj.summary)];
	const head = h('summary', { class: 'smh', title: 'Show the full text' },
		h('span', { class: 'smlab' }, h('span', { class: 'smico', html: iconSvg(ICON[inj.kind] || 'bell', 14) }), h('b', null, inj.label), h('span', { class: 'smnf' }, notFrom()), h('span', { class: 'smchev', html: iconSvg('chevDown', 14) })),
		h('span', { class: 'smline' }, ...line));
	const body = h('div', { class: 'smbody' }, items.length ? items.map((it) => item(it, o, false)) : h('div', { class: 'smtxt' }, inj.body || inj.summary), ...(o.extra || []));
	return h('div', { class: 'sysmsg k-' + inj.kind + (o.pinned ? ' pinnedmsg' : ''), 'data-uuid': o.uuid || null, 'data-pin': o.uuid || null, 'data-src': inj.kind }, h('details', null, head, body), o.flag || null);
}

/* The message sheet (rewind / restore / fork) on a message: right-click, or a long press on a touch screen; a plain tap does
   nothing to a bubble (Ben, 2026-11-16) and folds or opens a build row. A long press that opened the sheet does not also toggle the row. */
export function longPressMenu(el, openIt) {
	let lp = 0, lx = 0, ly = 0, fired = false; const stopLp = () => { clearTimeout(lp); lp = 0; };
	el.addEventListener('contextmenu', (e) => { if (String(getSelection()) || e.target.closest('a')) return; e.preventDefault(); openIt(); });
	el.addEventListener('pointerdown', (e) => { fired = false; if (e.pointerType === 'mouse' || e.target.closest(appWindows() ? 'a, button, [data-fp]' : 'a, button')) return; lx = e.clientX; ly = e.clientY; stopLp(); lp = setTimeout(() => { lp = 0; if (!String(getSelection())) { fired = true; navigator.vibrate?.(8); openIt(); } }, 600); });
	el.addEventListener('pointermove', (e) => { if (lp && Math.hypot(e.clientX - lx, e.clientY - ly) > 10) stopLp(); });
	for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, stopLp);
	el.addEventListener('click', (e) => { if (fired) { fired = false; e.preventDefault(); } }, true);
}

/* Claude's own voice heard back in conversation mode and dropped before it reached Claude (lib/voice.mjs echoDropped, an `echo` event;
   task board, 2026-12-12: "a visible 'ignored: echo' indicator in the transcript, collapsed, labelled 'not from Ben'"): the same folded
   row, the words in its line; opened, why it was taken for echo and Send to Claude, for when it was him after all. Live only: the event
   is not in the Claude transcript, so after a build restart the row is gone. */
export function echoInj(ev) {
	const why = `Heard while Claude was speaking and taken for Claude's own voice from the speaker (${ev.why || 'it matched what Claude was saying'}${ev.matched ? `: "${trunc(ev.matched, 120)}"` : ''}), so it was not sent.`;
	return { kind: 'echo', label: 'Ignored: echo', summary: `"${trunc(String(ev.text || ''), 200)}"`, body: why, items: [] };
}
export function echoRow(row, ev, chat) {
	const send = h('button', { type: 'button', class: 'pill-btn', title: 'It was you: send these words to Claude', onclick: async (e) => {
		e.preventDefault(); send.disabled = true;
		try { await api('POST', `/api/sessions/${chat}/messages`, { text: String(ev.text || ''), when: 'now' }); send.textContent = 'Sent'; } catch (err) { send.disabled = false; fail(err); }
	} }, 'Send to Claude');
	row?.querySelector('.smbody')?.append(h('div', { class: 'smecho' }, send));
	return row;
}

/* A compaction (task board, 2026-12-13; lib/compaction.mjs onBoundary): the same folded row as build's messages, "Context compacted" and
   one line with why and its sizes (Automatic, point 200k · 412k → 15k tokens; While idle · …; Asked for · …); opened, what it means and the summary Claude now has instead.
   Live it is two events (the boundary with the sizes, then the summary message); from disk one (the sizes come from build's record).
   c: this compaction's row from its first event, or null. -> the row state (c.el is the element). */
const kt = (n) => `${Math.round(n / 1000)}k`;
export function compactLine(c) {
	if (!c.done) return 'writing the summary…'; // only the /compact message so far (js/transcript.js): the compaction itself follows
	const why = c.trigger === 'manual' ? 'Asked for' : c.trigger === 'idle' ? 'While idle' : c.trigger === 'auto' ? `Automatic${c.point ? `, point ${kt(c.point)}` : ''}` : null;
	const size = c.pre ? (c.post ? `${kt(c.pre)} → ${kt(c.post)} tokens` : `at ${kt(c.pre)} tokens`) : null;
	return [why, size].filter(Boolean).join(' · ') || 'the earlier conversation is now a summary';
}
const IDLE_WHY = 'Compacted by build after nearly an hour idle, while the prompt cache was still warm, so the next message starts small. ';
/* ev: a compaction event, or { asked } for the /compact message that asks for one (its instructions after /compact): that message is
   this row, never a bubble on his side, and the compaction that follows fills it in. No "not from": it is an event, not a message. */
export function compactRow(c, ev) {
	if (!c) {
		c = { sum: h('div', { class: 'think' }), why: h('span'), asked: h('div', { class: 'smtxt', hidden: true }) };
		c.el = sysRowEl({ kind: 'compact', label: 'Context compacted', summary: '', body: '' }, { extra: [c.asked, c.sum] });
		c.el.querySelector('.smbody > .smtxt')?.append(c.why, 'Claude now has a summary of the conversation before this point instead of the conversation itself, so some detail is gone. Messages from before it cannot be gone back to.');
		c.el.querySelector('.smnf')?.remove(); c.el.classList.add('compaction');
	}
	if (ev.asked != null) { c.asked.textContent = ev.asked ? `Instructions for the summary: ${ev.asked}` : ''; c.asked.hidden = !ev.asked; return paint(c); }
	c.done = true;
	if (ev.preTokens) { c.pre = ev.preTokens; c.post = ev.postTokens || c.post; c.point = ev.point || c.point; }
	if (ev.trigger && ev.trigger !== 'summary') c.trigger = ev.trigger;
	c.why.textContent = c.trigger === 'idle' ? IDLE_WHY : '';
	if (ev.text) { c.sum.textContent = ev.text; c.sum.hidden = false; } else c.sum.hidden = !c.sum.textContent;
	return paint(c);
}
const paint = (c) => { c.el.querySelector('.smlab b').textContent = c.done ? 'Context compacted' : 'Compacting the context'; c.el.querySelector('.smsum').textContent = compactLine(c); return c; };

/* A Quick thought's marks over his bubble (Ben, 2026-12-13: the wrapper hidden from the reader, still sent to the model; public/js/injected.js
   quickThought): a quiet "Quick thought" chip and, when the box guessed where it goes (or the router sent it on), a folded "Suggested: <chat>".
   It is a <details>: a tap, a click, or Enter / Space on it opens the guess and the chats it ruled out, links that open them (design guide §11).
   qt: the message's record; o: { sessions, identicon, identColor } as for sysRowEl. */
export function qtLine(qt, o) {
	const title = (c) => o.sessions.find((x) => x.id === c.id)?.title || c.title || 'A chat';
	const chat = (c) => h('a', { class: 'smchat', href: '/#/s/' + c.id, 'data-route': '#/s/' + c.id, title: 'Open ' + title(c), 'aria-label': 'Open ' + title(c), 'data-mark-c': c.id, style: `--pc:${o.identColor(c.id)}` }, o.identicon(c.id), h('span', null, trunc(title(c), 60)));
	const g = qt.guess, label = hintLabel(qt) && (g?.kind === 'continue' ? `Suggested: ${trunc(title(g.chat), 48)}` : hintLabel(qt));
	const body = g?.kind === 'continue' ? [h('div', null, 'The Quick thought box guessed this continues ', chat(g.chat))]
		: g?.kind === 'new' ? [h('div', null, `The Quick thought box guessed a new chat in ${g.project || 'Home'}.`), ...(g.ruledOut || []).map((r) => h('div', { class: 'qtout' }, 'Ruled out: ', chat(r), h('small', null, r.why)))]
		: qt.router ? [h('div', null, `The task board's router sent this to the Concierge rather than to a chat: ${qt.router}`)] : [];
	const how = `${QT_LABEL}${qt.via ? `, ${qt.via}` : ''}${qt.profile ? `, profile ${qt.profile}` : ''}`;
	return h('div', { class: 'qtline' }, h('span', { class: 'qtchip', role: 'note', title: how, 'aria-label': how }, QT_LABEL),
		label ? h('details', { class: 'qthint' }, h('summary', { title: 'Where the Quick thought box would put it' }, h('span', null, label)), h('div', { class: 'qtbody' }, ...body)) : null);
}
