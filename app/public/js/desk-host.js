// Desktop host of the page (#/desk, #/desk/<display>): frames /desktop/ (noVNC on build's virtual desktops, lib/desktop.mjs;
// Ben, 2026-11-28) in place of the chat pane, like the terminal. The frame is made on first open and kept; leaving the view tells it
// to drop the stream ('hide'), so a hidden desktop costs nothing. Also the chat header's Desktop pill: shown while the open chat owns
// a desktop, pulsing while its Claude is clicking or typing there (status.desktops[].agentAt, from desktop_act).
import { h, $, api, toast, fail } from '/js/core.js';
import { initPip } from '/js/desk-pip.js';
import { askConfirm } from '/js/confirm.js';
/* A desktop tool's step in the transcript (js/transcript.js; Ben, 2026-12-01: "a link in transcript to open when opening or doing
   desktop actions through tunnel"): its words, and `desk` = the id its name opens docked beside the chat ('' = the chat's own). */
export function deskStep(name, i) {
	const id = String(i?.id ?? '').replace(/^:/, ''), obj = !id ? 'this chat\'s desktop' : id.startsWith('t-') ? id.slice(2) : `desktop :${id}`;
	if (name === 'mcp__build__desktop_act') return { cat: 'desk', done: 'Clicked and typed on', run: 'Clicking and typing on', obj, desk: id };
	if (name === 'mcp__build__desktop_screenshot') return { cat: 'desk', done: 'Looked at', run: 'Looking at', obj, desk: id };
	if (name === 'mcp__build__desktop_start') return { cat: 'desk', done: 'Started', run: 'Starting', obj: i?.label ? `a desktop: ${String(i.label).slice(0, 40)}` : 'a desktop', desk: '' };
	return null;
}
// a folded turn's summary names the desktops its steps used, each a link that opens it docked (visible without unfolding)
export function deskLinks(steps) {
	const name = (id) => (!id ? 'this chat\'s desktop' : id.startsWith('t-') ? id.slice(2) : `desktop :${id}`);
	const seen = new Map(); for (const s of steps) if (s.d?.cat === 'desk' && typeof s.d.desk === 'string' && !seen.has(s.d.desk)) seen.set(s.d.desk, name(s.d.desk));
	return [...seen].flatMap(([id, name], i) => [i ? ', ' : ' · on ', h('span', { class: 'sfp sdesk', 'data-desk': id, title: 'Open it beside the chat' }, name)]);
}
/* Desktop screenshots (Ben, 2026-12-05: "When build looks at a desktop, show a clickable link or inline preview of the exact image in
   the transcript ... Keep previews low (not every frame)"). The desktop tools save each picture and name it in their text
   (first line; lib/desk-shots.mjs SHOT_RE, kept in step with DESK_SHOT here): every such step gets a "picture" link that opens that exact file full
   size in the viewer, and the turn shows ONE preview, its newest picture, as a wider tile in the chip's strip (folded or open). */
export const DESK_TOOL = /^mcp__build__(desktop_(act|screenshot)|remote_connect)$/;
const DESK_SHOT = /^Picture saved: (\/[^\n]*\.jpg)(?:\n|$)/; // the result's first line only (lib/desk-shots.mjs SHOT_RE)
export function deskShot(step, toolThumb) { // toolThumb: js/transcript.js's tile maker for the chip's strip
	const p = DESK_SHOT.exec(step.result || '')?.[1], g = step.g; if (!p) return;
	step.shot = p;
	if (!g?.thumbs) return;
	if (g.deskTile) { g.deskTile.remove(); g.thumbed?.delete(g.deskTile.dataset.fp); g.deskTile = null; }
	g.deskTile = toolThumb(g, p, ' k-desk');
	const t = /-\d{8}-(\d\d)(\d\d)(\d\d)-\d{3}(?:-\d+)?\.jpg$/.exec(p); // the time in its name (local time on the box)
	if (g.deskTile) g.deskTile.querySelector('.gcap').textContent = t ? `Screenshot ${t[1]}:${t[2]}:${t[3]}` : 'Screenshot';
	g.thumbs.hidden = !g.thumbs.childElementCount;
}
// the step's own "picture" link (labelNodes in js/transcript.js; only on its row and in step lists, like a file's name)
export const shotLink = (step, link) => (step.shot && link ? [' · ', h('span', { class: 'sfp sshot', 'data-fp': step.shot, 'data-tool': '', title: step.shot + ' (open full size)' }, 'picture')] : []);
export function initDesk(ctx) {
const { $app, S, go, focusBox, syncViewSel, loadSessions, chatShown, noteView, openTermHere, openSheet, closeSheet, optBtn } = ctx;
const DK = { on: false, last: null, frame: null, id: null };
const LIVE_MS = 20_000;
function showDesk(on, id = null) {
	if (on && id) DK.id = id;
	if (on === DK.on) { if (on && id) DK.frame?.contentWindow?.postMessage({ t: 'desk', a: 'open', id }, location.origin); return; }
	DK.on = on;
	$('deskview').hidden = !on; $app.classList.toggle('desking', on); $('open-desk').classList.toggle('on', on); syncViewSel();
	if (on) {
		DK.last = S.current || DK.last; $app.classList.remove('drawer-open');
		if (!DK.frame) {
			const q = new URLSearchParams({ embed: '1' }); if (id) q.set('id', id);
			DK.frame = h('iframe', { src: `/desktop/?${q}`, title: 'Desktop', allow: 'clipboard-read; clipboard-write' });
			// a 'hide' sent before the page's script ran is lost: say it again once it has loaded
			DK.frame.addEventListener('load', () => { if (!DK.on) DK.frame.contentWindow?.postMessage({ t: 'desk', a: 'hide' }, location.origin); });
			$('deskview').append(DK.frame);
		} else DK.frame.contentWindow?.postMessage(id ? { t: 'desk', a: 'open', id } : { t: 'desk', a: 'show' }, location.origin);
	} else { DK.frame?.contentWindow?.postMessage({ t: 'desk', a: 'hide' }, location.origin); focusBox(); }
}
const deskBack = () => go(DK.last ? `#/s/${DK.last}` : '#/');
$('open-desk').addEventListener('click', () => (DK.on ? deskBack() : go('#/desk')));
addEventListener('message', (e) => {
	if (e.origin !== location.origin || !DK.frame || e.source !== DK.frame.contentWindow || e.data?.t !== 'desk') return;
	if (e.data.a === 'close') deskBack();
	if (e.data.a === 'popped') deskBack(); // popped out of the full view: back to the chat
	if (e.data.a === 'menu') { $app.classList.add('drawer-open'); loadSessions(); }
	if (e.data.a === 'shell' && (e.data.machine || e.data.desktop)) openTermHere(null, e.data.machine ? { tunnel: String(e.data.machine) } : { desktop: String(e.data.desktop) }); // a tunnel machine's shell, or one pointed at a desktop here, in the Terminal view
	if (e.data.a === 'inchat' && /^[0-9a-f-]{36}$/.test(e.data.session || '')) { const sid = e.data.session; setPick(sid, String(e.data.id)); DD.mine = { ...DD.mine, [sid]: true }; shutSet(sid, null); DD.on = true; localStorage.setItem('desk-dock', '1'); go(`#/s/${sid}`); } // "Open in a chat": that chat, docked
	if (e.data.a === 'pip' && e.data.id) pipHere(String(e.data.id)); // the full view's picture-in-picture button: float it over the chat
	if (e.data.a === 'cur' && DK.on) { DK.id = e.data.id || null; const want = DK.id ? `#/desk/${DK.id}` : '#/desk'; if (location.hash !== want) { history.replaceState(null, '', want); noteView(want, true); } }
});
// the header pill
let pulseT = null;
// a chat's desktops: the ones it started, and the ones docked in it (d.docked; Ben, 2026-12-01: "open connected tunnels in a chat"; any
// kind since 2026-12-07: "dock or open ANY desktop in any chat")
const chatDesks = (st) => st?.desktops || [];
// the one the dock shows: one Ben picked (sheet, link, Open in a chat), until Claude works on another one after that (agentAt is the
// server's clock on both sides, so the phone's clock never matters: review), else the one Claude used last, else the newest
const setPick = (sid, id) => { DD.pick = { ...DD.pick, [sid]: { id, seen: null } }; };
function pickDesk(st, ds) {
	const p = DD.pick?.[st?.id], mine = p && ds.find((d) => d.id === p.id);
	if (mine) { p.seen ??= Math.max(0, ...ds.map((d) => d.agentAt || 0)); if (!ds.some((d) => d.id !== p.id && (d.agentAt || 0) > p.seen)) return mine; }
	return ds.reduce((a, b) => ((b.agentAt || 0) > (a.agentAt || 0) ? b : a), ds.at(-1));
}
/* Auto open (Ben, 2026-12-01: "automatically open ... docked desktop view"): a desktop Claude acts on that is not the chat's own (a tunnel
   machine, another chat's desktop) is linked to the chat by the server, so it docks by itself while docking is on, as the chat's own
   desktops do. It never closes by itself (Ben's pick on the question card); when Ben closes a docked desktop's dock (pill or ✕) it closes
   for that chat only (the desk-shut key), and Claude acting on it again (a newer agentAt) opens it again. Opening it himself (pill,
   Desktop sheet, transcript link) clears that. */
// kept in localStorage (a reload or another tab keeps it closed: review), as {id, at: the desktop's agentAt when closed}, at most 200 chats
let shutMem = null; // parsed once, kept in step with every write here and with other tabs (storage event): no parse per repaint
const shutAll = () => { if (!shutMem) { try { shutMem = JSON.parse(localStorage.getItem('desk-shut') || '{}') || {}; } catch { shutMem = {}; } } return shutMem; };
addEventListener('storage', (e) => { if (e.key === 'desk-shut') shutMem = null; });
function shutSet(sid, d) { const all = { ...shutAll() }; delete all[sid]; if (d) all[sid] = { id: d.id, at: d.agentAt || 0 }; const k = Object.keys(all); for (const x of k.slice(0, Math.max(0, k.length - 200))) delete all[x]; shutMem = all; localStorage.setItem('desk-shut', JSON.stringify(all)); }
const shutNow = (d, sid) => { if (!d || !d.docked || DD.mine?.[sid]) return false; const sh = shutAll()[sid]; return Boolean(sh && sh.id === d.id && (d.agentAt || 0) <= sh.at); };
function paintDeskPill(st) {
	const pill = $('deskpill'), ds = chatDesks(st);
	clearTimeout(pulseT);
	pill.hidden = !ds.length;
	if (!ds.length) { paintDock(); return; }
	const d = pickDesk(st, ds);
	const live = d.agentAt && Date.now() - d.agentAt < LIVE_MS;
	pill.classList.toggle('live', Boolean(live));
	// someone watching one of this chat's desktops through its public link (lib/share-desk.mjs): a red eye on the pill
	const watched = ds.reduce((n, x) => n + (x.public?.viewers || 0), 0);
	pill.classList.toggle('pubw', watched > 0);
	pill.dataset.id = d.id;
	pill.querySelector('.dl').textContent = ds.length > 1 ? `Desktops (${ds.length})` : d.kind === 'tunnel' ? d.display : 'Desktop';
	pill.title = `${watched ? `${watched} watching through the public link. ` : ''}${live ? `Claude is working on ${d.kind === 'tunnel' ? d.display : `desktop ${d.display}`}: ${d.agentDid || ''}` : d.kind === 'tunnel' ? `Tunnel machine ${d.display}, docked in this chat` : d.docked ? `Desktop ${d.display}${d.label ? `: ${d.label}` : ''}, docked in this chat` : `This chat's desktop ${d.display}${d.label ? `: ${d.label}` : ''}`}. Tap to show or hide it.`;
	if (live) pulseT = setTimeout(() => paintDeskPill(S.status), LIVE_MS - (Date.now() - d.agentAt) + 50);
	paintDock();
}
/* ---------- split view (Ben, 2026-11-29: "make it so that the desktop can be viewed as well as the transcript. and messages sent";
   he picked "A: Desktop docked on top"): the open chat's desktop docked inside the chat, above the transcript on a phone (a handle
   sets the split), beside it on a wide or landscape screen. It frames /desktop/?dock=1 (a compact bar: view only/control, sound,
   size, expand to the full view, close). On while docking is on (the default) and the chat owns a desktop, so it opens by itself
   when Claude starts one; the header pill turns docking on and off. */
const DD = { frame: null, id: null, on: localStorage.getItem('desk-dock') !== '0', float: localStorage.getItem('desk-float') === '1' };
// top or side: his choice from the dock's own button (Ben, 2026-11-29: "should have a side and top docked option"), else by the screen
const sideways = () => {
	if ($('chat').classList.contains('meet-side')) return false; // a meeting already has the side column: the desktop goes on top of the chat's
	if (document.documentElement.classList.contains('kb') && DD.side != null) return DD.side; // the keyboard shrinks the height: keep the layout while typing
	const p = localStorage.getItem('desk-dockpos');
	DD.side = p === 'side' ? true : p === 'top' ? false : innerWidth >= 900 || (innerWidth > innerHeight && innerWidth >= 560); // (the keyboard hold above keeps a shrunk height from flipping it)
	return DD.side;
};
function chatDesk() {
	const st = S.status; if (!st || st.id !== S.current) return null;
	const ds = chatDesks(st);
	return ds.length ? pickDesk(st, ds) : null;
}
function paintDock() {
	const d = chatDesk(), popped = d && poppedOut(d.id), show = Boolean(DD.on && d && chatShown() && !popped && !shutNow(d, S.current)), chat = $('chat');
	$('deskpill').classList.toggle('popped', Boolean(popped));
	const float = show && DD.float; // floating over the chat (js/desk-pip.js) instead of on top or beside it
	chat.classList.toggle('docked', show); chat.classList.toggle('dock-float', float); chat.classList.toggle('dock-side', show && !float && sideways());
	pip.paint(float);
	dockPx();
	$('deskdock').hidden = !show;
	if (show && DD.frame) DD.frame.contentWindow?.postMessage(dockMsg(), location.origin);
	$('deskpill').classList.toggle('docked', show); $('deskpill').setAttribute('aria-pressed', String(show));
	if (!show) { if (DD.frame) { DD.frame.remove(); DD.frame = null; DD.id = null; } return; }
	if (!DD.frame || DD.id !== d.id) {
		DD.frame?.remove(); DD.id = d.id; pip.setAspect(16, 10); pip.setBig(false); // the new desktop says its shape once it connects
		DD.frame = h('iframe', { src: `/desktop/?embed=1&dock=1&id=${encodeURIComponent(d.id)}`, title: `Desktop ${d.display}`, allow: 'clipboard-read; clipboard-write' });
		DD.frame.addEventListener('load', () => DD.frame?.contentWindow?.postMessage(dockMsg(), location.origin));
		$('deskdock').prepend(DD.frame);
	}
}
// what the dock's position button shows; locked while a meeting holds the side column (top is the only place then)
const dockMsg = () => ({ t: 'desk', a: 'dockpos', side: $('chat').classList.contains('dock-side'), float: $('chat').classList.contains('dock-float'), tools: pip.tools(), locked: $('chat').classList.contains('meet-side'), chat: S.current || null }); // chat: where Share sends (public/desktop/share.js)
// a meeting taking or leaving the side column re-decides the dock's place at once
new MutationObserver(() => { const c = $('chat'), m = c.classList.contains('meet-side'); if (m !== DD.meet) { DD.meet = m; if (DD.frame || c.classList.contains('docked')) paintDock(); } }).observe($('chat'), { attributes: true, attributeFilter: ['class'] });
/* pop out (computers; Ben, 2026-11-30): the desktop page opens its own window from the click (so no browser blocks it) and that
   window writes a heartbeat to localStorage (`desk-popped-<id>`, every 2 s), which every tab of build sees: while it is fresh (5 s),
   that desktop's dock steps aside here and the pill turns dashed and brings the window forward. Reloads and second tabs see it too. */
const poppedOut = (id) => Boolean(id) && Date.now() - Number(localStorage.getItem(`desk-popped-${id}`) || 0) < 90_000; // see desk.js: slowed timers
addEventListener('storage', (e) => { const d = chatDesk(); if (d && e.key === `desk-popped-${d.id}` && $('deskpill').classList.contains('popped') !== poppedOut(d.id)) paintDock(); }); // only a change for this chat's desktop
setInterval(() => { const d = chatDesk(); if (d && $('deskpill').classList.contains('popped') !== poppedOut(d.id)) paintDock(); }, 3000); // a crashed window's heartbeat going stale
const popChan = 'BroadcastChannel' in window ? new BroadcastChannel('build-desk-pop') : null;
const focusPopped = (id) => popChan?.postMessage({ focus: id }); // the popped window brings itself forward (a named window.open from another tab would open a blank one)
const setDock = (on) => { DD.on = on; localStorage.setItem('desk-dock', on ? '1' : '0'); paintDock(); };
const setFloat = (on, paint = true) => { DD.float = on; localStorage.setItem('desk-float', on ? '1' : '0'); if (paint) paintDock(); };
// the dock's close (✕ / disconnect): a desktop docked from elsewhere closes for this chat only, else docking goes off
function dockClose() { if (chatDesk()?.docked) { DD.mine = { ...DD.mine, [S.current]: false }; shutSet(S.current, chatDesk()); paintDock(); } else setDock(false); }
// pop the floating desktop into a window of its own (same window and heartbeat key as the full view's pop-out in desktop/desk.js;
// opened here, from the click, so no browser blocks it; the window's own heartbeat keeps `desk-popped-<id>` fresh)
function popOutDock() {
	const d = chatDesk(); if (!d) return;
	if (poppedOut(d.id)) return focusPopped(d.id);
	const aw = screen.availWidth || 1440, ah = screen.availHeight || 900, w = Math.min(aw - 40, Math.max(640, d.width || 1280)), hh = Math.min(ah - 40, Math.max(420, (d.height || 800) + 46));
	const win = window.open(`/desktop/?pop=1&id=${encodeURIComponent(d.id)}`, `build-desk-${d.id}`, `popup=yes,width=${w},height=${hh},left=${Math.max(0, Math.round((aw - w) / 2))},top=${Math.max(0, Math.round((ah - hh) / 3))}`);
	if (!win) { toast('The browser blocked the window: allow pop-ups for this site'); return; }
	try { win.focus(); } catch { /* not ours to focus */ }
	localStorage.setItem(`desk-popped-${d.id}`, String(Date.now())); paintDock();
}
const pip = initPip({ $, onDock: () => setFloat(false), onExpand: () => { if (DD.id) go(`#/desk/${DD.id}`); }, onPop: popOutDock, onShare: () => DD.frame?.contentWindow?.postMessage({ t: 'desk', a: 'sharetoggle' }, location.origin), onClose: dockClose, onCtl: () => DD.frame?.contentWindow?.postMessage({ t: 'desk', a: 'ctl' }, location.origin), onTools: () => DD.frame?.contentWindow?.postMessage(dockMsg(), location.origin) });
/* the full Desktop view's picture-in-picture button: back to the chat it came from with the desktop floating over it; a desktop not in
   that chat yet is docked there first, once Ben says yes (as Open in a chat does, its Claude is told; review: never silently) */
async function pipHere(id) {
	const sid = DK.last; if (!sid) return toast('Open a chat first: the desktop floats over it');
	if (!(S.status?.id === sid && chatDesks(S.status).some((d) => d.id === id))) {
		const name = id.startsWith('t-') ? id.slice(2) : `Desktop :${id}`;
		if (!await askConfirm({ title: `Float ${name} over the chat?`, body: `It is not in the chat you came from yet: it gets docked there, and that chat's Claude is told it can use it.`, ok: 'Dock and float' })) return;
		try { const r = await api('POST', `/api/desktop/${encodeURIComponent(id)}/chat`, { session: sid, on: true }); if (S.status?.id === sid) S.status = { ...S.status, desktops: r.desktops }; }
		catch (e) { return fail(e); }
	}
	setPick(sid, id); DD.mine = { ...DD.mine, [sid]: true }; shutSet(sid, null); DD.on = true; localStorage.setItem('desk-dock', '1'); setFloat(true, false);
	go(`#/s/${sid}`);
}
$('deskpill').addEventListener('click', () => {
	const d = chatDesk(); if (d && poppedOut(d.id)) return focusPopped(d.id);
	const open = !$('chat').classList.contains('docked');
	DD.mine = { ...DD.mine, [S.current]: open }; // opened by Ben: stays; closed by Ben: Claude acting on it opens it again
	shutSet(S.current, open ? null : d);
	if (d?.docked && !open) return paintDock(); // a docked desktop is closed for this chat only, docking stays on for the rest
	setDock(open);
});
addEventListener('message', (e) => {
	if (e.origin !== location.origin || !DD.frame || e.source !== DD.frame.contentWindow || e.data?.t !== 'desk') return;
	if (e.data.a === 'close') dockClose(); // a docked desktop: closed for this chat only
	if (e.data.a === 'ctlstate') pip.setCtl(Boolean(e.data.on));
	if (e.data.a === 'sharestate') pip.setShare(e.data);
	if (e.data.a === 'float') setFloat(!DD.float); // the dock bar's float button
	if (e.data.a === 'fbsize' && e.data.w > 0 && e.data.h > 0) pip.setAspect(Number(e.data.w), Number(e.data.h)); // the desktop's shape: the floating window takes it
	if (e.data.a === 'expand' && DD.id) go(`#/desk/${DD.id}`);
	if (e.data.a === 'chrome') pip.setChrome(e.data.h); // the floating window's More controls: the bar and key row's height inside the frame
	if (e.data.a === 'pipbig') pip.setBig(Boolean(e.data.on)); // a sheet open in the floating window: room for it
	if (e.data.a === 'popped') paintDock();
	if (e.data.a === 'shell' && (e.data.machine || e.data.desktop)) openTermHere(null, e.data.machine ? { tunnel: String(e.data.machine) } : { desktop: String(e.data.desktop) });
	if (e.data.a === 'dockpos' && !$('chat').classList.contains('meet-side') && !DD.float) { localStorage.setItem('desk-dockpos', $('chat').classList.contains('dock-side') ? 'top' : 'side'); paintDock(); }
});
// the handle: drag to set the split (a share of the chat's height, or of its width when side by side), kept per browser
// side by side: the dock's width in px (a share of the chat's own width, which the sidebar changes), kept current by a ResizeObserver
function dockPx() { const c = $('chat'); c.classList.toggle('dock-narrow', c.classList.contains('dock-side') && c.getBoundingClientRect().width * (1 - (Number(c.style.getPropertyValue('--dockw')) || 0.5)) < 340); if (!c.classList.contains('dock-side')) return; const w = Number(c.style.getPropertyValue('--dockw')) || 0.5; c.style.setProperty('--dockpx', `${Math.round(c.getBoundingClientRect().width * w)}px`); }
new ResizeObserver(() => { const c = $('chat'); if (c.classList.contains('dock-side') && !c.classList.contains('dock-drag')) dockPx(); }).observe($('chat'));
const dockVars = () => { const c = $('chat'); c.style.setProperty('--dockf', localStorage.getItem('desk-dockf') || '0.42'); c.style.setProperty('--dockw', localStorage.getItem('desk-dockw') || '0.5'); };
dockVars();
$('dockgrip').addEventListener('pointerdown', (e) => {
	e.preventDefault();
	const grip = e.currentTarget, chat = $('chat'), side = chat.classList.contains('dock-side');
	grip.setPointerCapture(e.pointerId); chat.classList.add('dock-drag');
	const move = (ev) => {
		const r = chat.getBoundingClientRect();
		if (side) { const w = Math.max(0.25, Math.min(0.75, (r.right - ev.clientX) / r.width)); chat.style.setProperty('--dockw', w.toFixed(3)); chat.style.setProperty('--dockpx', `${Math.round(r.width * w)}px`); }
		else { const top = $('top').getBoundingClientRect().bottom, base = chat.classList.contains('meet-side') ? innerHeight : r.height, f = Math.max(0.18, Math.min(0.78, (ev.clientY - top) / base)); chat.style.setProperty('--dockf', f.toFixed(3)); } // a share of the whole chat height, as the CSS applies it: the handle stays under the finger
	};
	const up = () => {
		grip.removeEventListener('pointermove', move); chat.classList.remove('dock-drag');
		localStorage.setItem(side ? 'desk-dockw' : 'desk-dockf', chat.style.getPropertyValue(side ? '--dockw' : '--dockf'));
	};
	grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up, { once: true }); grip.addEventListener('pointercancel', up, { once: true });
});
addEventListener('resize', () => { if (DD.frame) paintDock(); });
/* The chat sheet's Desktop button (Ben, 2026-12-01: "we should be able to open connected tunnels in a chat similar to the desktop
   view"; 2026-12-07: any desktop): this chat's desktops, the other desktops running here and the tunnel machines that are online;
   picking one docks it beside the chat (POST /api/desktop/<id>/chat links it to the chat, so its pill, dock and Claude's desktop_*
   default follow). */
// a desktop's name in the transcript (transcript.js: [data-desk]) opens it docked beside the chat ('' = the chat's own)
async function openDocked(id) {
	const sid = S.current, ds = chatDesks(S.status);
	let d = id ? ds.find((x) => x.id === id) : chatDesk();
	if (!d && id && sid) { // a desktop taken out of this chat since: dock it here again
		// another chat's own desktop opens in the full view instead (as before 2026-12-07): the link's id may be an old one whose display
		// number now belongs to an unrelated desktop (review). Ben docks one on purpose with Open in a chat or the Desktop sheet.
		let all; try { all = (await api('GET', '/api/desktop')).desktops || []; } catch (e) { return fail(e); }
		const cur = all.find((x) => x.id === id);
		if (!cur) return toast(id.startsWith('t-') ? `${id.slice(2)} is not online now` : `Desktop :${id} has ended`);
		if (cur.session && cur.session !== sid) { go(`#/desk/${id}`); return; }
		try { const r = await api('POST', `/api/desktop/${encodeURIComponent(id)}/chat`, { session: sid, on: true }); if (S.status?.id === sid) S.status = { ...S.status, desktops: r.desktops }; d = r.desktops.find((x) => x.id === id); }
		catch (e) { if (/no desktop/.test(e.message)) return toast(id.startsWith('t-') ? `${id.slice(2)} is not online now` : `Desktop :${id} has ended`); return fail(e); }
	}
	if (!d || S.current !== sid) { if (id && !d) go(`#/desk/${id}`); return; }
	if (poppedOut(d.id)) return focusPopped(d.id);
	setPick(S.current, d.id); DD.mine = { ...DD.mine, [S.current]: true }; shutSet(S.current, null); setDock(true); paintDeskPill(S.status);
}
document.addEventListener('click', (e) => { const el = e.target.closest?.('[data-desk]'); if (!el || !el.closest('#log')) return; e.preventDefault(); e.stopPropagation(); openDocked(el.dataset.desk); }, true);
async function deskSheet(st) {
	if (!st?.id) return;
	let all; try { all = await api('GET', '/api/desktop'); } catch (e) { return fail(e); }
	const mine = chatDesks(S.status?.id === st.id ? S.status : st), mineIds = new Set(mine.map((d) => d.id));
	const show = (d) => { setPick(st.id, d.id); DD.mine = { ...DD.mine, [st.id]: true }; shutSet(st.id, null); closeSheet(); setDock(true); paintDeskPill(S.status); };
	const dock = async (d, on) => {
		try { const r = await api('POST', `/api/desktop/${encodeURIComponent(d.id)}/chat`, { session: st.id, on }); if (S.status?.id === st.id) S.status = { ...S.status, desktops: r.desktops }; }
		catch (e) { return fail(e); }
		if (on) show(d); else { toast(`${d.display} taken out of this chat`); if (DD.pick?.[st.id]?.id === d.id) delete DD.pick[st.id]; paintDeskPill(S.status); deskSheet(st); }
	};
	const who = (t) => [t.osVersion || t.os, t.user, t.addr].filter(Boolean).join(' · ');
	const tunnels = (all.desktops || []).filter((d) => d.kind === 'tunnel' && !mineIds.has(d.id));
	const others = (all.desktops || []).filter((d) => d.kind !== 'tunnel' && d.caps?.link && !mineIds.has(d.id)); // build's own desktops of other chats (or none), attached displays
	const otherSub = (d) => `${d.remote ? `${String(d.remote.protocol).toUpperCase()} · ${d.remote.host}` : d.kind === 'attach' ? 'An existing display' : d.session ? 'Another chat\'s desktop' : 'Started by you'}. Tap to dock it beside this chat.`;
	openSheet(h('div', null, h('h2', null, 'Desktop in this chat'),
		mine.length ? [h('h3', null, 'In this chat'), mine.map((d) => h('div', { class: 'row gap-2 ai-st' },
			optBtn(chatDesk()?.id === d.id && $('chat').classList.contains('docked'), d.kind === 'tunnel' ? `${d.display}${d.tunnel?.isNew ? ' · new' : ''}` : `${d.display}${d.label ? ` ${d.label}` : ''}`,
				d.kind === 'tunnel' ? `Tunnel machine · ${who(d.tunnel)}` : d.docked ? 'Docked in this chat' : 'Started for this chat', () => show(d)),
			d.docked ? h('button', { class: 'pill-btn', type: 'button', title: `Take it out of this chat (${d.kind === 'tunnel' ? 'the machine stays connected' : 'the desktop keeps running'})`, onclick: () => dock(d, false) }, 'Remove') : null))] : null,
		others.length ? [h('h3', null, 'Other desktops'), others.map((d) => optBtn(false, `${d.display}${d.label ? ` ${d.label}` : ''}`, otherSub(d), () => dock(d, true)))] : null,
		h('h3', null, 'Tunnel machines online'),
		tunnels.length ? tunnels.map((d) => optBtn(false, `${d.display}${d.tunnel?.isNew ? ` · new · ${d.tunnel.addr || ''}` : ''}`, `${who(d.tunnel)}. Tap to dock it beside this chat.`, () => dock(d, true)))
			: h('div', { class: 'sub' }, all.tunnel?.ok === false ? 'The tunnel is not set up on this box.' : all.tunnel?.shown === false ? 'Tunnel machines are hidden (Desktop view ⋯ → Show tunnel machines).' : 'None other is online with remote desktop on.'),
		h('div', { class: 'row mt-3' }, h('button', { class: 'btn sm', type: 'button', onclick: () => { closeSheet(); go('#/desk'); } }, 'Open the Desktop view'))));
}
return { DK, showDesk, deskBack, paintDeskPill, paintDock, deskSheet };
}
