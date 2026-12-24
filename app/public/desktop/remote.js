// Remote computers (Ben, 2026-12-02: "can we think about managing rdp creds and vnc creds from the build ui", then "yes build this";
// one row and one main button each since 2026-12-23). Saved RDP/VNC hosts (routes/remote.mjs → lib/remoteconnect.mjs): add, edit, set a
// password (write-only: it goes to the server in one request and is never shown again, here or to Claude), test the login, connect (a
// desktop running the client full screen, opened here), remove. The same rows are the home page's Computers (home.js), where a machine
// that is also on the tunnel is one row. ctx = desk.js's UI object: { h, api, sheet, note, open, load, hosts(), changed(), list(),
// openInChat(d), add(seg) }; shot-view.js's caller passes the same one.
import { computers, icon, joinUser, splitUser } from '/desktop/look.js';
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const SAFE = 'Passwords are never shown again, not even to Claude.';

export const dotEl = (h, k) => h('span', { class: `sdot ${k}`, 'aria-hidden': 'true' });
// who a machine is (OS, user, address, joined): in its sheet and as the row's tooltip; machines join the tunnel with no approval
export const tWho = (t) => [t.osVersion || t.os, t.user && `user ${t.user}`, t.hostname && t.hostname, t.addr && `from ${t.addr}`, t.joined && `joined ${new Date(t.joined).toLocaleString()}`, t.ephemeral ? 'temporary tunnel' : 'installed'].filter(Boolean).join(' · ');
export const newBadge = (h, d) => (d?.tunnel?.isNew ? h('span', { class: 'tb new', title: `Joined in the last 24 h${d.tunnel.addr ? ` from ${d.tunnel.addr}` : ''}: machines join with no approval, so check it is the one you mean` }, 'new', d.tunnel.addr ? h('span', { class: 'ta' }, ` · ${d.tunnel.addr}`) : null) : null);

export const GO = { show: 'Show', connect: 'Connect', password: 'Set password', open: 'Open' };
// a computer's main button, and its tab (desk.js); b: the button, off while a connect runs (up to 30 s)
export async function goComputer(ctx, c, b = null) {
	const x = c.host;
	// Show asks the server too: it answers the open session, or starts its client again when that has ended (a dead screen otherwise).
	// With a login it would refuse to use, the session that is there is simply shown
	if (c.go === 'show' && !['ok', 'saved', 'failed'].includes(x.login)) { ctx.closeSheet(); return ctx.open(c.session.id); }
	if (c.go === 'password') return editSheet(ctx, x, { pw: true });
	if (!x) { ctx.closeSheet(); return ctx.open(c.desk.id); }
	if (b) b.disabled = true;
	try { await connect(ctx, x, { rdp: c.go === 'show' }); } finally { if (b) b.disabled = false; }
}
export function computerRow(ctx, c) {
	const { h } = ctx, x = c.host;
	const tip = [x ? [x.address + (x.port ? `:${x.port}` : ''), joinUser(x), x.via ? `via ${x.via}` : null].filter(Boolean).join(' · ') : null, x?.status?.msg ? `${x.status.msg}${x.status.at ? ` (${when(x.status.at)})` : ''}` : null, c.desk?.tunnel ? tWho(c.desk.tunnel) : null].filter(Boolean).join('\n');
	return h('div', { class: 'comp', 'data-k': c.key, title: tip || null },
		h('span', { class: `cic k-${c.icon}` }, icon(c.icon, 20)),
		h('div', { class: 'cmain' }, h('div', { class: 'cname' }, h('b', null, c.name), newBadge(h, c.desk)),
			h('div', { class: `cst ${c.state.dot}` }, dotEl(h, c.state.dot), h('span', { class: 'stx' }, c.state.text), h('span', { class: 'chow' }, ` · ${c.how}`)),
			x?.loose ? h('div', { class: 'cst bad' }, 'Other users can read its login file') : null),
		h('button', { class: 'btn cgo', type: 'button', 'data-k': `${c.key}:go`, onclick: (e) => goComputer(ctx, c, e.currentTarget) }, GO[c.go]),
		h('button', { class: 'ib cmore', type: 'button', 'data-k': `${c.key}:more`, 'aria-label': `Edit ${c.name}`, title: x ? 'Edit, test or remove' : 'About this machine', onclick: () => (x ? editSheet(ctx, x, { pw: c.go === 'password' }) : infoSheet(ctx, c)) }, icon('more')));
}

export async function remoteSheet(ctx, focus = null) {
	const { h, sheet, note } = ctx;
	let hosts;
	try { hosts = await ctx.hosts(true); } catch (e) { note(e.message, 5000); return; }
	if (!hosts) { note('Remote connections are turned off on this server', 4000); return; }
	if (focus) { const f = hosts.find((x) => x.name === focus); if (f) return editSheet(ctx, f, { pw: true }); }
	const rows = computers(ctx.list(), hosts);
	const shut = sheet(h('h3', null, 'Remote computers'),
		rows.length ? h('div', { class: 'comps' }, rows.map((c) => computerRow(ctx, c))) : h('p', { class: 'hint mt-0' }, 'Save a Windows PC (RDP), a Mac or a Linux machine (VNC) once, then open it here with one tap. Claude can open it too, with its remote_connect tool.'),
		h('p', { class: 'hint' }, SAFE),
		h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => ctx.add('remote') }, icon('plus', 16), 'Add a computer')));
	shut.list = true; // connect() draws it again after a failure
}

function infoSheet(ctx, c) {
	const { h, sheet } = ctx, d = c.desk;
	const close = sheet(h('h3', null, c.name), h('p', { class: 'hint mt-0' }, d.tunnel ? tWho(d.tunnel) : `Paired with build${d.machine?.hint ? `. ${d.machine.hint}` : ''}`),
		h('p', { class: 'hint' }, 'Its own screen: no login needed.'),
		h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => { close(); ctx.openInChat(d); } }, 'Open in a chat'), h('button', { class: 'btn pri', type: 'button', onclick: () => { close(); ctx.open(d.id); } }, 'Open')));
}

/* also the RDP button on a Windows machine's screenshots (shot-view.js). A connect can take 30 s: when Ben has opened another sheet or
   another desktop meanwhile, its answer is only a note, and nothing he is doing is closed or replaced. rdp: past the tunnel's own screen */
export async function connect(ctx, x, { rdp = false } = {}) {
	const at = ctx.sheetNow(), cur = ctx.D.cur, here = () => ctx.sheetNow() === at && ctx.D.cur === cur, form = (...a) => { if (here()) editSheet(ctx, ...a); };
	ctx.note(`Connecting to ${x.name}…`, 0);
	try {
		// an RDP session takes this view's size in device pixels (sharp on a Retina screen), at most 2560x1600 keeping its shape
		const el = document.getElementById('screen'), w = (el?.clientWidth || innerWidth) * (devicePixelRatio || 1), hh = (el?.clientHeight || innerHeight) * (devicePixelRatio || 1), k = Math.min(1, 2560 / w, 1600 / hh);
		const r = await ctx.api('POST', `/api/remote/${x.name}/connect`, { width: Math.round(w * k / 2) * 2, height: Math.round(hh * k / 2) * 2, ...(rdp ? { rdp: true } : {}) }, 60_000);
		if (r.kind === 'tunnel') { ctx.note(''); if (here()) { at?.(); ctx.open(r.desktop.id); } return; }
		if (r.kind === 'need-login') { ctx.note('Enter the password first', 3000); return form(r.host, { pw: true }); }
		if (r.kind === 'need-user') { ctx.note('Add the user name first', 3000); return form(r.host); }
		if (r.kind === 'refused') { ctx.note(`${x.name}: the login was refused${r.msg ? ` (${r.msg})` : ''}. Enter the right password.`, 6000); ctx.changed(); return form(r.host, { pw: true }); }
		if (r.kind === 'failed' || r.kind === 'unavailable') { ctx.note(`${x.name}: ${r.msg}`, 7000); if (at?.list && here()) remoteSheet(ctx); ctx.changed(); return; }
		const go = here();
		ctx.note(r.already && go ? '' : `${r.already || r.state === 'connected' ? `Connected to ${x.name}` : `${x.name} is starting…`}${go ? '' : ': it is under Running'}`, 3000);
		if (go) at?.();
		await ctx.load(); if (go) ctx.open(r.desktop.id);
	} catch (e) { ctx.note(e.message, 6000); }
}

/* The computer's form, for Add (add.js, x = null) and Edit: { els, focus(), save() }. save() answers the saved host, or null after
   saying why not; an untouched form of a saved host is not sent again. */
export function hostForm(ctx, x) {
	const { h, api, note } = ctx;
	const text = (value, placeholder, more = {}) => h('input', { type: 'text', value: value || '', placeholder, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', ...more });
	let proto = x?.protocol || 'rdp', host = x, account = null;
	const name = text('', 'office-pc', { maxlength: '63' }), addr = text(x?.address, 'host.domain or IP address'), user = text(joinUser(x), 'domain\\user', { autocomplete: 'username' });
	const port = h('input', { type: 'number', value: x?.port || '', placeholder: 'default', min: '1', max: '65535', inputmode: 'numeric' }), via = text(x?.via, 'machine name (optional)');
	// a login-shaped field, so iPhone Safari offers saved passwords (Face ID); never filled in, never read back
	const pass = h('input', { type: 'password', value: '', placeholder: x?.login === 'refused' ? 'The saved one was refused: enter the right one' : x && x.login !== 'missing' ? 'Leave empty to keep the saved one' : 'Password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false' });
	const chips = [['rdp', 'Windows (RDP)'], ['vnc', 'Mac or Linux (VNC)']].map(([v, t]) => h('button', { class: 'chip', type: 'button', 'data-v': v, onclick: () => {
		if (v === 'vnc' && user.value.includes('\\')) { account = user.value; user.value = splitUser(account, 'rdp').user; } // VNC has no domains; back on RDP it returns
		else if (v === 'rdp' && account && user.value === splitUser(account, 'rdp').user) user.value = account;
		proto = v; sync();
	} }, t));
	const sync = () => { for (const c of chips) { const on = c.dataset.v === proto; c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); } user.placeholder = proto === 'rdp' ? 'domain\\user or user' : 'user name (a Mac asks for one)'; };
	const read = () => ({ name: (x ? x.name : name.value).trim().toLowerCase(), protocol: proto, address: addr.value.trim(), port: port.value ? Number(port.value) : null, ...splitUser(user.value, proto), via: via.value.trim() });
	let was = x ? JSON.stringify(read()) : null; // what the server has, as far as this form knows (null: not known, so save)
	const f = (label, el, cls = '') => h('label', { class: `f ${cls}` }, label, el);
	const els = [h('div', { class: 'chips', role: 'group', 'aria-label': 'Kind of computer' }, chips),
		h('div', { class: 'fgrid' }, x ? null : f('Name (what you and Claude call it)', name, 'wide'), f('Address', addr), f('User', user), f('Password', pass, 'wide')),
		h('details', { class: 'fold' }, h('summary', null, 'Port, tunnel and other options'), h('div', { class: 'fgrid' }, f('Port', port), f('Through a tunnel machine', via)),
			x ? h('p', { class: 'hint' }, x.vault ? `Login: ${x.vault} in the vault.` : `Login file: ${x.cred} (a plain file any chat can read: ask Claude to move it into the vault with remote_login_to_vault).`) : null)];
	sync();
	const save = async () => {
		const b = read();
		const now = JSON.stringify(b);
		if (host && !pass.value && now === was) return host;
		// a new computer never takes over a saved one: that would send its saved password to the address typed here
		// (also when the name is changed after a first save here); a list that cannot be read stops the save too
		let all = []; if (!x && b.name !== host?.name) { try { all = (await ctx.hosts(true)) || []; } catch (e) { note(e.message, 6000); return null; } }
		if (all.some((y) => y.name === b.name)) { note(`${b.name} is already saved. Change it from its ⋯ under Computers, or use another name.`, 6000); name.focus(); return null; }
		if (pass.value) b.password = pass.value;
		was = null; // a save that fails half way (the host, not its password) leaves it unknown
		try { const r = await api('POST', '/api/remote', b); pass.value = ''; host = r.host; was = now; ctx.changed(); return host; }
		catch (e) { note(e.message, 6000); return null; }
	};
	return { els, save, hasPass: () => Boolean(pass.value), focus: (pw) => (pw ? pass : x ? addr : name).focus() };
}

function editSheet(ctx, x, { pw = false } = {}) {
	const { h, api, sheet, note } = ctx, form = hostForm(ctx, x);
	const busy = (b, on) => { for (const y of [test, go]) y.disabled = on; b.classList.toggle('busy', on); };
	// Test saves first, so it is also how to save without connecting
	const test = h('button', { class: 'btn', type: 'button', title: 'Saves, then checks the login without opening the computer', onclick: async () => {
		if (x.login === 'missing' && x.protocol === 'rdp' && !form.hasPass()) { note('Enter the password first', 3000); form.focus(true); return; }
		busy(test, true);
		const s = await form.save(); if (!s) { busy(test, false); return; }
		try { const r = await api('POST', `/api/remote/${s.name}/test`, undefined, 60_000); note(`${s.name}: ${r.state === 'ok' ? '✓ ' : ''}${r.msg}`, 6000); }
		catch (e) { note(e.message, 6000); }
		const fresh = ((await ctx.hosts(true).catch(() => null)) || []).find((y) => y.name === s.name); ctx.paint();
		if (test.isConnected) editSheet(ctx, fresh || s, { pw: fresh?.login === 'refused' }); // not over a sheet opened meanwhile
	} }, 'Save and test');
	const go = h('button', { class: 'btn pri', type: 'button', onclick: async () => { busy(go, true); const s = await form.save(); if (s) await connect(ctx, s); busy(go, false); } }, x.tunnel ? 'Save and open' : 'Save and connect');
	const t = x.tunnel && ctx.list().find((d) => d.id === x.tunnel)?.tunnel;
	sheet(h('h3', null, x.name),
		t ? h('p', { class: 'hint mt-0' }, `On the tunnel too: ${tWho(t)}`) : null,
		x.status?.msg && (x.login === 'refused' || x.login === 'failed' || x.login === 'ok') ? h('p', { class: `hint mt-0${x.login === 'ok' ? '' : ' c-bad'}` }, `${x.status.msg}${x.status.at ? ` · ${when(x.status.at)}` : ''}`) : null,
		x.loose ? h('p', { class: 'hint mt-0 c-bad' }, `Its login file can be read by other users: chmod 600 ${x.cred}`) : null,
		form.els, h('p', { class: 'hint' }, SAFE),
		h('div', { class: 'row end' }, h('button', { class: 'btn danger first', type: 'button', onclick: () => removeSheet(ctx, x) }, 'Remove…'), test, go));
	if (pw) setTimeout(() => form.focus(true), 50); // no keyboard over the form on a phone unless a password is what it needs
}

function removeSheet(ctx, x) {
	const { h, api, sheet, note } = ctx;
	const forget = h('input', { type: 'checkbox', id: 'rm-forget' });
	const keep = h('button', { class: 'btn', type: 'button', onclick: () => editSheet(ctx, x) }, 'Cancel');
	const close = sheet(h('h3', null, `Remove ${x.name}?`),
		h('p', { class: 'hint mt-0' }, 'It leaves the list. A session that is open keeps running until its desktop is stopped.'),
		h('label', { class: 'check', for: 'rm-forget' }, forget, x.vault ? ` Also delete its login (${x.vault} in the vault)` : ` Also delete its login file (${x.cred})`),
		h('div', { class: 'row end' }, keep,
			h('button', { class: 'btn danger', type: 'button', onclick: async () => { try { await api('DELETE', `/api/remote/${x.name}${forget.checked ? '?forget=1' : ''}`); note(`Removed ${x.name}`); close(); ctx.changed(); } catch (e) { note(e.message, 5000); } } }, 'Remove')));
	setTimeout(() => keep.focus(), 50);
}
