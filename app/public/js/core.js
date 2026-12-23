// Helpers every part of the page uses, moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-26): the DOM builder h(),
// $(), api(), toast(), fail(), ago(), trunc(), base() and the localStorage pair. Nothing here touches app state. api() needs one
// app-level thing, the lock screen, which app.js hands over once (hooks.locked, a wrapper around showLock from js/shell.js).
import { swipeAway } from './swipe-away.js';
import { upStroke, OWN_SWIPE, ownsSwipe } from './gesture.js'; // relative, like swipe-away: the same reason // relative: unit tests load core.js in Node, where /js/ does not resolve (same URL in the page)
export const $ = (id) => document.getElementById(id);
/* Swipe up on a quick-thought box sends it (Ben, 2026-11-30: "Swiping up for a quick thought should also send"): the same rule as
   the message bar's swipe up in app.js, for the board's capture box and the Quick thought sheet. `box` is the field's frame, `inp`
   its input, `btn` the ↑ button, `send` what Enter does. Only while the field has focus and holds text, not when it can still
   scroll down, not after a 300 ms rest (iOS long-press), not with text selected; clear upward stroke (10 px, twice the sideways
   distance), ↑ rises with the finger and lights past 32 px (or a quick flick), release past it sends, dragging back or a cancelled touch sends nothing. */
export function swipeUpSend(box, inp, btn, send) {
	const LINE = 32, SLOP = 8, REST_MS = 300, FLICK = 16, FLICK_V = 0.3; let quietUntil = 0; // same tuning as the chat bar (Ben, 2026-11-30: "less throw"), flick included
	const sw = upStroke({ line: LINE, slop: SLOP, restMs: REST_MS, flick: FLICK, flickV: FLICK_V }); // the stroke itself: js/gesture.js
	const paint = (lift, armed) => { btn.classList.toggle('swipe', lift > 0); btn.classList.toggle('armed', armed); btn.style.transform = lift > 0 ? `translateY(${-Math.min(lift, LINE + 24) * 0.6}px)` : ''; };
	const end = () => { sw.cancel(); paint(0, false); };
	box.addEventListener('touchstart', (e) => {
		end();
		if (e.touches.length !== 1 || document.activeElement !== inp || inp.disabled || !inp.value.trim() || inp.selectionStart !== inp.selectionEnd) return;
		if (e.target === inp && inp.scrollHeight - inp.clientHeight - inp.scrollTop > 1) return;
		sw.begin(e);
	}, { passive: true });
	box.addEventListener('touchmove', (e) => {
		const r = sw.move(e);
		if (!r) return;
		if (r.end) return end();
		paint(Math.max(r.up, 0), r.armed);
	}, { passive: false });
	box.addEventListener('touchend', (e) => {
		const r = sw.release(e); if (!r) return;
		if (r.on) quietUntil = performance.now() + 400; paint(0, false); if (r.go && inp.value.trim()) send();
	}, { passive: true });
	box.addEventListener('touchcancel', end, { passive: true });
	box.addEventListener('click', (e) => { if (performance.now() < quietUntil && e.target.closest?.('.send')) { e.preventDefault(); e.stopPropagation(); } }, true);
}
// Places whose touches are theirs (OWN_SWIPE, ownsSwipe): defined in js/gesture.js, re-exported here for the sidebar's edge swipe and the tests.
export { OWN_SWIPE, ownsSwipe };
// scroll behaviour for script-driven scrolls: Reduce Motion (Ben runs it on his Mac) means jump, not glide (2026-12-02 design review)
export const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
export const hooks = { locked: () => {} };

export function h(tag, attrs, ...kids) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) {
		if (v == null || v === false) continue;
		if (k === 'class') el.className = v;
		else if (k === 'html') el.innerHTML = v;
		else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
		else el.setAttribute(k, v === true ? '' : v);
	}
	for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
	return el;
}
// One look for "nothing here" everywhere (Ben 2026-12-02 design review, P2-12): what is empty, then how to start. cls adds to bd-empty.
export const emptyState = (title, hint, cls = '') => h('div', { class: 'bd-empty ' + cls }, title, hint ? h('span', { class: 'es-hint' }, hint) : null);
// timeout (ms, optional): give up then; the error has timedOut set, as the request may still have arrived (a message send, #114)
export async function api(method, url, body, { timeout } = {}) {
	let res, data;
	const signal = timeout && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined;
	try {
		res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal });
		data = await res.json().catch((e) => { if (signal?.aborted) throw e; return {}; });
	} catch (e) {
		if (signal?.aborted) throw Object.assign(new Error('No answer from the server in time. It may still have arrived.'), { timedOut: true });
		throw new Error('Cannot reach the server right now. Check the connection and try again.');
	}
	if (res.status === 401 && data.error === 'locked') { hooks.locked(); throw new Error('Locked'); }
	if (res.status === 401 && data.pair === '/pair/') { location.assign('/pair/'); throw new Error('Not paired'); } // remote access: this device was removed (lib/remote-access.mjs)
	if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
	return data;
}
export function ago(ts) {
	const s = Math.max(0, (Date.now() - ts) / 1000);
	if (s < 60) return 'now'; if (s < 3600) return `${Math.floor(s / 60)}m`; if (s < 86400) return `${Math.floor(s / 3600)}h`; if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
	return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export const base = (p) => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
export const trunc = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// The browser tab / window / Safari tab-list title for a chat (task board, 2026-11-27: "the chat name, then the project, with no
// duplicated or truncated noise"; 2026-12-03: 80, not 60, so "… requirements" and "… requirements (branch 2)" stay apart): its name's
// first line without markdown marks, cut at a word (a name its source already cut loses that ellipsis and any bracket left open),
// then the project, left out for Home and when the name already says it.
export const TAB_MAX = 80;
export function tabName(name, max = TAB_MAX) {
	let t = String(name ?? '').split('\n').map((l) => l.trim()).find(Boolean) || '';
	t = t.replace(/^(?:[#>*\-+]+(?:\s+|$)|\d+[.)](?:\s+|$))+/, '').replace(/\*+|`+|__+/g, '').replace(/\s+/g, ' ').trim();
	const cut = (s) => s.replace(/\s*[(\[{][^)\]}]*$/, '').replace(/[\s,;:.\u2026-]+$/, '');
	if (/(?:\u2026|\.\.\.)$/.test(t) || /[(\[{][^)\]}]*$/.test(t)) t = cut(t); // the source's own cut: drop its ellipsis and a bracket it left open
	if (t.length > max) { const w = t.slice(0, max).replace(/\s+\S*$/, '').slice(0, max - 1); t = cut(w.length >= max / 2 ? w : t.slice(0, max - 1)) + '\u2026'; }
	return t;
}
// The title of a view that is not a chat, or null (a chat, or home): what it is, then "Build" (task board, 2026-12-03: every view says
// what it is; a desktop, file or meeting opened inside the page is named, instead of keeping the last chat's title). `meeting`: the
// meetings page's own title (js/meetings.js keeps it in S.mtgTitle), which knows a meeting's name once it has loaded.
const PAGE_NAMES = { '#/board': 'Board', '#/jobs': 'Jobs', '#/projects': 'Projects', '#/meetings': 'Meetings', '#/term': 'Terminal', '#/viz': 'Agents', '#/desk': 'Desktop', '#/whats-new': 'What\u2019s new' };
export function pageTitle(hash, meeting) {
	hash = String(hash || '');
	if (/^#\/meetings(?:[/?]|$)/.test(hash)) return meeting || 'Meetings \u00b7 Build';
	if (PAGE_NAMES[hash]) return `${PAGE_NAMES[hash]} \u00b7 Build`;
	const dk = /^#\/desk\/(?:(\d{1,4})|t-([a-z0-9._-]{1,40}))$/.exec(hash); // the router's own pattern (routeTo() in app.js)
	if (dk) return dk[1] ? `Desktop ${dk[1]} \u00b7 Build` : `${dk[2]} \u00b7 Desktop`; // a display by its number, a tunnel machine by its name
	const v = /^#\/view\?p=([^&]+)/.exec(hash);
	if (v) { let p = v[1]; try { p = decodeURIComponent(p); } catch {} p = p.replace(/:\d+(?:-\d+)?$/, ''); return `${trunc(p.split(/[/\\]/).filter(Boolean).pop() || p, 60) || 'File'} \u00b7 Build`; } // a file name keeps its __ and *: no markdown here
	return null;
}
export function tabTitle(name, project) {
	const t = tabName(name) || 'New chat';
	const p = String(project ?? '').trim(), words = (s) => ' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
	if (!p || /^home$/i.test(p) || words(t).includes(words(p))) return t;
	return `${t} \u00b7 ${p}`;
}
// The bottom toast (design guide 2026-12-08, Ben: "keep both, same look" as the notices): 5 s (6 with an action, or action.ms),
// paused while the pointer or focus is on it, swiped right, left or down to dismiss by touch, mouse drag or trackpad (swipeAway, js/swipe-away.js).
export function toast(text, action) {
	const t = $('toast'), ms = action?.ms || (action ? 6000 : 5000);
	const hide = () => { clearTimeout(toast.timer); t.hidden = true; }, arm = () => { clearTimeout(toast.timer); toast.timer = setTimeout(hide, ms); };
	if (!toast.reset) { toast.reset = swipeAway(t, hide); t.addEventListener('pointerenter', () => clearTimeout(toast.timer)); t.addEventListener('pointerleave', () => !t.hidden && arm()); t.addEventListener('focusin', () => clearTimeout(toast.timer)); t.addEventListener('focusout', () => !t.hidden && arm()); }
	toast.reset();
	t.replaceChildren(...[text, action ? h('button', { type: 'button', onclick: () => { hide(); action.run(); document.dispatchEvent(new Event('focus-return')); } }, action.label) : null].filter(Boolean));
	t.hidden = false; arm();
}
export const fail = (err) => toast(err.message || String(err));
/* Screen readers (design guide §12, 2026-12-23): what arrives in the open chat that a sighted reader would notice is said through one hidden
   polite region (#sr-say in index.html): a finished reply with its first sentence, a question or approval card. Emptied first, so the same
   words twice are said twice; what arrives together is said together, none lost. firstSentence(md): a reply's opening words as plain text (code, link targets and Markdown marks dropped), 160 characters at most; only the first 1500 characters are read, so a huge one-line reply costs nothing. */
export function announce(text) { if (!text) return; const r = $('sr-say'); if (!r) return; (announce.q ||= []).push(text); if (announce.t) return; r.textContent = ''; announce.t = setTimeout(() => { announce.t = null; r.textContent = announce.q.join(' '); announce.q = []; }, 60); } // what comes within 60 ms is said together
export function firstSentence(src) {
	const s = String(src ?? '').slice(0, 1500).replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`([^`\n]*)`/g, '$1').replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/<\/?[A-Za-z][^>\n]*>/g, ' ')
		.replace(/^[ \t]*(?:(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]+|\|[ \t]*)/gm, '').replace(/(\*\*|__|~~|\*)(\S(?:.*?\S)?)\1/g, '$2').replace(/\s+/g, ' ').trim();
	const one = /^.*?[.!?](?=\s|$)/.exec(s)?.[0] || s;
	return one.length > 160 ? `${one.slice(0, 157).trimEnd()}…` : one;
}
/* a note's times in this page's own zone (lib/local-times.mjs, 2026-12-19): the server wrote each time in its zone; ev.times = [{ ms, style, s }] */
export const fmtAt = (ms, style = 'near', now = Date.now()) => { const d = new Date(ms), t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); return style === 'wday' ? d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : style === 'full' ? d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : d.toDateString() === new Date(now).toDateString() ? t : `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, ${t}`; };
export const localTimes = (ev) => { const text = String(ev?.text ?? ''), ts = (Array.isArray(ev?.times) ? ev.times : []).filter((x) => x?.s && x.ms > 0).sort((a, b) => b.s.length - a.s.length); if (!ts.length) return text; const re = new RegExp(ts.map((x) => x.s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g'); return text.replace(re, (m) => fmtAt(ts.find((x) => x.s === m).ms, ts.find((x) => x.s === m).style)); }; // one pass, longest first: a swapped time is never swapped again
export const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
export const lsSet = (k, v) => { try { if (v == null || v === '') localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} };
// What differs per install (lib/site.mjs on the server): the user's name, the machine's label, the page's origin, optional links.
// Generic defaults until app.js's boot call to /api/me hands them over (setSite). Read SITE.x when it is used, never copy it at load.
export const SITE = { origin: '', userName: 'the user', userS: "the user's", hostLabel: 'this machine', hostmon: null, vscodeTunnel: null };
export function setSite(s) { if (s) Object.assign(SITE, s); SITE.userS = `${SITE.userName}'s`; }
// the user's name for a RegExp source, capitalised as messages start with it ("Ben answered …"); read when used
export const userRe = () => (SITE.userName.charAt(0).toUpperCase() + SITE.userName.slice(1)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* Search and hidden job runs (Ben 2026-12-02 design review, P1-3): while job runs are hidden a search leaves them out too and
   says how many matched, with a button that shows them. isHidden(row) is the list's own test. */
export function splitJobHits(rows, isHidden) { const keep = rows.filter((s) => !isHidden(s)); return { rows: keep, hits: rows.length - keep.length }; }
export const jobHitsLine = (n, onShow) => h('div', { class: 'empty more jobhits' }, `${n} matching job run${n === 1 ? '' : 's'} hidden \u2014 `, h('button', { class: 'scratchtog jobstog', type: 'button', onclick: onShow }, 'show'));
/* Pictures at the size they are shown (Ben, 2026-12-11, memory audit: "right-sized pictures"; the server shrinks them, lib/picsize.mjs):
   boxQ(w, h, cover) asks for a box of w×h CSS pixels in device pixels (cover: a tile that crops to fill; h 0 = any height); tileSrc()
   an attached picture (/uploads, /cache) in a px tile. The file viewer and the lightbox still open the file itself. */
export const CHAT_W = 760; // the chat column (.log > * in app.css)
export const pxOf = (css) => Math.ceil(css * Math.min(3, devicePixelRatio || 1));
export const boxQ = (w, h = 0, cover = false) => `&w=${pxOf(w)}${h ? '&h=' + pxOf(h) : ''}${cover ? '&fit=cover' : ''}`;
export const tileSrc = (src, px) => (/^\/(uploads|cache)\/[\w.-]+(\/[\w.-]+)?\.(png|jpe?g|webp)$/i.test(src) ? `${src}?${boxQ(px, px, true).slice(1)}` : src);
/* Change the page's route without a new history entry (memory audit 2026-12-14: Safari keeps a full-window snapshot of every
   history entry for as long as the tab lives, ~20-40 MB each; a tab open for days reached 5.66 GB). Like app.js go(), but through
   hashchange, so the code paths that used `location.hash =` behave as before. */
export function goHash(hash) { if (location.hash === hash) return; history.replaceState(null, '', hash); dispatchEvent(new HashChangeEvent('hashchange')); }
/* A text box sized to its text: fitHeight(ta, hold, cap) measures `ta` at its content height and returns that height, capped. The usual
   trick collapses it (height auto, one row) to read scrollHeight, and for that forced layout everything around it shrank too: the message
   box got shorter, so the transcript above got taller, and Firefox clamped the transcript's scroll position when it sat at the end; with the
   box back at its height it was left 78 px short of the end on every keystroke, and in a busy chat the follow glided it back at the clock's
   next tick: the transcript jumped up and down while typing (David, 2026-12-17, Firefox on Windows; Chromium keeps the position).
   `hold` (the message box's footer) keeps its height as a min-height while `ta` is measured, so nothing outside it changes size. Hold a
   block, never a flex or grid container that would stretch `ta` (it would measure as tall as what holds it), and none under a CSS zoom or
   scale (the held height is read from the drawn box, in zoomed pixels). */
export function fitHeight(ta, hold, cap = Infinity) {
	if (hold) hold.style.minHeight = `${hold.getBoundingClientRect().height}px`; // the exact height: offsetHeight rounds, and a rounded-up hold made the transcript 1 px shorter on a phone
	ta.style.height = 'auto'; const px = Math.min(ta.scrollHeight, cap); ta.style.height = `${px}px`;
	if (hold) hold.style.minHeight = '';
	return px;
}
