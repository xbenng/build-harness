/* Terminal page (Ben, 2026-11-18: "add a terminal tunnel to build"). A shell on this machine: tmux sessions on build's own tmux
   server (lib/term.mjs), drawn with xterm.js. Output arrives on an event stream, keys and resizes are posted back.
   It is its own page so that its keys never meet build's shortcuts: the app frames it at #/term (?embed=1), and it also
   works on its own at /terminal/. Params: t=<terminal> to attach to, new=1 (+ session=<chat id> for that chat's folder
   and account) to start a fresh one. */
'use strict';
const Q = new URLSearchParams(location.search);
const EMBED = Q.get('embed') === '1';
if (EMBED) document.documentElement.classList.add('embed');
const $ = (id) => document.getElementById(id);
const toParent = (m) => { if (EMBED && parent !== window) parent.postMessage({ t: 'term', ...m }, location.origin); };

const T = { list: [], cur: null, cid: null, es: null, queue: '', sending: false, gen: 0, mods: { ctrl: false, alt: false }, lastSize: '', away: false, retry: 0 };

const FONT = '"Geist Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace';
// font size: A− / A+ in the header (Ben, 2026-11-25), kept per browser in localStorage `term-font`; unset = the default for the device
const FONT_DEF = matchMedia('(pointer: coarse)').matches ? 12.5 : 13.5, FONT_MIN = 8, FONT_MAX = 28;
function savedFont() { let n = NaN; try { n = Number(localStorage.getItem('term-font')); } catch {} return n >= FONT_MIN && n <= FONT_MAX ? n : FONT_DEF; }
const nativeOpen = (url, name, features) => { try { if (parent !== window && /^(mac|windows)$/.test(parent.buildNative?.platform || '')) { parent.postMessage({ t: 'frame-open', url: String(url), name, features }, location.origin); return true; } } catch {} return window.open(url, name, features); }; // in the Mac/Windows apps a frame may not open windows itself: build's page opens them (js/frame-open.js)
const term = new Terminal({
	fontFamily: FONT, fontSize: savedFont(),
	cursorBlink: true, scrollback: 2000, allowProposedApi: true, macOptionIsMeta: true, macOptionClickForcesSelection: true,
	theme: { background: '#1a1917', foreground: '#ebe8e3', cursor: '#8286ff', cursorAccent: '#1a1917', selectionBackground: '#3a3b6e',
		black: '#141311', red: '#f06a6a', green: '#8fcf8e', yellow: '#f2c94c', blue: '#8fb8f2', magenta: '#c4a7f5', cyan: '#7fd0cf', white: '#ebe8e3',
		brightBlack: '#7d776d', brightRed: '#ff8f8f', brightGreen: '#b3e6a5', brightYellow: '#ffe08a', brightBlue: '#b0cdfa', brightMagenta: '#dcc6ff', brightCyan: '#a6e6e4', brightWhite: '#ffffff' },
	linkHandler: { activate: (e, uri) => { if (/^https?:\/\//.test(uri)) nativeOpen(uri, '_blank', 'noopener'); } }
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open($('screen'));
// xterm measures the cell with whatever font is there when it opens: once the web fonts are in, measure again
Promise.all([document.fonts.load('13px "Geist Mono"'), document.fonts.load('13px "Symbols Nerd Font"', '\ue0b0')]).catch(() => {}).then(() => { term.options.fontFamily = FONT + ' '; resized(); });

function note(text, ms = 0) { const n = $('note'); n.textContent = text; n.hidden = !text; clearTimeout(note.t); if (ms) note.t = setTimeout(() => { n.hidden = true; }, ms); }
async function api(method, url, body) {
	const r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
	return j;
}

/* ---------- tabs ---------- */
const home = (p) => String(p || '').replace(/^\/home\/[^/]+/, '~');
const SHELLS = /^(-?zsh|-?bash|-?sh|-?fish|tmux)$/;
function label(t) {
	const dir = home(t.cwd).split('/').filter(Boolean).pop() || '~';
	return (t.label || dir) + (t.cmd && !SHELLS.test(t.cmd) ? ` · ${t.cmd}` : '');
}
function paintTabs() {
	const box = $('tabs');
	box.replaceChildren(...T.list.map((t) => {
		const b = document.createElement('button');
		b.className = 'tab' + (t.name === T.cur ? ' on' : ''); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t.name === T.cur));
		b.textContent = label(t); b.title = `${t.machine ? t.label : home(t.cwd)}${t.account ? ` · ${t.account}` : ''} · ${t.name}`;
		b.onclick = () => { if (t.name !== T.cur) attach(t.name); else term.focus(); };
		return b;
	}));
	$('kill').disabled = !T.cur;
	box.querySelector('.tab.on')?.scrollIntoView({ inline: 'nearest' });
}
async function refresh() { try { T.list = (await api('GET', '/api/term')).terms; paintTabs(); } catch {} }
setInterval(() => { if (!document.hidden && !T.away) refresh(); }, 5000); // T.away: the app has hidden its frame (display:none does not set document.hidden)

/* ---------- attach / stream ---------- */
function size() { try { fit.fit(); } catch {} return { cols: term.cols, rows: term.rows }; }
function attach(name, keepQueue = false) {
	const gen = ++T.gen;
	T.es?.close(); T.es = null; T.cid = null; T.cur = name; T.lastSize = '';
	if (!keepQueue) T.queue = '';
	try { localStorage.setItem('term-last', name); } catch {}
	if (!EMBED) history.replaceState(null, '', `?t=${encodeURIComponent(name)}`);
	toParent({ a: 'name', name });
	paintTabs(); term.reset();
	const { cols, rows } = size();
	const es = new EventSource(`/api/term/${name}/stream?cols=${cols}&rows=${rows}`);
	T.es = es; let ended = false;
	es.onmessage = (m) => {
		if (gen !== T.gen) return;
		const ev = JSON.parse(m.data);
		if (ev.t === 'hello') { T.cid = ev.cid; T.retry = 0; note(''); T.lastSize = `${cols}x${rows}`; resized(); flush(); term.focus(); }
		else if (ev.t === 'o') { const s = atob(ev.d), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); term.write(u); }
		else if (ev.t === 'exit') { ended = true; es.close(); onEnded(name); }
	};
	es.onerror = () => {
		if (gen !== T.gen || ended) return;
		es.close(); T.cid = null; note('Reconnecting…');
		const wait = Math.min(15000, 1500 * 2 ** T.retry++); // a server that is down or refusing (locked) is asked less and less often
		setTimeout(async () => { if (gen !== T.gen) return; await refresh(); if (T.list.some((t) => t.name === name)) attach(name, true); else onEnded(name); }, wait);
	};
}
async function onEnded(name) {
	await refresh();
	if (T.cur !== name) return;
	if (T.list.some((t) => t.name === name)) return attach(name); // only our client went (e.g. detached elsewhere): back in
	note('That shell has ended.', 2500);
	const next = T.list[T.list.length - 1];
	if (next) attach(next.name); else empty();
}
function empty() {
	T.cur = null; T.es?.close(); T.es = null; paintTabs(); term.reset();
	const box = document.createElement('div'); box.className = 'empty';
	box.innerHTML = 'No terminals are open.<br>';
	const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Start a shell in your home folder'; b.onclick = () => { box.remove(); create({}); };
	box.append(b); $('screen').append(box);
	machines().then((l) => { if (!l.length || !box.isConnected) return; b.remove(); const at = document.createElement('div'); at.className = 'at'; at.append(...choices(l, () => box.remove())); box.append('Start one on', at); }); // paired machines: pick where
}
async function create(opts) {
	document.querySelector('.empty')?.remove();
	try { const { cols, rows } = size(); const r = await api('POST', '/api/term', { ...opts, cols, rows }); T.list = r.terms; attach(r.name); }
	catch (e) { note(`Could not start a terminal: ${e.message}`, 5000); }
}

/* ---------- input ---------- */
function send(d) { T.queue += d; flush(); }
async function flush() {
	if (T.sending || !T.queue || !T.cid) return;
	T.sending = true; const d = T.queue, gen = T.gen, to = T.cur; T.queue = ''; let later = false;
	try { await api('POST', `/api/term/${to}/input`, { cid: T.cid, d }); }
	catch (e) {
		if (T.cur === to) T.queue = d + T.queue; // same terminal (even across a hide/re-attach): the keys still go, in order
		if (gen === T.gen) { if (e.status === 409) attach(to, true); else { later = true; note(`Not sent: ${e.message}`, 3000); } }
	}
	finally { T.sending = false; if (T.queue) later ? setTimeout(flush, 1500) : flush(); } // also keys typed for a newer attach while this one was in flight
}
function mod(k, on) { T.mods[k] = on; document.querySelector(`#keys [data-k="${k}"]`)?.classList.toggle('on', on); }
term.onData((d) => {
	if (T.mods.ctrl && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c < 96) d = String.fromCharCode(c - 64); else if (d === ' ') d = '\0'; mod('ctrl', false); }
	if (T.mods.alt) { d = '\x1b' + d; mod('alt', false); }
	send(d);
});
term.onBinary((d) => send(d));
// ⌃` leaves the terminal (back to the chat), ⌃⇧` opens a new tab in this tab's folder (as the + button; Ben, 2026-11-25);
// everything else is the shell's, ⌃B (tmux) included. Both are swallowed on keyup/keypress too, so the shell never sees them.
term.attachCustomKeyEventHandler((e) => {
	if (!(e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'Backquote')) return true;
	if (e.type === 'keydown') { e.preventDefault(); if (e.shiftKey) { if (!e.repeat) newTab(); } else toParent({ a: 'close' }); }
	return false;
});
// copy what is selected (with tmux's mouse mode on, select with ⌥/Shift held)
term.onSelectionChange(() => { const s = term.getSelection(); if (s && navigator.clipboard && matchMedia('(pointer: fine)').matches) navigator.clipboard.writeText(s).catch(() => {}); });

/* ---------- size ---------- */
let rzTimer = 0;
function resized() {
	clearTimeout(rzTimer);
	rzTimer = setTimeout(() => {
		const { cols, rows } = size(), key = `${cols}x${rows}`;
		if (!T.cid || key === T.lastSize) return;
		T.lastSize = key; api('POST', `/api/term/${T.cur}/resize`, { cid: T.cid, cols, rows }).catch(() => {});
	}, 80);
}
new ResizeObserver(resized).observe($('screen'));
visualViewport?.addEventListener('resize', resized);

/* ---------- touch: drag to scroll (as the mouse wheel: tmux scrolls its history), extra keys ---------- */
(() => {
	let y0 = null, acc = 0;
	const el = $('screen');
	el.addEventListener('touchstart', (e) => { if (e.touches.length === 1) { y0 = e.touches[0].clientY; acc = 0; } }, { passive: true });
	el.addEventListener('touchmove', (e) => {
		if (y0 == null || e.touches.length !== 1) return;
		const y = e.touches[0].clientY; acc += y0 - y; y0 = y;
		const target = el.querySelector('.xterm-screen') || el;
		const r = target.getBoundingClientRect();
		while (Math.abs(acc) >= 18) {
			const dy = acc > 0 ? 18 : -18; acc -= dy;
			target.dispatchEvent(new WheelEvent('wheel', { deltaY: dy * 3, deltaMode: 0, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
		}
		e.preventDefault();
	}, { passive: false });
	el.addEventListener('touchend', () => { y0 = null; });
})();
const KEYS = { esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', '^c': '\x03', pgup: '\x1b[5~', pgdn: '\x1b[6~' };
for (const b of document.querySelectorAll('#keys button')) {
	b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the focus (and the phone's keyboard) on the terminal
	b.addEventListener('click', () => {
		const k = b.dataset.k;
		if (k === 'ctrl' || k === 'alt') return mod(k, !T.mods[k]);
		if (k === 'kbd') { const ta = document.querySelector('.xterm-helper-textarea'); if (document.activeElement === ta) ta.blur(); else term.focus(); return; }
		let d = KEYS[k] ?? k;
		if (T.mods.alt) { d = '\x1b' + d; mod('alt', false); }
		if (T.mods.ctrl && d.length === 1) { const c = d.toUpperCase().charCodeAt(0); if (c >= 64 && c < 96) d = String.fromCharCode(c - 64); mod('ctrl', false); }
		send(d);
	});
}

/* ---------- header buttons, messages from the app ---------- */
// another one like this tab: its folder here, or a shell on the same paired machine (⌃⇧`)
function newTab() { const t = T.list.find((x) => x.name === T.cur); return create(t?.machine ? { machine: t.machine } : { cwd: t?.cwd }); }
/* + with paired machines: a menu of where the new terminal opens (this computer, each machine; offline ones say why not).
   Without any, + opens one here at once. */
async function machines() { try { return (await api('GET', '/api/machines')).machines || []; } catch { return []; } }
const whyNot = (m) => (!m.online ? 'offline' : '');
function choices(list, done) {
	const row = (name, small, run) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = name; if (small) { const s = document.createElement('small'); s.textContent = small; b.append(s); } if (run) b.onclick = () => { done(); run(); }; else b.disabled = true; return b; };
	const t = T.list.find((x) => x.name === T.cur);
	return [row('This computer', 'where build runs', () => create({ cwd: t && !t.machine ? t.cwd : undefined })), ...list.map((m) => { const no = whyNot(m); return row(m.name, no, no ? null : () => create({ machine: m.id })); })];
}
let closeMenu = null;
async function pickPlace() {
	if (closeMenu) return closeMenu();
	const list = await machines(); if (!list.length) return newTab();
	if (closeMenu) return;
	const box = document.createElement('div'), add = $('add'); box.id = 'places'; box.setAttribute('role', 'menu'); box.setAttribute('aria-label', 'Open a terminal on');
	const out = (e) => { if (!box.contains(e.target) && !add.contains(e.target)) closeMenu(); };
	const keys = (e) => {
		if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); return add.focus(); }
		const on = [...box.querySelectorAll('button:not(:disabled)')], i = on.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (d) { e.preventDefault(); on[(i + d + on.length) % on.length].focus(); }
	};
	const shut = () => closeMenu?.(); // a click in the app around this frame
	closeMenu = () => { closeMenu = null; box.remove(); add.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', out, true); removeEventListener('blur', shut); };
	box.append(...choices(list, () => closeMenu())); box.addEventListener('keydown', keys);
	document.addEventListener('pointerdown', out, true); addEventListener('blur', shut);
	document.body.append(box); add.setAttribute('aria-expanded', 'true'); box.querySelector('button').focus();
}
$('add').onclick = () => pickPlace();
function setFont(n, save) {
	n = Math.min(FONT_MAX, Math.max(FONT_MIN, n));
	term.options.fontSize = n;
	if (save) try { localStorage.setItem('term-font', String(n)); } catch {}
	$('font-down').disabled = n <= FONT_MIN; $('font-up').disabled = n >= FONT_MAX;
	$('font-down').title = `Smaller text (${n} px)`; $('font-up').title = `Larger text (${n} px)`;
	resized(); // fewer or more cells fit: tell tmux the new size
}
for (const [id, d] of [['font-down', -1], ['font-up', 1]]) {
	$(id).addEventListener('pointerdown', (e) => e.preventDefault()); // keep the focus (and a phone's keyboard) on the terminal
	$(id).onclick = () => { const n = term.options.fontSize; setFont(d > 0 ? Math.floor(n) + 1 : Math.ceil(n) - 1, true); term.focus(); }; // whole px steps (13.5 → 14 / 13)
}
setFont(term.options.fontSize);
$('kill').onclick = async () => {
	const t = T.list.find((x) => x.name === T.cur); if (!t) return;
	if (!confirm(`Close the terminal ${t.machine ? `on ${t.label}` : `in ${home(t.cwd)}`}? Whatever runs in it is ended.`)) return;
	try { T.es?.close(); T.gen++; const r = await api('DELETE', `/api/term/${t.name}`); T.list = r.terms; const next = T.list[T.list.length - 1]; if (next) attach(next.name); else empty(); }
	catch (e) { note(e.message, 3000); await refresh(); const still = T.list.find((x) => x.name === t.name) || T.list[T.list.length - 1]; if (still) attach(still.name); else empty(); }
};
$('close').onclick = () => toParent({ a: 'close' });
$('menu').onclick = () => toParent({ a: 'menu' });
addEventListener('message', (e) => {
	if (e.origin !== location.origin || e.source !== parent || e.data?.t !== 'term') return;
	if (e.data.a === 'focus') term.focus();
	// leaving #/term detaches (no stream, no polling, tmux sizes to other clients); coming back re-attaches with the screen
	if (e.data.a === 'hide' && !T.away) { T.away = true; T.gen++; T.es?.close(); T.es = null; T.cid = null; }
	if (e.data.a === 'show' && T.away) { T.away = false; if (T.cur) attach(T.cur, true); refresh(); }
	if (e.data.a === 'tab') { newTab(); }
	if (e.data.a === 'new') { T.away = false; create(e.data.tunnel ? { tunnel: String(e.data.tunnel) } : e.data.desktop ? { desktop: String(e.data.desktop) } : e.data.session ? { session: e.data.session } : {}); } // tunnel: a tunnel machine's shell; desktop: a shell pointed at one of build's desktops (desktop page's Shell button)
});
addEventListener('focus', () => term.focus());
document.addEventListener('visibilitychange', () => { if (!document.hidden && !T.away && T.cur && !T.es) attach(T.cur, true); });

/* ---------- start ---------- */
(async () => {
	await refresh();
	let want = Q.get('t'); try { want ||= localStorage.getItem('term-last'); } catch {}
	if (Q.get('new') === '1') return create(Q.get('tunnel') ? { tunnel: Q.get('tunnel') } : Q.get('desktop') ? { desktop: Q.get('desktop') } : Q.get('session') ? { session: Q.get('session') } : {});
	const hit = T.list.find((t) => t.name === want) || T.list[T.list.length - 1];
	if (hit) attach(hit.name); else if (EMBED && !(await machines()).length) create({}); else empty(); // with paired machines: pick where first
})();
