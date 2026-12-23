// Remote computers sheet (Ben, 2026-12-02: "can we think about managing rdp creds and vnc creds from the build ui", then "yes build
// this"). Saved RDP/VNC hosts (routes/remote.mjs → lib/remoteconnect.mjs): add, edit, set a password (write-only: it goes to the
// server in one request and is never shown again, here or to Claude), test the login, connect (a desktop running the client full
// screen, opened here), remove (optionally deleting the login file). desk.js calls remoteSheet(ctx) with its own helpers.
const STATE = {
	missing: ['no login', 'No password saved yet'], saved: ['saved', 'Saved, not tried yet'], ok: ['worked', 'The last test or connection worked'],
	refused: ['refused', 'The login was refused: it is not tried again until you enter a new password (account lockout guard)'], failed: ['unreachable', 'Could not reach it last time'],
	unavailable: ['vault off', 'Its login is in the vault, which is not running']
};
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export async function remoteSheet(ctx, focus = null) {
	const { h, api, sheet, note } = ctx;
	let j;
	try { j = await api('GET', '/api/remote'); } catch (e) { note(e.message, 5000); return; }
	if (j.ok === false) { note('Remote connections are turned off on this server', 4000); return; }
	const hosts = j.hosts || [];
	if (focus) { const f = hosts.find((x) => x.name === focus); if (f) return editSheet(ctx, f, { pw: true }); }
	const row = (x) => {
		const [chip, tip] = STATE[x.login] || [x.login, ''];
		return h('div', { class: 'rhost' },
			h('div', { class: 'rh-top' }, h('b', null, x.name), h('span', { class: 'tb' }, x.protocol.toUpperCase()), h('span', { class: `tb st-${x.login}`, title: `${tip}${x.status?.msg ? `: ${x.status.msg}` : ''}${x.status?.at ? ` (${when(x.status.at)})` : ''}` }, chip),
				x.tunnel ? h('span', { class: 'tb', title: 'Also a tunnel machine: its own screen opens with no login' }, 'tunnel') : null),
			h('small', null, [x.address + (x.port ? `:${x.port}` : ''), x.user ? `${x.domain ? `${x.domain}\\` : ''}${x.user}` : null, x.via ? `via ${x.via}` : null].filter(Boolean).join(' · ')),
			x.status?.msg && (x.login === 'refused' || x.login === 'failed') ? h('small', { class: 'rh-msg' }, x.status.msg) : x.status?.msg && x.login === 'ok' ? h('small', null, `${x.status.msg} · ${when(x.status.at)}`) : null,
			x.loose ? h('small', { class: 'rh-msg' }, `Its login file can be read by other users: chmod 600 ${x.cred}`) : null,
			h('div', { class: 'row' },
				h('button', { class: 'btn', type: 'button', onclick: () => connect(ctx, x, close) }, x.tunnel ? 'Open' : 'Connect'),
				h('button', { class: 'btn quiet', type: 'button', disabled: x.login === 'missing' && x.protocol === 'rdp', onclick: (e) => test(ctx, x, e.target) }, 'Test'),
				h('button', { class: 'btn quiet', type: 'button', onclick: () => editSheet(ctx, x, { pw: x.login === 'missing' || x.login === 'refused' }) }, x.login === 'missing' || x.login === 'refused' ? 'Set password' : 'Edit')));
	};
	const close = sheet(h('h3', null, 'Remote computers'),
		h('p', { class: 'hint mt-0' }, 'RDP (Windows) and VNC (Mac, Linux) sessions on a desktop here: you and Claude watch and drive them like any desktop. Claude asks with its ', h('code', null, 'remote_connect'), ' tool. Passwords are saved on this machine only (mode 600) and never shown again, not even to Claude.'),
		hosts.length ? h('div', { class: 'rhosts' }, hosts.map(row)) : h('p', { class: 'hint' }, 'No computers saved yet.'),
		h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => editSheet(ctx, null) }, 'Add a computer'), h('button', { class: 'btn quiet', type: 'button', onclick: () => close() }, 'Done')));
}

async function test(ctx, x, btn) {
	btn.disabled = true; const was = btn.textContent; btn.textContent = 'Testing…';
	try { const r = await ctx.api('POST', `/api/remote/${x.name}/test`); ctx.note(`${x.name}: ${r.state === 'ok' ? '✓ ' : ''}${r.msg}`, 6000); remoteSheet(ctx); }
	catch (e) { ctx.note(e.message, 6000); btn.disabled = false; btn.textContent = was; }
}

export async function connect(ctx, x, close = () => {}) { // also the RDP button on a Windows machine's screenshots (shot-view.js)
	ctx.note(`Connecting to ${x.name}…`, 0);
	try {
		// an RDP session takes this view's size in device pixels (sharp on a Retina screen), at most 2560x1600 keeping its shape
		const el = document.getElementById('screen'), w = (el?.clientWidth || innerWidth) * (devicePixelRatio || 1), hh = (el?.clientHeight || innerHeight) * (devicePixelRatio || 1), k = Math.min(1, 2560 / w, 1600 / hh);
		const r = await ctx.api('POST', `/api/remote/${x.name}/connect`, { width: Math.round(w * k / 2) * 2, height: Math.round(hh * k / 2) * 2 }, 60_000);
		if (r.kind === 'tunnel') { ctx.note(''); close(); ctx.open(r.desktop.id); return; }
		if (r.kind === 'need-login') { ctx.note('Enter the password first', 3000); return editSheet(ctx, r.host, { pw: true }); }
		if (r.kind === 'need-user') { ctx.note('Add the user name first', 3000); return editSheet(ctx, r.host); }
		if (r.kind === 'refused') { ctx.note(`${x.name}: the login was refused${r.msg ? ` (${r.msg})` : ''}. Enter the right password.`, 6000); return editSheet(ctx, r.host, { pw: true }); }
		if (r.kind === 'failed' || r.kind === 'unavailable') { ctx.note(`${x.name}: ${r.msg}`, 7000); return remoteSheet(ctx); }
		ctx.note(r.state === 'connected' ? `Connected to ${x.name}` : `${x.name} is starting…`, 3000);
		close(); await ctx.load(); ctx.open(r.desktop.id);
	} catch (e) { ctx.note(e.message, 6000); }
}

function editSheet(ctx, x, { pw = false } = {}) {
	const { h, api, sheet, note } = ctx;
	const isNew = !x;
	const name = h('input', { type: 'text', value: x?.name || '', placeholder: 'e.g. office-pc', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', maxlength: '63', ...(isNew ? {} : { disabled: true }) });
	const proto = h('select', { 'aria-label': 'Protocol' }, h('option', { value: 'rdp', selected: x?.protocol !== 'vnc' }, 'RDP (Windows)'), h('option', { value: 'vnc', selected: x?.protocol === 'vnc' }, 'VNC (Mac, Linux)'));
	const addr = h('input', { type: 'text', value: x?.address || '', placeholder: 'host.domain or IP address', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
	const port = h('input', { type: 'number', value: x?.port || '', placeholder: 'default', min: '1', max: '65535', inputmode: 'numeric' });
	const user = h('input', { type: 'text', value: x?.user || '', placeholder: 'user name', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', autocomplete: 'username' });
	const dom = h('input', { type: 'text', value: x?.domain || '', placeholder: 'e.g. corp.example (optional)', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
	const via = h('input', { type: 'text', value: x?.via || '', placeholder: 'tunnel machine name (optional)', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
	// a login-shaped field, so iPhone Safari offers saved passwords (Face ID); never filled in, never read back
	const pass = h('input', { type: 'password', value: '', placeholder: x && x.login !== 'missing' ? 'Leave empty to keep the saved one' : 'Password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false' });
	const domRow = [h('label', null, 'Domain ', h('small', null, '(Windows domain accounts)')), dom];
	const sync = () => { for (const el of domRow) el.hidden = proto.value !== 'rdp'; };
	proto.addEventListener('change', sync);
	const save = h('button', { class: 'btn', type: 'button', onclick: async () => {
		save.disabled = true;
		try {
			const b = { name: (isNew ? name.value : x.name).trim().toLowerCase(), protocol: proto.value, address: addr.value.trim(), port: port.value ? Number(port.value) : null, user: user.value.trim(), domain: proto.value === 'rdp' ? dom.value.trim() : '', via: via.value.trim() };
			if (pass.value) b.password = pass.value;
			await api('POST', '/api/remote', b);
			pass.value = '';
			note(`Saved ${b.name}${b.password ? ' and its password' : ''}`); remoteSheet(ctx);
		} catch (e) { save.disabled = false; note(e.message, 6000); }
	} }, 'Save');
	const remove = x ? h('button', { class: 'btn quiet', type: 'button', onclick: () => removeSheet(ctx, x) }, 'Remove…') : null;
	sheet(h('h3', null, isNew ? 'Add a computer' : `${x.name}`),
		isNew ? [h('label', null, 'Name ', h('small', null, '(what you and Claude call it)')), name] : null,
		h('label', null, 'Protocol'), proto, h('label', null, 'Address'), addr, h('label', null, 'Port'), port,
		h('label', null, 'User'), user, domRow,
		h('label', null, 'Password ', h('small', null, x?.login === 'refused' ? '(the saved one was refused: enter the right one)' : !x ? '(never shown again)' : x.vault ? '(kept in the vault; never shown again)' : '(saved in a file on this machine; never shown again)')), pass,
		h('details', { class: 'rh-more' }, h('summary', null, 'More'), h('label', null, 'Through the tunnel ', h('small', null, '(for a machine off the LAN: RDP over tunnel forward)')), via,
			x ? h('p', { class: 'hint' }, x.vault ? `Login: ${x.vault} in the vault` : `Login file: ${x.cred} (a plain file any chat can read: ask Claude to move it into the vault with remote_login_to_vault)`) : null),
		h('div', { class: 'row' }, save, h('button', { class: 'btn quiet', type: 'button', onclick: () => remoteSheet(ctx) }, 'Back'), remove));
	sync();
	setTimeout(() => (pw ? pass : isNew ? name : addr).focus(), 50);
}

function removeSheet(ctx, x) {
	const { h, api, sheet, note } = ctx;
	const forget = h('input', { type: 'checkbox', id: 'rm-forget' });
	const close = sheet(h('h3', null, `Remove ${x.name}?`),
		h('p', { class: 'hint mt-0' }, 'It leaves the list. A session that is open keeps running until its desktop is stopped.'),
		h('label', { class: 'check', for: 'rm-forget' }, forget, x.vault ? ` Also delete its login (${x.vault} in the vault)` : ` Also delete its login file (${x.cred})`),
		h('div', { class: 'row' },
			h('button', { class: 'btn', type: 'button', onclick: async () => { try { await api('DELETE', `/api/remote/${x.name}${forget.checked ? '?forget=1' : ''}`); note(`Removed ${x.name}`); remoteSheet(ctx); } catch (e) { note(e.message, 5000); } } }, 'Remove'),
			h('button', { class: 'btn quiet', type: 'button', onclick: () => editSheet(ctx, x) }, 'Cancel')));
	return close;
}
