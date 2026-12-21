/* Share Ben's own control events with the chat (Ben, 2026-12-07, task board: "when Ben drives a remote desktop from the viewer, give
   the option to forward his control events into the chat as context"). The viewer (public/desktop/share.js) records what they do while
   the Share toggle is on and posts it in bursts to POST /api/desktop/<id>/share; this file checks it and words it for Claude.
   What never comes here: text typed there. Over VNC, RDP or a tunnel the viewer sees pixels only and cannot tell a password field from any
   other, so no printable key is ever recorded, only that something was typed ({k:'text'}); named keys (Enter, Tab, arrows) and shortcuts
   (ctrl+c) are. Clipboard text put on the desktop is recorded as {k:'paste'} without its content. */
import { USER_NAME } from './site.mjs';
export const SHARE_MAX = 120;          // events in one post
export const SHARE_MIN_GAP_MS = 1500;  // one post per desktop per this long (the page sends a burst after ~4 s of quiet)
const BUTTONS = new Set(['left', 'middle', 'right']);
const DIRS = new Set(['up', 'down', 'left', 'right']);
// a key name the way the viewer writes it: modifiers joined with +, then an X keysym name (Return, Tab, F5, a letter for ctrl+c)
const KEY_RE = /^(?:(?:ctrl|shift|alt|altgr|super)\+){0,4}[A-Za-z0-9_]{1,24}$/;
const int = (v, max = 16384) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : null; };
const cnt = (v) => Math.max(1, Math.min(999, Math.round(Number(v)) || 1));

// keeps only events of a known shape, with numbers clamped and names checked; anything else is dropped, never echoed
export function cleanEvents(list) {
	if (!Array.isArray(list)) return [];
	const out = [];
	for (const e of list.slice(0, SHARE_MAX)) {
		if (!e || typeof e !== 'object') continue;
		const t = int(e.t, 3_600_000) ?? 0;
		if (e.k === 'click' && BUTTONS.has(e.b) && int(e.x) != null && int(e.y) != null) out.push({ k: 'click', b: e.b, x: int(e.x), y: int(e.y), n: Math.min(3, cnt(e.n)), t });
		else if (e.k === 'drag' && BUTTONS.has(e.b) && [e.x, e.y, e.x2, e.y2].every((v) => int(v) != null)) out.push({ k: 'drag', b: e.b, x: int(e.x), y: int(e.y), x2: int(e.x2), y2: int(e.y2), t });
		else if (e.k === 'scroll' && DIRS.has(e.dir) && int(e.x) != null && int(e.y) != null) out.push({ k: 'scroll', dir: e.dir, n: cnt(e.n), x: int(e.x), y: int(e.y), t });
		else if (e.k === 'key' && typeof e.name === 'string' && KEY_RE.test(e.name)) out.push({ k: 'key', name: e.name, n: cnt(e.n), t });
		else if (e.k === 'text' || e.k === 'paste') out.push({ k: e.k, t });
	}
	return out;
}

const line = (e) => {
	const at = (x, y) => `(${x}, ${y})`;
	switch (e.k) {
		case 'click': return `${e.n === 2 ? 'double-clicked' : e.n === 3 ? 'triple-clicked' : 'clicked'}${e.b === 'left' ? '' : ` ${e.b}`} at ${at(e.x, e.y)}`;
		case 'drag': return `dragged${e.b === 'left' ? '' : ` (${e.b} button)`} from ${at(e.x, e.y)} to ${at(e.x2, e.y2)}`;
		case 'scroll': return `scrolled ${e.dir}${e.n > 1 ? ` ×${e.n}` : ''} at ${at(e.x, e.y)}`;
		case 'key': return `pressed ${e.name}${e.n > 1 ? ` ×${e.n}` : ''}`;
		case 'text': return 'typed some text (not recorded)';
		case 'paste': return 'put text on its clipboard (not recorded)';
		default: return null;
	}
};
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });

/* The note Claude gets, as a turn of its own when the chat is idle (Ben's pick: live); the screenshot sentence is added on delivery
   (withShot). d: the desktop (Desktops.pub). Kept well under noteFollow's 4000-character cap: at most 50 lines. */
export function shareText(d, events, { start, end, user = USER_NAME } = {}) {
	const name = d.kind === 'tunnel' ? `the tunnel machine "${d.display}"` : `desktop ${d.display}${d.label ? ` (${d.label})` : ''}${d.remote ? `, an ${d.remote.protocol.toUpperCase()} session to ${d.remote.host}` : ''}`;
	const lines = events.map(line).filter(Boolean);
	const shown = lines.slice(0, 50).map((l) => `- ${l}`);
	if (lines.length > shown.length) shown.push(`- and ${lines.length - shown.length} more`);
	const size = d.width && d.height ? `; positions in desktop pixels of ${d.width}x${d.height}` : '; positions in desktop pixels';
	return `<system-reminder>${user} is driving ${name} in build's viewer, sharing these actions with this chat live (the Share switch in the viewer turns it off). ${clock(start)} to ${clock(end)}${size}:\n${shown.join('\n')}\nTake this as context for what ${user} is doing there: do not act on the desktop unless asked, and keep any reply to one short line (or none) unless it helps with the work in this chat.</system-reminder>`;
}

// how a share note recognises itself when a chat is read back (lib/chat.mjs normalizeMsg: its attached screen stays hidden with it)
export const SHARE_NOTE = /^<system-reminder>[\s\S]{0,200}? is driving [\s\S]{0,400}? in build's viewer, sharing these actions/;
// the screenshot sentence, put inside the note's last reminder (a message carries at most one picture: the newest)
export const shotLine = (attached, id) => (attached ? 'A screenshot of the screen at the end is attached.' : `Use desktop_screenshot (id "${id}") to see the screen.`);
export const withShot = (text, line) => { const at = text.lastIndexOf('</system-reminder>'); return at < 0 ? `${text}\n${line}` : `${text.slice(0, at)} ${line}${text.slice(at)}`; };

/* Live, with a brake (review, 2026-12-07): each turn re-reads the whole chat, so a share note starts a turn at most once per chat every
   gapMs. Into a running turn it always goes at once (no turn of its own); inside the gap it waits in a list of its own (not the chat's
   followNotes, whose other notes are meant for Ben's next message) and when the gap ends what waited goes in one message: into a
   running turn, else as one turn. Screens (Ben: "always send it screenshots"): at most one picture per chat per gap, the newest; it is
   stored (store(v, jpg) → images) only when it is sent, so a dropped one never lands on disk (review); a message without one says how to
   take one. */
export const SHARE_TURN_GAP_MS = 20_000;
export function shareDelivery(chat, { gapMs = SHARE_TURN_GAP_MS, log = console, store = async () => [] } = {}) {
	const turns = new Map(); // chat id -> { at: a share turn began, imgAt: a picture went, held: [texts], jpg: the newest held screen, id, t: the gap's timer }
	const go = async (v, g, text, jpg) => {
		let images = [];
		if (jpg) { try { images = await store(v, jpg); g.imgAt = Date.now(); } catch (e) { log.error('[desktop] share shot', e.message); } }
		return chat.tellClaude(v, withShot(text, shotLine(images.length > 0, g.id)), images);
	};
	return async function deliver(v, text, { jpg = null, id = '' } = {}) {
		let g = turns.get(v.id); if (!g) turns.set(v.id, (g = { at: 0, imgAt: 0, held: [], jpg: null, id, t: null }));
		g.id = id;
		if (v.live?.working || v.starting) return go(v, g, text, Date.now() - g.imgAt >= gapMs ? jpg : null);
		if (Date.now() - g.at >= gapMs) { g.at = Date.now(); return go(v, g, text, jpg); }
		g.held.push(text); if (g.held.length > 30) g.held.shift();
		if (jpg) g.jpg = jpg;
		if (g.t) return;
		g.t = setTimeout(async () => {
			g.t = null;
			const all = g.held.splice(0), jpg2 = g.jpg; g.jpg = null;
			if (!all.length) return;
			g.at = Date.now();
			try { await go(v, g, all.join('\n'), jpg2); } catch (e) { log.error('[desktop] share', e.message); }
			for (const [k2, x] of turns) if (!x.t && !x.held.length && Date.now() - x.at > gapMs * 3) turns.delete(k2); // forget quiet chats
		}, Math.max(0, g.at + gapMs - Date.now()));
		g.t.unref?.();
	};
}

// the chats a desktop's events go to (Ben, 2026-12-07: "each chat should be able to be attached to a desktop, and should be subscribed to
// it"): EVERY chat attached to it, the one that started it and each one it is docked in, each with its own turn brake. A desktop attached
// to no chat goes to the chat the page names (the one Ben picked when he turned Share on). The caller drops chats that no longer exist
export function shareTargets(d, session, UUID) {
	if (!d) return [];
	const attached = [...new Set([d.session, ...(d.chats || [])].filter((x) => UUID.test(x || '')))];
	if (attached.length) return attached;
	return UUID.test(session || '') ? [session] : [];
}
