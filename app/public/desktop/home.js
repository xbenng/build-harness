// The Desktop page's home (Ben's pick A, 2026-12-23: "Home page with tabs"; mockups at a design prototype page): every
// desktop that runs, as a card with its picture, name, kind, state and chat, then his computers (remote.js rows). Shown when no desktop is
// open; the All tab comes back to it. ctx: desk.js's UI object (see remote.js); go(session, d) opens that chat with it docked.
import { computers, factsOf, icon, isComputer, kindOf, nameOf, stateOf } from '/desktop/look.js';
import { computerRow, dotEl } from '/desktop/remote.js';

const THUMB_MS = 30_000, HOSTS_MS = 30_000;
export function initHome(ctx) {
	const { h, api, note, sheet, D } = ctx, TOUCH = matchMedia('(pointer: coarse)').matches;
	const H = { hosts: [], off: false, at: 0, asking: null, bad: false, sig: '', thumbs: new Map(), menu: null };
	const el = () => document.querySelector('#screen > .home');

	// the saved computers, for the tabs, this page and the sheets: asked for at most every 30 s
	async function hosts(fresh = false) {
		if (!fresh && Date.now() - H.at < HOSTS_MS) return H.off ? null : H.hosts;
		if (fresh && H.asking) await H.asking.catch(() => {}); // an answer from before a save is not fresh
		H.asking ||= api('GET', '/api/remote').then((j) => { H.off = j.ok === false; H.hosts = j.hosts || []; H.at = Date.now(); H.bad = false; }).finally(() => { H.asking = null; });
		await H.asking;
		return H.off ? null : H.hosts;
	}
	/* ---------- a card's menu ---------- */
	function closeMenu(back = false) { const m = H.menu; if (!m) return; H.menu = null; m.off(); m.el.remove(); if (back) document.querySelector(`.home [data-k="${CSS.escape(m.key)}"]`)?.focus(); } // no repaint here: the tap that closed it must still find what it landed on
	function openMenu(btn, info, items) {
		const again = H.menu?.key === btn.dataset.k; closeMenu(); if (again) return;
		const m = h('div', { class: 'cmenu', role: 'menu' }, h('div', { class: 'cminfo' }, info), items.filter(Boolean).map(([t, fn, cls]) => h('button', { class: cls || null, type: 'button', role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, t)));
		document.body.append(m);
		const r = btn.getBoundingClientRect();
		m.style.left = `${Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth))}px`;
		m.style.top = `${r.bottom + 4 + m.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - 4 - m.offsetHeight) : r.bottom + 4}px`;
		const out = (e) => { if (!m.contains(e.target) && !btn.contains(e.target)) closeMenu(); }, gone = () => closeMenu();
		const key = (e) => {
			const bs = [...m.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
			if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(true); }
			else if (e.key === 'Tab') closeMenu(true);
			else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus(); }
		};
		addEventListener('pointerdown', out, true); addEventListener('keydown', key, true); addEventListener('resize', gone); el()?.addEventListener('scroll', gone, { passive: true });
		const scr = el();
		H.menu = { el: m, key: btn.dataset.k, off() { removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true); removeEventListener('resize', gone); scr?.removeEventListener('scroll', gone); } };
		if (!TOUCH) m.querySelector('button')?.focus();
	}
	function renameSheet(d) {
		const inp = h('input', { type: 'text', value: d.label || '', placeholder: 'What it is for', maxlength: '80' });
		const save = async () => { try { const j = await api('POST', `/api/desktop/${encodeURIComponent(d.id)}/label`, { label: inp.value.trim() }); D.list = j.desktops; close(); ctx.paint(); } catch (e) { note(e.message, 5000); } };
		inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
		const close = sheet(h('h3', null, `Rename ${nameOf(d)}`), inp, h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn pri', type: 'button', onclick: save }, 'Rename')));
		setTimeout(() => { inp.focus(); inp.select(); }, 50);
	}
	const cardMenu = (btn, d) => { const c = d.caps || {}; openMenu(btn, factsOf(d), [['Open', () => ctx.open(d.id)], c.link && ['Open in a chat', () => ctx.openInChat(d)], !TOUCH && ['Pop out', () => ctx.popOut(d)],
		d.kind === 'own' && !d.remote && ['Rename', () => renameSheet(d)], c.stop && [c.stop === 'end' ? 'Stop' : 'Stop watching', () => ctx.stop(d), 'danger']]); };

	/* ---------- the page ---------- */
	// a card's picture, the same element across repaints (no flicker), asked for again every 30 s
	function thumb(d) {
		if (!d.caps?.thumb) return h('div', { class: 'tthumb' }, icon(kindOf(d).icon, 32));
		let t = H.thumbs.get(d.id);
		if (!t || t.created !== d.created) H.thumbs.set(d.id, t = { created: d.created, at: 0, img: h('img', { alt: '', loading: 'lazy' }) });
		if (Date.now() - t.at >= THUMB_MS) { t.at = Date.now(); t.img.src = `/api/desktop/${encodeURIComponent(d.id)}/shot?w=480&_=${t.at}`; }
		return t.img;
	}
	function card(d) {
		const k = kindOf(d), s = stateOf(d), name = nameOf(d), sid = d.session || d.chats?.[0] || null, more = new Set([d.session, ...(d.chats || [])].filter(Boolean)).size - 1;
		const dots = h('button', { class: 'ib cmore', type: 'button', 'data-k': `c:${d.id}:more`, 'aria-label': `More for ${name}`, 'aria-haspopup': 'menu', title: 'More', onclick: () => cardMenu(dots, d) }, icon('more'));
		return h('div', { class: 'card', 'data-id': d.id, title: factsOf(d), oncontextmenu: (e) => { e.preventDefault(); cardMenu(dots, d); }, onclick: (e) => { if (!e.target.closest('button, a')) ctx.open(d.id); } },
			h('button', { class: 'cpic', type: 'button', 'data-k': `c:${d.id}`, 'aria-label': `Open ${name}`, onclick: () => ctx.open(d.id) }, thumb(d)),
			h('div', { class: 'cl' },
				h('div', { class: 'c1' }, h('b', null, name), h('span', { class: `kind ${k.cls}`, title: k.word }, icon(k.icon, 14), h('span', { class: 'kw' }, k.word)), dots),
				h('div', { class: `cst ${s.dot}` }, dotEl(h, s.dot), h('span', { class: 'stx' }, s.text)),
				sid ? h('button', { class: 'cchat', type: 'button', 'data-k': `c:${d.id}:chat`, title: 'Open this chat', onclick: () => ctx.go(sid, d) }, icon('chat', 14), h('span', null, ctx.title(sid)), more > 0 ? ` +${more}` : null)
					: h('div', { class: 'cst' }, h('span', { class: 'stx' }, d.kind === 'attach' ? 'Another program\'s display' : d.by === 'tool' ? 'Started by Claude' : 'Started by you, no chat'))));
	}
	const sect = (title, n, btn) => h('div', { class: 'hsec' }, h('h2', null, title), n ? h('span', { class: 'dcount', title: n[1] || null }, n[0]) : null, h('span', { class: 'grow' }), btn);
	function build() {
		const run = D.list.filter((d) => !isComputer(d)), comps = computers(D.list, H.hosts), full = D.running >= D.max, T = D.tunnel;
		return [
			sect('Running', D.ok ? [`${D.running} of ${D.max}`, 'Build\'s own desktops running, of the most that may run at once (the DESKTOP_MAX setting)'] : null,
				D.ok ? h('button', { class: 'btn pri', type: 'button', 'data-k': 'new', onclick: () => ctx.add('desk') }, icon('plus', 16), 'New desktop') : null),
			run.length ? h('div', { class: 'cards' }, run.map(card)) : h('p', { class: 'hempty' }, D.ok ? 'No desktop is running. Claude starts one when it needs to click through something, and you can start one yourself.' : 'TigerVNC is not installed on this machine, so it cannot run desktops.'),
			full && D.ok ? h('p', { class: 'hempty dfull' }, `All ${D.max} desktops are in use: stop one to start another.`) : null,
			H.off && !T.ok && !comps.length ? null : [sect('Computers', comps.length ? [String(comps.length)] : null, H.off && !T.ok ? null : h('button', { class: 'btn', type: 'button', 'data-k': 'add', onclick: () => ctx.add(H.off ? 'tunnel' : 'remote') }, icon('plus', 16), 'Add')),
				comps.length ? h('div', { class: 'comps' }, comps.map((c) => computerRow(ctx, c))) : h('p', { class: 'hempty' }, H.bad ? 'The saved computers could not be read. Trying again.' : !H.at ? 'Loading…' : 'Save a Windows PC, a Mac or a Linux machine once, then open it here with one tap.')],
			T.ok && T.error ? h('p', { class: 'hempty' }, `The tunnel's machine list could not be read: ${T.error}.`) : null,
			T.ok && !T.shown ? h('p', { class: 'hempty' }, 'Tunnel machines are hidden. ', h('button', { class: 'btn', type: 'button', onclick: ctx.settings }, 'Show them…')) : null,
			D.displays.length ? h('details', { class: 'fold' }, h('summary', { 'data-k': 'others' }, `${D.displays.length} other ${D.displays.length === 1 ? 'display' : 'displays'} on this machine`), h('p', { class: 'hint mt-1' }, 'Started by another program, for example a test browser. Watching one does not change it.'),
				h('div', { class: 'row' }, D.displays.map((x) => h('button', { class: 'btn', type: 'button', title: x.server, 'data-k': `o:${x.id}`, onclick: () => ctx.attach(x.id) }, `${x.display} ${x.server.split(' ')[0].split('/').pop()}`)))) : null
		];
	}
	/* called on every poll while no desktop is open: rebuilt only when something it shows changed, never under an open menu, and with the
	   scroll place, the fold and the keyboard focus kept, so nothing is yanked from under a tap */
	function paint() {
		if (D.cur || H.menu) return;
		let box = el();
		if (!box) { box = h('div', { class: 'empty home' }); H.sig = ''; document.getElementById('screen').append(box); }
		const sig = JSON.stringify([D.list.map((d) => [d.id, nameOf(d), kindOf(d).word, stateOf(d), d.chats, d.session, ctx.title(d.session || d.chats?.[0]), d.tunnel?.isNew, d.tunnel?.addr, d.created, d.width, d.height]), H.hosts, H.off, H.bad, !H.at, D.displays.map((x) => x.id), D.ok, D.running, D.max, D.tunnel]);
		if (sig !== H.sig) {
			H.sig = sig;
			const top = box.scrollTop, open = box.querySelector('details')?.open, k = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
			box.replaceChildren(...build().flat(Infinity).filter(Boolean));
			if (open) { const f = box.querySelector('details'); if (f) f.open = true; }
			box.scrollTop = top; if (k) box.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
			for (const id of H.thumbs.keys()) if (!D.list.some((d) => d.id === id)) H.thumbs.delete(id);
		} else for (const d of D.list) if (H.thumbs.has(d.id)) thumb(d);
	}
	// the saved computers, kept fresh while the page is in use (called from desk.js paint(), which this draws again)
	const keep = () => { if (Date.now() - H.at >= HOSTS_MS && !H.asking) hosts().then(ctx.paint, () => { H.at = Date.now(); H.bad = !H.hosts.length; ctx.paint(); }); }; // could not be read: the next try in 30 s
	return { paint, hosts, keep, computers: () => computers(D.list, H.hosts), off: () => H.off, close: () => { closeMenu(); el()?.remove(); }, refresh: () => hosts(true).then(ctx.paint, () => {}) };
}
