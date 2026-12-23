// "Open in VS Code" for a chat's folder or a file on a paired machine, and its settings per machine (lib/machine-code.mjs;
// docs/dev/remote-machines.md, "VS Code"). Loaded on the first use; nothing here runs at load.
import { h, api, toast, fail } from '/js/core.js';

const enc = (p) => p.split('/').map(encodeURIComponent).join('/').replace(/^\/([A-Za-z])%3A/, '/$1:');
const slashed = (p) => { const s = String(p).replace(/\\/g, '/'); return s.startsWith('/') ? s : `/${s}`; }; // C:\x -> /C:/x
// the link for a target; a phone or tablet has no VS Code: a tunnel opens in vscode.dev there (on the folder), ssh cannot
export function codeLink(t, { path, dir = true, line = 0 }, desktop = true) {
	const p = slashed(path); // (as the machine names it)
	if (desktop) return `vscode://vscode-remote/${t.kind === 'ssh' ? 'ssh-remote' : 'tunnel'}+${encodeURIComponent(t.host)}${enc(p)}${dir ? '' : `:${line || 1}`}`; // without :N VS Code takes it for a folder
	return t.kind === 'tunnel' ? `https://vscode.dev/tunnel/${encodeURIComponent(t.host)}${enc(dir ? p : p.replace(/\/[^/]*$/, '') || '/')}` : null;
}
const go = (url, desktop) => { if (window.__deepLink) return window.__deepLink(url); if (desktop) location.href = url; else window.open(url, '_blank', 'noopener'); }; // __deepLink: tests

// m: { id, name }; what: { path, dir, line }
// settings: openSheet, to offer the set-up sheet
export async function openInCode(m, what, { desktop = true, settings = null } = {}) {
	try {
		const t0 = Date.now(), v = await api('GET', `/api/machines/${m.id}/code`), name = v.name || m.name, setUp = settings ? { label: 'Set up', ms: 12000, run: () => codeSheet({ id: m.id, name }, { openSheet: settings }) } : undefined;
		if (!v.target) return toast(v.use === 'off' ? `VS Code is turned off for ${name}.` : v.found?.old ? `${name} has not updated its build-agent yet: that happens once no chat is running there.` : `VS Code is not set up for ${name} yet.`, setUp);
		const url = codeLink(v.target, what, desktop); if (!url) return toast(`${name} opens over SSH, which needs VS Code on a computer.`, setUp);
		const open = () => { go(url, desktop); if (desktop) toast(`Opening VS Code on ${name}…`); };
		if (v.target.state === 'stopped') return toast(`The VS Code tunnel on ${name} is not running.`, v.online && v.found?.configured ? { label: 'Start it', ms: 15000, run: async () => {
			toast(`Starting the tunnel on ${name}…`);
			try { const n = await api('POST', `/api/machines/${m.id}/code/tunnel`, { action: 'start' }); toast(n.found?.state === 'connected' ? 'The tunnel is running.' : 'The tunnel is still starting.', { label: 'Open VS Code', ms: 15000, run: open }); } catch (e) { fail(e); }
		} } : setUp);
		if (!desktop || Date.now() - t0 > 3000) return toast(`VS Code on ${name} is ready.`, { label: 'Open VS Code', ms: 15000, run: open }); // the browser follows such a link only right after a tap
		open();
	} catch (e) { fail(e); }
}

const STATE = { connected: 'running', starting: 'starting', stopped: 'not running' };
// Settings, Machines, VS Code
export function codeSheet(m, { openSheet }) {
	const box = h('div', { id: 'mach-code' }, h('div', { class: 'sub' }, `Asking ${m.name}…`));
	openSheet(h('div', null, h('h2', null, `VS Code on ${m.name}`), box));
	const open = () => box.isConnected && !box.closest('[hidden]');
	// the same two steps as signing a machine in to Claude (js/machines.js signIn), except that the code goes the other way: it is shown here
	const signIn = async (provider) => {
		const url = `/api/machines/${m.id}/code/login`, who = provider === 'github' ? 'GitHub' : 'Microsoft';
		box.replaceChildren(h('div', { class: 'sub' }, `Getting a code from ${m.name}…`));
		let l; try { l = await api('POST', url, { action: 'start', provider }); } catch (e) { fail(e); if (open()) load(); return; }
		if (!open()) return void api('POST', url, { action: 'cancel' }).catch(() => {});
		const state = h('div', { class: 'sub mt-3', role: 'status' }, `Waiting for ${who}…`); let over = false;
		const stop = () => { over = true; api('POST', url, { action: 'cancel' }).catch(() => {}); };
		box.replaceChildren(h('div', { class: 'sub signin-step' }, h('b', null, '1. '), 'Copy this code:'),
			h('div', { class: 'row gap-2' }, h('code', { class: 'mach-cmd' }, h('b', null, l.code)), h('button', { class: 'btn sm', type: 'button', onclick: () => navigator.clipboard?.writeText(l.code).then(() => toast('Copied.'), () => toast('Select the code and copy it.')) }, 'Copy')),
			h('div', { class: 'sub signin-step mt-3' }, h('b', null, '2. '), `Enter it on ${who}’s page and approve:`),
			h('div', { class: 'row gap-2' }, h('a', { class: 'btn go', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${who}`), h('button', { class: 'btn', type: 'button', onclick: () => { stop(); load(); } }, 'Cancel')), state);
		for (const end = Date.now() + 15 * 60_000; !over;) {
			await new Promise((r) => setTimeout(r, 2500));
			if (over) return;
			if (!open() || Date.now() > end) return stop();
			if (document.hidden) continue;
			const s = await api('POST', url, { action: 'state' }).catch(() => null); if (!s || s.waiting || over) continue;
			if (s.error) toast(s.error); else toast(`The tunnel on ${m.name} is signed in.`);
			if (open()) load(); return;
		}
	};
	const load = async (fresh = true) => { try { const v = await api('GET', `/api/machines/${m.id}/code${fresh ? '?fresh=1' : ''}`); if (open()) draw(v); } catch (e) { if (open()) box.replaceChildren(h('div', { class: 'note bad ta-l' }, e.message)); } };
	const draw = (v) => {
		const f = v.found, set = { use: v.use, ssh: v.ssh, tunnel: v.tunnel }, act = (action, label) => h('button', { class: 'btn sm', type: 'button', onclick: async (e) => {
			for (const b of e.currentTarget.parentElement.children) b.disabled = true; e.currentTarget.textContent = `${label}…`;
			try { const n = await api('POST', `/api/machines/${m.id}/code/tunnel`, { action }); if (open()) draw(n); } catch (err) { fail(err); if (open()) load(); }
		} }, label);
		const save = async (o) => { Object.assign(set, o); try { const n = await api('PUT', `/api/machines/${m.id}/code`, set); if (open()) draw(n); } catch (e) { fail(e); if (open()) draw(v); } };
		const field = (key, label, hint) => { const i = h('input', { class: 'field', type: 'text', value: set[key], placeholder: hint, 'aria-label': label, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' }); i.addEventListener('change', () => save({ [key]: i.value.trim() })); return h('div', { class: 'mt-3' }, h('b', null, label), i); };
		// signed in, never started: its name, and the licence
		const first = () => {
			const i = h('input', { class: 'field', type: 'text', maxlength: '20', value: String(m.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20), 'aria-label': 'Name for the tunnel', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
			const b = h('button', { class: 'btn go', type: 'button', onclick: async () => { b.disabled = i.disabled = true; b.textContent = 'Starting…'; try { const n = await api('POST', `/api/machines/${m.id}/code/tunnel`, { action: 'start', name: i.value.trim() }); if (open()) draw(n); } catch (e) { fail(e); b.disabled = i.disabled = false; b.textContent = 'Accept and start'; } } }, 'Accept and start');
			return [h('div', { class: 'sub' }, 'Signed in. Name the tunnel and start it; it then starts with the computer.'), i, h('div', { class: 'sub mt-2' }, 'Starting accepts Microsoft’s ', h('a', { href: 'https://aka.ms/vscode-server-license', target: '_blank', rel: 'noopener noreferrer' }, 'licence for the VS Code server'), '.'), h('div', { class: 'row mt-2' }, b)];
		};
		box.replaceChildren(...[
			h('h3', null, 'Its tunnel'),
			!v.online ? h('div', { class: 'sub' }, `${m.name} is offline${f?.name ? `. Last seen: ${f.name}` : ''}.`)
				: f?.old ? h('div', { class: 'sub' }, 'Its build-agent is not up to date yet. It updates by itself once no chat is running there.')
				: !f ? h('div', { class: 'sub' }, 'It did not answer.')
				: f.configured ? [h('div', { class: 'sub' }, h('b', null, f.name), ` · ${STATE[f.state] || f.state}${f.service ? ' · starts with the computer' : ''}`),
					h('div', { class: 'row gap-2 mt-2' }, f.state === 'stopped' ? act('start', 'Start') : [act('restart', 'Restart'), act('stop', 'Stop')]),
					h('div', { class: 'sub mt-2' }, 'While it runs, anyone signed in to that GitHub or Microsoft account can open this computer through Microsoft’s servers. Stop keeps the sign-in and the name.')]
				: !f.cli ? [h('div', { class: 'sub' }, 'VS Code was not found there. build can fetch just its tunnel program from Microsoft, the one for that system, and check it against Microsoft’s checksum. It goes in build-agent’s own folder.'), h('div', { class: 'row gap-2 mt-2' }, act('install', 'Download'), h('button', { class: 'btn sm', type: 'button', onclick: () => load() }, 'Look again'))]
				: !f.signedIn ? [h('div', { class: 'sub' }, 'None is set up yet. Sign it in with the account you use in VS Code. Anyone signed in to that account can then open this computer through Microsoft’s servers.'),
					h('div', { class: 'row gap-2 mt-2' }, [['github', 'Sign in with GitHub'], ['microsoft', 'Sign in with Microsoft']].map(([k, l]) => h('button', { class: 'btn sm', type: 'button', onclick: () => signIn(k) }, l)))]
				: first(),
			...(v.local ? [] : [h('h3', { class: 'mt-3' }, 'Open with'),
			h('div', { class: 'row gap-2', role: 'radiogroup', 'aria-label': 'Open with' }, [['auto', 'Automatic'], ['tunnel', 'Tunnel'], ['ssh', 'SSH'], ['off', 'Off']].map(([k, l]) => h('button', { class: `chip-f${set.use === k ? ' on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(set.use === k), onclick: () => save({ use: k }) }, l))),
			h('div', { class: 'sub mt-2' }, v.target ? `Now: ${v.target.kind === 'ssh' ? 'SSH to' : 'the tunnel'} ${v.target.host}.` : set.use === 'off' ? 'Now: off.' : 'Now: nothing to open it with yet.', ' Automatic takes the tunnel while it runs, else SSH.'),
			field('ssh', 'SSH host', 'e.g. lab-pc or me@lab-pc.example.com'), h('div', { class: 'sub' }, 'As VS Code on your own computer reaches it: a name from its SSH settings, or user@host. Needs the Remote - SSH extension.'),
			field('tunnel', 'Tunnel name', f?.name ? `found: ${f.name}` : 'only if it is not found by itself')]), // this server: its tunnel only, the page opens folders through it (issue #49)
		].flat(2));
	};
	load();
}
