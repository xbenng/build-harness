// The chat marks (Ben, 2026-11-16: "identicon"): a 5x5 mirrored pixel pattern and one of 12 hues from the session id, a chat's own seed
// and hue (MARKS), the data: SVG background, the open chat's mark in the header. Moved verbatim out of app.js (Stage 5 of the
// architecture roadmap, wave 2): a leaf with no app state, so it exports plain functions and needs no initX. The sidebar draws them
// on its rows and in the settings sheet's Mark box, theme.js takes the colour for the chat's accent, app.js takes the rest.
import { $, h, trunc } from '/js/core.js';
/* a mark for every chat (Ben, 2026-11-16: "identicon"): a 5x5 mirrored pixel pattern and one of 12 hues, both from the
   session id. Since 2026-12-05 a new chat's hue is drawn once from a shuffled bag on the server and comes as mark {hue, auto: true}
   (lib/marks.mjs), so chats made one after another never share a colour; older chats still hash theirs from the id. Drawn as an SVG data: background (img-src allows data:). A chat may carry its own mark (Ben, 2026-11-18: "allow for
   regenerating the identicon and selecting the color for a chat"): meta `mark` {seed, hue} on list rows and status, kept in MARKS;
   a seed redraws the pattern (hashed from id + seed), a hue replaces the hashed colour. Set in the chat's settings sheet (markBox()). */
const IDENT = new Map();
export const MARKS = new Map(), IDENT_HUES = [4, 28, 46, 78, 140, 168, 190, 212, 238, 268, 300, 334];
export const identHash = (id) => { let hsh = 2166136261; for (let i = 0; i < id.length; i++) { hsh ^= id.charCodeAt(i); hsh = Math.imul(hsh, 16777619); } return hsh >>> 0; };
/* Marks the page has not been told (Ben, 2026-12-21: "why does it sometimes show up as wrong color sometimes?"). A chat made since
   2026-12-05 has a hue the server drew from a bag (autoHue), so a mark drawn before the list or the chat's status names it (a chat just
   started, an archived one, the chip of a chat this one started, a notice) came out in the colour hashed from the id: the wrong one, and
   it stayed. Now an id drawn while its mark is not KNOWN is remembered (DRAWN) and repainted whenever its mark arrives (the list, a
   status, or the ask); once the first list is in (marksReady()), the ids it did not name are asked for once, in batches of 60 (GET
   /api/marks, setMarkSource() hands in the fetch). Repainted in place: `.ident[data-mark=id]` backgrounds, `[data-mark-c=id]` colour variables (the name in
   data-mark-v), then onMarkPaint(id) (the header and the chat's accent). Nothing runs at load. */
const KNOWN = new Set(), DRAWN = new Set(), ASK = { src: null, paint: null, ready: false, want: new Set(), timer: 0 };
export function setMarkSource(fetchMarks, onMarkPaint) { ASK.src = fetchMarks; ASK.paint = onMarkPaint; }
// the first list is in (app.js loadSessions): only now are the ids still not KNOWN asked for, so a normal page load asks nothing
export function marksReady() { if (ASK.ready) return; ASK.ready = true; askSoon(); }
function wantMark(id) {
	if (!id || KNOWN.has(id)) return;
	DRAWN.add(id); // drawn in the hashed colour: repainted whenever its mark arrives, from the list, a status or the ask
	if (ASK.want.has(id)) return; ASK.want.add(id); askSoon();
}
function askSoon() {
	if (!ASK.src || !ASK.ready || !ASK.want.size) return;
	clearTimeout(ASK.timer);
	ASK.timer = setTimeout(async () => {
		const ids = [...ASK.want].filter((x) => !KNOWN.has(x)); ASK.want.clear();
		for (let i = 0; i < ids.length; i += 60) { // the route takes 60 at a time
			const part = ids.slice(i, i + 60);
			for (const x of part) KNOWN.add(x); // asked once: an answer that never comes is not asked again and again
			let got = {}; try { got = (await ASK.src(part)) || {}; } catch { continue; }
			for (const x of part) if (x in got) noteMark(x, got[x]);
		}
	}, 40);
}
export function repaintMark(id) {
	const q = (a) => document.querySelectorAll(`[${a}="${CSS.escape(id)}"]`);
	for (const el of q('data-mark')) el.style.backgroundImage = identUrl(id);
	for (const el of q('data-mark-c')) el.style.setProperty(el.dataset.markV || '--pc', identColor(id));
	ASK.paint?.(id);
}
export const markFor = (id, m) => { if (m !== undefined) return m || null; wantMark(id); return MARKS.get(id) || null; };
export const sameMark = (a, b) => (a?.seed || '') === (b?.seed || '') && (a?.hue ?? -1) === (b?.hue ?? -1) && !a?.auto === !b?.auto;
export function noteMark(id, m) { // from a list row or a status; true when it changed
	KNOWN.add(id);
	// `auto`: the hue was given when the chat was made (lib/marks.mjs: a shuffled bag, so new chats differ), not picked in its Mark box
	m = m && (m.seed || Number.isInteger(m.hue)) ? { seed: m.seed || undefined, hue: Number.isInteger(m.hue) ? m.hue : undefined, auto: Number.isInteger(m.hue) && m.auto ? true : undefined } : null;
	if (sameMark(MARKS.get(id), m)) return false;
	if (m) MARKS.set(id, m); else MARKS.delete(id);
	if (DRAWN.has(id)) repaintMark(id); // something was drawn before its mark was known
	return true;
}
export const identHue = (id, m) => { m = markFor(id, m); return Number.isInteger(m?.hue) ? m.hue : IDENT_HUES[identHash(id) % IDENT_HUES.length]; };
export function hslHex(hue, S_, L) { const a = S_ * Math.min(L, 1 - L); const f = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return `#${f(0)}${f(8)}${f(4)}`; }
// a folder's own colour (Ben, 2026-11-30: "identify or embellish the identicon for like-project in the sidebar so they are visually
// categorized"; he picked a corner badge): one of the identicon hues by the folder's name, so it is the same on every browser and day.
// Home chats are the folder "Home" (the row passes `project || 'Home'`, as its tag does). Twelve hues: with more folders than that, two can share one; the tag under the row still names it.
export function folderColor(project) { return project ? hslHex(IDENT_HUES[identHash('folder:' + project) % IDENT_HUES.length], .7, .6) : null; }
// the folder's colour on a row's identicon (Ben, 2026-11-30: the corner badge was "too much and look too much like unread dots": "a glow
// plus an outline on the bottom and left edges"): a CSS variable and a class on the identicon itself, drawn with box-shadow (app.css .ident.fc)
export function folderIdent(el, fc) { if (fc) { el.classList.add('fc'); el.style.setProperty('--fc', fc); } return el; }
export function identColor(id, m) { return hslHex(identHue(id, m), .72, .66); } // the identicon's pattern colour as #rrggbb (chatAccent())
export function hexHue(hex) { // #rrggbb -> hue 0-359 (the colour picker; saturation and lightness stay the mark's own)
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
	if (!d) return 0; const hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
	return (Math.round(hh * 60) + 360) % 360;
}
export function identicon(id, m) { return h('span', { class: 'ident', 'aria-hidden': 'true', 'data-mark': m === undefined ? id : null, style: 'background-image:' + identUrl(id, m) }); } // data-mark: follows the chat's mark when it arrives late
/* the open chat's mark in the header too (Ben, 2026-11-17: "put the identicon in the chat header also"), left of its title */
export function headIdent(id) { const el = $('tident'); if (!el) return; el.hidden = !id; el.style.backgroundImage = id ? identUrl(id) : ''; }
// …with its folder's colour as on its sidebar row (Ben, 2026-12-03: "the same subtle project glow and edge outline"; app.css #tident.fc)
export function headFolder(fc) { const el = $('tident'); if (!el) return; el.classList.toggle('fc', !!fc); if (fc) el.style.setProperty('--fc', fc); else el.style.removeProperty('--fc'); }
export function identUrl(id, m) {
	m = markFor(id, m);
	const key = id + '|' + (m?.seed || '') + '|' + (m?.hue ?? '');
	let url = IDENT.get(key);
	if (!url) {
		const hue = identHue(id, m), cells = identCells(id, m).map((c) => `<rect x="${c.x}" y="${c.y}" width="4.5" height="4.5"/>`).join('');
		url = 'url("data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="hsl(${hue} 42% 22%)"/><g fill="hsl(${hue} 72% 66%)">${cells}</g></svg>`) + '")';
		if (IDENT.size > 2000) IDENT.clear();
		IDENT.set(key, url);
	}
	return url;
}
// the pattern's cells in the mark's 24-unit square (x, y of each 4.5 square; `pair` = its mirrored pair, for the living mark)
export function identCells(id, m) {
	m = markFor(id, m);
	let seed = identHash(m?.seed ? id + ':' + m.seed : id); const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
	const out = []; let n = 0;
	for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (rnd() > .45) { n++; out.push({ x: x * 4.4 + 1, y: y * 4.4 + 1, pair: y * 3 + x }); if (x < 2) out.push({ x: (4 - x) * 4.4 + 1, y: y * 4.4 + 1, pair: y * 3 + x }); }
	if (n < 3) out.push({ x: 9.8, y: 9.8, pair: 7 }, { x: 5.4, y: 5.4, pair: 4 }, { x: 14.2, y: 5.4, pair: 4 }); // never a near-empty tile
	return out;
}
// The chips naming another chat follow its name (Ben, 2026-12-23: "Why does this new chat say new chat for so long"). A chat's chip
// (transcript.js chatPill) and a plain chat link in a reply (markdown.js chatChip, its .crt) took the name once, when drawn: for a chat
// just started that was "New chat", and it stayed until a reload, while the Follow toggle beside it was repainted from each status.
// transcript.js paintPills() calls chatNames() on every status of the open chat, and loadSessions repaints that status after each list reload
// (a rename anywhere pings the feed), so the list's name shows as soon as the list has it. A link with its own text (no .crt) is left
// alone. Nothing runs at load.
export function chatNames(root, sessions) {
	const chips = root.querySelectorAll('a.startedchat[data-chat], a.chatref[data-chat]'); if (!chips.length) return;
	const names = new Map(); for (const x of sessions) if (x.title) names.set(x.id, x.title); // one pass over the list, not one per chip (a dispatcher chat links hundreds)
	for (const a of chips) {
		const t = names.get(a.dataset.chat), pill = a.classList.contains('startedchat'), el = a.querySelector(pill ? '.fpt' : '.crt');
		const want = t && (pill ? trunc(t, 50) : t);
		if (!want || !el || el.textContent === want) continue;
		el.textContent = want; if (pill) { a.title = 'Open ' + t; a.setAttribute('aria-label', 'Open ' + t); }
	}
}
