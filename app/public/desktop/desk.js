// Desktop page (Ben, 2026-11-28): watch and drive build's virtual desktops (lib/desktop.mjs) with noVNC 1.7 (./novnc, MPL-2.0).
// #/desk in the app frames this page (js/desk-host.js); it also works on its own at /desktop/?id=<display>.
// The stream: POST /api/desktop/<id>/ticket (all of build's gates), then a WebSocket /api/desktop/<id>/ws?t=<ticket>.
// Desktops an agent started open VIEW ONLY (taps do nothing) until Ben taps the pill; his own open in control.
// Tunnel machines (kind 'tunnel', ids t-<name>; Ben, 2026-12-01) are tabs too: a "tunnel" badge, "new" for a day after joining (anyone
// can join, so a copycat name stands out), Add a machine in +.
// What each desktop offers (Stop, Shell, Sound, resize, Send a file, Open in a chat) comes from its `caps`
// (lib/desktop-drivers.mjs; Ben, 2026-12-07: "unify the remote desktop and virtual desktop and tunnel handlers"), not from its kind.
import RFB from '/desktop/novnc/core/rfb.js';
import KeyTable from '/desktop/novnc/core/input/keysym.js';
import keysyms from '/desktop/novnc/core/input/keysymdef.js';
import { remoteSheet, connect as connectHost } from '/desktop/remote.js';
import { paintPublic } from '/desktop/public-watch.js';
import { initShare } from '/desktop/share.js';
import { initFollow } from '/desktop/follow.js';
import { initMouseZoom } from '/desktop/zoom.js'; import { shotView } from '/desktop/shot-view.js';

const $ = (id) => document.getElementById(id);
const h = (tag, attrs, ...kids) => {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'class') el.className = v; else el.setAttribute(k, v === true ? '' : v); }
	for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
	return el;
};
const q = new URLSearchParams(location.search);
const EMBED = q.get('embed') === '1';
if (EMBED) document.documentElement.classList.add('embed');
if (q.get('pop') === '1') document.documentElement.classList.add('pop');
// docked in a chat (js/desk-host.js split view): one desktop, a compact bar; ✕ closes the dock, ⤢ opens the full view
const DOCK = q.get('dock') === '1';
const POP = q.get('pop') === '1'; // a popped-out window (Ben, 2026-11-30: "should also be able to pop out remote desktop", "on desktop web")
// the dock's close is a disconnect (Ben, 2026-12-07: "change the x in sidebar view to a disconnect icon"): it hides the stream, the desktop keeps running
if (DOCK) { document.documentElement.classList.add('dock'); $('close').title = 'Disconnect: hide the desktop here (it keeps running)'; $('close').setAttribute('aria-label', 'Disconnect'); $('close').querySelector('svg').innerHTML = '<path d="M3.5 20.5l3-3M20.5 3.5l-3 3"/><path d="M6.6 11.4l6 6-1.7 1.7a3 3 0 0 1-4.2 0l-1.8-1.8a3 3 0 0 1 0-4.2z"/><path d="M17.4 12.6l-6-6 1.7-1.7a3 3 0 0 1 4.2 0l1.8 1.8a3 3 0 0 1 0 4.2z"/><path d="M8.5 9.5L6 7M14.5 15.5L17 18"/>'; }
const TOUCH = matchMedia('(pointer: coarse)').matches;
const AGENT_LIVE_MS = 20_000;
const D = { list: [], displays: [], tunnel: { ok: false }, chat: q.get('chat') || null, cur: q.get('id') || null, rfb: null, hidden: false, control: false, mode: 'fit', mods: new Set(), timer: null, retry: 0, nextTry: 0, connecting: null, bgT: null, rfbEl: null, rfbAt: 0, remoteClip: '', ok: true };
// (re)connecting is only ever started from load(), which the one poll timer calls: a failure sets nextTry (backoff), never a timer of its own

async function api(method, url, body, ms = 15_000) {
	const r = await fetch(url, { method, credentials: 'same-origin', signal: AbortSignal.timeout(ms), headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
	return j;
}
let noteT = null;
function note(msg, ms = 2600) { const n = $('note'); clearTimeout(noteT); if (!msg) { n.hidden = true; return; } n.textContent = msg; n.hidden = false; if (ms) noteT = setTimeout(() => { n.hidden = true; }, ms); }
const nativeOpen = (url, name, features) => { try { if (parent !== window && /^(mac|windows)$/.test(parent.buildNative?.platform || '')) { parent.postMessage({ t: 'frame-open', url: String(url), name, features }, location.origin); return true; } } catch {} return window.open(url, name, features); }; // in the Mac/Windows apps a frame may not open windows itself: build's page opens them (js/frame-open.js)
const toParent = (m) => { if (EMBED && !(DOCK && m.a === 'cur')) parent.postMessage({ t: 'desk', ...m }, location.origin); }; // a dock never moves the app's URL
const curRec = () => D.list.find((d) => d.id === D.cur) || null;
const share = initShare({ D, curRec, api, note, onChange: () => paint() }); // share my actions with the chat (share.js)
const label = (d) => `${d.display}${d.label ? ` ${d.label}` : ''}`;
const isT = (d) => d?.kind === 'tunnel';
const caps = (d) => d?.caps || {}; // what this desktop can do (Desktops.pub().caps)
// who a tunnel machine is, for its tab's tooltip and card: OS, user, address, joined
const tWho = (t) => [t.osVersion || t.os, t.user && `user ${t.user}`, t.hostname && t.hostname, t.addr && `from ${t.addr}`, t.joined && `joined ${new Date(t.joined).toLocaleString()}`, t.ephemeral ? 'temporary tunnel' : 'installed'].filter(Boolean).join(' · ');
const tBadges = (d) => isT(d) ? [h('span', { class: 'tb' }, 'tunnel'), d.tunnel.isNew ? h('span', { class: 'tb new', title: `Joined in the last 24 h${d.tunnel.addr ? ` from ${d.tunnel.addr}` : ''}: machines join with no approval, so check it is the one you mean` }, 'new', d.tunnel.addr ? h('span', { class: 'ta' }, ` · ${d.tunnel.addr}`) : null) : null] : null;
const ago = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };

/* ---------- list, tabs, picker ---------- */
async function load() {
	try {
		const j = await api('GET', '/api/desktop');
		const was = curRec();
		D.list = j.desktops || []; D.displays = j.displays || []; D.ok = j.ok !== false; D.max = j.max || 16; D.running = j.running ?? D.list.filter((d) => d.kind === 'own').length; D.tunnel = j.tunnel || { ok: false };
		if (D.cur && !curRec()) D.gone = was;
	} catch (e) { note(`Could not load desktops: ${e.message}`); return; }
	if (D.cur && !curRec()) { const g = D.gone; if (D.rfb || isT(g)) note(isT(g) ? `${g.display} went offline (or its desktop was turned off)` : `Desktop :${D.cur} has ended`, 5000); disconnect(); D.cur = null; toParent({ a: 'cur', id: null }); }
	// a tunnel machine that refused (offline, nobody at its screen, remote desktop off): the reason, while no picture is up
	{ const d = curRec(); if (isT(d) && d.error && !drawn()) note(d.error, 5000); }
	paint();
	const d0 = curRec();
	if (D.takeBack && !poppedOut(D.takeBack)) D.takeBack = null; // a later pop-out of it counts again
	if (!POP && d0 && poppedOut(d0.id) && D.takeBack !== d0.id) { disconnect(); poppedNote(d0); return; } // its own window has it (no stale picture over the note either)
	document.querySelector('#screen > .poppedmsg')?.remove();
	if (!D.hidden && D.cur && !D.rfb && !D.connecting && Date.now() >= D.nextTry && document.visibilityState === 'visible') connect(D.cur);
}
// ←/→/Home/End between the tabs while focus is on one (Ben's task board, 2026-12-14; the same few lines as js/tabkeys.js: this page imports nothing from /js/)
function tabKeys(list, sel) {
	list.addEventListener('keydown', (e) => {
		if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
		const t = e.target.closest?.(sel), all = [...list.querySelectorAll(sel)], i = t ? all.indexOf(t) : -1;
		if (i < 0) return;
		const n = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
		e.preventDefault(); e.stopPropagation(); all[n].click(); (list.querySelectorAll(sel)[n] || all[n]).focus();
	});
}
let tabKeysOn = false;
function paint() {
	const tabs = $('tabs'); if (!tabKeysOn) { tabKeysOn = true; tabKeys(tabs, '.tab'); }
	tabs.replaceChildren(...D.list.map((d) => h('button', { class: 'tab' + (d.id === D.cur ? ' on' : '') + (isT(d) && d.tunnel.isNew ? ' tnew' : ''), type: 'button', role: 'tab', 'aria-selected': String(d.id === D.cur), tabindex: d.id === D.cur ? '0' : '-1', title: isT(d) ? `${d.display}: tunnel machine (${tWho(d.tunnel)})` : `${label(d)}${d.session ? ' (a chat\'s desktop)' : ''}`, onclick: () => open(d.id) },
		d.agentAt && Date.now() - d.agentAt < AGENT_LIVE_MS ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null, d.display, d.label ? h('span', { class: 'tl' }, ` ${d.label}`) : null, tBadges(d))));
	const d = curRec(), c = caps(d), canResize = Boolean(c.resize);
	if (POP) document.title = !d ? 'Desktop · Build' : isT(d) ? `${d.display} · Desktop` : d.label ? `${d.label} · Desktop ${d.id}` : `Desktop ${d.id} · Build`; // its name first, as in the page (pageTitle() in js/core.js)
	for (const id of ['ctl', 'fit', 'stop']) $(id).hidden = !d;
	$('stop').hidden ||= !c.stop; // a tunnel machine: not build's to stop
	$('inchat').hidden = !d || !c.link || DOCK || POP; // a dock is already in a chat; a popped-out window has no app around it
	$('popout').hidden = !d || TOUCH || POP; // a computer's thing: phones have no windows to pop into
	$('pip').hidden = !d || !c.link || DOCK || POP || !EMBED; // the full view in the app: float it over the chat it came from (js/desk-host.js)
	if (DOCK) toParent({ a: 'ctlstate', on: Boolean(d && D.control) }); // the floating window's own control button shows it
	// on a phone the clipboard button sits at the start of the key row instead of the bar
	$('padbtn').hidden = !d || !D.control || !TOUCH;
	$('track').hidden = !d || !D.control || TOUCH; $('trackbtn').hidden = !d || !D.control || !TOUCH; // Follow my mouse (follow.js): control mode only
	$('kbd').hidden = !d || !D.control || !TOUCH; $('paste').hidden = !d || !D.control || TOUCH; $('keys').hidden = !d || !D.control || !TOUCH;
	$('stop').title = c.stop === 'end' ? 'Stop this desktop (every window on it ends)' : 'Stop watching this display (it keeps running)';
	// sharing my actions with the chat: a red pill while on (tap: off); it records only in control, and only for a desktop with a chat
	const sh = Boolean(d) && share.isOn() && Boolean(share.target(d));
	const st = $('sharetog'); st.hidden = !d; st.classList.toggle('on', sh); st.classList.toggle('idle', sh && !D.control); st.setAttribute('aria-pressed', String(sh));
	st.title = !sh ? 'Share my actions with the chat (off)' : D.control ? 'Sharing with the chat: your clicks, scrolls, keys like Enter and a screenshot of the screen go to it live (the keys you type are not recorded). Tap to stop.' : 'Sharing is on, but nothing is recorded while view only. Tap to stop.';
	if (DOCK) toParent({ a: 'sharestate', show: Boolean(d), on: sh, idle: sh && !D.control, title: st.title }); // the floating window's header shows the same toggle
	$('ctl').textContent = D.control ? 'Controlling' : 'View only'; $('ctl').dataset.short = D.control ? 'Control' : 'View'; // short on a phone (desk.css)
	$('ctl').classList.toggle('ctl', D.control);
	$('ctl').title = D.control ? 'Your taps and keys go to the desktop. Tap to go back to view only.' : 'View only: your taps do nothing. Tap to take control.';
	if (D.float) { $('fit').hidden ||= TOUCH; $('fit').title = sizeMode() === 'actual' ? 'Actual size. Tap: fit to the window' : 'Fitted to the window (pinch or Ctrl + wheel to zoom). Tap: actual size'; } // a phone pinches instead
	else if (TOUCH) $('fit').title = D.mode === 'resize' ? 'The desktop takes this screen\'s size. Tap: fit' : 'Fitted to the screen (pinch to zoom). Tap: ' + (canResize && D.control ? 'resize the desktop to this screen' : 'fit');
	else $('fit').title = { fit: 'Fitted to the screen (pinch or Ctrl + wheel to zoom). Tap: actual size', actual: 'Actual size (drag to pan while view only). Tap: ' + (canResize && D.control ? 'resize the desktop to this screen' : 'fit'), resize: 'The desktop takes this screen\'s size. Tap: fit' }[D.mode];
	// Claude acting on it right now
	const a = $('agent');
	const live = d?.agentAt && Date.now() - d.agentAt < AGENT_LIVE_MS;
	a.hidden = !live; if (live) { a.textContent = `Claude: ${d.agentDid || 'working'}`; a.title = `Claude ${d.agentDid || 'acted'} ${ago(d.agentAt)}`; }
	if (!d) picker(); else document.querySelector('#screen > .empty')?.remove();
	paintPublic(d, { $, h, api, sheet, note, reload: () => load() }); // on a chat's public link: who is watching (public-watch.js)
	touchShow(); paintSound(); fol.paint();
}
function picker() {
	disconnect();
	const scr = $('screen');
	// rebuilt only when something changed (or every 30 s for fresh thumbnails), so a poll never yanks the list from under a tap
	const sig = JSON.stringify([D.list.map((d) => [d.id, d.label, d.viewers, d.tunnel?.isNew]), D.displays.map((x) => x.id), D.ok, D.running, D.max, D.tunnel.ok, D.tunnel.shown, Math.floor(Date.now() / 30_000)]);
	if (sig === D.pickSig && scr.querySelector('.empty')) return;
	D.pickSig = sig;
	const box = h('div', { class: 'empty' },
		h('h2', null, D.list.length ? 'Desktops' : 'No desktop is running', D.ok && D.list.length ? h('span', { class: 'dcount', title: `Build's own desktops running, of the most that may run at once (the DESKTOP_MAX setting)` }, ` ${D.running} of ${D.max}`) : null),
		h('p', null, 'Virtual desktops on this machine. A chat\'s Claude starts one with its ', h('code', null, 'desktop_start'), ' tool and clicks and types in it while you watch here (it opens view only; tap the pill to take over). You can also start one yourself.'),
		D.list.length ? h('div', { class: 'cards' }, D.list.map((d) => h('button', { class: 'card', type: 'button', onclick: () => open(d.id) },
			// a tunnel machine is not touched until it is chosen (no thumbnail: that would capture its screen every 30 s)
			!caps(d).thumb ? h('div', { class: 'tthumb' }, d.tunnel?.os || d.kind) : h('img', { src: `/api/desktop/${d.id}/shot?w=480&_=${Date.now()}`, alt: '', loading: 'lazy' }),
			isT(d) ? h('div', { class: 'cl' }, d.display, ' ', tBadges(d), h('small', null, tWho(d.tunnel))) : h('div', { class: 'cl' }, label(d), h('small', null, [d.kind === 'attach' ? 'existing display' : `${d.width}x${d.height}`, d.by === 'tool' ? 'started by Claude' : 'started by you', d.viewers ? `${d.viewers} watching` : null].filter(Boolean).join(' · ')))))) : null,
		!D.ok ? h('p', null, 'TigerVNC is not installed on this box.') : D.running >= D.max ? h('p', { class: 'dfull' }, `All ${D.max} desktops are in use: stop one to start another.`)
			: h('button', { class: 'btn', type: 'button', onclick: newSheet }, 'Start a desktop'),
		D.displays.length ? [h('h2', { class: 'mt-4' }, 'Other displays'), h('p', null, 'X displays already running on this machine (e.g. a Playwright browser\'s). Watching one starts a VNC server for it only while you watch.'),
			D.displays.map((x) => h('button', { class: 'btn quiet', type: 'button', onclick: () => attach(x.id), title: x.server }, `${x.display} ${x.server.split(' ')[0].split('/').pop()}`))] : null,
		D.tunnel.ok ? [h('h2', { class: 'mt-4' }, 'Tunnel machines'), h('p', null, D.tunnel.shown ? 'Your machines on the tunnel show up here as tabs while they are online with remote desktop on (Windows today). ' : 'Hidden in App Settings. ', D.tunnel.error ? `The machine list could not be read: ${D.tunnel.error}. ` : ''),
			h('button', { class: 'btn quiet', type: 'button', onclick: addMachineSheet }, 'Add a machine'), D.tunnel.shown ? null : h('button', { class: 'btn quiet', type: 'button', onclick: moreSheet }, 'Show them…')] : null,
		h('h2', { class: 'mt-4' }, 'Remote computers'), h('p', null, 'Windows PCs over RDP and Macs or Linux over VNC, on a desktop here, with logins you save once (Claude never sees them).'),
		h('button', { class: 'btn quiet', type: 'button', onclick: () => remotes() }, 'Remote computers…'));
	scr.querySelector('.empty')?.remove();
	scr.append(box);
}
// RDP/VNC computers (public/desktop/remote.js; Ben, 2026-12-02)
const remotes = (focus) => remoteSheet({ h, api, sheet, note, open, load }, focus);
function open(id) {
	if (id === D.cur && D.rfb) return;
	D.cur = id; toParent({ a: 'cur', id });
	D.retry = 0; D.nextTry = 0; D.connecting = null;
	disconnect(); paint(); connect(id);
}
async function attach(display) { try { const j = await api('POST', '/api/desktop/attach', { display }); D.list = j.desktops; open(j.desktop.id); } catch (e) { note(e.message, 5000); } }

/* ---------- the stream ---------- */
// a drag in progress is released first, while the connection still takes input. keep: the stream is coming back to this same
// desktop (the page went to the background, the frame hid), so its last picture stays up meanwhile (stale*, below)
function disconnect(keep = false) {
	endGesture(); soundStop(); share.leave(); D.shots?.stop(); D.shots = null;
	const r = D.rfb, el = D.rfbEl, drew = drawn(); D.rfb = null; D.rfbEl = null; D.rfbAt = 0;
	if (r) { try { r.disconnect(); } catch {} }
	if (!keep) staleDrop();
	else if (el && drew) staleKeep(el, D.cur); // a stream that never drew leaves the older picture in place
}
/* The last picture stays on screen while the stream reconnects (Ben, 2026-11-30: a return from the background, or a dropped
   socket, flashed the desktop blank for a second). noVNC takes its container out of the page when it disconnects but leaves the
   canvas drawn, so that container goes back in as .stale (no input, over the new one until the new one has drawn, dimming if the
   wait gets long). Never for another desktop: switching, the picker, an ended desktop or a pop-out drop it at once. */
const STALE = { el: null, id: null, t: null };
// a stream counts as drawn 450 ms after its 'connect' (ServerInit; the first full frame follows, and noVNC has no event for it):
// before that its canvas may still be blank, and must never replace an older picture
const drawn = () => D.rfbAt > 0 && Date.now() - D.rfbAt >= 450;
function staleKeep(el, id) {
	if (!el) return;
	staleDrop();
	el.classList.add('stale'); el.setAttribute('aria-hidden', 'true');
	$('screen').append(el); STALE.el = el; STALE.id = id;
}
function staleDrop() { clearTimeout(STALE.t); STALE.el?.remove(); STALE.el = null; STALE.id = null; }
async function connect(id) {
	const d = D.list.find((x) => x.id === id); if (!d) return; if (d.vnc === false) { if (D.shots?.id === id) return; disconnect(); staleDrop(); document.querySelector('#screen > .empty')?.remove(); const v = shotView({ id, d, el: $('screen'), api, control: () => D.control, note, rdp: d.machine?.rdp ? () => connectHost({ h, api, sheet, note, open, load }, { name: d.machine.id }) : null }); D.shots = { id, stop: v.stop }; D.control = sessionStorage.getItem(`desk-ctl-${id}`) === '1'; paint(); return; } // a machine desktop with no VNC server there: screenshots (shot-view.js)
	const token = D.connecting = {};
	let t;
	try { t = await api('POST', `/api/desktop/${id}/ticket`); }
	catch (e) { if (D.connecting === token) { D.connecting = null; backoff(); } note(e.message, 5000); return; }
	if (D.connecting !== token) return; // another open() took over meanwhile
	D.connecting = null;
	if (D.cur !== id || D.hidden) return;
	disconnect(true);
	if (STALE.id !== id) staleDrop();
	document.querySelector('#screen > .empty')?.remove();
	const ctl = sessionStorage.getItem(`desk-ctl-${id}`);
	D.control = ctl != null ? ctl === '1' : d.by !== 'tool';
	// every desktop opens fitted at its own size (Ben, 2026-11-29: he started :200 at 1280x800 and it became phone-shaped); 'resize
	// to this screen' only when chosen with the Size button. A new key, so an old remembered 'resize' does not carry over
	D.mode = localStorage.getItem(`desk-size-${id}-${d.created || ''}`) || 'fit'; // per desktop, not per number: :200 is reused (a new RDP session kept an old one's Actual size and showed cropped, 2026-12-19)
	if ((D.mode === 'resize' && (!caps(d).resize || !D.control)) || (TOUCH && D.mode === 'actual')) D.mode = 'fit'; // a phone pinches instead of 'actual'
	const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/desktop/${id}/ws?t=${encodeURIComponent(t.ticket)}`;
	const rfb = new RFB($('screen'), url, { wsProtocols: ['binary'], shared: true });
	D.rfb = rfb; D.rfbEl = $('screen').lastElementChild; D.rfbAt = 0; // noVNC's container, appended just now
	if (STALE.el) $('screen').append(STALE.el); // after the new one: the live canvas is the first in #screen, the stale one stays on top
	share.attach(rfb); fol.attach(rfb); // Follow wraps Share's outlet: a filtered move reaches neither
	rfb.showDotCursor = true; rfb.focusOnClick = !TOUCH;
	setQuality(localStorage.getItem('desk-quality') || 'auto');
	rfb.background = '#0e0e0d';
	apply();
	rfb.addEventListener('connect', () => {
		if (D.rfb !== rfb) return;
		D.retry = 0; D.rfbAt = Date.now(); note(null);
		touchShow(); if (SND.on) soundStart(); if (!TOUCH && D.control) rfb.focus();
		fbWatch();
		// a pinch zoom kept through the reconnect (touchShow leaves it while the stale picture is up) goes onto the new container
		if (Z.s !== 1) zoomApply();
		// 'connect' comes at ServerInit, before the first full frame (no event marks that): fade the old picture out a beat later
		const el = STALE.el; clearTimeout(STALE.t);
		if (el) STALE.t = setTimeout(() => { if (STALE.el !== el) return; el.classList.add('going'); STALE.t = setTimeout(() => { if (STALE.el === el) staleDrop(); }, 200); }, 450);
	});
	rfb.addEventListener('disconnect', (e) => {
		if (D.rfb !== rfb) return;
		const el = D.rfbEl, drew = drawn(), upMs = D.rfbAt ? Date.now() - D.rfbAt : 0; D.rfb = null; D.rfbEl = null; D.rfbAt = 0;
		endGesture();
		if (D.hidden || D.cur !== id) { staleDrop(); return; }
		if (drew) staleKeep(el, id); // a socket that died (a phone back from the lock screen, a network blip): the picture stays up
		// a connection that had been up 5 s or more tries again at once; one that drops sooner (a server that accepts and then
		// closes) waits for the backoff and the poll like any failure, so a flapping server never becomes a tight loop (review)
		const first = upMs >= 5000, wait = backoff();
		if (first && document.visibilityState === 'visible') { D.nextTry = 0; load(); return; }
		if (document.visibilityState === 'visible') note(e.detail?.clean ? 'Disconnected' : `Connection lost, retrying in ${Math.round(wait / 1000)} s…`, wait);
	});
	rfb.addEventListener('credentialsrequired', (e) => { // a VNC password, or a Mac's own login (user + password: Apple's ARD type, which macOS Screen Sharing prefers)
		const k = `desk-pw-${id}`, ku = `desk-user-${id}`, want = e.detail?.types || ['password'], name = d.display || id;
		let u = want.includes('username') ? sessionStorage.getItem(ku) || prompt(`${name}: the macOS user name to sign in with (Screen Sharing)`, '') : null;
		if (want.includes('username') && !u) { rfb.disconnect(); return; }
		const p = sessionStorage.getItem(k) || prompt(want.includes('username') ? `${name}: the password for ${u}` : `${name} asks for its VNC password (macOS: the Screen Sharing password)`);
		if (!p) { rfb.disconnect(); return; }
		sessionStorage.setItem(k, p); if (u) sessionStorage.setItem(ku, u);
		rfb.sendCredentials(u ? { username: u, password: p } : { password: p });
	});
	rfb.addEventListener('securityfailure', () => { sessionStorage.removeItem(`desk-pw-${id}`); sessionStorage.removeItem(`desk-user-${id}`); note('The login was refused.', 5000); });
	rfb.addEventListener('clipboard', (e) => { const t = e.detail?.text || ''; if (t && t !== D.remoteClip) clipToast(t); D.remoteClip = t; });
	paint();
}
function backoff() { const wait = Math.min(10_000, 1000 * 2 ** D.retry++); D.nextTry = Date.now() + wait; return wait; }
// the size in use: a floating window has its own (fit, or actual size on a computer; never resize: the window takes the desktop's shape, not the other way round)
const sizeMode = () => (D.float ? (D.fmode === 'actual' && !TOUCH ? 'actual' : 'fit') : D.mode);
function apply() {
	const r = D.rfb; if (!r) return;
	const mode = sizeMode(); // floating over the chat: fitted unless its own Size button says Actual size (the window has the desktop's shape: no bars), the remembered size is kept for later
	r.viewOnly = !D.control;
	r.scaleViewport = mode === 'fit';
	r.clipViewport = mode === 'actual';
	r.dragViewport = mode === 'actual' && !D.control && !TOUCH; // on a touch screen the touch layer pans and zooms
	r.resizeSession = mode === 'resize';
}
/* the desktop's size, for the floating window (js/desk-pip.js), which takes its shape so the picture fills it with no black bars. Said
   at connect (ServerInit sets it before the event) and whenever noVNC resizes its canvas (a desktop resized later; noVNC has no event) */
const FB = { w: 0, h: 0, mo: null };
function fbReport() {
	const r = D.rfb; if (!DOCK || !r) return;
	const w = r._fbWidth, hh = r._fbHeight; // noVNC keeps these private; no public getter
	if (w > 0 && hh > 0 && (w !== FB.w || hh !== FB.h)) { FB.w = w; FB.h = hh; toParent({ a: 'fbsize', w, h: hh }); }
}
function fbWatch() {
	FB.mo?.disconnect(); FB.mo = null; FB.w = FB.h = 0;
	const cv = D.rfbEl?.querySelector('canvas'); if (!DOCK || !cv) return;
	FB.mo = new MutationObserver(fbReport); FB.mo.observe(cv, { attributes: true, attributeFilter: ['width', 'height'] });
	fbReport();
}
for (const b of ['track', 'trackbtn']) $(b).addEventListener('click', () => note(fol.toggle() ? (TOUCH ? 'Follow: the pointer moves with your finger; a one-finger drag hovers, two fingers scroll' : 'Follow: the remote pointer moves with your mouse') : 'Clicks only: moving over the desktop no longer moves its pointer', 3500));
// share my actions with the chat: one toggle in every header (bar, dock, floating window). On with no chat to go to asks which one.
const shareOnNote = () => note(D.control ? 'Sharing with the chat: your clicks, scrolls and keys like Enter go to Claude live (keys you type are not recorded; each burst sends a screenshot of whatever is on screen)' : 'Sharing is on: it records once you take control', 4000);
function shareChoose(d, before) {
	before?.();
	chatPicker({ title: 'Share with which chat?', hint: `Your clicks, scrolls and keys like Enter on ${d.display} go to Claude in that chat as you work, each burst with a screenshot of whatever is on screen (the keys you type are not recorded). Off again in a new tab.`,
		onPick: (s) => { share.setPick(d, { id: s.id, title: s.title }); share.set(true, d); shareOnNote(); } }); // the desktop it was asked for, even if the tabs changed meanwhile
}
function toggleShare() {
	const d = curRec(); if (!d) return;
	if (share.isOn(d) && share.target(d)) { share.set(false, d); note('Stopped sharing with the chat'); return; }
	if (!share.target(d)) return shareChoose(d);
	share.set(true, d); shareOnNote();
}
$('sharetog').addEventListener('click', () => toggleShare());
$('ctl').addEventListener('click', () => {
	endGesture(); // release a drag before view only makes noVNC drop input
	D.control = !D.control; sessionStorage.setItem(`desk-ctl-${D.cur}`, D.control ? '1' : '0'); share.resetKeys(); // no modifier counts as held across a change
	if (!D.control && D.mode === 'resize') D.mode = 'fit';
	D.mods.clear(); apply(); paint(); paintMods();
	note(D.control ? (PAD.on ? 'You have control (trackpad): drag moves the pointer, tap clicks' : 'You have control: tap clicks, one or two fingers scroll, pinch zooms, hold to right-click') : 'View only: drag and pinch to look around', 3000);
	if (D.control && !TOUCH) D.rfb?.focus();
});
$('fit').addEventListener('click', () => {
	const d = curRec(); if (!d) return;
	if (D.float) { // the floating window's own size: fit or actual size, for this window only (the dock and full view keep theirs)
		D.fmode = sizeMode() === 'actual' ? 'fit' : 'actual'; if (Z.s !== 1) zoomTo(1);
		apply(); paint(); note(D.fmode === 'actual' ? (D.control ? 'Actual size' : 'Actual size: drag to pan') : 'Fit to the window'); return;
	}
	const order = (caps(d).resize && D.control ? ['fit', 'actual', 'resize'] : ['fit', 'actual']).filter((m) => !TOUCH || m !== 'actual');
	D.mode = order[(order.indexOf(D.mode) + 1) % order.length];
	localStorage.setItem(`desk-size-${d.id}-${d.created || ''}`, D.mode);
	if (Z.s !== 1) zoomTo(1);
	apply(); paint();
	note({ fit: 'Fit to the screen', actual: D.control ? 'Actual size' : 'Actual size: drag to pan', resize: 'The desktop now takes this screen\'s size' }[D.mode]);
});
$('stop').addEventListener('click', async () => {
	const d = curRec(); if (!d || !caps(d).stop) return;
	if (!confirm(caps(d).stop === 'end' ? `Stop desktop ${d.display}? Every window on it ends${d.session ? ', and the chat that started it loses it' : ''}.` : `Stop watching ${d.display}? The display itself keeps running.`)) return;
	try { await api('DELETE', `/api/desktop/${d.id}`); } catch (e) { note(e.message, 5000); }
	disconnect(); D.cur = null; toParent({ a: 'cur', id: null }); load();
});

/* ---------- keys: the phone's keyboard, the key row, sticky modifiers ---------- */
const MOD = { ctrl: KeyTable.XK_Control_L, shift: KeyTable.XK_Shift_L, alt: KeyTable.XK_Alt_L, super: KeyTable.XK_Super_L };
const SPECIAL = { Backspace: 'BackSpace', Enter: 'Return', Tab: 'Tab', Escape: 'Escape', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'Page_Up', PageDown: 'Page_Down' };
// the row's second page (function keys, Home/End, combos): the Fn key flips between them
function keyPage(to) {
	const two = to ?? $('keys').querySelector('.kpage[data-p="2"]').hidden;
	for (const pg of $('keys').querySelectorAll('.kpage')) pg.hidden = (pg.dataset.p === '2') !== two;
	$('keys').querySelector('[data-k="page"]').classList.toggle('on', two);
	$('keys').querySelector('.kscroll').scrollLeft = 0;
}
function paintMods() { for (const b of document.querySelectorAll('#keys .mod')) b.classList.toggle('on', D.mods.has(b.dataset.k)); }
function withMods(fn, extra = []) {
	const r = D.rfb; if (!r || !D.control) return;
	const mods = [...new Set([...D.mods, ...extra])].map((m) => MOD[m]);
	for (const k of mods) r.sendKey(k, null, true);
	fn(r);
	for (const k of mods.reverse()) r.sendKey(k, null, false);
	if (D.mods.size) { D.mods.clear(); paintMods(); }
}
const keysym = (ch) => keysyms.lookup(ch.codePointAt(0));
// Xvnc presses or lets go of Shift itself to type the keysym it is given, so with Shift on a letter goes as its capital (Shift+Tab,
// Shift+arrows and the like are named keys and need nothing)
const sendChar = (ch, extra) => { if (ch === '\n') return sendNamed('Return', extra); if ((D.mods.has('shift') || extra?.includes('shift')) && ch.toUpperCase() !== ch) ch = ch.toUpperCase(); const ks = keysym(ch); if (ks) withMods((r) => r.sendKey(ks, null), extra); };
const sendNamed = (name, extra) => { const ks = KeyTable[`XK_${name}`]; if (ks) withMods((r) => r.sendKey(ks, null), extra); };
// the row also holds the trackpad and keyboard buttons (Ben, 2026-11-29: "near the bottom"): they keep the keyboard up too, but
// have click handlers of their own
// Whether the phone keyboard was up is read when the finger lands (pointerdown): iOS Safari can take focus off the hidden field
// during the tap whatever preventDefault says, so by the click it looks closed (Ben, 2026-11-29: tapping the keyboard button with
// the keyboard up opened it again instead of closing it). The keyboard button closes it then; every other key puts it back.
const KB = { open: false, at: 0 };
const kbWasOpen = () => KB.open && performance.now() - KB.at < 1500;
for (const b of document.querySelectorAll('#keys button')) {
	const down = (e) => { e.preventDefault(); if (e.type === 'pointerdown') { KB.open = document.activeElement === kin; KB.at = performance.now(); } }; // keep the phone keyboard up
	b.addEventListener('pointerdown', down); b.addEventListener('mousedown', down);
	b.addEventListener('pointercancel', () => { KB.open = false; KB.at = 0; });
	// A tap on a key never takes the keyboard down (Ben, 2026-11-29: "tapping modifiers closes keyboard. shouldnt do that"): iOS
	// dismisses it as part of a tap's default handling, and focusing the field again afterwards does not reliably bring it back. So a
	// touch that ends without moving cancels the default (no compat mouse events, no click, no focus change) and the button is
	// clicked from here. A touch that moved is left alone, so the row still scrolls sideways.
	let tt = null;
	b.addEventListener('touchstart', (e) => { if (e.touches.length > 1) { tt = null; return; } const t = e.changedTouches[0]; tt = { x: t.clientX, y: t.clientY, moved: false }; // two fingers on the row press nothing
		 KB.open = document.activeElement === kin; KB.at = performance.now(); }, { passive: true });
	b.addEventListener('touchmove', (e) => { const t = e.changedTouches[0]; if (tt && Math.hypot(t.clientX - tt.x, t.clientY - tt.y) > 10) tt.moved = true; }, { passive: true });
	b.addEventListener('touchcancel', () => { tt = null; }, { passive: true });
	b.addEventListener('touchend', (e) => { const tap = tt && !tt.moved; tt = null; if (!tap || !e.cancelable) return; e.preventDefault(); b.click(); }, { passive: false });
	if (b.id === 'kbd') continue;
	// every other button (the keys, the trackpad toggle): if iOS dropped the keyboard during the tap, put it back; then forget the tap
	b.addEventListener('click', () => { if (b.dataset.k !== 'clip' && kbWasOpen() && document.activeElement !== kin) kin.focus(); KB.open = false; KB.at = 0; });
	if (!b.dataset.k) continue;
	b.addEventListener('click', () => {
		const k = b.dataset.k;
		if (k === 'clip') return $('paste').click();
		if (k === 'page') return keyPage();
		if (MOD[k]) { D.mods.has(k) ? D.mods.delete(k) : D.mods.add(k); paintMods(); return; }
		const m = /^\^(.)$/.exec(k);
		if (m) return sendChar(m[1], ['ctrl']);
		const combo = /^((?:(?:ctrl|shift|alt|super)\+)+)(\w+)$/.exec(k); // e.g. alt+Tab, ctrl+alt+Delete
		if (combo) { const mods = combo[1].split('+').filter(Boolean); return /^[a-z]$/.test(combo[2]) ? sendChar(combo[2], mods) : sendNamed(combo[2], mods); } // a letter goes through sendChar, which capitalises it under Shift
		sendNamed(k);
	});
}
const kin = $('kin');
let keyAt = 0;
$('kbd').addEventListener('click', (e) => {
	// detail 0 = our own click from a cancelled tap (focus never moved) or a hardware-keyboard / screen-reader press: judge by focus now
	const open = e.detail !== 0 && KB.at ? kbWasOpen() : document.activeElement === kin;
	KB.open = false; KB.at = 0;
	if (open) kin.blur(); else { kin.value = ''; kin.focus(); }
});
const kbdLit = (on) => { $('kbd').classList.toggle('on', on); $('kbd').setAttribute('aria-pressed', String(on)); };
kin.addEventListener('focus', () => kbdLit(true));
kin.addEventListener('blur', () => kbdLit(false));
kin.addEventListener('keydown', (e) => {
	const named = SPECIAL[e.key];
	const extra = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.metaKey && 'super'].filter(Boolean);
	if (/^F([1-9]|1[0-2])$/.test(e.key)) { e.preventDefault(); keyAt = Date.now(); return sendNamed(e.key, extra); } // a hardware keyboard's function keys
	if (named) { e.preventDefault(); keyAt = Date.now(); sendNamed(named, extra); }
	else if (extra.length && e.key.length === 1) { e.preventDefault(); keyAt = Date.now(); sendChar(e.key, extra); }
});
kin.addEventListener('input', (e) => {
	const t = e.inputType || '';
	if (t === 'insertText' || t === 'insertReplacementText' || t === 'insertFromPaste' || t === 'insertCompositionText') { for (const ch of e.data || kin.value) sendChar(ch); }
	else if (t === 'insertLineBreak' || t === 'insertParagraph') { if (Date.now() - keyAt > 150) sendNamed('Return'); }
	else if (t.startsWith('delete') && Date.now() - keyAt > 150) sendNamed('BackSpace');
	kin.value = '';
});

/* ---------- sheets: new desktop, clipboard ---------- */
function sheet(...kids) {
	const s = $('sheet'), box = s.querySelector('.sh-box');
	box.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false)); s.hidden = false; // lists and absent parts, as h() takes them
	const close = () => { s.hidden = true; box.replaceChildren(); };
	s.onclick = (e) => { if (e.target === s) close(); };
	sheetClose = close;
	return close;
}
// Esc closes an open sheet from the keyboard (before the desktop gets the key; a floating window's sheet shrinks it back too)
let sheetClose = null;
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden && sheetClose) { e.preventDefault(); e.stopImmediatePropagation(); sheetClose(); } }, true);
function newSheet() {
	const scr = $('screen').getBoundingClientRect();
	const here = [Math.max(640, Math.round(scr.width)) & ~1, Math.max(480, Math.round(scr.height)) & ~1];
	const sizes = [['1280x800', '1280 × 800'], ['1920x1080', '1920 × 1080'], ['1024x768', '1024 × 768'], [here.join('x'), `This screen (${here.join(' × ')})`]];
	const lab = h('input', { type: 'text', placeholder: 'What it is for (optional)', maxlength: '80' });
	const size = h('select', null, sizes.map(([v, t]) => h('option', { value: v }, t)));
	const go = h('button', { class: 'btn', type: 'button', onclick: async () => {
		go.disabled = true;
		const [width, height] = size.value.split('x').map(Number);
		try { const j = await api('POST', '/api/desktop', { label: lab.value.trim() || null, width, height }); close(); D.list = j.desktops; open(j.desktop.id); }
		catch (e) { go.disabled = false; note(e.message, 5000); }
	} }, 'Start');
	const close = sheet(h('h3', null, 'Start a desktop'), h('label', null, 'Label'), lab, h('label', null, 'Size'), size,
		h('div', { class: 'row' }, go, h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Cancel')),
		D.displays.length ? [h('label', null, 'Or watch a display that is already running'), h('div', { class: 'row' }, D.displays.map((x) => h('button', { class: 'btn quiet', type: 'button', title: x.server, onclick: () => { close(); attach(x.id); } }, `${x.display} ${x.server.split(' ')[0].split('/').pop()}`)))] : null,
		[h('label', null, 'Or connect to a computer over RDP or VNC'), h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => { close(); remotes(); } }, 'Remote computers…'))],
		D.tunnel.ok ? [h('label', null, 'Or add one of your machines through the tunnel'), h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => { close(); addMachineSheet(); } }, 'Add a machine…'))] : null);
}
/* Add a machine (Ben, 2026-12-01): the tunnel's install one-liners with copy buttons, and a QR code of its public install page
   for a phone or a PC with a camera nearby. The page's address is TUNNEL_PUBLIC_URL (server setting, D.tunnel.install); the QR
   image is /desktop/tunnel-qr.svg when the install has one (hidden otherwise). Machines join with no approval: the new one shows up
   as a tab, marked "new", within about 15 s. */
const installCmds = (u) => [
	['Windows, until it is closed', 'PowerShell', `irm ${u}/dl/install.ps1 | iex`],
	['Windows, as a service (admin PowerShell)', 'stays after sign-out and restarts', `irm ${u}/dl/install-service.ps1 | iex`],
	['macOS or Linux, until it is closed', 'shell only, no desktop', `curl -fsSL ${u}/dl/install.sh | sh`]];
async function copyText(t) {
	try { await navigator.clipboard.writeText(t); note('Copied'); }
	catch { const ta = h('textarea', { class: 'clip-ghost' }, t); document.body.append(ta); ta.select(); try { document.execCommand('copy'); note('Copied'); } catch { note('Select the line and copy it'); } ta.remove(); }
}
function addMachineSheet() {
	const u = D.tunnel.install, page = u ? `${u}/` : null;
	const close = sheet(h('h3', null, 'Add a machine'),
		u ? h('p', { class: 'hint mt-0' }, 'Run one line on the machine. It joins your tunnel with no approval step and shows up here as a tab, marked new, within about 15 s.')
			: h('p', { class: 'hint mt-0' }, 'Set TUNNEL_PUBLIC_URL (your tunnel relay\'s public address) to see the install commands here.'),
		u ? installCmds(u).map(([what, sub, cmd]) => [h('label', null, what, h('small', null, ` · ${sub}`)), h('div', { class: 'cmdrow' }, h('code', null, cmd), h('button', { class: 'btn quiet', type: 'button', onclick: () => copyText(cmd) }, 'Copy'))]) : null,
		u ? [h('label', null, 'Or open the install page'), h('div', { class: 'qrrow' }, h('img', { class: 'qr', src: '/desktop/tunnel-qr.svg', alt: `QR code of ${page}`, width: '132', height: '132', onerror: (e) => { e.target.hidden = true; } }),
			h('div', null, h('a', { href: page, target: '_blank', rel: 'noopener' }, page.replace(/^https?:\/\//, '').replace(/\/$/, '')), h('div', { class: 'hint mt-2' }, 'Scan it from the machine\'s side, or copy the link.'),
				h('button', { class: 'btn quiet mt-2', type: 'button', onclick: () => copyText(page) }, 'Copy link')))] : null,
		h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Done')));
}
/* Open in a chat (Ben, 2026-12-01: pick a tunnel machine to dock in a chat from "Desktop view tab" too; any desktop since 2026-12-07:
   "dock or open ANY desktop in any chat"): a chat from the list (pinned
   first, then recent; job runs and the concierge left out), linked on the server (POST /api/desktop/<id>/chat), then the app opens that
   chat with the machine docked beside it (desk-host.js 'inchat'). Or a new chat (Ben, 2026-12-02: "should also allow creating a new
   chat"): in the folder (and profile) of a recent chat, made empty by POST /api/sessions, then linked the same way. Either way the
   chat's Claude is told which machine is docked (routes/desktop.mjs deskNotice). */
/* a chat to pick (Open in a chat; Share on a desktop with no chat of its own): a new chat in the folder (and profile) of a recent chat, made
   empty by POST /api/sessions, or one from the list (pinned first, then recent; job runs, the concierge and side chats left out).
   onPick({ id, title }) runs once the sheet has closed; its errors are shown and the sheet stays */
async function chatPicker({ title, hint, onPick }) {
	let rows; try { rows = (await api('GET', '/api/sessions')).sessions || []; } catch (e) { note(e.message, 5000); return; }
	rows = rows.filter((s) => !s.job && !s.concierge && !s.parentId);
	const folders = [...new Map(rows.filter((s) => s.cwd).map((s) => [`${s.account}|${s.cwd}`, s])).values()].slice(0, 6); // newest first, as the list comes
	rows = rows.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)).slice(0, 60);
	const q = h('input', { type: 'text', placeholder: 'Find a chat', 'aria-label': 'Find a chat' });
	const list = h('div', { class: 'chatlist' });
	const name = (s) => s.title || s.firstPrompt?.slice(0, 60) || 'Untitled';
	const go = async (s) => { try { await onPick(s); close(); } catch (e) { note(e.message, 5000); } };
	const fresh = async (f, btn) => {
		btn.disabled = true;
		try { const r = await api('POST', '/api/sessions', { cwd: f.cwd, account: f.account }); await go({ id: r.id, title: `a new chat in ${f.project || f.cwd.split('/').pop() || f.cwd}` }); } catch (e) { btn.disabled = false; note(e.message, 5000); }
	};
	const paintList = () => { const t = q.value.trim().toLowerCase(); list.replaceChildren(...rows.filter((s) => !t || `${s.title || ''} ${s.project || ''}`.toLowerCase().includes(t)).slice(0, 30)
		.map((s) => h('button', { class: 'btn quiet chatrow', type: 'button', onclick: () => go({ ...s, title: name(s) }) }, s.pinned ? '📌 ' : '', name(s), h('small', null, ` · ${s.project || ''}`)))); };
	q.addEventListener('input', paintList); paintList();
	const close = sheet(h('h3', null, title), h('p', { class: 'hint mt-0' }, hint),
		folders.length ? [h('label', null, 'A new chat in'), h('div', { class: 'row newchat' }, folders.map((f) => { const b = h('button', { class: 'btn', type: 'button', title: `${f.cwd}${f.account ? ` · ${f.account}` : ''}`, onclick: () => fresh(f, b) }, `+ ${f.project || f.cwd.split('/').pop() || f.cwd}`); return b; }))] : null,
		h('label', null, 'Or a chat you have'), q, list,
		h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Cancel')));
	setTimeout(() => q.focus(), 50);
}
$('inchat').addEventListener('click', () => {
	const d = curRec(); if (!d || !caps(d).link) return;
	chatPicker({ title: `Open ${d.display} in a chat`, hint: 'It docks beside that chat, and Claude there is told it can use it as the chat\'s desktop.', onPick: async (s) => {
		await api('POST', `/api/desktop/${encodeURIComponent(d.id)}/chat`, { session: s.id, on: true });
		if (EMBED) toParent({ a: 'inchat', session: s.id, id: d.id }); else nativeOpen(`/#/s/${s.id}`, '_blank', 'noopener');
	} });
});
$('add').addEventListener('click', newSheet);
$('paste').addEventListener('click', () => {
	const ta = h('textarea', { placeholder: 'Text to put on the desktop\'s clipboard, or to type' });
	const typeIt = async () => { const text = ta.value; close(); for (const ch of text) { sendChar(ch); await new Promise((r) => setTimeout(r, 12)); } };
	const close = sheet(h('h3', null, 'Clipboard'), ta,
		h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => { D.rfb?.clipboardPasteFrom(ta.value); close(); note('On the desktop\'s clipboard: paste it there (^V)'); } }, 'Put on its clipboard'),
			h('button', { class: 'btn quiet', type: 'button', onclick: typeIt }, 'Type it'), h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Cancel')),
		D.remoteClip ? [h('label', null, 'The desktop\'s clipboard'), h('pre', null, D.remoteClip), h('div', { class: 'row' }, h('button', { class: 'btn quiet', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(D.remoteClip); note('Copied'); } catch { note('This browser would not let the page copy'); } } }, 'Copy it here'))] : null);
	setTimeout(() => ta.focus(), 50);
});

/* ---------- frame messages, polling, visibility ---------- */
$('menu').addEventListener('click', () => toParent({ a: 'menu' }));
$('close').addEventListener('click', () => toParent({ a: 'close' }));
$('expand').addEventListener('click', () => toParent({ a: 'expand' }));
/* pop out (computers only; Ben, 2026-11-30): this page opens the window from his click (a window opened from a message would be
   blocked by Safari). The popped window is locked to its desktop and writes a heartbeat every 2 s to localStorage; every other view of
   that desktop (the dock, the full view, another tab, after a reload) sees it and steps aside instead of opening a second stream. */
const POPKEY = (id) => `desk-popped-${id}`;
// fresh for 90 s: a minimized window's timers are slowed to about one a minute, and closing it removes the key at once anyway
const poppedOut = (id) => Boolean(id) && Date.now() - Number(localStorage.getItem(POPKEY(id)) || 0) < 90_000;
// "Show the window" asks it over a channel (window.open('', name) from another tab would open a blank one instead)
const popChan = 'BroadcastChannel' in window ? new BroadcastChannel('build-desk-pop') : null;
$('popout').addEventListener('click', () => {
	const d = curRec(); if (!d) return;
	const bar = 46, aw = screen.availWidth || 1440, ah = screen.availHeight || 900;
	const w = Math.min(aw - 40, Math.max(640, d.width || 1280)), hh = Math.min(ah - 40, Math.max(420, (d.height || 800) + bar));
	const win = nativeOpen(`/desktop/?pop=1&id=${encodeURIComponent(d.id)}`, `build-desk-${d.id}`, `popup=yes,width=${w},height=${hh},left=${Math.max(0, Math.round((aw - w) / 2))},top=${Math.max(0, Math.round((ah - hh) / 3))}`);
	if (!win) { note('The browser blocked the window: allow pop-ups for this site', 5000); return; }
	try { win.focus(); } catch {}
	localStorage.setItem(POPKEY(d.id), String(Date.now())); // at once, before the window's own first beat
	disconnect(); paint();
	toParent({ a: 'popped', id: d.id });
});
if (POP) {
	let closing = false; // after pagehide nothing may write the key back (closing also fires visibilitychange → hidden)
	const beat = () => { if (D.cur && !closing) localStorage.setItem(POPKEY(D.cur), String(Date.now())); };
	beat(); setInterval(beat, 2000);
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') beat(); });
	popChan?.addEventListener('message', (e) => { if (e.data?.focus === D.cur) { try { window.focus(); } catch {} } });
	addEventListener('pagehide', () => { closing = true; if (D.cur) localStorage.removeItem(POPKEY(D.cur)); });
	addEventListener('storage', (e) => { if (e.key === `desk-takeback-${D.cur}`) window.close(); }); // "Watch it here instead" elsewhere: this window goes
}
// a desktop open in its own window: say so here, with a way to it or to take it back
function poppedNote(d) {
	const scr = $('screen');
	if (scr.querySelector('.poppedmsg')) return;
	scr.append(h('div', { class: 'empty poppedmsg' }, h('h2', null, `${d.display} is open in its own window`),
		h('p', null, 'Watching it in one place at a time keeps the stream light.'),
		h('button', { class: 'btn', type: 'button', onclick: () => popChan?.postMessage({ focus: d.id }) }, 'Show the window'),
		h('button', { class: 'btn quiet', type: 'button', onclick: () => { localStorage.setItem(`desk-takeback-${d.id}`, String(Date.now())); localStorage.removeItem(POPKEY(d.id)); D.takeBack = d.id; scr.querySelector('.poppedmsg')?.remove(); D.nextTry = 0; load(); } }, 'Watch it here instead')));
}
$('dockpos').addEventListener('click', () => toParent({ a: 'dockpos' })); // the dock moves between above the chat and beside it
$('dockfloat').addEventListener('click', () => toParent({ a: 'float' })); // float it over the chat (picture in picture)
$('pip').addEventListener('click', () => { if (D.cur) toParent({ a: 'pip', id: D.cur }); });
addEventListener('message', (e) => {
	if (e.origin !== location.origin || e.data?.t !== 'desk') return;
	const a = e.data.a;
	if (a === 'sharetoggle') { toggleShare(); return; } // the floating window's share toggle
	if (a === 'ctl') { if (curRec()) $('ctl').click(); return; } // the floating window's control button
	if (a === 'dockpos') {
		if (e.data.chat !== undefined) D.chat = e.data.chat || null;
		const fl = Boolean(e.data.float);
		if (fl !== Boolean(D.float)) { D.float = fl; document.documentElement.classList.toggle('float', fl); if (fl && Z.s !== 1) zoomTo(1); apply(); FB.w = FB.h = 0; fbReport(); paint(); }
		document.documentElement.classList.toggle('ftools', fl && Boolean(e.data.tools)); // the floating window's More controls: this bar and the key row show inside it
		const df = $('dockfloat'); df.title = fl ? 'Dock it beside the chat again' : 'Float over the chat (picture in picture)'; df.setAttribute('aria-label', df.title); // floating, it docks again: the dock icon (as on the handle bar)
		df.querySelector('svg').innerHTML = fl ? '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10.5h18"/>' : '<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="12" y="12" width="7" height="6" rx="1" fill="currentColor" stroke="none"/>';
		if (DOCK) { chromeWatch(); pipBig(); }
		$('dockpos').hidden = Boolean(e.data.locked); const side = Boolean(e.data.side); $('dockpos').classList.toggle('side', side); $('dockpos').title = side ? 'Dock above the chat' : 'Dock beside the chat'; $('dockpos').setAttribute('aria-label', $('dockpos').title); return; }
	if (a === 'hide') { D.hidden = true; disconnect(true); }
	else if (a === 'show' || a === 'open') {
		D.hidden = false; D.nextTry = 0;
		if (a === 'open' && e.data.id && e.data.id !== D.cur) { D.cur = String(e.data.id); disconnect(); }
		load();
	}
});
/* the floating window (js/desk-pip.js) sizes itself around the picture: with More controls open, this bar and the key row sit inside it
   too, so their height goes to the app ('chrome') and the picture keeps the desktop's shape. A sheet (settings, clipboard, which chat)
   needs room: the window grows to the chat's space while one is open ('pipbig'). Started on the first dock message, never at load. */
let chromeRO = null, chromeH = -1;
const pipBig = () => toParent({ a: 'pipbig', on: Boolean(D.float) && !$('sheet').hidden }); // also on floating: a sheet opened while docked gets its room
function chromeReport() {
	const hgt = D.float ? Math.round(['bar', 'keys'].reduce((n, id) => n + $(id).getBoundingClientRect().height, 0)) : 0; // docked: nothing to add
	if (hgt !== chromeH) { chromeH = hgt; toParent({ a: 'chrome', h: hgt }); }
}
function chromeWatch() {
	if (chromeRO) return chromeReport();
	chromeRO = new ResizeObserver(chromeReport); chromeRO.observe($('bar')); chromeRO.observe($('keys'));
	new MutationObserver(pipBig).observe($('sheet'), { attributes: true, attributeFilter: ['hidden'] });
	chromeReport();
}
function tick() {
	clearTimeout(D.timer);
	D.timer = setTimeout(async () => { if (!D.hidden && document.visibilityState === 'visible') await load(); tick(); }, D.cur ? 2500 : 8000);
}
// a tab left in the background (or a locked phone) stops streaming after 5 min and stops counting as watched; back in front it
// reconnects behind the last picture. It was 15 s: switching tabs or locking the phone briefly meant a reconnect every time
// (Ben, 2026-11-30: "longer on both ios and computers"). A suspended iPhone page runs no timers: there the socket lives or dies by iOS
const BG_DROP_MS = 5 * 60_000;
document.addEventListener('visibilitychange', () => {
	clearTimeout(D.bgT);
	if (document.visibilityState === 'visible') { if (!D.hidden) { D.nextTry = 0; load(); } }
	else { endGesture(); D.bgT = setTimeout(() => { if (document.visibilityState !== 'visible') disconnect(true); }, BG_DROP_MS); }
});
// Ben, 2026-11-06: page zoom stays fixed (iOS ignores user-scalable=no for pinch)
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
/* ---------- touch input: one layer for every touch (Ben, 2026-11-29: trackpad mode; then "make sure it is a full featured mobile
   remote desktop") ----------
   On a touch screen a layer over the desktop takes every touch, in control and in view only, and turns gestures into ordinary
   mouse and wheel events dispatched on noVNC's canvas (noVNC's own touch gestures never run). That gives local zoom: pinch zooms
   the picture on the phone (a CSS transform on noVNC's container; the events are mapped back, since noVNC's clientToElement reads
   the transformed size).
     Touch mode (default): tap = click where the finger is; one-finger drag = scroll; hold still, then move = drag; hold and lift =
       right click; two fingers = scroll, or pinch to zoom (decided by the first movement); two-finger tap = right click; three-finger
       tap = middle; three-finger drag = move the zoomed view.
     Trackpad mode: one finger moves a drawn pointer relatively (acceleration; the zoomed view follows it to the edges); tap = click
       where the pointer is; hold still, then move = drag; two fingers = scroll, or pinch to zoom (decided by the first movement);
       two-finger tap = right click; three-finger tap = middle; three-finger drag = move the zoomed view.
     View only: one finger moves the zoomed view, two fingers pinch; nothing reaches the desktop. */
const PAD = { on: TOUCH && localStorage.getItem('desk-pad') === '1', x: null, y: null };
const fol = initFollow({ $, TOUCH, PAD }); // follow my mouse, or clicks only (follow.js)
const Z = { s: 1, tx: 0, ty: 0 };
const SET = { speed: Number(localStorage.getItem('desk-speed')) || 1 };
/* Scrolling follows the fingers (a phone's) or the local OS's own choice (a computer's wheel deltas already carry it). A remote that
   flips scrolling itself (a Mac with natural scrolling, Windows set to reverse) turns that around again, and VNC/RDP cannot tell us,
   so Reverse scrolling is a switch kept per machine (Ben, 2026-12-05). Machine: an RDP/VNC session is its host, a tunnel machine its
   id, an attached display its id, and every desktop of build's own is this box. Unset: the old all-desktops touch switch
   (desk-natural '0' meant reversed). */
const machineKey = (d) => !d ? null : d.remote?.host ? `remote:${d.remote.host}` : isT(d) ? d.id : d.kind === 'attach' ? `attach:${d.id}` : 'own';
// reversed() runs on every wheel and touchmove: the stored choice is read once per machine (keyed by machine, not desktop: an RDP/VNC
// session can start on a desktop that is already open)
const REV = { key: undefined, v: false };
function reversed(d = curRec()) {
	const k = machineKey(d);
	if (k && k === REV.key) return REV.v;
	const v = k && localStorage.getItem(`desk-rev-${k}`);
	const r = v ? v === '1' : localStorage.getItem('desk-natural') === '0';
	if (k) { REV.key = k; REV.v = r; }
	return r;
}
addEventListener('storage', (e) => { if (!e.key || e.key === 'desk-natural' || e.key.startsWith('desk-rev-')) REV.key = undefined; }); // changed in another tab
const T = { start: 0, pts: 0, maxPts: 0, last: null, first: null, moved: 0, holdT: null, held: false, dragging: false, two: null, mode2: null };
const canvasEl = () => $('screen').querySelector(':scope > div:not(.stale) canvas');
const viewEl = () => canvasEl()?.closest('#screen > div') || null; // noVNC's container (the thing that gets zoomed)
const live = () => TOUCH && Boolean(D.rfb) && Boolean(curRec());
// the local zoom applies: a phone's touch layer, or a computer's pinch / Ctrl + wheel (zoom.js) anywhere but Actual size
const zoomable = () => Boolean(D.rfb) && Boolean(curRec()) && (TOUCH || sizeMode() !== 'actual');
function touchShow() {
	const on = live();
	$('pad').hidden = !on;
	$('pcur').hidden = !(on && PAD.on && D.control);
	$('padbtn').classList.toggle('on', PAD.on); $('padbtn').setAttribute('aria-pressed', String(PAD.on));
	if (D.rfb) D.rfb.showDotCursor = !(on && PAD.on && D.control); // the drawn pointer stands in for noVNC's dot
	// only on a change: paint() runs every poll, and ending a pan or pinch mid-way froze it (review, 2026-11-29)
	if ((T.wasOn && !on) || (T.wasCtl && !D.control)) endGesture();
	T.wasOn = on; T.wasCtl = D.control;
	if (!zoomable() && Z.s !== 1 && !STALE.el) zoomTo(1); // reconnecting behind the stale picture keeps the zoom for the new stream
	if (on && PAD.on && D.control) drawCur();
	$('zoomchip').hidden = !(zoomable() && Z.s > 1.02);
}
// a gesture cut short (the layer hides, view only, another desktop, a disconnect, the page backgrounded, a system touchcancel):
// never leave the remote button held or noVNC's capture cover over the page
function endGesture() {
	clearTimeout(T.holdT);
	if (T.dragging) { T.dragging = false; $('pcur').classList.remove('drag'); mouse('mouseup', 0, 0, T.at); }
	T.pts = 0; T.maxPts = 0; T.two = null; T.mode2 = null; T.held = false;
	$('pcur').classList.remove('drag'); $('pad').classList.remove('held');
}
/* zoom: scale s about the top-left of #screen, translated by tx/ty, kept so the picture always covers the view */
function zoomApply() {
	const v = viewEl(), r = $('screen').getBoundingClientRect();
	Z.s = Math.max(1, Math.min(6, Z.s));
	Z.tx = Math.min(0, Math.max(r.width - r.width * Z.s, Z.tx)); Z.ty = Math.min(0, Math.max(r.height - r.height * Z.s, Z.ty));
	if (v) { v.style.transformOrigin = '0 0'; v.style.transform = Z.s === 1 ? '' : `translate(${Z.tx}px, ${Z.ty}px) scale(${Z.s})`; }
	$('zoomchip').hidden = !(zoomable() && Z.s > 1.02); $('zoomchip').textContent = `${Z.s.toFixed(1)}×`;
	if (PAD.on && D.control && live()) drawCur();
}
function zoomTo(s, ax, ay) { // ax/ay: the point (client) that stays put
	const r = $('screen').getBoundingClientRect();
	if (ax == null) { ax = r.left + r.width / 2; ay = r.top + r.height / 2; }
	const px = (ax - r.left - Z.tx) / Z.s, py = (ay - r.top - Z.ty) / Z.s;
	Z.s = Math.max(1, Math.min(6, s)); Z.tx = ax - r.left - px * Z.s; Z.ty = ay - r.top - py * Z.s;
	zoomApply();
}
// moves the zoomed view; returns how far it really moved (less at the picture's edges)
function panBy(dx, dy) { if (Z.s <= 1) return { x: 0, y: 0 }; const ox = Z.tx, oy = Z.ty; Z.tx += dx; Z.ty += dy; zoomApply(); return { x: Z.tx - ox, y: Z.ty - oy }; }
/* the trackpad pointer lives in page coordinates, kept inside the drawn desktop and the view; when zoomed, pushing it past the
   edge moves the view instead */
function drawCur() {
	const c = canvasEl(); if (!c) return;
	const b = c.getBoundingClientRect(), s = $('screen').getBoundingClientRect();
	if (!b.width) return;
	const L = Math.max(b.left, s.left), R = Math.min(b.right, s.right) - 1, Tp = Math.max(b.top, s.top), B = Math.min(b.bottom, s.bottom) - 1;
	if (PAD.x == null) { PAD.x = (L + R) / 2; PAD.y = (Tp + B) / 2; }
	PAD.x = Math.max(L, Math.min(R, PAD.x)); PAD.y = Math.max(Tp, Math.min(B, PAD.y));
	$('pcur').style.transform = `translate(${Math.round(PAD.x - s.left - 4)}px, ${Math.round(PAD.y - s.top - 2)}px)`; // the arrow's tip
}
function pushPointer(dx, dy) {
	PAD.x += dx; PAD.y += dy;
	if (Z.s > 1) { // at the edge of a zoomed view, the view moves
		const s = $('screen').getBoundingClientRect(), m = 24;
		const ox = PAD.x < s.left + m ? s.left + m - PAD.x : PAD.x > s.right - m ? s.right - m - PAD.x : 0;
		const oy = PAD.y < s.top + m ? s.top + m - PAD.y : PAD.y > s.bottom - m ? s.bottom - m - PAD.y : 0;
		if (ox || oy) { const got = panBy(ox, oy); PAD.x += got.x; PAD.y += got.y; } // at the picture's own edge the pointer goes on to it
	}
	drawCur();
}
/* events to noVNC. at = the point (client) meant: the pointer in trackpad mode, the finger in touch mode. noVNC measures against the
   canvas's on-screen box, which the zoom scales, so the point is mapped back into the unzoomed box. */
function mapped(at) {
	const c = canvasEl(); if (!c || Z.s === 1) return at;
	const b = c.getBoundingClientRect();
	return { x: b.left + (at.x - b.left) / Z.s, y: b.top + (at.y - b.top) / Z.s };
}
function mouse(type, buttons, button = 0, at = { x: PAD.x, y: PAD.y }) {
	const c = canvasEl(); if (!c && !document.captureElement) return;
	// after a mousedown noVNC "captures" the mouse: a cover over the page, released by a mouseup it hears on window. Its canvas
	// handler stops our event from bubbling, so while a capture is on, moves and the release go to window (noVNC hands them on)
	const to = document.captureElement && type !== 'mousedown' ? window : c;
	if (!to || !at || at.x == null) return;
	const p = mapped(at);
	to.dispatchEvent(new MouseEvent(type, { clientX: p.x, clientY: p.y, buttons, button, bubbles: true, cancelable: true, view: window }));
}
const BIT = { 0: 1, 1: 4, 2: 2 }; // button → buttons bit (left, middle, right)
// a click; sticky modifiers on the key row (Ctrl, Shift…) are held around it (Ctrl-click, Shift-click)
function clickAt(button, at) {
	const go = () => { mouse('mousedown', BIT[button], button, at); mouse('mouseup', 0, button, at); };
	if (D.mods.size && D.rfb) withMods(go); else go();
}
function wheel(dx, dy, at) {
	const c = canvasEl(); if (!c) return;
	const p = mapped(at || { x: PAD.x, y: PAD.y }), k = reversed() ? -1 : 1; // callers pass the natural direction (content follows the fingers)
	c.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, deltaX: dx * k * 2, deltaY: dy * k * 2, deltaMode: 0, bubbles: true, cancelable: true, view: window }));
}
const tp = (t) => ({ x: t.clientX, y: t.clientY });
const onPicture = (p) => { const c = canvasEl(); if (!c) return false; const b = c.getBoundingClientRect(); return p.x >= b.left && p.x < b.right && p.y >= b.top && p.y < b.bottom; };
const midOf = (ts) => { let x = 0, y = 0; for (const t of ts) { x += t.clientX; y += t.clientY; } return { x: x / ts.length, y: y / ts.length }; };
const spread = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
const pad = $('pad');
pad.addEventListener('touchstart', (e) => {
	e.preventDefault();
	const n = e.targetTouches.length; // fingers on the layer only (a thumb resting on the bar does not count)
	if (T.dragging && n > 1) return; // a second finger during a drag is ignored: the drag goes on
	if (!T.pts || n === 1) { // first finger down: a new gesture (also after a lost touchend)
		T.start = performance.now(); T.moved = 0; T.maxPts = n; T.last = tp(e.targetTouches[0]); T.first = T.last; T.held = false; T.mode2 = null;
		T.inPic = PAD.on || onPicture(T.first); // touch mode: a finger on the black around a fitted desktop never clicks or scrolls it
		clearTimeout(T.holdT);
		if (n === 1 && D.control && T.inPic) T.holdT = setTimeout(() => {
			if (T.pts !== 1 || T.maxPts !== 1 || T.moved >= 8) return;
			T.held = true; T.at = PAD.on ? { x: PAD.x, y: PAD.y } : T.first;
			$('pcur').classList.add('drag'); $('pad').classList.add('held');
		}, 450);
	} else { T.maxPts = Math.max(T.maxPts, n); clearTimeout(T.holdT); if (T.held) { T.held = false; $('pcur').classList.remove('drag'); $('pad').classList.remove('held'); } } // a second finger: no right click on lift
	if (n >= 2) T.two = { mid: midOf(e.targetTouches), dist: n === 2 ? spread(e.targetTouches) : null, s0: Z.s, moved: 0, d0: n === 2 ? spread(e.targetTouches) : null, m0: midOf(e.targetTouches) };
	T.pts = n;
}, { passive: false });
pad.addEventListener('touchmove', (e) => {
	e.preventDefault();
	const n = e.targetTouches.length;
	if (T.dragging && n > 1) return;
	if (n === 1 && T.maxPts === 1) {
		const p = tp(e.targetTouches[0]), dx = p.x - T.last.x, dy = p.y - T.last.y; T.last = p;
		T.moved += Math.hypot(dx, dy);
		if (T.moved >= 8 && !T.held) clearTimeout(T.holdT);
		if (!D.control || !T.inPic) { panBy(dx, dy); return; } // view only, or off the picture: the finger moves the zoomed view
		if (T.held && !T.dragging) { T.dragging = true; mouse('mousedown', 1, 0, T.at); } // hold, then move: a drag
		if (PAD.on) {
			const v = Math.hypot(dx, dy), k = Math.min(2.5, 1 + v / 16) * SET.speed; // pointer acceleration
			pushPointer(dx * k, dy * k);
			T.at = { x: PAD.x, y: PAD.y };
			mouse('mousemove', T.dragging ? 1 : 0);
		} else if (T.dragging) { T.at = p; mouse('mousemove', 1, 0, p); }
		else if (T.moved >= 8) { if (fol.on) { T.at = p; mouse('mousemove', 0, 0, p); } else wheel(-dx, -dy, T.first); } // touch mode: one finger scrolls (natural: content follows the finger); with Follow on it hovers
	} else if (n >= 2 && T.two) {
		const m = midOf(e.targetTouches), dx = m.x - T.two.mid.x, dy = m.y - T.two.mid.y; T.two.mid = m;
		T.two.moved += Math.hypot(dx, dy);
		const d = n === 2 ? spread(e.targetTouches) : null;
		if (n === 2 && !T.mode2 && T.two.d0) { // decide once: a pinch (zoom and move the view) or a two-finger scroll (Ben, 2026-12-05)
			const dd = Math.abs(d - T.two.d0), dm = Math.hypot(m.x - T.two.m0.x, m.y - T.two.m0.y);
			// touch mode scrolls what is under the fingers, so two fingers that start on the black around the picture zoom instead
			if (dd > 14 || dm > 14) T.mode2 = !D.control || dd > dm || (!PAD.on && !onPicture(T.two.m0)) ? 'zoom' : 'scroll';
		}
		if (n >= 3) { panBy(dx, dy); return; } // three fingers: move the view
		if (T.mode2 === 'zoom') { if (d && T.two.d0) zoomTo(T.two.s0 * d / T.two.d0, m.x, m.y); panBy(dx, dy); }
		else if (T.mode2 === 'scroll' && D.control && (dx || dy)) wheel(-dx, -dy, PAD.on ? undefined : T.two.m0); // natural: content follows the fingers
	}
}, { passive: false });
const touchEnd = (e) => {
	e.preventDefault();
	if (e.type === 'touchcancel') return endGesture(); // the system took the touch: release a drag, never click
	T.pts = e.targetTouches.length;
	if (T.pts) { // fingers still down: wait for the last
		if (T.dragging) { T.last = tp(e.targetTouches[0]); return; }
		if (T.pts >= 2) T.two = { mid: midOf(e.targetTouches), d0: spread(e.targetTouches), s0: Z.s, moved: T.two?.moved || 0, m0: midOf(e.targetTouches) };
		else { T.last = tp(e.targetTouches[0]); T.two = T.two && { ...T.two, mid: T.last }; }
		return;
	}
	clearTimeout(T.holdT); $('pad').classList.remove('held');
	const quick = performance.now() - T.start < 300 && T.moved < 10 && (T.two?.moved || 0) < 10;
	const at = PAD.on ? { x: PAD.x, y: PAD.y } : T.first;
	if (T.dragging) { T.dragging = false; $('pcur').classList.remove('drag'); mouse('mouseup', 0, 0, T.at); }
	else if (!D.control || !T.inPic) { /* view only, or a finger off the picture: nothing reaches the desktop */ }
	else if (T.held) { $('pcur').classList.remove('drag'); if (!PAD.on) clickAt(2, at); } // touch mode: hold and lift = right click
	else if (quick && T.maxPts === 1) clickAt(0, at);
	else if (quick && T.maxPts === 2) clickAt(2, PAD.on ? at : T.first);
	else if (quick && T.maxPts === 3) clickAt(1, PAD.on ? at : T.first);
	T.maxPts = 0; T.two = null; T.mode2 = null; T.held = false;
};
pad.addEventListener('touchend', touchEnd, { passive: false });
// a real mouse or trackpad on a touch device (an iPad): the layer is on top, so its events are handed on (touch already cancels the
// compatibility mouse events, so these come from a pointer device)
for (const type of ['mousedown', 'mouseup', 'mousemove']) pad.addEventListener(type, (e) => {
	e.preventDefault(); if (!D.control) return;
	if (PAD.on) { PAD.x = e.clientX; PAD.y = e.clientY; drawCur(); } // the drawn pointer follows a real mouse too
	mouse(type, e.buttons, e.button, { x: e.clientX, y: e.clientY });
});
pad.addEventListener('wheel', (e) => { e.preventDefault(); const c = canvasEl(); if (!c || !D.control) return; const p = mapped({ x: e.clientX, y: e.clientY }), k = reversed() ? -1 : 1; c.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, deltaX: e.deltaX * k, deltaY: e.deltaY * k, deltaMode: e.deltaMode, buttons: e.buttons, bubbles: true, cancelable: true, view: window })); }, { passive: false });
// a computer's wheel or trackpad goes straight to noVNC's canvas; for a machine set to Reverse scrolling it is caught on the way down
// (capture on #screen runs before noVNC's handler) and sent on flipped. Only real events: the ones dispatched here are flipped already.
$('screen').addEventListener('wheel', (e) => {
	if (!e.isTrusted || !D.control || e.target.tagName !== 'CANVAS' || !reversed()) return;
	e.stopPropagation(); e.preventDefault();
	e.target.dispatchEvent(new WheelEvent('wheel', { clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, deltaX: -e.deltaX, deltaY: -e.deltaY, deltaMode: e.deltaMode, buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true, view: window }));
}, { capture: true, passive: false });
pad.addEventListener('contextmenu', (e) => e.preventDefault());
pad.addEventListener('touchcancel', touchEnd, { passive: false });
$('padbtn').addEventListener('click', () => {
	PAD.on = !PAD.on; localStorage.setItem('desk-pad', PAD.on ? '1' : '0'); touchShow();
	note(PAD.on ? 'Trackpad: drag to move the pointer, tap to click, two fingers scroll or pinch, hold still then drag to drag' : 'Touch: tap clicks where you touch, one or two fingers scroll, pinch zooms, hold to right-click', 4000);
});
$('zoomchip').addEventListener('click', () => zoomTo(1));
if (!TOUCH) $('zoomchip').title = 'Zoomed in (pinch or Ctrl + wheel): click to fit again';
initMouseZoom({ $, TOUCH, D, Z, zoomTo, panBy, mapped, viewEl, zoomable, reversed }); // a computer's pinch and Ctrl + wheel (zoom.js)
addEventListener('resize', () => { if (Z.s !== 1) zoomApply(); else if (!$('pcur').hidden) drawCur(); });

/* ---------- the desktop copied something: offer it (copying needs a tap of his, so it is a button) ---------- */
let toastT = null;
function clipToast(text) {
	const t = $('toast'); clearTimeout(toastT);
	t.replaceChildren(h('span', null, `Desktop copied: ${text.replace(/\s+/g, ' ').slice(0, 60)}${text.length > 60 ? '…' : ''}`),
		h('button', { type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(text); note('Copied to this device'); } catch { note('This browser would not let the page copy'); } t.hidden = true; } }, 'Copy'));
	t.hidden = false; toastT = setTimeout(() => { t.hidden = true; }, 8000);
}
/* ---------- full screen: the bar goes away (a small button brings it back); real fullscreen where the browser has it ---------- */
function setFull(on) {
	document.documentElement.classList.toggle('full', on);
	localStorage.setItem('desk-full', on ? '1' : '0');
	const de = document.documentElement;
	try { if (on && !document.fullscreenElement && de.requestFullscreen && !EMBED) de.requestFullscreen().catch(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch {}
	toParent({ a: 'full', on });
	setTimeout(() => { if (Z.s !== 1) zoomApply(); else if (!$('pcur').hidden) drawCur(); }, 60);
}
$('full').addEventListener('click', () => setFull(true));
$('unfull').addEventListener('click', () => setFull(false));
if (localStorage.getItem('desk-full') === '1') setFull(true);
/* ---------- settings: quality, pointer speed, scroll direction, zoom, send a file ---------- */
const QUALITY = { auto: [6, 2, 'Auto'], high: [9, 0, 'High (fast network)'], medium: [5, 4, 'Medium'], low: [2, 7, 'Low (slow network)'], lowest: [0, 9, 'Lowest'] };
function setQuality(q) {
	if (!QUALITY[q]) q = 'auto';
	localStorage.setItem('desk-quality', q);
	if (D.rfb) { D.rfb.qualityLevel = QUALITY[q][0]; D.rfb.compressionLevel = QUALITY[q][1]; }
	if (SND.on && SND.ws) soundStart(); // High also means CD-quality sound: reopen it in the new format
}
function moreSheet() {
	const q = localStorage.getItem('desk-quality') || 'auto';
	const qual = h('select', { 'aria-label': 'Picture quality' }, Object.entries(QUALITY).map(([k, v]) => h('option', { value: k, selected: k === q }, v[2])));
	qual.addEventListener('change', () => setQuality(qual.value));
	const speed = h('input', { type: 'range', min: '0.4', max: '2.5', step: '0.1', value: String(SET.speed), 'aria-label': 'Pointer speed' });
	speed.addEventListener('input', () => { SET.speed = Number(speed.value); localStorage.setItem('desk-speed', speed.value); });
	const file = h('input', { type: 'file', multiple: true, hidden: true });
	file.addEventListener('change', () => { close(); sendFiles([...file.files]); });
	const d = curRec();
	const rev = h('input', { type: 'checkbox', checked: reversed(d), id: 'set-reverse' });
	rev.addEventListener('change', () => { if (machineKey(d)) localStorage.setItem(`desk-rev-${machineKey(d)}`, rev.checked ? '1' : '0'); REV.key = undefined; note(rev.checked ? 'Scrolling reversed on this computer' : 'Scrolling follows your fingers on this computer'); });
	const revName = !d ? '' : d.remote?.host || (isT(d) ? d.display : d.kind === 'attach' ? `display ${d.display}` : 'build\'s desktops');
	// tunnel machines as tabs (Ben, 2026-12-01): on for every browser (prefs.showTunnel); off = no tabs, build stops asking the relay
	const tun = h('input', { type: 'checkbox', checked: D.tunnel.shown, id: 'set-tunnel' });
	tun.addEventListener('change', async () => { try { await api('PUT', '/api/prefs', { showTunnel: tun.checked }); note(tun.checked ? 'Tunnel machines show as tabs' : 'Tunnel machines hidden'); D.nextTry = 0; setTimeout(load, 400); } catch (e) { tun.checked = !tun.checked; note(e.message, 4000); } });
	// share my actions with the chat (share.js): off by default, this tab only. A desktop with a chat of its own sends there; any other one
	// (Ben's own, an attached display, a tunnel machine docked nowhere) asks which chat when it is turned on (Ben, 2026-12-07: "not just
	// remote desktop, but also desktop")
	const owner = share.owner(d), picked = share.pick(d);
	const shr = h('input', { type: 'checkbox', checked: share.isOn(d) && Boolean(share.target(d)), id: 'set-share', disabled: !d }); // on with no chat to go to (undocked since) shows off: ticking it asks again
	const turnedOn = shareOnNote, choose = () => shareChoose(d, close);
	shr.addEventListener('change', () => {
		if (!shr.checked) { share.set(false, d); note('Stopped sharing with the chat'); return; }
		if (!share.target(d)) { shr.checked = false; choose(); return; }
		share.set(true, d); turnedOn();
	});
	const n = share.attached(d).length;
	const where = !d ? null : owner ? (n > 1 ? `Goes to all ${n} chats it is attached to (the one that started it and each one it is docked in).` : `Goes to the chat ${d.session ? 'that started it' : 'it is docked in'}; any chat you dock it in hears it too.`) : picked ? [`Goes to “${picked.title}”. `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); choose(); } }, 'Change…')] : 'You pick the chat when you turn it on.';
	const close = sheet(h('h3', null, 'Desktop settings'),
		d ? [h('label', { class: 'check', for: 'set-share', title: 'While you control it, your clicks, drags, scrolls and keys like Enter or Ctrl+C go to the chat live with a screenshot of the screen, and Claude there hears them at once. The keys you type are not recorded, but the screenshot shows whatever is on screen. Off again in a new tab.' }, shr, ' Share my actions with the chat'),
			h('p', { class: 'hint mt-1 mb-2' }, where, ' Clicks, scrolls and keys like Enter or Ctrl+C go to Claude live, a few seconds after each burst, with a screenshot of the screen. The keys you type are not recorded (only that you typed), but the screenshot shows whatever is on screen, typed text included, and clicks on an on-screen keypad show where you clicked. Turning it off drops what was not sent yet.')] : null,
		h('label', null, 'Picture quality'), qual,
		TOUCH ? [h('label', null, 'Trackpad pointer speed'), speed] : null,
		d ? h('label', { class: 'check', for: 'set-reverse', title: 'Turn on when scrolling runs the wrong way: this computer already flips scrolling itself (a Mac with natural scrolling, or Windows set to reverse). Kept for this computer only.' }, rev, ` Reverse scrolling on ${revName}`) : null,
		d ? h('p', { class: 'hint mt-0' }, 'Scrolling follows your fingers. Turn this on if this computer flips scrolling itself (a Mac with natural scrolling, Windows set to reverse) and it runs the wrong way.') : null,
		D.tunnel.ok ? h('label', { class: 'check', for: 'set-tunnel', title: 'Your tunnel machines that are online with remote desktop on, as tabs here. On all your browsers.' }, tun, ' Show tunnel machines') : null,
		h('div', { class: 'row' },
			d && D.control && caps(d).upload ? h('button', { class: 'btn', type: 'button', onclick: () => file.click() }, isT(d) ? `Send a file to ${d.display}…` : 'Send a file to the desktop…') : null,
			Z.s > 1 ? h('button', { class: 'btn quiet', type: 'button', onclick: () => { zoomTo(1); close(); } }, 'Reset zoom') : null,
			matchMedia('(max-width: 560px)').matches ? h('button', { class: 'btn quiet', type: 'button', onclick: () => { close(); newSheet(); } }, 'Start a desktop…') : null, // a phone's bar has no + (desk.css)
			h('button', { class: 'btn quiet', type: 'button', onclick: () => { close(); remotes(); } }, 'Remote computers…'),
			h('button', { class: 'btn quiet', type: 'button', onclick: () => { close(); setFull(!document.documentElement.classList.contains('full')); } }, document.documentElement.classList.contains('full') ? 'Show the bar' : 'Full screen'),
			h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Done')),
		file,
		h('p', { class: 'hint' }, TOUCH ? (PAD.on ? 'Trackpad: drag moves the pointer · tap clicks · two-finger tap right-clicks · two fingers scroll, or pinch to zoom · hold still, then drag to drag · three fingers move the zoomed view.' : 'Touch: tap clicks where you touch · one or two fingers scroll · pinch to zoom · three fingers move the zoomed view · hold to right-click, or hold then drag to drag · two-finger tap right-clicks · three-finger tap middle-clicks.') : isT(d) ? `Files you send land in the Downloads folder on ${d.display}.` : 'Files you send land in ~/Downloads on this machine.'));
}
$('more').addEventListener('click', moreSheet);
/* files from this device go to ~/Downloads on this machine, where every desktop's programs can open them; to a tunnel machine, into its own
   Downloads folder (tunnel cp, lib/tunnel-desk.mjs put) */
async function sendFiles(files) {
	const d = curRec(); if (!d || !files.length) return;
	for (const f of files) {
		note(`Sending ${f.name}…`, 0);
		try {
			const r = await fetch(`/api/desktop/${d.id}/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: f });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
			note(`Saved to ${j.machine ? `${j.machine}: ` : ''}${j.path}`, 5000);
		} catch (e) { note(`${f.name}: ${e.message}`, 6000); }
	}
}

/* ---------- sound (Ben, 2026-11-29: "Yes, add audio too") ----------
   Each of build's own desktops plays into its own PipeWire sink; the speaker button opens a second socket (/api/desktop/<id>/audio,
   its own ticket) that carries the sink's monitor as raw audio: 8-bit mu-law 24 kHz mono, or 16-bit 48 kHz stereo when the picture
   quality is set to High. An AudioWorklet (audio-worklet.js) plays it with a small jitter buffer. Browsers (iOS above all) only
   start sound from a tap, so it is off whenever the page loads; the socket closes with the picture (hidden, backgrounded, another
   desktop) and comes back with it while the button is on. */
const SND = { on: false, ws: null, ctx: null, node: null, retryT: null, rest: null, bytes: 0, peak: 0, gen: 0 };
globalThis.__deskSound = SND; // read by test/e2e-desk-sound.mjs (bytes received, loudest sample)
const ULAW = (() => { const t = new Float32Array(256); for (let i = 0; i < 256; i++) { const u = ~i & 0xff, sign = u & 0x80, exp = (u >> 4) & 7, man = u & 0x0f; let v = ((man << 3) + 0x84) << exp; v -= 0x84; t[i] = (sign ? -v : v) / 32768; } return t; })();
async function soundCtx() {
	// iPhone: sound plays even with the ring/silent switch on silent (Safari 16.4+), like a video would
	try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
	if (!SND.node) {
		const AC = window.AudioContext || window.webkitAudioContext;
		if (!AC) throw new Error('this browser has no Web Audio');
		const ctx = SND.ctx || new AC();
		ctx.resume().catch(() => {}); // inside the tap, before any await: iOS only starts audio from the gesture itself
		let node;
		try {
			if (!ctx.audioWorklet) throw new Error('this browser cannot play streamed sound (no AudioWorklet)');
			await ctx.audioWorklet.addModule('/desktop/audio-worklet.js');
			node = new AudioWorkletNode(ctx, 'desk-sound', { numberOfInputs: 0, outputChannelCount: [2] });
		} catch (e) { ctx.close().catch(() => {}); throw e; } // a failed try leaves no context behind (Safari caps them)
		node.connect(ctx.destination);
		SND.ctx = ctx; SND.node = node; // only once it all worked, so a failed try can be tried again
	}
	if (SND.ctx.state !== 'running') await SND.ctx.resume();
}
function soundStop() { clearTimeout(SND.retryT); SND.gen++; SND.pending = false; const ws = SND.ws; SND.ws = null; SND.rest = null; if (ws) { try { ws.close(); } catch {} } }
async function soundStart() {
	soundStop();
	const gen = ++SND.gen; // a later start (or a stop) makes this one give up: never two sockets
	const d = curRec(); if (!SND.on || !caps(d).audio || !D.rfb || D.hidden) return;
	SND.pending = true; // until a socket is open or this start gives up (paintSound starts one when none is open or coming)
	if (SND.ctx && SND.ctx.state !== 'running') SND.ctx.resume().catch(() => {}); // back from the background, iOS may have interrupted it
	const hi = (localStorage.getItem('desk-quality') || 'auto') === 'high', rate = hi ? 48000 : 24000;
	let t; try { t = await api('POST', `/api/desktop/${d.id}/ticket`); }
	catch (e) { if (gen === SND.gen && SND.on) { note(`Sound: ${e.message}`, 4000); SND.retryT = setTimeout(soundStart, 3000); } else SND.pending = false; return; }
	if (gen !== SND.gen || !SND.on || D.cur !== d.id || D.hidden || !D.rfb) { if (gen === SND.gen) SND.pending = false; return; }
	SND.pending = false;
	const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/desktop/${d.id}/audio?t=${encodeURIComponent(t.ticket)}&q=${hi ? 'hi' : 'lo'}`, ['binary']);
	ws.binaryType = 'arraybuffer'; SND.ws = ws;
	SND.node?.port.postMessage({ rate, reset: true });
	ws.onmessage = (e) => {
		if (SND.ws !== ws) return;
		let b = new Uint8Array(e.data); SND.bytes += b.length;
		let chans;
		if (!hi) { const m = new Float32Array(b.length); for (let i = 0; i < b.length; i++) m[i] = ULAW[b[i]]; chans = [m]; }
		else {
			if (SND.rest) { const j = new Uint8Array(SND.rest.length + b.length); j.set(SND.rest); j.set(b, SND.rest.length); b = j; SND.rest = null; }
			const whole = b.length - (b.length % 4); if (whole < b.length) SND.rest = b.slice(whole);
			const s = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + whole)), L = new Float32Array(s.length / 2), R = new Float32Array(s.length / 2);
			for (let i = 0; i < L.length; i++) { L[i] = s[2 * i] / 32768; R[i] = s[2 * i + 1] / 32768; }
			chans = [L, R];
		}
		for (const v of chans[0]) { const a = Math.abs(v); if (a > SND.peak) SND.peak = a; }
		SND.node?.port.postMessage({ chans }, chans.map((c) => c.buffer));
	};
	ws.onclose = () => { if (SND.ws !== ws) return; SND.ws = null; if (SND.on && D.rfb && !D.hidden) { SND.pending = true; SND.retryT = setTimeout(soundStart, 2000); } };
}
function paintSound() {
	const d = curRec(), b = $('sound');
	b.hidden = !d || !caps(d).audio;
	b.classList.toggle('on', SND.on); b.setAttribute('aria-pressed', String(SND.on));
	b.title = SND.on ? 'Sound on: tap to mute' : 'Sound off: tap to hear this desktop';
	b.querySelector('.snd-x').style.display = SND.on ? 'none' : '';
	// on, but no stream open or coming (its sink was gone a while, PipeWire restarted): start one now that it is back
	if (SND.on && caps(d).audio && SND.node && D.rfb && !D.hidden && !SND.ws && !SND.pending) soundStart();
}
$('sound').addEventListener('click', async () => {
	SND.on = !SND.on; paintSound();
	if (!SND.on) { soundStop(); SND.ctx?.suspend().catch(() => {}); return; }
	try { await soundCtx(); } catch (e) { SND.on = false; paintSound(); note(`No sound: ${e.message}`, 5000); return; }
	soundStart();
});

load(); tick();
