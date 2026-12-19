// Theming: the font, the accent colour, the open chat's colour and the profile colours (Ben, 2026-11-16 and 2026-11-17), moved verbatim out
// of app.js (page modules, stage 5 s5w1 lane). The `let`s ACCENT, ACCENT_OVER and ACOL stay in app.js (boot code reads them and the
// prefs sync writes them) and are reached through `st` accessors (FONT stays there too; only settings.js reads it), never copied. Touches nothing at load: app.js calls initTheme(ctx) once,
// before those `let`s, and gets back the functions the rest of the page (and App Settings) calls.
import { h, lsSet } from '/js/core.js';
// Your messages' look (Ben, 2026-12-10: "make them selectable - quote and bubble"), per browser: 'bubble' (default) or 'quote'.
// <html data-msg> drives app.css; nothing runs at load, initTheme applies the saved choice.
export const MSG_STYLES = [['bubble', 'Bubble', 'On the right in a tinted bubble'], ['quote', 'Quote', 'No box: your text behind a bar']];
export function setMsgStyle(v) {
	v = v === 'quote' ? 'quote' : 'bubble'; document.documentElement.dataset.msg = v;
	try { if (v === 'bubble') localStorage.removeItem('msgStyle'); else localStorage.setItem('msgStyle', v); } catch {}
	return v;
}
// Text size (Thomas, 2026-12-19: "the text in this tool is really small ... I run a very high DPI screen"), per browser: the whole
// page scaled with CSS zoom on <html>, since its sizes are in px. Framed pages (desktops, the terminal, the map) keep their own.
export const TEXT_SIZES = [90, 100, 110, 125, 140, 160];
export function setTextSize(pct) {
	const v = TEXT_SIZES.includes(Number(pct)) ? Number(pct) : 100, root = document.documentElement;
	// framed pages are zoomed back to 100% (--tzinv, app.css html.tz iframe): zoomed with the page, the Desktop viewer fitted the
	// picture to the wrong size and cropped it (Thomas at 110%, 2026-12-19), as Safari's own page zoom did to the map behind chats
	if (v === 100) { root.style.removeProperty('zoom'); root.style.removeProperty('--tzinv'); root.classList.remove('tz'); }
	else { root.style.zoom = String(v / 100); root.style.setProperty('--tzinv', String(100 / v)); root.classList.add('tz'); }
	try { if (v === 100) localStorage.removeItem('textSize'); else localStorage.setItem('textSize', String(v)); } catch {}
	return v;
}
export function initTheme(ctx) {
try { setMsgStyle(localStorage.getItem('msgStyle')); } catch { setMsgStyle('bubble'); }
try { setTextSize(localStorage.getItem('textSize')); } catch {}
const { st, prefPut, identColor, paintSessions, setStatus } = ctx;
// Font (Ben, 2026-11-16): any Google Fonts family, per browser. The server self-hosts it (POST /api/font), the page only links /userfonts/…
function setFont(f) {
	const root = document.documentElement; let link = document.getElementById('userfont');
	if (f?.family && f.css) {
		if (!link) { link = document.createElement('link'); link.id = 'userfont'; link.rel = 'stylesheet'; document.head.append(link); }
		if (link.getAttribute('href') !== f.css) link.href = f.css;
		root.style.setProperty('--ui-font', `"${f.family}"`); root.classList.add('userfont');
		try { localStorage.setItem('font', JSON.stringify({ family: f.family, css: f.css })); } catch {}
	} else { link?.remove(); root.style.removeProperty('--ui-font'); root.classList.remove('userfont'); try { localStorage.removeItem('font'); } catch {} f = null; }
	return f;
}
// Accent colour (Ben, 2026-11-16: "make the accent color selectable"), per browser. One colour in, three tokens out: the accent,
// a soft tint of it over the page background, and black or white text for on top of it, whichever reads better.
const ACCENTS = [['', 'Indigo'], ['#5b9dff', 'Blue'], ['#2fc6b3', 'Teal'], ['#5ecb7a', 'Green'], ['#f2b84b', 'Amber'], ['#ff8a5c', 'Coral'], ['#ff6fa5', 'Pink'], ['#b78cff', 'Violet'], ['#d9d6d0', 'Stone']];
// paintAccent() draws a colour; the open chat's profile colour (chatAccent()) wins over the browser's accent while a chat is open.
// --accent-base always holds the browser's own accent (profile tags with no colour of their own use it).
// (ACCENT_OVER stays a let in app.js: reached as st.ACCENT_OVER)
function paintAccent(hex, base) {
	const root = document.documentElement, ok = (x) => /^#[0-9a-f]{6}$/i.test(x || '');
	const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
	const fg = (x) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.36 ? '#14131a' : '#ffffff'; };
	const soft = (x) => `color-mix(in srgb, ${x} 24%, var(--bg))`;
	const set = (k, v) => (v ? root.style.setProperty(k, v) : root.style.removeProperty(k));
	set('--accent-base', ok(base) && base); set('--accent-base-fg', ok(base) && fg(base)); set('--accent-base-soft', ok(base) && soft(base));
	// the sidebar keeps the browser's accent; only its selected row takes the open chat's colour (#drawer rules at the end of app.css)
	const chat = ok(hex) && hex !== base; set('--chat-accent', chat && hex); set('--chat-accent-fg', chat && fg(hex)); set('--chat-accent-soft', chat && soft(hex));
	if (!ok(hex)) { for (const k of ['--accent', '--accent-soft', '--accent-fg']) root.style.removeProperty(k); return; }
	root.style.setProperty('--accent', hex);
	root.style.setProperty('--accent-fg', fg(hex));
	root.style.setProperty('--accent-soft', soft(hex));
}
function setAccent(hex) {
	const v = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.toLowerCase() : '';
	try { if (v) localStorage.setItem('accent', v); else localStorage.removeItem('accent'); } catch {}
	paintAccent(st.ACCENT_OVER || v, v);
	return v;
}
// the choice is shared by every browser: a pick here goes to the server, which tells the other open pages (see prefs sync)
let accentTimer = 0;
const pickAccent = (hex) => { const v = setAccent(hex); clearTimeout(accentTimer); accentTimer = setTimeout(() => prefPut({ accent: v }).then((r) => { if (r?.at) { try { localStorage.setItem('accentAt', String(r.at)); } catch {} } }), 400); return v; }; // the system picker fires while dragging
// a colour per profile (Ben, 2026-11-17: "allow for selecting color by profile"), shared by every browser through prefs.json like
// the accent; localStorage is the instant copy. Used by each chat's profile tag and the profile's filter chip; none = the accent.
const acctStyle = (a) => /^#[0-9a-f]{6}$/i.test(st.ACOL[a] || '') ? `--ac:${st.ACOL[a]}` : null;
// the open chat's accent is its identicon's colour (Ben, 2026-11-17: "make the accent colors for each chat follow the profile color", then
// "or it should actually follow the identicon color"): the mark's pattern colour, hsl(hue 72% 66%), as hex. The board, jobs and the
// empty page keep the browser's accent.
function chatAccent() {
	const c = /^#\/s\//.test(location.hash) && st.S.current ? identColor(st.S.current) : '';
	if (c === st.ACCENT_OVER) return; st.ACCENT_OVER = c; paintAccent(c || st.ACCENT, st.ACCENT);
}
const acctTag = (a, style = '') => h('span', { class: 'tag acctag', style: [acctStyle(a), style].filter(Boolean).join(';') || null }, a);
function setAcctColors(m) {
	const next = m && typeof m === 'object' ? m : {};
	if (JSON.stringify(next) === JSON.stringify(st.ACOL)) return;
	st.ACOL = next; lsSet('acctColors', JSON.stringify(st.ACOL)); paintSessions(true); if (st.S.status) setStatus(st.S.status); // the header's profile tag
}
return { setFont, ACCENTS, paintAccent, setAccent, pickAccent, acctStyle, chatAccent, acctTag, setAcctColors };
}
