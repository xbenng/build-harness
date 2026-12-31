// The app's small SVG icons in one place, so an action looks the same wherever it appears (Ben 2026-12-02, "fill in icons where
// appropriate"). Each entry is the markup the header, sidebar footer and row already drew, with its own viewBox and stroke width;
// move, fork, sleep and archive had none and are drawn the same way (24 box, round strokes). index.html's static copies are the same
// shapes. Pure: nothing runs at load. iconSvg() is the string (for innerHTML), icon() a span for h().
import { h } from '/js/core.js';
const S = (body, extra = {}) => ({ vb: 24, body, ...extra });
const S16 = body => S(body, { vb: 16 }); // a 16 box (drawn at 16 units; the stroke is scaled to the box in iconSvg)
export const ICONS = {
	files: S('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>'),
	terminal: S('<path d="M5 7l5 5-5 5M12 18h7"/>'),
	desktop: S('<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="M8.5 20h7M12 16v4"/>'),
	desktopOff: S('<path d="M8 4h11.4A1.6 1.6 0 0 1 21 5.6v8.8a1.6 1.6 0 0 1-.3.9M16 16H4.6A1.6 1.6 0 0 1 3 14.4V5.6M8.5 20h7M12 16v4M4 3.5l16 16"/>'),
	meeting: S('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.1a4.6 4.6 0 0 1 4.8 4.9"/>'),
	bell: S('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
	lock: S('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
	bellOff: S('<path d="M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l1.5 2H8"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="M4 4l16 16"/>'),
	pin: { vb: 16, fill: true, body: '<path d="M10.2 1.6 14.4 5.8l-1.3.5-2.3 2.3.3 3.2-1.4 1.4-2.7-2.7L3 14.5l-.5-.5 4-4L3.800 7.3l1.4-1.4 3.2.3 2.3-2.3z" fill="currentColor"/>' },
	// 16-box shapes that moved in from viewer.js, transcript.js (wave 3): copy / copied, hide, pinOff (the filled `pin` is its on state), read aloud
	copy: S16('<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 3.5V3A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/>'),
	check: S16('<path d="m3 8.5 3.2 3L13 4.5"/>'),
	eyeOff: S16('<path d="M1.6 8s2.4-4.3 6.4-4.3S14.4 8 14.4 8s-2.4 4.3-6.4 4.3S1.6 8 1.6 8z"/><circle cx="8" cy="8" r="1.9"/><path d="M2.5 13.5 13.5 2.5"/>'),
	eyeSmall: S16('<path d="M1.6 8s2.4-4.3 6.4-4.3S14.4 8 14.4 8s-2.4 4.3-6.4 4.3S1.6 8 1.6 8z"/><circle cx="8" cy="8" r="1.9"/>'),
	pinOff: S16('<path d="M10.2 1.6 14.4 5.8l-1.3.5-2.3 2.3.3 3.2-1.4 1.4-2.7-2.7L3 14.5l-.5-.5 4-4L3.8 7.3l1.4-1.4 3.2.3 2.3-2.3z"/>'),
	speaker: S16('<path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="currentColor" stroke="none"/><path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.3 3.7a6 6 0 0 1 0 8.6"/>'),
	// the conversation-mode mark (js/convo.js), the split / full-screen toggles of the viewer (js/viewer-split.js)
	wave: S('<path d="M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10v4"/>'),
	split: S('<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M4 11h16"/><path d="M7 7.3h6"/>'),
	fullscreen: S('<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>'),
	move: S('<path d="M4 12h13M12.5 6.5 18 12l-5.5 5.5"/><path d="M21 5v14"/>'),
	popout: S('<path d="M14 4h6v6M20 4l-8 8M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
	archive: S('<rect x="3" y="4.5" width="18" height="4" rx="1"/><path d="M5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V8.5M10 12.5h4"/>'),
	fork: S('<circle cx="6" cy="5.5" r="2.2"/><circle cx="18" cy="5.5" r="2.2"/><circle cx="12" cy="18.5" r="2.2"/><path d="M6 7.7v1.3a2.5 2.5 0 0 0 2.5 2.5h7A2.5 2.5 0 0 0 18 9V7.7M12 11.5v4.8"/>'),
	// controls (dr-controls 2026-12-02): the glyphs ☰ ＋ ↑ ↓ ✕ and the find arrows, drawn so they do not depend on font fallback
	menu: S('<path d="M4 7h16M4 12h16M4 17h16"/>'),
	plus: S('<path d="M12 5v14M5 12h14"/>'),
	minus: S('<path d="M5 12h14"/>'),
	up: S('<path d="M12 19V5M6 11l6-6 6 6"/>'),
	down: S('<path d="M12 5v14M6 13l6 6 6-6"/>'),
	close: S('<path d="M6 6l12 12M18 6L6 18"/>'),
	chevUp: S('<path d="M6 15l6-6 6 6"/>'),
	chevDown: S('<path d="M6 9l6 6 6-6"/>'),
	back: S('<path d="M15 5l-7 7 7 7"/>'),
	chevLeft: S('<path d="M14.5 6l-6 6 6 6"/>'), chevRight: S('<path d="M9.5 6l6 6-6 6"/>'), // the media overlay's previous / next (js/media-overlay.js)
	stop: { vb: 24, fill: true, body: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>' },
	more: { vb: 24, fill: true, body: '<circle cx="5.5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="18.5" cy="12" r="1.8" fill="currentColor"/>' }, // design guide: no text glyphs as icons (⋯)
	clock: S('<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M4.5 5.5l2-2M19.5 5.5l-2-2"/>'), // wake-ups and scheduled runs (was the ⏰ emoji)
	sleep: S('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'),
	// wide tables (js/md-tables.js): arrows out from the middle = spread; arrows in to it = back to the column
	widen: S('<path d="M3 12h18M7 7.5 2.5 12 7 16.5M17 7.5l4.5 4.5-4.5 4.5"/>'),
	// table tools (js/table-tools.js): the columns list, reset view
	columns: S('<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M9.2 4.5v15M14.8 4.5v15"/>'),
	reset: S('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>'),
	// the VS Code logo mark, drawn here as a plain inline shape (ribbon with the open bracket and the cut-out wedge), in its own blue: not a monochrome UI icon
	vscode: { vb: 24, fill: true, body: '<path fill="#2489ca" fill-rule="evenodd" d="M17.5 2.2 21.5 4.1v15.8l-4 1.9-9-8.2-4.3 3.3-1.7-.9V8l1.7-.9 4.3 3.3zM17.5 7.2v9.6L12 12z"/>' },
	narrow: S('<path d="M2 12h7.5M22 12h-7.5M5.5 7.5 10 12l-4.5 4.5M18.5 7.5 14 12l4.5 4.5"/>'),
	// the file viewer's header (Ben 2026-12-05, "replace the text buttons with clear icons"): source / rendered, outline, edit,
	// the raw file, download, refresh; Pop out (a popup window, once New tab) is popout, Full width / Column are widen / narrow, Back is back
	code: S('<path d="M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5"/>'),
	chart: S('<path d="M4 19.5h16M7.5 16v-4M12 16V7.5M16.5 16v-6"/>'), // a CSV column's chart (js/csv-view.js)
	rainbow: S('<path d="M3 17.5a9 9 0 0 1 18 0M6.5 17.5a5.5 5.5 0 0 1 11 0M10 17.5a2 2 0 0 1 4 0"/>'), // a CSV's Source view coloured by column
	eyeoff: S('<path d="M4 4l16 16M9.9 5.8A8.9 8.9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.3 7.6C3.9 9.3 2.5 12 2.5 12S6 18.5 12 18.5a8.6 8.6 0 0 0 4.1-1M10 10.3a2.8 2.8 0 0 0 3.8 3.9"/>'), // hide a CSV column (js/csv-view.js)
	eye: S('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
	outline: S('<path d="M4 6h16M8 12h12M8 18h12"/>'),
	edit: S('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
	file: S('<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4"/>'),
	download: S('<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/>'),
	previews: S('<path d="M4 5h9"/><rect x="4" y="9" width="16" height="11" rx="2"/><path d="m4.5 18.5 4.5-4.5 3 3 2.5-2.5 5 4.5"/>'), // linked files shown inline in a Markdown file (initMdInline): a link line over a picture
	refresh: S('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>'),
	// public links (Ben 2026-12-10): a row's chevron, a link, the iOS-style share arrow, the globe of a public link, a reply bubble
	chevRight: S('<path d="M9.5 6l6 6-6 6"/>'),
	link: S('<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>'),
	share: S('<path d="M12 3.5v11M8 7.5l4-4 4 4"/><path d="M8.5 10.5H6.5A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5h-2"/>'),
	warn: S('<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2v.1"/>'), // a problem (the CAN database viewer's warnings)
	globe: S('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.5 5.1 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.1-3.5-8.5s1.1-6.2 3.5-8.5z"/>'),
	bubble: S('<path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z"/>'),
	// a side chat: the chat, and a smaller one beside it (not fork, which is a copy of the chat to carry on from)
	sideChat: S('<path d="M9.5 15H8l-4.5 3.5V5A1.5 1.5 0 0 1 5 3.5h11.5A1.5 1.5 0 0 1 18 5v2.5"/><path d="M14 11h5.5a1.5 1.5 0 0 1 1.5 1.5v8l-3.5-3H14a1.5 1.5 0 0 1-1.5-1.5v-3.5A1.5 1.5 0 0 1 14 11z"/>'),
	suggest: S('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/><path d="M15 20h5"/>'),
};
// One optical stroke (design guide 7): about 1.5 px on screen at every size, so the stroke in viewBox units is 1.5 * vb / size
// (24 box: 36 / size; 20 px 1.8, 18 px 2, 16 px 2.25, 14 px 2.57, 12 px 3), 2 decimals. An entry with `fixed: true` keeps its own `sw`.
export const strokeFor = (i, size) => i.fixed && i.sw ? i.sw : Math.round(100 * Math.min(1.5 * i.vb / size, i.vb / 10)) / 100; // ~1.5 px on screen, capped at 2.4 in a 24 box (12-13 px icons went blobby at 3)
export function iconSvg(name, size = 20) {
	const i = ICONS[name]; if (!i) return '';
	const attrs = i.fill ? '' : ` fill="none" stroke="currentColor" stroke-width="${strokeFor(i, size)}" stroke-linecap="round" stroke-linejoin="round"`;
	return `<svg viewBox="0 0 ${i.vb} ${i.vb}" width="${size}" height="${size}"${attrs} aria-hidden="true">${i.body}</svg>`;
}
// put an icon in an existing element (a button made in index.html or by a module): replaces its glyph or markup
export const setIcon = (el, name, size = 20) => { el.innerHTML = iconSvg(name, size); return el; };
export const icon = (name, size = 20) => h('span', { class: 'ico', html: iconSvg(name, size) });
